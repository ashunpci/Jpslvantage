import { ALL_BUILTIN_SOURCE_IDS } from '../shared/catalog.ts';
import {
  selectLeadsForCriteriaReEnrichment,
  shouldExecuteStage4ForLead,
} from '../shared/leadOperations.ts';
import { getApplicableMcpConnectorsForScope } from '../shared/mcpApplicability.ts';
import { selectRelevantCrossScopeSources } from '../shared/relevantSources.ts';
import { detectScopeTargetingMode, isCrossBorderFxScope } from '../shared/scopeMode.ts';
import type {
  CrawledPageData,
  CrawlResultPayload,
  CustomSourceRecord,
  DailyConfigRecord,
  DiscoveredCandidate,
  DiscoverySourceStat,
  EnrichmentBundle,
  EvaluatedGateAudit,
  GateRuleRecord,
  HarvestScopeRecord,
  LeadMasterRecord,
  McpConnectorRecord,
  McpExecuteResponse,
  ModelPolicyConfig,
  PipelineStageMode,
  RunTriggerMode,
} from '../shared/types.ts';
import { auth } from './firebase.ts';
import {
  applyMcpExecutionToLead,
  createPipelineRunRecord,
  fetchLeadDossier,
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
import { apiFetchJson, apiFetchRunTechLogs } from './safeJson.ts';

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
          errorReason: result.ok ? '' : (result.error || result.summary || 'MCP execution failed').slice(0, 500),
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

function getStageModeTitle(stageMode: PipelineStageMode, importOnly?: boolean): string {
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
    const dossier = await fetchLeadDossier(leadId);
    return dossier.crawlEvidence.map((ev) => ({
      url: ev.url,
      subpath: ev.subpath,
      httpStatus: ev.httpStatus,
      sha256Hash: ev.sha256Hash,
      pageTitle: ev.pageTitle,
      extractedTextClean: ev.extractedTextClean,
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

  const progress: LivePipelineProgress = {
    runId,
    scopeId: options.scope.scopeId,
    scopeName: options.scope.name,
    stageMode,
    running: true,
    phaseLabel: getStageModeTitle(stageMode, options.importOnly),
    totalCandidates: 0,
    processedCandidates: 0,
    discoveredCount: 0,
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
    logs: [],
  };

  const runTraceHeaders = {
    'x-run-id': runId,
    'x-scope-id': options.scope.scopeId,
  };

  const flushRunTechLogs = async () => {
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) return;
      const resp = await apiFetchRunTechLogs({ runId, idToken });
      if (resp.ok && Array.isArray(resp.logs) && resp.logs.length > 0) {
        await savePipelineRunTechLogs({
          ownerId: options.ownerId,
          runId,
          scopeId: options.scope.scopeId,
          logs: resp.logs,
        });
      }
    } catch {
      // Non-fatal: run-level log persistence failure must never break pipeline completion
    }
  };

  const emit = (log?: Omit<LivePipelineLog, 'id' | 'timestamp'>) => {
    if (log) {
      progress.logs = [
        {
          id: randomId('log'),
          timestamp: new Date().toLocaleTimeString('en-IN', { hour12: false }),
          ...log,
        },
        ...progress.logs,
      ].slice(0, 140);
    }
    options.onProgress({ ...progress, logs: [...progress.logs] });
  };

  await createPipelineRunRecord({
    runId,
    ownerId: options.ownerId,
    scopeId: options.scope.scopeId,
    scopeName: options.scope.name,
    triggerMode: options.triggerMode,
    aiMode: options.scope.aiMode,
    primaryModel: modelPolicy.defaultSystemModel,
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
    summary: `Started ${getStageModeTitle(stageMode, options.importOnly)} for scope "${options.scope.name}" (${options.scope.aiMode}).`,
    errorReason: '',
    metricsText: `Trigger: ${options.triggerMode} · Applicable MCP connectors: ${applicableMcpsForScope.length} · Concurrency: ${options.scope.concurrency || 5}`,
    usedFallback: false,
    activeModel: modelPolicy.defaultSystemModel,
  });

  emit({
    phase: 'INIT',
    status: 'info',
    message: `Initialized ${getStageModeTitle(stageMode, options.importOnly)} for "${options.scope.name}"${
      applicableMcpsForScope.length > 0
        ? ` · ${applicableMcpsForScope.length} applicable MCP connector(s) active`
        : ''
    }.`,
  });

  try {
    const shouldRunStage1 =
      (stageMode === 'full_pipeline' || stageMode === 'stage_1_discover') &&
      (!options.uploadedCandidates || options.uploadedCandidates.length === 0);
    const shouldRunStage2 =
      !options.importOnly &&
      (stageMode === 'full_pipeline' ||
        stageMode === 'stage_2_crawl' ||
        stageMode === 'from_stage_2_to_4');
    const shouldRunStage3 =
      !options.importOnly &&
      (stageMode === 'full_pipeline' ||
        stageMode === 'stage_3_audit' ||
        stageMode === 'from_stage_2_to_4' ||
        stageMode === 'from_stage_3_to_4');
    const shouldRunStage4 =
      !options.importOnly &&
      (stageMode === 'full_pipeline' ||
        stageMode === 'stage_4_enrich' ||
        stageMode === 'from_stage_2_to_4' ||
        stageMode === 'from_stage_3_to_4');

    const existingLeadMap = new Map<string, LeadMasterRecord>();
    for (const l of options.existingScopeLeads || []) {
      if (l.scopeId === options.scope.scopeId) {
        existingLeadMap.set(l.leadId, l);
      }
    }

    let workItems: Array<{ candidate: DiscoveredCandidate; existingLead?: LeadMasterRecord }> = [];

    // --- CASE A: Direct Uploaded Leads (Skip Stage 1 Discovery -> Start at Stage 2) ---
    if (options.uploadedCandidates && options.uploadedCandidates.length > 0) {
      const uploaded = options.uploadedCandidates;
      progress.phaseLabel = options.importOnly
        ? 'Importing Uploaded Leads into Stage 2 Queue'
        : 'Ingesting Uploaded Leads for Direct Stage 2';
      progress.totalCandidates = uploaded.length;
      progress.discoveredCount = uploaded.length;
      emit({
        phase: 'UPLOAD',
        status: 'info',
        message: `Skipped Stage 1 Discovery · Upserting ${uploaded.length} uploaded lead(s) directly into "${options.scope.name}"...`,
      });

      const UPSERT_CHUNK = 10;
      for (let i = 0; i < uploaded.length; i += UPSERT_CHUNK) {
        if (options.signal.aborted) break;
        const chunk = uploaded.slice(i, i + UPSERT_CHUNK);
        await Promise.all(
          chunk.map(async (cand) => {
            try {
              const { isNew, leadId: persistedLeadId, skippedPermission } =
                await upsertDiscoveredLead({
                  ownerId: options.ownerId,
                  scopeId: options.scope.scopeId,
                  runId,
                  candidate: cand,
                });
              if (skippedPermission) {
                progress.dedupedCount += 1;
                return;
              }
              if (!isNew) progress.dedupedCount += 1;
              workItems.push({
                candidate: { ...cand, leadId: persistedLeadId },
                existingLead: existingLeadMap.get(persistedLeadId),
              });
              await safeLogAudit({
                ownerId: options.ownerId,
                runId,
                scopeId: options.scope.scopeId,
                sheetCategory: 'discoverySources',
                outcome: 'WORKED',
                phase: 'UPLOAD_DIRECT_STAGE2',
                leadId: persistedLeadId,
                domain: cand.domain,
                companyName: cand.companyName,
                badge: isNew ? 'UPLOADED' : 'UPDATED',
                summary: `Uploaded ${cand.domain} directly for Stage 2 (${cand.sourceName}).`,
                errorReason: '',
                metricsText: `Email: ${cand.email || '—'} · Phone: ${cand.phone || '—'}`,
                usedFallback: false,
                activeModel: 'upload-parser',
              });
            } catch (upsertErr) {
              progress.failedCount += 1;
              const msg = upsertErr instanceof Error ? upsertErr.message : String(upsertErr);
              emit({
                phase: 'UPLOAD',
                status: 'failed',
                domain: cand.domain,
                message: `Could not import ${cand.domain}: ${msg}`,
              });
            }
          }),
        );
      }

      emit({
        phase: 'UPLOAD',
        status: 'worked',
        message: `Imported ${workItems.length} uploaded lead(s) directly (${progress.dedupedCount} already in scope, updated).${
          options.importOnly ? ' Ready in Stage 2 queue.' : ' Starting Stage 2 immediately...'
        }`,
      });

      if (options.importOnly) {
        progress.processedCandidates = workItems.length;
      }
    } else if (shouldRunStage1) {
      // --- CASE B: STAGE 1 — Discovery & Deduplication ---
      progress.phaseLabel = 'Stage 1 — Discovery & Deduplication';
      const isManualOrReenrich =
        options.triggerMode === 'manual_domains' || options.triggerMode === 'single_reenrich';
      const isDailyBatch =
        options.triggerMode === 'daily_batch' || options.triggerMode === 'stage_run';

      const ownCustomSources = isManualOrReenrich
        ? []
        : options.customSources.filter(
            (cs) =>
              cs.scopeId === options.scope.scopeId &&
              cs.enabled &&
              (!options.overrideSourceIds || options.overrideSourceIds.includes(cs.sourceId)),
          );

      const relevantCrossScope =
        isManualOrReenrich || options.overrideSourceIds
          ? { sources: [], matches: [] }
          : selectRelevantCrossScopeSources({
              targetScope: options.scope,
              allScopes: options.allScopes || [options.scope],
              allCustomSources: options.customSources,
              maxExtraSources: 5,
            });

      const scopedCustomSources = [...ownCustomSources, ...relevantCrossScope.sources];

      const configuredBuiltinIds = (options.scope.enabledSources || []).filter((id) =>
        ALL_BUILTIN_SOURCE_IDS.includes(id),
      );

      const isDefaultJpsl =
        options.scope.scopeId === 'scope_jpsl_crossborder' ||
        options.scope.templateKey === 'jpsl_crossborder';

      const sourceIds = isManualOrReenrich
        ? []
        : isDailyBatch
          ? configuredBuiltinIds.length > 0 || scopedCustomSources.length > 0 || !isDefaultJpsl
            ? configuredBuiltinIds
            : [...ALL_BUILTIN_SOURCE_IDS]
          : options.overrideSourceIds ?? configuredBuiltinIds;

      const targetTotalLeads = isDailyBatch
        ? Math.min(500, Math.max(10, options.scope.maxLeadsPerRun || 100))
        : Math.min(500, Math.max(1, options.scope.maxLeadsPerRun || 25));

      const excludeDomains = isManualOrReenrich ? [] : options.existingDomains || [];

      const scopeContext = {
        scopeId: options.scope.scopeId,
        scopeName: options.scope.name,
        description: options.scope.description,
        targetDomain: options.scope.targetDomain,
        entityLabel: options.scope.entityLabel,
        templateKey: options.scope.templateKey,
        evaluatorPromptContext: options.scope.evaluatorPromptContext,
        enableSearchGrounding: options.scope.enableSearchGrounding ?? true,
        dailyEmailTarget: options.scope.dailyEmailTarget || 50,
        targetAudiences: options.scope.targetAudiences || [],
        icpSummaries: options.activeRules
          .filter((r) => r.category === 'ICP' && r.enabled && !r.isDeleted)
          .map((r) => `${r.code}: ${r.name} — ${r.description}`),
        exclusionSummaries: options.activeRules
          .filter((r) => r.category === 'EXCLUSION' && r.enabled && !r.isDeleted)
          .map((r) => `${r.code}: ${r.name} — ${r.description}`),
      };

      const targetingMode = detectScopeTargetingMode(options.scope);
      const entityModeLabel = targetingMode.isPersonOnly ? 'named people only' : 'operating companies only';
      const autoMatchedCount = relevantCrossScope.sources.length;
      emit({
        phase: 'STAGE 1',
        status: 'info',
        message: isManualOrReenrich
          ? 'Parsing manual domain batch...'
          : `Fetching all ${ownCustomSources.length} mandatory scope source URL${ownCustomSources.length === 1 ? '' : 's'}${
              autoMatchedCount > 0
                ? ` + ${autoMatchedCount} relevant saved source${autoMatchedCount === 1 ? '' : 's'}`
                : ''
            }${
              sourceIds.length > 0 ? ` + ${sourceIds.length} built-in source${sourceIds.length === 1 ? '' : 's'}` : ''
            } (harvesting ${entityModeLabel}, target: ${targetTotalLeads} net-new leads, skipping ${excludeDomains.length} already in this scope)...`,
      });

      type DiscoverApiResponse = {
        candidates: DiscoveredCandidate[];
        errors: string[];
        sourceStats: DiscoverySourceStat[];
        excludedSkippedCount?: number;
        mandatorySourcesCount?: number;
      };

      const runSeedBase = Date.now();
      const runningExcludeSet = new Set<string>(
        excludeDomains.map((d) => String(d || '').trim().toLowerCase()).filter(Boolean),
      );
      const seenLeadKeys = new Set<string>();
      const mandatoryBuckets = new Map<string, DiscoveredCandidate[]>();
      const mandatoryOrder = scopedCustomSources.map((c) => c.sourceId);
      const secondaryCandidates: DiscoveredCandidate[] = [];
      const allSourceStats: DiscoverySourceStat[] = [];
      let totalExcludedSkipped = 0;

      const dedupeKeyForCandidate = (cand: DiscoveredCandidate) =>
        targetingMode.isPersonOnly
          ? `${(cand.companyName || '').trim().toLowerCase()}|${(cand.domain || '').trim().toLowerCase()}`
          : (cand.domain || cand.leadId || '').trim().toLowerCase();

      const absorbCandidates = (list: DiscoveredCandidate[], bucketId?: string) => {
        let added = 0;
        for (const cand of list || []) {
          const key = dedupeKeyForCandidate(cand);
          if (!key || seenLeadKeys.has(key)) continue;
          seenLeadKeys.add(key);
          if (!targetingMode.isPersonOnly && cand.domain) {
            runningExcludeSet.add(cand.domain.trim().toLowerCase());
          }
          if (bucketId) {
            const arr = mandatoryBuckets.get(bucketId) || [];
            arr.push(cand);
            mandatoryBuckets.set(bucketId, arr);
          } else {
            secondaryCandidates.push(cand);
          }
          added += 1;
        }
        return added;
      };

      const recordSourceStats = async (stats: DiscoverySourceStat[]) => {
        for (const stat of stats || []) {
          allSourceStats.push(stat);
          if (stat.modelMeta?.usedFallback) {
            progress.usedFallback = true;
            progress.fallbackCount += 1;
            progress.modelNotice = stat.modelMeta.transparencySummary;
          }
          await safeLogAudit({
            ownerId: options.ownerId,
            runId,
            scopeId: options.scope.scopeId,
            sheetCategory: 'discoverySources',
            outcome: stat.outcome,
            phase: 'PHASE_1_DISCOVERY',
            leadId: '',
            domain: '',
            companyName: stat.sourceName,
            badge: stat.outcome === 'WORKED' ? 'SOURCE OK' : 'SOURCE FAILED',
            summary:
              stat.outcome === 'WORKED'
                ? `${stat.sourceName} returned ${stat.discoveredCount} net-new candidate ${
                    targetingMode.isPersonOnly ? 'people' : 'companies'
                  }.`
                : `${stat.sourceName} failed during discovery.`,
            errorReason: stat.errorReason || '',
            metricsText: `Pattern: ${stat.accessPattern} · Count: ${stat.discoveredCount}`,
            usedFallback: Boolean(stat.modelMeta?.usedFallback),
            activeModel: stat.modelMeta?.activeModel || stat.accessPattern,
          });

          emit({
            phase: 'STAGE 1',
            status: stat.outcome === 'WORKED' ? 'worked' : 'failed',
            message: `${stat.sourceName}: ${stat.discoveredCount} net-new candidates${
              stat.errorReason ? ` (${stat.errorReason})` : ''
            }`,
          });
        }
      };

      const invokeDiscoverChunk = async (chunkBody: Record<string, unknown>, timeoutMs = 52_000) =>
        apiFetchJson<DiscoverApiResponse>('/api/pipeline/discover', {
          method: 'POST',
          modelPolicy,
          signal: options.signal,
          extraHeaders: runTraceHeaders,
          maxAttempts: 2,
          timeoutMs,
          body: {
            runSeed: runSeedBase,
            enforceAllBuiltinSources: false,
            scopeContext,
            aiMode: options.scope.aiMode,
            modelPolicy,
            ...chunkBody,
          },
        });

      const currentCollectedCount = () => {
        let count = secondaryCandidates.length;
        for (const arr of mandatoryBuckets.values()) count += arr.length;
        return count;
      };

      if (isManualOrReenrich) {
        const manualResp = await invokeDiscoverChunk(
          {
            sourceIds: [],
            customSources: [],
            manualInput: options.manualInput || '',
            limitPerSource: targetTotalLeads,
            targetTotalLeads,
            excludeDomains: [],
            skipGapFill: true,
          },
          30_000,
        );
        totalExcludedSkipped += manualResp.excludedSkippedCount || 0;
        absorbCandidates(manualResp.candidates || []);
        await recordSourceStats(manualResp.sourceStats || []);
      } else {
        // 1a. Fetch EVERY mandatory scope custom source URL in fast chunks of 2 (concurrent on server)
        //     so no single HTTP call ever exceeds proxy timeouts and one failing source never kills the run.
        const CUSTOM_CHUNK_SIZE = 2;
        const perCustomQuota =
          scopedCustomSources.length > 0
            ? Math.min(45, Math.max(12, Math.ceil((targetTotalLeads * 1.25) / scopedCustomSources.length)))
            : 25;

        for (let i = 0; i < scopedCustomSources.length; i += CUSTOM_CHUNK_SIZE) {
          if (options.signal.aborted) break;
          const chunk = scopedCustomSources.slice(i, i + CUSTOM_CHUNK_SIZE);
          const chunkTarget = Math.max(perCustomQuota * chunk.length, 24);
          try {
            const chunkResp = await invokeDiscoverChunk(
              {
                sourceIds: [],
                customSources: chunk,
                manualInput: '',
                limitPerSource: perCustomQuota,
                targetTotalLeads: chunkTarget,
                excludeDomains: Array.from(runningExcludeSet),
                runSeed: runSeedBase + i,
                skipGapFill: true,
                deadlineMs: 36_000,
              },
              52_000,
            );
            totalExcludedSkipped += chunkResp.excludedSkippedCount || 0;
            for (const cand of chunkResp.candidates || []) {
              absorbCandidates([cand], cand.sourceId || chunk[0]?.sourceId);
            }
            await recordSourceStats(chunkResp.sourceStats || []);
          } catch (chunkErr) {
            if (options.signal.aborted) break;
            // Fallback: isolate each source in the failed chunk individually so a single slow URL never blocks siblings
            for (let sIdx = 0; sIdx < chunk.length; sIdx++) {
              if (options.signal.aborted) break;
              const singleSrc = chunk[sIdx];
              try {
                const singleResp = await invokeDiscoverChunk(
                  {
                    sourceIds: [],
                    customSources: [singleSrc],
                    manualInput: '',
                    limitPerSource: perCustomQuota,
                    targetTotalLeads: perCustomQuota,
                    excludeDomains: Array.from(runningExcludeSet),
                    runSeed: runSeedBase + i + sIdx + 17,
                    skipGapFill: true,
                    deadlineMs: 28_000,
                  },
                  42_000,
                );
                totalExcludedSkipped += singleResp.excludedSkippedCount || 0;
                for (const cand of singleResp.candidates || []) {
                  absorbCandidates([cand], cand.sourceId || singleSrc.sourceId);
                }
                await recordSourceStats(singleResp.sourceStats || []);
              } catch (singleErr) {
                if (options.signal.aborted) break;
                const reason =
                  singleErr instanceof Error
                    ? singleErr.message
                    : chunkErr instanceof Error
                      ? chunkErr.message
                      : String(singleErr);
                await recordSourceStats([
                  {
                    sourceId: singleSrc.sourceId,
                    sourceName: singleSrc.name,
                    accessPattern: singleSrc.accessPattern,
                    outcome: 'FAILED',
                    discoveredCount: 0,
                    errorReason: reason.slice(0, 500),
                  },
                ]);
              }
            }
          }
          progress.discoveredCount = Math.min(targetTotalLeads, currentCollectedCount());
          emit();
        }

        // 1a-comp. Mandatory Competitor Clientele Internet Scraping when scope lists competitors
        const configuredCompetitors = (options.scope.competitors || []).filter(
          (c) => typeof c === 'string' && c.trim().length > 0,
        );
        if (configuredCompetitors.length > 0 && !options.signal.aborted) {
          emit({
            phase: 'STAGE 1',
            status: 'info',
            message: `Scanning internet clienteles of ${configuredCompetitors.length} listed competitor(s) for matching leads...`,
          });
          try {
            const compResp = await apiFetchJson<{
              candidates: DiscoveredCandidate[];
              sourceStats: DiscoverySourceStat[];
            }>('/api/pipeline/discover-competitors', {
              method: 'POST',
              modelPolicy,
              signal: options.signal,
              extraHeaders: runTraceHeaders,
              maxAttempts: 2,
              timeoutMs: 48_000,
              body: {
                competitors: configuredCompetitors,
                scopeContext,
                maxPerCompetitor: Math.min(
                  18,
                  Math.max(6, Math.ceil(targetTotalLeads / Math.max(1, configuredCompetitors.length))),
                ),
                excludeDomains: Array.from(runningExcludeSet),
                aiMode: options.scope.aiMode,
                modelPolicy,
              },
            });
            if (!mandatoryOrder.includes('competitor_clientele')) {
              mandatoryOrder.push('competitor_clientele');
            }
            absorbCandidates(compResp.candidates || [], 'competitor_clientele');
            await recordSourceStats(compResp.sourceStats || []);
          } catch (compErr) {
            if (!options.signal.aborted) {
              emit({
                phase: 'STAGE 1',
                status: 'skipped',
                message: `Competitor clientele scan skipped (${
                  compErr instanceof Error ? compErr.message : String(compErr)
                }).`,
              });
            }
          }
          progress.discoveredCount = Math.min(targetTotalLeads, currentCollectedCount());
          emit();
        }

        // 1b. Built-in sources (when configured and still needed)
        const needMoreForBuiltins =
          !options.signal.aborted &&
          sourceIds.length > 0 &&
          (scopedCustomSources.length === 0 || currentCollectedCount() < targetTotalLeads);

        if (needMoreForBuiltins) {
          const remainingForBuiltins = Math.max(10, targetTotalLeads - currentCollectedCount());
          try {
            const builtinResp = await invokeDiscoverChunk(
              {
                sourceIds,
                customSources: [],
                manualInput: '',
                limitPerSource: remainingForBuiltins,
                targetTotalLeads: remainingForBuiltins,
                excludeDomains: Array.from(runningExcludeSet),
                runSeed: runSeedBase + 101,
                skipGapFill: false,
                deadlineMs: 40_000,
              },
              54_000,
            );
            totalExcludedSkipped += builtinResp.excludedSkippedCount || 0;
            absorbCandidates(builtinResp.candidates || []);
            await recordSourceStats(builtinResp.sourceStats || []);
          } catch (builtinErr) {
            if (!options.signal.aborted) {
              const reason = builtinErr instanceof Error ? builtinErr.message : String(builtinErr);
              await recordSourceStats([
                {
                  sourceId: 'builtin_sources_batch',
                  sourceName: `Built-In Directory Sources (${sourceIds.length})`,
                  accessPattern: 'BROWSER_SPA_GROUNDED',
                  outcome: 'FAILED',
                  discoveredCount: 0,
                  errorReason: reason.slice(0, 500),
                },
              ]);
            }
          }
          progress.discoveredCount = Math.min(targetTotalLeads, currentCollectedCount());
          emit();
        }

        // 1c. Gap-fill grounded audience discovery when mandatory custom sources yielded fewer than targetTotalLeads
        const shouldRunGapFill =
          !options.signal.aborted &&
          sourceIds.length === 0 &&
          currentCollectedCount() < targetTotalLeads &&
          (scopedCustomSources.length === 0 || (options.scope.enableSearchGrounding ?? true));

        if (shouldRunGapFill) {
          const remainingNeeded = Math.max(10, targetTotalLeads - currentCollectedCount());
          try {
            const gapResp = await invokeDiscoverChunk(
              {
                sourceIds: [],
                customSources: [],
                manualInput: '',
                limitPerSource: remainingNeeded,
                targetTotalLeads: remainingNeeded,
                excludeDomains: Array.from(runningExcludeSet),
                runSeed: runSeedBase + 202,
                skipGapFill: false,
                deadlineMs: 36_000,
              },
              50_000,
            );
            totalExcludedSkipped += gapResp.excludedSkippedCount || 0;
            absorbCandidates(gapResp.candidates || []);
            await recordSourceStats(gapResp.sourceStats || []);
          } catch (gapErr) {
            if (!options.signal.aborted) {
              const reason = gapErr instanceof Error ? gapErr.message : String(gapErr);
              emit({
                phase: 'STAGE 1',
                status: 'skipped',
                message: `Audience gap-fill skipped (${reason.slice(0, 180)}). Continuing with ${currentCollectedCount()} harvested candidate(s).`,
              });
            }
          }
        }
      }

      // Fair round-robin selection across all mandatory scope sources first, then secondary candidates
      const candidates: DiscoveredCandidate[] = [];
      if (isManualOrReenrich) {
        candidates.push(...secondaryCandidates);
      } else {
        const cursors = new Map<string, number>();
        for (const sid of mandatoryOrder) cursors.set(sid, 0);
        let progressed = true;
        while (candidates.length < targetTotalLeads && progressed) {
          progressed = false;
          for (const sid of mandatoryOrder) {
            if (candidates.length >= targetTotalLeads) break;
            const bucket = mandatoryBuckets.get(sid) || [];
            const idx = cursors.get(sid) || 0;
            if (idx < bucket.length) {
              candidates.push(bucket[idx]);
              cursors.set(sid, idx + 1);
              progressed = true;
            }
          }
        }
        for (const cand of secondaryCandidates) {
          if (candidates.length >= targetTotalLeads) break;
          candidates.push(cand);
        }
      }

      progress.totalCandidates = candidates.length;
      progress.discoveredCount = candidates.length;
      const skippedPrev = totalExcludedSkipped;
      emit({
        phase: 'STAGE 1',
        status: 'info',
        message: `Stage 1 complete: ${candidates.length} net-new candidates queued across ${allSourceStats.length} sources${
          skippedPrev > 0 ? ` (${skippedPrev} previously harvested domains skipped)` : ''
        }.`,
      });

      const UPSERT_CHUNK = 10;
      for (let i = 0; i < candidates.length; i += UPSERT_CHUNK) {
        if (options.signal.aborted) break;
        const chunk = candidates.slice(i, i + UPSERT_CHUNK);
        await Promise.all(
          chunk.map(async (cand) => {
            try {
              const { isNew, leadId: persistedLeadId, skippedPermission } =
                await upsertDiscoveredLead({
                  ownerId: options.ownerId,
                  scopeId: options.scope.scopeId,
                  runId,
                  candidate: cand,
                });
              if (skippedPermission) {
                progress.dedupedCount += 1;
                await safeLogAudit({
                  ownerId: options.ownerId,
                  runId,
                  scopeId: options.scope.scopeId,
                  sheetCategory: 'discoverySources',
                  outcome: 'SKIPPED',
                  phase: 'PHASE_1_UPSERT',
                  leadId: persistedLeadId,
                  domain: cand.domain,
                  companyName: cand.companyName,
                  badge: 'OTHER SCOPE',
                  summary: `Skipped ${cand.domain} because it already belongs to another scope outside your permissions.`,
                  errorReason: '',
                  metricsText: `Source: ${cand.sourceCategory}`,
                  usedFallback: false,
                  activeModel: 'deterministic',
                });
                return;
              }
              if (!isNew) progress.dedupedCount += 1;
              workItems.push({
                candidate: { ...cand, leadId: persistedLeadId },
                existingLead: existingLeadMap.get(persistedLeadId),
              });
              await safeLogAudit({
                ownerId: options.ownerId,
                runId,
                scopeId: options.scope.scopeId,
                sheetCategory: 'discoverySources',
                outcome: 'WORKED',
                phase: 'PHASE_1_UPSERT',
                leadId: persistedLeadId,
                domain: cand.domain,
                companyName: cand.companyName,
                badge: isNew ? 'NEW RECORD' : 'DEDUPED',
                summary: isNew
                  ? `Discovered ${cand.domain} via ${cand.sourceName}.`
                  : `Deduplicated ${cand.domain}; appended provenance from ${cand.sourceName}.`,
                errorReason: '',
                metricsText: `Source: ${cand.sourceCategory}`,
                usedFallback: false,
                activeModel: 'deterministic',
              });
            } catch (upsertErr) {
              const msg = upsertErr instanceof Error ? upsertErr.message : String(upsertErr);
              await safeLogAudit({
                ownerId: options.ownerId,
                runId,
                scopeId: options.scope.scopeId,
                sheetCategory: 'discoverySources',
                outcome: 'FAILED',
                phase: 'PHASE_1_UPSERT',
                leadId: cand.leadId,
                domain: cand.domain,
                companyName: cand.companyName,
                badge: 'UPSERT SKIPPED',
                summary: `Could not persist discovered candidate ${cand.domain}.`,
                errorReason: msg.slice(0, 500),
                metricsText: '',
                usedFallback: false,
                activeModel: 'deterministic',
              });
            }
          }),
        );
      }

      if (stageMode === 'stage_1_discover') {
        progress.processedCandidates = workItems.length;
        emit({
          phase: 'STAGE 1',
          status: 'worked',
          message: `Stage 1 finished: ${workItems.length} lead(s) saved as DISCOVERED and ready for Stage 2 Crawl.`,
        });
      }
    } else {
      // --- CASE C: Stage-Level Execution on Existing Scope Leads (Stage 2, Stage 3, Stage 4, 2->4, or 3->4) ---
      const scopedLeads = (options.existingScopeLeads || []).filter(
        (l) => l.scopeId === options.scope.scopeId,
      );
      const maxBatch = Math.min(500, Math.max(10, options.scope.maxLeadsPerRun || 100));
      let selectedLeads: LeadMasterRecord[] = [];

      if (options.targetLeadIds && options.targetLeadIds.length > 0) {
        selectedLeads = selectLeadsForCriteriaReEnrichment(scopedLeads, options.scope.scopeId, {
          mode: 'selected_ids',
          targetLeadIds: options.targetLeadIds,
          maxBatch: Math.max(maxBatch, options.targetLeadIds.length),
        });
      } else if (stageMode === 'stage_2_crawl' || stageMode === 'from_stage_2_to_4') {
        selectedLeads = options.reprocessCompleted
          ? scopedLeads
          : scopedLeads.filter(
              (l) => l.pipelineStatus === 'DISCOVERED' || l.pipelineStatus === 'FAILED',
            );
      } else if (stageMode === 'stage_3_audit') {
        selectedLeads = options.reprocessCompleted
          ? scopedLeads
          : scopedLeads.filter((l) => l.pipelineStatus === 'CRAWLED');
      } else if (stageMode === 'from_stage_3_to_4') {
        // Re-evaluate leads under the latest gates/criteria and run additional enrichment on qualifying leads
        selectedLeads = options.skipAlreadyEnriched
          ? scopedLeads.filter((l) => l.pipelineStatus !== 'ENRICHED')
          : scopedLeads;
      } else if (stageMode === 'stage_4_enrich') {
        selectedLeads = options.forceEnrichAll
          ? scopedLeads
          : options.reprocessCompleted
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

      if (!options.targetLeadIds || options.targetLeadIds.length === 0) {
        selectedLeads = selectedLeads.slice(0, maxBatch);
      }
      workItems = selectedLeads.map((lead) => ({
        candidate: candidateFromExistingLead(lead),
        existingLead: lead,
      }));
      progress.totalCandidates = workItems.length;
      emit({
        phase: 'QUEUE',
        status: workItems.length > 0 ? 'info' : 'skipped',
        message:
          workItems.length > 0
            ? `Queued ${workItems.length} existing lead(s) in "${options.scope.name}" for ${getStageModeTitle(stageMode)}.`
            : `No leads currently queued for ${getStageModeTitle(stageMode)}. Enable "Re-run already processed leads" or upload/discover leads first.`,
      });
    }

    // --- STAGES 2–4: Concurrent Worker Pool ---
    if ((shouldRunStage2 || shouldRunStage3 || shouldRunStage4) && workItems.length > 0) {
      progress.phaseLabel = getStageModeTitle(stageMode);
      emit();

      const queue = [...workItems];
      const workerCount = Math.min(
        Math.max(1, options.scope.concurrency || 5),
        5,
        Math.max(1, queue.length),
      );

      const processItem = async (item: {
        candidate: DiscoveredCandidate;
        existingLead?: LeadMasterRecord;
      }) => {
        if (options.signal.aborted) return;
        const cand = item.candidate;
        const existingLead = item.existingLead;

        try {
          let crawlPages: CrawledPageData[] = [];
          let mxValid = Boolean(existingLead?.mxValid);

          // --- STAGE 2: Forensic Crawl + Applicable Web-Research MCPs ---
          if (shouldRunStage2) {
            emit({
              phase: 'STAGE 2',
              status: 'info',
              domain: cand.domain,
              message: `Crawling 7 subpath groups + DNS MX for ${cand.domain}...`,
            });

            const crawl = await apiFetchJson<CrawlResultPayload>('/api/pipeline/crawl', {
              method: 'POST',
              modelPolicy,
              signal: options.signal,
              extraHeaders: runTraceHeaders,
              body: { domain: cand.domain, modelPolicy },
            });

            if (crawl.modelMeta?.usedFallback) {
              progress.usedFallback = true;
              progress.fallbackCount += 1;
              progress.modelNotice = crawl.modelMeta.transparencySummary;
            }

            crawlPages = crawl.pages || [];
            mxValid = Boolean(crawl.mxValid);

            await persistCrawlEvidence({
              ownerId: options.ownerId,
              leadId: cand.leadId,
              mxValid,
              pages: crawlPages,
            });
            progress.crawledCount += 1;

            const allCurrencies = Array.from(new Set(crawlPages.flatMap((p) => p.currencies || [])));
            const allEmails = Array.from(new Set(crawlPages.flatMap((p) => p.emails || [])));

            await safeLogAudit({
              ownerId: options.ownerId,
              runId,
              scopeId: options.scope.scopeId,
              sheetCategory: 'crawlEvidence',
              outcome: crawlPages.length > 0 ? 'WORKED' : 'FAILED',
              phase: 'PHASE_2_CRAWL',
              leadId: cand.leadId,
              domain: cand.domain,
              companyName: cand.companyName,
              badge: crawlPages.length > 0 ? `${crawlPages.length} PAGES` : 'UNREACHABLE',
              summary:
                crawlPages.length > 0
                  ? `Fetched ${crawlPages.map((p) => p.subpath).join(', ')}${crawl.supplementUsed ? ' (grounded supplement)' : ''}.`
                  : `No web pages reachable for ${cand.domain}.`,
              errorReason: crawlPages.length > 0 ? '' : 'All 7 subpath probes returned empty or non-200.',
              metricsText: `MX: ${mxValid ? 'VALID' : 'NONE'} · Currencies: ${allCurrencies.join(', ') || 'None'} · Emails: ${allEmails.length}`,
              usedFallback: Boolean(crawl.modelMeta?.usedFallback),
              activeModel: crawl.modelMeta?.activeModel || 'forensic-crawler',
            });

            emit({
              phase: 'STAGE 2',
              status: crawlPages.length > 0 ? 'worked' : 'skipped',
              domain: cand.domain,
              message: `Crawled ${cand.domain}: ${crawlPages.length} page(s), MX ${mxValid ? 'valid' : 'missing'}, ${allEmails.length} email(s).`,
            });

            // Run any Stage-2 applicable MCP connectors (e.g., Firecrawl, Exa, Tavily, Apify)
            if (options.mcpConnectors && options.mcpConnectors.length > 0 && !options.signal.aborted) {
              const stage2Lead: LeadMasterRecord = {
                ...(existingLead || {
                  leadId: cand.leadId,
                  ownerId: options.ownerId,
                  scopeId: options.scope.scopeId,
                  lastRunId: runId,
                  domain: cand.domain,
                  companyName: cand.companyName,
                  city: cand.city || '',
                  country: cand.country || 'India',
                  pipelineStatus: 'CRAWLED',
                  qualificationTier: 'PENDING',
                  icpSegment: '',
                  isExcluded: false,
                  isQualified: false,
                  triggeredExclusions: [],
                  matchedSignalsCount: 0,
                  discoverySourceCount: 1,
                  crawlPagesCount: crawlPages.length,
                  contactsCount: 0,
                  mxValid,
                  estimatedTicketUsd: 0,
                  estimatedHeadcount: 0,
                  annualSavingsUsd: 0,
                  annualSavingsInr: 0,
                  purposeCode: '',
                  legalName: '',
                  cin: '',
                  primaryEmail: cand.email || allEmails[0] || '',
                  primaryPhone: cand.phone || '',
                  summary: '',
                  lifecycleStage: 'ENRICHING',
                  usedFallback: false,
                  activeProvider: '',
                  activeModel: '',
                  modelNotice: '',
                }),
                pipelineStatus: 'CRAWLED',
                crawlPagesCount: crawlPages.length,
                mxValid,
              };
              const stage2Mcp = await runApplicableMcpConnectorsForLead({
                ownerId: options.ownerId,
                runId,
                lead: stage2Lead,
                scope: options.scope,
                stage: 'stage_2_crawl',
                mcpConnectors: options.mcpConnectors,
                runAllApplicable: useAllApplicableMcps,
                signal: options.signal,
              });
              if (stage2Mcp.succeeded > 0) {
                progress.mcpSyncedCount += stage2Mcp.succeeded;
                emit({
                  phase: 'STAGE 2',
                  status: 'worked',
                  domain: cand.domain,
                  message: `Stage 2 MCP (${stage2Mcp.connectorNames.join(', ')}) enriched ${cand.domain}.`,
                });
              }
            }
          }

          if (options.signal.aborted) return;

          // --- STAGE 3: Two-Layer Gate & Exclusion Audit ---
          let auditResult: EvaluatedGateAudit | null = null;
          if (shouldRunStage3) {
            if (!shouldRunStage2) {
              crawlPages = await loadStoredPagesForLead(cand.leadId);
              if (crawlPages.length === 0) {
                // Auto-crawl fallback if lead had no crawl evidence yet
                try {
                  const crawl = await apiFetchJson<CrawlResultPayload>('/api/pipeline/crawl', {
                    method: 'POST',
                    modelPolicy,
                    signal: options.signal,
                    extraHeaders: runTraceHeaders,
                    body: { domain: cand.domain, modelPolicy },
                  });
                  crawlPages = crawl.pages || [];
                  mxValid = Boolean(crawl.mxValid);
                  if (crawlPages.length > 0) {
                    await persistCrawlEvidence({
                      ownerId: options.ownerId,
                      leadId: cand.leadId,
                      mxValid,
                      pages: crawlPages,
                    });
                    progress.crawledCount += 1;
                  }
                } catch {
                  // Continue gate audit even if crawl fails
                }
              }
            }

            emit({
              phase: 'STAGE 3',
              status: 'info',
              domain: cand.domain,
              message: `Evaluating active rules & gates for ${cand.domain}...`,
            });

            const audit = await apiFetchJson<EvaluatedGateAudit>('/api/pipeline/evaluate', {
              method: 'POST',
              modelPolicy,
              signal: options.signal,
              extraHeaders: runTraceHeaders,
              body: {
                domain: cand.domain,
                companyName: cand.companyName,
                pages: crawlPages,
                aiMode: options.scope.aiMode,
                activeRules: options.activeRules,
                scopeId: options.scope.scopeId,
                templateKey: options.scope.templateKey,
                scopeName: options.scope.name,
                scopeDescription: options.scope.description,
                targetDomain: options.scope.targetDomain,
                entityLabel: options.scope.entityLabel,
                targetAudiences: options.scope.targetAudiences || [],
                evaluatorPromptContext: options.scope.evaluatorPromptContext,
                competitors: options.scope.competitors || [],
                existingCompetitorTags: cand.competitorTags || existingLead?.competitorTags,
                existingCompetitorEvidence:
                  cand.competitorEvidence || existingLead?.competitorEvidence,
                modelPolicy,
              },
            });

            auditResult = audit;

            if (audit.modelMeta.usedFallback) {
              progress.usedFallback = true;
              progress.fallbackCount += 1;
              progress.modelNotice = audit.modelMeta.transparencySummary;
            }

            await persistGateAudit({
              ownerId: options.ownerId,
              leadId: cand.leadId,
              scopeId: options.scope.scopeId,
              runId,
              audit,
            });

            if (audit.qualificationTier === 'TIER_1_CLEAN') progress.tier1Count += 1;
            else if (audit.qualificationTier === 'TIER_2_OVERCAP') progress.tier2Count += 1;
            else if (audit.qualificationTier === 'TIER_3_REVIEW') progress.tier3Count += 1;
            else progress.tier4Count += 1;

            const gateFlags = [
              audit.g1Pass ? 'G1' : '!G1',
              audit.g2Pass ? 'G2' : '!G2',
              audit.g3Pass ? 'G3' : '!G3',
              audit.g4Pass ? 'G4' : '!G4',
              audit.g5Pass ? 'G5' : '!G5',
              audit.g6Pass ? 'G6' : '!G6',
              audit.g7Pass ? 'G7' : '!G7',
            ].join(' ');

            await safeLogAudit({
              ownerId: options.ownerId,
              runId,
              scopeId: options.scope.scopeId,
              sheetCategory: 'gateAudit',
              outcome: audit.isQualified
                ? 'WORKED'
                : audit.qualificationTier === 'TIER_3_REVIEW'
                  ? 'SKIPPED'
                  : 'FAILED',
              phase: 'PHASE_3_AUDIT',
              leadId: cand.leadId,
              domain: cand.domain,
              companyName: cand.companyName,
              badge: audit.qualificationTier,
              summary: audit.rationale,
              errorReason: audit.triggeredExclusions.length
                ? `Triggered exclusions: ${audit.triggeredExclusions.join(', ')}`
                : '',
              metricsText: `${gateFlags} · Signals: ${audit.matchedSignals.length} · ICP: ${audit.icpSegment}`,
              usedFallback: audit.modelMeta.usedFallback,
              activeModel: audit.modelMeta.activeModel,
            });

            emit({
              phase: 'STAGE 3',
              status: audit.isQualified ? 'worked' : 'skipped',
              domain: cand.domain,
              message: `${cand.domain} -> ${audit.qualificationTier} (${audit.icpSegment}, ${audit.matchedSignals.length} signals)`,
            });
          }

          if (options.signal.aborted) return;

          // --- STAGE 4: Enrichment, Contacts & All Applicable MCP Connectors ---
          if (shouldRunStage4) {
            const effectiveTier =
              auditResult?.qualificationTier || existingLead?.qualificationTier || 'PENDING';
            const shouldEnrich = shouldExecuteStage4ForLead({
              stageMode,
              effectiveTier,
              existingPipelineStatus: existingLead?.pipelineStatus,
              autoEnrichTier1And2: options.scope.autoEnrichTier1And2,
              forceEnrichAll: options.forceEnrichAll,
              skipAlreadyEnriched: options.skipAlreadyEnriched,
            });

            if (shouldEnrich) {
              if (!shouldRunStage2 && !shouldRunStage3) {
                crawlPages = await loadStoredPagesForLead(cand.leadId);
                if (crawlPages.length === 0) {
                  try {
                    const crawl = await apiFetchJson<CrawlResultPayload>('/api/pipeline/crawl', {
                      method: 'POST',
                      modelPolicy,
                      signal: options.signal,
                      extraHeaders: runTraceHeaders,
                      body: { domain: cand.domain, modelPolicy },
                    });
                    crawlPages = crawl.pages || [];
                    mxValid = Boolean(crawl.mxValid);
                    if (crawlPages.length > 0) {
                      await persistCrawlEvidence({
                        ownerId: options.ownerId,
                        leadId: cand.leadId,
                        mxValid,
                        pages: crawlPages,
                      });
                    }
                  } catch {
                    // Proceed to public forum enrichment even if website is unreachable
                  }
                }
              }

              emit({
                phase: 'STAGE 4',
                status: 'info',
                domain: cand.domain,
                message: `Scraping public registries/forums & enriching ${cand.domain}...`,
              });

              const effectiveIcp = auditResult?.icpSegment || existingLead?.icpSegment || 'ICP-01';
              const effectiveTicket =
                auditResult?.estimatedTicketUsd ?? existingLead?.estimatedTicketUsd ?? 0;
              const effectiveHeadcount =
                auditResult?.estimatedHeadcount ?? existingLead?.estimatedHeadcount ?? 15;

              let enrichment: EnrichmentBundle | null = null;
              let enrichErrorMsg = '';
              for (let enrichTry = 0; enrichTry < 2; enrichTry++) {
                try {
                  enrichment = await apiFetchJson<EnrichmentBundle>('/api/pipeline/enrich', {
                    method: 'POST',
                    modelPolicy,
                    signal: options.signal,
                    extraHeaders: runTraceHeaders,
                    body: {
                      domain: cand.domain,
                      companyName: cand.companyName,
                      location: cand.city || '',
                      qualificationTier: effectiveTier,
                      isQualified: true,
                      icpSegment: effectiveIcp,
                      estimatedTicketUsd: effectiveTicket,
                      estimatedHeadcount: effectiveHeadcount,
                      mxValid,
                      pages: crawlPages,
                      aiMode: options.scope.aiMode,
                      enableSearchGrounding: options.scope.enableSearchGrounding,
                      activeRules: options.activeRules,
                      scopeId: options.scope.scopeId,
                      templateKey: options.scope.templateKey,
                      scopeName: options.scope.name,
                      scopeDescription: options.scope.description,
                      targetDomain: options.scope.targetDomain,
                      entityLabel: options.scope.entityLabel,
                      targetAudiences: options.scope.targetAudiences || [],
                      defaultPurposeCode: options.scope.defaultPurposeCode,
                      modelPolicy,
                    },
                  });
                  break;
                } catch (enrichErr) {
                  if (options.signal.aborted) return;
                  enrichErrorMsg =
                    enrichErr instanceof Error ? enrichErr.message : String(enrichErr);
                  if (enrichTry === 0) {
                    await new Promise((r) => setTimeout(r, 1200));
                  }
                }
              }

              if (enrichment) {
                if (enrichment.modelMeta.usedFallback) {
                  progress.usedFallback = true;
                  progress.fallbackCount += 1;
                  progress.modelNotice = enrichment.modelMeta.transparencySummary;
                }

                await persistEnrichmentAndContacts({
                  ownerId: options.ownerId,
                  leadId: cand.leadId,
                  scopeId: options.scope.scopeId,
                  runId,
                  companyName: cand.companyName,
                  domain: cand.domain,
                  enrichment,
                });

                progress.enrichedCount += 1;
                progress.contactsFoundCount += enrichment.contacts.length;

                const isFxScope = isCrossBorderFxScope(options.scope);
                await safeLogAudit({
                  ownerId: options.ownerId,
                  runId,
                  scopeId: options.scope.scopeId,
                  sheetCategory: 'leadEnrichment',
                  outcome: 'WORKED',
                  phase: 'PHASE_4_ENRICH',
                  leadId: cand.leadId,
                  domain: cand.domain,
                  companyName: cand.companyName,
                  badge: enrichment.purposeCode || 'ENRICHED',
                  summary: isFxScope
                    ? `${enrichment.legalName || cand.companyName}${enrichment.cin ? ` (${enrichment.cin})` : ''} · Turnover: ${enrichment.annualTurnover || 'Unverified'} · Savings $${enrichment.annualSavingsUsd.toLocaleString()}/yr`
                    : `${enrichment.legalName || cand.companyName} · ${enrichment.contacts.length} contact(s) · ${enrichment.companyEmails.length} email(s)`,
                  errorReason: '',
                  metricsText: `Emails: ${enrichment.companyEmails.length} · Phones: ${enrichment.companyPhones.length} · Sources: ${enrichment.forumSources.length}`,
                  usedFallback: enrichment.modelMeta.usedFallback,
                  activeModel: enrichment.modelMeta.activeModel,
                });

                await safeLogAudit({
                  ownerId: options.ownerId,
                  runId,
                  scopeId: options.scope.scopeId,
                  sheetCategory: 'leadContacts',
                  outcome: enrichment.contacts.length > 0 ? 'WORKED' : 'SKIPPED',
                  phase: 'PHASE_4_CONTACTS',
                  leadId: cand.leadId,
                  domain: cand.domain,
                  companyName: cand.companyName,
                  badge:
                    enrichment.contacts.length > 0
                      ? `${enrichment.contacts.length} CONTACTS`
                      : '0 CONTACTS',
                  summary:
                    enrichment.contacts.length > 0
                      ? enrichment.contacts
                          .map(
                            (c) =>
                              `${c.fullName} (${c.normalizedRole}${c.phone ? `, ${c.phone}` : ''}, ${c.emailConfidence})`,
                          )
                          .join('; ')
                      : 'No contacts passed target role filter.',
                  errorReason: '',
                  metricsText: `MX Valid: ${mxValid ? 'Yes' : 'No'} · Phones: ${enrichment.companyPhones.length}`,
                  usedFallback: enrichment.modelMeta.usedFallback,
                  activeModel: enrichment.modelMeta.activeModel,
                });

                await safeLogAudit({
                  ownerId: options.ownerId,
                  runId,
                  scopeId: options.scope.scopeId,
                  sheetCategory: 'leadMaster',
                  outcome: 'WORKED',
                  phase: 'COMPLETED',
                  leadId: cand.leadId,
                  domain: cand.domain,
                  companyName: cand.companyName,
                  badge: 'ENRICHED',
                  summary: isFxScope
                    ? `${effectiveTier} · ${enrichment.contacts.length} contacts · Turnover ${enrichment.annualTurnover || 'Unverified'} · $${enrichment.annualSavingsUsd.toLocaleString()}/yr`
                    : `${effectiveTier} · ${enrichment.contacts.length} contacts · ${effectiveIcp}`,
                  errorReason: '',
                  metricsText: isFxScope
                    ? `ICP: ${effectiveIcp} · Purpose: ${enrichment.purposeCode}`
                    : `Category: ${effectiveIcp}`,
                  usedFallback:
                    enrichment.modelMeta.usedFallback || Boolean(auditResult?.modelMeta.usedFallback),
                  activeModel: enrichment.modelMeta.activeModel,
                });

                emit({
                  phase: 'STAGE 4',
                  status: 'worked',
                  domain: cand.domain,
                  message: `Enriched ${cand.domain}: ${enrichment.contacts.length} contacts, ${enrichment.companyPhones.length} phone(s), turnover ${enrichment.annualTurnover || 'Unverified'}.`,
                });

                // Run ALL applicable MCP connectors for this scope at Stage 4
                if (options.mcpConnectors && options.mcpConnectors.length > 0 && !options.signal.aborted) {
                  const syntheticLead: LeadMasterRecord = {
                    leadId: cand.leadId,
                    ownerId: options.ownerId,
                    scopeId: options.scope.scopeId,
                    lastRunId: runId,
                    domain: cand.domain,
                    companyName: cand.companyName,
                    city: cand.city || '',
                    country: cand.country || 'India',
                    pipelineStatus: 'ENRICHED',
                    qualificationTier: effectiveTier,
                    icpSegment: effectiveIcp,
                    isExcluded: false,
                    isQualified: true,
                    triggeredExclusions: auditResult?.triggeredExclusions || [],
                    matchedSignalsCount:
                      auditResult?.matchedSignals.length ?? existingLead?.matchedSignalsCount ?? 0,
                    discoverySourceCount: existingLead?.discoverySourceCount || 1,
                    crawlPagesCount: crawlPages.length,
                    contactsCount: enrichment.contacts.length,
                    mxValid,
                    estimatedTicketUsd: effectiveTicket,
                    estimatedHeadcount: effectiveHeadcount,
                    annualSavingsUsd: enrichment.annualSavingsUsd,
                    annualSavingsInr: enrichment.annualSavingsInr,
                    purposeCode: enrichment.purposeCode,
                    legalName: enrichment.legalName,
                    cin: enrichment.cin,
                    primaryEmail:
                      enrichment.contacts[0]?.email ||
                      enrichment.companyEmails[0] ||
                      cand.email ||
                      '',
                    primaryPhone:
                      enrichment.contacts[0]?.phone ||
                      enrichment.companyPhones[0] ||
                      cand.phone ||
                      '',
                    summary: enrichment.pitchSummary,
                    lifecycleStage: existingLead?.lifecycleStage || 'QUALIFIED',
                    usedFallback: enrichment.modelMeta.usedFallback,
                    activeProvider: enrichment.modelMeta.activeProvider,
                    activeModel: enrichment.modelMeta.activeModel,
                    modelNotice: enrichment.modelMeta.transparencySummary,
                  };
                  const mcpOutcome = await runApplicableMcpConnectorsForLead({
                    ownerId: options.ownerId,
                    runId,
                    lead: syntheticLead,
                    scope: options.scope,
                    stage: 'stage_4_enrich',
                    mcpConnectors: options.mcpConnectors,
                    runAllApplicable: useAllApplicableMcps,
                    signal: options.signal,
                  });
                  if (mcpOutcome.succeeded > 0) {
                    progress.mcpSyncedCount += mcpOutcome.succeeded;
                    emit({
                      phase: 'STAGE 4',
                      status: 'worked',
                      domain: cand.domain,
                      message: `Synced ${cand.domain} across ${mcpOutcome.succeeded} applicable MCP connector(s): ${mcpOutcome.connectorNames.join(', ')}.`,
                    });
                  }
                }
              } else {
                await safeLogAudit({
                  ownerId: options.ownerId,
                  runId,
                  scopeId: options.scope.scopeId,
                  sheetCategory: 'leadEnrichment',
                  outcome: 'FAILED',
                  phase: 'PHASE_4_ENRICH_PENDING',
                  leadId: cand.leadId,
                  domain: cand.domain,
                  companyName: cand.companyName,
                  badge: 'ENRICH PENDING',
                  summary: `Enrichment deferred for ${cand.domain}; retry via Stage 4 or "Enrich Now".`,
                  errorReason: enrichErrorMsg.slice(0, 800),
                  metricsText: `Audit preserved: ${effectiveTier}`,
                  usedFallback: false,
                  activeModel: modelPolicy.defaultSystemModel,
                });
                emit({
                  phase: 'STAGE 4',
                  status: 'skipped',
                  domain: cand.domain,
                  message: `${cand.domain} audit saved (enrichment pending — run Stage 4 or click Enrich Now).`,
                });
              }
            } else if (auditResult) {
              const skippedBecauseAlreadyEnriched =
                stageMode === 'from_stage_3_to_4' &&
                Boolean(options.skipAlreadyEnriched) &&
                existingLead?.pipelineStatus === 'ENRICHED' &&
                (auditResult.qualificationTier === 'TIER_1_CLEAN' ||
                  auditResult.qualificationTier === 'TIER_2_OVERCAP');
              await safeLogAudit({
                ownerId: options.ownerId,
                runId,
                scopeId: options.scope.scopeId,
                sheetCategory: 'leadEnrichment',
                outcome: 'SKIPPED',
                phase: 'PHASE_4_ENRICH',
                leadId: cand.leadId,
                domain: cand.domain,
                companyName: cand.companyName,
                badge: skippedBecauseAlreadyEnriched ? 'ALREADY ENRICHED' : 'SKIPPED',
                summary: skippedBecauseAlreadyEnriched
                  ? `Re-audit passed (${auditResult.qualificationTier}); skipped re-enrichment because lead is already enriched.`
                  : `Enrichment skipped (${auditResult.qualificationTier} does not meet auto-enrich Tier 1/2 policy).`,
                errorReason: '',
                metricsText: `Auto-Enrich: ${options.scope.autoEnrichTier1And2 ? 'Tier 1 & 2' : 'Off'}`,
                usedFallback: false,
                activeModel: 'policy',
              });

              await safeLogAudit({
                ownerId: options.ownerId,
                runId,
                scopeId: options.scope.scopeId,
                sheetCategory: 'leadMaster',
                outcome: auditResult.qualificationTier === 'TIER_3_REVIEW' ? 'SKIPPED' : 'FAILED',
                phase: 'COMPLETED',
                leadId: cand.leadId,
                domain: cand.domain,
                companyName: cand.companyName,
                badge: auditResult.qualificationTier,
                summary: auditResult.rationale,
                errorReason: auditResult.triggeredExclusions.join(', '),
                metricsText: `ICP: ${auditResult.icpSegment}`,
                usedFallback: auditResult.modelMeta.usedFallback,
                activeModel: auditResult.modelMeta.activeModel,
              });
            }
          }
        } catch (err) {
          if (options.signal.aborted) return;
          const msg = err instanceof Error ? err.message : String(err);
          progress.failedCount += 1;
          await safeLogAudit({
            ownerId: options.ownerId,
            runId,
            scopeId: options.scope.scopeId,
            sheetCategory: 'leadMaster',
            outcome: 'FAILED',
            phase: 'PIPELINE_ERROR',
            leadId: cand.leadId,
            domain: cand.domain,
            companyName: cand.companyName,
            badge: 'ERROR',
            summary: `Pipeline stage failed for ${cand.domain}.`,
            errorReason: msg.slice(0, 900),
            metricsText: '',
            usedFallback: false,
            activeModel: modelPolicy.defaultSystemModel,
          });
          emit({
            phase: 'ERROR',
            status: 'failed',
            domain: cand.domain,
            message: `${cand.domain} failed: ${msg}`,
          });
        } finally {
          progress.processedCandidates += 1;
          emit();
        }
      };

      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (queue.length > 0 && !options.signal.aborted) {
            const next = queue.shift();
            if (next) await processItem(next);
          }
        }),
      );
    }

    const finalStatus = options.signal.aborted ? 'aborted' : 'completed';
    const finalModelNotice = progress.usedFallback
      ? `Fallback triggered ${progress.fallbackCount}x (${modelPolicy.fallbackProvider}:${modelPolicy.fallbackModel})`
      : `${getStageModeTitle(stageMode, options.importOnly)} · ${modelPolicy.defaultSystemModel}`;

    await safeLogAudit({
      ownerId: options.ownerId,
      runId,
      scopeId: options.scope.scopeId,
      sheetCategory: 'runOverview',
      outcome: finalStatus === 'completed' ? 'WORKED' : 'SKIPPED',
      phase: 'COMPLETE',
      leadId: '',
      domain: '',
      companyName: options.scope.name,
      badge: finalStatus.toUpperCase(),
      summary: `${getStageModeTitle(stageMode, options.importOnly)} ${finalStatus}: ${progress.discoveredCount} discovered/uploaded, ${progress.crawledCount} crawled, ${progress.tier1Count + progress.tier2Count} qualified, ${progress.enrichedCount} enriched, ${progress.contactsFoundCount} contacts, ${progress.mcpSyncedCount} MCP sync(s).`,
      errorReason: progress.failedCount > 0 ? `${progress.failedCount} record(s) failed.` : '',
      metricsText: finalModelNotice,
      usedFallback: progress.usedFallback,
      activeModel: progress.usedFallback
        ? modelPolicy.fallbackModel
        : modelPolicy.defaultSystemModel,
    });

    try {
      await updatePipelineRunRecord(runId, {
        status: finalStatus,
        discoveredCount: progress.discoveredCount,
        dedupedCount: progress.dedupedCount,
        crawledCount: progress.crawledCount,
        tier1Count: progress.tier1Count,
        tier2Count: progress.tier2Count,
        tier3Count: progress.tier3Count,
        tier4Count: progress.tier4Count,
        enrichedCount: progress.enrichedCount,
        contactsFoundCount: progress.contactsFoundCount,
        failedCount: progress.failedCount,
        usedFallback: progress.usedFallback,
        fallbackCount: progress.fallbackCount,
        fallbackProvider: progress.usedFallback ? modelPolicy.fallbackProvider : '',
        fallbackModel: progress.usedFallback ? modelPolicy.fallbackModel : '',
        modelNotice: finalModelNotice.slice(0, 480),
      });
    } catch {
      // Non-fatal: leads & audit trail are already persisted; do not mark a completed run as FATAL
    }

    progress.running = false;
    progress.phaseLabel =
      finalStatus === 'completed'
        ? `${getStageModeTitle(stageMode, options.importOnly)} — Completed`
        : 'Stopped by Operator';
    progress.modelNotice = finalModelNotice;
    await flushRunTechLogs();
    emit({
      phase: 'DONE',
      status: finalStatus === 'completed' ? 'worked' : 'skipped',
      message: `${getStageModeTitle(stageMode, options.importOnly)} ${finalStatus}.`,
    });

    return runId;
  } catch (fatalErr) {
    const msg = fatalErr instanceof Error ? fatalErr.message : String(fatalErr);
    await safeLogAudit({
      ownerId: options.ownerId,
      runId,
      scopeId: options.scope.scopeId,
      sheetCategory: 'runOverview',
      outcome: 'FAILED',
      phase: 'FATAL',
      leadId: '',
      domain: '',
      companyName: options.scope.name,
      badge: 'RUN FAILED',
      summary: 'Pipeline run terminated with an error.',
      errorReason: msg.slice(0, 900),
      metricsText: '',
      usedFallback: progress.usedFallback,
      activeModel: modelPolicy.defaultSystemModel,
    });
    try {
      await updatePipelineRunRecord(runId, {
        status: options.signal.aborted ? 'aborted' : 'failed',
        discoveredCount: progress.discoveredCount,
        dedupedCount: progress.dedupedCount,
        crawledCount: progress.crawledCount,
        tier1Count: progress.tier1Count,
        tier2Count: progress.tier2Count,
        tier3Count: progress.tier3Count,
        tier4Count: progress.tier4Count,
        enrichedCount: progress.enrichedCount,
        contactsFoundCount: progress.contactsFoundCount,
        failedCount: progress.failedCount + 1,
        modelNotice: msg.slice(0, 480),
      });
    } catch {
      // Never allow cleanup persistence failure to leave the UI stuck in running state
    }
    await flushRunTechLogs();
    progress.running = false;
    progress.phaseLabel = options.signal.aborted ? 'Stopped by Operator' : 'Failed';
    emit({
      phase: options.signal.aborted ? 'STOPPED' : 'FATAL',
      status: options.signal.aborted ? 'skipped' : 'failed',
      message: options.signal.aborted ? 'Run stopped by operator.' : msg,
    });
    return runId;
  }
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
 * Enriches a batch of pending leads in-place with controlled concurrency (2 workers)
 * so operators can resolve all pending enrichments with one click.
 */
export async function enrichPendingLeadsBatch(params: {
  ownerId: string;
  leads: LeadMasterRecord[];
  scope?: HarvestScopeRecord | null;
  config?: DailyConfigRecord | null;
  activeRules: GateRuleRecord[];
  mcpConnectors?: McpConnectorRecord[];
  signal?: AbortSignal;
  onProgress?: (status: {
    completed: number;
    total: number;
    succeeded: number;
    failed: number;
    currentDomain: string;
  }) => void;
}): Promise<{ succeeded: number; failed: number }> {
  const queue = params.leads.filter(
    (l) =>
      l.qualificationTier === 'TIER_1_CLEAN' ||
      l.qualificationTier === 'TIER_2_OVERCAP',
  );
  const total = queue.length;
  if (total === 0) {
    return { succeeded: 0, failed: 0 };
  }
  let completed = 0;
  let succeeded = 0;
  let failed = 0;

  const workers = Math.min(2, Math.max(1, total));
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (queue.length > 0 && !params.signal?.aborted) {
        const next = queue.shift();
        if (!next) break;
        params.onProgress?.({
          completed,
          total,
          succeeded,
          failed,
          currentDomain: next.domain,
        });
        try {
          await enrichSingleLeadDirect({
            ownerId: params.ownerId,
            lead: next,
            scope: params.scope,
            config: params.config,
            activeRules: params.activeRules,
            mcpConnectors: params.mcpConnectors,
            signal: params.signal,
          });
          succeeded += 1;
        } catch {
          failed += 1;
        } finally {
          completed += 1;
          params.onProgress?.({
            completed,
            total,
            succeeded,
            failed,
            currentDomain: next.domain,
          });
        }
      }
    }),
  );

  return { succeeded, failed };
}
