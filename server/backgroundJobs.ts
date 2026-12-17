import fs from 'node:fs';
import path from 'node:path';
import type {
  AiEvaluationMode,
  BackgroundJobProgress,
  BackgroundJobSnapshot,
  BackgroundJobType,
  BackgroundSyncDelta,
  CrawledPageData,
  CustomSourceRecord,
  DiscoveredCandidate,
  DiscoveryScopeContext,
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
  RunStatus,
  RunTriggerMode,
} from '../src/shared/types.ts';
import type { ServerEnrichmentProvider } from '../src/shared/enrichmentKeys.ts';
import { ALL_BUILTIN_SOURCE_IDS } from '../src/shared/catalog.ts';
import { shouldExecuteStage4ForLead } from '../src/shared/leadOperations.ts';
import { getApplicableMcpConnectorsForScope } from '../src/shared/mcpApplicability.ts';
import { selectRelevantCrossScopeSources } from '../src/shared/relevantSources.ts';
import { detectScopeTargetingMode, isCrossBorderFxScope } from '../src/shared/scopeMode.ts';
import { crawlDomainForensic } from './crawler.ts';
import {
  discoverCandidates,
  discoverCompetitorClienteleCandidates,
} from './discovery.ts';
import { enrichQualifiedLead } from './enricher.ts';
import { runWithServerEnrichmentConfig } from './enrichmentContext.ts';
import { evaluateLeadGates } from './evaluator.ts';
import { runWithRequestPrimaryKey } from './gemini.ts';
import { executeMcpToolForLead } from './mcpClient.ts';
import { logTechEvent, runWithTechLogContext } from './techLogger.ts';

export interface JobRuntimeSecrets {
  primaryApiKey?: string;
  fallbackApiKey?: string;
  enrichmentKeys?: Partial<Record<ServerEnrichmentProvider, string>>;
  disabledEnrichmentProviders?: ServerEnrichmentProvider[];
  mcpAuthTokens?: Record<string, string>;
}

export interface BackgroundWorkItem {
  candidate: DiscoveredCandidate;
  existingLead?: LeadMasterRecord;
  storedPages?: CrawledPageData[];
  upserted: boolean;
  stage2Done: boolean;
  stage2McpDone: boolean;
  stage3Done: boolean;
  stage4Done: boolean;
  stage4McpDone: boolean;
  completed: boolean;
  failed: boolean;
  crawlPages?: CrawledPageData[];
  mxValid?: boolean;
  auditResult?: EvaluatedGateAudit | null;
}

export interface Stage1Checkpoint {
  required: boolean;
  completed: boolean;
  isManualOrReenrich: boolean;
  runSeedBase: number;
  targetTotalLeads: number;
  isPersonOnly: boolean;
  scopedCustomSources: CustomSourceRecord[];
  builtinSourceIds: string[];
  competitors: string[];
  completedCustomSourceIds: string[];
  competitorsDone: boolean;
  builtinsDone: boolean;
  gapFillDone: boolean;
  runningExcludeDomains: string[];
  seenLeadKeys: string[];
  mandatoryOrder: string[];
  mandatoryBuckets: Record<string, DiscoveredCandidate[]>;
  secondaryCandidates: DiscoveredCandidate[];
  sourceStats: DiscoverySourceStat[];
  excludedSkippedCount: number;
}

export interface BackgroundJobRecord {
  version: 1;
  runId: string;
  ownerId: string;
  actorEmail: string;
  jobType: BackgroundJobType;
  scope: HarvestScopeRecord;
  allScopes: HarvestScopeRecord[];
  activeRules: GateRuleRecord[];
  customSources: CustomSourceRecord[];
  mcpConnectors: McpConnectorRecord[];
  modelPolicy: ModelPolicyConfig;
  triggerMode: RunTriggerMode;
  stageMode: PipelineStageMode;
  importOnly: boolean;
  reprocessCompleted: boolean;
  skipAlreadyEnriched: boolean;
  forceEnrichAll: boolean;
  useApplicableMcpConnectors: boolean;
  manualInput: string;
  excludeDomains: string[];
  status: RunStatus;
  running: boolean;
  phaseLabel: string;
  currentPhase: string;
  currentDomain?: string;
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
  fallbackProvider: string;
  fallbackModel: string;
  primaryModel: string;
  modelNotice: string;
  startedAt: string;
  updatedAt: string;
  stage1: Stage1Checkpoint;
  items: BackgroundWorkItem[];
  logs: BackgroundJobProgress['logs'];
  deltas: BackgroundSyncDelta[];
  nextDeltaSeq: number;
  lastSyncedSeq: number;
}

export interface BackgroundJobExecutors {
  discover: typeof discoverCandidates;
  discoverCompetitors: typeof discoverCompetitorClienteleCandidates;
  crawl: typeof crawlDomainForensic;
  evaluate: typeof evaluateLeadGates;
  enrich: typeof enrichQualifiedLead;
  executeMcp: typeof executeMcpToolForLead;
}

export interface StartBackgroundJobInput {
  runId: string;
  ownerId: string;
  actorEmail?: string;
  jobType?: BackgroundJobType;
  scope: HarvestScopeRecord;
  allScopes?: HarvestScopeRecord[];
  activeRules: GateRuleRecord[];
  customSources: CustomSourceRecord[];
  mcpConnectors?: McpConnectorRecord[];
  modelPolicy: ModelPolicyConfig;
  triggerMode: RunTriggerMode;
  stageMode?: PipelineStageMode;
  overrideSourceIds?: string[];
  existingDomains?: string[];
  initialItems?: Array<{
    candidate: DiscoveredCandidate;
    existingLead?: LeadMasterRecord;
    storedPages?: CrawledPageData[];
  }>;
  importOnly?: boolean;
  reprocessCompleted?: boolean;
  skipAlreadyEnriched?: boolean;
  forceEnrichAll?: boolean;
  useApplicableMcpConnectors?: boolean;
  manualInput?: string;
}

