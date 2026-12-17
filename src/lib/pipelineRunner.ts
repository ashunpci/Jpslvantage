import { ALL_BUILTIN_SOURCE_IDS } from '../shared/catalog.ts';
import { selectLeadsForCriteriaReEnrichment } from '../shared/leadOperations.ts';
import { getApplicableMcpConnectorsForScope } from '../shared/mcpApplicability.ts';
import type {
  BackgroundJobProgress,
  BackgroundJobType,
  BackgroundSyncDelta,
  CrawledPageData,
  CrawlResultPayload,
  CustomSourceRecord,
  DailyConfigRecord,
  DiscoveredCandidate,
  EnrichmentBundle,
  EvaluatedGateAudit,
  GateRuleRecord,
  HarvestScopeRecord,
  LeadMasterRecord,
  McpConnectorRecord,
  McpExecuteResponse,
  ModelPolicyConfig,
  PipelineStageMode,
  RunStatus,
  RunTriggerMode,
} from '../shared/types.ts';
import { auth } from './firebase.ts';
import {
  applyMcpExecutionToLead,
  createPipelineRunRecord,
  fetchLeadCrawlPagesOnly,
  fetchPipelineRunRecord,
  logRunAuditEntry,
  persistCrawlEvidence,
  persistEnrichmentAndContacts,
  persistGateAudit,
  randomId,
  savePipelineRunTechLogs,
  updatePipelineRunRecord,
  upsertDiscoveredLead,
} from './firestoreStore.ts';
import { getMcpConnectorToken } from './mcpSecrets.ts';
import {
  apiAckBackgroundJobSync,
  apiFetchBackgroundJob,
  apiFetchJson,
  apiFetchRunTechLogs,
  apiResumeBackgroundJob,
  apiStartBackgroundJob,
  apiStopBackgroundJob,
  buildMcpTokensMap,
} from './safeJson.ts';

async function getRequiredIdToken(): Promise<string> {
  const token = await auth.currentUser?.getIdToken();
  if (!token) {
    throw new Error('Authentication session expired. Please sign in again.');
  }
  return token;
}

async function runApplicableMcpConnectorsForLead(params: {
  ownerId: string;
  runId?: string;
  lead: LeadMasterRecord;
  scope?: HarvestScopeRecord | null;
  stage: 'stage_2_crawl' | 'stage_4_enrich';
  mcpConnectors?: McpConnectorRecord[];
  runAllApplicable?: boolean;
  signal?: AbortSignal;
}): Promise<{ succeeded: number; attempted: number; connectorNames: string[] }> {
  const matches = getApplicableMcpConnectorsForScope(params.mcpConnectors || [], params.scope, {
    stage: params.stage,
    requireAutoRun: !params.runAllApplicable,
    requireRunnableTool: true,
    allowCrossScopeAll: true,
  });

  if (matches.length === 0) {
    return { succeeded: 0, attempted: 0, connectorNames: [] };
  }

  let succeeded = 0;
  let attempted = 0;
  const connectorNames: string[] = [];

  for (const match of matches.slice(0, 6)) {
    if (params.signal?.aborted) break;
    const conn = match.connector;
    const toolName = match.toolName;
    if (!toolName) continue;

    attempted += 1;
    try {
      const token = getMcpConnectorToken(conn.connectorId);
      const result = await apiFetchJson<McpExecuteResponse>('/api/mcp/execute', {
        method: 'POST',
        signal: params.signal,
        extraHeaders: {
          ...(token ? { 'x-mcp-auth-token': token } : {}),
          ...(params.runId ? { 'x-run-id': params.runId } : {}),
          ...(params.lead.scopeId ? { 'x-scope-id': params.lead.scopeId } : {}),
        },
        body: {
          endpointUrl: conn.endpointUrl,
          authType: conn.authType,
          authHeaderName: conn.authHeaderName,
          toolName,
          lead: {
            leadId: params.lead.leadId,
            companyName: params.lead.companyName,
            domain: params.lead.domain,
            city: params.lead.city,
            country: params.lead.country,
            primaryEmail: params.lead.primaryEmail || '',
            primaryPhone: params.lead.primaryPhone || '',
            lifecycleStage: params.lead.lifecycleStage || 'QUALIFIED',
            icpSegment: params.lead.icpSegment || '',
            summary: params.lead.summary || '',
          },
        },
      });
      await applyMcpExecutionToLead({
        ownerId: params.ownerId,
        lead: params.lead,
        connector: conn,
        result,
        applySuggestedStage: false,
      });
      if (result.ok) {
        succeeded += 1;
        connectorNames.push(conn.name);
      }
      if (params.runId) {
        await safeLogAudit({
          ownerId: params.ownerId,
          runId: params.runId,
          scopeId: params.lead.scopeId,
          sheetCategory: params.stage === 'stage_2_crawl' ? 'crawlEvidence' : 'leadEnrichment',
          outcome: result.ok ? 'WORKED' : 'FAILED',
          phase: params.stage === 'stage_2_crawl' ? 'STAGE_2_MCP' : 'STAGE_4_MCP',
          leadId: params.lead.leadId,
          domain: params.lead.domain,
          companyName: params.lead.companyName,
          badge: `MCP: ${conn.name.slice(0, 26)}`,
          summary: result.summary || `Executed ${toolName} via ${conn.name}.`,
          errorReason: result.ok
            ? ''
            : (result.error || result.summary || 'MCP execution failed').slice(0, 500),
          metricsText: `Tool: ${toolName} · Scope match: ${match.applicability.reasons[0] || 'Applicable'}`,
          usedFallback: false,
          activeModel: `mcp:${conn.provider || conn.name}`,
        });
      }
    } catch {
      // External MCP server downtime must never interrupt core lead pipeline stages
    }
  }

  return { succeeded, attempted, connectorNames };
}

async function safeLogAudit(entry: Parameters<typeof logRunAuditEntry>[0]): Promise<void> {
  try {
    await logRunAuditEntry(entry);
  } catch {
    // Non-critical telemetry write must never abort lead processing
  }
}

export interface LivePipelineLog {
  id: string;
  timestamp: string;
  phase: string;
  status: 'info' | 'worked' | 'skipped' | 'failed';
  domain?: string;
  message: string;
}

export interface LivePipelineProgress {
  runId: string;
  scopeId: string;
  scopeName: string;
  stageMode: PipelineStageMode;
  running: boolean;
  status?: RunStatus;
  jobType?: BackgroundJobType;
  resumable?: boolean;
  currentPhase?: string;
  currentDomain?: string;
  pendingLeadIds?: string[];
  phaseLabel: string;
  totalCandidates: number;
  processedCandidates: number;
  discoveredCount: number;
  dedupedCount: number;
  crawledCount: number;
  tier1Count: number;
  tier2Count: number;
  tier3Count: number;
  tier4Count: number;
  enrichedCount: number;
  contactsFoundCount: number;
  mcpSyncedCount: number;
  failedCount: number;
  usedFallback: boolean;
  fallbackCount: number;
  modelNotice: string;
  logs: LivePipelineLog[];
}

export interface BulkEnrichProgress {
  runId?: string;
  completed: number;
  total: number;
  succeeded: number;
  failed: number;
  currentDomain: string;
}

export interface ResumablePipelineRunInfo {
  runId: string;
  scopeId: string;
  scopeName: string;
  stageMode: PipelineStageMode;
  triggerMode: RunTriggerMode;
  status: RunStatus;
  phaseLabel: string;
  processedCount: number;
  totalCount: number;
  pendingLeadIds: string[];
  hasServerCheckpoint: boolean;
  updatedAt?: string;
}

