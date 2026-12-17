import {
  ArrowRight,
  ArrowUpRight,
  Check,
  Copy,
  Download,
  FileSpreadsheet,
  Loader2,
  Lock,
  MessageSquarePlus,
  Play,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { formatShortDateTime } from '../lib/firestoreStore.ts';
import type { ResumablePipelineRunInfo } from '../lib/pipelineRunner.ts';
import { apiFetchJson } from '../lib/safeJson.ts';
import { ALL_BUILTIN_SOURCE_IDS, BUILTIN_DISCOVERY_SOURCES } from '../shared/catalog.ts';
import { inferDefaultLifecycleStage, LEAD_LIFECYCLE_STAGES } from '../shared/mcpCatalog.ts';
import { getApplicableMcpConnectorsForScope } from '../shared/mcpApplicability.ts';
import type {
  AiHealthStatus,
  CustomSourceRecord,
  DailyConfigRecord,
  GateRuleRecord,
  HarvestScopeRecord,
  LeadContactRecord,
  LeadMasterRecord,
  McpConnectorRecord,
  ModelPolicyConfig,
  NavTab,
  PipelineRunRecord,
  ScopeImprovementPlan,
  UrlFilterState,
} from '../shared/types.ts';

interface HomeViewProps {
  scopes: HarvestScopeRecord[];
  activeScope?: HarvestScopeRecord | null;
  leads: LeadMasterRecord[];
  contacts: LeadContactRecord[];
  runs: PipelineRunRecord[];
  rules: GateRuleRecord[];
  customSources?: CustomSourceRecord[];
  mcpConnectors?: McpConnectorRecord[];
  config: DailyConfigRecord | null;
  aiHealth: AiHealthStatus | null;
  loadingAiHealth: boolean;
  isPipelineRunning: boolean;
  canRun?: boolean;
  canRunScope?: (scopeId: string) => boolean;
  canManageScope?: (scopeId: string) => boolean;
  canDownload?: boolean;
  canCreateScope?: boolean;
  isAdmin?: boolean;
  canManageActiveScope?: boolean;
  roleLabel?: string;
  onRefreshAiHealth: () => void;
  onNavigate: (tab: NavTab, patch?: Partial<Omit<UrlFilterState, 'tab'>>) => void;
  onRunScope: (scope: HarvestScopeRecord) => void;
  resumableRuns?: ResumablePipelineRunInfo[];
  resumingRunId?: string | null;
  onResumeRun?: (run: ResumablePipelineRunInfo) => void;
  onDownloadXlsx?: (
    leadsToExport: LeadMasterRecord[],
    contactsToExport: LeadContactRecord[],
    scopesSubset: HarvestScopeRecord[],
  ) => Promise<void> | void;
  onApplyScopeRemarksPlan?: (scopeId: string, plan: ScopeImprovementPlan) => Promise<void>;
}

const REMARK_STARTERS = [
  'Broaden target industries and geographies to capture more relevant leads daily.',
  'Relax overly strict hard gates into positive signals so good prospects are not rejected.',
  'Add 3 more live working public directories or industry associations for this target audience.',
  'Focus more strongly on decision-makers (Founders, CXOs, Heads of Growth) and exclude freelancers.',
  'Raise the daily email target to 100 contacts/day and scale batch size accordingly.',
];

export function HomeView({
  scopes,
  activeScope: activeScopeProp,
  leads,
  contacts,
  runs,
  rules,
  customSources = [],
  mcpConnectors = [],
  config,
  isPipelineRunning,
  canRun = false,
  canRunScope,
  canManageScope,
  canDownload = false,
  canCreateScope = false,
  isAdmin = false,
  canManageActiveScope = false,
  roleLabel = '',
  onNavigate,
  onRunScope,
  resumableRuns = [],
  resumingRunId = null,
  onResumeRun,
  onDownloadXlsx,
  onApplyScopeRemarksPlan,
}: HomeViewProps) {
  // Defense-in-depth: strictly restrict every dataset to scopes permitted for the signed-in user
  const permittedScopeIds = useMemo(
    () => new Set(scopes.map((s) => s.scopeId)),
    [scopes],
  );

  const permittedLeads = useMemo(
    () => leads.filter((l) => permittedScopeIds.has(l.scopeId)),
    [leads, permittedScopeIds],
  );
  const permittedContacts = useMemo(
    () => contacts.filter((c) => permittedScopeIds.has(c.scopeId)),
    [contacts, permittedScopeIds],
  );
  const permittedRuns = useMemo(
    () => runs.filter((r) => permittedScopeIds.has(r.scopeId)),
    [runs, permittedScopeIds],
  );

  const checkCanRun = (scopeId?: string): boolean => {
    if (!scopeId || !permittedScopeIds.has(scopeId)) return false;
    if (canRunScope) return canRunScope(scopeId);
    return isAdmin || canRun;
  };

  const checkCanManage = (scopeId?: string): boolean => {
    if (!scopeId || !permittedScopeIds.has(scopeId)) return false;
    if (canManageScope) return canManageScope(scopeId);
    if (scopeId === activeScopeProp?.scopeId) return canManageActiveScope;
    return isAdmin;
  };

  // Home defaults to Consolidated View across all permitted scopes ('ALL')
  const [viewScopeId, setViewScopeId] = useState<string>('ALL');
  const [remarkTargetScopeId, setRemarkTargetScopeId] = useState<string>('');
  const [downloadingExport, setDownloadingExport] = useState(false);

  // Reset scope filter if selected scope is no longer accessible
  useEffect(() => {
    if (viewScopeId !== 'ALL' && !permittedScopeIds.has(viewScopeId)) {
      setViewScopeId('ALL');
    }
  }, [viewScopeId, permittedScopeIds]);

  const activeScopes = useMemo(
    () => scopes.filter((s) => s.status === 'active'),
    [scopes],
  );
  const pausedScopes = useMemo(
    () => scopes.filter((s) => s.status === 'paused'),
    [scopes],
  );

  const activeScope =
    (activeScopeProp && permittedScopeIds.has(activeScopeProp.scopeId)
      ? activeScopeProp
      : null) ||
    scopes.find((s) => s.scopeId === config?.activeScopeId) ||
    activeScopes[0] ||
    scopes[0] ||
    null;
  const activeScopeId = activeScope?.scopeId || '';

  const focusedScope = useMemo(
    () => (viewScopeId !== 'ALL' ? scopes.find((s) => s.scopeId === viewScopeId) || null : null),
    [viewScopeId, scopes],
  );
  const isConsolidated = !focusedScope;

  const targetScopes = useMemo(
    () => (focusedScope ? [focusedScope] : scopes),
    [focusedScope, scopes],
  );
  const targetScopeIds = useMemo(
    () => new Set(targetScopes.map((s) => s.scopeId)),
    [targetScopes],
  );

  const runnableTargetScopes = useMemo(
    () => targetScopes.filter((s) => checkCanRun(s.scopeId)),
    [targetScopes, canRunScope, canRun, isAdmin, permittedScopeIds],
  );
  const manageableTargetScopes = useMemo(
    () => targetScopes.filter((s) => checkCanManage(s.scopeId)),
    [targetScopes, canManageScope, canManageActiveScope, activeScopeProp?.scopeId, isAdmin, permittedScopeIds],
  );

  const primaryRunnableScope =
    (activeScope && checkCanRun(activeScope.scopeId) ? activeScope : null) ||
    runnableTargetScopes[0] ||
    null;

  const primaryResumableRun = useMemo(() => {
    if (!resumableRuns || resumableRuns.length === 0) return null;
    const scopedResumable = resumableRuns.filter(
      (r) => targetScopeIds.has(r.scopeId) && checkCanRun(r.scopeId),
    );
    if (scopedResumable.length === 0) return null;
    if (primaryRunnableScope) {
      const matchPrimary = scopedResumable.find(
        (r) => r.scopeId === primaryRunnableScope.scopeId,
      );
      if (matchPrimary) return matchPrimary;
    }
    return scopedResumable[0] || null;
  }, [resumableRuns, targetScopeIds, primaryRunnableScope, canRunScope, canRun, isAdmin, permittedScopeIds]);

  // Datasets filtered to current view (All Accessible Scopes or focused single scope)
  const scopedLeads = useMemo(
    () => permittedLeads.filter((l) => targetScopeIds.has(l.scopeId)),
    [permittedLeads, targetScopeIds],
  );
  const scopedContacts = useMemo(
    () => permittedContacts.filter((c) => targetScopeIds.has(c.scopeId)),
    [permittedContacts, targetScopeIds],
  );
  const scopedRuns = useMemo(
    () => permittedRuns.filter((r) => targetScopeIds.has(r.scopeId)),
    [permittedRuns, targetScopeIds],
  );
  const scopedRules = useMemo(
    () =>
      rules
        .filter((r) => targetScopeIds.has(r.scopeId) && r.enabled && !r.isDeleted)
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [rules, targetScopeIds],
  );
  const scopedCustomSources = useMemo(
    () => customSources.filter((cs) => targetScopeIds.has(cs.scopeId) && cs.enabled),
    [customSources, targetScopeIds],
  );
  const scopedMcpConnectors = useMemo(() => {
    const map = new Map<string, McpConnectorRecord>();
    for (const s of targetScopes) {
      const applicable = getApplicableMcpConnectorsForScope(mcpConnectors, s, {
        allowCrossScopeAll: true,
      });
      for (const item of applicable) {
        map.set(item.connector.connectorId, item.connector);
      }
    }
    return Array.from(map.values());
  }, [mcpConnectors, targetScopes]);

  const enabledBuiltins = useMemo(() => {
    const idSet = new Set<string>();
    for (const s of targetScopes) {
      for (const id of s.enabledSources || []) {
        if (ALL_BUILTIN_SOURCE_IDS.includes(id)) idSet.add(id);
      }
    }
    return BUILTIN_DISCOVERY_SOURCES.filter((src) => idSet.has(src.id));
  }, [targetScopes]);

  const searchGroundingActiveCount = useMemo(
    () => targetScopes.filter((s) => s.enableSearchGrounding).length,
    [targetScopes],
  );

  const totalDailyEmailGoal = useMemo(
    () => targetScopes.reduce((sum, s) => sum + (s.dailyEmailTarget || 0), 0),
    [targetScopes],
  );

  const gateRules = useMemo(() => scopedRules.filter((r) => r.category === 'GATE'), [scopedRules]);
  const exclusionRules = useMemo(
    () => scopedRules.filter((r) => r.category === 'EXCLUSION'),
    [scopedRules],
  );

  const crawledLeads = scopedLeads.filter(
    (l) => l.crawlPagesCount > 0 || l.pipelineStatus !== 'DISCOVERED',
  );
  const qualifiedLeads = scopedLeads.filter(
    (l) => l.qualificationTier === 'TIER_1_CLEAN' || l.qualificationTier === 'TIER_2_OVERCAP',
  );
  const enrichedLeads = scopedLeads.filter((l) => l.pipelineStatus === 'ENRICHED');
  const reviewLeads = scopedLeads.filter((l) => l.qualificationTier === 'TIER_3_REVIEW');
  const skippedLeads = scopedLeads.filter(
    (l) => l.qualificationTier === 'TIER_4_FAIL' || l.isExcluded,
  );
  const verifiedContacts = scopedContacts.filter((c) => c.emailConfidence === 'verified');
  const contactsWithPhone = scopedContacts.filter((c) => Boolean(c.phone && c.phone.trim()));
  const completedRuns = scopedRuns.filter((r) => r.status === 'completed');

  const navScopeId = focusedScope?.scopeId || activeScopeId;
  const scopeNavPatch = navScopeId ? { scopeId: navScopeId } : {};

  // Lifecycle stage breakdown across viewed scopes
  const lifecycleCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const s of LEAD_LIFECYCLE_STAGES) counts[s.stage] = 0;
    for (const lead of scopedLeads) {
      const stage = inferDefaultLifecycleStage(lead);
      counts[stage] = (counts[stage] || 0) + 1;
    }
    return counts;
  }, [scopedLeads]);

  // Scope targeted by Business Remarks panel
  const effectiveRemarkScope = useMemo(() => {
    if (focusedScope) return focusedScope;
    if (remarkTargetScopeId) {
      const found = scopes.find((s) => s.scopeId === remarkTargetScopeId);
      if (found) return found;
    }
    return activeScope;
  }, [focusedScope, remarkTargetScopeId, scopes, activeScope]);

  const effectiveRemarkScopeId = effectiveRemarkScope?.scopeId || '';
  const canManageRemarkScope = checkCanManage(effectiveRemarkScopeId);

  // Business Remarks state
  const [remarksText, setRemarksText] = useState('');
  const [generatingPlan, setGeneratingPlan] = useState(false);
  const [applyingPlan, setApplyingPlan] = useState(false);
  const [remarksError, setRemarksError] = useState('');
  const [remarksSuccess, setRemarksSuccess] = useState('');
  const [proposedPlan, setProposedPlan] = useState<ScopeImprovementPlan | null>(null);
  const [copiedProposal, setCopiedProposal] = useState(false);

  // Reset remarks draft when switching remark target scope
  useEffect(() => {
    setRemarksText('');
    setProposedPlan(null);
    setRemarksError('');
    setRemarksSuccess('');
  }, [effectiveRemarkScopeId]);

  const modelPolicy: ModelPolicyConfig = useMemo(
    () => ({
      defaultSystemModel: config?.defaultSystemModel || 'gemini-3.5-flash-lite',
      fallbackEnabled: Boolean(config?.fallbackEnabled),
      fallbackProvider: config?.fallbackProvider || 'gemini',
      fallbackModel: config?.fallbackModel || 'gemini-4-hydrogen',
    }),
    [config],
  );

  const handleDirectDownload = async (
    leadsSubset: LeadMasterRecord[],
    contactsSubset: LeadContactRecord[],
    scopesSubset: HarvestScopeRecord[],
  ) => {
    if (!canDownload || !onDownloadXlsx || downloadingExport) return;
    setDownloadingExport(true);
    try {
      await onDownloadXlsx(leadsSubset, contactsSubset, scopesSubset);
    } finally {
      setDownloadingExport(false);
    }
  };

  const handlePreviewRemarksChanges = async () => {
    if (!effectiveRemarkScope) return;
    const trimmed = remarksText.trim();
    if (trimmed.length < 6) {
      setRemarksError('Please write a short remark describing what you want to change in this scope.');
      return;
    }
    setRemarksError('');
    setRemarksSuccess('');
    setGeneratingPlan(true);
    try {
      const plan = await apiFetchJson<ScopeImprovementPlan>('/api/scopes/improve', {
        method: 'POST',
        modelPolicy,
        body: {
          name: effectiveRemarkScope.name,
          description: effectiveRemarkScope.description,
          targetDomain: effectiveRemarkScope.targetDomain,
          entityLabel: effectiveRemarkScope.entityLabel || 'Organization',
          status: effectiveRemarkScope.status,
          evaluatorPromptContext: effectiveRemarkScope.evaluatorPromptContext,
          enabledSources: effectiveRemarkScope.enabledSources || [],
          customSources: customSources
            .filter((cs) => cs.scopeId === effectiveRemarkScope.scopeId)
            .map((cs) => ({
              name: cs.name,
              endpointUrl: cs.endpointUrl,
              accessPattern: cs.accessPattern,
              manualListText: cs.manualListText,
              enabled: cs.enabled,
            })),
          rules: rules
            .filter((r) => r.scopeId === effectiveRemarkScope.scopeId && !r.isDeleted)
            .map((r) => ({
              category: r.category,
              code: r.code,
              name: r.name,
              description: r.description,
              enabled: r.enabled,
            })),
          aiMode: effectiveRemarkScope.aiMode,
          maxLeadsPerRun: effectiveRemarkScope.maxLeadsPerRun || 100,
          concurrency: effectiveRemarkScope.concurrency || 5,
          autoEnrichTier1And2: effectiveRemarkScope.autoEnrichTier1And2,
          enableSearchGrounding: effectiveRemarkScope.enableSearchGrounding,
          dailyEmailTarget: effectiveRemarkScope.dailyEmailTarget || 50,
          targetAudiences: effectiveRemarkScope.targetAudiences || [],
          selectedRecommendations: [],
          businessRemarks: trimmed,
          modelPolicy,
        },
      });
      setProposedPlan(plan);
    } catch (err) {
      setRemarksError(
        err instanceof Error ? err.message : 'Could not prepare scope modifications from your remarks.',
      );
    } finally {
      setGeneratingPlan(false);
    }
  };

  const handleApplyProposedPlan = async () => {
    if (!effectiveRemarkScope || !proposedPlan || !onApplyScopeRemarksPlan || !canManageRemarkScope) {
      return;
    }
    setApplyingPlan(true);
    setRemarksError('');
    try {
      await onApplyScopeRemarksPlan(effectiveRemarkScope.scopeId, proposedPlan);
      setProposedPlan(null);
      setRemarksText('');
      setRemarksSuccess(
        `Scope "${effectiveRemarkScope.name}" updated from your remarks.`,
      );
    } catch (err) {
      setRemarksError(
        err instanceof Error ? err.message : 'Could not apply changes to this scope.',
      );
    } finally {
      setApplyingPlan(false);
    }
  };

  const handleCopyProposal = async () => {
    if (!effectiveRemarkScope || !proposedPlan) return;
    const summaryText = [
      `Proposed Scope Update for "${effectiveRemarkScope.name}"`,
      `Remarks: ${remarksText.trim()}`,
      `Summary: ${proposedPlan.changeSummary}`,
      proposedPlan.scopeFieldUpdates.description
        ? `Updated Description: ${proposedPlan.scopeFieldUpdates.description}`
        : '',
      proposedPlan.scopeFieldUpdates.targetDomain
        ? `Updated Verticals: ${proposedPlan.scopeFieldUpdates.targetDomain}`
        : '',
      proposedPlan.scopeFieldUpdates.dailyEmailTarget
        ? `Updated Daily Email Target: ${proposedPlan.scopeFieldUpdates.dailyEmailTarget}/day`
        : '',
      proposedPlan.customSourcesToAdd.length > 0
        ? `Add Sources: ${proposedPlan.customSourcesToAdd.map((s) => `${s.name} (${s.endpointUrl})`).join('; ')}`
        : '',
      proposedPlan.rulesToAdd.length > 0
        ? `Add Rules: ${proposedPlan.rulesToAdd.map((r) => `${r.category} ${r.code} ${r.name}`).join('; ')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n');
    try {
      await navigator.clipboard?.writeText(summaryText);
      setCopiedProposal(true);
      window.setTimeout(() => setCopiedProposal(false), 2500);
    } catch {
      // Ignore clipboard failures in restricted iframes
    }
  };

  const totalActiveSources =
    enabledBuiltins.length +
    scopedCustomSources.length +
    (isConsolidated ? (searchGroundingActiveCount > 0 ? 1 : 0) : focusedScope?.enableSearchGrounding ? 1 : 0);

  const hasPlanChanges = Boolean(
    proposedPlan &&
      (Object.keys(proposedPlan.scopeFieldUpdates || {}).length > 0 ||
        proposedPlan.customSourcesToAdd.length > 0 ||
        proposedPlan.customSourceUrlsToRemove.length > 0 ||
        proposedPlan.rulesToAdd.length > 0 ||
        proposedPlan.rulesToUpdate.length > 0),
  );

  // If the signed-in user currently has zero accessible scopes, render a clean access-gated empty state
  if (scopes.length === 0) {
    return (
      <div className="bg-white border border-[#E5E7EB] rounded-lg p-8 sm:p-10 text-center space-y-4">
        <div className="w-10 h-10 rounded-lg bg-[#5A189A]/10 text-[#5A189A] flex items-center justify-center mx-auto">
          <Lock className="w-5 h-5" />
        </div>
        <div className="space-y-1.5 max-w-lg mx-auto">
          <h1 className="text-xl font-bold text-[#1A1A1A]">
            No Accessible Target Scopes
          </h1>
          <p className="text-sm text-[#5C6470]">
            {canCreateScope
              ? 'You do not have any assigned scopes yet. Create a new scope to start discovering and qualifying leads.'
              : 'Your account currently has no assigned target scopes. Contact a Super Admin to be granted scope view or run rights.'}
          </p>
        </div>
        {canCreateScope && (
          <button
            type="button"
            onClick={() => onNavigate('create-scope')}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074]"
          >
            <Plus className="w-4 h-4" />
            Create Your First Scope
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Consolidated / Focused Scope Workspace Header */}
      <div className="bg-white border border-[#E5E7EB] rounded-lg p-5 sm:p-6 space-y-4">
        <div className="space-y-4">
          <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4">
            <div className="space-y-1.5 min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#5C6470]">
                <span className="font-semibold text-[#5A189A]">
                  {isConsolidated ? 'Consolidated Scope Home' : 'Filtered Scope Home'}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {isConsolidated
                    ? `${scopes.length} Permitted Scope${scopes.length === 1 ? '' : 's'} (${activeScopes.length} active)`
                    : `${focusedScope.status.charAt(0).toUpperCase()}${focusedScope.status.slice(1)}`}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  Goal: {totalDailyEmailGoal} emails/day
                </span>
                {roleLabel && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span
                      className={`font-medium ${
                        runnableTargetScopes.length > 0 ? 'text-[#16A34A]' : 'text-[#D97706]'
                      }`}
                    >
                      {roleLabel}
                    </span>
                  </>
                )}
              </div>

              <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#1A1A1A] text-balance">
                {isConsolidated ? 'All Permitted Target Scopes' : focusedScope.name}
              </h1>

              <p className="text-sm text-[#4B5563] max-w-3xl leading-relaxed">
                {isConsolidated
                  ? `Consolidated live metrics, pipeline progress, and recent lead searches across every scope your account is authorized to access.${
                      runnableTargetScopes.length === 0
                        ? ' Your access is currently read-only — run and export actions are disabled.'
                        : ''
                    }`
                  : focusedScope.description ||
                    'Automatically discover matching organizations, evaluate them against qualification gates, enrich verified contacts, and export outreach-ready lists.'}
              </p>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center gap-2 shrink-0">
              <select
                aria-label="Filter home view by scope"
                value={focusedScope ? focusedScope.scopeId : 'ALL'}
                onChange={(e) => setViewScopeId(e.target.value)}
                className="h-9 px-3 text-xs font-medium bg-[#F9FAFB] border border-[#E5E7EB] rounded-md text-[#1A1A1A] w-full sm:w-56 focus:outline-none focus:border-[#5A189A]"
              >
                <option value="ALL">
                  All Permitted Scopes ({scopes.length})
                </option>
                {scopes.map((s) => (
                  <option key={s.scopeId} value={s.scopeId}>
                    {s.name} ({checkCanRun(s.scopeId) ? 'Full' : 'Read-Only'})
                  </option>
                ))}
              </select>

              {!isPipelineRunning && primaryResumableRun && onResumeRun && (
                <button
                  type="button"
                  disabled={Boolean(resumingRunId)}
                  onClick={() => onResumeRun(primaryResumableRun)}
                  title={`Resume paused run from saved checkpoint (${primaryResumableRun.processedCount}/${primaryResumableRun.totalCount || '?'})`}
                  className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 text-xs font-semibold bg-[#D97706] text-white rounded-md hover:bg-[#B45309] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  {resumingRunId === primaryResumableRun.runId ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RotateCcw className="w-3.5 h-3.5" />
                  )}
                  {resumingRunId === primaryResumableRun.runId
                    ? 'Resuming...'
                    : `Resume (${primaryResumableRun.processedCount}/${primaryResumableRun.totalCount || '?'})`}
                </button>
              )}

              {primaryRunnableScope && (
                <button
                  type="button"
                  disabled={isPipelineRunning || Boolean(resumingRunId)}
                  onClick={() => onRunScope(primaryRunnableScope)}
                  className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  <Play className="w-3.5 h-3.5" />
                  {isPipelineRunning
                    ? 'Running...'
                    : isConsolidated
                      ? `Run ${primaryRunnableScope.name.slice(0, 18)}${primaryRunnableScope.name.length > 18 ? '…' : ''}`
                      : 'Run Scope'}
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canDownload && onDownloadXlsx && scopedLeads.length > 0 && (
              <button
                type="button"
                disabled={downloadingExport}
                onClick={() => handleDirectDownload(scopedLeads, scopedContacts, targetScopes)}
                className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 text-xs font-medium border border-[#5A189A]/30 bg-[#5A189A]/[0.05] text-[#5A189A] rounded-md hover:bg-[#5A189A]/[0.1] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                {downloadingExport
                  ? 'Exporting...'
                  : isConsolidated
                    ? `Export All (${scopedLeads.length})`
                    : `Export (${scopedLeads.length})`}
              </button>
            )}

            <button
              type="button"
              onClick={() => onNavigate('contacts', scopeNavPatch)}
              className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 text-xs font-medium border border-[#E5E7EB] bg-white text-[#1A1A1A] rounded-md hover:bg-[#F5F6F8] transition-colors whitespace-nowrap shrink-0"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-[#5A189A]" />
              {canDownload ? 'Contacts & Export' : 'View Contacts'}
            </button>

            {focusedScope && (
              <button
                type="button"
                onClick={() => onNavigate('scope-detail', { scopeId: focusedScope.scopeId })}
                className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 text-xs font-medium border border-[#E5E7EB] bg-white text-[#1A1A1A] rounded-md hover:bg-[#F5F6F8] transition-colors whitespace-nowrap shrink-0"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 text-[#5C6470]" />
                {checkCanManage(focusedScope.scopeId) ? 'Configure' : 'View Details'}
              </button>
            )}

            {canCreateScope && (
              <button
                type="button"
                onClick={() => onNavigate('create-scope')}
                className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 text-xs font-medium border border-[#E5E7EB] bg-white text-[#1A1A1A] rounded-md hover:bg-[#F5F6F8] transition-colors whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                New Scope
              </button>
            )}
          </div>
        </div>

        {/* Access & Scope Summary Strip */}
        <div className="pt-3.5 border-t border-[#F0F1F4] grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
          {isConsolidated ? (
            <>
              <div className="space-y-0.5">
                <div className="font-medium text-[#5C6470]">Permitted Scope Access</div>
                <div className="text-[#1A1A1A] font-medium leading-snug">
                  {runnableTargetScopes.length} full/runnable · {scopes.length - runnableTargetScopes.length} read-only
                  {canDownload ? ' · Export enabled' : ' · View only (no download)'}
                </div>
              </div>
              <div className="space-y-0.5">
                <div className="font-medium text-[#5C6470]">Combined Sources &amp; Rules</div>
                <div className="text-[#1A1A1A] font-medium leading-snug font-mono tabular-nums">
                  {totalActiveSources} source{totalActiveSources === 1 ? '' : 's'} · {gateRules.length + exclusionRules.length} rules · {scopedMcpConnectors.length} MCP connector{scopedMcpConnectors.length === 1 ? '' : 's'}
                </div>
              </div>
              <div className="space-y-0.5">
                <div className="font-medium text-[#5C6470]">Quick Navigation</div>
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-medium">
                  <button
                    type="button"
                    onClick={() => onNavigate('scopes')}
                    className="text-[#5A189A] hover:underline"
                  >
                    Manage Scopes
                  </button>
                  <span className="text-[#D1D5DB]" aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() => onNavigate('audit-trail', scopeNavPatch)}
                    className="text-[#5A189A] hover:underline"
                  >
                    Audit Trail
                  </button>
                  {isAdmin && (
                    <>
                      <span className="text-[#D1D5DB]" aria-hidden="true">·</span>
                      <button
                        type="button"
                        onClick={() => onNavigate('admin-access')}
                        className="text-[#5A189A] hover:underline"
                      >
                        Team Access
                      </button>
                    </>
                  )}
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="space-y-0.5">
                <div className="font-medium text-[#5C6470]">Target Verticals</div>
                <div className="text-[#1A1A1A] font-medium leading-snug">
                  {focusedScope.targetDomain || 'General B2B Organizations'}
                </div>
              </div>
              <div className="space-y-0.5">
                <div className="font-medium text-[#5C6470]">Target Audience Categories</div>
                <div className="text-[#1A1A1A] font-medium leading-snug">
                  {focusedScope.targetAudiences && focusedScope.targetAudiences.length > 0
                    ? focusedScope.targetAudiences.join(' · ')
                    : 'Businesses (B2B Companies)'}
                </div>
              </div>
              <div className="space-y-0.5">
                <div className="font-medium text-[#5C6470]">Scope Pages</div>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono tabular-nums leading-snug">
                  <button
                    type="button"
                    onClick={() => onNavigate('sources', { scopeId: focusedScope.scopeId })}
                    className="text-[#5A189A] hover:underline font-medium"
                  >
                    {totalActiveSources} source{totalActiveSources === 1 ? '' : 's'}
                  </button>
                  <span className="text-[#D1D5DB]" aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() =>
                      onNavigate(
                        checkCanManage(focusedScope.scopeId) ? 'rules' : 'scope-detail',
                        { scopeId: focusedScope.scopeId },
                      )
                    }
                    className="text-[#5A189A] hover:underline font-medium"
                  >
                    {gateRules.length + exclusionRules.length} rules
                  </button>
                  <span className="text-[#D1D5DB]" aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() => onNavigate('mcp-connectors', { scopeId: focusedScope.scopeId })}
                    className="text-[#5A189A] hover:underline font-medium"
                  >
                    {scopedMcpConnectors.length} MCP connector{scopedMcpConnectors.length === 1 ? '' : 's'}
                  </button>
                  <span className="text-[#D1D5DB]" aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() => setViewScopeId('ALL')}
                    className="font-sans text-[#5C6470] hover:text-[#5A189A] underline"
                  >
                    All Scopes
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* 4 Consolidated Performance KPIs */}
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-4">
        <div className="bg-white border border-[#E5E7EB] rounded-lg p-4 sm:p-5 flex flex-col justify-between gap-2.5">
          <button type="button" onClick={() => onNavigate('scopes')} className="text-left group">
            <div className="flex items-center justify-between gap-1">
              <span className="text-xs font-medium text-[#5C6470]">
                {isConsolidated ? 'Accessible Scopes' : 'Selected Scope'}
              </span>
              <ArrowUpRight className="w-4 h-4 text-[#8A929E] group-hover:text-[#5A189A] transition-colors shrink-0" />
            </div>
            <div className="mt-1 text-2xl sm:text-3xl font-bold font-mono tabular-nums text-[#1A1A1A]">
              {targetScopes.length}
            </div>
          </button>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#5C6470] pt-2 border-t border-[#F0F1F4]">
            <button
              type="button"
              onClick={() => onNavigate('scopes', { status: 'active' })}
              className="text-[#16A34A] hover:underline font-medium tabular-nums"
            >
              {targetScopes.filter((s) => s.status === 'active').length} active
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() => onNavigate('scopes', { status: 'paused' })}
              className="hover:text-[#5A189A] font-medium tabular-nums"
            >
              {targetScopes.filter((s) => s.status === 'paused').length} paused
            </button>
          </div>
        </div>

        <div className="bg-white border border-[#E5E7EB] rounded-lg p-4 sm:p-5 flex flex-col justify-between gap-2.5">
          <button
            type="button"
            onClick={() => onNavigate('leads', { ...scopeNavPatch, tier: 'QUALIFIED' })}
            className="text-left group"
          >
            <div className="flex items-center justify-between gap-1">
              <span className="text-xs font-medium text-[#5C6470]">Qualified Leads</span>
              <ArrowUpRight className="w-4 h-4 text-[#8A929E] group-hover:text-[#5A189A] transition-colors shrink-0" />
            </div>
            <div className="mt-1 text-2xl sm:text-3xl font-bold font-mono tabular-nums text-[#16A34A]">
              {qualifiedLeads.length}
            </div>
          </button>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#5C6470] pt-2 border-t border-[#F0F1F4]">
            <button
              type="button"
              onClick={() => onNavigate('leads', scopeNavPatch)}
              className="hover:text-[#5A189A] font-medium tabular-nums"
            >
              {scopedLeads.length} total
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() =>
                onNavigate('gate-exceptions', { ...scopeNavPatch, tier: 'TIER_3_REVIEW' })
              }
              className="text-[#D97706] hover:underline font-medium tabular-nums"
            >
              {reviewLeads.length} review
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() =>
                onNavigate('gate-exceptions', { ...scopeNavPatch, tier: 'TIER_4_FAIL' })
              }
              className="text-[#5C6470] hover:underline font-medium tabular-nums"
            >
              {skippedLeads.length} skipped
            </button>
          </div>
        </div>

        <div className="bg-white border border-[#E5E7EB] rounded-lg p-4 sm:p-5 flex flex-col justify-between gap-2.5">
          <button
            type="button"
            onClick={() => onNavigate('contacts', scopeNavPatch)}
            className="text-left group"
          >
            <div className="flex items-center justify-between gap-1">
              <span className="text-xs font-medium text-[#5C6470]">Contacts Ready</span>
              <ArrowUpRight className="w-4 h-4 text-[#8A929E] group-hover:text-[#5A189A] transition-colors shrink-0" />
            </div>
            <div className="mt-1 text-2xl sm:text-3xl font-bold font-mono tabular-nums text-[#1A1A1A]">
              {scopedContacts.length}
            </div>
          </button>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#5C6470] pt-2 border-t border-[#F0F1F4]">
            <button
              type="button"
              onClick={() => onNavigate('contacts', { ...scopeNavPatch, status: 'verified' })}
              className="text-[#16A34A] hover:underline font-medium tabular-nums"
            >
              {verifiedContacts.length} verified emails
            </button>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{contactsWithPhone.length} with phone</span>
          </div>
        </div>

        <div className="bg-white border border-[#E5E7EB] rounded-lg p-4 sm:p-5 flex flex-col justify-between gap-2.5">
          <button
            type="button"
            onClick={() => onNavigate('audit-trail', scopeNavPatch)}
            className="text-left group"
          >
            <div className="flex items-center justify-between gap-1">
              <span className="text-xs font-medium text-[#5C6470]">Lead Searches</span>
              <ArrowUpRight className="w-4 h-4 text-[#8A929E] group-hover:text-[#5A189A] transition-colors shrink-0" />
            </div>
            <div className="mt-1 text-2xl sm:text-3xl font-bold font-mono tabular-nums text-[#1A1A1A]">
              {scopedRuns.length}
            </div>
          </button>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#5C6470] pt-2 border-t border-[#F0F1F4]">
            <button
              type="button"
              onClick={() => onNavigate('audit-trail', { ...scopeNavPatch, outcome: 'WORKED' })}
              className="text-[#16A34A] hover:underline font-medium tabular-nums"
            >
              {completedRuns.length} completed
            </button>
          </div>
        </div>
      </div>

      {/* Consolidated All Accessible Scopes Matrix — Strictly Gated by Access Rights */}
      <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 sm:py-4 border-b border-[#E5E7EB] flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-sm sm:text-base font-semibold text-[#1A1A1A]">
              Consolidated Scopes Overview ({scopes.length})
            </h2>
            <p className="text-xs text-[#5C6470]">
              Click any scope to filter Home metrics, inspect leads, or run authorized scopes.
            </p>
          </div>
          <div className="flex items-center gap-3 text-xs shrink-0">
            {focusedScope && (
              <button
                type="button"
                onClick={() => setViewScopeId('ALL')}
                className="font-medium text-[#5C6470] hover:text-[#1A1A1A] underline"
              >
                Show Consolidated All
              </button>
            )}
            <button
              type="button"
              onClick={() => onNavigate('scopes')}
              className="font-medium text-[#5A189A] hover:underline whitespace-nowrap"
            >
              All Scopes Directory
            </button>
          </div>
        </div>

        {/* Desktop Table */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E5E7EB] bg-[#F9FAFB] text-xs font-medium text-[#5C6470]">
                <th className="py-2.5 px-5">Target Scope</th>
                <th className="py-2.5 px-3">Access Rights</th>
                <th className="py-2.5 px-3">Status</th>
                <th className="py-2.5 px-3 text-right">All Leads</th>
                <th className="py-2.5 px-3 text-right">Qualified</th>
                <th className="py-2.5 px-3 text-right">Contacts</th>
                <th className="py-2.5 px-3">Last Search</th>
                <th className="py-2.5 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F0F1F4] text-sm">
              {scopes.map((scope) => {
                const sLeads = permittedLeads.filter((l) => l.scopeId === scope.scopeId);
                const sQual = sLeads.filter(
                  (l) =>
                    l.qualificationTier === 'TIER_1_CLEAN' ||
                    l.qualificationTier === 'TIER_2_OVERCAP',
                ).length;
                const sContactsList = permittedContacts.filter((c) => c.scopeId === scope.scopeId);
                const latestRun = permittedRuns.find((r) => r.scopeId === scope.scopeId);
                const isFocusedRow = focusedScope?.scopeId === scope.scopeId;
                const rowCanRun = checkCanRun(scope.scopeId);
                const rowCanManage = checkCanManage(scope.scopeId);

                return (
                  <tr
                    key={scope.scopeId}
                    className={`align-middle transition-colors ${
                      isFocusedRow ? 'bg-[#5A189A]/[0.05]' : 'hover:bg-[#F9FAFB]'
                    }`}
                  >
                    <td className="py-3 px-5">
                      <button
                        type="button"
                        onClick={() =>
                          setViewScopeId((prev) =>
                            prev === scope.scopeId ? 'ALL' : scope.scopeId,
                          )
                        }
                        className="text-left group max-w-[260px]"
                      >
                        <div className="font-semibold text-[#1A1A1A] group-hover:text-[#5A189A] transition-colors flex items-center gap-2 min-w-0">
                          <span className="truncate">{scope.name}</span>
                          {isFocusedRow && (
                            <span className="text-[11px] font-medium text-[#5A189A] shrink-0">
                              · Filtered
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-[#5C6470] truncate">{scope.targetDomain}</div>
                      </button>
                    </td>
                    <td className="py-3 px-3 text-xs">
                      <span
                        className={`font-medium ${
                          rowCanManage || rowCanRun ? 'text-[#16A34A]' : 'text-[#5C6470]'
                        }`}
                      >
                        {rowCanManage
                          ? 'Full Access'
                          : rowCanRun
                            ? 'Run & View'
                            : 'Read-Only'}
                      </span>
                    </td>
                    <td className="py-3 px-3 text-xs font-medium">
                      <span
                        className={
                          scope.status === 'active'
                            ? 'text-[#16A34A]'
                            : scope.status === 'paused'
                              ? 'text-[#D97706]'
                              : 'text-[#5C6470]'
                        }
                      >
                        {scope.status.charAt(0).toUpperCase() + scope.status.slice(1)}
                      </span>
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums">
                      <button
                        type="button"
                        onClick={() => onNavigate('leads', { scopeId: scope.scopeId })}
                        className="hover:text-[#5A189A] hover:underline"
                      >
                        {sLeads.length}
                      </button>
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-[#16A34A]">
                      <button
                        type="button"
                        onClick={() =>
                          onNavigate('leads', { scopeId: scope.scopeId, tier: 'QUALIFIED' })
                        }
                        className="hover:underline"
                      >
                        {sQual}
                      </button>
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-[#5A189A]">
                      <button
                        type="button"
                        onClick={() => onNavigate('contacts', { scopeId: scope.scopeId })}
                        className="hover:underline"
                      >
                        {sContactsList.length}
                      </button>
                    </td>
                    <td className="py-3 px-3 text-xs font-mono text-[#5C6470]">
                      {latestRun ? (
                        <button
                          type="button"
                          onClick={() =>
                            onNavigate('audit-trail', {
                              scopeId: scope.scopeId,
                              runId: latestRun.runId,
                            })
                          }
                          className="hover:text-[#5A189A] hover:underline"
                        >
                          {formatShortDateTime(latestRun.createdAt)}
                        </button>
                      ) : (
                        'Not run yet'
                      )}
                    </td>
                    <td className="py-3 px-5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-2.5">
                        <button
                          type="button"
                          onClick={() => onNavigate('scope-detail', { scopeId: scope.scopeId })}
                          className="text-xs font-medium text-[#5C6470] hover:text-[#1A1A1A]"
                        >
                          {rowCanManage ? 'Configure' : 'View'}
                        </button>
                        {canDownload && onDownloadXlsx && sLeads.length > 0 && (
                          <button
                            type="button"
                            disabled={downloadingExport}
                            onClick={() => handleDirectDownload(sLeads, sContactsList, [scope])}
                            className="text-xs font-medium text-[#5A189A] hover:underline disabled:opacity-50"
                          >
                            Export
                          </button>
                        )}
                        {rowCanRun && (
                          <button
                            type="button"
                            disabled={isPipelineRunning}
                            onClick={() => onRunScope(scope)}
                            className="inline-flex items-center justify-center h-7 px-3 text-xs font-medium bg-[#5A189A] text-white rounded hover:bg-[#431074] disabled:opacity-50 transition-colors"
                          >
                            Run
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Mobile Cards */}
        <div className="md:hidden divide-y divide-[#F0F1F4]">
          {scopes.map((scope) => {
            const sLeads = permittedLeads.filter((l) => l.scopeId === scope.scopeId);
            const sQual = sLeads.filter(
              (l) =>
                l.qualificationTier === 'TIER_1_CLEAN' ||
                l.qualificationTier === 'TIER_2_OVERCAP',
            ).length;
            const sContactsCount = permittedContacts.filter((c) => c.scopeId === scope.scopeId).length;
            const rowCanRun = checkCanRun(scope.scopeId);
            const rowCanManage = checkCanManage(scope.scopeId);
            return (
              <div key={scope.scopeId} className="p-4 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setViewScopeId((prev) => (prev === scope.scopeId ? 'ALL' : scope.scopeId))
                    }
                    className="text-left min-w-0"
                  >
                    <div className="font-semibold text-sm text-[#1A1A1A]">{scope.name}</div>
                    <div className="text-xs text-[#5C6470] truncate">{scope.targetDomain}</div>
                  </button>
                  <span className="text-xs font-medium text-[#5C6470] shrink-0">
                    {rowCanManage ? 'Full' : rowCanRun ? 'Run' : 'Read-Only'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-xs font-mono tabular-nums text-[#5C6470]">
                  <span>
                    {sLeads.length} leads · {sQual} qualified · {sContactsCount} contacts
                  </span>
                  <div className="flex items-center gap-2 font-sans">
                    <button
                      type="button"
                      onClick={() => onNavigate('scope-detail', { scopeId: scope.scopeId })}
                      className="text-xs font-medium text-[#5C6470] hover:text-[#1A1A1A]"
                    >
                      {rowCanManage ? 'Configure' : 'View'}
                    </button>
                    {rowCanRun && (
                      <button
                        type="button"
                        disabled={isPipelineRunning}
                        onClick={() => onRunScope(scope)}
                        className="px-3 py-1.5 text-xs font-medium bg-[#5A189A] text-white rounded-md disabled:opacity-50"
                      >
                        Run
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Consolidated / Focused Pipeline Lifecycle Stage */}
      <section className="bg-white border border-[#E5E7EB] rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E5E7EB] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-[#1A1A1A]">
              {isConsolidated ? 'Consolidated Pipeline Lifecycle' : 'Scope Lifecycle Stage'}
            </h2>
            <p className="text-xs text-[#5C6470] mt-0.5">
              {isConsolidated ? (
                <>
                  Combined pipeline progress across <strong className="text-[#1A1A1A]">{targetScopes.length}</strong> accessible scope{targetScopes.length === 1 ? '' : 's'}.
                </>
              ) : (
                <>
                  Live pipeline progress for <strong className="text-[#1A1A1A]">{focusedScope.name}</strong> — open any stage page directly to inspect or configure.
                </>
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('sources', scopeNavPatch)}
              className="font-medium text-[#5A189A] hover:underline whitespace-nowrap"
            >
              Sources
            </button>
            <span className="text-[#D1D5DB]" aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() =>
                onNavigate(manageableTargetScopes.length > 0 ? 'rules' : 'scope-detail', scopeNavPatch)
              }
              className="font-medium text-[#5A189A] hover:underline whitespace-nowrap"
            >
              Qualification Rules
            </button>
            <span className="text-[#D1D5DB]" aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() => onNavigate('gate-exceptions', scopeNavPatch)}
              className="font-medium text-[#5A189A] hover:underline whitespace-nowrap"
            >
              Needs Review
            </button>
            <span className="text-[#D1D5DB]" aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() => onNavigate('mcp-connectors', scopeNavPatch)}
              className="font-medium text-[#5A189A] hover:underline whitespace-nowrap"
            >
              MCP Connectors
            </button>
          </div>
        </div>

        {/* 5-Stage Lifecycle Rail */}
        <div className="grid grid-cols-1 md:grid-cols-5 divide-y md:divide-y-0 md:divide-x divide-[#E5E7EB]">
          <button
            type="button"
            onClick={() => onNavigate('sources', scopeNavPatch)}
            className="p-4 text-left hover:bg-[#F9FAFB] transition-colors flex flex-col justify-between gap-3 group"
          >
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-mono font-semibold text-[#5A189A]">01. Source</span>
                <ArrowUpRight className="w-3.5 h-3.5 text-[#8A929E] group-hover:text-[#5A189A] transition-colors" />
              </div>
              <div className="text-sm font-semibold text-[#1A1A1A] group-hover:text-[#5A189A] transition-colors">
                Discover Leads
              </div>
              <p className="text-xs text-[#5C6470] leading-relaxed">
                {totalActiveSources} active source{totalActiveSources === 1 ? '' : 's'} ({enabledBuiltins.length} built-in, {scopedCustomSources.length} custom).
              </p>
            </div>
            <div className="pt-2 border-t border-[#F0F1F4] flex items-center justify-between text-xs font-mono tabular-nums">
              <span className="text-[#5C6470]">Discovered</span>
              <span className="font-semibold text-[#1A1A1A]">{scopedLeads.length}</span>
            </div>
          </button>

          <button
            type="button"
            onClick={() =>
              onNavigate(runnableTargetScopes.length > 0 ? 'console' : 'audit-trail', scopeNavPatch)
            }
            className="p-4 text-left hover:bg-[#F9FAFB] transition-colors flex flex-col justify-between gap-3 group"
          >
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-mono font-semibold text-[#5A189A]">02. Inspect</span>
                <ArrowUpRight className="w-3.5 h-3.5 text-[#8A929E] group-hover:text-[#5A189A] transition-colors" />
              </div>
              <div className="text-sm font-semibold text-[#1A1A1A] group-hover:text-[#5A189A] transition-colors">
                Crawl &amp; Verify MX
              </div>
              <p className="text-xs text-[#5C6470] leading-relaxed">
                Open {runnableTargetScopes.length > 0 ? 'Find Leads console' : 'Run History'} to inspect website crawls.
              </p>
            </div>
            <div className="pt-2 border-t border-[#F0F1F4] flex items-center justify-between text-xs font-mono tabular-nums">
              <span className="text-[#5C6470]">Verified sites</span>
              <span className="font-semibold text-[#1A1A1A]">{crawledLeads.length}</span>
            </div>
          </button>

          <button
            type="button"
            onClick={() =>
              onNavigate(manageableTargetScopes.length > 0 ? 'rules' : 'scope-detail', scopeNavPatch)
            }
            className="p-4 text-left hover:bg-[#F9FAFB] transition-colors flex flex-col justify-between gap-3 group"
          >
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-mono font-semibold text-[#5A189A]">03. Qualify</span>
                <ArrowUpRight className="w-3.5 h-3.5 text-[#8A929E] group-hover:text-[#5A189A] transition-colors" />
              </div>
              <div className="text-sm font-semibold text-[#1A1A1A] group-hover:text-[#5A189A] transition-colors">
                Gates &amp; Rules
              </div>
              <p className="text-xs text-[#5C6470] leading-relaxed">
                {scopedRules.length} active rule{scopedRules.length === 1 ? '' : 's'} — open {manageableTargetScopes.length > 0 ? 'Qualification Rules' : 'Scope Overview'} to review.
              </p>
            </div>
            <div className="pt-2 border-t border-[#F0F1F4] flex items-center justify-between text-xs font-mono tabular-nums">
              <span className="text-[#16A34A]">Qualified</span>
              <span className="font-semibold text-[#16A34A]">{qualifiedLeads.length}</span>
            </div>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('mcp-connectors', scopeNavPatch)}
            className="p-4 text-left hover:bg-[#F9FAFB] transition-colors flex flex-col justify-between gap-3 group"
          >
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-mono font-semibold text-[#5A189A]">04. Enrich</span>
                <ArrowUpRight className="w-3.5 h-3.5 text-[#8A929E] group-hover:text-[#5A189A] transition-colors" />
              </div>
              <div className="text-sm font-semibold text-[#1A1A1A] group-hover:text-[#5A189A] transition-colors">
                Contacts &amp; MCP
              </div>
              <p className="text-xs text-[#5C6470] leading-relaxed">
                {scopedMcpConnectors.length} applicable MCP connector{scopedMcpConnectors.length === 1 ? '' : 's'} across {targetScopes.length} scope{targetScopes.length === 1 ? '' : 's'}.
              </p>
            </div>
            <div className="pt-2 border-t border-[#F0F1F4] flex items-center justify-between text-xs font-mono tabular-nums">
              <span className="text-[#5C6470]">Enriched</span>
              <span className="font-semibold text-[#1A1A1A]">{enrichedLeads.length}</span>
            </div>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('contacts', scopeNavPatch)}
            className="p-4 text-left hover:bg-[#F9FAFB] transition-colors flex flex-col justify-between gap-3 group"
          >
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-mono font-semibold text-[#5A189A]">05. Convert</span>
                <ArrowUpRight className="w-3.5 h-3.5 text-[#8A929E] group-hover:text-[#5A189A] transition-colors" />
              </div>
              <div className="text-sm font-semibold text-[#1A1A1A] group-hover:text-[#5A189A] transition-colors">
                {canDownload ? 'Outreach & Export' : 'Contacts Directory'}
              </div>
              <p className="text-xs text-[#5C6470] leading-relaxed">
                {canDownload
                  ? 'Open Contacts & Export to download Excel lists or track CRM handoff.'
                  : 'Open Contacts Directory to inspect verified contacts.'}
              </p>
            </div>
            <div className="pt-2 border-t border-[#F0F1F4] flex items-center justify-between text-xs font-mono tabular-nums">
              <span className="text-[#5A189A]">Contacts ready</span>
              <span className="font-semibold text-[#5A189A]">{scopedContacts.length}</span>
            </div>
          </button>
        </div>

        {/* Lead Lifecycle Distribution Strip */}
        <div className="px-5 py-3.5 border-t border-[#E5E7EB] bg-[#F9FAFB] space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-[#1A1A1A]">
              Lead Lifecycle Distribution ({scopedLeads.length} leads)
            </span>
            <button
              type="button"
              onClick={() => onNavigate('leads', scopeNavPatch)}
              className="inline-flex items-center gap-1 font-medium text-[#5A189A] hover:underline"
            >
              Open All Leads
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-9 gap-2">
            {LEAD_LIFECYCLE_STAGES.map((stage) => (
              <button
                key={stage.stage}
                type="button"
                onClick={() =>
                  onNavigate('leads', { ...scopeNavPatch, status: stage.stage })
                }
                className="p-2 bg-white border border-[#E5E7EB] rounded-md text-left hover:border-[#5A189A]/50 transition-colors"
              >
                <div className="text-[11px] text-[#5C6470] truncate">{stage.label}</div>
                <div className="text-sm font-bold font-mono tabular-nums text-[#1A1A1A] mt-0.5">
                  {lifecycleCounts[stage.stage] || 0}
                </div>
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Bottom Split: Recent Lead Searches & Access-Gated Quick Shortcuts */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white border border-[#E5E7EB] rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-[#E5E7EB] flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-[#1A1A1A]">Recent Lead Searches</h2>
              <p className="text-xs text-[#5C6470]">
                {isConsolidated
                  ? `Latest pipeline runs across all ${scopes.length} permitted scopes`
                  : `Scope: ${focusedScope.name}`}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('audit-trail', scopeNavPatch)}
              className="text-xs font-medium text-[#5A189A] hover:underline whitespace-nowrap"
            >
              View Full History
            </button>
          </div>
          {scopedRuns.length === 0 ? (
            <div className="p-8 text-center space-y-3">
              <p className="text-sm text-[#5C6470]">
                No lead searches run yet {isConsolidated ? 'for your accessible scopes' : `for ${focusedScope.name}`}.
              </p>
              {primaryRunnableScope && (
                <button
                  type="button"
                  onClick={() => onRunScope(primaryRunnableScope)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074]"
                >
                  <Play className="w-3.5 h-3.5" />
                  Start First Search
                </button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-[#F0F1F4]">
              {scopedRuns.slice(0, 6).map((run) => (
                <button
                  key={run.runId}
                  type="button"
                  onClick={() =>
                    onNavigate('leads', { scopeId: run.scopeId, runId: run.runId })
                  }
                  className="w-full text-left px-5 py-3.5 hover:bg-[#F9FAFB] transition-colors flex flex-wrap items-center justify-between gap-2"
                >
                  <div>
                    <div className="text-sm font-medium text-[#1A1A1A]">{run.scopeName}</div>
                    <div className="text-xs text-[#5C6470] font-mono tabular-nums mt-0.5">
                      {formatShortDateTime(run.createdAt)} · {run.discoveredCount} found ·{' '}
                      {run.tier1Count + run.tier2Count} qualified · {run.contactsFoundCount} contacts
                    </div>
                  </div>
                  <span
                    className={`text-xs font-medium ${
                      run.status === 'completed'
                        ? 'text-[#16A34A]'
                        : run.status === 'running'
                          ? 'text-[#5A189A]'
                          : 'text-[#DC2626]'
                    }`}
                  >
                    {run.status === 'completed'
                      ? 'Completed'
                      : run.status === 'running'
                        ? 'Running'
                        : 'Stopped'}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white border border-[#E5E7EB] rounded-lg p-5 flex flex-col justify-between gap-4">
          <div className="space-y-3">
            <h2 className="text-base font-semibold text-[#1A1A1A]">Quick Actions</h2>
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => onNavigate('leads', { ...scopeNavPatch, tier: 'QUALIFIED' })}
                className="w-full text-left px-3.5 py-2.5 rounded-md border border-[#E5E7EB] hover:bg-[#F9FAFB] flex items-center justify-between text-xs font-medium text-[#1A1A1A]"
              >
                <span>View Qualified Leads ({qualifiedLeads.length})</span>
                <ArrowRight className="w-3.5 h-3.5 text-[#5A189A]" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('contacts', scopeNavPatch)}
                className="w-full text-left px-3.5 py-2.5 rounded-md border border-[#E5E7EB] hover:bg-[#F9FAFB] flex items-center justify-between text-xs font-medium text-[#1A1A1A]"
              >
                <span>
                  {canDownload
                    ? `Download Contacts to Excel (${scopedContacts.length})`
                    : `View Contacts Directory (${scopedContacts.length})`}
                </span>
                <ArrowRight className="w-3.5 h-3.5 text-[#5A189A]" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('mcp-connectors', scopeNavPatch)}
                className="w-full text-left px-3.5 py-2.5 rounded-md border border-[#E5E7EB] hover:bg-[#F9FAFB] flex items-center justify-between text-xs font-medium text-[#1A1A1A]"
              >
                <span>MCP Connectors ({scopedMcpConnectors.length} active)</span>
                <ArrowRight className="w-3.5 h-3.5 text-[#5A189A]" />
              </button>
              {manageableTargetScopes.length > 0 && (
                <button
                  type="button"
                  onClick={() => onNavigate('sources', scopeNavPatch)}
                  className="w-full text-left px-3.5 py-2.5 rounded-md border border-[#E5E7EB] hover:bg-[#F9FAFB] flex items-center justify-between text-xs font-medium text-[#1A1A1A]"
                >
                  <span>Add a Website URL as Lead Source</span>
                  <ArrowRight className="w-3.5 h-3.5 text-[#5A189A]" />
                </button>
              )}
              {runnableTargetScopes.length > 0 && (
                <button
                  type="button"
                  onClick={() => onNavigate('console', scopeNavPatch)}
                  className="w-full text-left px-3.5 py-2.5 rounded-md border border-[#E5E7EB] hover:bg-[#F9FAFB] flex items-center justify-between text-xs font-medium text-[#1A1A1A]"
                >
                  <span>Check Specific Company Websites</span>
                  <ArrowRight className="w-3.5 h-3.5 text-[#5A189A]" />
                </button>
              )}
            </div>
          </div>

          {isAdmin && (
            <button
              type="button"
              onClick={() => onNavigate('admin-access')}
              className="w-full py-2 px-3 text-xs font-medium border border-[#E5E7EB] rounded-md text-[#5C6470] hover:text-[#1A1A1A] hover:bg-[#F5F6F8] transition-colors"
            >
              Manage Team Access
            </button>
          )}
        </div>
      </div>

      {/* Business Remarks & Suggest Scope Modifications Panel */}
      {effectiveRemarkScope && (
        <section className="bg-white border border-[#E5E7EB] rounded-lg p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <MessageSquarePlus className="w-4 h-4 text-[#5A189A]" />
                <h2 className="text-base font-semibold text-[#1A1A1A]">
                  Business Remarks — Suggest &amp; Modify Scope
                </h2>
              </div>
              <p className="text-xs text-[#5C6470] max-w-3xl leading-relaxed">
                Write adjustments in plain business language — we will draft exact changes for you to review before updating{' '}
                <strong className="text-[#1A1A1A]">{effectiveRemarkScope.name}</strong>.
              </p>
            </div>
            {isConsolidated && scopes.length > 1 && (
              <select
                aria-label="Choose target scope for business remarks"
                value={effectiveRemarkScope.scopeId}
                onChange={(e) => setRemarkTargetScopeId(e.target.value)}
                className="px-3 py-1.5 text-xs font-medium bg-[#F9FAFB] border border-[#E5E7EB] rounded-md text-[#1A1A1A] shrink-0"
              >
                {scopes.map((s) => (
                  <option key={s.scopeId} value={s.scopeId}>
                    Remark Target: {s.name}
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* Quick Suggestion Starters */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-[#5C6470]">Quick prompts:</span>
            {REMARK_STARTERS.map((starter) => (
              <button
                key={starter}
                type="button"
                onClick={() =>
                  setRemarksText((prev) =>
                    prev.trim() ? `${prev.trim()} ${starter}` : starter,
                  )
                }
                className="px-2.5 py-1 text-xs text-[#4B5563] bg-[#F9FAFB] border border-[#E5E7EB] rounded-md hover:border-[#5A189A]/40 hover:text-[#1A1A1A] transition-colors text-left"
              >
                + {starter.slice(0, 52)}
                {starter.length > 52 ? '…' : ''}
              </button>
            ))}
          </div>

          <div className="space-y-2.5">
            <textarea
              rows={3}
              value={remarksText}
              onChange={(e) => {
                setRemarksText(e.target.value);
                if (remarksError) setRemarksError('');
              }}
              placeholder={`Example: "Include mid-market healthcare and SaaS companies in Mumbai and Bengaluru, exclude solo freelancers, focus on Marketing Directors and Founders, and aim for 80 verified emails per day."`}
              className="w-full px-3.5 py-2.5 text-sm border border-[#D1D5DB] rounded-md focus:outline-none focus:border-[#5A189A] resize-y"
            />

            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs text-[#5C6470]">
                {canManageRemarkScope
                  ? 'You can preview all changes and apply them directly to this scope in one click.'
                  : 'You have read-only rights on this scope — preview recommended changes and copy them to share with an admin.'}
              </span>
              <div className="flex items-center gap-2">
                {remarksText.trim() && (
                  <button
                    type="button"
                    onClick={() => {
                      setRemarksText('');
                      setProposedPlan(null);
                      setRemarksError('');
                    }}
                    className="px-3 py-2 text-xs font-medium text-[#5C6470] hover:text-[#1A1A1A] whitespace-nowrap"
                  >
                    Clear
                  </button>
                )}
                <button
                  type="button"
                  disabled={generatingPlan || remarksText.trim().length < 6}
                  onClick={handlePreviewRemarksChanges}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  {generatingPlan ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Drafting Scope Changes...
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-3.5 h-3.5" />
                      Preview Proposed Changes
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>

          {remarksError && (
            <div className="p-3 text-xs text-[#DC2626] bg-[#FEF2F2] border border-[#FECACA] rounded-md">
              {remarksError}
            </div>
          )}

          {remarksSuccess && (
            <div className="p-3 text-xs text-[#16A34A] bg-emerald-50 border border-emerald-200 rounded-md flex items-center justify-between gap-2">
              <span>{remarksSuccess}</span>
              <button
                type="button"
                onClick={() => setRemarksSuccess('')}
                className="text-emerald-700 hover:text-emerald-900"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Proposed Scope Changes Preview & Apply Box */}
          {proposedPlan && (
            <div className="border border-[#5A189A]/35 bg-[#F9FAFB] rounded-lg p-4 sm:p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="text-xs font-semibold text-[#5A189A]">
                    Proposed Scope Modification Plan
                  </div>
                  <p className="text-sm font-medium text-[#1A1A1A] leading-snug">
                    {proposedPlan.changeSummary}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setProposedPlan(null)}
                  className="text-xs text-[#5C6470] hover:text-[#1A1A1A]"
                >
                  Dismiss
                </button>
              </div>

              {!hasPlanChanges ? (
                <p className="text-xs text-[#5C6470]">
                  No structural changes were needed for this remark. Try specifying a target industry, audience role, daily email goal, source directory, or gate condition to modify.
                </p>
              ) : (
                <div className="space-y-3 text-xs">
                  {Object.keys(proposedPlan.scopeFieldUpdates || {}).length > 0 && (
                    <div className="bg-white border border-[#E5E7EB] rounded-md p-3.5 space-y-2">
                      <div className="font-semibold text-[#1A1A1A]">
                        Scope Target &amp; Capacity Updates
                      </div>
                      {proposedPlan.scopeFieldUpdates.description && (
                        <div>
                          <span className="text-[#5C6470] font-medium">New Business Brief: </span>
                          <span className="text-[#1A1A1A]">
                            {proposedPlan.scopeFieldUpdates.description}
                          </span>
                        </div>
                      )}
                      {proposedPlan.scopeFieldUpdates.targetDomain && (
                        <div>
                          <span className="text-[#5C6470] font-medium">Target Verticals: </span>
                          <span className="text-[#1A1A1A]">
                            {proposedPlan.scopeFieldUpdates.targetDomain}
                          </span>
                        </div>
                      )}
                      {proposedPlan.scopeFieldUpdates.targetAudiences && (
                        <div>
                          <span className="text-[#5C6470] font-medium">Target Audiences: </span>
                          <span className="text-[#1A1A1A]">
                            {proposedPlan.scopeFieldUpdates.targetAudiences.join(' · ')}
                          </span>
                        </div>
                      )}
                      {proposedPlan.scopeFieldUpdates.dailyEmailTarget && (
                        <div className="font-mono tabular-nums">
                          <span className="text-[#5C6470] font-sans font-medium">Daily Email Goal: </span>
                          <span className="text-[#16A34A] font-semibold">
                            {effectiveRemarkScope.dailyEmailTarget || 50}/day → {proposedPlan.scopeFieldUpdates.dailyEmailTarget}/day
                          </span>
                        </div>
                      )}
                      {proposedPlan.scopeFieldUpdates.maxLeadsPerRun && (
                        <div className="font-mono tabular-nums">
                          <span className="text-[#5C6470] font-sans font-medium">Batch Size: </span>
                          <span className="text-[#1A1A1A]">
                            {effectiveRemarkScope.maxLeadsPerRun || 100} → {proposedPlan.scopeFieldUpdates.maxLeadsPerRun} leads/run
                          </span>
                        </div>
                      )}
                      {proposedPlan.scopeFieldUpdates.evaluatorPromptContext && (
                        <div>
                          <span className="text-[#5C6470] font-medium">Updated AI Qualification Guidance: </span>
                          <span className="text-[#1A1A1A]">
                            {proposedPlan.scopeFieldUpdates.evaluatorPromptContext}
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  {(proposedPlan.customSourcesToAdd.length > 0 ||
                    proposedPlan.customSourceUrlsToRemove.length > 0 ||
                    (proposedPlan.scopeFieldUpdates.enabledSources &&
                      proposedPlan.scopeFieldUpdates.enabledSources.length > 0)) && (
                    <div className="bg-white border border-[#E5E7EB] rounded-md p-3.5 space-y-2">
                      <div className="font-semibold text-[#1A1A1A]">
                        Harvesting Source Updates
                      </div>
                      {proposedPlan.scopeFieldUpdates.enabledSources &&
                        proposedPlan.scopeFieldUpdates.enabledSources.length > 0 && (
                          <div className="text-[#1A1A1A]">
                            <span className="font-semibold text-[#5A189A]">~ Built-in Catalogues:</span>{' '}
                            {proposedPlan.scopeFieldUpdates.enabledSources
                              .map(
                                (id) =>
                                  BUILTIN_DISCOVERY_SOURCES.find((b) => b.id === id)?.name || id,
                              )
                              .join(', ')}
                          </div>
                        )}
                      {proposedPlan.customSourcesToAdd.map((src) => (
                        <div key={src.endpointUrl} className="text-[#1A1A1A]">
                          <span className="font-semibold text-[#16A34A]">+ Add</span>{' '}
                          <strong>{src.name}</strong>{' '}
                          <span className="font-mono text-[#5C6470] break-all">
                            ({src.endpointUrl})
                          </span>
                          {src.verifiedNote && (
                            <span className="text-[#16A34A]"> · {src.verifiedNote}</span>
                          )}
                        </div>
                      ))}
                      {proposedPlan.customSourceUrlsToRemove.map((rem) => (
                        <div key={rem.endpointUrl} className="text-[#DC2626]">
                          <span className="font-semibold">- Remove</span> {rem.name} ({rem.reason})
                        </div>
                      ))}
                    </div>
                  )}

                  {(proposedPlan.rulesToAdd.length > 0 || proposedPlan.rulesToUpdate.length > 0) && (
                    <div className="bg-white border border-[#E5E7EB] rounded-md p-3.5 space-y-2">
                      <div className="font-semibold text-[#1A1A1A]">
                        Qualification Gate &amp; Rule Updates
                      </div>
                      {proposedPlan.rulesToAdd.map((r) => (
                        <div key={`${r.category}-${r.code}`} className="text-[#1A1A1A]">
                          <span className="font-semibold text-[#16A34A]">+ Add {r.category}</span>{' '}
                          <span className="font-mono font-semibold">{r.code}</span> {r.name}
                          {r.description ? (
                            <span className="text-[#5C6470]"> — {r.description}</span>
                          ) : null}
                        </div>
                      ))}
                      {proposedPlan.rulesToUpdate.map((ru) => (
                        <div key={ru.code} className="text-[#1A1A1A]">
                          <span className="font-semibold text-[#5A189A]">~ Update</span>{' '}
                          <span className="font-mono font-semibold">{ru.code}</span>
                          {ru.newCategory ? ` → move to ${ru.newCategory}` : ''}
                          {ru.enabled === false ? ' → disable' : ''}
                          {ru.name ? ` · ${ru.name}` : ''} —{' '}
                          <span className="text-[#5C6470]">{ru.reason}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-[#E5E7EB]">
                <button
                  type="button"
                  onClick={() => setProposedPlan(null)}
                  className="px-3.5 py-2 text-xs font-medium border border-[#E5E7EB] bg-white text-[#1A1A1A] rounded-md hover:bg-[#F5F6F8] whitespace-nowrap"
                >
                  Cancel
                </button>
                {canManageRemarkScope && onApplyScopeRemarksPlan && hasPlanChanges ? (
                  <button
                    type="button"
                    disabled={applyingPlan}
                    onClick={handleApplyProposedPlan}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-50 whitespace-nowrap"
                  >
                    {applyingPlan ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Applying Changes...
                      </>
                    ) : (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        Apply Changes to Scope
                      </>
                    )}
                  </button>
                ) : (
                  hasPlanChanges && (
                    <button
                      type="button"
                      onClick={handleCopyProposal}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#1A1A1A] text-white rounded-md hover:bg-[#374151] whitespace-nowrap"
                    >
                      {copiedProposal ? (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          Copied Proposal
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          Copy Proposal for Admin
                        </>
                      )}
                    </button>
                  )
                )}
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
