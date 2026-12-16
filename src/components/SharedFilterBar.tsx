import { Check, Link2, RotateCcw, Search, SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import type {
  HarvestScopeRecord,
  PipelineRunRecord,
  UrlFilterState,
} from '../shared/types.ts';

interface SharedFilterBarProps {
  filters: UrlFilterState;
  scopes: HarvestScopeRecord[];
  runs: PipelineRunRecord[];
  activeScopeId?: string;
  activeFilterCount: number;
  onUpdate: (patch: Partial<UrlFilterState>) => void;
  onReset: () => void;
  onCopyLink: () => Promise<boolean>;
  showScope?: boolean;
  showRun?: boolean;
  showTier?: boolean;
  showOutcome?: boolean;
  showStatus?: boolean;
  statusOptions?: Array<{ value: string; label: string }>;
  showIcp?: boolean;
  icpOptions?: string[];
  showModelState?: boolean;
  showDates?: boolean;
  searchPlaceholder?: string;
}

export function SharedFilterBar({
  filters,
  scopes,
  runs,
  activeScopeId,
  activeFilterCount,
  onUpdate,
  onReset,
  onCopyLink,
  showScope = true,
  showRun = false,
  showTier = false,
  showOutcome = false,
  showStatus = false,
  statusOptions = [],
  showIcp = false,
  icpOptions = [],
  showModelState = true,
  showDates = true,
  searchPlaceholder = 'Search domains, companies, codes...',
}: SharedFilterBarProps) {
  const [copied, setCopied] = useState(false);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  const applyDatePreset = (preset: 'today' | '7d' | 'clear') => {
    if (preset === 'clear') {
      onUpdate({ dateFrom: '', dateTo: '' });
      return;
    }
    const now = new Date();
    const to = now.toISOString().slice(0, 10);
    if (preset === 'today') {
      onUpdate({ dateFrom: to, dateTo: to });
    } else {
      const fromDate = new Date(now.getTime() - 7 * 86400_000);
      onUpdate({ dateFrom: fromDate.toISOString().slice(0, 10), dateTo: to });
    }
  };

  const handleCopy = async () => {
    const ok = await onCopyLink();
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  const effectiveScopeId = activeScopeId || filters.scopeId || scopes[0]?.scopeId || '';
  const scopedRuns = effectiveScopeId
    ? runs.filter((r) => r.scopeId === effectiveScopeId)
    : runs;

  const selectClass =
    'w-full lg:w-auto h-9 px-3 text-xs sm:text-sm bg-white border border-[#E5E7EB] rounded-md text-[#1A1A1A] focus:outline-none focus:border-[#5A189A] lg:max-w-[220px]';

  return (
    <div className="bg-white border border-[#E5E7EB] rounded-lg p-3.5 sm:p-4 space-y-3">
      {/* Primary Search + Mobile Filter Toggle */}
      <div className="flex items-center gap-2">
        <div className="relative flex-1 min-w-0">
          <Search className="w-4 h-4 text-[#5C6470] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={filters.q}
            onChange={(e) => onUpdate({ q: e.target.value })}
            placeholder={searchPlaceholder}
            className="w-full h-9 pl-9 pr-3 text-sm bg-[#F5F6F8] border border-[#E5E7EB] rounded-md text-[#1A1A1A] placeholder:text-[#8A929E] focus:outline-none focus:border-[#5A189A] focus:bg-white transition-colors"
          />
        </div>

        <button
          type="button"
          onClick={() => setMobileFiltersOpen((v) => !v)}
          className={`md:hidden inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium rounded-md border whitespace-nowrap shrink-0 transition-colors ${
            mobileFiltersOpen || activeFilterCount > 0
              ? 'border-[#5A189A] bg-[#5A189A]/5 text-[#5A189A]'
              : 'border-[#E5E7EB] bg-white text-[#1A1A1A]'
          }`}
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
          <span>Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}</span>
        </button>
      </div>

      {/* Collapsible Filter Controls (Always visible on md+) */}
      <div className={`${mobileFiltersOpen ? 'block' : 'hidden'} md:block space-y-3`}>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:flex lg:flex-wrap items-center gap-2.5">
          {showScope && scopes.length > 0 && (
            <select
              aria-label="Filter by scope"
              value={effectiveScopeId}
              onChange={(e) => onUpdate({ scopeId: e.target.value, runId: '', icp: '' })}
              className={selectClass}
            >
              {scopes.map((s) => (
                <option key={s.scopeId} value={s.scopeId}>
                  {s.name}
                </option>
              ))}
            </select>
          )}

          {showRun && (
            <select
              value={filters.runId}
              onChange={(e) => onUpdate({ runId: e.target.value })}
              className={selectClass}
            >
              <option value="">All Recent Runs</option>
              <option value="latest">Latest Run</option>
              {scopedRuns.slice(0, 30).map((r) => (
                <option key={r.runId} value={r.runId}>
                  {r.runId.slice(0, 14)} · {r.status}
                </option>
              ))}
            </select>
          )}

          {showTier && (
            <select
              value={filters.tier}
              onChange={(e) => onUpdate({ tier: e.target.value })}
              className={selectClass}
            >
              <option value="">All Tiers</option>
              <option value="QUALIFIED">Qualified (Tier 1 & 2)</option>
              <option value="TIER_1_CLEAN">Tier 1 Clean</option>
              <option value="TIER_2_OVERCAP">Tier 2 Overcap</option>
              <option value="TIER_3_REVIEW">Tier 3 Review</option>
              <option value="TIER_4_FAIL">Tier 4 Fail / Excluded</option>
              <option value="PENDING">Pending</option>
            </select>
          )}

          {showOutcome && (
            <select
              value={filters.outcome}
              onChange={(e) => onUpdate({ outcome: e.target.value })}
              className={selectClass}
            >
              <option value="">All Outcomes</option>
              <option value="WORKED">Worked</option>
              <option value="FAILED">Failed</option>
              <option value="SKIPPED">Skipped</option>
            </select>
          )}

          {showStatus && statusOptions.length > 0 && (
            <select
              value={filters.status}
              onChange={(e) => onUpdate({ status: e.target.value })}
              className={selectClass}
            >
              <option value="">All Statuses</option>
              {statusOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          )}

          {showIcp && (
            <select
              value={filters.icp}
              onChange={(e) => onUpdate({ icp: e.target.value })}
              className={selectClass}
            >
              <option value="">All Segments</option>
              {icpOptions.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          )}

          {showModelState && (
            <select
              value={filters.modelState}
              onChange={(e) =>
                onUpdate({ modelState: e.target.value as UrlFilterState['modelState'] })
              }
              className={selectClass}
            >
              <option value="all">All Models</option>
              <option value="primary">Primary Default Only</option>
              <option value="fallback">Fallback Triggered</option>
            </select>
          )}
        </div>

        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2.5 pt-2.5 border-t border-[#F0F1F4] text-xs">
          <div className="flex flex-wrap items-center gap-2">
            {showDates && (
              <>
                <span className="text-[#5C6470] w-full sm:w-auto">Date Range:</span>
                <div className="flex items-center gap-1.5 w-full sm:w-auto">
                  <input
                    type="date"
                    value={filters.dateFrom}
                    onChange={(e) => onUpdate({ dateFrom: e.target.value })}
                    className="flex-1 sm:flex-initial h-8 px-2 border border-[#E5E7EB] rounded text-xs font-mono text-[#1A1A1A] bg-white"
                  />
                  <span className="text-[#5C6470]">to</span>
                  <input
                    type="date"
                    value={filters.dateTo}
                    onChange={(e) => onUpdate({ dateTo: e.target.value })}
                    className="flex-1 sm:flex-initial h-8 px-2 border border-[#E5E7EB] rounded text-xs font-mono text-[#1A1A1A] bg-white"
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => applyDatePreset('today')}
                    className="inline-flex items-center h-8 px-2.5 text-[#5C6470] hover:text-[#1A1A1A] bg-[#F5F6F8] sm:bg-transparent hover:bg-[#F5F6F8] rounded transition-colors whitespace-nowrap"
                  >
                    Today
                  </button>
                  <button
                    type="button"
                    onClick={() => applyDatePreset('7d')}
                    className="inline-flex items-center h-8 px-2.5 text-[#5C6470] hover:text-[#1A1A1A] bg-[#F5F6F8] sm:bg-transparent hover:bg-[#F5F6F8] rounded transition-colors whitespace-nowrap"
                  >
                    Last 7 Days
                  </button>
                  {(filters.dateFrom || filters.dateTo) && (
                    <button
                      type="button"
                      onClick={() => applyDatePreset('clear')}
                      className="inline-flex items-center h-8 px-2 text-[#5C6470] hover:text-[#1A1A1A] rounded whitespace-nowrap"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2.5">
            {activeFilterCount > 0 && (
              <button
                type="button"
                onClick={onReset}
                className="inline-flex items-center gap-1.5 h-8 text-[#5C6470] hover:text-[#1A1A1A] font-medium whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset ({activeFilterCount})
              </button>
            )}
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 h-8 px-3 border border-[#E5E7EB] rounded text-[#1A1A1A] hover:bg-[#F5F6F8] font-medium transition-colors whitespace-nowrap"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-[#16A34A]" /> : <Link2 className="w-3.5 h-3.5" />}
              {copied ? 'Link Copied' : 'Copy Shareable Link'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