export interface RunPipelineOptions {
  ownerId: string;
  scope: HarvestScopeRecord;
  allScopes?: HarvestScopeRecord[];
  config: DailyConfigRecord;
  activeRules: GateRuleRecord[];
  customSources: CustomSourceRecord[];
  mcpConnectors?: McpConnectorRecord[];
  triggerMode: RunTriggerMode;
  stageMode?: PipelineStageMode;
  overrideSourceIds?: string[];
  existingDomains?: string[];
  existingScopeLeads?: LeadMasterRecord[];
  targetLeadIds?: string[];
  uploadedCandidates?: DiscoveredCandidate[];
  reprocessCompleted?: boolean;
  skipAlreadyEnriched?: boolean;
  importOnly?: boolean;
  useApplicableMcpConnectors?: boolean;
  manualInput?: string;
  forceEnrichAll?: boolean;
  signal: AbortSignal;
  onProgress: (progress: LivePipelineProgress) => void;
}

export interface ResumePipelineOptions {
  ownerId: string;
  runId: string;
  scope: HarvestScopeRecord;
  allScopes?: HarvestScopeRecord[];
  config: DailyConfigRecord;
  activeRules: GateRuleRecord[];
  customSources: CustomSourceRecord[];
  mcpConnectors?: McpConnectorRecord[];
  existingScopeLeads?: LeadMasterRecord[];
  stageMode?: PipelineStageMode;
  triggerMode?: RunTriggerMode;
  signal: AbortSignal;
  onProgress: (progress: LivePipelineProgress) => void;
}

export interface ScopeStageQueueCounts {
  totalLeads: number;
  stage2Pending: number;
  stage3Pending: number;
  stage4Pending: number;
  enrichedTotal: number;
}

export function getStageQueueCounts(
  leads: LeadMasterRecord[],
  scopeId: string,
): ScopeStageQueueCounts {
  const scoped = leads.filter((l) => l.scopeId === scopeId);
  const stage2Pending = scoped.filter(
    (l) => l.pipelineStatus === 'DISCOVERED' || l.pipelineStatus === 'FAILED',
  ).length;
  const stage3Pending = scoped.filter((l) => l.pipelineStatus === 'CRAWLED').length;
  const stage4Pending = scoped.filter(
    (l) =>
      (l.qualificationTier === 'TIER_1_CLEAN' || l.qualificationTier === 'TIER_2_OVERCAP') &&
      l.pipelineStatus !== 'ENRICHED',
  ).length;
  const enrichedTotal = scoped.filter((l) => l.pipelineStatus === 'ENRICHED').length;

  return {
    totalLeads: scoped.length,
    stage2Pending,
    stage3Pending,
    stage4Pending,
    enrichedTotal,
  };
}

export function getStageModeTitle(stageMode: PipelineStageMode, importOnly?: boolean): string {
  if (importOnly) return 'Direct Upload — Import to Stage 2 Queue';
  switch (stageMode) {
    case 'stage_1_discover':
      return 'Stage 1 — Discovery & Deduplication Only';
    case 'stage_2_crawl':
      return 'Stage 2 — Website Crawl & Evidence';
    case 'stage_3_audit':
      return 'Stage 3 — Gate & Fit Audit';
    case 'stage_4_enrich':
      return 'Stage 4 — Enrichment, Contacts & MCP Sync';
    case 'from_stage_2_to_4':
      return 'Stages 2–4 — Crawl, Gate Audit & Enrichment';
    case 'from_stage_3_to_4':
      return 'Stages 3–4 — Re-Audit Gates & Additional Enrichment';
    default:
      return 'Full Pipeline — Stages 1–4';
  }
}

function candidateFromExistingLead(lead: LeadMasterRecord): DiscoveredCandidate {
  return {
    leadId: lead.leadId,
    domain: lead.domain,
    companyName: lead.companyName,
    city: lead.city || '',
    country: lead.country || 'India',
    sourceId: 'existing_scope_lead',
    sourceName: 'Existing Scope Lead',
    sourceCategory: 'STAGE_QUEUE',
    sourceUrl: `https://${lead.domain}`,
    rawCardPayload: '',
    email: lead.primaryEmail || '',
    phone: lead.primaryPhone || '',
    ...(Array.isArray(lead.competitorTags) && lead.competitorTags.length > 0
      ? { competitorTags: lead.competitorTags }
      : {}),
    ...(lead.competitorEvidence ? { competitorEvidence: lead.competitorEvidence } : {}),
  };
}

async function loadStoredPagesForLead(leadId: string): Promise<CrawledPageData[]> {
  try {
    const evidence = await fetchLeadCrawlPagesOnly(leadId);
    return evidence.slice(0, 7).map((ev) => ({
      url: ev.url,
      subpath: ev.subpath,
      httpStatus: ev.httpStatus,
      sha256Hash: ev.sha256Hash,
      pageTitle: ev.pageTitle,
      extractedTextClean: (ev.extractedTextClean || '').slice(0, 12_000),
      emails: ev.emails || [],
      phones: ev.phones || [],
      currencies: ev.currencies || [],
      techStack: ev.techStack || [],
      legalMentions: ev.legalMentions || [],
    }));
  } catch {
    return [];
  }
}

async function preloadInitialItemsWithPages(
  leadsList: LeadMasterRecord[],
  needsStoredPages: boolean,
  concurrency = 5,
): Promise<
  Array<{
    candidate: DiscoveredCandidate;
    existingLead: LeadMasterRecord;
    storedPages?: CrawledPageData[];
  }>
> {
  if (leadsList.length === 0) return [];
  const results: Array<{
    candidate: DiscoveredCandidate;
    existingLead: LeadMasterRecord;
    storedPages?: CrawledPageData[];
  }> = new Array(leadsList.length);

  if (!needsStoredPages) {
    return leadsList.map((lead) => ({
      candidate: candidateFromExistingLead(lead),
      existingLead: lead,
    }));
  }

  let cursor = 0;
  const workerCount = Math.min(concurrency, Math.max(1, leadsList.length));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < leadsList.length) {
        const idx = cursor++;
        const lead = leadsList[idx];
        const pages = await loadStoredPagesForLead(lead.leadId);
        results[idx] = {
          candidate: candidateFromExistingLead(lead),
          existingLead: lead,
          storedPages: pages,
        };
      }
    }),
  );
  return results;
}

export function jobProgressToLiveProgress(job: BackgroundJobProgress): LivePipelineProgress {
  return {
    runId: job.runId,
    scopeId: job.scopeId,
    scopeName: job.scopeName,
    stageMode: job.stageMode,
    running: job.running,
    status: job.status,
    jobType: job.jobType,
    resumable: job.resumable,
    currentPhase: job.currentPhase,
    currentDomain: job.currentDomain,
    pendingLeadIds: job.pendingLeadIds,
    phaseLabel: job.phaseLabel,
    totalCandidates: job.totalCandidates,
    processedCandidates: job.processedCandidates,
    discoveredCount: job.discoveredCount,
    dedupedCount: job.dedupedCount,
    crawledCount: job.crawledCount,
    tier1Count: job.tier1Count,
    tier2Count: job.tier2Count,
    tier3Count: job.tier3Count,
    tier4Count: job.tier4Count,
    enrichedCount: job.enrichedCount,
    contactsFoundCount: job.contactsFoundCount,
    mcpSyncedCount: job.mcpSyncedCount,
    failedCount: job.failedCount,
    usedFallback: job.usedFallback,
    fallbackCount: job.fallbackCount,
    modelNotice: job.modelNotice,
    logs: [...(job.logs || [])],
  };
}

