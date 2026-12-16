import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wand2,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { BUILTIN_DISCOVERY_SOURCES } from '../shared/catalog.ts';
import type {
  ScopeImprovementFieldUpdates,
  ScopeImprovementPlan,
  ScopeQualityAuditReport,
  ScopeQualityAutoFixPatch,
} from '../shared/types.ts';

interface ScopeQualityPanelProps {
  mode: 'config' | 'post-save';
  report: ScopeQualityAuditReport;
  liveChecking?: boolean;
  onRunLiveCheck?: () => void;
  onApplyAutoFix?: (patch: ScopeQualityAutoFixPatch) => void;
  onGenerateImprovements?: (selectedRecommendations: string[]) => Promise<ScopeImprovementPlan | null>;
  onApplyImprovementPlan?: (plan: ScopeImprovementPlan) => Promise<void> | void;
  onRunNow?: () => void;
  onDismiss?: () => void;
  isPipelineRunning?: boolean;
  canRun?: boolean;
}

type FieldKey = keyof ScopeImprovementFieldUpdates;

const FIELD_LABELS: Record<FieldKey, string> = {
  description: 'Scope Description / Audience Brief',
  targetDomain: 'Target Verticals / Domain',
  evaluatorPromptContext: 'AI Evaluator Guidance',
  targetAudiences: 'Target Audience Categories',
  competitors: 'Tracked Competitors',
  dailyEmailTarget: 'Daily Email Target',
  status: 'Scope Status',
  maxLeadsPerRun: 'Leads / Run Batch Size',
  concurrency: 'Crawl Concurrency',
  autoEnrichTier1And2: 'Auto-Enrich Qualified Leads',
  enableSearchGrounding: 'AI Web Search Grounding',
  enabledSources: 'Built-in Directory Sources',
};

const BUILTIN_NAME_BY_ID = new Map(BUILTIN_DISCOVERY_SOURCES.map((s) => [s.id, s.name]));

function formatFieldValue(key: FieldKey, value: unknown): string {
  if (Array.isArray(value)) {
    if (key === 'enabledSources') {
      return value.map((id) => BUILTIN_NAME_BY_ID.get(String(id)) || String(id)).join(', ');
    }
    return value.join(', ');
  }
  if (typeof value === 'boolean') return value ? 'Enabled (ON)' : 'Disabled (OFF)';
  return String(value ?? '');
}

