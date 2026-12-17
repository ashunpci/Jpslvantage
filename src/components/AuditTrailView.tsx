import { ChevronDown, ChevronRight, ExternalLink, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { AUDIT_SHEET_DEFINITIONS } from '../shared/catalog.ts';
import {
  computeBulkDeleteSummary,
  selectLeadsForScopeRun,
} from '../shared/leadOperations.ts';
import type {
  AuditSheetCategory,
  HarvestScopeRecord,
  LeadMasterRecord,
  PipelineRunRecord,
  RunAuditEntryRecord,
  UrlFilterState,
} from '../shared/types.ts';
import {
  fetchRunAuditEntries,
  formatShortDateTime,
  toDateSafe,
} from '../lib/firestoreStore.ts';
import { SharedFilterBar } from './SharedFilterBar.tsx';

interface AuditTrailViewProps {
  scopes: HarvestScopeRecord[];
  runs: PipelineRunRecord[];
  leads: LeadMasterRecord[];
  activeScopeId?: string;
  filters: UrlFilterState;
  activeFilterCount: number;
  canRun?: boolean;
  isPipelineRunning?: boolean;
  canDeleteLead?: (lead: LeadMasterRecord) => boolean;
  deletingLeadIds?: Record<string, boolean>;
  bulkDeleteProgress?: { completed: number; total: number; deleted: number; failed: number } | null;
  onUpdateFilters: (patch: Partial<UrlFilterState>) => void;
  onResetFilters: () => void;
  onCopyLink: () => Promise<boolean>;
  onSelectLead: (lead: LeadMasterRecord) => void;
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
}

export function AuditTrailView({
  scopes,
  runs,
  leads,
  activeScopeId,
  filters,
  activeFilterCount,
  canRun = true,
  isPipelineRunning = false,
  canDeleteLead,
  deletingLeadIds = {},
  bulkDeleteProgress = null,
  onUpdateFilters,
  onResetFilters,
  onCopyLink,
  onSelectLead,
  onDeleteLead,
  onDeleteLeadsBulk,
  onReAuditAndEnrichLeads,
}: AuditTrailViewProps) {
  const [entries, setEntries] = useState<RunAuditEntryRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [expandedId, setExpandedId] = useState<string>('');
  const [confirmDeleteRun, setConfirmDeleteRun] = useState(false);
  const [confirmDeleteLeadId, setConfirmDeleteLeadId] = useState<string | null>(null);

  const effectiveScopeId = activeScopeId || filters.scopeId || scopes[0]?.scopeId || '';
  const activeScope = scopes.find((s) => s.scopeId === effectiveScopeId) || null;

  const scopedRuns = useMemo(
    () => (effectiveScopeId ? runs.filter((r) => r.scopeId === effectiveScopeId) : []),
    [runs, effectiveScopeId],
  );
  const scopedLeads = useMemo(
    () => (effectiveScopeId ? leads.filter((l) => l.scopeId === effectiveScopeId) : []),
    [leads, effectiveScopeId],
  );

  // Guard against stale runId belonging to a previously selected scope
  const safeRunId = useMemo(() => {
    if (!filters.runId || filters.runId === 'latest') return filters.runId;
    return scopedRuns.some((r) => r.runId === filters.runId) ? filters.runId : '';
  }, [filters.runId, scopedRuns]);

  const safeFilters = useMemo(
    () => (safeRunId === filters.runId ? filters : { ...filters, runId: safeRunId }),
    [filters, safeRunId],
  );

  const targetRunIds = useMemo(() => {
    if (!effectiveScopeId || scopedRuns.length === 0) return [];
    if (safeRunId === 'latest') {
      return scopedRuns.slice(0, 1).map((r) => r.runId);
    }
    if (safeRunId && scopedRuns.some((r) => r.runId === safeRunId)) {
      return [safeRunId];
    }
    return scopedRuns.slice(0, 5).map((r) => r.runId);
  }, [effectiveScopeId, scopedRuns, safeRunId]);

  const runKey = targetRunIds.join(',');

  // Immediately clear stale UI state when switching scopes so another scope's entries never flash
  useEffect(() => {
    setEntries([]);
    setExpandedId('');
    setConfirmDeleteRun(false);
    setConfirmDeleteLeadId(null);
  }, [effectiveScopeId]);

  useEffect(() => {
    let cancelled = false;
    if (!effectiveScopeId || targetRunIds.length === 0) {
      setEntries([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setEntries([]);
    Promise.all(targetRunIds.map((rid) => fetchRunAuditEntries(rid)))
      .then((chunks) => {
        if (cancelled) return;
        const merged = chunks
          .flat()
          .filter((entry) => !effectiveScopeId || entry.scopeId === effectiveScopeId)
          .sort((a, b) => {
            const ta = toDateSafe(a.createdAt)?.getTime() || 0;
            const tb = toDateSafe(b.createdAt)?.getTime() || 0;
            return tb - ta;
          });
        setEntries(merged);
      })
      .catch(() => {
        if (!cancelled) setEntries([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [effectiveScopeId, runKey]);

  const activeSheet: AuditSheetCategory = filters.sheet || 'runOverview';

  const baseFiltered = entries.filter((e) => {
    if (effectiveScopeId && e.scopeId !== effectiveScopeId) return false;
    if (filters.outcome && e.outcome !== filters.outcome) return false;
    if (filters.modelState === 'primary' && e.usedFallback) return false;
    if (filters.modelState === 'fallback' && !e.usedFallback) return false;
    if (filters.q) {
      const q = filters.q.toLowerCase();
      const hay = `${e.domain} ${e.companyName} ${e.badge} ${e.summary} ${e.errorReason} ${e.activeModel}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (filters.dateFrom || filters.dateTo) {
      const d = toDateSafe(e.createdAt);
      if (d) {
        const iso = d.toISOString().slice(0, 10);
        if (filters.dateFrom && iso < filters.dateFrom) return false;
        if (filters.dateTo && iso > filters.dateTo) return false;
      }
    }
    return true;
  });

  const selectedSingleRunId =
    targetRunIds.length === 1 ? targetRunIds[0] : '';
  const selectedRunLeads = useMemo(
    () =>
      selectedSingleRunId
        ? selectLeadsForScopeRun(scopedLeads, effectiveScopeId, selectedSingleRunId)
        : [],
    [scopedLeads, effectiveScopeId, selectedSingleRunId],
  );
  const canDeleteCheck = (lead: LeadMasterRecord) =>
    canDeleteLead ? canDeleteLead(lead) : false;
  const runDeleteSummary = useMemo(
    () =>
      computeBulkDeleteSummary(
        selectedRunLeads,
        selectedRunLeads.map((l) => l.leadId),
        canDeleteCheck,
      ),
    [selectedRunLeads, canDeleteLead],
  );

  useEffect(() => {
    setConfirmDeleteRun(false);
  }, [selectedSingleRunId]);

  const sheetEntries = baseFiltered.filter((e) => e.sheetCategory === activeSheet);

  return (
    <div className="space-y-5">
      <div>
        {activeScope && (
          <p className="text-xs font-medium text-[#5A189A] mb-0.5">
            Scope · {activeScope.name}
          </p>
        )}
        <h1 className="text-xl sm:text-2xl font-bold text-[#1A1A1A]">Audit Trail</h1>
        <p className="text-xs sm:text-sm text-[#5C6470]">
          Inspect exact WORKED, FAILED, and SKIPPED outcomes for{' '}
          <span className="font-medium text-[#1A1A1A]">
            {activeScope?.name || 'the selected scope'}
          </span>{' '}
          across all 7 operational layers, including model fallback provenance.
        </p>
      </div>

      <SharedFilterBar
        filters={safeFilters}
        scopes={scopes}
        runs={scopedRuns}
        activeScopeId={effectiveScopeId}
        activeFilterCount={activeFilterCount}
        onUpdate={onUpdateFilters}
        onReset={onResetFilters}
        onCopyLink={onCopyLink}
        showScope
        showRun
        showOutcome
        showModelState
        searchPlaceholder="Search domain, company, error reason, model..."
      />

      {selectedSingleRunId && selectedRunLeads.length > 0 && (
        <div className="bg-white border border-[#E5E7EB] rounded-lg px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="text-xs">
            <span className="font-semibold text-[#1A1A1A]">Run </span>
            <span className="font-mono text-[#5A189A]">{selectedSingleRunId}</span>
            <span className="text-[#5C6470]">
              {' '}
              · <strong className="font-mono text-[#1A1A1A]">{selectedRunLeads.length}</strong> lead
              {selectedRunLeads.length === 1 ? '' : 's'} linked to this run
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canRun && onReAuditAndEnrichLeads && (
              <button
                type="button"
                onClick={() =>
                  onReAuditAndEnrichLeads(selectedRunLeads, {
                    stageMode: 'from_stage_3_to_4',
                    skipAlreadyEnriched: false,
                    label: `run ${selectedSingleRunId}`,
                  })
                }
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-[#5A189A]/30 bg-[#F7F2FC] text-[#5A189A] rounded-md hover:bg-[#EFE6FA] transition-opacity ${
                  isPipelineRunning || Boolean(bulkDeleteProgress) ? 'opacity-70' : ''
                }`}
                title={
                  isPipelineRunning
                    ? 'Another background job is active — click to view status'
                    : 'Re-evaluate leads from this run against updated rules and enrich qualifying leads'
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
                    {runDeleteSummary.deletableLeads.length === 1 ? '' : 's'}?
                  </span>
                  <button
                    type="button"
                    disabled={Boolean(bulkDeleteProgress)}
                    onClick={async () => {
                      setConfirmDeleteRun(false);
                      await onDeleteLeadsBulk(
                        runDeleteSummary.deletableLeads,
                        `run ${selectedSingleRunId}`,
                      );
                    }}
                    className="px-2 py-1 text-xs font-semibold bg-[#DC2626] text-white rounded hover:bg-[#B91C1C]"
                  >
                    Confirm Delete
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteRun(false)}
                    className="px-1.5 py-1 text-xs text-[#5C6470] hover:text-[#1A1A1A]"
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

      {/* 7 Operational Sheet Sub-Views */}
      <div className="flex items-center sm:flex-wrap gap-1 p-1 bg-white border border-[#E5E7EB] rounded-lg overflow-x-auto no-scrollbar">
        {AUDIT_SHEET_DEFINITIONS.map((sheet) => {
          const count = baseFiltered.filter((e) => e.sheetCategory === sheet.key).length;
          const active = activeSheet === sheet.key;
          return (
            <button
              key={sheet.key}
              type="button"
              onClick={() => onUpdateFilters({ sheet: sheet.key })}
              className={`px-3 py-2 sm:py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                active
                  ? 'bg-[#5A189A] text-white'
                  : 'text-[#5C6470] hover:text-[#1A1A1A] hover:bg-[#F5F6F8]'
              }`}
            >
              {sheet.label} <span className="font-mono opacity-80">({count})</span>
            </button>
          );
        })}
      </div>

      {/* Audit Entries Table */}
      <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-hidden">
        {loading ? (
          <div className="p-10 text-center text-sm text-[#5C6470]">Loading audit trail entries...</div>
        ) : sheetEntries.length === 0 ? (
          <div className="p-10 text-center text-sm text-[#5C6470]">
            No audit entries recorded in this view for the selected run/filters.
          </div>
        ) : (
          <div className="divide-y divide-[#F0F1F4]">
            {sheetEntries.map((entry) => {
              const expanded = expandedId === entry.entryId;
              const linkedLead = entry.leadId
                ? scopedLeads.find((l) => l.leadId === entry.leadId)
                : undefined;

              return (
                <div key={entry.entryId} className="hover:bg-[#F9FAFB] transition-colors">
                  <div className="px-4 py-3 flex items-start justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => setExpandedId(expanded ? '' : entry.entryId)}
                      className="flex items-start gap-2.5 text-left flex-1 min-w-0"
                    >
                      {expanded ? (
                        <ChevronDown className="w-4 h-4 text-[#5C6470] mt-0.5 shrink-0" />
                      ) : (
                        <ChevronRight className="w-4 h-4 text-[#5C6470] mt-0.5 shrink-0" />
                      )}
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span
                            className={`font-mono font-semibold ${
                              entry.outcome === 'WORKED'
                                ? 'text-[#16A34A]'
                                : entry.outcome === 'FAILED'
                                  ? 'text-[#DC2626]'
                                  : 'text-[#D97706]'
                            }`}
                          >
                            {entry.outcome}
                          </span>
                          <span className="text-[#8A929E]">·</span>
                          <span className="font-mono font-medium text-[#1A1A1A]">{entry.badge}</span>
                          {entry.domain && (
                            <>
                              <span className="text-[#8A929E]">·</span>
                              <span className="font-mono text-[#5A189A]">{entry.domain}</span>
                            </>
                          )}
                          {entry.companyName && (
                            <>
                              <span className="text-[#8A929E]">·</span>
                              <span className="font-medium text-[#1A1A1A]">{entry.companyName}</span>
                            </>
                          )}
                        </div>
                        <p className="text-sm text-[#1A1A1A]">{entry.summary}</p>
                        <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-[#5C6470]">
                          <span>{formatShortDateTime(entry.createdAt)}</span>
                          <span>·</span>
                          <span>
                            {entry.usedFallback ? `Fallback: ${entry.activeModel}` : entry.activeModel}
                          </span>
                          {entry.metricsText && (
                            <>
                              <span>·</span>
                              <span>{entry.metricsText}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </button>

                    {linkedLead && (
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => onSelectLead(linkedLead)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-[#5A189A] hover:underline"
                        >
                          Inspect
                          <ExternalLink className="w-3.5 h-3.5" />
                        </button>
                        {onDeleteLead && canDeleteCheck(linkedLead) && (
                          confirmDeleteLeadId === linkedLead.leadId ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={Boolean(deletingLeadIds[linkedLead.leadId])}
                                onClick={async () => {
                                  setConfirmDeleteLeadId(null);
                                  await onDeleteLead(linkedLead);
                                }}
                                className="px-2 py-0.5 text-[11px] font-semibold bg-[#DC2626] text-white rounded hover:bg-[#B91C1C]"
                              >
                                Delete
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteLeadId(null)}
                                className="px-1 text-[11px] text-[#5C6470] hover:text-[#1A1A1A]"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={Boolean(deletingLeadIds[linkedLead.leadId])}
                              onClick={() => setConfirmDeleteLeadId(linkedLead.leadId)}
                              className="p-1 text-[#8A929E] hover:text-[#DC2626] rounded hover:bg-red-50 disabled:opacity-40"
                              title="Delete linked lead"
                            >
                              {deletingLeadIds[linkedLead.leadId] ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Trash2 className="w-3.5 h-3.5" />
                              )}
                            </button>
                          )
                        )}
                      </div>
                    )}
                  </div>

                  {expanded && (
                    <div className="px-4 sm:px-10 pb-3 pt-2 text-xs space-y-1.5 border-t border-[#F5F6F8] bg-[#FAFAFB]">
                      <div className="font-mono text-[#5C6470] break-all">
                        Run ID: {entry.runId} · Phase: {entry.phase} · Scope: {entry.scopeId}
                      </div>
                      {entry.errorReason && (
                        <div className="p-2.5 rounded bg-[#FEF2F2] border border-[#FECACA] text-[#DC2626] font-mono break-words">
                          Error: {entry.errorReason}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