export function jobProgressToBulkEnrichProgress(job: BackgroundJobProgress): BulkEnrichProgress {
  return {
    runId: job.runId,
    completed: job.processedCandidates,
    total: job.totalCandidates,
    succeeded: job.enrichedCount,
    failed: job.failedCount,
    currentDomain: job.currentDomain || job.scopeName || '',
  };
}

const activeJobMonitors = new Map<string, Promise<BackgroundJobProgress | null>>();
const resolvedLeadIdsByRun = new Map<string, Map<string, string>>();

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function applySingleDeltaToFirestore(params: {
  ownerId: string;
  runId: string;
  scopeId: string;
  job: BackgroundJobProgress;
  delta: BackgroundSyncDelta;
  resolvedIds: Map<string, string>;
}): Promise<void> {
  const { ownerId, runId, scopeId, job, delta, resolvedIds } = params;
  const payload = (delta.payload || {}) as Record<string, unknown>;
  const targetLeadId = resolvedIds.get(delta.leadId) || delta.leadId;

  if (delta.type === 'upsert_candidate') {
    const candidate = payload.candidate as DiscoveredCandidate | undefined;
    if (!candidate) return;
    const triggerMode = String(payload.triggerMode || job.triggerMode || '');
    const { isNew, leadId: persistedLeadId, skippedPermission } =
      await upsertDiscoveredLead({
        ownerId,
        scopeId,
        runId,
        candidate,
      });
    resolvedIds.set(candidate.leadId, persistedLeadId);
    if (delta.leadId) {
      resolvedIds.set(delta.leadId, persistedLeadId);
    }

    if (skippedPermission) {
      await safeLogAudit({
        ownerId,
        runId,
        scopeId,
        sheetCategory: 'discoverySources',
        outcome: 'SKIPPED',
        phase: 'PHASE_1_UPSERT',
        leadId: persistedLeadId,
        domain: candidate.domain,
        companyName: candidate.companyName,
        badge: 'OTHER SCOPE',
        summary: `Skipped ${candidate.domain} because it already belongs to another scope outside your permissions.`,
        errorReason: '',
        metricsText: `Source: ${candidate.sourceCategory}`,
        usedFallback: false,
        activeModel: 'deterministic',
      });
      return;
    }

    if (job.jobType !== 'enrich_pending_batch') {
      if (triggerMode === 'uploaded_stage2') {
        await safeLogAudit({
          ownerId,
          runId,
          scopeId,
          sheetCategory: 'discoverySources',
          outcome: 'WORKED',
          phase: 'UPLOAD_DIRECT_STAGE2',
          leadId: persistedLeadId,
          domain: candidate.domain,
          companyName: candidate.companyName,
          badge: isNew ? 'UPLOADED' : 'UPDATED',
          summary: `Uploaded ${candidate.domain} directly for Stage 2 (${candidate.sourceName}).`,
          errorReason: '',
          metricsText: `Email: ${candidate.email || '—'} · Phone: ${candidate.phone || '—'}`,
          usedFallback: false,
          activeModel: 'upload-parser',
        });
      } else {
        await safeLogAudit({
          ownerId,
          runId,
          scopeId,
          sheetCategory: 'discoverySources',
          outcome: 'WORKED',
          phase: 'PHASE_1_UPSERT',
          leadId: persistedLeadId,
          domain: candidate.domain,
          companyName: candidate.companyName,
          badge: isNew ? 'NEW RECORD' : 'DEDUPED',
          summary: isNew
            ? `Discovered ${candidate.domain} via ${candidate.sourceName}.`
            : `Deduplicated ${candidate.domain}; appended provenance from ${candidate.sourceName}.`,
          errorReason: '',
          metricsText: `Source: ${candidate.sourceCategory}`,
          usedFallback: false,
          activeModel: 'deterministic',
        });
      }
    }
    return;
  }

  if (delta.type === 'crawl_result') {
    const pages = Array.isArray(payload.pages) ? (payload.pages as CrawledPageData[]) : [];
    const mxValid = Boolean(payload.mxValid);
    if (targetLeadId) {
      await persistCrawlEvidence({
        ownerId,
        leadId: targetLeadId,
        mxValid,
        pages,
      });
    }
    const auditEntry = payload.auditEntry as Record<string, unknown> | undefined;
    if (auditEntry && job.jobType !== 'enrich_pending_batch') {
      await safeLogAudit({
        ownerId,
        runId,
        scopeId,
        ...(auditEntry as Omit<
          Parameters<typeof logRunAuditEntry>[0],
          'ownerId' | 'runId' | 'scopeId'
        >),
        leadId: targetLeadId,
      });
    }
    return;
  }

  if (delta.type === 'gate_audit') {
    const audit = payload.audit as EvaluatedGateAudit | undefined;
    if (targetLeadId && audit) {
      await persistGateAudit({
        ownerId,
        leadId: targetLeadId,
        scopeId,
        runId,
        audit,
      });
    }
    const auditEntry = payload.auditEntry as Record<string, unknown> | undefined;
    if (auditEntry && job.jobType !== 'enrich_pending_batch') {
      await safeLogAudit({
        ownerId,
        runId,
        scopeId,
        ...(auditEntry as Omit<
          Parameters<typeof logRunAuditEntry>[0],
          'ownerId' | 'runId' | 'scopeId'
        >),
        leadId: targetLeadId,
      });
    }
    return;
  }

  if (delta.type === 'enrichment_result') {
    const enrichment = payload.enrichment as EnrichmentBundle | undefined;
    if (targetLeadId && enrichment) {
      await persistEnrichmentAndContacts({
        ownerId,
        leadId: targetLeadId,
        scopeId,
        runId,
        companyName: delta.companyName || enrichment.legalName || delta.domain,
        domain: delta.domain,
        enrichment,
      });
    }
    const auditEntries = Array.isArray(payload.auditEntries)
      ? (payload.auditEntries as Array<Record<string, unknown>>)
      : [];
    for (const entry of auditEntries) {
      await safeLogAudit({
        ownerId,
        runId,
        scopeId,
        ...(entry as Omit<
          Parameters<typeof logRunAuditEntry>[0],
          'ownerId' | 'runId' | 'scopeId'
        >),
        leadId: targetLeadId,
      });
    }
    return;
  }

  if (delta.type === 'mcp_execution') {
    const connector = payload.connector as McpConnectorRecord | undefined;
    const leadSnapshot = payload.lead as LeadMasterRecord | undefined;
    const result = payload.result as McpExecuteResponse | undefined;
    const stage = String(payload.stage || 'stage_4_enrich');
    const scopeMatchReason = String(payload.scopeMatchReason || 'Applicable');
    if (connector && leadSnapshot && result) {
      const normalizedLead: LeadMasterRecord = {
        ...leadSnapshot,
        leadId: targetLeadId || leadSnapshot.leadId,
      };
      await applyMcpExecutionToLead({
        ownerId,
        lead: normalizedLead,
        connector,
        result,
        applySuggestedStage: false,
      });
      if (job.jobType !== 'enrich_pending_batch') {
        await safeLogAudit({
          ownerId,
          runId,
          scopeId,
          sheetCategory: stage === 'stage_2_crawl' ? 'crawlEvidence' : 'leadEnrichment',
          outcome: result.ok ? 'WORKED' : 'FAILED',
          phase: stage === 'stage_2_crawl' ? 'STAGE_2_MCP' : 'STAGE_4_MCP',
          leadId: normalizedLead.leadId,
          domain: normalizedLead.domain,
          companyName: normalizedLead.companyName,
          badge: `MCP: ${connector.name.slice(0, 26)}`,
          summary: result.summary || `Executed MCP tool via ${connector.name}.`,
          errorReason: result.ok
            ? ''
            : (result.error || result.summary || 'MCP execution failed').slice(0, 500),
          metricsText: `Scope match: ${scopeMatchReason}`,
          usedFallback: false,
          activeModel: `mcp:${connector.provider || connector.name}`,
        });
      }
    }
    return;
  }

  if (delta.type === 'audit_entry') {
    if (job.jobType === 'enrich_pending_batch') return;
    await safeLogAudit({
      ownerId,
      runId,
      scopeId,
      ...(payload as Omit<
        Parameters<typeof logRunAuditEntry>[0],
        'ownerId' | 'runId' | 'scopeId'
      >),
      leadId: targetLeadId || delta.leadId || '',
    });
  }
}