export function ScopeQualityPanel({
  mode,
  report,
  liveChecking = false,
  onRunLiveCheck,
  onApplyAutoFix,
  onGenerateImprovements,
  onApplyImprovementPlan,
  onRunNow,
  onDismiss,
  isPipelineRunning = false,
  canRun = true,
}: ScopeQualityPanelProps) {
  const hasAutoFix = Object.keys(report.autoFixPatch || {}).length > 0;
  const canInteractiveImprove = Boolean(onGenerateImprovements && onApplyImprovementPlan);

  // Interactive selection of recommended fixes
  const fixesKey = report.recommendedFixes.join('||');
  const [selectedFixIndices, setSelectedFixIndices] = useState<number[]>(() =>
    report.recommendedFixes.map((_, idx) => idx),
  );
  const [generatingPlan, setGeneratingPlan] = useState(false);
  const [generatingSingleIdx, setGeneratingSingleIdx] = useState<number | null>(null);
  const [applyingPlan, setApplyingPlan] = useState(false);
  const [improveError, setImproveError] = useState('');
  const [improveNotice, setImproveNotice] = useState('');
  const [proposedPlan, setProposedPlan] = useState<ScopeImprovementPlan | null>(null);

  // Granular toggle states inside Proposed Changes Preview
  const [enabledFields, setEnabledFields] = useState<Record<string, boolean>>({});
  const [enabledAddSourceIdx, setEnabledAddSourceIdx] = useState<Record<number, boolean>>({});
  const [enabledRemoveSourceIdx, setEnabledRemoveSourceIdx] = useState<Record<number, boolean>>({});
  const [enabledAddRuleIdx, setEnabledAddRuleIdx] = useState<Record<number, boolean>>({});
  const [enabledUpdateRuleIdx, setEnabledUpdateRuleIdx] = useState<Record<number, boolean>>({});

  // Sync checked recommendations when the audit report updates (never mid-apply)
  useEffect(() => {
    setSelectedFixIndices(report.recommendedFixes.map((_, idx) => idx));
    if (!applyingPlan) {
      setProposedPlan(null);
      setImproveError('');
    }
  }, [fixesKey]);

  const initializePlanSelections = (plan: ScopeImprovementPlan) => {
    const fMap: Record<string, boolean> = {};
    for (const k of Object.keys(plan.scopeFieldUpdates || {})) {
      if ((plan.scopeFieldUpdates as Record<string, unknown>)[k] !== undefined) {
        fMap[k] = true;
      }
    }
    setEnabledFields(fMap);

    const addSrc: Record<number, boolean> = {};
    plan.customSourcesToAdd.forEach((_, i) => {
      addSrc[i] = true;
    });
    setEnabledAddSourceIdx(addSrc);

    const remSrc: Record<number, boolean> = {};
    plan.customSourceUrlsToRemove.forEach((_, i) => {
      remSrc[i] = true;
    });
    setEnabledRemoveSourceIdx(remSrc);

    const addRule: Record<number, boolean> = {};
    plan.rulesToAdd.forEach((_, i) => {
      addRule[i] = true;
    });
    setEnabledAddRuleIdx(addRule);

    const updRule: Record<number, boolean> = {};
    plan.rulesToUpdate.forEach((_, i) => {
      updRule[i] = true;
    });
    setEnabledUpdateRuleIdx(updRule);
  };

  const toggleFixIndex = (idx: number) => {
    setSelectedFixIndices((prev) =>
      prev.includes(idx) ? prev.filter((i) => i !== idx) : [...prev, idx].sort((a, b) => a - b),
    );
  };

  const handleRequestImprovements = async (fixes: string[], singleIdx?: number) => {
    if (!onGenerateImprovements || fixes.length === 0) return;
    setImproveError('');
    setImproveNotice('');
    setGeneratingPlan(true);
    setGeneratingSingleIdx(singleIdx ?? null);
    try {
      const plan = await onGenerateImprovements(fixes);
      if (plan) {
        const hasAnyActionable =
          Object.keys(plan.scopeFieldUpdates || {}).length > 0 ||
          plan.customSourcesToAdd.length > 0 ||
          plan.customSourceUrlsToRemove.length > 0 ||
          plan.rulesToAdd.length > 0 ||
          plan.rulesToUpdate.length > 0;
        if (!hasAnyActionable) {
          setImproveNotice(
            'No additional automated changes were needed for that recommendation — your current settings already cover it.',
          );
          setProposedPlan(null);
        } else {
          setProposedPlan(plan);
          initializePlanSelections(plan);
        }
      }
    } catch (err) {
      setImproveError(
        err instanceof Error ? err.message : 'Could not prepare recommended improvements.',
      );
    } finally {
      setGeneratingPlan(false);
      setGeneratingSingleIdx(null);
    }
  };

  const selectedChangeCount = useMemo(() => {
    if (!proposedPlan) return 0;
    let count = 0;
    for (const k of Object.keys(proposedPlan.scopeFieldUpdates || {})) {
      if (enabledFields[k]) count++;
    }
    proposedPlan.customSourcesToAdd.forEach((_, i) => {
      if (enabledAddSourceIdx[i]) count++;
    });
    proposedPlan.customSourceUrlsToRemove.forEach((_, i) => {
      if (enabledRemoveSourceIdx[i]) count++;
    });
    proposedPlan.rulesToAdd.forEach((_, i) => {
      if (enabledAddRuleIdx[i]) count++;
    });
    proposedPlan.rulesToUpdate.forEach((_, i) => {
      if (enabledUpdateRuleIdx[i]) count++;
    });
    return count;
  }, [
    proposedPlan,
    enabledFields,
    enabledAddSourceIdx,
    enabledRemoveSourceIdx,
    enabledAddRuleIdx,
    enabledUpdateRuleIdx,
  ]);

  const handleConfirmApplyPlan = async () => {
    if (!proposedPlan || !onApplyImprovementPlan || selectedChangeCount === 0) return;
    setApplyingPlan(true);
    setImproveError('');
    try {
      const filteredUpdates: ScopeImprovementFieldUpdates = {};
      for (const [k, v] of Object.entries(proposedPlan.scopeFieldUpdates || {})) {
        if (enabledFields[k] && v !== undefined) {
          (filteredUpdates as Record<string, unknown>)[k] = v;
        }
      }

      const filteredPlan: ScopeImprovementPlan = {
        ...proposedPlan,
        scopeFieldUpdates: filteredUpdates,
        customSourcesToAdd: proposedPlan.customSourcesToAdd.filter((_, i) => enabledAddSourceIdx[i]),
        customSourceUrlsToRemove: proposedPlan.customSourceUrlsToRemove.filter(
          (_, i) => enabledRemoveSourceIdx[i],
        ),
        rulesToAdd: proposedPlan.rulesToAdd.filter((_, i) => enabledAddRuleIdx[i]),
        rulesToUpdate: proposedPlan.rulesToUpdate.filter((_, i) => enabledUpdateRuleIdx[i]),
      };

      await onApplyImprovementPlan(filteredPlan);
      setProposedPlan(null);
      setImproveNotice(
        mode === 'post-save'
          ? `Applied ${selectedChangeCount} improvement${selectedChangeCount === 1 ? '' : 's'} and saved scope.`
          : `Applied ${selectedChangeCount} improvement${selectedChangeCount === 1 ? '' : 's'} to scope configuration.`,
      );
    } catch (err) {
      setImproveError(
        err instanceof Error ? err.message : 'Failed to apply recommended improvements.',
      );
    } finally {
      setApplyingPlan(false);
    }
  };

  const verdictStyles =
    report.verdict === 'EFFECTIVE_DAILY'
      ? {
          border: 'border-[#16A34A]/35',
          bg: 'bg-[#F0FDF4]',
          accent: 'text-[#15803D]',
          scoreBg: 'bg-[#16A34A] text-white',
          Icon: CheckCircle2,
        }
      : report.verdict === 'NEEDS_TUNING'
        ? {
            border: 'border-[#D97706]/40',
            bg: 'bg-[#FFFBEB]',
            accent: 'text-[#B45309]',
            scoreBg: 'bg-[#D97706] text-white',
            Icon: AlertTriangle,
          }
        : {
            border: 'border-[#DC2626]/35',
            bg: 'bg-[#FEF2F2]',
            accent: 'text-[#B91C1C]',
            scoreBg: 'bg-[#DC2626] text-white',
            Icon: XCircle,
          };

  const VerdictIcon = verdictStyles.Icon;

  return (
    <div
      className={`rounded-lg border ${verdictStyles.border} ${
        mode === 'post-save' ? verdictStyles.bg : 'bg-white'
      } p-4 sm:p-5 space-y-4`}
    >
      {/* Top Verdict Row */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div
            className={`px-2.5 py-1.5 rounded-md text-xs font-mono font-bold tabular-nums shrink-0 ${verdictStyles.scoreBg}`}
          >
            {report.score}/100
          </div>
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-mono uppercase tracking-wide text-[#5C6470]">
                {mode === 'post-save'
                  ? 'Post-Save Daily Effectiveness Verdict'
                  : 'Scope Quality & Daily Readiness Check'}
              </span>
              {report.isLiveAudit && (
                <span className="text-[11px] font-mono text-[#5A189A]">· Live Verified</span>
              )}
            </div>
            <div className={`text-sm sm:text-base font-semibold flex items-center gap-1.5 ${verdictStyles.accent}`}>
              <VerdictIcon className="w-4 h-4 shrink-0" />
              <span>{report.verdictLabel}</span>
            </div>
            <p className="text-xs text-[#374151] leading-relaxed">{report.verdictSummary}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {hasAutoFix && onApplyAutoFix && (
            <button
              type="button"
              onClick={() => onApplyAutoFix(report.autoFixPatch)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074]"
            >
              <Wrench className="w-3.5 h-3.5" />
              Optimize for {report.dailyEmailTarget}+ Emails/Day
            </button>
          )}
          {onRunLiveCheck && (
            <button
              type="button"
              disabled={liveChecking}
              onClick={onRunLiveCheck}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-[#E5E7EB] bg-white text-[#1A1A1A] rounded-md hover:bg-[#F9FAFB] disabled:opacity-50"
            >
              {liveChecking ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#5A189A]" />
                  Checking URLs &amp; Yield...
                </>
              ) : (
                <>
                  <RefreshCw className="w-3.5 h-3.5 text-[#5A189A]" />
                  {report.isLiveAudit ? 'Re-Run Live Check' : 'Run Live Quality Check'}
                </>
              )}
            </button>
          )}
          {mode === 'post-save' && onRunNow && canRun && (
            <button
              type="button"
              disabled={isPipelineRunning}
              onClick={onRunNow}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold bg-[#16A34A] text-white rounded-md hover:bg-[#15803D] disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5" />
              Run Daily Search
            </button>
          )}
          {mode === 'post-save' && onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              className="p-1 text-[#5C6470] hover:text-[#1A1A1A]"
              title="Dismiss verdict"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Daily Yield Forecast Strip */}
      <div className="grid grid-cols-3 gap-2.5">
        <div className="p-2.5 rounded-md border border-[#E5E7EB] bg-white">
          <div className="text-[11px] text-[#5C6470]">Projected Companies / Day</div>
          <div className="text-base sm:text-lg font-bold font-mono text-[#1A1A1A] tabular-nums">
            ~{report.estimatedDailyLeads}
          </div>
        </div>
        <div className="p-2.5 rounded-md border border-[#E5E7EB] bg-white">
          <div className="text-[11px] text-[#5C6470]">Projected Qualified / Day</div>
          <div className="text-base sm:text-lg font-bold font-mono text-[#1A1A1A] tabular-nums">
            ~{report.estimatedDailyQualified}
          </div>
        </div>
        <div className="p-2.5 rounded-md border border-[#E5E7EB] bg-white">
          <div className="text-[11px] text-[#5C6470]">
            Est. Email IDs / Day (Goal: {report.dailyEmailTarget}+)
          </div>
          <div
            className={`text-base sm:text-lg font-bold font-mono tabular-nums ${
              report.meetsDailyEmailTarget ? 'text-[#16A34A]' : 'text-[#DC2626]'
            }`}
          >
            ~{report.estimatedDailyEmails}
            <span className="text-xs font-normal text-[#5C6470] ml-1.5">
              {report.meetsDailyEmailTarget ? 'Meets target' : `Below ${report.dailyEmailTarget}/day`}
            </span>
          </div>
        </div>
      </div>

      {/* AI Daily Assessment (after live check or post-save) */}
      {report.aiAssessment && (
        <div className="p-3 rounded-md bg-white border border-[#5A189A]/25 text-xs text-[#1F2937] space-y-1">
          <div className="flex items-center gap-1.5 font-semibold text-[#5A189A]">
            <Sparkles className="w-3.5 h-3.5" />
            <span>AI Daily Search Assessment</span>
          </div>
          <p className="leading-relaxed">{report.aiAssessment}</p>
        </div>
      )}

      {/* Dimension Checks */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
        {report.checks.map((item) => {
          const ItemIcon =
            item.status === 'pass'
              ? CheckCircle2
              : item.status === 'warn'
                ? AlertTriangle
                : XCircle;
          const colorCls =
            item.status === 'pass'
              ? 'text-[#16A34A]'
              : item.status === 'warn'
                ? 'text-[#D97706]'
                : 'text-[#DC2626]';
          return (
            <div
              key={item.id}
              className="p-2.5 rounded-md border border-[#E5E7EB] bg-white flex items-start gap-2 text-xs"
            >
              <ItemIcon className={`w-4 h-4 shrink-0 mt-0.5 ${colorCls}`} />
              <div className="min-w-0 space-y-0.5">
                <div className="font-semibold text-[#1A1A1A]">{item.label}</div>
                <div className="text-[#5C6470]">{item.summary}</div>
                {item.recommendation && (
                  <div className="text-[#5A189A] font-medium">{item.recommendation}</div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Live Source URL Probe Results */}
      {report.sourceProbes && report.sourceProbes.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-xs font-semibold text-[#1A1A1A] flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-[#5A189A]" />
            <span>Live Source URL Check ({report.sourceProbes.length})</span>
          </div>
          <div className="divide-y divide-[#F0F1F4] border border-[#E5E7EB] rounded-md bg-white text-xs">
            {report.sourceProbes.map((probe, idx) => (
              <div
                key={`${probe.url}_${idx}`}
                className="px-3 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5"
              >
                <div className="min-w-0">
                  <div className="font-medium text-[#1A1A1A] truncate">{probe.name}</div>
                  <div className="text-[11px] text-[#5C6470]">{probe.note}</div>
                </div>
                <span
                  className={`font-mono text-[11px] font-semibold shrink-0 ${
                    probe.status === 'reachable'
                      ? 'text-[#16A34A]'
                      : probe.status === 'grounded_fallback'
                        ? 'text-[#5A189A]'
                        : 'text-[#DC2626]'
                  }`}
                >
                  {probe.status === 'reachable'
                    ? 'Direct Crawl OK'
                    : probe.status === 'grounded_fallback'
                      ? 'AI Web Search Covered'
                      : 'Unreachable'}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Interactive Actionable Recommended Improvements */}
      {report.recommendedFixes.length > 0 && (
        <div className="p-3.5 rounded-md border border-[#E5E7EB] bg-white space-y-3 text-xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <div className="font-semibold text-[#1A1A1A] flex items-center gap-1.5">
                <Wand2 className="w-3.5 h-3.5 text-[#5A189A]" />
                <span>Recommended Improvements ({report.recommendedFixes.length})</span>
              </div>
              {canInteractiveImprove && (
                <div className="text-[11px] text-[#5C6470] mt-0.5">
                  Select one or more recommendations to preview and apply changes directly to this scope.
                </div>
              )}
            </div>

            {canInteractiveImprove && (
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    setSelectedFixIndices(
                      selectedFixIndices.length === report.recommendedFixes.length
                        ? []
                        : report.recommendedFixes.map((_, idx) => idx),
                    )
                  }
                  className="text-[11px] text-[#5C6470] hover:text-[#1A1A1A] underline"
                >
                  {selectedFixIndices.length === report.recommendedFixes.length
                    ? 'Clear all'
                    : 'Select all'}
                </button>
                <button
                  type="button"
                  disabled={generatingPlan || selectedFixIndices.length === 0}
                  onClick={() =>
                    handleRequestImprovements(
                      selectedFixIndices.map((idx) => report.recommendedFixes[idx]).filter(Boolean),
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-50"
                >
                  {generatingPlan && generatingSingleIdx === null ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Preparing Changes...
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-3.5 h-3.5" />
                      Prepare Selected Improvements ({selectedFixIndices.length})
                    </>
                  )}
                </button>
              </div>
            )}
          </div>

          <div className="divide-y divide-[#F3F4F6] border border-[#E5E7EB] rounded-md">
            {report.recommendedFixes.map((fix, idx) => {
              const isChecked = selectedFixIndices.includes(idx);
              const isSingleBusy = generatingPlan && generatingSingleIdx === idx;
              return (
                <div
                  key={idx}
                  className="px-3 py-2 flex items-start justify-between gap-2.5 hover:bg-[#FAF8FD] transition-colors"
                >
                  {canInteractiveImprove ? (
                    <label className="flex items-start gap-2.5 cursor-pointer min-w-0 flex-1">
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => toggleFixIndex(idx)}
                        className="mt-0.5 accent-[#5A189A] shrink-0"
                      />
                      <span className="text-[#374151] leading-relaxed">{fix}</span>
                    </label>
                  ) : (
                    <span className="text-[#374151] leading-relaxed flex-1">• {fix}</span>
                  )}

                  {canInteractiveImprove && (
                    <button
                      type="button"
                      disabled={generatingPlan}
                      onClick={() => handleRequestImprovements([fix], idx)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium border border-[#5A189A]/30 text-[#5A189A] bg-[#F8F5FC] rounded hover:bg-[#EFE6FA] shrink-0 disabled:opacity-50"
                    >
                      {isSingleBusy ? (
                        <>
                          <Loader2 className="w-3 h-3 animate-spin" />
                          Preparing...
                        </>
                      ) : (
                        <>
                          Apply
                          <ArrowRight className="w-3 h-3" />
                        </>
                      )}
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {improveError && (
            <div className="p-2.5 rounded-md bg-[#FEF2F2] border border-[#DC2626]/30 text-[#B91C1C]">
              {improveError}
            </div>
          )}

          {improveNotice && !proposedPlan && (
            <div className="p-2.5 rounded-md bg-[#F0FDF4] border border-[#16A34A]/30 text-[#15803D] flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>{improveNotice}</span>
            </div>
          )}

          {/* Review & Confirm Proposed Changes Drawer */}
          {proposedPlan && (
            <div className="p-3.5 rounded-md border-2 border-[#5A189A]/40 bg-[#FAF8FD] space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                <div>
                  <div className="font-semibold text-[#5A189A] flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Proposed Changes Ready to Apply</span>
                  </div>
                  <p className="text-[#374151] mt-0.5 leading-relaxed">{proposedPlan.changeSummary}</p>
                  {typeof proposedPlan.droppedBrokenUrlsCount === 'number' &&
                    proposedPlan.droppedBrokenUrlsCount > 0 && (
                      <p className="text-[11px] text-[#5C6470] mt-0.5">
                        Auto-filtered {proposedPlan.droppedBrokenUrlsCount} broken or unreachable URL
                        {proposedPlan.droppedBrokenUrlsCount === 1 ? '' : 's'} — only live-verified working URLs are included below.
                      </p>
                    )}
                </div>
                <button
                  type="button"
                  onClick={() => setProposedPlan(null)}
                  className="text-[#5C6470] hover:text-[#1A1A1A] self-start"
                  title="Discard proposed changes"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* 1. Scope Field Updates */}
              {Object.entries(proposedPlan.scopeFieldUpdates || {}).filter(
                ([, val]) => val !== undefined,
              ).length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-mono uppercase tracking-wide text-[#5C6470]">
                    Scope Field Updates
                  </div>
                  <div className="space-y-1.5">
                    {(Object.entries(proposedPlan.scopeFieldUpdates || {}) as Array<[FieldKey, unknown]>)
                      .filter(([, val]) => val !== undefined)
                      .map(([key, val]) => (
                        <label
                          key={key}
                          className="flex items-start gap-2 p-2 rounded border border-[#E5E7EB] bg-white cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={Boolean(enabledFields[key])}
                            onChange={(e) =>
                              setEnabledFields((prev) => ({ ...prev, [key]: e.target.checked }))
                            }
                            className="mt-0.5 accent-[#5A189A]"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="font-semibold text-[#1A1A1A]">
                              {FIELD_LABELS[key] || key}
                            </div>
                            <div className="text-[11px] text-[#374151] break-words mt-0.5">
                              {formatFieldValue(key, val)}
                            </div>
                          </div>
                        </label>
                      ))}
                  </div>
                </div>
              )}

              {/* 2. Verified Working Source URLs to Add */}
              {proposedPlan.customSourcesToAdd.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-mono uppercase tracking-wide text-[#5C6470]">
                    Add Live-Verified Working Source URLs ({proposedPlan.customSourcesToAdd.length})
                  </div>
                  <div className="space-y-1.5">
                    {proposedPlan.customSourcesToAdd.map((src, idx) => (
                      <label
                        key={`${src.endpointUrl}_${idx}`}
                        className="flex items-start gap-2 p-2 rounded border border-[#16A34A]/30 bg-white cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={Boolean(enabledAddSourceIdx[idx])}
                          onChange={(e) =>
                            setEnabledAddSourceIdx((prev) => ({
                              ...prev,
                              [idx]: e.target.checked,
                            }))
                          }
                          className="mt-0.5 accent-[#5A189A]"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-[#1A1A1A]">{src.name}</span>
                            {src.verifiedHttpStatus && (
                              <span className="text-[10px] font-mono text-[#15803D] bg-[#F0FDF4] border border-[#16A34A]/30 px-1.5 py-0.5 rounded">
                                {src.verifiedNote || `Verified Working (HTTP ${src.verifiedHttpStatus})`}
                              </span>
                            )}
                          </div>
                          <a
                            href={src.endpointUrl}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="text-[11px] text-[#5A189A] hover:underline inline-flex items-center gap-1 break-all"
                          >
                            {src.endpointUrl}
                            <ExternalLink className="w-3 h-3 shrink-0" />
                          </a>
                          <div className="text-[11px] text-[#5C6470]">{src.reason}</div>
                        </div>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {/* 3. Broken / Unreachable Source URLs to Remove */}
              {proposedPlan.customSourceUrlsToRemove.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-mono uppercase tracking-wide text-[#B91C1C]">
                    Remove Broken / Unreachable Source URLs ({proposedPlan.customSourceUrlsToRemove.length})
                  </div>
                  <div className="space-y-1.5">
                    {proposedPlan.customSourceUrlsToRemove.map((rem, idx) => (
                      <label
                        key={`${rem.endpointUrl}_${idx}`}
                        className="flex items-start gap-2 p-2 rounded border border-[#DC2626]/30 bg-white cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={Boolean(enabledRemoveSourceIdx[idx])}
                          onChange={(e) =>
                            setEnabledRemoveSourceIdx((prev) => ({
                              ...prev,
                              [idx]: e.target.checked,
                            }))
                          }
                          className="mt-0.5 accent-[#DC2626]"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="font-semibold text-[#B91C1C] flex items-center gap-1.5">
                            <Trash2 className="w-3 h-3" />
                            <span>{rem.name}</span>
                          </div>
                          <div className="text-[11px] text-[#5C6470] break-all">{rem.endpointUrl}</div>
                          <div className="text-[11px] text-[#B91C1C]">{rem.reason}</div>
                        </div>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {/* 4. New Qualification Rules to Add */}
              {proposedPlan.rulesToAdd.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-mono uppercase tracking-wide text-[#5C6470]">
                    Add Qualification Rules ({proposedPlan.rulesToAdd.length})
                  </div>
                  <div className="space-y-1.5">
                    {proposedPlan.rulesToAdd.map((rule, idx) => (
                      <label
                        key={`${rule.code}_${idx}`}
                        className="flex items-start gap-2 p-2 rounded border border-[#E5E7EB] bg-white cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={Boolean(enabledAddRuleIdx[idx])}
                          onChange={(e) =>
                            setEnabledAddRuleIdx((prev) => ({
                              ...prev,
                              [idx]: e.target.checked,
                            }))
                          }
                          className="mt-0.5 accent-[#5A189A]"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[#F3F4F6] text-[#374151]">
                              {rule.category} · {rule.code}
                            </span>
                            <span className="font-semibold text-[#1A1A1A]">{rule.name}</span>
                          </div>
                          <div className="text-[11px] text-[#5C6470] mt-0.5">{rule.description}</div>
                        </div>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {/* 5. Existing Rule Adjustments (e.g. Hard Gate -> Signal) */}
              {proposedPlan.rulesToUpdate.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-mono uppercase tracking-wide text-[#5C6470]">
                    Adjust Existing Rules ({proposedPlan.rulesToUpdate.length})
                  </div>
                  <div className="space-y-1.5">
                    {proposedPlan.rulesToUpdate.map((upd, idx) => (
                      <label
                        key={`${upd.code}_${idx}`}
                        className="flex items-start gap-2 p-2 rounded border border-[#E5E7EB] bg-white cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={Boolean(enabledUpdateRuleIdx[idx])}
                          onChange={(e) =>
                            setEnabledUpdateRuleIdx((prev) => ({
                              ...prev,
                              [idx]: e.target.checked,
                            }))
                          }
                          className="mt-0.5 accent-[#5A189A]"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="font-semibold text-[#1A1A1A]">
                            Rule <span className="font-mono">{upd.code}</span>
                            {upd.newCategory ? ` → Move to ${upd.newCategory}` : ''}
                            {upd.enabled === false ? ' → Disable' : ''}
                            {upd.name ? ` · ${upd.name}` : ''}
                          </div>
                          <div className="text-[11px] text-[#5C6470]">{upd.reason}</div>
                        </div>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {/* Confirm / Cancel Actions */}
              <div className="flex flex-wrap items-center justify-end gap-2 pt-1 border-t border-[#E5E7EB]">
                <button
                  type="button"
                  disabled={applyingPlan}
                  onClick={() => setProposedPlan(null)}
                  className="px-3 py-1.5 text-xs font-medium border border-[#E5E7EB] bg-white text-[#374151] rounded-md hover:bg-[#F9FAFB]"
                >
                  Discard
                </button>
                <button
                  type="button"
                  disabled={applyingPlan || selectedChangeCount === 0}
                  onClick={handleConfirmApplyPlan}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold bg-[#16A34A] text-white rounded-md hover:bg-[#15803D] disabled:opacity-50"
                >
                  {applyingPlan ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Applying Changes...
                    </>
                  ) : (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      {mode === 'post-save'
                        ? `Apply & Save ${selectedChangeCount} Change${selectedChangeCount === 1 ? '' : 's'}`
                        : `Apply ${selectedChangeCount} Change${selectedChangeCount === 1 ? '' : 's'} to Scope`}
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
