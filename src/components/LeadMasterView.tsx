import {
  AlertTriangle,
  Check,
  Download,
  Layers,
  Loader2,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Square,
  Swords,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { formatShortDateTime, toDateSafe } from '../lib/firestoreStore.ts';
import type { BulkEnrichProgress } from '../lib/pipelineRunner.ts';
import {
  computeBulkDeleteSummary,
  selectLeadsForScopeRun,
} from '../shared/leadOperations.ts';
import {
  inferDefaultLifecycleStage,
  LEAD_LIFECYCLE_STAGES,
  LIFECYCLE_STAGE_MAP,
} from '../shared/mcpCatalog.ts';
import {
  detectScopeTargetingMode,
  isCrossBorderFxScope,
} from '../shared/scopeMode.ts';
import type {
  BackgroundJobProgress,
  HarvestScopeRecord,
  LeadMasterRecord,
  PipelineRunRecord,
  UrlFilterState,
} from '../shared/types.ts';
import { SharedFilterBar } from './SharedFilterBar.tsx';

interface BulkDeleteProgress {
  completed: number;
  total: number;
  deleted: number;
  failed: number;
  currentLeadId: string;
}

interface LeadMasterViewProps {
  leads: LeadMasterRecord[];
  scopes: HarvestScopeRecord[];
  runs: PipelineRunRecord[];
  activeScopeId?: string;
  filters: UrlFilterState;
  activeFilterCount: number;
  canDownload?: boolean;
  canRun?: boolean;
  canRunScope?: (scopeId?: string) => boolean;
  isAdmin?: boolean;
  canDeleteLead?: (lead: LeadMasterRecord) => boolean;
  isPipelineRunning?: boolean;
  enrichingLeadIds?: Record<string, boolean>;
  deletingLeadIds?: Record<string, boolean>;
  bulkEnrichProgress?: BulkEnrichProgress | null;
  bulkDeleteProgress?: BulkDeleteProgress | null;
  onUpdateFilters: (patch: Partial<UrlFilterState>) => void;
  onResetFilters: () => void;
  onCopyLink: () => Promise<boolean>;
  onSelectLead: (lead: LeadMasterRecord) => void;
  onEnrichLead?: (lead: LeadMasterRecord) => Promise<void>;
  onEnrichPendingLeads?: (pendingLeads: LeadMasterRecord[]) => Promise<void>;
  onStopBatchEnrich?: () => void;
  resumableBatchEnrichJobs?: BackgroundJobProgress[];
  onResumeBatchEnrich?: (job: BackgroundJobProgress) => Promise<void> | void;
  onDeleteLead?: (lead: LeadMasterRecord) => Promise<void>;
  onDeleteLeadsBulk?: (leadsToDelete: LeadMasterRecord[], label?: string) => Promise<void>;
  onReAuditAndEnrichLeads?: (
    leadsToProcess: LeadMasterRecord[],
    options?: {
      stageMode?: 'from_stage_3_to_4' | 'stage_4_enrich';
      skipAlreadyEnriched?: boolean;
      forceEnrichAll?: boolean;
      label?: string;
    },
  ) => void;
  onExportFiltered: (filteredLeads: LeadMasterRecord[]) => Promise<void>;
  onDownloadAllScopes?: () => Promise<void>;
}

const TIER_TABS = [
  { key: '', label: 'All Leads' },
  { key: 'QUALIFIED', label: 'Qualified' },
  { key: 'TIER_1_CLEAN', label: 'Top Match (Tier 1)' },
  { key: 'TIER_2_OVERCAP', label: 'Good Match (Tier 2)' },
  { key: 'TIER_3_REVIEW', label: 'Needs Review' },
  { key: 'TIER_4_FAIL', label: 'Not a Fit' },
] as const;

function friendlyTierLabel(tier: string): string {
  switch (tier) {
    case 'TIER_1_CLEAN':
      return 'Top Match';
    case 'TIER_2_OVERCAP':
      return 'Good Match';
    case 'TIER_3_REVIEW':
      return 'Needs Review';
    case 'TIER_4_FAIL':
      return 'Not a Fit';
    default:
      return 'Checking';
  }
}

export function LeadMasterView({
  leads,
  scopes,
  runs,
  activeScopeId,
  filters,
  activeFilterCount,
  canDownload = true,
  canRun = true,
  canRunScope,
  isAdmin = false,
  canDeleteLead,
  isPipelineRunning = false,
  enrichingLeadIds = {},
  deletingLeadIds = {},
  bulkEnrichProgress = null,
  bulkDeleteProgress = null,
  onUpdateFilters,
  onResetFilters,
  onCopyLink,
  onSelectLead,
  onEnrichLead,
  onEnrichPendingLeads,
  onStopBatchEnrich,
  resumableBatchEnrichJobs = [],
  onResumeBatchEnrich,
  onDeleteLead,
  onDeleteLeadsBulk,
  onReAuditAndEnrichLeads,
  onExportFiltered,
  onDownloadAllScopes,
}: LeadMasterViewProps) {
  const [exporting, setExporting] = useState(false);
  const [exportingAll, setExportingAll] = useState(false);
  const [viewAllScopes, setViewAllScopes] = useState(false);
  const [selectedLeadIds, setSelectedLeadIds] = useState<string[]>([]);
  const [confirmDeleteSelected, setConfirmDeleteSelected] = useState(false);
  const [confirmDeleteRun, setConfirmDeleteRun] = useState(false);
  const [confirmDeleteRowId, setConfirmDeleteRowId] = useState<string | null>(null);

  const effectiveScopeId =
    isAdmin && viewAllScopes ? '' : activeScopeId || filters.scopeId || scopes[0]?.scopeId || '';
  const activeScope = effectiveScopeId
    ? scopes.find((s) => s.scopeId === effectiveScopeId) || null
    : null;
  const showCrossBorderFx = isCrossBorderFxScope(activeScope);
  const targeting = detectScopeTargetingMode(activeScope);

  const scopedLeads = useMemo(
    () => (effectiveScopeId ? leads.filter((l) => l.scopeId === effectiveScopeId) : leads),
    [leads, effectiveScopeId],
  );
  const scopedRuns = useMemo(
    () => (effectiveScopeId ? runs.filter((r) => r.scopeId === effectiveScopeId) : runs),
    [runs, effectiveScopeId],
  );

  // Clear selection when scope switches
  useEffect(() => {
    setSelectedLeadIds([]);
    setConfirmDeleteSelected(false);
    setConfirmDeleteRun(false);
    setConfirmDeleteRowId(null);
  }, [effectiveScopeId]);

  // Prune any selected IDs that were deleted from Firestore
  const validScopedIdSet = useMemo(() => new Set(scopedLeads.map((l) => l.leadId)), [scopedLeads]);
  const activeSelectedIds = useMemo(
    () => selectedLeadIds.filter((id) => validScopedIdSet.has(id)),
    [selectedLeadIds, validScopedIdSet],
  );
  const selectedIdSet = useMemo(() => new Set(activeSelectedIds), [activeSelectedIds]);

  const icpOptions = Array.from(
    new Set(scopedLeads.map((l) => l.icpSegment).filter(Boolean)),
  ).sort();

  const tierCounts: Record<string, number> = {
    '': scopedLeads.length,
    QUALIFIED: scopedLeads.filter(
      (l) => l.qualificationTier === 'TIER_1_CLEAN' || l.qualificationTier === 'TIER_2_OVERCAP',
    ).length,
    TIER_1_CLEAN: scopedLeads.filter((l) => l.qualificationTier === 'TIER_1_CLEAN').length,
    TIER_2_OVERCAP: scopedLeads.filter((l) => l.qualificationTier === 'TIER_2_OVERCAP').length,
    TIER_3_REVIEW: scopedLeads.filter((l) => l.qualificationTier === 'TIER_3_REVIEW').length,
    TIER_4_FAIL: scopedLeads.filter((l) => l.qualificationTier === 'TIER_4_FAIL').length,
  };

  const resolvedRunId =
    filters.runId === 'latest'
      ? scopedRuns[0]?.runId || ''
      : filters.runId || '';
  const resolvedRun = resolvedRunId
    ? scopedRuns.find((r) => r.runId === resolvedRunId) || null
    : null;
  const runScopedLeads = useMemo(
    () =>
      resolvedRunId
        ? selectLeadsForScopeRun(scopedLeads, effectiveScopeId, resolvedRunId)
        : [],
    [scopedLeads, effectiveScopeId, resolvedRunId],
  );

  const filtered = scopedLeads.filter((l) => {
    if (filters.runId && filters.runId !== 'latest' && l.lastRunId !== filters.runId) {
      return false;
    }
    if (filters.runId === 'latest' && scopedRuns[0] && l.lastRunId !== scopedRuns[0].runId) {
      return false;
    }
    if (filters.tier === 'QUALIFIED') {
      if (l.qualificationTier !== 'TIER_1_CLEAN' && l.qualificationTier !== 'TIER_2_OVERCAP') {
        return false;
      }
    } else if (filters.tier && l.qualificationTier !== filters.tier) {
      return false;
    }
    if (filters.status) {
      const stage = inferDefaultLifecycleStage(l);
      if (stage !== filters.status) return false;
    }
    if (filters.icp && l.icpSegment !== filters.icp) return false;
    if (filters.modelState === 'primary' && l.usedFallback) return false;
    if (filters.modelState === 'fallback' && !l.usedFallback) return false;
    if (filters.q) {
      const q = filters.q.toLowerCase();
      const hay = `${l.companyName} ${l.domain} ${l.city} ${l.icpSegment} ${l.legalName} ${l.cin} ${l.llpin || ''} ${l.gstin || ''} ${l.pan || ''} ${l.companyStatus || ''} ${l.entityType || ''} ${l.purposeCode} ${l.primaryEmail || ''} ${l.primaryPhone || ''} ${l.annualTurnover || ''} ${(l.competitorTags || []).join(' ')} ${l.competitorEvidence || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (filters.dateFrom || filters.dateTo) {
      const d = toDateSafe(l.updatedAt || l.createdAt);
      if (d) {
        const iso = d.toISOString().slice(0, 10);
        if (filters.dateFrom && iso < filters.dateFrom) return false;
        if (filters.dateTo && iso > filters.dateTo) return false;
      }
    }
    return true;
  });

  const canDeleteCheck = (lead: LeadMasterRecord) =>
    canDeleteLead ? canDeleteLead(lead) : false;

  const selectedLeads = useMemo(
    () => scopedLeads.filter((l) => selectedIdSet.has(l.leadId)),
    [scopedLeads, selectedIdSet],
  );
  const selectedDeleteSummary = useMemo(
    () => computeBulkDeleteSummary(scopedLeads, activeSelectedIds, canDeleteCheck),
    [scopedLeads, activeSelectedIds, canDeleteLead],
  );
  const runDeleteSummary = useMemo(
    () =>
      computeBulkDeleteSummary(
        runScopedLeads,
        runScopedLeads.map((l) => l.leadId),
        canDeleteCheck,
      ),
    [runScopedLeads, canDeleteLead],
  );

  const visibleSelectedCount = filtered.filter((l) => selectedIdSet.has(l.leadId)).length;
  const allVisibleSelected = filtered.length > 0 && visibleSelectedCount === filtered.length;

  const toggleLeadSelection = (leadId: string) => {
    setConfirmDeleteSelected(false);
    setSelectedLeadIds((prev) =>
      prev.includes(leadId) ? prev.filter((id) => id !== leadId) : [...prev, leadId],
    );
  };

  const toggleSelectAllVisible = () => {
    setConfirmDeleteSelected(false);
    if (allVisibleSelected) {
      const visibleIds = new Set(filtered.map((l) => l.leadId));
      setSelectedLeadIds((prev) => prev.filter((id) => !visibleIds.has(id)));
    } else {
      const merged = new Set(activeSelectedIds);
      filtered.forEach((l) => merged.add(l.leadId));
      setSelectedLeadIds(Array.from(merged));
    }
  };

  const isQualifiedLead = (l: LeadMasterRecord) =>
    l.qualificationTier === 'TIER_1_CLEAN' || l.qualificationTier === 'TIER_2_OVERCAP';
  const pendingFiltered = filtered.filter(
    (l) => isQualifiedLead(l) && l.pipelineStatus !== 'ENRICHED',
  );
  const scopeNameById = new Map(scopes.map((s) => [s.scopeId, s.name]));
  const resumableBatchJob = useMemo(() => {
    if (!resumableBatchEnrichJobs || resumableBatchEnrichJobs.length === 0) return null;
    if (effectiveScopeId) {
      return resumableBatchEnrichJobs.find((j) => j.scopeId === effectiveScopeId) || null;
    }
    return resumableBatchEnrichJobs[0] || null;
  }, [resumableBatchEnrichJobs, effectiveScopeId]);
  const isBusy = Boolean(bulkEnrichProgress || bulkDeleteProgress || isPipelineRunning);
  const canRunForLead = (lead: LeadMasterRecord) =>
    canRunScope ? canRunScope(lead.scopeId) : canRun;
  const runnableFiltered = useMemo(
    () => filtered.filter((l) => canRunForLead(l)),
    [filtered, canRunScope, canRun],
  );
  const runnableRunScoped = useMemo(
    () => runScopedLeads.filter((l) => canRunForLead(l)),
    [runScopedLeads, canRunScope, canRun],
  );
  const runnableSelected = useMemo(
    () => selectedLeads.filter((l) => canRunForLead(l)),
    [selectedLeads, canRunScope, canRun],
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-3 sm:gap-4">
        <div className="min-w-0 flex-1">
          {activeScope && (
            <p className="text-xs font-medium text-[#5A189A] mb-0.5">
              Scope · {activeScope.name}
            </p>
          )}
          <h1 className="text-xl sm:text-2xl font-bold text-[#1A1A1A]">
            {targeting.isPersonOnly ? 'All People Leads' : 'All Leads'}
          </h1>
          <p className="text-xs sm:text-sm text-[#5C6470]">
            {targeting.isPersonOnly
              ? `Select leads to re-audit, enrich, or delete in bulk, or click any person to inspect their details.${targeting.personCategories.length > 0 ? ` Target categories: ${targeting.personCategories.join(', ')}.` : ''}`
              : 'Select leads to re-audit under updated criteria, run additional enrichment, or delete individually or in bulk.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full lg:justify-end">
          {onReAuditAndEnrichLeads && runnableFiltered.length > 0 && (
            <button
              type="button"
              onClick={() =>
                onReAuditAndEnrichLeads(runnableFiltered, {
                  stageMode: 'from_stage_3_to_4',
                  skipAlreadyEnriched: false,
                  label: `${runnableFiltered.length} filtered lead(s)`,
                })
              }
              className={`w-full sm:w-auto inline-flex items-center justify-center gap-1.5 h-9 px-3.5 text-xs font-medium border border-[#5A189A]/30 bg-[#F7F2FC] text-[#5A189A] rounded-md hover:bg-[#EFE6FA] whitespace-nowrap transition-opacity ${
                isBusy ? 'opacity-70' : ''
              }`}
              title={
                isBusy
                  ? 'Another background job is active — click to view status or switch'
                  : 'Re-evaluate visible leads against current scope gates & criteria, then run additional enrichment on qualifying leads'
              }
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Re-Audit &amp; Enrich ({runnableFiltered.length})
            </button>
          )}
          {canRun && onEnrichPendingLeads && (pendingFiltered.length > 0 || bulkEnrichProgress) && (
            <button
              type="button"
              disabled={Boolean(bulkEnrichProgress) || Boolean(bulkDeleteProgress)}
              onClick={() => onEnrichPendingLeads(pendingFiltered)}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 h-9 px-3.5 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-60 whitespace-nowrap"
            >
              {bulkEnrichProgress ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Enriching {bulkEnrichProgress.completed}/{bulkEnrichProgress.total}...
                </>
              ) : (
                <>
                  <Sparkles className="w-3.5 h-3.5" />
                  Enrich Pending ({pendingFiltered.length})
                </>
              )}
            </button>
          )}
          {canRun && bulkEnrichProgress && onStopBatchEnrich && (
            <button
              type="button"
              onClick={onStopBatchEnrich}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 h-9 px-3.5 text-xs font-semibold bg-[#D97706] text-white rounded-md hover:bg-[#B45309] whitespace-nowrap"
              title="Pause batch enrichment and save current checkpoint"
            >
              <Square className="w-3.5 h-3.5" />
              Pause
            </button>
          )}
          {canRun && !bulkEnrichProgress && !bulkDeleteProgress && resumableBatchJob && onResumeBatchEnrich && (
            <button
              type="button"
              onClick={() => onResumeBatchEnrich(resumableBatchJob)}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 h-9 px-3.5 text-xs font-semibold bg-[#D97706] text-white rounded-md hover:bg-[#B45309] whitespace-nowrap"
              title="Resume paused batch enrichment from saved checkpoint"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Resume Enrich ({resumableBatchJob.processedCandidates}/{resumableBatchJob.totalCandidates})
            </button>
          )}
          {isAdmin && (
            <button
              type="button"
              onClick={() => setViewAllScopes((v) => !v)}
              className={`w-full sm:w-auto inline-flex items-center justify-center gap-1.5 h-9 px-3.5 text-xs font-medium rounded-md border whitespace-nowrap ${
                viewAllScopes
                  ? 'bg-[#5A189A] text-white border-[#5A189A]'
                  : 'bg-white text-[#1A1A1A] border-[#E5E7EB] hover:bg-[#F5F6F8]'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              {viewAllScopes ? `All Scopes (${leads.length})` : 'View All Scopes'}
            </button>
          )}
          {isAdmin && canDownload && onDownloadAllScopes && (
            <button
              type="button"
              disabled={exportingAll || leads.length === 0}
              onClick={async () => {
                if (exportingAll) return;
                setExportingAll(true);
                try {
                  await onDownloadAllScopes();
                } finally {
                  setExportingAll(false);
                }
              }}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 h-9 px-3.5 text-xs font-semibold bg-[#1A1A1A] text-white rounded-md hover:bg-[#333333] disabled:opacity-60 whitespace-nowrap"
            >
              {exportingAll ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              {exportingAll ? 'Exporting All...' : `Download All Scopes (${leads.length})`}
            </button>
          )}
          {canDownload && (
            <button
              type="button"
              disabled={exporting}
              onClick={async () => {
                if (exporting) return;
                setExporting(true);
                try {
                  await onExportFiltered(filtered);
                } finally {
                  setExporting(false);
                }
              }}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 h-9 px-3.5 text-xs font-medium border border-[#E5E7EB] bg-white text-[#1A1A1A] rounded-md hover:bg-[#F5F6F8] disabled:opacity-60 whitespace-nowrap"
            >
              {exporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
              {exporting ? 'Downloading...' : `Download (${filtered.length})`}
            </button>
          )}
        </div>
      </div>

      {/* Tier Segmented Tabs + Lifecycle Stage Filter */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
        <div className="flex items-center gap-1 p-1 bg-white border border-[#E5E7EB] rounded-lg overflow-x-auto no-scrollbar max-w-full sm:w-fit">
          {TIER_TABS.map((t) => {
            const active = filters.tier === t.key;
            const count = tierCounts[t.key] ?? 0;
            return (
              <button
                key={t.key || 'all'}
                type="button"
                onClick={() => onUpdateFilters({ tier: t.key })}
                className={`px-3 py-2 sm:py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-[#5A189A] text-white'
                    : 'text-[#5C6470] hover:text-[#1A1A1A] hover:bg-[#F5F6F8]'
                }`}
              >
                {t.label}{' '}
                <span className="font-mono opacity-80">({count})</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="text-xs text-[#5C6470] whitespace-nowrap">Lifecycle:</span>
          <select
            aria-label="Filter by Lead Lifecycle Stage"
            value={filters.status || ''}
            onChange={(e) => onUpdateFilters({ status: e.target.value })}
            className="px-2.5 py-2 sm:py-1.5 text-xs font-medium bg-white border border-[#E5E7EB] rounded-md text-[#1A1A1A] focus:outline-none focus:border-[#5A189A]"
          >
            <option value="">All Stages ({scopedLeads.length})</option>
            {LEAD_LIFECYCLE_STAGES.map((st) => (
              <option key={st.stage} value={st.stage}>
                {String(st.order).padStart(2, '0')}. {st.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <SharedFilterBar
        filters={filters}
        scopes={scopes}
        runs={scopedRuns}
        activeScopeId={effectiveScopeId}
        activeFilterCount={activeFilterCount}
        onUpdate={onUpdateFilters}
        onReset={onResetFilters}
        onCopyLink={onCopyLink}
        showScope
        showRun
        showTier
        showIcp
        icpOptions={icpOptions}
        showModelState
        searchPlaceholder={
          targeting.isPersonOnly
            ? 'Search person name, role, category, email, mobile, city...'
            : 'Search company, domain, email, mobile, CIN, GSTIN, PAN...'
        }
      />

      {/* Scope Run Action Strip (shown when filtered to a specific run or latest run) */}
      {resolvedRunId && (
        <div className="bg-white border border-[#E5E7EB] rounded-lg px-4 py-3 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-[#1A1A1A] flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span>Scope Run Filter Active</span>
              <span className="font-mono text-[#5A189A]">{resolvedRunId}</span>
              {resolvedRun && (
                <span className="font-mono font-normal text-[#5C6470]">
                  · {formatShortDateTime(resolvedRun.createdAt)}
                </span>
              )}
            </div>
            <p className="text-xs text-[#5C6470] mt-0.5">
              <span className="font-mono font-semibold text-[#1A1A1A]">{runScopedLeads.length}</span>{' '}
              lead{runScopedLeads.length === 1 ? '' : 's'} currently identified from this scope run.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {runScopedLeads.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setConfirmDeleteSelected(false);
                  setSelectedLeadIds(runScopedLeads.map((l) => l.leadId));
                }}
                className="px-3 py-1.5 text-xs font-medium border border-[#E5E7EB] text-[#1A1A1A] rounded-md hover:bg-[#F5F6F8]"
              >
                Select All in Run ({runScopedLeads.length})
              </button>
            )}
            {onReAuditAndEnrichLeads && runnableRunScoped.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  onReAuditAndEnrichLeads(runnableRunScoped, {
                    stageMode: 'from_stage_3_to_4',
                    skipAlreadyEnriched: false,
                    label: `run ${resolvedRunId}`,
                  })
                }
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-[#5A189A]/30 bg-[#F7F2FC] text-[#5A189A] rounded-md hover:bg-[#EFE6FA] transition-opacity ${
                  isBusy ? 'opacity-70' : ''
                }`}
                title={
                  isBusy
                    ? 'Another background job is active — click to view status'
                    : 'Re-evaluate leads in this run against current gates & criteria and enrich qualifying leads'
                }
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Re-Audit &amp; Enrich Run
              </button>
            )}
            {onDeleteLeadsBulk && runDeleteSummary.deletableLeads.length > 0 && (
              confirmDeleteRun ? (
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-red-50 border border-red-200 rounded-md">
                  <span className="text-xs font-medium text-red-700">
                    Delete {runDeleteSummary.deletableLeads.length} lead
                    {runDeleteSummary.deletableLeads.length === 1 ? '' : 's'} from run?
                  </span>
                  <button
                    type="button"
                    disabled={Boolean(bulkDeleteProgress)}
                    onClick={async () => {
                      const target = runDeleteSummary.deletableLeads;
                      setConfirmDeleteRun(false);
                      await onDeleteLeadsBulk(target, `run ${resolvedRunId}`);
                      setSelectedLeadIds((prev) =>
                        prev.filter((id) => !runDeleteSummary.deletableIds.includes(id)),
                      );
                    }}
                    className="px-2 py-1 text-xs font-semibold bg-[#DC2626] text-white rounded hover:bg-[#B91C1C] disabled:opacity-50"
                  >
                    Confirm Delete
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteRun(false)}
                    className="px-2 py-1 text-xs font-medium text-[#5C6470] hover:text-[#1A1A1A]"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={Boolean(bulkDeleteProgress)}
                  onClick={() => setConfirmDeleteRun(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-red-200 text-[#DC2626] bg-white rounded-md hover:bg-red-50 disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Delete Run Leads ({runDeleteSummary.deletableLeads.length})
                </button>
              )
            )}
          </div>
        </div>
      )}

      {/* Bulk Selection & Action Bar */}
      {(selectedLeads.length > 0 || bulkDeleteProgress) && (
        <div className="bg-[#FAF8FD] border border-[#5A189A]/25 rounded-lg px-4 py-3 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            {bulkDeleteProgress ? (
              <span className="inline-flex items-center gap-2 font-medium text-[#DC2626]">
                <Loader2 className="w-4 h-4 animate-spin" />
                Deleting leads ({bulkDeleteProgress.completed}/{bulkDeleteProgress.total}) ·{' '}
                {bulkDeleteProgress.deleted} deleted
                {bulkDeleteProgress.failed > 0 ? `, ${bulkDeleteProgress.failed} failed` : ''}
              </span>
            ) : (
              <>
                <span className="font-semibold text-[#1A1A1A]">
                  <span className="font-mono text-[#5A189A]">{selectedLeads.length}</span> lead
                  {selectedLeads.length === 1 ? '' : 's'} selected
                </span>
                {filtered.length > visibleSelectedCount && (
                  <button
                    type="button"
                    onClick={toggleSelectAllVisible}
                    className="text-[#5A189A] font-medium hover:underline"
                  >
                    Select all {filtered.length} visible
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setSelectedLeadIds([]);
                    setConfirmDeleteSelected(false);
                  }}
                  className="inline-flex items-center gap-1 text-[#5C6470] hover:text-[#1A1A1A]"
                >
                  <X className="w-3.5 h-3.5" />
                  Clear
                </button>
              </>
            )}
          </div>

          {!bulkDeleteProgress && (
            <div className="flex flex-wrap items-center gap-2">
              {onReAuditAndEnrichLeads && runnableSelected.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      onReAuditAndEnrichLeads(runnableSelected, {
                        stageMode: 'from_stage_3_to_4',
                        skipAlreadyEnriched: false,
                        label: `${runnableSelected.length} selected lead(s)`,
                      })
                    }
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#5A189A] text-white rounded-md hover:bg-[#431074] transition-opacity ${
                      isBusy ? 'opacity-70' : ''
                    }`}
                    title={
                      isBusy
                        ? 'Another background job is active — click to view status'
                        : 'Re-evaluate selected leads against the latest gates & scope criteria, then run enrichment on qualifying leads'
                    }
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Re-Audit &amp; Enrich ({runnableSelected.length})
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onReAuditAndEnrichLeads(runnableSelected, {
                        stageMode: 'stage_4_enrich',
                        forceEnrichAll: true,
                        label: `${runnableSelected.length} selected lead(s)`,
                      })
                    }
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-[#5A189A]/30 bg-white text-[#5A189A] rounded-md hover:bg-[#F7F2FC] transition-opacity ${
                      isBusy ? 'opacity-70' : ''
                    }`}
                    title={
                      isBusy
                        ? 'Another background job is active — click to view status'
                        : 'Run additional Stage 4 registry, contact, and MCP enrichment directly on selected leads'
                    }
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    Additional Enrich ({runnableSelected.length})
                  </button>
                </>
              )}

              {onDeleteLeadsBulk && selectedDeleteSummary.deletableLeads.length > 0 && (
                confirmDeleteSelected ? (
                  <div className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-red-50 border border-red-200 rounded-md">
                    <span className="text-xs font-medium text-red-700">
                      Permanently delete {selectedDeleteSummary.deletableLeads.length} lead
                      {selectedDeleteSummary.deletableLeads.length === 1 ? '' : 's'}?
                      {selectedDeleteSummary.blockedLeads.length > 0
                        ? ` (${selectedDeleteSummary.blockedLeads.length} skipped — no delete access)`
                        : ''}
                    </span>
                    <button
                      type="button"
                      onClick={async () => {
                        const target = selectedDeleteSummary.deletableLeads;
                        setConfirmDeleteSelected(false);
                        await onDeleteLeadsBulk(target, `${target.length} selected lead(s)`);
                        setSelectedLeadIds((prev) =>
                          prev.filter((id) => !selectedDeleteSummary.deletableIds.includes(id)),
                        );
                      }}
                      className="px-2 py-1 text-xs font-semibold bg-[#DC2626] text-white rounded hover:bg-[#B91C1C]"
                    >
                      Confirm Delete
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteSelected(false)}
                      className="px-2 py-1 text-xs font-medium text-[#5C6470] hover:text-[#1A1A1A]"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteSelected(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-red-200 bg-white text-[#DC2626] rounded-md hover:bg-red-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Delete Selected ({selectedDeleteSummary.deletableLeads.length})
                  </button>
                )
              )}
            </div>
          )}
        </div>
      )}

      <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-hidden">
        {/* Mobile Record Cards */}
        <div className="md:hidden divide-y divide-[#F0F1F4]">
          {filtered.length > 0 && (
            <div className="px-4 py-2.5 bg-[#F9FAFB] border-b border-[#E5E7EB] flex items-center justify-between text-xs text-[#5C6470]">
              <label className="inline-flex items-center gap-2 font-medium text-[#1A1A1A] cursor-pointer">
                <input
                  type="checkbox"
                  checked={allVisibleSelected}
                  onChange={toggleSelectAllVisible}
                  className="h-4 w-4 rounded border-[#D1D5DB] text-[#5A189A] focus:ring-[#5A189A]"
                />
                Select all visible ({filtered.length})
              </label>
              {activeSelectedIds.length > 0 && (
                <span className="font-mono text-[#5A189A]">{activeSelectedIds.length} chosen</span>
              )}
            </div>
          )}

          {filtered.map((lead) => {
            const isQualified = isQualifiedLead(lead);
            const isEnriched = lead.pipelineStatus === 'ENRICHED';
            const isPending = isQualified && !isEnriched;
            const isRowEnriching = Boolean(enrichingLeadIds[lead.leadId]);
            const isRowDeleting = Boolean(deletingLeadIds[lead.leadId]);
            const isSelected = selectedIdSet.has(lead.leadId);
            const rowDeletable = Boolean(onDeleteLead && canDeleteCheck(lead));
            const isConfirmingRowDelete = confirmDeleteRowId === lead.leadId;

            return (
              <div
                key={lead.leadId}
                role="button"
                tabIndex={0}
                onClick={() => onSelectLead(lead)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectLead(lead);
                  }
                }}
                className={`w-full text-left p-4 space-y-2.5 transition-colors cursor-pointer ${
                  isSelected ? 'bg-[#FAF8FD]' : 'hover:bg-[#F9FAFB] active:bg-[#F5F6F8]'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      aria-label={`Select ${lead.companyName}`}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => toggleLeadSelection(lead.leadId)}
                      className="mt-0.5 h-4 w-4 rounded border-[#D1D5DB] text-[#5A189A] focus:ring-[#5A189A] shrink-0"
                    />
                    <div className="min-w-0">
                      <div className="font-semibold text-sm text-[#1A1A1A] truncate">
                        {lead.companyName}
                      </div>
                      <div className="text-xs font-mono text-[#5C6470] truncate">
                        {lead.domain}
                        {lead.city ? ` · ${lead.city}` : ''}
                      </div>
                      {lead.competitorTags && lead.competitorTags.length > 0 && (
                        <div className="flex flex-wrap gap-1 mt-1">
                          {lead.competitorTags.map((tag) => (
                            <span
                              key={tag}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-semibold bg-[#FFFBEB] text-[#B45309] border border-[#F59E0B]/40 rounded"
                            >
                              <Swords className="w-2.5 h-2.5 shrink-0" />
                              Works with: {tag}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-col items-end gap-1 shrink-0">
                    <span
                      className={`text-[11px] font-mono font-semibold ${
                        lead.qualificationTier === 'TIER_1_CLEAN'
                          ? 'text-[#16A34A]'
                          : lead.qualificationTier === 'TIER_2_OVERCAP'
                            ? 'text-[#5A189A]'
                            : lead.qualificationTier === 'TIER_3_REVIEW'
                              ? 'text-[#D97706]'
                              : lead.qualificationTier === 'TIER_4_FAIL'
                                ? 'text-[#DC2626]'
                                : 'text-[#5C6470]'
                      }`}
                    >
                      {friendlyTierLabel(lead.qualificationTier)}
                    </span>
                    {lead.statusFlagged && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-mono font-semibold bg-red-50 text-red-700 border border-red-200 rounded">
                        <AlertTriangle className="w-3 h-3 shrink-0" />
                        {lead.companyStatus || 'Non-Active'}
                      </span>
                    )}
                  </div>
                </div>

                {(lead.primaryEmail ||
                  lead.primaryPhone ||
                  (!targeting.isPersonOnly &&
                    lead.annualTurnover &&
                    lead.annualTurnover !== 'Unverified')) && (
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-mono text-[#374151]">
                    {lead.primaryEmail && <span className="break-all">{lead.primaryEmail}</span>}
                    {lead.primaryPhone && <span>{lead.primaryPhone}</span>}
                    {!targeting.isPersonOnly &&
                      lead.annualTurnover &&
                      lead.annualTurnover !== 'Unverified' && (
                        <span className="font-semibold text-[#5A189A]">
                          Turnover: {lead.annualTurnover}
                        </span>
                      )}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-mono text-[#5C6470]">
                  <span
                    className={`font-semibold ${
                      LIFECYCLE_STAGE_MAP[inferDefaultLifecycleStage(lead)]?.colorClass ||
                      'text-[#1A1A1A]'
                    }`}
                  >
                    {LIFECYCLE_STAGE_MAP[inferDefaultLifecycleStage(lead)]?.shortLabel || 'New'}
                  </span>
                  <span>·</span>
                  <span>{lead.icpSegment || 'UNCLASSIFIED'}</span>
                  <span>·</span>
                  <span>{lead.contactsCount} contacts</span>
                  {Boolean(lead.mcpEnrichedCount && lead.mcpEnrichedCount > 0) && (
                    <>
                      <span>·</span>
                      <span className="text-[#5A189A]">MCP ×{lead.mcpEnrichedCount}</span>
                    </>
                  )}
                  {showCrossBorderFx && lead.annualSavingsUsd > 0 && (
                    <>
                      <span>·</span>
                      <span className="font-semibold text-[#9A6F18]">
                        ${lead.annualSavingsUsd.toLocaleString()}/yr
                      </span>
                    </>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 text-[11px] text-[#8A929E] pt-1.5 border-t border-[#F5F6F8]">
                  <span className="truncate">
                    {scopeNameById.get(lead.scopeId) || lead.scopeId} ·{' '}
                    {isEnriched
                      ? 'ENRICHED'
                      : isPending
                        ? 'ENRICH PENDING'
                        : 'ENRICH SKIPPED'}
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                    {canRun && isPending && onEnrichLead && (
                      <button
                        type="button"
                        disabled={isRowEnriching || Boolean(bulkEnrichProgress)}
                        onClick={() => onEnrichLead(lead)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-60"
                      >
                        {isRowEnriching ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="w-3.5 h-3.5" />
                        )}
                        {isRowEnriching ? 'Enriching...' : 'Enrich'}
                      </button>
                    )}
                    {rowDeletable && (
                      isConfirmingRowDelete ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            disabled={isRowDeleting}
                            onClick={async () => {
                              setConfirmDeleteRowId(null);
                              await onDeleteLead?.(lead);
                            }}
                            className="px-2 py-1 text-xs font-semibold bg-[#DC2626] text-white rounded hover:bg-[#B91C1C]"
                          >
                            Delete
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteRowId(null)}
                            className="px-2 py-1 text-xs text-[#5C6470] hover:text-[#1A1A1A]"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={isRowDeleting || Boolean(bulkDeleteProgress)}
                          onClick={() => setConfirmDeleteRowId(lead.leadId)}
                          className="p-1.5 text-[#8A929E] hover:text-[#DC2626] rounded border border-[#E5E7EB] disabled:opacity-40"
                          title="Delete lead"
                        >
                          {isRowDeleting ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="w-3.5 h-3.5" />
                          )}
                        </button>
                      )
                    )}
                  </div>
                </div>
              </div>
            );
          })}

          {filtered.length === 0 && (
            <div className="py-10 px-4 text-center text-sm text-[#5C6470]">
              No harvested records match the current filters.
            </div>
          )}
        </div>

        {/* Desktop Table */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E5E7EB] bg-[#F9FAFB] text-xs font-medium text-[#5C6470]">
                <th className="py-2.5 pl-4 pr-2 w-10">
                  <input
                    type="checkbox"
                    aria-label="Select all visible leads"
                    checked={allVisibleSelected}
                    onChange={toggleSelectAllVisible}
                    className="h-4 w-4 rounded border-[#D1D5DB] text-[#5A189A] focus:ring-[#5A189A] cursor-pointer"
                  />
                </th>
                <th className="py-2.5 px-3">
                  {targeting.isPersonOnly ? 'Person & Profile' : 'Company & Website'}
                </th>
                <th className="py-2.5 px-3">
                  {targeting.isPersonOnly ? 'Email & Phone' : 'Email, Phone & Turnover'}
                </th>
                <th className="py-2.5 px-3">Match Status</th>
                <th className="py-2.5 px-3">
                  {targeting.isPersonOnly ? 'Person Category' : 'Category'}
                </th>
                {showCrossBorderFx && (
                  <th className="py-2.5 px-3 text-right">Est. FX Savings</th>
                )}
                <th className="py-2.5 px-3 text-right">Contacts</th>
                <th className="py-2.5 px-3">Scope</th>
                <th className="py-2.5 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F0F1F4] text-sm">
              {filtered.map((lead) => {
                const isQualified = isQualifiedLead(lead);
                const isEnriched = lead.pipelineStatus === 'ENRICHED';
                const isPending = isQualified && !isEnriched;
                const isRowEnriching = Boolean(enrichingLeadIds[lead.leadId]);
                const isRowDeleting = Boolean(deletingLeadIds[lead.leadId]);
                const isSelected = selectedIdSet.has(lead.leadId);
                const rowDeletable = Boolean(onDeleteLead && canDeleteCheck(lead));
                const isConfirmingRowDelete = confirmDeleteRowId === lead.leadId;

                return (
                  <tr
                    key={lead.leadId}
                    onClick={() => onSelectLead(lead)}
                    className={`align-top cursor-pointer transition-colors ${
                      isSelected ? 'bg-[#FAF8FD]' : 'hover:bg-[#F9FAFB]'
                    }`}
                  >
                    <td
                      className="py-3 pl-4 pr-2 w-10"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <input
                        type="checkbox"
                        aria-label={`Select ${lead.companyName}`}
                        checked={isSelected}
                        onChange={() => toggleLeadSelection(lead.leadId)}
                        className="mt-0.5 h-4 w-4 rounded border-[#D1D5DB] text-[#5A189A] focus:ring-[#5A189A] cursor-pointer"
                      />
                    </td>
                    <td className="py-3 px-3 min-w-[200px] max-w-[260px]">
                      <div className="font-semibold text-[#1A1A1A] break-words">{lead.companyName}</div>
                      <div className="text-xs font-mono text-[#5C6470]">
                        {lead.domain}
                        {lead.city ? ` · ${lead.city}` : ''}
                      </div>
                      {lead.competitorTags && lead.competitorTags.length > 0 && (
                        <div className="flex flex-wrap gap-1 mt-1">
                          {lead.competitorTags.map((tag) => (
                            <span
                              key={tag}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-semibold bg-[#FFFBEB] text-[#B45309] border border-[#F59E0B]/40 rounded"
                            >
                              <Swords className="w-2.5 h-2.5 shrink-0" />
                              Works with: {tag}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-3 text-xs font-mono max-w-[210px]">
                      <div className="text-[#1A1A1A] truncate" title={lead.primaryEmail || ''}>
                        {lead.primaryEmail || '—'}
                      </div>
                      <div className="text-[#5C6470] truncate">
                        {lead.primaryPhone || 'No phone'}
                        {!targeting.isPersonOnly &&
                        lead.annualTurnover &&
                        lead.annualTurnover !== 'Unverified'
                          ? ` · ${lead.annualTurnover}`
                          : ''}
                      </div>
                    </td>
                    <td className="py-3 px-3 text-xs font-mono">
                      <div
                        className={`font-semibold ${
                          lead.qualificationTier === 'TIER_1_CLEAN'
                            ? 'text-[#16A34A]'
                            : lead.qualificationTier === 'TIER_2_OVERCAP'
                              ? 'text-[#5A189A]'
                              : lead.qualificationTier === 'TIER_3_REVIEW'
                                ? 'text-[#D97706]'
                                : lead.qualificationTier === 'TIER_4_FAIL'
                                  ? 'text-[#DC2626]'
                                  : 'text-[#5C6470]'
                        }`}
                      >
                        {friendlyTierLabel(lead.qualificationTier)}
                      </div>
                      <div className={isPending ? 'text-[#D97706]' : 'text-[#8A929E]'}>
                        {isEnriched
                          ? 'Contacts Ready'
                          : isPending
                            ? 'Contacts Pending'
                            : 'Enrichment Skipped'}
                      </div>
                      <div className="text-[11px] mt-0.5">
                        <span
                          className={
                            LIFECYCLE_STAGE_MAP[inferDefaultLifecycleStage(lead)]?.colorClass ||
                            'text-[#5C6470]'
                          }
                        >
                          {LIFECYCLE_STAGE_MAP[inferDefaultLifecycleStage(lead)]?.shortLabel ||
                            'New'}
                        </span>
                        {Boolean(lead.mcpEnrichedCount && lead.mcpEnrichedCount > 0) && (
                          <span className="text-[#5A189A]"> · MCP ×{lead.mcpEnrichedCount}</span>
                        )}
                      </div>
                      {lead.statusFlagged && (
                        <div className="inline-flex items-center gap-1 mt-1 px-1.5 py-0.5 text-[10px] font-semibold bg-red-50 text-red-700 border border-red-200 rounded">
                          <AlertTriangle className="w-3 h-3 shrink-0" />
                          {lead.companyStatus || 'Non-Active'}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-3 text-xs font-mono">
                      <div className="text-[#1A1A1A]">{lead.icpSegment || '—'}</div>
                      <div className="text-[#5C6470]">
                        {lead.matchedSignalsCount} signals
                        {lead.triggeredExclusions.length > 0
                          ? ` · Excl: ${lead.triggeredExclusions.join(',')}`
                          : ''}
                      </div>
                    </td>
                    {showCrossBorderFx && (
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-xs">
                        {lead.annualSavingsUsd > 0 ? (
                          <>
                            <div className="font-semibold text-[#9A6F18]">
                              ${lead.annualSavingsUsd.toLocaleString()}
                            </div>
                            <div className="text-[#5C6470]">{lead.purposeCode || 'P0802'}</div>
                          </>
                        ) : (
                          <span className="text-[#8A929E]">—</span>
                        )}
                      </td>
                    )}
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-xs text-[#1A1A1A]">
                      <div>{lead.contactsCount}</div>
                      {Boolean(lead.forumSourcesCount && lead.forumSourcesCount > 0) && (
                        <div className="text-[11px] text-[#5C6470]">
                          {lead.forumSourcesCount} forums
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-3 text-xs max-w-[165px]">
                      <div className="text-[#1A1A1A] truncate">
                        {scopeNameById.get(lead.scopeId) || lead.scopeId}
                      </div>
                      <div
                        className={`font-mono truncate ${
                          lead.usedFallback ? 'text-[#D97706]' : 'text-[#5C6470]'
                        }`}
                      >
                        {lead.usedFallback
                          ? `Fallback (${lead.activeModel})`
                          : lead.activeModel || '—'}
                      </div>
                    </td>
                    <td
                      className="py-3 px-4 text-right whitespace-nowrap"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center justify-end gap-1.5">
                        {canRun && isPending && onEnrichLead ? (
                          <button
                            type="button"
                            disabled={isRowEnriching || Boolean(bulkEnrichProgress)}
                            onClick={() => onEnrichLead(lead)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-60"
                          >
                            {isRowEnriching ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Sparkles className="w-3.5 h-3.5" />
                            )}
                            {isRowEnriching ? 'Enriching...' : 'Enrich'}
                          </button>
                        ) : (
                          <span className="text-xs font-mono text-[#5C6470]">
                            {formatShortDateTime(lead.updatedAt || lead.createdAt)}
                          </span>
                        )}

                        {rowDeletable && (
                          isConfirmingRowDelete ? (
                            <div className="inline-flex items-center gap-1 ml-1">
                              <button
                                type="button"
                                disabled={isRowDeleting}
                                onClick={async () => {
                                  setConfirmDeleteRowId(null);
                                  await onDeleteLead?.(lead);
                                }}
                                className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold bg-[#DC2626] text-white rounded hover:bg-[#B91C1C]"
                                title="Confirm delete lead"
                              >
                                <Check className="w-3 h-3" />
                                Delete
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteRowId(null)}
                                className="px-1.5 py-1 text-xs text-[#5C6470] hover:text-[#1A1A1A]"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={isRowDeleting || Boolean(bulkDeleteProgress)}
                              onClick={() => setConfirmDeleteRowId(lead.leadId)}
                              className="p-1.5 text-[#8A929E] hover:text-[#DC2626] rounded hover:bg-red-50 disabled:opacity-40"
                              title="Delete this lead"
                            >
                              {isRowDeleting ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Trash2 className="w-3.5 h-3.5" />
                              )}
                            </button>
                          )
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}

              {filtered.length === 0 && (
                <tr>
                  <td
                    colSpan={showCrossBorderFx ? 9 : 8}
                    className="py-10 text-center text-sm text-[#5C6470]"
                  >
                    No harvested records match the current filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