async function applyBackgroundDeltasToFirestore(params: {
  ownerId: string;
  runId: string;
  scopeId: string;
  job: BackgroundJobProgress;
  deltas: BackgroundSyncDelta[];
}): Promise<number> {
  const { ownerId, runId, scopeId, job, deltas } = params;
  if (!deltas || deltas.length === 0) {
    return job.lastSyncedSeq || 0;
  }
  let resolvedIds = resolvedLeadIdsByRun.get(runId);
  if (!resolvedIds) {
    resolvedIds = new Map<string, string>();
    resolvedLeadIdsByRun.set(runId, resolvedIds);
  }

  const ordered = [...deltas].sort((a, b) => a.seq - b.seq);
  let maxSeq = job.lastSyncedSeq || 0;

  for (const delta of ordered) {
    try {
      await applySingleDeltaToFirestore({
        ownerId,
        runId,
        scopeId,
        job,
        delta,
        resolvedIds,
      });
    } catch {
      // Never wedge remaining checkpoint deltas on a single write failure
    }
    if (delta.seq > maxSeq) {
      maxSeq = delta.seq;
    }
  }

  if (maxSeq > (job.lastSyncedSeq || 0)) {
    try {
      const idToken = await getRequiredIdToken();
      await apiAckBackgroundJobSync({ runId, idToken, syncedSeq: maxSeq });
    } catch {
      // Retry ack on next poll cycle
    }
  }

  return maxSeq;
}

async function syncPipelineRunCheckpointDoc(
  job: BackgroundJobProgress,
  statusOverride?: RunStatus,
): Promise<void> {
  if (job.jobType !== 'pipeline') return;
  try {
    await updatePipelineRunRecord(job.runId, {
      status: statusOverride || job.status,
      discoveredCount: job.discoveredCount,
      dedupedCount: job.dedupedCount,
      crawledCount: job.crawledCount,
      tier1Count: job.tier1Count,
      tier2Count: job.tier2Count,
      tier3Count: job.tier3Count,
      tier4Count: job.tier4Count,
      enrichedCount: job.enrichedCount,
      contactsFoundCount: job.contactsFoundCount,
      failedCount: job.failedCount,
      usedFallback: job.usedFallback,
      fallbackCount: job.fallbackCount,
      fallbackProvider: job.usedFallback ? job.fallbackProvider : '',
      fallbackModel: job.usedFallback ? job.fallbackModel : '',
      modelNotice: (job.modelNotice || '').slice(0, 480),
      stageMode: job.stageMode,
      currentPhase: job.currentPhase,
      checkpointTotal: job.totalCandidates,
      checkpointCompleted: job.processedCandidates,
      pendingLeadIds: (job.pendingLeadIds || []).slice(0, 500),
    });
  } catch {
    // Non-fatal: pipeline deltas & server checkpoints remain intact
  }
}

async function flushRunTechLogsSafe(ownerId: string, runId: string, scopeId: string): Promise<void> {
  try {
    const idToken = await auth.currentUser?.getIdToken();
    if (!idToken) return;
    const resp = await apiFetchRunTechLogs({ runId, idToken });
    if (resp.ok && Array.isArray(resp.logs) && resp.logs.length > 0) {
      await savePipelineRunTechLogs({
        ownerId,
        runId,
        scopeId,
        logs: resp.logs,
      });
    }
  } catch {
    // Non-fatal: run-level log persistence failure must never break completion
  }
}

export async function monitorAndSyncBackgroundJob(params: {
  ownerId: string;
  runId: string;
  scopeId: string;
  initialJob?: BackgroundJobProgress;
  signal?: AbortSignal;
  onProgress?: (progress: LivePipelineProgress) => void;
  onBatchProgress?: (progress: BulkEnrichProgress) => void;
  onDeltasSynced?: () => void;
}): Promise<BackgroundJobProgress | null> {
  const existingMonitor = activeJobMonitors.get(params.runId);
  if (existingMonitor) {
    return existingMonitor;
  }

  const runMonitor = (async (): Promise<BackgroundJobProgress | null> => {
    let latestJob = params.initialJob || null;
    let lastSyncedSeq = params.initialJob?.lastSyncedSeq || 0;
    let stopRequested = Boolean(params.signal?.aborted);
    let lastRunDocSyncAt = 0;

    const triggerStop = () => {
      if (stopRequested) return;
      stopRequested = true;
      getRequiredIdToken()
        .then((idToken) => apiStopBackgroundJob({ runId: params.runId, idToken }))
        .catch(() => {});
    };

    if (params.signal) {
      if (params.signal.aborted) {
        triggerStop();
      } else {
        params.signal.addEventListener('abort', triggerStop, { once: true });
      }
    }

    if (latestJob) {
      params.onProgress?.(jobProgressToLiveProgress(latestJob));
      if (latestJob.jobType === 'enrich_pending_batch') {
        params.onBatchProgress?.(jobProgressToBulkEnrichProgress(latestJob));
      }
    }

    try {
      let consecutiveErrors = 0;
      // Poll until server job stops running AND all deltas are drained to Firestore
      while (true) {
        try {
          const idToken = await getRequiredIdToken();
          const snapshot = await apiFetchBackgroundJob({
            runId: params.runId,
            idToken,
            sinceSeq: lastSyncedSeq,
          });
          consecutiveErrors = 0;
          latestJob = snapshot.job;

          if (snapshot.deltas.length > 0) {
            const ackedSeq = await applyBackgroundDeltasToFirestore({
              ownerId: params.ownerId,
              runId: params.runId,
              scopeId: params.scopeId || latestJob.scopeId,
              job: latestJob,
              deltas: snapshot.deltas,
            });
            lastSyncedSeq = Math.max(lastSyncedSeq, ackedSeq);
            params.onDeltasSynced?.();
          }

          const now = Date.now();
          if (
            latestJob.jobType === 'pipeline' &&
            (snapshot.deltas.length > 0 || now - lastRunDocSyncAt > 4500 || !latestJob.running)
          ) {
            lastRunDocSyncAt = now;
            await syncPipelineRunCheckpointDoc(latestJob);
          }

          params.onProgress?.(jobProgressToLiveProgress(latestJob));
          if (latestJob.jobType === 'enrich_pending_batch') {
            params.onBatchProgress?.(jobProgressToBulkEnrichProgress(latestJob));
          }

          const remainingUnsynced = snapshot.deltas.some((d) => d.seq > lastSyncedSeq);
          if (!latestJob.running && !remainingUnsynced && (latestJob.unsyncedDeltasCount || 0) === 0) {
            break;
          }
        } catch (err) {
          consecutiveErrors += 1;
          const msg = err instanceof Error ? err.message : String(err);
          // If job was dismissed or vanished from ephemeral disk
          if (/404|not found/i.test(msg)) {
            if (latestJob && latestJob.running) {
              latestJob = {
                ...latestJob,
                running: false,
                status: 'aborted',
                resumable: false,
                phaseLabel: 'Background Job Closed',
              };
            }
            break;
          }
          if (consecutiveErrors >= 10) {
            if (latestJob) {
              latestJob = {
                ...latestJob,
                running: false,
                status: 'aborted',
                phaseLabel: 'Disconnected (Checkpoint Saved — Click Resume)',
              };
              await syncPipelineRunCheckpointDoc(latestJob, 'aborted');
              params.onProgress?.(jobProgressToLiveProgress(latestJob));
            }
            break;
          }
        }

        await sleepMs(stopRequested ? 450 : 1200);
      }

      if (latestJob) {
        if (latestJob.running) {
          latestJob = {
            ...latestJob,
            running: false,
            status: latestJob.status === 'completed' ? 'completed' : 'aborted',
          };
        }
        await syncPipelineRunCheckpointDoc(latestJob);
        if (latestJob.jobType === 'pipeline') {
          await flushRunTechLogsSafe(
            params.ownerId,
            params.runId,
            params.scopeId || latestJob.scopeId,
          );
        }
        params.onProgress?.(jobProgressToLiveProgress(latestJob));
        if (latestJob.jobType === 'enrich_pending_batch') {
          params.onBatchProgress?.(jobProgressToBulkEnrichProgress(latestJob));
        }
      }

      return latestJob;
    } catch (outerErr) {
      if (latestJob && latestJob.running) {
        latestJob = {
          ...latestJob,
          running: false,
          status: 'aborted',
          phaseLabel: 'Stopped Monitoring',
        };
        params.onProgress?.(jobProgressToLiveProgress(latestJob));
      }
      throw outerErr;
    } finally {
      if (params.signal) {
        params.signal.removeEventListener('abort', triggerStop);
      }
      activeJobMonitors.delete(params.runId);
    }
  })();

  activeJobMonitors.set(params.runId, runMonitor);
  return runMonitor;
}

