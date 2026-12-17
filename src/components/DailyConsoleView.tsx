import {
  ArrowRight,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Globe,
  Layers,
  Loader2,
  Play,
  Plug,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Square,
  Upload,
  X,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import {
  getStageQueueCounts,
  type LivePipelineProgress,
  type ResumablePipelineRunInfo,
} from '../lib/pipelineRunner.ts';
import { apiFetchJson } from '../lib/safeJson.ts';
import {
  parseUploadedLeadsText,
  SAMPLE_LEAD_UPLOAD_CSV,
  type ParsedLeadUploadResult,
} from '../shared/leadUploadParser.ts';
import { getApplicableMcpConnectorsForScope } from '../shared/mcpApplicability.ts';
import type {
  DiscoveredCandidate,
  HarvestScopeRecord,
  LeadMasterRecord,
  McpConnectorRecord,
  NavTab,
  PipelineStageMode,
  UrlFilterState,
} from '../shared/types.ts';

interface DailyConsoleViewProps {
  scopes: HarvestScopeRecord[];
  activeScopeId: string;
  leads: LeadMasterRecord[];
  mcpConnectors: McpConnectorRecord[];
  progress: LivePipelineProgress | null;
  canRun?: boolean;
  onSelectActiveScope: (scopeId: string) => void;
  onLaunchDailyBatch: (scope: HarvestScopeRecord) => void;
  onLaunchManualBatch: (scope: HarvestScopeRecord, manualText: string) => void;
  onLaunchStageRun: (
    scope: HarvestScopeRecord,
    stageMode: PipelineStageMode,
    options?: {
      reprocessCompleted?: boolean;
      skipAlreadyEnriched?: boolean;
      useApplicableMcpConnectors?: boolean;
    },
  ) => void;
  onLaunchUploadedLeadsStage2: (
    scope: HarvestScopeRecord,
    candidates: DiscoveredCandidate[],
    options: {
      mode: 'stage_2_crawl' | 'from_stage_2_to_4' | 'import_only';
      useApplicableMcpConnectors?: boolean;
    },
  ) => void;
  onStopRun: () => void;
  resumableRuns?: ResumablePipelineRunInfo[];
  resumingRunId?: string | null;
  onResumeRun?: (run: ResumablePipelineRunInfo) => void;
  onDismissResumableRun?: (runId: string) => void;
  onNavigate: (tab: NavTab, patch?: Partial<Omit<UrlFilterState, 'tab'>>) => void;
}

export function DailyConsoleView({
  scopes,
  activeScopeId,
  leads,
  mcpConnectors,
  progress,
  canRun = true,
  onSelectActiveScope,
  onLaunchDailyBatch,
  onLaunchStageRun,
  onLaunchUploadedLeadsStage2,
  onStopRun,
  resumableRuns = [],
  resumingRunId = null,
  onResumeRun,
  onDismissResumableRun,
  onNavigate,
}: DailyConsoleViewProps) {
  const [uploadTab, setUploadTab] = useState<'file' | 'paste'>('file');
  const [manualText, setManualText] = useState('');
  const [uploadedFileName, setUploadedFileName] = useState('');
  const [fileParsedResult, setFileParsedResult] = useState<ParsedLeadUploadResult | null>(null);
  const [parsingFile, setParsingFile] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [uploadStartMode, setUploadStartMode] = useState<
    'stage_2_crawl' | 'from_stage_2_to_4' | 'import_only'
  >('stage_2_crawl');
  const [reprocessCompleted, setReprocessCompleted] = useState(false);
  const [useApplicableMcps, setUseApplicableMcps] = useState(true);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const selectedScope =
    scopes.find((s) => s.scopeId === activeScopeId) || scopes[0] || null;
  const isRunning = Boolean(progress?.running);
  const selectedSourcesCount = selectedScope?.enabledSources?.length || 0;
  const targetBatchSize = Math.max(100, selectedScope?.maxLeadsPerRun || 100);

  const queueCounts = useMemo(
    () =>
      selectedScope
        ? getStageQueueCounts(leads, selectedScope.scopeId)
        : {
            totalLeads: 0,
            stage2Pending: 0,
            stage3Pending: 0,
            stage4Pending: 0,
            enrichedTotal: 0,
          },
    [leads, selectedScope],
  );

  const applicableMcps = useMemo(
    () =>
      getApplicableMcpConnectorsForScope(mcpConnectors, selectedScope, {
        requireAutoRun: !useApplicableMcps,
        allowCrossScopeAll: true,
      }),
    [mcpConnectors, selectedScope, useApplicableMcps],
  );

  const pasteParsedResult = useMemo(() => {
    if (!manualText.trim()) return null;
    return parseUploadedLeadsText(manualText, {
      scopeId: selectedScope?.scopeId,
      sourceName: 'Pasted Lead List (Direct Stage 2)',
    });
  }, [manualText, selectedScope?.scopeId]);

  const activeParsedUpload =
    uploadTab === 'file' ? fileParsedResult : pasteParsedResult;

  const activeScopeProgress =
    progress && selectedScope && progress.scopeId === selectedScope.scopeId ? progress : null;
  const otherRunningScope =
    progress?.running && selectedScope && progress.scopeId !== selectedScope.scopeId
      ? scopes.find((s) => s.scopeId === progress.scopeId) || null
      : null;
  const scopeResumableRuns = useMemo(
    () =>
      (resumableRuns || []).filter(
        (r) => selectedScope && r.scopeId === selectedScope.scopeId,
      ),
    [resumableRuns, selectedScope],
  );

  const pct =
    activeScopeProgress && activeScopeProgress.totalCandidates > 0
      ? Math.round(
          (activeScopeProgress.processedCandidates / activeScopeProgress.totalCandidates) * 100,
        )
      : 0;

  const friendlyPhaseLabel = (raw?: string): string => {
    if (!raw) return 'Ready to Run Pipeline or Stage';
    if (/phase 1|stage 1|discover/i.test(raw)) return raw;
    if (/phase 2|stage 2|crawl/i.test(raw)) return raw;
    if (/phase 3|stage 3|gate|evaluat/i.test(raw)) return raw;
    if (/phase 4|stage 4|enrich/i.test(raw)) return raw;
    return raw;
  };

  const handleDownloadSampleCsv = () => {
    const blob = new Blob([SAMPLE_LEAD_UPLOAD_CSV], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'jio-vantage-stage2-leads-template.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleFileSelected = async (file: File | null) => {
    if (!file || !selectedScope) return;
    setUploadError('');
    setParsingFile(true);
    setUploadedFileName(file.name);
    try {
      const lowerName = file.name.toLowerCase();
      if (lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls')) {
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        let binary = '';
        for (let i = 0; i < bytes.length; i += 0x8000) {
          binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        }
        const base64 = btoa(binary);
        const parsed = await apiFetchJson<ParsedLeadUploadResult>('/api/leads/parse-upload', {
          method: 'POST',
          body: {
            filename: file.name,
            scopeId: selectedScope.scopeId,
            base64,
          },
        });
        setFileParsedResult(parsed);
        if (parsed.candidates.length === 0) {
          setUploadError(
            'No valid domains or corporate emails were found in the spreadsheet. Make sure a Website/Domain or Work Email column is present.',
          );
        }
      } else {
        const text = await file.text();
        const parsed = parseUploadedLeadsText(text, {
          scopeId: selectedScope.scopeId,
          sourceName: `Uploaded File (${file.name})`,
        });
        setFileParsedResult(parsed);
        if (parsed.candidates.length === 0) {
          setUploadError(
            'No valid domains or corporate emails were found in this file. Use columns like companyName, domain, city, email, phone.',
          );
        }
      }
    } catch (err) {
      setFileParsedResult(null);
      setUploadError(
        err instanceof Error ? err.message : 'Could not parse uploaded file.',
      );
    } finally {
      setParsingFile(false);
    }
  };

  const stage2CountToShow = reprocessCompleted
    ? queueCounts.totalLeads
    : queueCounts.stage2Pending;
  const stage3CountToShow = reprocessCompleted
    ? queueCounts.totalLeads
    : queueCounts.stage3Pending;
  const stage4CountToShow = reprocessCompleted
    ? leads.filter(
        (l) =>
          selectedScope &&
          l.scopeId === selectedScope.scopeId &&
          (l.qualificationTier === 'TIER_1_CLEAN' || l.qualificationTier === 'TIER_2_OVERCAP'),
      ).length
    : queueCounts.stage4Pending;

  return (
    <div className="space-y-6">
      {/* Header + Scope Picker + Full Pipeline Run */}
      <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="text-xl sm:text-2xl font-bold text-[#1A1A1A]">
            Run Pipeline
          </h1>
          <p className="text-xs sm:text-sm text-[#5C6470]">
            Run the full harvesting pipeline, execute any individual stage on queued leads, or upload your own lead list to start Stage 2 directly.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 shrink-0">
          <select
            value={selectedScope?.scopeId || ''}
            disabled={isRunning}
            onChange={(e) => {
              onSelectActiveScope(e.target.value);
              setFileParsedResult(null);
              setUploadedFileName('');
              setUploadError('');
            }}
            className="w-full sm:w-64 h-9 px-3 text-xs font-medium bg-white border border-[#E5E7EB] rounded-md text-[#1A1A1A]"
          >
            {scopes.map((s) => (
              <option key={s.scopeId} value={s.scopeId}>
                {s.name} ({s.enabledSources?.length || 0} built-in sources)
              </option>
            ))}
          </select>

          {isRunning ? (
            <button
              type="button"
              onClick={onStopRun}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 h-9 px-4 text-xs font-semibold bg-[#D97706] text-white rounded-md hover:bg-[#B45309] whitespace-nowrap shrink-0"
            >
              <Square className="w-3.5 h-3.5" />
              Pause &amp; Save Point
            </button>
          ) : (
            selectedScope &&
            canRun && (
              <button
                type="button"
                onClick={() => onLaunchDailyBatch(selectedScope)}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 h-9 px-4 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] whitespace-nowrap shrink-0"
              >
                <Play className="w-3.5 h-3.5" />
                Run Full Pipeline (1 → 4)
              </button>
            )
          )}
        </div>
      </div>

      {/* Stage-Level Pipeline Control Strip */}
      {selectedScope && (
        <div className="bg-white border border-[#E5E7EB] rounded-lg p-4 sm:p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#1A1A1A] flex items-center gap-2">
                <Layers className="w-4 h-4 text-[#5A189A]" />
                Run Scope at Stage Level
              </h2>
              <p className="text-xs text-[#5C6470] mt-0.5">
                Trigger any single stage independently on <strong className="text-[#1A1A1A]">{selectedScope.name}</strong> ({queueCounts.totalLeads} total leads in scope).
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs">
              <label className="inline-flex items-center gap-1.5 text-[#374151] cursor-pointer">
                <input
                  type="checkbox"
                  checked={reprocessCompleted}
                  disabled={isRunning}
                  onChange={(e) => setReprocessCompleted(e.target.checked)}
                  className="accent-[#5A189A]"
                />
                Re-run processed leads
              </label>
              <label className="inline-flex items-center gap-1.5 text-[#374151] cursor-pointer">
                <input
                  type="checkbox"
                  checked={useApplicableMcps}
                  disabled={isRunning}
                  onChange={(e) => setUseApplicableMcps(e.target.checked)}
                  className="accent-[#5A189A]"
                />
                Use all applicable MCPs
              </label>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
            {/* Stage 1 */}
            <div className="border border-[#E5E7EB] rounded-lg p-3.5 flex flex-col justify-between gap-3 bg-[#FAFAFB]">
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-mono font-semibold text-[#5A189A]">
                    STAGE 1
                  </span>
                  <span className="text-[11px] font-mono text-[#5C6470]">
                    {selectedSourcesCount} sources
                  </span>
                </div>
                <div className="text-sm font-semibold text-[#1A1A1A] flex items-center gap-1.5">
                  <Search className="w-3.5 h-3.5 text-[#5A189A]" />
                  Discovery Only
                </div>
                <p className="text-[11px] text-[#5C6470] leading-relaxed">
                  Harvest net-new domains from built-in/custom sources &amp; save to Stage 2 queue without crawling yet.
                </p>
              </div>
              <button
                type="button"
                disabled={!canRun || isRunning}
                onClick={() =>
                  onLaunchStageRun(selectedScope, 'stage_1_discover', {
                    useApplicableMcpConnectors: useApplicableMcps,
                  })
                }
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold bg-white border border-[#D1D5DB] text-[#1A1A1A] rounded-md hover:border-[#5A189A] hover:text-[#5A189A] disabled:opacity-40 transition-colors"
              >
                <Play className="w-3.5 h-3.5" />
                Run Stage 1
              </button>
            </div>

            {/* Stage 2 */}
            <div className="border border-[#E5E7EB] rounded-lg p-3.5 flex flex-col justify-between gap-3 bg-[#FAFAFB]">
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-mono font-semibold text-[#1D4ED8]">
                    STAGE 2
                  </span>
                  <span className="text-[11px] font-mono font-semibold text-[#1A1A1A] tabular-nums">
                    {stage2CountToShow} queued
                  </span>
                </div>
                <div className="text-sm font-semibold text-[#1A1A1A] flex items-center gap-1.5">
                  <Globe className="w-3.5 h-3.5 text-[#1D4ED8]" />
                  Website Crawl
                </div>
                <p className="text-[11px] text-[#5C6470] leading-relaxed">
                  Crawl 7 subpaths + DNS MX + applicable Web Research MCPs for discovered or uploaded leads.
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={!canRun || isRunning || stage2CountToShow === 0}
                  onClick={() =>
                    onLaunchStageRun(selectedScope, 'stage_2_crawl', {
                      reprocessCompleted,
                      useApplicableMcpConnectors: useApplicableMcps,
                    })
                  }
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold bg-white border border-[#D1D5DB] text-[#1A1A1A] rounded-md hover:border-[#1D4ED8] hover:text-[#1D4ED8] disabled:opacity-40 transition-colors"
                >
                  <Play className="w-3.5 h-3.5" />
                  Run Stage 2
                </button>
                <button
                  type="button"
                  disabled={!canRun || isRunning || stage2CountToShow === 0}
                  onClick={() =>
                    onLaunchStageRun(selectedScope, 'from_stage_2_to_4', {
                      reprocessCompleted,
                      useApplicableMcpConnectors: useApplicableMcps,
                    })
                  }
                  title="Run Stages 2, 3, and 4 sequentially on queued leads"
                  className="px-2.5 py-2 text-[11px] font-semibold bg-[#1D4ED8]/10 text-[#1D4ED8] rounded-md hover:bg-[#1D4ED8]/20 disabled:opacity-40 whitespace-nowrap transition-colors"
                >
                  2 → 4
                </button>
              </div>
            </div>

            {/* Stage 3 */}
            <div className="border border-[#E5E7EB] rounded-lg p-3.5 flex flex-col justify-between gap-3 bg-[#FAFAFB]">
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-mono font-semibold text-[#B45309]">
                    STAGE 3
                  </span>
                  <span className="text-[11px] font-mono font-semibold text-[#1A1A1A] tabular-nums">
                    {stage3CountToShow} queued
                  </span>
                </div>
                <div className="text-sm font-semibold text-[#1A1A1A] flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-[#B45309]" />
                  Gate &amp; Fit Audit
                </div>
                <p className="text-[11px] text-[#5C6470] leading-relaxed">
                  Score leads against latest ICP, Gate, and Exclusion rules. Use <strong>3 → 4</strong> to re-audit &amp; enrich when criteria change.
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={!canRun || isRunning || stage3CountToShow === 0}
                  onClick={() =>
                    onLaunchStageRun(selectedScope, 'stage_3_audit', {
                      reprocessCompleted,
                      useApplicableMcpConnectors: useApplicableMcps,
                    })
                  }
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold bg-white border border-[#D1D5DB] text-[#1A1A1A] rounded-md hover:border-[#B45309] hover:text-[#B45309] disabled:opacity-40 transition-colors"
                >
                  <Play className="w-3.5 h-3.5" />
                  Run Stage 3
                </button>
                <button
                  type="button"
                  disabled={!canRun || isRunning || queueCounts.totalLeads === 0}
                  onClick={() =>
                    onLaunchStageRun(selectedScope, 'from_stage_3_to_4', {
                      reprocessCompleted: true,
                      skipAlreadyEnriched: !reprocessCompleted,
                      useApplicableMcpConnectors: useApplicableMcps,
                    })
                  }
                  title="Re-audit scope leads under the latest gates & criteria and run additional Stage 4 enrichment"
                  className="px-2.5 py-2 text-[11px] font-semibold bg-[#B45309]/10 text-[#B45309] rounded-md hover:bg-[#B45309]/20 disabled:opacity-40 whitespace-nowrap transition-colors"
                >
                  3 → 4
                </button>
              </div>
            </div>

            {/* Stage 4 */}
            <div className="border border-[#E5E7EB] rounded-lg p-3.5 flex flex-col justify-between gap-3 bg-[#FAFAFB]">
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-mono font-semibold text-[#15803D]">
                    STAGE 4
                  </span>
                  <span className="text-[11px] font-mono font-semibold text-[#1A1A1A] tabular-nums">
                    {stage4CountToShow} queued
                  </span>
                </div>
                <div className="text-sm font-semibold text-[#1A1A1A] flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-[#15803D]" />
                  Enrich &amp; MCP Sync
                </div>
                <p className="text-[11px] text-[#5C6470] leading-relaxed">
                  {reprocessCompleted
                    ? 'Run additional enrichment across 8 public registries, MCA, contacts & MCPs on all qualified leads (including already enriched).'
                    : 'Scrape 8 public registries, MCA, emails, mobiles, LinkedIn IDs & run all applicable MCP connectors.'}
                </p>
              </div>
              <button
                type="button"
                disabled={!canRun || isRunning || stage4CountToShow === 0}
                onClick={() =>
                  onLaunchStageRun(selectedScope, 'stage_4_enrich', {
                    reprocessCompleted,
                    useApplicableMcpConnectors: useApplicableMcps,
                  })
                }
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold bg-white border border-[#D1D5DB] text-[#1A1A1A] rounded-md hover:border-[#15803D] hover:text-[#15803D] disabled:opacity-40 transition-colors"
              >
                <Play className="w-3.5 h-3.5" />
                {reprocessCompleted ? 'Additional Enrich' : 'Run Stage 4'}
              </button>
            </div>
          </div>

          {/* Applicable MCP Connectors Strip */}
          <div className="pt-3 border-t border-[#F0F1F4] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-[#5C6470] min-w-0">
              <Plug className="w-3.5 h-3.5 text-[#5A189A] shrink-0" />
              {applicableMcps.length > 0 ? (
                <span className="truncate">
                  <strong className="text-[#1A1A1A]">
                    {applicableMcps.length} applicable MCP connector{applicableMcps.length === 1 ? '' : 's'}
                  </strong>{' '}
                  will auto-run for this scope:{' '}
                  <span className="font-mono text-[#5A189A]">
                    {applicableMcps
                      .slice(0, 4)
                      .map((m) => m.connector.name)
                      .join(' · ')}
                    {applicableMcps.length > 4 ? ` +${applicableMcps.length - 4} more` : ''}
                  </span>
                </span>
              ) : (
                <span>
                  No enabled MCP connectors configured yet — add connectors in MCP Hub to automatically enrich all applicable scopes.
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => onNavigate('mcp-connectors', { scopeId: selectedScope.scopeId })}
              className="text-xs font-semibold text-[#5A189A] hover:underline whitespace-nowrap shrink-0 text-left"
            >
              Manage MCP Connectors →
            </button>
          </div>
        </div>
      )}

      {/* Quick Action Banner after / during a run */}
      {progress && (
        <div
          className={`p-4 rounded-lg border flex flex-wrap items-center justify-between gap-3 text-sm ${
            progress.usedFallback
              ? 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]'
              : 'bg-white border-[#E5E7EB] text-[#1A1A1A]'
          }`}
        >
          <div className="text-xs sm:text-sm">
            {progress.running ? (
              <span>
                <strong>{progress.phaseLabel}:</strong> processing{' '}
                {progress.processedCandidates}/{progress.totalCandidates || '?'} lead(s).
              </span>
            ) : (
              <span>
                <strong>{progress.phaseLabel}:</strong>{' '}
                <strong className="text-[#1D4ED8]">{progress.crawledCount} crawled</strong> ·{' '}
                <strong className="text-[#16A34A]">
                  {progress.tier1Count + progress.tier2Count} qualified
                </strong>{' '}
                · <strong className="text-[#5A189A]">{progress.enrichedCount} enriched</strong>
                {progress.mcpSyncedCount > 0 && (
                  <>
                    {' '}
                    · <strong className="text-[#0F766E]">{progress.mcpSyncedCount} MCP syncs</strong>
                  </>
                )}
                .
              </span>
            )}
          </div>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() =>
                onNavigate('leads', {
                  scopeId: progress.scopeId,
                  runId: progress.runId,
                })
              }
              className="inline-flex items-center gap-1 text-xs font-semibold text-[#5A189A] hover:underline whitespace-nowrap"
            >
              View Leads
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() =>
                onNavigate('contacts', {
                  scopeId: progress.scopeId,
                  runId: progress.runId,
                })
              }
              className="inline-flex items-center gap-1 text-xs font-semibold text-[#1A1A1A] hover:text-[#5A189A] hover:underline whitespace-nowrap"
            >
              Download Contacts
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Upload Leads to Start Stage 2 Directly */}
        <div className="bg-white border border-[#E5E7EB] rounded-lg p-5 space-y-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-[#1A1A1A]">
                Upload Leads → Start Stage 2
              </h2>
              <p className="text-xs text-[#5C6470] mt-0.5">
                Skip Stage 1 Discovery. Upload CSV/Excel or paste leads to jump straight into Stage 2 Crawl (or Stages 2 → 4).
              </p>
            </div>
            <button
              type="button"
              onClick={handleDownloadSampleCsv}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-[#5A189A] hover:underline shrink-0"
              title="Download sample CSV template"
            >
              <Download className="w-3.5 h-3.5" />
              CSV Template
            </button>
          </div>

          {/* Upload Method Tabs */}
          <div className="grid grid-cols-2 gap-1 p-1 bg-[#F5F6F8] border border-[#E5E7EB] rounded-md text-xs">
            <button
              type="button"
              onClick={() => setUploadTab('file')}
              className={`py-1.5 font-medium rounded transition-colors ${
                uploadTab === 'file'
                  ? 'bg-white text-[#5A189A] font-semibold shadow-xs'
                  : 'text-[#5C6470] hover:text-[#1A1A1A]'
              }`}
            >
              Upload CSV / Excel
            </button>
            <button
              type="button"
              onClick={() => setUploadTab('paste')}
              className={`py-1.5 font-medium rounded transition-colors ${
                uploadTab === 'paste'
                  ? 'bg-white text-[#5A189A] font-semibold shadow-xs'
                  : 'text-[#5C6470] hover:text-[#1A1A1A]'
              }`}
            >
              Paste Leads / Domains
            </button>
          </div>

          {uploadTab === 'file' ? (
            <div className="space-y-3">
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.tsv,.txt,.xlsx,.xls"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0] || null;
                  handleFileSelected(file);
                  e.target.value = '';
                }}
              />

              <button
                type="button"
                disabled={parsingFile || isRunning}
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const file = e.dataTransfer.files?.[0] || null;
                  handleFileSelected(file);
                }}
                className="w-full border-2 border-dashed border-[#D1D5DB] hover:border-[#5A189A] bg-[#F9FAFB] hover:bg-[#5A189A]/[0.03] rounded-lg p-5 text-center transition-colors disabled:opacity-50"
              >
                {parsingFile ? (
                  <div className="flex flex-col items-center gap-2">
                    <Loader2 className="w-6 h-6 text-[#5A189A] animate-spin" />
                    <span className="text-xs font-medium text-[#1A1A1A]">
                      Parsing {uploadedFileName}...
                    </span>
                  </div>
                ) : (
                  <div className="flex flex-col items-center gap-1.5">
                    <Upload className="w-6 h-6 text-[#5A189A]" />
                    <div className="text-xs font-semibold text-[#1A1A1A]">
                      {uploadedFileName ? uploadedFileName : 'Click or drop CSV / Excel (.xlsx) file'}
                    </div>
                    <div className="text-[11px] text-[#5C6470]">
                      Columns: companyName, domain/website, city, email, phone, linkedinUrl
                    </div>
                  </div>
                )}
              </button>

              {uploadedFileName && !parsingFile && (
                <div className="flex items-center justify-between text-[11px] text-[#5C6470] bg-[#F9FAFB] border border-[#E5E7EB] rounded px-2.5 py-1.5">
                  <span className="inline-flex items-center gap-1.5 truncate">
                    <FileSpreadsheet className="w-3.5 h-3.5 text-[#5A189A] shrink-0" />
                    <span className="truncate">{uploadedFileName}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setUploadedFileName('');
                      setFileParsedResult(null);
                      setUploadError('');
                    }}
                    className="text-[#8A929E] hover:text-[#1A1A1A] p-0.5"
                    aria-label="Clear uploaded file"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {uploadError && (
                <div className="text-xs text-[#DC2626] bg-[#FEF2F2] border border-[#FECACA] rounded-md p-2.5">
                  {uploadError}
                </div>
              )}
            </div>
          ) : (
            <textarea
              rows={6}
              value={manualText}
              onChange={(e) => setManualText(e.target.value)}
              placeholder={
                'companyName,domain,city,email,phone\nAcme Cloud,acmecloud.in,Bengaluru,founders@acmecloud.in,+919845011223\nTechMinds | techminds.in\nexample-company.com'
              }
              className="w-full p-3 text-xs font-mono border border-[#E5E7EB] rounded-md bg-[#F9FAFB] focus:bg-white focus:outline-none focus:border-[#5A189A]"
            />
          )}

          {/* Parsed Upload Preview */}
          {activeParsedUpload && activeParsedUpload.candidates.length > 0 && (
            <div className="border border-[#E5E7EB] rounded-md bg-[#F9FAFB] p-3 space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-[#15803D]">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {activeParsedUpload.candidates.length} lead
                  {activeParsedUpload.candidates.length === 1 ? '' : 's'} ready for Stage 2
                </span>
                {(activeParsedUpload.skippedRows > 0 || activeParsedUpload.duplicateRows > 0) && (
                  <span className="text-[11px] text-[#5C6470]">
                    {activeParsedUpload.duplicateRows > 0
                      ? `${activeParsedUpload.duplicateRows} dup`
                      : ''}
                    {activeParsedUpload.duplicateRows > 0 && activeParsedUpload.skippedRows > 0
                      ? ' · '
                      : ''}
                    {activeParsedUpload.skippedRows > 0
                      ? `${activeParsedUpload.skippedRows} skipped`
                      : ''}
                  </span>
                )}
              </div>

              <div className="divide-y divide-[#E5E7EB] bg-white border border-[#E5E7EB] rounded max-h-36 overflow-y-auto">
                {activeParsedUpload.candidates.slice(0, 6).map((c) => (
                  <div
                    key={c.leadId}
                    className="px-2.5 py-1.5 text-[11px] flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-[#1A1A1A] truncate">{c.companyName}</div>
                      <div className="font-mono text-[#5C6470] truncate">
                        {c.domain}
                        {c.city ? ` · ${c.city}` : ''}
                      </div>
                    </div>
                    {(c.email || c.phone) && (
                      <span className="font-mono text-[10px] text-[#5A189A] shrink-0">
                        {c.email ? 'Email' : ''}
                        {c.email && c.phone ? ' + ' : ''}
                        {c.phone ? 'Phone' : ''}
                      </span>
                    )}
                  </div>
                ))}
                {activeParsedUpload.candidates.length > 6 && (
                  <div className="px-2.5 py-1 text-[11px] text-[#5C6470] text-center">
                    +{activeParsedUpload.candidates.length - 6} more lead(s)
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Stage Start Behavior Selector */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold text-[#374151]">
              When uploading, start at:
            </div>
            <div className="space-y-1.5 text-xs">
              {(
                [
                  [
                    'stage_2_crawl',
                    'Stage 2 Only (Website Crawl)',
                    'Skip Discovery and run Stage 2 crawl directly on uploaded leads.',
                  ],
                  [
                    'from_stage_2_to_4',
                    'Stage 2 → Stage 4 (Crawl, Audit & Enrich)',
                    'Run Stage 2 Crawl, Stage 3 Gate Audit, and Stage 4 Enrichment + MCPs.',
                  ],
                  [
                    'import_only',
                    'Import to Stage 2 Queue Only',
                    'Save leads as DISCOVERED so you can trigger Stage 2 later.',
                  ],
                ] as const
              ).map(([value, title, desc]) => (
                <label
                  key={value}
                  className={`flex items-start gap-2 p-2 rounded-md border cursor-pointer transition-colors ${
                    uploadStartMode === value
                      ? 'border-[#5A189A] bg-[#5A189A]/[0.04]'
                      : 'border-[#E5E7EB] hover:bg-[#F9FAFB]'
                  }`}
                >
                  <input
                    type="radio"
                    name="uploadStartMode"
                    value={value}
                    checked={uploadStartMode === value}
                    onChange={() => setUploadStartMode(value)}
                    className="mt-0.5 accent-[#5A189A]"
                  />
                  <div className="min-w-0">
                    <div className="font-semibold text-[#1A1A1A]">{title}</div>
                    <div className="text-[11px] text-[#5C6470]">{desc}</div>
                  </div>
                </label>
              ))}
            </div>
          </div>

          <button
            type="button"
            disabled={
              !canRun ||
              isRunning ||
              !selectedScope ||
              !activeParsedUpload ||
              activeParsedUpload.candidates.length === 0
            }
            onClick={() => {
              if (
                canRun &&
                selectedScope &&
                activeParsedUpload &&
                activeParsedUpload.candidates.length > 0
              ) {
                onLaunchUploadedLeadsStage2(selectedScope, activeParsedUpload.candidates, {
                  mode: uploadStartMode,
                  useApplicableMcpConnectors: useApplicableMcps,
                });
              }
            }}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold bg-[#1A1A1A] text-white rounded-md hover:bg-[#333333] disabled:opacity-40 transition-colors"
          >
            <Upload className="w-4 h-4" />
            {!canRun
              ? 'Run Permission Required'
              : uploadStartMode === 'stage_2_crawl'
                ? `Start Stage 2 (${activeParsedUpload?.candidates.length || 0} Leads)`
                : uploadStartMode === 'from_stage_2_to_4'
                  ? `Run Stage 2 → 4 (${activeParsedUpload?.candidates.length || 0} Leads)`
                  : `Import to Stage 2 Queue (${activeParsedUpload?.candidates.length || 0})`}
          </button>
        </div>

        {/* Live Search Progress (scoped strictly to the selected scope) */}
        <div className="lg:col-span-2 bg-white border border-[#E5E7EB] rounded-lg p-5 space-y-5">
          {otherRunningScope && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-md border border-[#5A189A]/25 bg-[#F7F2FC] text-xs text-[#431074]">
              <span>
                A pipeline run is currently active on{' '}
                <strong>{otherRunningScope.name}</strong>.
              </span>
              <button
                type="button"
                onClick={() => onSelectActiveScope(otherRunningScope.scopeId)}
                className="font-semibold text-[#5A189A] hover:underline whitespace-nowrap"
              >
                Switch to running scope
              </button>
            </div>
          )}

          {!isRunning && canRun && scopeResumableRuns.length > 0 && onResumeRun && (
            <div className="space-y-2">
              {scopeResumableRuns.slice(0, 2).map((run) => {
                const isThisResuming = resumingRunId === run.runId;
                return (
                  <div
                    key={run.runId}
                    className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 px-3.5 py-3 rounded-md border border-[#FCD34D] bg-[#FFFBEB] text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-[#92400E] flex items-center gap-1.5">
                        <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                        Resume from Saved Checkpoint
                      </div>
                      <p className="text-[#B45309] mt-0.5">
                        {run.phaseLabel || 'Paused'} · {run.processedCount} of{' '}
                        {run.totalCount || '?'} processed — resumes strictly from the next
                        remaining source, stage, or lead.
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={Boolean(resumingRunId)}
                        onClick={() => onResumeRun(run)}
                        className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-semibold bg-[#D97706] text-white rounded-md hover:bg-[#B45309] disabled:opacity-50 whitespace-nowrap"
                      >
                        {isThisResuming ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <RotateCcw className="w-3.5 h-3.5" />
                        )}
                        {isThisResuming ? 'Resuming...' : 'Resume from Point'}
                      </button>
                      {onDismissResumableRun && (
                        <button
                          type="button"
                          disabled={Boolean(resumingRunId)}
                          onClick={() => onDismissResumableRun(run.runId)}
                          className="inline-flex items-center h-8 px-2.5 text-xs font-medium text-[#92400E] border border-[#FCD34D] bg-white rounded-md hover:bg-[#FEF3C7] disabled:opacity-50"
                        >
                          Dismiss
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-[#1A1A1A]">
                {friendlyPhaseLabel(activeScopeProgress?.phaseLabel)}
              </h2>
              <p className="text-xs text-[#5C6470]">
                {activeScopeProgress
                  ? `${activeScopeProgress.processedCandidates} of ${activeScopeProgress.totalCandidates} leads processed (${pct}%)${
                      activeScopeProgress.running
                        ? ' · Running in background on server (safe to switch tabs, navigate, or reload)'
                        : ''
                    }`
                  : selectedScope
                    ? `Target: ${selectedScope.name} · ${selectedSourcesCount} built-in sources · Up to ${targetBatchSize} fresh leads · ${applicableMcps.length} applicable MCP connector(s)`
                    : 'Choose a target scope above to begin.'}
              </p>
            </div>
            {activeScopeProgress && (
              <span
                className={`text-xs font-semibold ${
                  activeScopeProgress.running
                    ? 'text-[#5A189A]'
                    : activeScopeProgress.phaseLabel === 'Failed' || activeScopeProgress.status === 'failed'
                      ? 'text-[#DC2626]'
                      : activeScopeProgress.status === 'aborted' ||
                          /paused|stopped/i.test(activeScopeProgress.phaseLabel || '')
                        ? 'text-[#D97706]'
                        : 'text-[#16A34A]'
                }`}
              >
                {activeScopeProgress.running
                  ? 'Working in Background...'
                  : activeScopeProgress.phaseLabel === 'Failed' || activeScopeProgress.status === 'failed'
                    ? 'Failed (Checkpoint Saved)'
                    : activeScopeProgress.status === 'aborted' ||
                        /paused|stopped/i.test(activeScopeProgress.phaseLabel || '')
                      ? 'Paused (Checkpoint Saved)'
                      : 'Completed'}
              </span>
            )}
          </div>

          {activeScopeProgress && (
            <>
              <div className="w-full h-2 bg-[#F0F1F4] rounded-full overflow-hidden">
                <div
                  className="h-full bg-[#5A189A] transition-all duration-300"
                  style={{
                    width: `${Math.min(100, Math.max(activeScopeProgress.running ? 8 : 0, pct))}%`,
                  }}
                />
              </div>

              <div className="grid grid-cols-3 sm:grid-cols-7 gap-2 text-center py-3 border-y border-[#F0F1F4]">
                <div>
                  <div className="text-lg font-bold font-mono tabular-nums">
                    {activeScopeProgress.discoveredCount}
                  </div>
                  <div className="text-[11px] text-[#5C6470]">Stage 1 / Up</div>
                </div>
                <div>
                  <div className="text-lg font-bold font-mono tabular-nums text-[#1D4ED8]">
                    {activeScopeProgress.crawledCount}
                  </div>
                  <div className="text-[11px] text-[#5C6470]">Crawled</div>
                </div>
                <div>
                  <div className="text-lg font-bold font-mono tabular-nums text-[#16A34A]">
                    {activeScopeProgress.tier1Count + activeScopeProgress.tier2Count}
                  </div>
                  <div className="text-[11px] text-[#5C6470]">Qualified</div>
                </div>
                <div>
                  <div className="text-lg font-bold font-mono tabular-nums text-[#D97706]">
                    {activeScopeProgress.tier3Count}
                  </div>
                  <div className="text-[11px] text-[#5C6470]">Review</div>
                </div>
                <div>
                  <div className="text-lg font-bold font-mono tabular-nums text-[#5A189A]">
                    {activeScopeProgress.enrichedCount}
                  </div>
                  <div className="text-[11px] text-[#5C6470]">Enriched</div>
                </div>
                <div>
                  <div className="text-lg font-bold font-mono tabular-nums text-[#0F766E]">
                    {activeScopeProgress.mcpSyncedCount}
                  </div>
                  <div className="text-[11px] text-[#5C6470]">MCP Syncs</div>
                </div>
                <div>
                  <div className="text-lg font-bold font-mono tabular-nums text-[#DC2626]">
                    {activeScopeProgress.failedCount}
                  </div>
                  <div className="text-[11px] text-[#5C6470]">Failed</div>
                </div>
              </div>
            </>
          )}

          {/* Live Activity Feed */}
          <div className="border border-[#E5E7EB] rounded-md bg-[#F9FAFB] max-h-96 overflow-y-auto divide-y divide-[#EFEFEF]">
            {activeScopeProgress && activeScopeProgress.logs.length > 0 ? (
              activeScopeProgress.logs.map((log) => (
                <div key={log.id} className="px-3 py-2 text-xs flex items-start gap-2.5">
                  <span className="font-mono text-[#8A929E] shrink-0">{log.timestamp}</span>
                  <span
                    className={`font-semibold shrink-0 w-16 ${
                      log.status === 'worked'
                        ? 'text-[#16A34A]'
                        : log.status === 'failed'
                          ? 'text-[#DC2626]'
                          : log.status === 'skipped'
                            ? 'text-[#D97706]'
                            : 'text-[#5A189A]'
                    }`}
                  >
                    {log.phase}
                  </span>
                  <span className="text-[#1A1A1A] break-words">{log.message}</span>
                </div>
              ))
            ) : (
              <div className="p-8 text-center text-xs text-[#5C6470]">
                Run any individual stage above, click <strong>Run Full Pipeline (1 → 4)</strong>, or upload a CSV/Excel lead list on the left to start Stage 2 directly.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