function sanitizeJobId(raw: string): string {
  const clean = String(raw || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
  if (!clean || clean.length > 128) {
    throw new Error('Invalid background job identifier.');
  }
  return clean;
}

function randomId(prefix: string): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${ts}_${rand}`;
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

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function toPublicProgress(job: BackgroundJobRecord): BackgroundJobProgress {
  const pendingLeadIds = job.items
    .filter((i) => !i.completed)
    .map((i) => i.candidate.leadId)
    .slice(0, 500);
  const completedLeadIds = job.items
    .filter((i) => i.completed)
    .map((i) => i.candidate.leadId)
    .slice(0, 500);
  const hasPendingStage1 = job.stage1.required && !job.stage1.completed;
  const hasPendingItems = pendingLeadIds.length > 0;
  const resumable =
    !job.running &&
    job.status !== 'completed' &&
    (hasPendingStage1 || hasPendingItems || job.items.length === 0);

  return {
    runId: job.runId,
    jobType: job.jobType,
    scopeId: job.scope.scopeId,
    scopeName: job.scope.name,
    stageMode: job.stageMode,
    triggerMode: job.triggerMode,
    status: job.status,
    running: job.running,
    phaseLabel: job.phaseLabel,
    currentPhase: job.currentPhase,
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
    fallbackProvider: job.fallbackProvider,
    fallbackModel: job.fallbackModel,
    primaryModel: job.primaryModel,
    modelNotice: job.modelNotice,
    currentDomain: job.currentDomain,
    pendingLeadIds,
    completedLeadIds,
    resumable,
    unsyncedDeltasCount: job.deltas.filter((d) => d.seq > job.lastSyncedSeq).length,
    lastSyncedSeq: job.lastSyncedSeq,
    latestDeltaSeq: Math.max(0, job.nextDeltaSeq - 1),
    updatedAt: job.updatedAt,
    startedAt: job.startedAt,
    logs: [...job.logs],
  };
}

export class BackgroundJobManager {
  private readonly jobsDir: string;
  private readonly jobs = new Map<string, BackgroundJobRecord>();
  private readonly abortControllers = new Map<string, AbortController>();
  private readonly runtimeSecrets = new Map<string, JobRuntimeSecrets>();
  private readonly activeExecutions = new Map<string, Promise<void>>();
  private readonly executors: BackgroundJobExecutors;

  constructor(options?: { jobsDir?: string; executors?: Partial<BackgroundJobExecutors> }) {
    this.jobsDir = path.resolve(
      options?.jobsDir || path.join(process.cwd(), '.vantage-jobs'),
    );
    this.executors = {
      discover: options?.executors?.discover || discoverCandidates,
      discoverCompetitors:
        options?.executors?.discoverCompetitors || discoverCompetitorClienteleCandidates,
      crawl: options?.executors?.crawl || crawlDomainForensic,
      evaluate: options?.executors?.evaluate || evaluateLeadGates,
      enrich: options?.executors?.enrich || enrichQualifiedLead,
      executeMcp: options?.executors?.executeMcp || executeMcpToolForLead,
    };
    this.ensureJobsDir();
    this.loadPersistedJobsFromDisk();
  }

  private ensureJobsDir(): void {
    try {
      fs.mkdirSync(this.jobsDir, { recursive: true });
    } catch {
      // Non-fatal if read-only; job continues in RAM
    }
  }

  private jobFilePath(runId: string): string {
    const safeId = sanitizeJobId(runId);
    const resolved = path.resolve(this.jobsDir, `${safeId}.json`);
    if (!resolved.startsWith(this.jobsDir + path.sep)) {
      throw new Error('Invalid job checkpoint path.');
    }
    return resolved;
  }

  private persistJob(job: BackgroundJobRecord): void {
    job.updatedAt = new Date().toISOString();
    try {
      this.ensureJobsDir();
      const target = this.jobFilePath(job.runId);
      const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
      // Strictly serialize non-secret job checkpoint data; runtimeSecrets live ONLY in RAM.
      fs.writeFileSync(tmp, JSON.stringify(job), 'utf8');
      fs.renameSync(tmp, target);
    } catch {
      // Ignore disk write failure on constrained filesystems; in-memory state stays intact
    }
  }

  private loadPersistedJobsFromDisk(): void {
    try {
      if (!fs.existsSync(this.jobsDir)) return;
      const entries = fs.readdirSync(this.jobsDir);
      for (const name of entries) {
        if (!name.endsWith('.json')) continue;
        const full = path.resolve(this.jobsDir, name);
        if (!full.startsWith(this.jobsDir + path.sep)) continue;
        try {
          const raw = fs.readFileSync(full, 'utf8');
          const parsed = JSON.parse(raw) as BackgroundJobRecord;
          if (!parsed || !parsed.runId || !parsed.scope?.scopeId) continue;
          if (parsed.running || parsed.status === 'running') {
            parsed.running = false;
            parsed.status = 'aborted';
            parsed.phaseLabel = 'Paused at Checkpoint (Ready to Resume)';
            this.persistJob(parsed);
          }
          this.jobs.set(parsed.runId, parsed);
        } catch {
          // Skip corrupt checkpoint file
        }
      }
    } catch {
      // Ignore startup scan errors
    }
  }

  private pushLog(
    job: BackgroundJobRecord,
    log?: Omit<BackgroundJobProgress['logs'][number], 'id' | 'timestamp'>,
  ): void {
    if (!log) return;
    job.logs = [
      {
        id: randomId('log'),
        timestamp: new Date().toLocaleTimeString('en-IN', { hour12: false }),
        ...log,
      },
      ...job.logs,
    ].slice(0, 140);
  }

  private pushDelta(
    job: BackgroundJobRecord,
    delta: Omit<BackgroundSyncDelta, 'seq' | 'timestamp'>,
  ): void {
    const seq = job.nextDeltaSeq++;
    job.deltas.push({
      seq,
      timestamp: new Date().toISOString(),
      ...delta,
    });
    // Bound in-memory/on-disk delta history once synced, keeping unsynced deltas intact
    if (job.deltas.length > 1500) {
      const pruned = job.deltas.filter((d) => d.seq > job.lastSyncedSeq);
      job.deltas = pruned.length <= 1500 ? pruned : job.deltas.slice(-1500);
    }
  }

  private buildInitialStage1(input: StartBackgroundJobInput, stageMode: PipelineStageMode): Stage1Checkpoint {
    const isManualOrReenrich =
      input.triggerMode === 'manual_domains' || input.triggerMode === 'single_reenrich';
    const isDailyBatch =
      input.triggerMode === 'daily_batch' || input.triggerMode === 'stage_run';
    const shouldRunStage1 =
      input.jobType !== 'enrich_pending_batch' &&
      (stageMode === 'full_pipeline' || stageMode === 'stage_1_discover') &&
      (!input.initialItems || input.initialItems.length === 0);

    const ownCustomSources = isManualOrReenrich
      ? []
      : (input.customSources || []).filter(
          (cs) =>
            cs.scopeId === input.scope.scopeId &&
            cs.enabled &&
            (!input.overrideSourceIds || input.overrideSourceIds.includes(cs.sourceId)),
        );

    const relevantCrossScope =
      isManualOrReenrich || input.overrideSourceIds
        ? { sources: [], matches: [] }
        : selectRelevantCrossScopeSources({
            targetScope: input.scope,
            allScopes: input.allScopes?.length ? input.allScopes : [input.scope],
            allCustomSources: input.customSources || [],
            maxExtraSources: 5,
          });

    const scopedCustomSources = [...ownCustomSources, ...relevantCrossScope.sources];

    const configuredBuiltinIds = (input.scope.enabledSources || []).filter((id) =>
      ALL_BUILTIN_SOURCE_IDS.includes(id),
    );
    const isDefaultJpsl =
      input.scope.scopeId === 'scope_jpsl_crossborder' ||
      input.scope.templateKey === 'jpsl_crossborder';

    const builtinSourceIds = isManualOrReenrich
      ? []
      : isDailyBatch
        ? configuredBuiltinIds.length > 0 || scopedCustomSources.length > 0 || !isDefaultJpsl
          ? configuredBuiltinIds
          : [...ALL_BUILTIN_SOURCE_IDS]
        : input.overrideSourceIds ?? configuredBuiltinIds;

    const targetTotalLeads = isDailyBatch
      ? Math.min(500, Math.max(10, input.scope.maxLeadsPerRun || 100))
      : Math.min(500, Math.max(1, input.scope.maxLeadsPerRun || 25));

    const excludeDomains = isManualOrReenrich ? [] : input.existingDomains || [];
    const targetingMode = detectScopeTargetingMode(input.scope);

    return {
      required: shouldRunStage1,
      completed: !shouldRunStage1,
      isManualOrReenrich,
      runSeedBase: Date.now(),
      targetTotalLeads,
      isPersonOnly: targetingMode.isPersonOnly,
      scopedCustomSources,
      builtinSourceIds,
      competitors: (input.scope.competitors || []).filter(
        (c) => typeof c === 'string' && c.trim().length > 0,
      ),
      completedCustomSourceIds: [],
      competitorsDone: false,
      builtinsDone: false,
      gapFillDone: false,
      runningExcludeDomains: Array.from(
        new Set(
          excludeDomains.map((d) => String(d || '').trim().toLowerCase()).filter(Boolean),
        ),
      ),
      seenLeadKeys: [],
      mandatoryOrder: scopedCustomSources.map((s) => s.sourceId),
      mandatoryBuckets: {},
      secondaryCandidates: [],
      sourceStats: [],
      excludedSkippedCount: 0,
    };
  }

  startJob(input: StartBackgroundJobInput, secrets: JobRuntimeSecrets = {}): BackgroundJobProgress {
    const runId = sanitizeJobId(input.runId);
    const jobType: BackgroundJobType = input.jobType || 'pipeline';
    const stageMode: PipelineStageMode =
      jobType === 'enrich_pending_batch'
        ? 'stage_4_enrich'
        : input.stageMode || 'full_pipeline';

    const existing = this.jobs.get(runId);
    if (existing?.running) {
      return toPublicProgress(existing);
    }

    const stage1 = this.buildInitialStage1(input, stageMode);
    const items: BackgroundWorkItem[] = (input.initialItems || []).map((entry) => ({
      candidate: entry.candidate,
      existingLead: entry.existingLead,
      storedPages: entry.storedPages,
      upserted: input.triggerMode !== 'uploaded_stage2',
      stage2Done: false,
      stage2McpDone: false,
      stage3Done: false,
      stage4Done: false,
      stage4McpDone: false,
      completed: false,
      failed: false,
    }));

    const nowIso = new Date().toISOString();
    const record: BackgroundJobRecord = {
      version: 1,
      runId,
      ownerId: input.ownerId,
      actorEmail: input.actorEmail || '',
      jobType,
      scope: input.scope,
      allScopes: input.allScopes || [input.scope],
      activeRules: input.activeRules || [],
      customSources: input.customSources || [],
      mcpConnectors: input.mcpConnectors || [],
      modelPolicy: {
        defaultSystemModel: input.modelPolicy?.defaultSystemModel || 'gemini-3.5-flash-lite',
        fallbackEnabled: Boolean(input.modelPolicy?.fallbackEnabled),
        fallbackProvider: input.modelPolicy?.fallbackProvider || 'gemini',
        fallbackModel: input.modelPolicy?.fallbackModel || 'gemini-4-hydrogen',
      },
      triggerMode: input.triggerMode,
      stageMode,
      importOnly: Boolean(input.importOnly),
      reprocessCompleted: Boolean(input.reprocessCompleted),
      skipAlreadyEnriched: Boolean(input.skipAlreadyEnriched),
      forceEnrichAll: Boolean(input.forceEnrichAll),
      useApplicableMcpConnectors: input.useApplicableMcpConnectors !== false,
      manualInput: input.manualInput || '',
      excludeDomains: input.existingDomains || [],
      status: 'running',
      running: true,
      phaseLabel:
        jobType === 'enrich_pending_batch'
          ? 'Background Batch Enrichment (Stage 4)'
          : getStageModeTitle(stageMode, input.importOnly),
      currentPhase: stage1.required ? 'STAGE_1_DISCOVER' : stageMode.toUpperCase(),
      totalCandidates: items.length,
      processedCandidates: 0,
      discoveredCount: input.triggerMode === 'uploaded_stage2' ? items.length : 0,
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
      fallbackProvider: '',
      fallbackModel: '',
      primaryModel: input.modelPolicy?.defaultSystemModel || 'gemini-3.5-flash-lite',
      modelNotice: `System default (${input.modelPolicy?.defaultSystemModel || 'gemini-3.5-flash-lite'})`,
      startedAt: nowIso,
      updatedAt: nowIso,
      stage1,
      items,
      logs: [],
      deltas: [],
      nextDeltaSeq: 1,
      lastSyncedSeq: 0,
    };

    const applicableMcps = getApplicableMcpConnectorsForScope(
      record.mcpConnectors,
      record.scope,
      {
        requireAutoRun: !record.useApplicableMcpConnectors,
        requireRunnableTool: true,
        allowCrossScopeAll: true,
      },
    );

    this.pushLog(record, {
      phase: 'INIT',
      status: 'info',
      message: `Started background ${
        jobType === 'enrich_pending_batch'
          ? `enrichment for ${items.length} lead(s)`
          : getStageModeTitle(stageMode, record.importOnly)
      } on "${record.scope.name}"${
        applicableMcps.length > 0 ? ` · ${applicableMcps.length} MCP connector(s)` : ''
      }.`,
    });

    this.jobs.set(runId, record);
    this.runtimeSecrets.set(runId, secrets);
    this.persistJob(record);
    this.launchExecution(record);

    return toPublicProgress(record);
  }

  resumeJob(
    runId: string,
    secrets?: JobRuntimeSecrets,
    overrides?: {
      activeRules?: GateRuleRecord[];
      customSources?: CustomSourceRecord[];
      mcpConnectors?: McpConnectorRecord[];
      modelPolicy?: ModelPolicyConfig;
      scope?: HarvestScopeRecord;
    },
  ): BackgroundJobProgress {
    const cleanId = sanitizeJobId(runId);
    const job = this.jobs.get(cleanId);
    if (!job) {
      throw new Error(`No saved checkpoint found for run "${cleanId}".`);
    }
    if (job.running) {
      return toPublicProgress(job);
    }

    const hasPendingStage1 = job.stage1.required && !job.stage1.completed;
    const pendingCount = job.items.filter((i) => !i.completed).length;
    if (job.status === 'completed' || (!hasPendingStage1 && pendingCount === 0 && job.items.length > 0)) {
      throw new Error(`Run "${cleanId}" has already completed all queued items.`);
    }

    if (overrides?.scope) job.scope = overrides.scope;
    if (overrides?.activeRules) job.activeRules = overrides.activeRules;
    if (overrides?.customSources) job.customSources = overrides.customSources;
    if (overrides?.mcpConnectors) job.mcpConnectors = overrides.mcpConnectors;
    if (overrides?.modelPolicy) job.modelPolicy = overrides.modelPolicy;

    if (secrets) {
      const prevSecrets = this.runtimeSecrets.get(cleanId) || {};
      this.runtimeSecrets.set(cleanId, {
        ...prevSecrets,
        ...secrets,
        enrichmentKeys: {
          ...(prevSecrets.enrichmentKeys || {}),
          ...(secrets.enrichmentKeys || {}),
        },
        mcpAuthTokens: {
          ...(prevSecrets.mcpAuthTokens || {}),
          ...(secrets.mcpAuthTokens || {}),
        },
      });
    }

    const completedCount = job.items.filter((i) => i.completed).length;
    job.processedCandidates = completedCount;
    job.running = true;
    job.status = 'running';
    job.phaseLabel = hasPendingStage1
      ? `Resuming Stage 1 (${job.stage1.completedCustomSourceIds.length} source(s) done)`
      : `Resuming ${
          job.jobType === 'enrich_pending_batch'
            ? 'Batch Enrichment'
            : getStageModeTitle(job.stageMode, job.importOnly)
        } (${completedCount}/${job.items.length} done)`;

    this.pushLog(job, {
      phase: 'RESUME',
      status: 'info',
      message: hasPendingStage1
        ? `Resuming Stage 1 from checkpoint (skipping ${job.stage1.completedCustomSourceIds.length} completed source(s), ${job.stage1.secondaryCandidates.length} already collected)...`
        : `Resuming from checkpoint at #${completedCount + 1}/${job.items.length} (skipping ${completedCount} completed lead(s)).`,
    });

    this.persistJob(job);
    this.launchExecution(job);

    return toPublicProgress(job);
  }

  async stopJob(runId: string): Promise<BackgroundJobProgress | null> {
    const cleanId = sanitizeJobId(runId);
    const job = this.jobs.get(cleanId);
    if (!job) return null;

    const controller = this.abortControllers.get(cleanId);
    if (controller && !controller.signal.aborted) {
      controller.abort();
    }

    const execPromise = this.activeExecutions.get(cleanId);
    if (execPromise) {
      await Promise.race([execPromise, sleep(2500)]);
    }

    if (job.running) {
      job.running = false;
      job.status = 'aborted';
      job.phaseLabel = 'Paused at Checkpoint (Ready to Resume)';
      this.persistJob(job);
    }

    return toPublicProgress(job);
  }

  ackSync(runId: string, syncedSeq: number): BackgroundJobProgress | null {
    const cleanId = sanitizeJobId(runId);
    const job = this.jobs.get(cleanId);
    if (!job) return null;
    const numericSeq = Math.max(0, Math.floor(Number(syncedSeq) || 0));
    if (numericSeq > job.lastSyncedSeq) {
      job.lastSyncedSeq = numericSeq;
      if (!job.running && job.deltas.every((d) => d.seq <= job.lastSyncedSeq)) {
        job.deltas = [];
      } else if (job.deltas.length > 400) {
        job.deltas = job.deltas.filter((d) => d.seq > job.lastSyncedSeq);
      }
      this.persistJob(job);
    }
    return toPublicProgress(job);
  }

  dismissJob(runId: string): boolean {
    const cleanId = sanitizeJobId(runId);
    const job = this.jobs.get(cleanId);
    if (!job || job.running) return false;
    this.jobs.delete(cleanId);
    this.runtimeSecrets.delete(cleanId);
    try {
      const target = this.jobFilePath(cleanId);
      if (fs.existsSync(target)) {
        fs.unlinkSync(target);
      }
    } catch {
      // Ignore cleanup error
    }
    return true;
  }

  getJobSnapshot(runId: string, sinceSeq = 0): BackgroundJobSnapshot | null {
    const cleanId = sanitizeJobId(runId);
    const job = this.jobs.get(cleanId);
    if (!job) return null;
    const minSeq = Math.max(0, Math.floor(Number(sinceSeq) || 0));
    return {
      ok: true,
      job: toPublicProgress(job),
      deltas: job.deltas.filter((d) => d.seq > minSeq),
    };
  }

  getJobOwnerId(runId: string): string | null {
    try {
      const cleanId = sanitizeJobId(runId);
      return this.jobs.get(cleanId)?.ownerId || null;
    } catch {
      return null;
    }
  }

  getJobScopeId(runId: string): string | null {
    try {
      const cleanId = sanitizeJobId(runId);
      return this.jobs.get(cleanId)?.scope?.scopeId || null;
    } catch {
      return null;
    }
  }

  listJobs(filter?: {
    ownerId?: string;
    scopeId?: string;
    includeAllOwners?: boolean;
  }): BackgroundJobProgress[] {
    const list = Array.from(this.jobs.values()).filter((job) => {
      if (filter?.scopeId && job.scope.scopeId !== filter.scopeId) return false;
      if (!filter?.includeAllOwners && filter?.ownerId && job.ownerId !== filter.ownerId) {
        return false;
      }
      return true;
    });
    list.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
    return list.slice(0, 40).map(toPublicProgress);
  }

  waitForJobCompletion(runId: string): Promise<void> {
    return this.activeExecutions.get(runId) || Promise.resolve();
  }

  private launchExecution(job: BackgroundJobRecord): void {
    const controller = new AbortController();
    this.abortControllers.set(job.runId, controller);

    const secrets = this.runtimeSecrets.get(job.runId) || {};
    const execPromise = this.runJobWithContext(job, secrets, controller.signal)
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (controller.signal.aborted) {
          job.running = false;
          job.status = 'aborted';
          job.phaseLabel = 'Paused at Checkpoint (Ready to Resume)';
          this.pushLog(job, {
            phase: 'PAUSED',
            status: 'skipped',
            message: 'Paused by operator; progress saved at exact checkpoint.',
          });
        } else {
          job.running = false;
          job.status = 'failed';
          job.phaseLabel = 'Failed (Checkpoint Saved — Can Resume)';
          job.failedCount += 1;
          job.modelNotice = msg.slice(0, 480);
          this.pushLog(job, {
            phase: 'FATAL',
            status: 'failed',
            message: msg,
          });
          this.pushDelta(job, {
            type: 'audit_entry',
            leadId: '',
            domain: '',
            companyName: job.scope.name,
            payload: {
              sheetCategory: 'runOverview',
              outcome: 'FAILED',
              phase: 'FATAL',
              leadId: '',
              domain: '',
              companyName: job.scope.name,
              badge: 'RUN FAILED',
              summary: 'Background run terminated with an error; checkpoint preserved.',
              errorReason: msg.slice(0, 900),
              metricsText: `${job.processedCandidates}/${job.totalCandidates} completed`,
              usedFallback: job.usedFallback,
              activeModel: job.primaryModel,
            },
          });
        }
        this.persistJob(job);
      })
      .finally(() => {
        this.abortControllers.delete(job.runId);
        this.activeExecutions.delete(job.runId);
        if (!job.running && job.status === 'completed') {
          this.runtimeSecrets.delete(job.runId);
        }
      });

    this.activeExecutions.set(job.runId, execPromise);
  }

  private runJobWithContext(
    job: BackgroundJobRecord,
    secrets: JobRuntimeSecrets,
    signal: AbortSignal,
  ): Promise<void> {
    const enrichmentConfig = {
      keys: secrets.enrichmentKeys || {},
      disabled: secrets.disabledEnrichmentProviders || [],
    };
    return runWithTechLogContext(
      {
        runId: job.runId,
        scopeId: job.scope.scopeId,
        actorEmail: job.actorEmail || undefined,
      },
      () =>
        runWithRequestPrimaryKey(secrets.primaryApiKey || '', () =>
          runWithServerEnrichmentConfig(enrichmentConfig, () =>
            this.executeJobLoop(job, secrets, signal),
          ),
        ),
    );
  }

  private async runStageMcps(params: {
    job: BackgroundJobRecord;
    item: BackgroundWorkItem;
    stage: 'stage_2_crawl' | 'stage_4_enrich';
    leadSnapshot: LeadMasterRecord;
    secrets: JobRuntimeSecrets;
    signal: AbortSignal;
  }): Promise<{ succeeded: number; connectorNames: string[] }> {
    const { job, item, stage, leadSnapshot, secrets, signal } = params;
    const matches = getApplicableMcpConnectorsForScope(job.mcpConnectors || [], job.scope, {
      stage,
      requireAutoRun: !job.useApplicableMcpConnectors,
      requireRunnableTool: true,
      allowCrossScopeAll: true,
    });

    if (matches.length === 0) return { succeeded: 0, connectorNames: [] };

    let succeeded = 0;
    const connectorNames: string[] = [];

    for (const match of matches.slice(0, 6)) {
      if (signal.aborted) break;
      const conn = match.connector;
      const toolName = match.toolName;
      if (!toolName) continue;

      try {
        const token = secrets.mcpAuthTokens?.[conn.connectorId] || '';
        const result: McpExecuteResponse = await this.executors.executeMcp({
          connection: {
            endpointUrl: conn.endpointUrl,
            authType: conn.authType,
            authHeaderName: conn.authHeaderName,
            authToken: token,
          },
          toolName,
          lead: {
            leadId: leadSnapshot.leadId,
            companyName: leadSnapshot.companyName,
            domain: leadSnapshot.domain,
            city: leadSnapshot.city,
            country: leadSnapshot.country,
            primaryEmail: leadSnapshot.primaryEmail || '',
            primaryPhone: leadSnapshot.primaryPhone || '',
            lifecycleStage: leadSnapshot.lifecycleStage || 'QUALIFIED',
            icpSegment: leadSnapshot.icpSegment || '',
            summary: leadSnapshot.summary || '',
          },
        });

        this.pushDelta(job, {
          type: 'mcp_execution',
          leadId: leadSnapshot.leadId,
          domain: leadSnapshot.domain,
          companyName: leadSnapshot.companyName,
          payload: {
            connector: conn,
            lead: leadSnapshot,
            result,
            stage,
            scopeMatchReason: match.applicability.reasons[0] || 'Applicable',
          },
        });

        if (result.ok) {
          succeeded += 1;
          connectorNames.push(conn.name);
        }
      } catch {
        // Non-fatal: MCP connector failure never interrupts core pipeline stages
      }
    }

    return { succeeded, connectorNames };
  }

  private async executeStage1(
    job: BackgroundJobRecord,
    secrets: JobRuntimeSecrets,
    signal: AbortSignal,
  ): Promise<void> {
    const s1 = job.stage1;
    if (!s1.required || s1.completed) return;

    job.currentPhase = 'STAGE_1_DISCOVER';
    job.phaseLabel = 'Stage 1 — Discovery & Deduplication';
    this.persistJob(job);

    const seenSet = new Set<string>(s1.seenLeadKeys);
    const excludeSet = new Set<string>(s1.runningExcludeDomains);

    const dedupeKey = (cand: DiscoveredCandidate) =>
      s1.isPersonOnly
        ? `${(cand.companyName || '').trim().toLowerCase()}|${(cand.domain || '').trim().toLowerCase()}`
        : (cand.domain || cand.leadId || '').trim().toLowerCase();

    const absorbCandidates = (list: DiscoveredCandidate[], bucketId?: string) => {
      for (const cand of list || []) {
        const key = dedupeKey(cand);
        if (!key || seenSet.has(key)) continue;
        seenSet.add(key);
        if (!s1.isPersonOnly && cand.domain) {
          excludeSet.add(cand.domain.trim().toLowerCase());
        }
        if (bucketId) {
          if (!s1.mandatoryBuckets[bucketId]) s1.mandatoryBuckets[bucketId] = [];
          s1.mandatoryBuckets[bucketId].push(cand);
        } else {
          s1.secondaryCandidates.push(cand);
        }
      }
      s1.seenLeadKeys = Array.from(seenSet);
      s1.runningExcludeDomains = Array.from(excludeSet);
    };

    const recordSourceStats = (stats: DiscoverySourceStat[]) => {
      for (const stat of stats || []) {
        s1.sourceStats.push(stat);
        if (stat.modelMeta?.usedFallback) {
          job.usedFallback = true;
          job.fallbackCount += 1;
          job.fallbackProvider = job.modelPolicy.fallbackProvider;
          job.fallbackModel = job.modelPolicy.fallbackModel;
          job.modelNotice = stat.modelMeta.transparencySummary;
        }
        this.pushDelta(job, {
          type: 'audit_entry',
          leadId: '',
          domain: '',
          companyName: stat.sourceName,
          payload: {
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
                    s1.isPersonOnly ? 'people' : 'companies'
                  }.`
                : `${stat.sourceName} failed during discovery.`,
            errorReason: stat.errorReason || '',
            metricsText: `Pattern: ${stat.accessPattern} · Count: ${stat.discoveredCount}`,
            usedFallback: Boolean(stat.modelMeta?.usedFallback),
            activeModel: stat.modelMeta?.activeModel || stat.accessPattern,
          },
        });
        this.pushLog(job, {
          phase: 'STAGE 1',
          status: stat.outcome === 'WORKED' ? 'worked' : 'failed',
          message: `${stat.sourceName}: ${stat.discoveredCount} net-new candidates${
            stat.errorReason ? ` (${stat.errorReason})` : ''
          }`,
        });
      }
    };

    const countCollected = () => {
      let c = s1.secondaryCandidates.length;
      for (const arr of Object.values(s1.mandatoryBuckets)) c += arr.length;
      return c;
    };

    const scopeContext: DiscoveryScopeContext = {
      scopeId: job.scope.scopeId,
      scopeName: job.scope.name,
      description: job.scope.description,
      targetDomain: job.scope.targetDomain,
      entityLabel: job.scope.entityLabel,
      templateKey: job.scope.templateKey,
      evaluatorPromptContext: job.scope.evaluatorPromptContext,
      enableSearchGrounding: job.scope.enableSearchGrounding ?? true,
      dailyEmailTarget: job.scope.dailyEmailTarget || 50,
      targetAudiences: job.scope.targetAudiences || [],
      icpSummaries: job.activeRules
        .filter((r) => r.category === 'ICP' && r.enabled && !r.isDeleted)
        .map((r) => `${r.code}: ${r.name} — ${r.description}`),
      exclusionSummaries: job.activeRules
        .filter((r) => r.category === 'EXCLUSION' && r.enabled && !r.isDeleted)
        .map((r) => `${r.code}: ${r.name} — ${r.description}`),
    };

    if (s1.isManualOrReenrich) {
      if (!s1.builtinsDone && !signal.aborted) {
        const manualResp = await this.executors.discover({
          sourceIds: [],
          customSources: [],
          manualInput: job.manualInput || '',
          limitPerSource: s1.targetTotalLeads,
          targetTotalLeads: s1.targetTotalLeads,
          excludeDomains: [],
          runSeed: s1.runSeedBase,
          enforceAllBuiltinSources: false,
          scopeContext,
          aiMode: job.scope.aiMode,
          modelPolicy: job.modelPolicy,
          fallbackApiKey: secrets.fallbackApiKey || '',
          skipGapFill: true,
          deadlineMs: 30_000,
        });
        s1.excludedSkippedCount += manualResp.excludedSkippedCount || 0;
        absorbCandidates(manualResp.candidates || []);
        recordSourceStats(manualResp.sourceStats || []);
        s1.builtinsDone = true;
        job.discoveredCount = countCollected();
        this.persistJob(job);
      }
    } else {
      const doneSources = new Set(s1.completedCustomSourceIds);
      const pendingCustom = s1.scopedCustomSources.filter(
        (cs) => !doneSources.has(cs.sourceId),
      );
      const perCustomQuota =
        s1.scopedCustomSources.length > 0
          ? Math.min(
              45,
              Math.max(12, Math.ceil((s1.targetTotalLeads * 1.25) / s1.scopedCustomSources.length)),
            )
          : 25;

      const CUSTOM_CHUNK_SIZE = 2;
      for (let i = 0; i < pendingCustom.length; i += CUSTOM_CHUNK_SIZE) {
        if (signal.aborted) return;
        const chunk = pendingCustom.slice(i, i + CUSTOM_CHUNK_SIZE);
        try {
          const chunkResp = await this.executors.discover({
            sourceIds: [],
            customSources: chunk,
            manualInput: '',
            limitPerSource: perCustomQuota,
            targetTotalLeads: Math.max(perCustomQuota * chunk.length, 24),
            excludeDomains: Array.from(excludeSet),
            runSeed: s1.runSeedBase + i,
            enforceAllBuiltinSources: false,
            scopeContext,
            aiMode: job.scope.aiMode,
            modelPolicy: job.modelPolicy,
            fallbackApiKey: secrets.fallbackApiKey || '',
            skipGapFill: true,
            deadlineMs: 36_000,
          });
          s1.excludedSkippedCount += chunkResp.excludedSkippedCount || 0;
          for (const cand of chunkResp.candidates || []) {
            absorbCandidates([cand], cand.sourceId || chunk[0]?.sourceId);
          }
          recordSourceStats(chunkResp.sourceStats || []);
          for (const cs of chunk) {
            if (!doneSources.has(cs.sourceId)) {
              doneSources.add(cs.sourceId);
              s1.completedCustomSourceIds.push(cs.sourceId);
            }
          }
        } catch (chunkErr) {
          if (signal.aborted) return;
          for (let sIdx = 0; sIdx < chunk.length; sIdx++) {
            if (signal.aborted) return;
            const singleSrc = chunk[sIdx];
            try {
              const singleResp = await this.executors.discover({
                sourceIds: [],
                customSources: [singleSrc],
                manualInput: '',
                limitPerSource: perCustomQuota,
                targetTotalLeads: perCustomQuota,
                excludeDomains: Array.from(excludeSet),
                runSeed: s1.runSeedBase + i + sIdx + 17,
                enforceAllBuiltinSources: false,
                scopeContext,
                aiMode: job.scope.aiMode,
                modelPolicy: job.modelPolicy,
                fallbackApiKey: secrets.fallbackApiKey || '',
                skipGapFill: true,
                deadlineMs: 28_000,
              });
              s1.excludedSkippedCount += singleResp.excludedSkippedCount || 0;
              for (const cand of singleResp.candidates || []) {
                absorbCandidates([cand], cand.sourceId || singleSrc.sourceId);
              }
              recordSourceStats(singleResp.sourceStats || []);
            } catch (singleErr) {
              const reason =
                singleErr instanceof Error
                  ? singleErr.message
                  : chunkErr instanceof Error
                    ? chunkErr.message
                    : String(singleErr);
              recordSourceStats([
                {
                  sourceId: singleSrc.sourceId,
                  sourceName: singleSrc.name,
                  accessPattern: singleSrc.accessPattern,
                  outcome: 'FAILED',
                  discoveredCount: 0,
                  errorReason: reason.slice(0, 500),
                },
              ]);
            } finally {
              if (!doneSources.has(singleSrc.sourceId)) {
                doneSources.add(singleSrc.sourceId);
                s1.completedCustomSourceIds.push(singleSrc.sourceId);
              }
            }
          }
        }
        job.discoveredCount = Math.min(s1.targetTotalLeads, countCollected());
        this.persistJob(job);
      }

      if (!s1.competitorsDone && s1.competitors.length > 0 && !signal.aborted) {
        this.pushLog(job, {
          phase: 'STAGE 1',
          status: 'info',
          message: `Scanning clienteles of ${s1.competitors.length} listed competitor(s)...`,
        });
        try {
          const compResp = await this.executors.discoverCompetitors({
            competitors: s1.competitors,
            scopeContext,
            maxPerCompetitor: Math.min(
              18,
              Math.max(6, Math.ceil(s1.targetTotalLeads / Math.max(1, s1.competitors.length))),
            ),
            excludedSet: excludeSet,
            aiMode: job.scope.aiMode,
            modelPolicy: job.modelPolicy,
            fallbackApiKey: secrets.fallbackApiKey || '',
          });
          if (!s1.mandatoryOrder.includes('competitor_clientele')) {
            s1.mandatoryOrder.push('competitor_clientele');
          }
          absorbCandidates(compResp.candidates || [], 'competitor_clientele');
          recordSourceStats(compResp.sourceStats || []);
        } catch (compErr) {
          this.pushLog(job, {
            phase: 'STAGE 1',
            status: 'skipped',
            message: `Competitor scan skipped (${
              compErr instanceof Error ? compErr.message : String(compErr)
            }).`,
          });
        }
        s1.competitorsDone = true;
        job.discoveredCount = Math.min(s1.targetTotalLeads, countCollected());
        this.persistJob(job);
      } else if (s1.competitors.length === 0) {
        s1.competitorsDone = true;
      }

      const needBuiltins =
        !s1.builtinsDone &&
        !signal.aborted &&
        s1.builtinSourceIds.length > 0 &&
        (s1.scopedCustomSources.length === 0 || countCollected() < s1.targetTotalLeads);
      if (needBuiltins) {
        const remainingForBuiltins = Math.max(10, s1.targetTotalLeads - countCollected());
        try {
          const builtinResp = await this.executors.discover({
            sourceIds: s1.builtinSourceIds,
            customSources: [],
            manualInput: '',
            limitPerSource: remainingForBuiltins,
            targetTotalLeads: remainingForBuiltins,
            excludeDomains: Array.from(excludeSet),
            runSeed: s1.runSeedBase + 101,
            enforceAllBuiltinSources: false,
            scopeContext,
            aiMode: job.scope.aiMode,
            modelPolicy: job.modelPolicy,
            fallbackApiKey: secrets.fallbackApiKey || '',
            skipGapFill: false,
            deadlineMs: 40_000,
          });
          s1.excludedSkippedCount += builtinResp.excludedSkippedCount || 0;
          absorbCandidates(builtinResp.candidates || []);
          recordSourceStats(builtinResp.sourceStats || []);
        } catch (builtinErr) {
          const reason =
            builtinErr instanceof Error ? builtinErr.message : String(builtinErr);
          recordSourceStats([
            {
              sourceId: 'builtin_sources_batch',
              sourceName: `Built-In Directory Sources (${s1.builtinSourceIds.length})`,
              accessPattern: 'BROWSER_SPA_GROUNDED',
              outcome: 'FAILED',
              discoveredCount: 0,
              errorReason: reason.slice(0, 500),
            },
          ]);
        }
        s1.builtinsDone = true;
        job.discoveredCount = Math.min(s1.targetTotalLeads, countCollected());
        this.persistJob(job);
      } else {
        s1.builtinsDone = true;
      }

      const shouldRunGapFill =
        !s1.gapFillDone &&
        !signal.aborted &&
        s1.builtinSourceIds.length === 0 &&
        countCollected() < s1.targetTotalLeads &&
        (s1.scopedCustomSources.length === 0 || (job.scope.enableSearchGrounding ?? true));
      if (shouldRunGapFill) {
        const remainingNeeded = Math.max(10, s1.targetTotalLeads - countCollected());
        try {
          const gapResp = await this.executors.discover({
            sourceIds: [],
            customSources: [],
            manualInput: '',
            limitPerSource: remainingNeeded,
            targetTotalLeads: remainingNeeded,
            excludeDomains: Array.from(excludeSet),
            runSeed: s1.runSeedBase + 202,
            enforceAllBuiltinSources: false,
            scopeContext,
            aiMode: job.scope.aiMode,
            modelPolicy: job.modelPolicy,
            fallbackApiKey: secrets.fallbackApiKey || '',
            skipGapFill: false,
            deadlineMs: 36_000,
          });
          s1.excludedSkippedCount += gapResp.excludedSkippedCount || 0;
          absorbCandidates(gapResp.candidates || []);
          recordSourceStats(gapResp.sourceStats || []);
        } catch (gapErr) {
          this.pushLog(job, {
            phase: 'STAGE 1',
            status: 'skipped',
            message: `Audience gap-fill skipped (${
              gapErr instanceof Error ? gapErr.message : String(gapErr)
            }).`,
          });
        }
        s1.gapFillDone = true;
        this.persistJob(job);
      } else {
        s1.gapFillDone = true;
      }
    }

    if (signal.aborted) return;

    // Build deterministic round-robin candidate queue and mark Stage 1 completed
    const selected: DiscoveredCandidate[] = [];
    if (s1.isManualOrReenrich) {
      selected.push(...s1.secondaryCandidates);
    } else {
      const cursors = new Map<string, number>();
      for (const sid of s1.mandatoryOrder) cursors.set(sid, 0);
      let progressed = true;
      while (selected.length < s1.targetTotalLeads && progressed) {
        progressed = false;
        for (const sid of s1.mandatoryOrder) {
          if (selected.length >= s1.targetTotalLeads) break;
          const bucket = s1.mandatoryBuckets[sid] || [];
          const idx = cursors.get(sid) || 0;
          if (idx < bucket.length) {
            selected.push(bucket[idx]);
            cursors.set(sid, idx + 1);
            progressed = true;
          }
        }
      }
      for (const cand of s1.secondaryCandidates) {
        if (selected.length >= s1.targetTotalLeads) break;
        selected.push(cand);
      }
    }

    const existingItemIds = new Set(job.items.map((it) => it.candidate.leadId));
    for (const cand of selected) {
      if (!existingItemIds.has(cand.leadId)) {
        existingItemIds.add(cand.leadId);
        job.items.push({
          candidate: cand,
          upserted: false,
          stage2Done: false,
          stage2McpDone: false,
          stage3Done: false,
          stage4Done: false,
          stage4McpDone: false,
          completed: false,
          failed: false,
        });
      }
    }

    s1.completed = true;
    job.totalCandidates = job.items.length;
    job.discoveredCount = job.items.length;
    this.pushLog(job, {
      phase: 'STAGE 1',
      status: 'worked',
      message: `Stage 1 checkpoint saved: ${job.items.length} net-new lead(s) queued across ${s1.sourceStats.length} source(s).`,
    });
    this.persistJob(job);
  }

  private async executeJobLoop(
    job: BackgroundJobRecord,
    secrets: JobRuntimeSecrets,
    signal: AbortSignal,
  ): Promise<void> {
    if (job.stage1.required && !job.stage1.completed) {
      await this.executeStage1(job, secrets, signal);
    }

    if (signal.aborted) {
      job.running = false;
      job.status = 'aborted';
      job.phaseLabel = 'Paused at Checkpoint (Ready to Resume)';
      this.pushLog(job, {
        phase: 'PAUSED',
        status: 'skipped',
        message: 'Paused during Stage 1; completed sources saved at checkpoint.',
      });
      this.persistJob(job);
      return;
    }

    const shouldRunStage2 =
      !job.importOnly &&
      job.jobType !== 'enrich_pending_batch' &&
      (job.stageMode === 'full_pipeline' ||
        job.stageMode === 'stage_2_crawl' ||
        job.stageMode === 'from_stage_2_to_4');
    const shouldRunStage3 =
      !job.importOnly &&
      job.jobType !== 'enrich_pending_batch' &&
      (job.stageMode === 'full_pipeline' ||
        job.stageMode === 'stage_3_audit' ||
        job.stageMode === 'from_stage_2_to_4' ||
        job.stageMode === 'from_stage_3_to_4');
    const shouldRunStage4 =
      !job.importOnly &&
      (job.jobType === 'enrich_pending_batch' ||
        job.stageMode === 'full_pipeline' ||
        job.stageMode === 'stage_4_enrich' ||
        job.stageMode === 'from_stage_2_to_4' ||
        job.stageMode === 'from_stage_3_to_4');

    // Emit initial upsert deltas for any newly discovered or uploaded leads not yet persisted
    for (const item of job.items) {
      if (signal.aborted) break;
      if (!item.upserted) {
        this.pushDelta(job, {
          type: 'upsert_candidate',
          leadId: item.candidate.leadId,
          domain: item.candidate.domain,
          companyName: item.candidate.companyName,
          payload: {
            candidate: item.candidate,
            importOnly: job.importOnly,
            triggerMode: job.triggerMode,
          },
        });
        item.upserted = true;
        if (job.importOnly || job.stageMode === 'stage_1_discover') {
          item.completed = true;
        }
      }
    }
    job.processedCandidates = job.items.filter((i) => i.completed).length;
    job.totalCandidates = job.items.length;
    this.persistJob(job);

    if (signal.aborted) {
      job.running = false;
      job.status = 'aborted';
      job.phaseLabel = 'Paused at Checkpoint (Ready to Resume)';
      this.pushLog(job, {
        phase: 'PAUSED',
        status: 'skipped',
        message: `Paused after queuing ${job.items.length} lead(s); ready to resume from #${job.processedCandidates + 1}.`,
      });
      this.persistJob(job);
      return;
    }

    const pendingQueue = job.items.filter((i) => !i.completed);

    if ((shouldRunStage2 || shouldRunStage3 || shouldRunStage4) && pendingQueue.length > 0) {
      job.currentPhase = shouldRunStage2
        ? 'STAGE_2_CRAWL'
        : shouldRunStage3
          ? 'STAGE_3_AUDIT'
          : 'STAGE_4_ENRICH';
      job.phaseLabel =
        job.jobType === 'enrich_pending_batch'
          ? 'Background Batch Enrichment (Stage 4)'
          : getStageModeTitle(job.stageMode, job.importOnly);
      this.persistJob(job);

      const workerCount =
        job.jobType === 'enrich_pending_batch'
          ? Math.min(2, Math.max(1, pendingQueue.length))
          : Math.min(Math.max(1, job.scope.concurrency || 5), 5, Math.max(1, pendingQueue.length));

      const processItem = async (item: BackgroundWorkItem) => {
        if (signal.aborted || item.completed) return;
        const cand = item.candidate;
        const existingLead = item.existingLead;
        job.currentDomain = cand.domain;

        try {
          let crawlPages: CrawledPageData[] =
            item.crawlPages || item.storedPages || [];
          let mxValid = Boolean(item.mxValid ?? existingLead?.mxValid);

          // --- STAGE 2: Forensic Crawl + Stage 2 MCP ---
          if (shouldRunStage2) {
            if (!item.stage2Done) {
              if (signal.aborted) return;
              job.currentPhase = 'STAGE_2_CRAWL';
              this.pushLog(job, {
                phase: 'STAGE 2',
                status: 'info',
                domain: cand.domain,
                message: `Crawling subpath groups + DNS MX for ${cand.domain}...`,
              });

              const crawl = await this.executors.crawl(
                cand.domain,
                job.modelPolicy,
                secrets.fallbackApiKey || '',
              );
              if (signal.aborted) return;

              if (crawl.modelMeta?.usedFallback) {
                job.usedFallback = true;
                job.fallbackCount += 1;
                job.fallbackProvider = job.modelPolicy.fallbackProvider;
                job.fallbackModel = job.modelPolicy.fallbackModel;
                job.modelNotice = crawl.modelMeta.transparencySummary;
              }

              crawlPages = crawl.pages || [];
              mxValid = Boolean(crawl.mxValid);
              item.crawlPages = crawlPages;
              item.mxValid = mxValid;
              item.stage2Done = true;
              job.crawledCount += 1;

              const allCurrencies = Array.from(
                new Set(crawlPages.flatMap((p) => p.currencies || [])),
              );
              const allEmails = Array.from(
                new Set(crawlPages.flatMap((p) => p.emails || [])),
              );

              this.pushDelta(job, {
                type: 'crawl_result',
                leadId: cand.leadId,
                domain: cand.domain,
                companyName: cand.companyName,
                payload: {
                  mxValid,
                  pages: crawlPages,
                  supplementUsed: Boolean(crawl.supplementUsed),
                  auditEntry: {
                    sheetCategory: 'crawlEvidence',
                    outcome: crawlPages.length > 0 ? 'WORKED' : 'FAILED',
                    phase: 'PHASE_2_CRAWL',
                    leadId: cand.leadId,
                    domain: cand.domain,
                    companyName: cand.companyName,
                    badge: crawlPages.length > 0 ? `${crawlPages.length} PAGES` : 'UNREACHABLE',
                    summary:
                      crawlPages.length > 0
                        ? `Fetched ${crawlPages.map((p) => p.subpath).join(', ')}${
                            crawl.supplementUsed ? ' (grounded supplement)' : ''
                          }.`
                        : `No web pages reachable for ${cand.domain}.`,
                    errorReason:
                      crawlPages.length > 0
                        ? ''
                        : 'All 7 subpath probes returned empty or non-200.',
                    metricsText: `MX: ${mxValid ? 'VALID' : 'NONE'} · Currencies: ${
                      allCurrencies.join(', ') || 'None'
                    } · Emails: ${allEmails.length}`,
                    usedFallback: Boolean(crawl.modelMeta?.usedFallback),
                    activeModel: crawl.modelMeta?.activeModel || 'forensic-crawler',
                  },
                },
              });

              this.pushLog(job, {
                phase: 'STAGE 2',
                status: crawlPages.length > 0 ? 'worked' : 'skipped',
                domain: cand.domain,
                message: `Crawled ${cand.domain}: ${crawlPages.length} page(s), MX ${
                  mxValid ? 'valid' : 'missing'
                }, ${allEmails.length} email(s).`,
              });
              this.persistJob(job);
            }

            if (
              !item.stage2McpDone &&
              job.mcpConnectors.length > 0 &&
              !signal.aborted
            ) {
              const allEmails = Array.from(
                new Set(crawlPages.flatMap((p) => p.emails || [])),
              );
              const stage2Lead: LeadMasterRecord = {
                ...(existingLead || {
                  leadId: cand.leadId,
                  ownerId: job.ownerId,
                  scopeId: job.scope.scopeId,
                  lastRunId: job.runId,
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
              const stage2Mcp = await this.runStageMcps({
                job,
                item,
                stage: 'stage_2_crawl',
                leadSnapshot: stage2Lead,
                secrets,
                signal,
              });
              if (stage2Mcp.succeeded > 0) {
                job.mcpSyncedCount += stage2Mcp.succeeded;
                this.pushLog(job, {
                  phase: 'STAGE 2',
                  status: 'worked',
                  domain: cand.domain,
                  message: `Stage 2 MCP (${stage2Mcp.connectorNames.join(', ')}) enriched ${cand.domain}.`,
                });
              }
              item.stage2McpDone = true;
              this.persistJob(job);
            } else {
              item.stage2McpDone = true;
            }
          }

          if (signal.aborted) return;

          // --- STAGE 3: Gate Evaluation ---
          let auditResult: EvaluatedGateAudit | null = item.auditResult || null;
          if (shouldRunStage3 && !item.stage3Done) {
            if (signal.aborted) return;
            job.currentPhase = 'STAGE_3_AUDIT';

            if (!shouldRunStage2 && crawlPages.length === 0) {
              try {
                const crawl = await this.executors.crawl(
                  cand.domain,
                  job.modelPolicy,
                  secrets.fallbackApiKey || '',
                );
                crawlPages = crawl.pages || [];
                mxValid = Boolean(crawl.mxValid);
                item.crawlPages = crawlPages;
                item.mxValid = mxValid;
                if (crawlPages.length > 0) {
                  job.crawledCount += 1;
                  this.pushDelta(job, {
                    type: 'crawl_result',
                    leadId: cand.leadId,
                    domain: cand.domain,
                    companyName: cand.companyName,
                    payload: {
                      mxValid,
                      pages: crawlPages,
                      supplementUsed: Boolean(crawl.supplementUsed),
                    },
                  });
                }
              } catch {
                // Continue evaluation even if crawl fails
              }
            }

            if (signal.aborted) return;

            this.pushLog(job, {
              phase: 'STAGE 3',
              status: 'info',
              domain: cand.domain,
              message: `Evaluating active rules & gates for ${cand.domain}...`,
            });

            const audit = await this.executors.evaluate({
              domain: cand.domain,
              companyName: cand.companyName,
              pages: crawlPages,
              aiMode: job.scope.aiMode as AiEvaluationMode,
              activeRules: job.activeRules,
              scopeId: job.scope.scopeId,
              templateKey: job.scope.templateKey,
              scopeName: job.scope.name,
              scopeDescription: job.scope.description,
              targetDomain: job.scope.targetDomain,
              entityLabel: job.scope.entityLabel,
              targetAudiences: job.scope.targetAudiences || [],
              evaluatorPromptContext: job.scope.evaluatorPromptContext,
              competitors: job.scope.competitors || [],
              existingCompetitorTags: cand.competitorTags || existingLead?.competitorTags,
              existingCompetitorEvidence:
                cand.competitorEvidence || existingLead?.competitorEvidence,
              modelPolicy: job.modelPolicy,
              fallbackApiKey: secrets.fallbackApiKey || '',
            });
            if (signal.aborted) return;

            auditResult = audit;
            item.auditResult = audit;
            item.stage3Done = true;

            if (audit.modelMeta.usedFallback) {
              job.usedFallback = true;
              job.fallbackCount += 1;
              job.fallbackProvider = job.modelPolicy.fallbackProvider;
              job.fallbackModel = job.modelPolicy.fallbackModel;
              job.modelNotice = audit.modelMeta.transparencySummary;
            }

            if (audit.qualificationTier === 'TIER_1_CLEAN') job.tier1Count += 1;
            else if (audit.qualificationTier === 'TIER_2_OVERCAP') job.tier2Count += 1;
            else if (audit.qualificationTier === 'TIER_3_REVIEW') job.tier3Count += 1;
            else job.tier4Count += 1;

            const gateFlags = [
              audit.g1Pass ? 'G1' : '!G1',
              audit.g2Pass ? 'G2' : '!G2',
              audit.g3Pass ? 'G3' : '!G3',
              audit.g4Pass ? 'G4' : '!G4',
              audit.g5Pass ? 'G5' : '!G5',
              audit.g6Pass ? 'G6' : '!G6',
              audit.g7Pass ? 'G7' : '!G7',
            ].join(' ');

            this.pushDelta(job, {
              type: 'gate_audit',
              leadId: cand.leadId,
              domain: cand.domain,
              companyName: cand.companyName,
              payload: {
                audit,
                auditEntry: {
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
                },
              },
            });

            this.pushLog(job, {
              phase: 'STAGE 3',
              status: audit.isQualified ? 'worked' : 'skipped',
              domain: cand.domain,
              message: `${cand.domain} -> ${audit.qualificationTier} (${audit.icpSegment}, ${audit.matchedSignals.length} signals)`,
            });
            this.persistJob(job);
          }

          if (signal.aborted) return;

          // --- STAGE 4: Enrichment, Contacts & Stage 4 MCP ---
          if (shouldRunStage4 && !item.stage4Done) {
            job.currentPhase = 'STAGE_4_ENRICH';
            const effectiveTier =
              auditResult?.qualificationTier || existingLead?.qualificationTier || 'PENDING';
            const shouldEnrich =
              job.jobType === 'enrich_pending_batch'
                ? effectiveTier === 'TIER_1_CLEAN' || effectiveTier === 'TIER_2_OVERCAP'
                : shouldExecuteStage4ForLead({
                    stageMode: job.stageMode,
                    effectiveTier,
                    existingPipelineStatus: existingLead?.pipelineStatus,
                    autoEnrichTier1And2: job.scope.autoEnrichTier1And2,
                    forceEnrichAll: job.forceEnrichAll,
                    skipAlreadyEnriched: job.skipAlreadyEnriched,
                  });

            if (shouldEnrich) {
              if (!shouldRunStage2 && !shouldRunStage3 && crawlPages.length === 0) {
                try {
                  const crawl = await this.executors.crawl(
                    cand.domain,
                    job.modelPolicy,
                    secrets.fallbackApiKey || '',
                  );
                  crawlPages = crawl.pages || [];
                  mxValid = Boolean(crawl.mxValid);
                  item.crawlPages = crawlPages;
                  item.mxValid = mxValid;
                  if (crawlPages.length > 0) {
                    this.pushDelta(job, {
                      type: 'crawl_result',
                      leadId: cand.leadId,
                      domain: cand.domain,
                      companyName: cand.companyName,
                      payload: {
                        mxValid,
                        pages: crawlPages,
                        supplementUsed: Boolean(crawl.supplementUsed),
                      },
                    });
                  }
                } catch {
                  // Continue enrichment even if website crawl fails
                }
              }

              if (signal.aborted) return;

              this.pushLog(job, {
                phase: 'STAGE 4',
                status: 'info',
                domain: cand.domain,
                message: `Scraping public registries/forums & enriching ${cand.domain}...`,
              });

              const effectiveIcp =
                auditResult?.icpSegment || existingLead?.icpSegment || 'ICP-01';
              const effectiveTicket =
                auditResult?.estimatedTicketUsd ?? existingLead?.estimatedTicketUsd ?? 0;
              const effectiveHeadcount =
                auditResult?.estimatedHeadcount ?? existingLead?.estimatedHeadcount ?? 15;

              let enrichment: EnrichmentBundle | null = null;
              let enrichErrorMsg = '';
              for (let enrichTry = 0; enrichTry < 2; enrichTry++) {
                if (signal.aborted) return;
                try {
                  enrichment = await this.executors.enrich({
                    domain: cand.domain,
                    companyName: cand.companyName,
                    location: cand.city || '',
                    icpSegment: effectiveIcp,
                    estimatedTicketUsd: effectiveTicket,
                    estimatedHeadcount: effectiveHeadcount,
                    mxValid,
                    pages: crawlPages,
                    aiMode: job.scope.aiMode as AiEvaluationMode,
                    enableSearchGrounding:
                      job.jobType === 'enrich_pending_batch'
                        ? true
                        : job.scope.enableSearchGrounding,
                    activeRules: job.activeRules,
                    scopeId: job.scope.scopeId,
                    templateKey: job.scope.templateKey,
                    scopeName: job.scope.name,
                    scopeDescription: job.scope.description,
                    targetDomain: job.scope.targetDomain,
                    entityLabel: job.scope.entityLabel,
                    targetAudiences: job.scope.targetAudiences || [],
                    defaultPurposeCode: job.scope.defaultPurposeCode,
                    modelPolicy: job.modelPolicy,
                    fallbackApiKey: secrets.fallbackApiKey || '',
                  });
                  break;
                } catch (enrichErr) {
                  if (signal.aborted) return;
                  enrichErrorMsg =
                    enrichErr instanceof Error ? enrichErr.message : String(enrichErr);
                  if (enrichTry === 0) {
                    await sleep(1200, signal);
                  }
                }
              }

              if (signal.aborted) return;

              if (enrichment) {
                if (enrichment.modelMeta.usedFallback) {
                  job.usedFallback = true;
                  job.fallbackCount += 1;
                  job.fallbackProvider = job.modelPolicy.fallbackProvider;
                  job.fallbackModel = job.modelPolicy.fallbackModel;
                  job.modelNotice = enrichment.modelMeta.transparencySummary;
                }

                job.enrichedCount += 1;
                job.contactsFoundCount += enrichment.contacts.length;
                const isFxScope = isCrossBorderFxScope(job.scope);

                this.pushDelta(job, {
                  type: 'enrichment_result',
                  leadId: cand.leadId,
                  domain: cand.domain,
                  companyName: cand.companyName,
                  payload: {
                    enrichment,
                    auditEntries:
                      job.jobType === 'enrich_pending_batch'
                        ? []
                        : [
                            {
                              sheetCategory: 'leadEnrichment',
                              outcome: 'WORKED',
                              phase: 'PHASE_4_ENRICH',
                              leadId: cand.leadId,
                              domain: cand.domain,
                              companyName: cand.companyName,
                              badge: enrichment.purposeCode || 'ENRICHED',
                              summary: isFxScope
                                ? `${enrichment.legalName || cand.companyName}${
                                    enrichment.cin ? ` (${enrichment.cin})` : ''
                                  } · Turnover: ${
                                    enrichment.annualTurnover || 'Unverified'
                                  } · Savings $${enrichment.annualSavingsUsd.toLocaleString()}/yr`
                                : `${enrichment.legalName || cand.companyName} · ${
                                    enrichment.contacts.length
                                  } contact(s) · ${enrichment.companyEmails.length} email(s)`,
                              errorReason: '',
                              metricsText: `Emails: ${enrichment.companyEmails.length} · Phones: ${enrichment.companyPhones.length} · Sources: ${enrichment.forumSources.length}`,
                              usedFallback: enrichment.modelMeta.usedFallback,
                              activeModel: enrichment.modelMeta.activeModel,
                            },
                            {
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
                                          `${c.fullName} (${c.normalizedRole}${
                                            c.phone ? `, ${c.phone}` : ''
                                          }, ${c.emailConfidence})`,
                                      )
                                      .join('; ')
                                  : 'No contacts passed target role filter.',
                              errorReason: '',
                              metricsText: `MX Valid: ${mxValid ? 'Yes' : 'No'} · Phones: ${enrichment.companyPhones.length}`,
                              usedFallback: enrichment.modelMeta.usedFallback,
                              activeModel: enrichment.modelMeta.activeModel,
                            },
                            {
                              sheetCategory: 'leadMaster',
                              outcome: 'WORKED',
                              phase: 'COMPLETED',
                              leadId: cand.leadId,
                              domain: cand.domain,
                              companyName: cand.companyName,
                              badge: 'ENRICHED',
                              summary: isFxScope
                                ? `${effectiveTier} · ${enrichment.contacts.length} contacts · Turnover ${
                                    enrichment.annualTurnover || 'Unverified'
                                  } · $${enrichment.annualSavingsUsd.toLocaleString()}/yr`
                                : `${effectiveTier} · ${enrichment.contacts.length} contacts · ${effectiveIcp}`,
                              errorReason: '',
                              metricsText: isFxScope
                                ? `ICP: ${effectiveIcp} · Purpose: ${enrichment.purposeCode}`
                                : `Category: ${effectiveIcp}`,
                              usedFallback:
                                enrichment.modelMeta.usedFallback ||
                                Boolean(auditResult?.modelMeta.usedFallback),
                              activeModel: enrichment.modelMeta.activeModel,
                            },
                          ],
                  },
                });

                this.pushLog(job, {
                  phase: 'STAGE 4',
                  status: 'worked',
                  domain: cand.domain,
                  message: `Enriched ${cand.domain}: ${enrichment.contacts.length} contacts, ${enrichment.companyPhones.length} phone(s), turnover ${enrichment.annualTurnover || 'Unverified'}.`,
                });

                item.stage4Done = true;
                this.persistJob(job);

                if (
                  !item.stage4McpDone &&
                  job.mcpConnectors.length > 0 &&
                  !signal.aborted
                ) {
                  const syntheticLead: LeadMasterRecord = {
                    leadId: cand.leadId,
                    ownerId: job.ownerId,
                    scopeId: job.scope.scopeId,
                    lastRunId: job.runId,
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
                      auditResult?.matchedSignals.length ??
                      existingLead?.matchedSignalsCount ??
                      0,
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
                  const mcpOutcome = await this.runStageMcps({
                    job,
                    item,
                    stage: 'stage_4_enrich',
                    leadSnapshot: syntheticLead,
                    secrets,
                    signal,
                  });
                  if (mcpOutcome.succeeded > 0) {
                    job.mcpSyncedCount += mcpOutcome.succeeded;
                    this.pushLog(job, {
                      phase: 'STAGE 4',
                      status: 'worked',
                      domain: cand.domain,
                      message: `Synced ${cand.domain} across ${mcpOutcome.succeeded} MCP connector(s): ${mcpOutcome.connectorNames.join(', ')}.`,
                    });
                  }
                  item.stage4McpDone = true;
                } else {
                  item.stage4McpDone = true;
                }
              } else {
                job.failedCount += 1;
                item.failed = true;
                item.stage4Done = true;
                item.stage4McpDone = true;
                if (job.jobType !== 'enrich_pending_batch') {
                  this.pushDelta(job, {
                    type: 'audit_entry',
                    leadId: cand.leadId,
                    domain: cand.domain,
                    companyName: cand.companyName,
                    payload: {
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
                      activeModel: job.primaryModel,
                    },
                  });
                }
                this.pushLog(job, {
                  phase: 'STAGE 4',
                  status: 'skipped',
                  domain: cand.domain,
                  message: `${cand.domain} audit saved (enrichment deferred — retry anytime).`,
                });
              }
            } else {
              item.stage4Done = true;
              item.stage4McpDone = true;
              if (auditResult && job.jobType !== 'enrich_pending_batch') {
                const skippedAlreadyEnriched =
                  job.stageMode === 'from_stage_3_to_4' &&
                  job.skipAlreadyEnriched &&
                  existingLead?.pipelineStatus === 'ENRICHED' &&
                  (auditResult.qualificationTier === 'TIER_1_CLEAN' ||
                    auditResult.qualificationTier === 'TIER_2_OVERCAP');
                this.pushDelta(job, {
                  type: 'audit_entry',
                  leadId: cand.leadId,
                  domain: cand.domain,
                  companyName: cand.companyName,
                  payload: {
                    sheetCategory: 'leadEnrichment',
                    outcome: 'SKIPPED',
                    phase: 'PHASE_4_ENRICH',
                    leadId: cand.leadId,
                    domain: cand.domain,
                    companyName: cand.companyName,
                    badge: skippedAlreadyEnriched ? 'ALREADY ENRICHED' : 'SKIPPED',
                    summary: skippedAlreadyEnriched
                      ? `Re-audit passed (${auditResult.qualificationTier}); skipped re-enrichment.`
                      : `Enrichment skipped (${auditResult.qualificationTier} does not meet auto-enrich Tier 1/2 policy).`,
                    errorReason: '',
                    metricsText: `Auto-Enrich: ${job.scope.autoEnrichTier1And2 ? 'Tier 1 & 2' : 'Off'}`,
                    usedFallback: false,
                    activeModel: 'policy',
                  },
                });
                this.pushDelta(job, {
                  type: 'audit_entry',
                  leadId: cand.leadId,
                  domain: cand.domain,
                  companyName: cand.companyName,
                  payload: {
                    sheetCategory: 'leadMaster',
                    outcome:
                      auditResult.qualificationTier === 'TIER_3_REVIEW' ? 'SKIPPED' : 'FAILED',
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
                  },
                });
              }
            }
          }

          if (signal.aborted) return;

          item.completed = true;
          job.processedCandidates = job.items.filter((i) => i.completed).length;
          this.persistJob(job);
        } catch (err) {
          if (signal.aborted) return;
          const msg = err instanceof Error ? err.message : String(err);
          job.failedCount += 1;
          item.failed = true;
          item.completed = true;
          job.processedCandidates = job.items.filter((i) => i.completed).length;
          if (job.jobType !== 'enrich_pending_batch') {
            this.pushDelta(job, {
              type: 'audit_entry',
              leadId: cand.leadId,
              domain: cand.domain,
              companyName: cand.companyName,
              payload: {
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
                activeModel: job.primaryModel,
              },
            });
          }
          this.pushLog(job, {
            phase: 'ERROR',
            status: 'failed',
            domain: cand.domain,
            message: `${cand.domain} failed: ${msg}`,
          });
          this.persistJob(job);
        }
      };

      const workerQueue = [...pendingQueue];
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (workerQueue.length > 0 && !signal.aborted) {
            const next = workerQueue.shift();
            if (next) {
              await runWithTechLogContext(
                {
                  runId: job.runId,
                  scopeId: job.scope.scopeId,
                  leadId: next.candidate.leadId,
                  domain: next.candidate.domain,
                  actorEmail: job.actorEmail || undefined,
                },
                () => processItem(next),
              );
            }
          }
        }),
      );
    }

    job.currentDomain = undefined;
    const finalStatus: RunStatus = signal.aborted ? 'aborted' : 'completed';
    job.running = false;
    job.status = finalStatus;
    job.processedCandidates = job.items.filter((i) => i.completed).length;
    job.currentPhase =
      finalStatus === 'completed' ? 'COMPLETE' : job.currentPhase || 'PAUSED';
    job.phaseLabel =
      finalStatus === 'completed'
        ? `${
            job.jobType === 'enrich_pending_batch'
              ? 'Batch Enrichment'
              : getStageModeTitle(job.stageMode, job.importOnly)
          } — Completed`
        : 'Paused at Checkpoint (Ready to Resume)';
    job.modelNotice = job.usedFallback
      ? `Fallback triggered ${job.fallbackCount}x (${job.fallbackProvider}:${job.fallbackModel})`
      : `${getStageModeTitle(job.stageMode, job.importOnly)} · ${job.primaryModel}`;

    if (job.jobType !== 'enrich_pending_batch') {
      this.pushDelta(job, {
        type: 'audit_entry',
        leadId: '',
        domain: '',
        companyName: job.scope.name,
        payload: {
          sheetCategory: 'runOverview',
          outcome: finalStatus === 'completed' ? 'WORKED' : 'SKIPPED',
          phase: finalStatus === 'completed' ? 'COMPLETE' : 'PAUSED',
          leadId: '',
          domain: '',
          companyName: job.scope.name,
          badge: finalStatus === 'completed' ? 'COMPLETED' : 'PAUSED',
          summary: `${getStageModeTitle(job.stageMode, job.importOnly)} ${finalStatus}: ${
            job.processedCandidates
          }/${job.totalCandidates} processed, ${job.crawledCount} crawled, ${
            job.tier1Count + job.tier2Count
          } qualified, ${job.enrichedCount} enriched, ${job.contactsFoundCount} contacts.`,
          errorReason: job.failedCount > 0 ? `${job.failedCount} record(s) failed.` : '',
          metricsText: job.modelNotice,
          usedFallback: job.usedFallback,
          activeModel: job.usedFallback ? job.fallbackModel : job.primaryModel,
        },
      });
    }

    this.pushLog(job, {
      phase: finalStatus === 'completed' ? 'DONE' : 'PAUSED',
      status: finalStatus === 'completed' ? 'worked' : 'skipped',
      message:
        finalStatus === 'completed'
          ? `${
              job.jobType === 'enrich_pending_batch'
                ? 'Batch enrichment'
                : getStageModeTitle(job.stageMode, job.importOnly)
            } completed (${job.processedCandidates}/${job.totalCandidates}).`
          : `Paused at ${job.processedCandidates}/${job.totalCandidates} — click Resume to continue from #${job.processedCandidates + 1}.`,
    });

    logTechEvent({
      subsystem: 'service',
      level: 'info',
      source: 'BackgroundJobManager',
      message: `Background job ${job.runId} ${finalStatus} (${job.processedCandidates}/${job.totalCandidates})`,
      runId: job.runId,
      scopeId: job.scope.scopeId,
      actorEmail: job.actorEmail || undefined,
    });

    this.persistJob(job);
  }
}

export const backgroundJobManager = new BackgroundJobManager();