export async function syncFinishedBackgroundJob(params: {
  ownerId: string;
  job: BackgroundJobProgress;
  onDeltasSynced?: () => void;
}): Promise<BackgroundJobProgress | null> {
  if (!params.job.unsyncedDeltasCount && params.job.running) return params.job;
  return monitorAndSyncBackgroundJob({
    ownerId: params.ownerId,
    runId: params.job.runId,
    scopeId: params.job.scopeId,
    initialJob: params.job,
    onDeltasSynced: params.onDeltasSynced,
  });
}

export async function attachToBackgroundJob(params: {
  ownerId: string;
  job: BackgroundJobProgress;
  signal: AbortSignal;
  onProgress: (progress: LivePipelineProgress) => void;
  onDeltasSynced?: () => void;
}): Promise<BackgroundJobProgress | null> {
  return monitorAndSyncBackgroundJob({
    ownerId: params.ownerId,
    runId: params.job.runId,
    scopeId: params.job.scopeId,
    initialJob: params.job,
    signal: params.signal,
    onProgress: params.onProgress,
    onDeltasSynced: params.onDeltasSynced,
  });
}

export async function attachToBatchEnrichJob(params: {
  ownerId: string;
  job: BackgroundJobProgress;
  signal?: AbortSignal;
  onProgress: (status: BulkEnrichProgress) => void;
  onDeltasSynced?: () => void;
}): Promise<{ succeeded: number; failed: number; aborted: boolean; runId: string }> {
  const finalJob = await monitorAndSyncBackgroundJob({
    ownerId: params.ownerId,
    runId: params.job.runId,
    scopeId: params.job.scopeId,
    initialJob: params.job,
    signal: params.signal,
    onBatchProgress: params.onProgress,
    onDeltasSynced: params.onDeltasSynced,
  });
  return {
    runId: params.job.runId,
    succeeded: finalJob?.enrichedCount ?? params.job.enrichedCount,
    failed: finalJob?.failedCount ?? params.job.failedCount,
    aborted: finalJob?.status === 'aborted',
  };
}

function selectStageLeadsFromScope(params: {
  existingScopeLeads: LeadMasterRecord[];
  scopeId: string;
  maxBatch: number;
  stageMode: PipelineStageMode;
  targetLeadIds?: string[];
  reprocessCompleted?: boolean;
  skipAlreadyEnriched?: boolean;
  forceEnrichAll?: boolean;
}): LeadMasterRecord[] {
  const scopedLeads = params.existingScopeLeads.filter((l) => l.scopeId === params.scopeId);
  let selectedLeads: LeadMasterRecord[] = [];

  if (params.targetLeadIds && params.targetLeadIds.length > 0) {
    selectedLeads = selectLeadsForCriteriaReEnrichment(scopedLeads, params.scopeId, {
      mode: 'selected_ids',
      targetLeadIds: params.targetLeadIds,
      maxBatch: Math.max(params.maxBatch, params.targetLeadIds.length),
    });
  } else if (params.stageMode === 'stage_2_crawl' || params.stageMode === 'from_stage_2_to_4') {
    selectedLeads = params.reprocessCompleted
      ? scopedLeads
      : scopedLeads.filter(
          (l) => l.pipelineStatus === 'DISCOVERED' || l.pipelineStatus === 'FAILED',
        );
  } else if (params.stageMode === 'stage_3_audit') {
    selectedLeads = params.reprocessCompleted
      ? scopedLeads
      : scopedLeads.filter((l) => l.pipelineStatus === 'CRAWLED');
  } else if (params.stageMode === 'from_stage_3_to_4') {
    selectedLeads = params.skipAlreadyEnriched
      ? scopedLeads.filter((l) => l.pipelineStatus !== 'ENRICHED')
      : scopedLeads;
  } else if (params.stageMode === 'stage_4_enrich') {
    selectedLeads = params.forceEnrichAll
      ? scopedLeads
      : params.reprocessCompleted
        ? scopedLeads.filter(
            (l) =>
              l.qualificationTier === 'TIER_1_CLEAN' ||
              l.qualificationTier === 'TIER_2_OVERCAP',
          )
        : scopedLeads.filter(
            (l) =>
              (l.qualificationTier === 'TIER_1_CLEAN' ||
                l.qualificationTier === 'TIER_2_OVERCAP') &&
              l.pipelineStatus !== 'ENRICHED',
          );
  }

  if (!params.targetLeadIds || params.targetLeadIds.length === 0) {
    selectedLeads = selectedLeads.slice(0, params.maxBatch);
  }
  return selectedLeads;
}

