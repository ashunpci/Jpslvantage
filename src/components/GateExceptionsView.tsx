import { Loader2, RotateCw, Sparkles } from 'lucide-react';
import { useState } from 'react';
import type {
  HarvestScopeRecord,
  LeadMasterRecord,
  PipelineRunRecord,
  UrlFilterState,
} from '../shared/types.ts';
import { SharedFilterBar } from './SharedFilterBar.tsx';

interface GateExceptionsViewProps {
  leads: LeadMasterRecord[];
  scopes: HarvestScopeRecord[];
  runs: PipelineRunRecord[];
  activeScopeId?: string;
  filters: UrlFilterState;
  activeFilterCount: number;
  isPipelineRunning: boolean;
  canRun?: boolean;
  enrichingLeadIds?: Record<string, boolean>;
  onUpdateFilters: (patch: Partial<UrlFilterState>) => void;
  onResetFilters: () => void;
  onCopyLink: () => Promise<boolean>;
  onSelectLead: (lead: LeadMasterRecord) => void;
  onEnrichLead?: (lead: LeadMasterRecord) => Promise<void>;
  onReAuditLead: (lead: LeadMasterRecord) => void;
}

export function GateExceptionsView({
  leads,
  scopes,
  runs,
  activeScopeId,
  filters,
  activeFilterCount,
  isPipelineRunning,
  canRun = true,
  enrichingLeadIds = {},
  onUpdateFilters,
  onResetFilters,
  onCopyLink,
  onSelectLead,
  onEnrichLead,
  onReAuditLead,
}: GateExceptionsViewProps) {
  const [viewMode, setViewMode] = useState<'exceptions' | 'all'>('exceptions');

  const effectiveScopeId = activeScopeId || filters.scopeId || scopes[0]?.scopeId || '';
  const activeScope = scopes.find((s) => s.scopeId === effectiveScopeId) || null;
  const scopedLeads = effectiveScopeId
    ? leads.filter((l) => l.scopeId === effectiveScopeId)
    : leads;
  const scopedRuns = effectiveScopeId
    ? runs.filter((r) => r.scopeId === effectiveScopeId)
    : runs;

  const showingQualifiedTier =
    filters.tier === 'QUALIFIED' ||
    filters.tier === 'TIER_1_CLEAN' ||
    filters.tier === 'TIER_2_OVERCAP';
  const effectiveViewMode = showingQualifiedTier ? 'all' : viewMode;

  const filtered = scopedLeads.filter((l) => {
    if (effectiveViewMode === 'exceptions') {
      if (
        l.qualificationTier !== 'TIER_3_REVIEW' &&
        l.qualificationTier !== 'TIER_4_FAIL' &&
        !l.isExcluded
      ) {
        return false;
      }
    }
    if (filters.tier === 'QUALIFIED') {
      if (l.qualificationTier !== 'TIER_1_CLEAN' && l.qualificationTier !== 'TIER_2_OVERCAP') {
        return false;
      }
    } else if (filters.tier && l.qualificationTier !== filters.tier) {
      return false;
    }
    if (filters.modelState === 'primary' && l.usedFallback) return false;
    if (filters.modelState === 'fallback' && !l.usedFallback) return false;
    if (filters.q) {
      const q = filters.q.toLowerCase();
      const hay = `${l.companyName} ${l.domain} ${l.summary} ${l.triggeredExclusions.join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-3 sm:gap-4">
        <div className="min-w-0 flex-1">
          {activeScope && (
            <p className="text-xs font-medium text-[#5A189A] mb-0.5">
              Scope · {activeScope.name}
            </p>
          )}
          <h1 className="text-xl sm:text-2xl font-bold text-[#1A1A1A]">Gate & Exceptions Triage</h1>
          <p className="text-xs sm:text-sm text-[#5C6470]">
            Review Tier 3 holds and Tier 4 excluded records, inspect gate rationale citations, and trigger immediate re-audits.
          </p>
        </div>

        <div className="grid grid-cols-2 sm:flex items-center gap-1 p-1 bg-white border border-[#E5E7EB] rounded-lg shrink-0">
          <button
            type="button"
            onClick={() => setViewMode('exceptions')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap text-center ${
              viewMode === 'exceptions'
                ? 'bg-[#5A189A] text-white'
                : 'text-[#5C6470] hover:text-[#1A1A1A]'
            }`}
          >
            Exceptions & Review
          </button>
          <button
            type="button"
            onClick={() => setViewMode('all')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap text-center ${
              viewMode === 'all'
                ? 'bg-[#5A189A] text-white'
                : 'text-[#5C6470] hover:text-[#1A1A1A]'
            }`}
          >
            All Gate Results
          </button>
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
        showTier
        showModelState
        searchPlaceholder="Search domain, exclusion code (E1, E6, E11), rationale..."
      />

      <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-hidden">
        {/* Mobile Triage Cards */}
        <div className="md:hidden divide-y divide-[#F0F1F4]">
          {filtered.map((lead) => (
            <div key={lead.leadId} className="p-4 space-y-2.5">
              <div className="flex items-start justify-between gap-3">
                <button
                  type="button"
                  onClick={() => onSelectLead(lead)}
                  className="text-left min-w-0"
                >
                  <div className="font-semibold text-sm text-[#1A1A1A] truncate">
                    {lead.companyName}
                  </div>
                  <div className="text-xs font-mono text-[#5C6470] truncate">{lead.domain}</div>
                </button>
                <span
                  className={`text-[11px] font-mono font-semibold shrink-0 ${
                    lead.qualificationTier === 'TIER_3_REVIEW'
                      ? 'text-[#D97706]'
                      : lead.qualificationTier === 'TIER_4_FAIL'
                        ? 'text-[#DC2626]'
                        : 'text-[#16A34A]'
                  }`}
                >
                  {lead.qualificationTier}
                </span>
              </div>

              {lead.triggeredExclusions.length > 0 && (
                <div className="text-xs font-mono text-[#DC2626]">
                  Exclusions: {lead.triggeredExclusions.join(', ')}
                </div>
              )}

              <p className="text-xs text-[#5C6470] leading-relaxed line-clamp-3">
                {lead.summary || 'No rationale captured yet.'}
              </p>

              <div className="flex flex-wrap gap-2 pt-1.5">
                <button
                  type="button"
                  onClick={() => onSelectLead(lead)}
                  className="flex-1 py-2 text-xs font-medium border border-[#E5E7EB] text-[#1A1A1A] rounded-md"
                >
                  Open Dossier
                </button>
                {canRun &&
                  (lead.qualificationTier === 'TIER_1_CLEAN' ||
                    lead.qualificationTier === 'TIER_2_OVERCAP') &&
                  lead.pipelineStatus !== 'ENRICHED' &&
                  onEnrichLead && (
                  <button
                    type="button"
                    disabled={isPipelineRunning || Boolean(enrichingLeadIds[lead.leadId])}
                    onClick={() => onEnrichLead(lead)}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 text-xs font-medium bg-[#5A189A] text-white rounded-md disabled:opacity-50"
                  >
                    {enrichingLeadIds[lead.leadId] ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    {enrichingLeadIds[lead.leadId] ? 'Enriching...' : 'Enrich'}
                  </button>
                )}
                {canRun && (
                  <button
                    type="button"
                    disabled={Boolean(enrichingLeadIds[lead.leadId])}
                    onClick={() => onReAuditLead(lead)}
                    className={`flex-1 inline-flex items-center justify-center gap-1.5 py-2 text-xs font-medium border border-[#E5E7EB] text-[#1A1A1A] rounded-md disabled:opacity-50 transition-opacity ${
                      isPipelineRunning ? 'opacity-70' : ''
                    }`}
                  >
                    <RotateCw className="w-3.5 h-3.5" />
                    Re-Audit
                  </button>
                )}
              </div>
            </div>
          ))}

          {filtered.length === 0 && (
            <div className="py-10 px-4 text-center text-sm text-[#5C6470]">
              No gate exceptions or review holds match the current filters.
            </div>
          )}
        </div>

        {/* Desktop Table */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E5E7EB] bg-[#F9FAFB] text-xs font-medium text-[#5C6470]">
                <th className="py-2.5 px-4">Organization</th>
                <th className="py-2.5 px-3">Tier</th>
                <th className="py-2.5 px-3">Exclusions</th>
                <th className="py-2.5 px-3">Gate Rationale / Citation</th>
                <th className="py-2.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F0F1F4] text-sm">
              {filtered.map((lead) => (
                <tr key={lead.leadId} className="hover:bg-[#F9FAFB] transition-colors">
                  <td className="py-3 px-4">
                    <button
                      type="button"
                      onClick={() => onSelectLead(lead)}
                      className="text-left group"
                    >
                      <div className="font-semibold text-[#1A1A1A] group-hover:text-[#5A189A]">
                        {lead.companyName}
                      </div>
                      <div className="text-xs font-mono text-[#5C6470]">{lead.domain}</div>
                    </button>
                  </td>
                  <td className="py-3 px-3 text-xs font-mono font-semibold whitespace-nowrap">
                    <span
                      className={
                        lead.qualificationTier === 'TIER_3_REVIEW'
                          ? 'text-[#D97706]'
                          : lead.qualificationTier === 'TIER_4_FAIL'
                            ? 'text-[#DC2626]'
                            : 'text-[#16A34A]'
                      }
                    >
                      {lead.qualificationTier}
                    </span>
                  </td>
                  <td className="py-3 px-3 text-xs font-mono text-[#DC2626]">
                    {lead.triggeredExclusions.length > 0
                      ? lead.triggeredExclusions.join(', ')
                      : 'None'}
                  </td>
                  <td className="py-3 px-3 text-xs text-[#5C6470] max-w-md">
                    <p className="line-clamp-2">{lead.summary || 'No rationale captured yet.'}</p>
                  </td>
                  <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                    <button
                      type="button"
                      onClick={() => onSelectLead(lead)}
                      className="text-xs font-medium text-[#5C6470] hover:text-[#1A1A1A]"
                    >
                      Dossier
                    </button>
                    {canRun &&
                      (lead.qualificationTier === 'TIER_1_CLEAN' ||
                        lead.qualificationTier === 'TIER_2_OVERCAP') &&
                      lead.pipelineStatus !== 'ENRICHED' &&
                      onEnrichLead && (
                      <button
                        type="button"
                        disabled={isPipelineRunning || Boolean(enrichingLeadIds[lead.leadId])}
                        onClick={() => onEnrichLead(lead)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-[#5A189A] text-white rounded hover:bg-[#431074] disabled:opacity-50"
                      >
                        {enrichingLeadIds[lead.leadId] ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Sparkles className="w-3 h-3" />
                        )}
                        {enrichingLeadIds[lead.leadId] ? 'Enriching...' : 'Enrich'}
                      </button>
                    )}
                    {canRun && (
                      <button
                        type="button"
                        disabled={Boolean(enrichingLeadIds[lead.leadId])}
                        onClick={() => onReAuditLead(lead)}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium border border-[#E5E7EB] rounded hover:bg-[#F5F6F8] disabled:opacity-50 transition-opacity ${
                          isPipelineRunning ? 'opacity-70' : ''
                        }`}
                      >
                        <RotateCw className="w-3 h-3" />
                        Re-Audit
                      </button>
                    )}
                  </td>
                </tr>
              ))}

              {filtered.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-sm text-[#5C6470]">
                    No gate exceptions or review holds match the current filters.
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