export async function runHarvestPipeline(options: RunPipelineOptions): Promise<string> {
  const runId = randomId('run');
  const stageMode: PipelineStageMode = options.stageMode || 'full_pipeline';
  const useAllApplicableMcps = options.useApplicableMcpConnectors !== false;

  const modelPolicy: ModelPolicyConfig = {
    defaultSystemModel: options.config.defaultSystemModel || 'gemini-3.5-flash-lite',
    fallbackEnabled: Boolean(options.config.fallbackEnabled),
    fallbackProvider: options.config.fallbackProvider || 'gemini',
    fallbackModel: options.config.fallbackModel || 'gemini-4-hydrogen',
  };

  const applicableMcpsForScope = getApplicableMcpConnectorsForScope(
    options.mcpConnectors || [],
    options.scope,
    {
      requireAutoRun: !useAllApplicableMcps,
      requireRunnableTool: true,
      allowCrossScopeAll: true,
    },
  );

  const shouldRunStage1 =
    (stageMode === 'full_pipeline' || stageMode === 'stage_1_discover') &&
    (!options.uploadedCandidates || options.uploadedCandidates.length === 0);

  // Build initialItems for uploaded leads OR stage-level runs on existing scope leads
  let selectedStageLeads: LeadMasterRecord[] = [];
  let initialItems:
    | Array<{
        candidate: DiscoveredCandidate;
        existingLead?: LeadMasterRecord;
        storedPages?: CrawledPageData[];
      }>
    | undefined;

  if (options.uploadedCandidates && options.uploadedCandidates.length > 0) {
    const existingLeadMap = new Map<string, LeadMasterRecord>();
    for (const l of options.existingScopeLeads || []) {
      if (l.scopeId === options.scope.scopeId) existingLeadMap.set(l.leadId, l);
    }
    initialItems = options.uploadedCandidates.map((cand) => ({
      candidate: cand,
      existingLead: existingLeadMap.get(cand.leadId),
    }));
  } else if (!shouldRunStage1) {
    const maxBatch = Math.min(500, Math.max(10, options.scope.maxLeadsPerRun || 100));
    selectedStageLeads = selectStageLeadsFromScope({
      existingScopeLeads: options.existingScopeLeads || [],
      scopeId: options.scope.scopeId,
      maxBatch,
      stageMode,
      targetLeadIds: options.targetLeadIds,
      reprocessCompleted: options.reprocessCompleted,
      skipAlreadyEnriched: options.skipAlreadyEnriched,
      forceEnrichAll: options.forceEnrichAll,
    });
  }

  const initialPendingLeadIds =
    initialItems?.map((i) => i.candidate.leadId) ||
    selectedStageLeads.map((l) => l.leadId);

  const initialProgress: LivePipelineProgress = {
    runId,
    scopeId: options.scope.scopeId,
    scopeName: options.scope.name,
    stageMode,
    running: true,
    status: 'running',
    jobType: 'pipeline',
    currentPhase: shouldRunStage1 ? 'STAGE_1_DISCOVER' : stageMode.toUpperCase(),
    phaseLabel: getStageModeTitle(stageMode, options.importOnly),
    totalCandidates: initialPendingLeadIds.length,
    processedCandidates: 0,
    discoveredCount: options.uploadedCandidates?.length || 0,
    dedupedCount: 0,
    crawledCount: 0,
    tier1Count: 0,
    tier2Count: 0,
    tier3Count: 0,
    tier4Count: 0,
    enrichedCount: 0,
    contactsFoundCount: 0,
    mcpSyncedCount: 0,
    failedCount: 0,
    usedFallback: false,
    fallbackCount: 0,
    modelNotice: `System default (${modelPolicy.defaultSystemModel})`,
    logs: [
      {
        id: randomId('log'),
        timestamp: new Date().toLocaleTimeString('en-IN', { hour12: false }),
        phase: 'INIT',
        status: 'info',
        message: `Starting background ${getStageModeTitle(stageMode, options.importOnly)} for "${
          options.scope.name
        }"${
          applicableMcpsForScope.length > 0
            ? ` · ${applicableMcpsForScope.length} applicable MCP connector(s)`
            : ''
        }...`,
      },
    ],
  };

  options.onProgress(initialProgress);

  try {
    if (!options.uploadedCandidates?.length && !shouldRunStage1) {
      const needsStoredPages =
        stageMode === 'stage_3_audit' ||
        stageMode === 'stage_4_enrich' ||
        stageMode === 'from_stage_3_to_4';
      if (needsStoredPages && selectedStageLeads.length > 0) {
        options.onProgress({
          ...initialProgress,
          logs: [
            {
              id: randomId('log'),
              timestamp: new Date().toLocaleTimeString('en-IN', { hour12: false }),
              phase: 'INIT',
              status: 'info',
              message: `Loading saved website evidence for ${selectedStageLeads.length} lead(s)...`,
            },
            ...initialProgress.logs,
          ],
        });
      }
      initialItems = await preloadInitialItemsWithPages(selectedStageLeads, needsStoredPages, 8);
    }

    await createPipelineRunRecord({
      runId,
      ownerId: options.ownerId,
      scopeId: options.scope.scopeId,
      scopeName: options.scope.name,
      triggerMode: options.triggerMode,
      aiMode: options.scope.aiMode,
      primaryModel: modelPolicy.defaultSystemModel,
      stageMode,
      currentPhase: initialProgress.currentPhase,
      checkpointTotal: initialItems?.length || 0,
      checkpointCompleted: 0,
      pendingLeadIds: initialPendingLeadIds,
    });

    await safeLogAudit({
      ownerId: options.ownerId,
      runId,
      scopeId: options.scope.scopeId,
      sheetCategory: 'runOverview',
      outcome: 'WORKED',
      phase: 'INIT',
      leadId: '',
      domain: '',
      companyName: options.scope.name,
      badge: stageMode.toUpperCase(),
      summary: `Started background ${getStageModeTitle(stageMode, options.importOnly)} for scope "${
        options.scope.name
      }" (${options.scope.aiMode}).`,
      errorReason: '',
      metricsText: `Trigger: ${options.triggerMode} · Applicable MCP connectors: ${
        applicableMcpsForScope.length
      } · Concurrency: ${options.scope.concurrency || 5}`,
      usedFallback: false,
      activeModel: modelPolicy.defaultSystemModel,
    });

    const idToken = await getRequiredIdToken();
    const startResp = await apiStartBackgroundJob({
      idToken,
      modelPolicy,
      signal: options.signal,
      payload: {
        runId,
        jobType: 'pipeline',
        scope: options.scope,
        allScopes: options.allScopes || [options.scope],
        activeRules: options.activeRules,
        customSources: options.customSources,
        mcpConnectors: options.mcpConnectors || [],
        modelPolicy,
        triggerMode: options.triggerMode,
        stageMode,
        overrideSourceIds: options.overrideSourceIds,
        existingDomains: options.existingDomains || [],
        initialItems,
        importOnly: Boolean(options.importOnly),
        reprocessCompleted: Boolean(options.reprocessCompleted),
        skipAlreadyEnriched: Boolean(options.skipAlreadyEnriched),
        forceEnrichAll: Boolean(options.forceEnrichAll),
        useApplicableMcpConnectors: useAllApplicableMcps,
        manualInput: options.manualInput || '',
        mcpAuthTokens: buildMcpTokensMap(options.mcpConnectors || []),
      },
    });

    await monitorAndSyncBackgroundJob({
      ownerId: options.ownerId,
      runId,
      scopeId: options.scope.scopeId,
      initialJob: startResp.job,
      signal: options.signal,
      onProgress: options.onProgress,
    });

    return runId;
  } catch (err) {
    const aborted =
      Boolean(options.signal.aborted) ||
      (err instanceof DOMException && err.name === 'AbortError');
    const msg = aborted
      ? 'Stopped before starting background job.'
      : err instanceof Error
        ? err.message
        : String(err);

    await updatePipelineRunRecord(runId, {
      status: aborted ? 'aborted' : 'failed',
      failedCount: aborted ? 0 : 1,
      modelNotice: msg.slice(0, 480),
      pendingLeadIds: initialPendingLeadIds,
    }).catch(() => {});

    options.onProgress({
      ...initialProgress,
      running: false,
      status: aborted ? 'aborted' : 'failed',
      phaseLabel: aborted ? 'Stopped by Operator' : 'Failed',
      failedCount: aborted ? 0 : 1,
      modelNotice: msg,
      logs: [
        {
          id: randomId('log'),
          timestamp: new Date().toLocaleTimeString('en-IN', { hour12: false }),
          phase: aborted ? 'PAUSED' : 'FATAL',
          status: aborted ? 'skipped' : 'failed',
          message: msg,
        },
        ...initialProgress.logs,
      ],
    });
    return runId;
  }
}

export async function resumeHarvestPipeline(options: ResumePipelineOptions): Promise<string> {
  const { runId, ownerId, scope } = options;
  const modelPolicy: ModelPolicyConfig = {
    defaultSystemModel: options.config.defaultSystemModel || 'gemini-3.5-flash-lite',
    fallbackEnabled: Boolean(options.config.fallbackEnabled),
    fallbackProvider: options.config.fallbackProvider || 'gemini',
    fallbackModel: options.config.fallbackModel || 'gemini-4-hydrogen',
  };

  await updatePipelineRunRecord(runId, { status: 'running' }).catch(() => {});

  const idToken = await getRequiredIdToken();
  let resumedJob: BackgroundJobProgress | null = null;

  try {
    const resp = await apiResumeBackgroundJob({
      runId,
      idToken,
      modelPolicy,
      signal: options.signal,
      payload: {
        scope,
        activeRules: options.activeRules,
        customSources: options.customSources,
        mcpConnectors: options.mcpConnectors || [],
        modelPolicy,
        mcpAuthTokens: buildMcpTokensMap(options.mcpConnectors || []),
      },
    });
    resumedJob = resp.job;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const missingCheckpoint = /404|not found|No saved checkpoint/i.test(msg);
    if (!missingCheckpoint) {
      throw err;
    }

    // Reconstruct checkpoint cleanly from Firestore when ephemeral disk checkpoint was cleared
    const existingRun = await fetchPipelineRunRecord(runId);
    const stageMode: PipelineStageMode =
      options.stageMode || existingRun?.stageMode || 'full_pipeline';
    const triggerMode: RunTriggerMode =
      options.triggerMode || existingRun?.triggerMode || 'daily_batch';
    const scopedLeads = (options.existingScopeLeads || []).filter(
      (l) => l.scopeId === scope.scopeId,
    );
    const pendingIdSet = new Set(existingRun?.pendingLeadIds || []);
    let remainingLeads =
      pendingIdSet.size > 0
        ? scopedLeads.filter((l) => pendingIdSet.has(l.leadId))
        : selectStageLeadsFromScope({
            existingScopeLeads: scopedLeads,
            scopeId: scope.scopeId,
            maxBatch: Math.min(500, Math.max(10, scope.maxLeadsPerRun || 100)),
            stageMode,
          });

    // If Stage 1 was running with zero saved leads or full_pipeline had partial leads, handle appropriately
    const isStage1Flow =
      stageMode === 'full_pipeline' || stageMode === 'stage_1_discover';
    let effectiveStageMode: PipelineStageMode = stageMode;
    let initialItems:
      | Array<{
          candidate: DiscoveredCandidate;
          existingLead?: LeadMasterRecord;
          storedPages?: CrawledPageData[];
        }>
      | undefined;

    if (remainingLeads.length > 0) {
      if (effectiveStageMode === 'full_pipeline') {
        effectiveStageMode = 'from_stage_2_to_4';
      }
      const needsStoredPages =
        effectiveStageMode === 'stage_3_audit' ||
        effectiveStageMode === 'stage_4_enrich' ||
        effectiveStageMode === 'from_stage_3_to_4';
      initialItems = await preloadInitialItemsWithPages(remainingLeads, needsStoredPages, 5);
    } else if (!isStage1Flow) {
      throw new Error(
        'All queued leads from this run have already finished processing.',
      );
    }

    const startResp = await apiStartBackgroundJob({
      idToken,
      modelPolicy,
      signal: options.signal,
      payload: {
        runId,
        jobType: 'pipeline',
        scope,
        allScopes: options.allScopes || [scope],
        activeRules: options.activeRules,
        customSources: options.customSources,
        mcpConnectors: options.mcpConnectors || [],
        modelPolicy,
        triggerMode,
        stageMode: effectiveStageMode,
        existingDomains: scopedLeads.map((l) => l.domain).filter(Boolean),
        initialItems,
        useApplicableMcpConnectors: true,
        mcpAuthTokens: buildMcpTokensMap(options.mcpConnectors || []),
      },
    });
    resumedJob = startResp.job;
  }

  if (resumedJob) {
    await monitorAndSyncBackgroundJob({
      ownerId,
      runId,
      scopeId: scope.scopeId,
      initialJob: resumedJob,
      signal: options.signal,
      onProgress: options.onProgress,
    });
  }

  return runId;
}

/**
 * Directly enriches a single pending (or previously audited) lead in-place by
 * reusing any stored crawl evidence (or crawling fresh if empty), scraping multiple
 * public forums for emails, mobile numbers, and annual turnover, running all
 * applicable MCP connectors for the lead's scope, and persisting to Firestore.
 */
export async function enrichSingleLeadDirect(params: {
  ownerId: string;
  lead: LeadMasterRecord;
  scope?: HarvestScopeRecord | null;
  config?: DailyConfigRecord | null;
  activeRules: GateRuleRecord[];
  mcpConnectors?: McpConnectorRecord[];
  signal?: AbortSignal;
}): Promise<EnrichmentBundle> {
  const isQualified =
    params.lead.qualificationTier === 'TIER_1_CLEAN' ||
    params.lead.qualificationTier === 'TIER_2_OVERCAP';
  if (!isQualified) {
    throw new Error('Enrichment is only available for qualified leads.');
  }

  const modelPolicy: ModelPolicyConfig = {
    defaultSystemModel: params.config?.defaultSystemModel || 'gemini-3.5-flash-lite',
    fallbackEnabled: Boolean(params.config?.fallbackEnabled),
    fallbackProvider: params.config?.fallbackProvider || 'gemini',
    fallbackModel: params.config?.fallbackModel || 'gemini-4-hydrogen',
  };

  let existingPages = await loadStoredPagesForLead(params.lead.leadId);
  let mxValid = Boolean(params.lead.mxValid);

  if (existingPages.length === 0) {
    try {
      const crawl = await apiFetchJson<CrawlResultPayload>('/api/pipeline/crawl', {
        method: 'POST',
        modelPolicy,
        signal: params.signal,
        body: { domain: params.lead.domain, modelPolicy },
      });
      existingPages = crawl.pages || [];
      mxValid = crawl.mxValid;
      if (existingPages.length > 0) {
        await persistCrawlEvidence({
          ownerId: params.ownerId,
          leadId: params.lead.leadId,
          mxValid,
          pages: existingPages,
        });
      }
    } catch {
      // Non-fatal: proceed to public forum enrichment even if website is unreachable
    }
  }

  const enrichment = await apiFetchJson<EnrichmentBundle>('/api/pipeline/enrich', {
    method: 'POST',
    modelPolicy,
    signal: params.signal,
    body: {
      domain: params.lead.domain,
      companyName: params.lead.companyName,
      location: params.lead.city || '',
      qualificationTier: params.lead.qualificationTier,
      isQualified: true,
      icpSegment: params.lead.icpSegment || 'ICP-01',
      estimatedTicketUsd: params.lead.estimatedTicketUsd || 0,
      estimatedHeadcount: params.lead.estimatedHeadcount || 15,
      mxValid,
      pages: existingPages,
      aiMode: params.scope?.aiMode || params.config?.aiMode || 'lite_hybrid',
      enableSearchGrounding: true,
      activeRules: params.activeRules,
      scopeId: params.scope?.scopeId || params.lead.scopeId,
      templateKey: params.scope?.templateKey,
      scopeName: params.scope?.name || 'Active Scope',
      scopeDescription: params.scope?.description || '',
      targetDomain: params.scope?.targetDomain || '',
      entityLabel: params.scope?.entityLabel || '',
      targetAudiences: params.scope?.targetAudiences || [],
      defaultPurposeCode: params.scope?.defaultPurposeCode || '',
      modelPolicy,
    },
  });

  await persistEnrichmentAndContacts({
    ownerId: params.ownerId,
    leadId: params.lead.leadId,
    scopeId: params.lead.scopeId,
    runId: params.lead.lastRunId || randomId('enr_run'),
    companyName: params.lead.companyName,
    domain: params.lead.domain,
    enrichment,
  });

  if (params.mcpConnectors && params.mcpConnectors.length > 0 && !params.signal?.aborted) {
    await runApplicableMcpConnectorsForLead({
      ownerId: params.ownerId,
      lead: {
        ...params.lead,
        pipelineStatus: 'ENRICHED',
        primaryEmail:
          params.lead.primaryEmail ||
          enrichment.contacts[0]?.email ||
          enrichment.companyEmails[0] ||
          '',
        primaryPhone:
          params.lead.primaryPhone ||
          enrichment.contacts[0]?.phone ||
          enrichment.companyPhones[0] ||
          '',
      },
      scope: params.scope,
      stage: 'stage_4_enrich',
      mcpConnectors: params.mcpConnectors,
      runAllApplicable: true,
      signal: params.signal,
    });
  }

  return enrichment;
}

/**
 * Enriches a batch of pending leads in the background on Node.js with persistent
 * checkpoints so browser throttling, reload, or pausing never repeats completed leads.
 */
export async function enrichPendingLeadsBatch(params: {
  ownerId: string;
  leads: LeadMasterRecord[];
  scope?: HarvestScopeRecord | null;
  config?: DailyConfigRecord | null;
  activeRules: GateRuleRecord[];
  mcpConnectors?: McpConnectorRecord[];
  signal?: AbortSignal;
  onProgress?: (status: BulkEnrichProgress) => void;
  onDeltasSynced?: () => void;
}): Promise<{ succeeded: number; failed: number; aborted?: boolean; runId?: string }> {
  const queue = params.leads.filter(
    (l) =>
      l.qualificationTier === 'TIER_1_CLEAN' ||
      l.qualificationTier === 'TIER_2_OVERCAP',
  );
  if (queue.length === 0) {
    return { succeeded: 0, failed: 0, aborted: false };
  }

  const runId = randomId('enr_batch');
  const scopeId = params.scope?.scopeId || queue[0].scopeId;
  const effectiveScope: HarvestScopeRecord = params.scope || {
    scopeId,
    ownerId: params.ownerId,
    name: 'Qualified Enrichment Batch',
    description: '',
    targetDomain: '',
    entityLabel: 'Company',
    templateKey: 'custom',
    defaultPurposeCode: '',
    aiMode: params.config?.aiMode || 'lite_hybrid',
    status: 'active',
    maxLeadsPerRun: queue.length,
    concurrency: 2,
    autoEnrichTier1And2: true,
    enableSearchGrounding: true,
    enabledSources: [],
    evaluatorPromptContext: '',
  };

  const modelPolicy: ModelPolicyConfig = {
    defaultSystemModel: params.config?.defaultSystemModel || 'gemini-3.5-flash-lite',
    fallbackEnabled: Boolean(params.config?.fallbackEnabled),
    fallbackProvider: params.config?.fallbackProvider || 'gemini',
    fallbackModel: params.config?.fallbackModel || 'gemini-4-hydrogen',
  };

  params.onProgress?.({
    runId,
    completed: 0,
    total: queue.length,
    succeeded: 0,
    failed: 0,
    currentDomain: queue[0].domain,
  });

  const initialItems = await preloadInitialItemsWithPages(queue, true, 5);
  const idToken = await getRequiredIdToken();
  const startResp = await apiStartBackgroundJob({
    idToken,
    modelPolicy,
    signal: params.signal,
    payload: {
      runId,
      jobType: 'enrich_pending_batch',
      scope: effectiveScope,
      allScopes: [effectiveScope],
      activeRules: params.activeRules,
      customSources: [],
      mcpConnectors: params.mcpConnectors || [],
      modelPolicy,
      triggerMode: 'stage_run',
      stageMode: 'stage_4_enrich',
      initialItems,
      useApplicableMcpConnectors: true,
      mcpAuthTokens: buildMcpTokensMap(params.mcpConnectors || []),
    },
  });

  const finalJob = await monitorAndSyncBackgroundJob({
    ownerId: params.ownerId,
    runId,
    scopeId,
    initialJob: startResp.job,
    signal: params.signal,
    onBatchProgress: params.onProgress,
    onDeltasSynced: params.onDeltasSynced,
  });

  return {
    runId,
    succeeded: finalJob?.enrichedCount ?? 0,
    failed: finalJob?.failedCount ?? 0,
    aborted: finalJob?.status === 'aborted',
  };
}

export async function resumeBatchEnrichJob(params: {
  ownerId: string;
  runId: string;
  fallbackLeads: LeadMasterRecord[];
  scope?: HarvestScopeRecord | null;
  config?: DailyConfigRecord | null;
  activeRules: GateRuleRecord[];
  mcpConnectors?: McpConnectorRecord[];
  signal?: AbortSignal;
  onProgress?: (status: BulkEnrichProgress) => void;
  onDeltasSynced?: () => void;
}): Promise<{ succeeded: number; failed: number; aborted?: boolean; runId: string }> {
  const modelPolicy: ModelPolicyConfig = {
    defaultSystemModel: params.config?.defaultSystemModel || 'gemini-3.5-flash-lite',
    fallbackEnabled: Boolean(params.config?.fallbackEnabled),
    fallbackProvider: params.config?.fallbackProvider || 'gemini',
    fallbackModel: params.config?.fallbackModel || 'gemini-4-hydrogen',
  };

  const idToken = await getRequiredIdToken();
  try {
    const resp = await apiResumeBackgroundJob({
      runId: params.runId,
      idToken,
      modelPolicy,
      signal: params.signal,
      payload: {
        scope: params.scope || undefined,
        activeRules: params.activeRules,
        mcpConnectors: params.mcpConnectors || [],
        modelPolicy,
        mcpAuthTokens: buildMcpTokensMap(params.mcpConnectors || []),
      },
    });

    const finalJob = await monitorAndSyncBackgroundJob({
      ownerId: params.ownerId,
      runId: params.runId,
      scopeId: resp.job.scopeId,
      initialJob: resp.job,
      signal: params.signal,
      onBatchProgress: params.onProgress,
      onDeltasSynced: params.onDeltasSynced,
    });
    return {
      runId: params.runId,
      succeeded: finalJob?.enrichedCount ?? resp.job.enrichedCount,
      failed: finalJob?.failedCount ?? resp.job.failedCount,
      aborted: finalJob?.status === 'aborted',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!/404|not found|No saved checkpoint/i.test(msg)) {
      throw err;
    }
    const pendingFallback = params.fallbackLeads.filter(
      (l) =>
        (l.qualificationTier === 'TIER_1_CLEAN' ||
          l.qualificationTier === 'TIER_2_OVERCAP') &&
        l.pipelineStatus !== 'ENRICHED',
    );
    const restarted = await enrichPendingLeadsBatch({
      ownerId: params.ownerId,
      leads: pendingFallback,
      scope: params.scope,
      config: params.config,
      activeRules: params.activeRules,
      mcpConnectors: params.mcpConnectors,
      signal: params.signal,
      onProgress: params.onProgress,
      onDeltasSynced: params.onDeltasSynced,
    });
    return {
      succeeded: restarted.succeeded,
      failed: restarted.failed,
      aborted: restarted.aborted,
      runId: restarted.runId || params.runId,
    };
  }
}
