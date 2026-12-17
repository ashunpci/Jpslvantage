import {
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Loader2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatShortDateTime } from '../lib/firestoreStore.ts';
import { apiFetchJson } from '../lib/safeJson.ts';
import { ALL_BUILTIN_SOURCE_IDS, BUILTIN_DISCOVERY_SOURCES } from '../shared/catalog.ts';
import {
  computeBulkDeleteSummary,
  selectLeadsForScopeRun,
} from '../shared/leadOperations.ts';
import {
  allocateUniqueRuleCode,
  evaluateScopeQualityDeterministic,
  findMatchingRuleForUpdate,
  normalizeSourceUrlKey,
} from '../shared/scopeQuality.ts';
import type {
  AiEvaluationMode,
  AiScopeBlueprint,
  CustomAccessPattern,
  CustomSourceRecord,
  DailyConfigRecord,
  GateRuleCategory,
  GateRuleRecord,
  HarvestScopeRecord,
  LeadMasterRecord,
  ModelPolicyConfig,
  NavTab,
  PipelineRunRecord,
  ScopeImprovementPlan,
  ScopeQualityAuditReport,
  ScopeQualityAutoFixPatch,
  ScopeStatus,
  UrlFilterState,
} from '../shared/types.ts';
import { CompetitorsInput } from './CompetitorsInput.tsx';
import { ScopeQualityPanel } from './ScopeQualityPanel.tsx';
import { TargetAudienceMultiSelect } from './TargetAudienceMultiSelect.tsx';

interface DraftSuggestedSource {
  name: string;
  endpointUrl: string;
  accessPattern: CustomAccessPattern;
  reason: string;
  verifiedHttpStatus?: number;
  verifiedNote?: string;
  selected: boolean;
}

interface DraftSuggestedRule {
  category: GateRuleCategory;
  code: string;
  name: string;
  description: string;
  purposeCode: string;
  billingModel: string;
  enabled: boolean;
  reason: string;
  selected: boolean;
}

interface ScopeDetailViewProps {
  scope: HarvestScopeRecord | null;
  rules: GateRuleRecord[];
  customSources: CustomSourceRecord[];
  leads: LeadMasterRecord[];
  runs: PipelineRunRecord[];
  config?: DailyConfigRecord | null;
  isPipelineRunning: boolean;
  canRun?: boolean;
  isAdmin?: boolean;
  onUpdateScope: (
    scopeId: string,
    updates: Partial<
      Omit<HarvestScopeRecord, 'scopeId' | 'ownerId' | 'templateKey' | 'createdAt' | 'updatedAt'>
    >,
  ) => Promise<void>;
  onToggleRule: (rule: GateRuleRecord) => Promise<void>;
  onSaveRule?: (rule: Partial<GateRuleRecord> & {
    scopeId: string;
    category: GateRuleCategory;
    code: string;
    name: string;
    description: string;
    purposeCode: string;
    billingModel: string;
    sortOrder: number;
    enabled: boolean;
    isBuiltIn: boolean;
    isDeleted: boolean;
  }) => Promise<void>;
  onDeleteRule?: (ruleId: string) => Promise<void>;
  onSaveCustomSource?: (source: {
    sourceId?: string;
    scopeId: string;
    name: string;
    accessPattern: CustomAccessPattern;
    endpointUrl: string;
    enabled: boolean;
    manualListText?: string;
  }) => Promise<void>;
  onDeleteCustomSource?: (sourceId: string) => Promise<void>;
  onApplyAiRecommendations?: (params: {
    scopeId: string;
    scopeUpdates: Partial<
      Omit<HarvestScopeRecord, 'scopeId' | 'ownerId' | 'templateKey' | 'createdAt' | 'updatedAt'>
    >;
    rulesMode: 'merge' | 'replace';
    rulesToAdd: Array<{
      category: GateRuleCategory;
      code: string;
      name: string;
      description: string;
      purposeCode: string;
      billingModel: string;
      enabled: boolean;
    }>;
    customSourcesToAdd: Array<{
      name: string;
      endpointUrl: string;
      accessPattern: CustomAccessPattern;
    }>;
  }) => Promise<void>;
  onRunScope: (scope: HarvestScopeRecord) => void;
  onReAuditAndEnrichScope?: (
    scope: HarvestScopeRecord,
    options: { skipAlreadyEnriched: boolean; targetLeadIds?: string[]; label?: string },
  ) => void;
  canDeleteLead?: (lead: LeadMasterRecord) => boolean;
  deletingLeadIds?: Record<string, boolean>;
  bulkDeleteProgress?: { completed: number; total: number; deleted: number; failed: number } | null;
  onDeleteLead?: (lead: LeadMasterRecord) => Promise<void>;
  onDeleteLeadsBulk?: (leadsToDelete: LeadMasterRecord[], label?: string) => Promise<void>;
  onSelectLead: (lead: LeadMasterRecord) => void;
  onNavigate: (tab: NavTab, patch?: Partial<Omit<UrlFilterState, 'tab'>>) => void;
  autoAuditOnMount?: boolean;
  onAutoAuditConsumed?: () => void;
}

const RULE_CATEGORY_LABELS: Record<GateRuleCategory, string> = {
  ICP: 'Target Segment (ICP)',
  GATE: 'Required Gate',
  EXCLUSION: 'Exclusion / Skip',
  SIGNAL: 'Positive Signal',
};

export function ScopeDetailView({
  scope,
  rules,
  customSources,
  leads,
  runs,
  config = null,
  isPipelineRunning,
  canRun = true,
  isAdmin = true,
  onUpdateScope,
  onToggleRule,
  onSaveRule,
  onDeleteRule,
  onSaveCustomSource,
  onDeleteCustomSource,
  onApplyAiRecommendations,
  onRunScope,
  onReAuditAndEnrichScope,
  canDeleteLead,
  deletingLeadIds = {},
  bulkDeleteProgress = null,
  onDeleteLead,
  onDeleteLeadsBulk,
  onSelectLead,
  onNavigate,
  autoAuditOnMount = false,
  onAutoAuditConsumed,
}: ScopeDetailViewProps) {
  const [subTab, setSubTab] = useState<'config' | 'rules' | 'catalogues' | 'runs'>('config');
  const [criteriaChanged, setCriteriaChanged] = useState(false);
  const [confirmDeleteRunId, setConfirmDeleteRunId] = useState<string | null>(null);
  const [confirmDeleteRecordId, setConfirmDeleteRecordId] = useState<string | null>(null);
  const [name, setName] = useState(scope?.name || '');
  const [description, setDescription] = useState(scope?.description || '');
  const [targetDomain, setTargetDomain] = useState(scope?.targetDomain || '');
  const [status, setStatus] = useState<ScopeStatus>(scope?.status || 'active');
  const [evaluatorPromptContext, setEvaluatorPromptContext] = useState(
    scope?.evaluatorPromptContext || '',
  );
  const [aiMode, setAiMode] = useState<AiEvaluationMode>(scope?.aiMode || 'lite_hybrid');
  const [dailyEmailTarget, setDailyEmailTarget] = useState(scope?.dailyEmailTarget || 50);
  const [targetAudiences, setTargetAudiences] = useState<string[]>(
    scope?.targetAudiences && scope.targetAudiences.length > 0
      ? scope.targetAudiences
      : ['Businesses (B2B Companies)'],
  );
  const [competitors, setCompetitors] = useState<string[]>(scope?.competitors || []);
  const [maxLeadsPerRun, setMaxLeadsPerRun] = useState(Math.max(10, scope?.maxLeadsPerRun || 100));
  const [concurrency, setConcurrency] = useState(scope?.concurrency || 5);
  const [autoEnrichTier1And2, setAutoEnrichTier1And2] = useState(
    scope?.autoEnrichTier1And2 ?? true,
  );
  const [enableSearchGrounding, setEnableSearchGrounding] = useState(
    scope?.enableSearchGrounding ?? true,
  );
  const [showAdvancedDefaults, setShowAdvancedDefaults] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState('');

  // AI Recommendation Assistant state inside Config
  const [suggesting, setSuggesting] = useState(false);
  const [suggestError, setSuggestError] = useState('');
  const [applyingAi, setApplyingAi] = useState(false);
  const [aiDraft, setAiDraft] = useState<{
    rationale: string;
    modelLabel: string;
    droppedBrokenUrlsCount: number;
    applyMeta: boolean;
    targetDomain: string;
    evaluatorPromptContext: string;
    defaultPurposeCode: string;
    aiMode: AiEvaluationMode;
    dailyEmailTarget: number;
    targetAudiences: string[];
    applyBuiltins: boolean;
    builtinIds: string[];
    builtinReasons: Record<string, string>;
    sources: DraftSuggestedSource[];
    rules: DraftSuggestedRule[];
    rulesMode: 'merge' | 'replace';
  } | null>(null);
  const [editingAiRuleIdx, setEditingAiRuleIdx] = useState<number | null>(null);
  const [editingAiSrcIdx, setEditingAiSrcIdx] = useState<number | null>(null);

  // Inline Rule Add/Edit in Gate Rules tab
  const [showAddRule, setShowAddRule] = useState(false);
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [ruleFormCat, setRuleFormCat] = useState<GateRuleCategory>('GATE');
  const [ruleFormCode, setRuleFormCode] = useState('');
  const [ruleFormName, setRuleFormName] = useState('');
  const [ruleFormDesc, setRuleFormDesc] = useState('');
  const [ruleFormPurpose, setRuleFormPurpose] = useState('');
  const [savingRule, setSavingRule] = useState(false);

  // Inline Custom Source Add/Edit in Catalogues tab
  const [showAddSource, setShowAddSource] = useState(false);
  const [editingSourceId, setEditingSourceId] = useState<string | null>(null);
  const [srcFormName, setSrcFormName] = useState('');
  const [srcFormUrl, setSrcFormUrl] = useState('');
  const [savingSource, setSavingSource] = useState(false);

  // Scope Quality Check (during config) & Post-Save Daily Effectiveness Verdict
  const [liveQualityAudit, setLiveQualityAudit] = useState<ScopeQualityAuditReport | null>(null);
  const [postSaveAudit, setPostSaveAudit] = useState<ScopeQualityAuditReport | null>(null);
  const [checkingQuality, setCheckingQuality] = useState(false);
  const suppressAuditResetRef = useRef(false);

  useEffect(() => {
    if (!scope) return;
    setName(scope.name);
    setDescription(scope.description);
    setTargetDomain(scope.targetDomain);
    setStatus(scope.status);
    setEvaluatorPromptContext(scope.evaluatorPromptContext);
    setAiMode(scope.aiMode);
    setDailyEmailTarget(scope.dailyEmailTarget || 50);
    setTargetAudiences(
      scope.targetAudiences && scope.targetAudiences.length > 0
        ? scope.targetAudiences
        : ['Businesses (B2B Companies)'],
    );
    setCompetitors(scope.competitors || []);
    setMaxLeadsPerRun(Math.max(10, scope.maxLeadsPerRun || 100));
    setConcurrency(scope.concurrency || 5);
    setAutoEnrichTier1And2(scope.autoEnrichTier1And2);
    setEnableSearchGrounding(scope.enableSearchGrounding);
    setAiDraft(null);
    setSuggestError('');
    setLiveQualityAudit(null);
    setPostSaveAudit(null);
    setCriteriaChanged(false);
    setConfirmDeleteRunId(null);
    setConfirmDeleteRecordId(null);
  }, [scope?.scopeId]);

  const modelPolicy: ModelPolicyConfig = useMemo(
    () => ({
      defaultSystemModel: config?.defaultSystemModel || 'gemini-3.5-flash-lite',
      fallbackEnabled: Boolean(config?.fallbackEnabled),
      fallbackProvider: config?.fallbackProvider || 'gemini',
      fallbackModel: config?.fallbackModel || 'gemini-4-hydrogen',
    }),
    [config],
  );

  const scopedRules = useMemo(
    () =>
      scope
        ? rules
            .filter((r) => r.scopeId === scope.scopeId && !r.isDeleted)
            .sort((a, b) => a.sortOrder - b.sortOrder)
        : [],
    [rules, scope],
  );
  const scopedCustomSources = useMemo(
    () => (scope ? customSources.filter((cs) => cs.scopeId === scope.scopeId) : []),
    [customSources, scope],
  );
  const scopedLeads = useMemo(
    () => (scope ? leads.filter((l) => l.scopeId === scope.scopeId) : []),
    [leads, scope],
  );
  const scopedRuns = useMemo(
    () => (scope ? runs.filter((r) => r.scopeId === scope.scopeId) : []),
    [runs, scope],
  );

  const deterministicQualityReport = useMemo(
    () =>
      evaluateScopeQualityDeterministic({
        name,
        description,
        targetDomain,
        entityLabel: scope?.entityLabel || 'Organization',
        status,
        evaluatorPromptContext,
        enabledSources: scope?.enabledSources ?? [],
        customSources: scopedCustomSources.map((cs) => ({
          name: cs.name,
          endpointUrl: cs.endpointUrl,
          accessPattern: cs.accessPattern,
          manualListText: cs.manualListText,
          enabled: cs.enabled,
        })),
        rules: scopedRules.map((r) => ({
          category: r.category,
          code: r.code,
          name: r.name,
          description: r.description,
          enabled: r.enabled,
        })),
        aiMode,
        maxLeadsPerRun,
        concurrency,
        autoEnrichTier1And2,
        enableSearchGrounding,
        dailyEmailTarget,
        targetAudiences,
      }),
    [
      name,
      description,
      targetDomain,
      scope?.entityLabel,
      scope?.enabledSources,
      status,
      evaluatorPromptContext,
      scopedCustomSources,
      scopedRules,
      aiMode,
      maxLeadsPerRun,
      concurrency,
      autoEnrichTier1And2,
      enableSearchGrounding,
      dailyEmailTarget,
      targetAudiences,
    ],
  );

  // Clear stale live config audit when core config inputs change (unless an automated apply/save is in progress)
  useEffect(() => {
    if (suppressAuditResetRef.current) return;
    setLiveQualityAudit(null);
  }, [
    name,
    description,
    targetDomain,
    status,
    maxLeadsPerRun,
    autoEnrichTier1And2,
    enableSearchGrounding,
    dailyEmailTarget,
    targetAudiences,
    scopedCustomSources.length,
    scopedRules.length,
  ]);

  const runLiveQualityAudit = useCallback(
    async (
      overrides?: {
        name?: string;
        description?: string;
        targetDomain?: string;
        status?: ScopeStatus;
        evaluatorPromptContext?: string;
        enabledSources?: string[];
        customSources?: Array<{
          name: string;
          endpointUrl: string;
          accessPattern: CustomAccessPattern;
          manualListText?: string;
          enabled: boolean;
        }>;
        rules?: Array<{
          category: GateRuleCategory;
          code: string;
          name: string;
          description?: string;
          enabled: boolean;
        }>;
        aiMode?: AiEvaluationMode;
        maxLeadsPerRun?: number;
        concurrency?: number;
        autoEnrichTier1And2?: boolean;
        enableSearchGrounding?: boolean;
        dailyEmailTarget?: number;
        targetAudiences?: string[];
      },
      markPostSave = false,
    ) => {
      if (!scope) return;
      setCheckingQuality(true);
      try {
        const payload = {
          name: overrides?.name ?? name,
          description: overrides?.description ?? description,
          targetDomain: overrides?.targetDomain ?? targetDomain,
          entityLabel: scope.entityLabel || 'Organization',
          status: overrides?.status ?? status,
          evaluatorPromptContext: overrides?.evaluatorPromptContext ?? evaluatorPromptContext,
          enabledSources: overrides?.enabledSources ?? (scope.enabledSources || []),
          customSources:
            overrides?.customSources ??
            scopedCustomSources.map((cs) => ({
              name: cs.name,
              endpointUrl: cs.endpointUrl,
              accessPattern: cs.accessPattern,
              manualListText: cs.manualListText,
              enabled: cs.enabled,
            })),
          rules:
            overrides?.rules ??
            scopedRules.map((r) => ({
              category: r.category,
              code: r.code,
              name: r.name,
              description: r.description,
              enabled: r.enabled,
            })),
          aiMode: overrides?.aiMode ?? aiMode,
          maxLeadsPerRun: overrides?.maxLeadsPerRun ?? maxLeadsPerRun,
          concurrency: overrides?.concurrency ?? concurrency,
          autoEnrichTier1And2: overrides?.autoEnrichTier1And2 ?? autoEnrichTier1And2,
          enableSearchGrounding: overrides?.enableSearchGrounding ?? enableSearchGrounding,
          dailyEmailTarget: overrides?.dailyEmailTarget ?? dailyEmailTarget,
          targetAudiences: overrides?.targetAudiences ?? targetAudiences,
          modelPolicy,
        };
        const report = await apiFetchJson<ScopeQualityAuditReport>('/api/scopes/audit-quality', {
          method: 'POST',
          modelPolicy,
          body: payload,
        });
        setLiveQualityAudit(report);
        if (markPostSave) {
          setPostSaveAudit(report);
        }
      } catch {
        const fallback = evaluateScopeQualityDeterministic({
          name: overrides?.name ?? name,
          description: overrides?.description ?? description,
          targetDomain: overrides?.targetDomain ?? targetDomain,
          entityLabel: scope.entityLabel || 'Organization',
          status: overrides?.status ?? status,
          evaluatorPromptContext: overrides?.evaluatorPromptContext ?? evaluatorPromptContext,
          enabledSources: overrides?.enabledSources ?? (scope.enabledSources || []),
          customSources:
            overrides?.customSources ??
            scopedCustomSources.map((cs) => ({
              name: cs.name,
              endpointUrl: cs.endpointUrl,
              accessPattern: cs.accessPattern,
              manualListText: cs.manualListText,
              enabled: cs.enabled,
            })),
          rules:
            overrides?.rules ??
            scopedRules.map((r) => ({
              category: r.category,
              code: r.code,
              name: r.name,
              description: r.description,
              enabled: r.enabled,
            })),
          aiMode: overrides?.aiMode ?? aiMode,
          maxLeadsPerRun: overrides?.maxLeadsPerRun ?? maxLeadsPerRun,
          concurrency: overrides?.concurrency ?? concurrency,
          autoEnrichTier1And2: overrides?.autoEnrichTier1And2 ?? autoEnrichTier1And2,
          enableSearchGrounding: overrides?.enableSearchGrounding ?? enableSearchGrounding,
          dailyEmailTarget: overrides?.dailyEmailTarget ?? dailyEmailTarget,
          targetAudiences: overrides?.targetAudiences ?? targetAudiences,
        });
        setLiveQualityAudit(fallback);
        if (markPostSave) {
          setPostSaveAudit(fallback);
        }
      } finally {
        setCheckingQuality(false);
      }
    },
    [
      scope,
      name,
      description,
      targetDomain,
      status,
      evaluatorPromptContext,
      scopedCustomSources,
      scopedRules,
      aiMode,
      maxLeadsPerRun,
      concurrency,
      autoEnrichTier1And2,
      enableSearchGrounding,
      dailyEmailTarget,
      targetAudiences,
      modelPolicy,
    ],
  );

  // Automatically run Post-Save Daily Effectiveness Verdict right after creating a new scope
  useEffect(() => {
    if (!scope || !autoAuditOnMount) return;
    onAutoAuditConsumed?.();
    runLiveQualityAudit(
      {
        name: scope.name,
        description: scope.description,
        targetDomain: scope.targetDomain,
        status: scope.status,
        evaluatorPromptContext: scope.evaluatorPromptContext,
        enabledSources: scope.enabledSources || [],
        aiMode: scope.aiMode,
        maxLeadsPerRun: Math.max(10, scope.maxLeadsPerRun || 100),
        concurrency: scope.concurrency || 5,
        autoEnrichTier1And2: scope.autoEnrichTier1And2,
        enableSearchGrounding: scope.enableSearchGrounding,
        dailyEmailTarget: scope.dailyEmailTarget || 50,
        targetAudiences: scope.targetAudiences || [],
      },
      true,
    );
  }, [scope?.scopeId, autoAuditOnMount]);

  if (!scope) {
    return (
      <div className="bg-white border border-[#E5E7EB] rounded-lg p-10 text-center space-y-3">
        <p className="text-sm text-[#5C6470]">Select a scope to inspect its workspace.</p>
        <button
          type="button"
          onClick={() => onNavigate('scopes')}
          className="px-4 py-2 text-sm bg-[#5A189A] text-white rounded-md"
        >
          Browse Scopes
        </button>
      </div>
    );
  }

  const handleSave = async (overridePatch?: ScopeQualityAutoFixPatch) => {
    setSaving(true);
    setSavedMsg('');
    const nextStatus = overridePatch?.status ?? status;
    const nextMaxLeads = overridePatch?.maxLeadsPerRun ?? maxLeadsPerRun;
    const nextConcurrency = overridePatch?.concurrency ?? concurrency;
    const nextAutoEnrich = overridePatch?.autoEnrichTier1And2 ?? autoEnrichTier1And2;
    const nextGrounding = overridePatch?.enableSearchGrounding ?? enableSearchGrounding;

    if (overridePatch?.status !== undefined) setStatus(nextStatus);
    if (overridePatch?.maxLeadsPerRun !== undefined) setMaxLeadsPerRun(nextMaxLeads);
    if (overridePatch?.concurrency !== undefined) setConcurrency(nextConcurrency);
    if (overridePatch?.autoEnrichTier1And2 !== undefined) setAutoEnrichTier1And2(nextAutoEnrich);
    if (overridePatch?.enableSearchGrounding !== undefined) setEnableSearchGrounding(nextGrounding);

    try {
      await onUpdateScope(scope.scopeId, {
        name,
        description,
        targetDomain,
        entityLabel: scope.entityLabel || 'Organization',
        status: nextStatus,
        defaultPurposeCode: scope.defaultPurposeCode || '',
        evaluatorPromptContext,
        aiMode,
        maxLeadsPerRun: nextMaxLeads,
        concurrency: nextConcurrency,
        autoEnrichTier1And2: nextAutoEnrich,
        enableSearchGrounding: nextGrounding,
        dailyEmailTarget,
        targetAudiences,
        competitors,
        enabledSources: scope.enabledSources ?? [],
      });
      setSavedMsg('Scope saved. Evaluating daily target-audience effectiveness...');
      await runLiveQualityAudit(
        {
          status: nextStatus,
          maxLeadsPerRun: nextMaxLeads,
          concurrency: nextConcurrency,
          autoEnrichTier1And2: nextAutoEnrich,
          enableSearchGrounding: nextGrounding,
          dailyEmailTarget,
          targetAudiences,
        },
        true,
      );
      setSavedMsg('Scope saved & daily effectiveness evaluated.');
      setCriteriaChanged(true);
      setTimeout(() => setSavedMsg(''), 3500);
    } catch {
      // Error toast displayed by parent
    } finally {
      setSaving(false);
    }
  };

  const handleGenerateImprovements = async (
    selectedRecommendations: string[],
    activeReport: ScopeQualityAuditReport,
  ): Promise<ScopeImprovementPlan | null> => {
    const plan = await apiFetchJson<ScopeImprovementPlan>('/api/scopes/improve', {
      method: 'POST',
      modelPolicy,
      body: {
        name,
        description,
        targetDomain,
        entityLabel: scope.entityLabel || 'Organization',
        status,
        evaluatorPromptContext,
        enabledSources: scope.enabledSources ?? [],
        customSources: scopedCustomSources.map((cs) => ({
          name: cs.name,
          endpointUrl: cs.endpointUrl,
          accessPattern: cs.accessPattern,
          manualListText: cs.manualListText,
          enabled: cs.enabled,
        })),
        rules: scopedRules.map((r) => ({
          category: r.category,
          code: r.code,
          name: r.name,
          description: r.description,
          enabled: r.enabled,
        })),
        aiMode,
        maxLeadsPerRun,
        concurrency,
        autoEnrichTier1And2,
        enableSearchGrounding,
        dailyEmailTarget,
        targetAudiences,
        sourceProbes: activeReport.sourceProbes || [],
        selectedRecommendations,
        modelPolicy,
      },
    });
    return plan;
  };

  const handleApplyImprovementPlan = async (
    plan: ScopeImprovementPlan,
    markPostSave: boolean,
  ) => {
    const u = plan.scopeFieldUpdates || {};
    const nextDescription = u.description ?? description;
    const nextTargetDomain = u.targetDomain ?? targetDomain;
    const nextEvaluatorCtx = u.evaluatorPromptContext ?? evaluatorPromptContext;
    const nextTargetAudiences = u.targetAudiences ?? targetAudiences;
    const nextDailyEmailTarget = u.dailyEmailTarget ?? dailyEmailTarget;
    const nextStatus = u.status ?? status;
    const nextMaxLeads = u.maxLeadsPerRun ?? maxLeadsPerRun;
    const nextConcurrency = u.concurrency ?? concurrency;
    const nextAutoEnrich = u.autoEnrichTier1And2 ?? autoEnrichTier1And2;
    const nextGrounding = u.enableSearchGrounding ?? enableSearchGrounding;
    const nextEnabledSources = u.enabledSources ?? (scope.enabledSources ?? []);

    suppressAuditResetRef.current = true;
    if (u.description !== undefined) setDescription(nextDescription);
    if (u.targetDomain !== undefined) setTargetDomain(nextTargetDomain);
    if (u.evaluatorPromptContext !== undefined) setEvaluatorPromptContext(nextEvaluatorCtx);
    if (u.targetAudiences !== undefined) setTargetAudiences(nextTargetAudiences);
    if (u.dailyEmailTarget !== undefined) setDailyEmailTarget(nextDailyEmailTarget);
    if (u.status !== undefined) setStatus(nextStatus);
    if (u.maxLeadsPerRun !== undefined) setMaxLeadsPerRun(nextMaxLeads);
    if (u.concurrency !== undefined) setConcurrency(nextConcurrency);
    if (u.autoEnrichTier1And2 !== undefined) setAutoEnrichTier1And2(nextAutoEnrich);
    if (u.enableSearchGrounding !== undefined) setEnableSearchGrounding(nextGrounding);

    setSaving(true);
    setSavedMsg('');
    try {
      // 1. Persist updated scope fields (including built-in enabledSources)
      await onUpdateScope(scope.scopeId, {
        name: name.trim() || scope.name,
        description: nextDescription,
        targetDomain: nextTargetDomain,
        entityLabel: scope.entityLabel || 'Organization',
        status: nextStatus,
        defaultPurposeCode: scope.defaultPurposeCode || '',
        evaluatorPromptContext: nextEvaluatorCtx,
        aiMode,
        maxLeadsPerRun: nextMaxLeads,
        concurrency: nextConcurrency,
        autoEnrichTier1And2: nextAutoEnrich,
        enableSearchGrounding: nextGrounding,
        dailyEmailTarget: nextDailyEmailTarget,
        targetAudiences: nextTargetAudiences,
        enabledSources: nextEnabledSources,
      });

      // 2. Remove broken / unreachable custom source URLs using canonical URL & name matching
      const removeKeys = new Set(
        plan.customSourceUrlsToRemove
          .map((r) => normalizeSourceUrlKey(r.endpointUrl))
          .filter(Boolean),
      );
      const removeNames = new Set(
        plan.customSourceUrlsToRemove
          .map((r) => String(r.name || '').trim().toLowerCase())
          .filter(Boolean),
      );
      const removedSourceIds = new Set<string>();
      if ((removeKeys.size > 0 || removeNames.size > 0) && onDeleteCustomSource) {
        for (const cs of scopedCustomSources) {
          const csKey = normalizeSourceUrlKey(cs.endpointUrl);
          const csName = String(cs.name || '').trim().toLowerCase();
          if ((csKey && removeKeys.has(csKey)) || (csName && removeNames.has(csName))) {
            await onDeleteCustomSource(cs.sourceId);
            removedSourceIds.add(cs.sourceId);
          }
        }
      }

      // 3. Add newly verified working custom source URLs
      const existingUrlKeys = new Set(
        scopedCustomSources
          .filter((cs) => !removedSourceIds.has(cs.sourceId))
          .map((cs) => normalizeSourceUrlKey(cs.endpointUrl))
          .filter(Boolean),
      );
      const addedSourcesForAudit: Array<{
        name: string;
        endpointUrl: string;
        accessPattern: CustomAccessPattern;
        enabled: boolean;
      }> = [];
      if (plan.customSourcesToAdd.length > 0 && onSaveCustomSource) {
        for (const s of plan.customSourcesToAdd) {
          const key = normalizeSourceUrlKey(s.endpointUrl);
          if (!key || existingUrlKeys.has(key)) continue;
          existingUrlKeys.add(key);
          const accessPattern = s.accessPattern || 'SSR_HTML';
          await onSaveCustomSource({
            scopeId: scope.scopeId,
            name: s.name,
            accessPattern,
            endpointUrl: s.endpointUrl,
            enabled: true,
          });
          addedSourcesForAudit.push({
            name: s.name,
            endpointUrl: s.endpointUrl,
            accessPattern,
            enabled: true,
          });
        }
      }

      // 4. Apply existing rule updates (resilient code/alias/name matching so gates always update)
      const updatesByRuleId = new Map<string, (typeof plan.rulesToUpdate)[number]>();
      for (const ru of plan.rulesToUpdate) {
        const matched = findMatchingRuleForUpdate(scopedRules, ru);
        if (matched && !updatesByRuleId.has(matched.ruleId)) {
          updatesByRuleId.set(matched.ruleId, ru);
        }
      }
      if (updatesByRuleId.size > 0 && onSaveRule) {
        for (const existingRule of scopedRules) {
          const upd = updatesByRuleId.get(existingRule.ruleId);
          if (!upd) continue;
          await onSaveRule({
            ...existingRule,
            scopeId: scope.scopeId,
            category: upd.newCategory ?? existingRule.category,
            name: upd.name ?? existingRule.name,
            description: upd.description ?? existingRule.description,
            enabled: upd.enabled ?? existingRule.enabled,
          });
        }
      }

      // 5. Add new recommended rules (auto-allocate unique code on collision instead of dropping)
      const usedRuleCodes = new Set(
        scopedRules.map((r) => String(r.code || '').trim().toUpperCase()).filter(Boolean),
      );
      let nextSortOrder =
        scopedRules.reduce((max, r) => Math.max(max, r.sortOrder || 0), 0) + 10;
      const addedRulesForAudit: Array<{
        category: GateRuleCategory;
        code: string;
        name: string;
        description: string;
        enabled: boolean;
      }> = [];
      if (plan.rulesToAdd.length > 0 && onSaveRule) {
        for (const nr of plan.rulesToAdd) {
          const allocatedCode = allocateUniqueRuleCode(nr.category, nr.code, usedRuleCodes);
          await onSaveRule({
            scopeId: scope.scopeId,
            category: nr.category,
            code: allocatedCode,
            name: nr.name,
            description: nr.description,
            purposeCode: nr.purposeCode || '',
            billingModel: nr.billingModel || '',
            sortOrder: nextSortOrder,
            enabled: nr.enabled !== false,
            isBuiltIn: false,
            isDeleted: false,
          });
          addedRulesForAudit.push({
            category: nr.category,
            code: allocatedCode,
            name: nr.name,
            description: nr.description,
            enabled: nr.enabled !== false,
          });
          nextSortOrder += 10;
        }
      }

      // 6. Re-evaluate scope quality with the newly applied configuration
      setCriteriaChanged(true);
      const nextCustomSources = [
        ...scopedCustomSources
          .filter((cs) => !removedSourceIds.has(cs.sourceId))
          .map((cs) => ({
            name: cs.name,
            endpointUrl: cs.endpointUrl,
            accessPattern: cs.accessPattern,
            manualListText: cs.manualListText,
            enabled: cs.enabled,
          })),
        ...addedSourcesForAudit,
      ];

      const nextRules = [
        ...scopedRules.map((r) => {
          const upd = updatesByRuleId.get(r.ruleId);
          return {
            category: upd?.newCategory ?? r.category,
            code: r.code,
            name: upd?.name ?? r.name,
            description: upd?.description ?? r.description,
            enabled: upd?.enabled ?? r.enabled,
          };
        }),
        ...addedRulesForAudit,
      ];

      setSavedMsg('Recommended improvements applied. Re-evaluating daily effectiveness...');
      await runLiveQualityAudit(
        {
          description: nextDescription,
          targetDomain: nextTargetDomain,
          evaluatorPromptContext: nextEvaluatorCtx,
          targetAudiences: nextTargetAudiences,
          status: nextStatus,
          maxLeadsPerRun: nextMaxLeads,
          concurrency: nextConcurrency,
          autoEnrichTier1And2: nextAutoEnrich,
          enableSearchGrounding: nextGrounding,
          enabledSources: nextEnabledSources,
          customSources: nextCustomSources,
          rules: nextRules,
          dailyEmailTarget: nextDailyEmailTarget,
        },
        markPostSave,
      );
      const summaryTokens: string[] = [];
      if (addedSourcesForAudit.length > 0) summaryTokens.push(`+${addedSourcesForAudit.length} source(s)`);
      if (removedSourceIds.size > 0) summaryTokens.push(`-${removedSourceIds.size} broken source(s)`);
      if (addedRulesForAudit.length > 0) summaryTokens.push(`+${addedRulesForAudit.length} rule(s)`);
      if (updatesByRuleId.size > 0) summaryTokens.push(`${updatesByRuleId.size} gate(s) updated`);
      setSavedMsg(
        summaryTokens.length > 0
          ? `Recommended improvements saved (${summaryTokens.join(', ')}) & re-evaluated.`
          : 'Recommended improvements saved & re-evaluated.',
      );
      setTimeout(() => setSavedMsg(''), 4500);
    } finally {
      setSaving(false);
      setTimeout(() => {
        suppressAuditResetRef.current = false;
      }, 1200);
    }
  };

  const handleSuggestFromDescription = async () => {
    const promptText = description.trim();
    if (promptText.length < 10) {
      setSuggestError('Write at least one sentence in the Scope Description so AI can suggest sources and gates.');
      return;
    }
    setSuggestError('');
    setSuggesting(true);
    try {
      const existingRulesSummary = scopedRules
        .slice(0, 20)
        .map((r) => `${r.category} ${r.code}: ${r.name}`)
        .join('\n');

      const blueprint = await apiFetchJson<AiScopeBlueprint>('/api/scopes/suggest', {
        method: 'POST',
        modelPolicy,
        body: {
          prompt: promptText,
          currentScopeName: name,
          currentTargetDomain: targetDomain,
          dailyEmailTarget,
          targetAudiences,
          existingRulesSummary,
          existingCustomSourceUrls: scopedCustomSources
            .map((c) => c.endpointUrl)
            .filter(Boolean),
          modelPolicy,
        },
      });

      const builtinReasons: Record<string, string> = {};
      for (const b of blueprint.recommendedBuiltinSources) {
        builtinReasons[b.sourceId] = b.reason;
      }

      setAiDraft({
        rationale: blueprint.summaryRationale,
        modelLabel: blueprint.modelMeta?.activeModel || '',
        droppedBrokenUrlsCount: blueprint.droppedBrokenUrlsCount || 0,
        applyMeta: true,
        targetDomain: blueprint.targetDomain,
        evaluatorPromptContext: blueprint.evaluatorPromptContext,
        defaultPurposeCode: blueprint.defaultPurposeCode || scope.defaultPurposeCode || '',
        aiMode: blueprint.aiMode,
        dailyEmailTarget: blueprint.dailyEmailTarget || dailyEmailTarget,
        targetAudiences:
          blueprint.targetAudiences && blueprint.targetAudiences.length > 0
            ? blueprint.targetAudiences
            : targetAudiences,
        applyBuiltins: true,
        builtinIds: blueprint.recommendedBuiltinSources.map((b) => b.sourceId),
        builtinReasons,
        sources: blueprint.suggestedSourceUrls.map((s) => ({
          ...s,
          selected: true,
        })),
        rules: blueprint.suggestedRules.map((r) => ({
          ...r,
          selected: true,
        })),
        rulesMode: scopedRules.length === 0 ? 'replace' : 'merge',
      });
      setEditingAiRuleIdx(null);
      setEditingAiSrcIdx(null);
    } catch (err) {
      setSuggestError(
        err instanceof Error ? err.message : 'Could not generate AI recommendations.',
      );
    } finally {
      setSuggesting(false);
    }
  };

  const handleApplyAiDraft = async () => {
    if (!aiDraft || !onApplyAiRecommendations) return;
    suppressAuditResetRef.current = true;
    setApplyingAi(true);
    setSuggestError('');
    try {
      const scopeUpdates: Partial<
        Omit<HarvestScopeRecord, 'scopeId' | 'ownerId' | 'templateKey' | 'createdAt' | 'updatedAt'>
      > = {
        name: name.trim() || scope.name,
        description: description.trim(),
        status,
        maxLeadsPerRun,
        concurrency,
        autoEnrichTier1And2,
        enableSearchGrounding,
        dailyEmailTarget,
        targetAudiences,
      };
      if (aiDraft.applyMeta) {
        scopeUpdates.targetDomain = aiDraft.targetDomain.trim() || targetDomain;
        scopeUpdates.evaluatorPromptContext = aiDraft.evaluatorPromptContext.trim();
        scopeUpdates.defaultPurposeCode = aiDraft.defaultPurposeCode.trim().toUpperCase();
        scopeUpdates.aiMode = aiDraft.aiMode;
        scopeUpdates.dailyEmailTarget = aiDraft.dailyEmailTarget;
        scopeUpdates.targetAudiences = aiDraft.targetAudiences;
        setTargetDomain(scopeUpdates.targetDomain);
        setEvaluatorPromptContext(scopeUpdates.evaluatorPromptContext);
        setAiMode(aiDraft.aiMode);
        setDailyEmailTarget(aiDraft.dailyEmailTarget);
        setTargetAudiences(aiDraft.targetAudiences);
      }
      if (aiDraft.applyBuiltins && aiDraft.builtinIds.length > 0) {
        scopeUpdates.enabledSources = aiDraft.builtinIds;
      }

      const selectedRules = aiDraft.rules
        .filter((r) => r.selected && r.name.trim())
        .map(({ selected: _sel, reason: _rsn, ...rest }) => rest);

      const selectedSources = aiDraft.sources
        .filter((s) => s.selected && s.name.trim() && s.endpointUrl.trim())
        .map(({ name: sName, endpointUrl, accessPattern }) => ({
          name: sName.trim(),
          endpointUrl: endpointUrl.trim(),
          accessPattern,
        }));

      await onApplyAiRecommendations({
        scopeId: scope.scopeId,
        scopeUpdates,
        rulesMode: aiDraft.rulesMode,
        rulesToAdd: selectedRules,
        customSourcesToAdd: selectedSources,
      });

      setAiDraft(null);
      setSavedMsg('AI recommendations applied. Evaluating daily effectiveness...');
      const mergedRules =
        aiDraft.rulesMode === 'replace'
          ? selectedRules.map((r) => ({
              category: r.category,
              code: r.code,
              name: r.name,
              description: r.description,
              enabled: r.enabled,
            }))
          : [
              ...scopedRules.map((r) => ({
                category: r.category,
                code: r.code,
                name: r.name,
                description: r.description,
                enabled: r.enabled,
              })),
              ...selectedRules.map((r) => ({
                category: r.category,
                code: r.code,
                name: r.name,
                description: r.description,
                enabled: r.enabled,
              })),
            ];
      const mergedCustomSources = [
        ...scopedCustomSources.map((cs) => ({
          name: cs.name,
          endpointUrl: cs.endpointUrl,
          accessPattern: cs.accessPattern,
          manualListText: cs.manualListText,
          enabled: cs.enabled,
        })),
        ...selectedSources.map((s) => ({
          name: s.name,
          endpointUrl: s.endpointUrl,
          accessPattern: s.accessPattern,
          enabled: true,
        })),
      ];
      await runLiveQualityAudit(
        {
          name: scopeUpdates.name,
          description: scopeUpdates.description,
          targetDomain: scopeUpdates.targetDomain ?? targetDomain,
          evaluatorPromptContext:
            scopeUpdates.evaluatorPromptContext ?? evaluatorPromptContext,
          enabledSources: scopeUpdates.enabledSources ?? (scope.enabledSources || []),
          customSources: mergedCustomSources,
          rules: mergedRules,
          aiMode: scopeUpdates.aiMode ?? aiMode,
          dailyEmailTarget: scopeUpdates.dailyEmailTarget ?? dailyEmailTarget,
          targetAudiences: scopeUpdates.targetAudiences ?? targetAudiences,
        },
        true,
      );
      setSavedMsg('AI recommendations applied & daily effectiveness evaluated.');
      setTimeout(() => setSavedMsg(''), 4000);
    } catch (err) {
      setSuggestError(err instanceof Error ? err.message : 'Could not apply recommendations.');
    } finally {
      setApplyingAi(false);
      setTimeout(() => {
        suppressAuditResetRef.current = false;
      }, 1200);
    }
  };

  const resetRuleForm = () => {
    setShowAddRule(false);
    setEditingRuleId(null);
    setRuleFormCat('GATE');
    setRuleFormCode('');
    setRuleFormName('');
    setRuleFormDesc('');
    setRuleFormPurpose('');
  };

  const startEditExistingRule = (rule: GateRuleRecord) => {
    setEditingRuleId(rule.ruleId);
    setRuleFormCat(rule.category);
    setRuleFormCode(rule.code);
    setRuleFormName(rule.name);
    setRuleFormDesc(rule.description);
    setRuleFormPurpose(rule.purposeCode || '');
    setShowAddRule(true);
  };

  const submitRuleForm = async () => {
    if (!onSaveRule || !ruleFormName.trim()) return;
    setSavingRule(true);
    try {
      const existing = editingRuleId ? scopedRules.find((r) => r.ruleId === editingRuleId) : null;
      const prefix =
        ruleFormCat === 'ICP' ? 'ICP-' : ruleFormCat === 'GATE' ? 'G' : ruleFormCat === 'EXCLUSION' ? 'E' : 'S';
      const nextNum = scopedRules.filter((r) => r.category === ruleFormCat).length + 1;
      const autoCode =
        ruleFormCat === 'ICP' ? `${prefix}${String(nextNum).padStart(2, '0')}` : `${prefix}${nextNum}`;

      await onSaveRule({
        ruleId: existing?.ruleId,
        scopeId: scope.scopeId,
        category: ruleFormCat,
        code: (ruleFormCode.trim() || existing?.code || autoCode).toUpperCase(),
        name: ruleFormName.trim(),
        description: ruleFormDesc.trim(),
        purposeCode: ruleFormPurpose.trim().toUpperCase(),
        billingModel: existing?.billingModel || '',
        sortOrder: existing?.sortOrder ?? scopedRules.length * 10 + 10,
        enabled: existing?.enabled ?? true,
        isBuiltIn: existing?.isBuiltIn ?? false,
        isDeleted: false,
      });
      resetRuleForm();
      setCriteriaChanged(true);
    } finally {
      setSavingRule(false);
    }
  };

  const resetSourceForm = () => {
    setShowAddSource(false);
    setEditingSourceId(null);
    setSrcFormName('');
    setSrcFormUrl('');
  };

  const submitSourceForm = async () => {
    if (!onSaveCustomSource || !srcFormName.trim() || !srcFormUrl.trim()) return;
    setSavingSource(true);
    try {
      const existing = editingSourceId
        ? scopedCustomSources.find((c) => c.sourceId === editingSourceId)
        : null;
      await onSaveCustomSource({
        sourceId: existing?.sourceId,
        scopeId: scope.scopeId,
        name: srcFormName.trim(),
        accessPattern: existing?.accessPattern && existing.accessPattern !== 'MANUAL_LIST'
          ? existing.accessPattern
          : 'SSR_HTML',
        endpointUrl: srcFormUrl.trim(),
        enabled: existing?.enabled ?? true,
      });
      resetSourceForm();
    } finally {
      setSavingSource(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="bg-white border border-[#E5E7EB] rounded-lg p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="min-w-0">
          <p className="text-[11px] sm:text-xs font-mono text-[#5C6470] truncate">
            Scope Workspace · {scope.templateKey} · {scope.scopeId}
          </p>
          <h1 className="text-xl sm:text-2xl font-bold text-[#1A1A1A] mt-0.5">{scope.name}</h1>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[#5C6470] mt-1.5">
            <button
              type="button"
              onClick={() => onNavigate('leads', { scopeId: scope.scopeId })}
              className="hover:text-[#5A189A] font-medium tabular-nums"
            >
              {scopedLeads.length} records
            </button>
            <span>·</span>
            <button
              type="button"
              onClick={() => onNavigate('gate-exceptions', { scopeId: scope.scopeId })}
              className="hover:text-[#5A189A] font-medium"
            >
              Exceptions
            </button>
            <span>·</span>
            <button
              type="button"
              onClick={() => onNavigate('contacts', { scopeId: scope.scopeId })}
              className="hover:text-[#5A189A] font-medium"
            >
              Contacts
            </button>
            <span>·</span>
            <button
              type="button"
              onClick={() => onNavigate('audit-trail', { scopeId: scope.scopeId })}
              className="hover:text-[#5A189A] font-medium"
            >
              Audit Trail ({scopedRuns.length} runs)
            </button>
          </div>
        </div>

        {canRun && (
          <button
            type="button"
            disabled={isPipelineRunning}
            onClick={() => onRunScope(scope)}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 sm:py-2 text-sm font-medium bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Play className="w-4 h-4" />
            Run
          </button>
        )}
      </div>

      {/* 4 Sub-Tabs */}
      <div className="flex items-center gap-1 p-1 bg-white border border-[#E5E7EB] rounded-lg overflow-x-auto no-scrollbar max-w-full sm:w-fit">
        {(
          [
            ['config', 'Config & AI Prompt'],
            ['rules', `Gate Rules (${scopedRules.length})`],
            [
              'catalogues',
              `Catalogues (${(scope.enabledSources || []).filter((id) => ALL_BUILTIN_SOURCE_IDS.includes(id)).length + scopedCustomSources.filter((c) => c.enabled).length})`,
            ],
            ['runs', `Runs & Records (${scopedLeads.length})`],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setSubTab(key)}
            className={`px-3.5 py-2 sm:py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              subTab === key
                ? 'bg-[#5A189A] text-white'
                : 'text-[#5C6470] hover:text-[#1A1A1A]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Criteria-Change Re-Audit & Additional Enrichment Callout */}
      {criteriaChanged && canRun && onReAuditAndEnrichScope && scopedLeads.length > 0 && (
        <div className="bg-[#FAF8FD] border border-[#5A189A]/30 rounded-lg px-4 py-3.5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="space-y-0.5">
            <div className="text-sm font-semibold text-[#1A1A1A] flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#5A189A]" />
              Scope criteria or gates updated — run additional enrichment?
            </div>
            <p className="text-xs text-[#5C6470]">
              Re-evaluate <span className="font-mono font-semibold text-[#1A1A1A]">{scopedLeads.length}</span> existing lead
              {scopedLeads.length === 1 ? '' : 's'} under the updated criteria and enrich newly qualifying or all qualifying leads (Stages 3 → 4).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setCriteriaChanged(false);
                onReAuditAndEnrichScope(scope, { skipAlreadyEnriched: true });
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#5A189A] text-white rounded-md hover:bg-[#431074] transition-opacity ${
                isPipelineRunning ? 'opacity-70' : ''
              }`}
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Enrich Newly Qualified
            </button>
            <button
              type="button"
              onClick={() => {
                setCriteriaChanged(false);
                onReAuditAndEnrichScope(scope, { skipAlreadyEnriched: false });
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-[#5A189A]/30 bg-white text-[#5A189A] rounded-md hover:bg-[#F7F2FC] transition-opacity ${
                isPipelineRunning ? 'opacity-70' : ''
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              Re-Audit &amp; Re-Enrich All ({scopedLeads.length})
            </button>
            <button
              type="button"
              onClick={() => setCriteriaChanged(false)}
              className="px-2 py-1.5 text-xs text-[#5C6470] hover:text-[#1A1A1A]"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* CONFIG & AI PROMPT TAB */}
      {subTab === 'config' && (
        <div className="space-y-4">
          {/* Post-Save Daily Effectiveness Verdict Banner */}
          {postSaveAudit && (
            <ScopeQualityPanel
              mode="post-save"
              report={postSaveAudit}
              liveChecking={checkingQuality}
              onRunLiveCheck={() => runLiveQualityAudit(undefined, true)}
              onApplyAutoFix={
                isAdmin ? (patch) => handleSave(patch) : undefined
              }
              onGenerateImprovements={
                isAdmin
                  ? (selectedRecs) => handleGenerateImprovements(selectedRecs, postSaveAudit)
                  : undefined
              }
              onApplyImprovementPlan={
                isAdmin ? (plan) => handleApplyImprovementPlan(plan, true) : undefined
              }
              onRunNow={() => onRunScope(scope)}
              onDismiss={() => setPostSaveAudit(null)}
              isPipelineRunning={isPipelineRunning}
              canRun={canRun}
            />
          )}

          {/* Language-Driven Scope Prompt Card */}
          <div className="bg-white border border-[#5A189A]/30 rounded-lg p-4 sm:p-6 space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-[#5A189A]" />
                <h2 className="text-sm sm:text-base font-semibold text-[#1A1A1A]">
                  Scope Prompt &amp; Description
                </h2>
              </div>
              {isAdmin && onApplyAiRecommendations && (
                <button
                  type="button"
                  disabled={suggesting || description.trim().length < 10}
                  onClick={handleSuggestFromDescription}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-50"
                >
                  {suggesting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Analyzing Prompt...
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-3.5 h-3.5" />
                      Suggest Sources &amp; Gates from Description
                    </>
                  )}
                </button>
              )}
            </div>

            <textarea
              rows={3}
              value={description}
              disabled={!isAdmin}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Describe in plain English who this scope targets, geography, deal profile, and who to exclude — then let AI suggest updated source URLs and gates."
              className="w-full px-3.5 py-2.5 text-sm border border-[#D1D5DB] rounded-md focus:outline-none focus:border-[#5A189A] disabled:bg-[#F9FAFB]"
            />

            <p className="text-xs text-[#5C6470]">
              Edit this prompt anytime and click <strong>Suggest Sources &amp; Gates from Description</strong> to generate tailored source URLs, directories, and qualification gates that you can review, edit, or delete before applying.
            </p>

            {suggestError && (
              <div className="p-3 text-xs text-[#DC2626] bg-[#FEF2F2] border border-[#FECACA] rounded-md">
                {suggestError}
              </div>
            )}
          </div>

          {/* Interactive AI Recommendations Review Panel */}
          {aiDraft && (
            <div className="bg-white border-2 border-[#5A189A]/40 rounded-lg p-4 sm:p-6 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#5A189A]">
                    <Sparkles className="w-3.5 h-3.5" />
                    AI Recommendations Ready — Edit, Toggle, or Delete Before Applying
                  </div>
                  <p className="text-xs text-[#374151]">{aiDraft.rationale}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setAiDraft(null)}
                  className="text-xs text-[#5C6470] hover:text-[#1A1A1A] inline-flex items-center gap-1"
                >
                  <X className="w-3.5 h-3.5" />
                  Dismiss
                </button>
              </div>

              {/* 1. Scope Metadata Suggestion */}
              <div className="p-3.5 rounded-md bg-[#F9FAFB] border border-[#E5E7EB] space-y-2.5 text-xs">
                <label className="flex items-center gap-2 font-semibold text-[#1A1A1A] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={aiDraft.applyMeta}
                    onChange={(e) =>
                      setAiDraft((prev) => (prev ? { ...prev, applyMeta: e.target.checked } : prev))
                    }
                    className="accent-[#5A189A]"
                  />
                  <span>Update Target Verticals &amp; AI Evaluator Context</span>
                </label>
                {aiDraft.applyMeta && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 pl-6">
                    <input
                      type="text"
                      value={aiDraft.targetDomain}
                      onChange={(e) =>
                        setAiDraft((prev) =>
                          prev ? { ...prev, targetDomain: e.target.value } : prev,
                        )
                      }
                      className="px-2.5 py-1.5 text-xs bg-white border border-[#E5E7EB] rounded"
                      placeholder="Target Verticals"
                    />
                    <input
                      type="text"
                      value={aiDraft.defaultPurposeCode}
                      onChange={(e) =>
                        setAiDraft((prev) =>
                          prev ? { ...prev, defaultPurposeCode: e.target.value } : prev,
                        )
                      }
                      className="px-2.5 py-1.5 text-xs font-mono bg-white border border-[#E5E7EB] rounded"
                      placeholder="Default Purpose Code (optional)"
                    />
                    <textarea
                      rows={2}
                      value={aiDraft.evaluatorPromptContext}
                      onChange={(e) =>
                        setAiDraft((prev) =>
                          prev ? { ...prev, evaluatorPromptContext: e.target.value } : prev,
                        )
                      }
                      className="md:col-span-2 px-2.5 py-1.5 text-xs bg-white border border-[#E5E7EB] rounded"
                    />
                  </div>
                )}
              </div>

              {/* 2. Recommended Built-in Directories */}
              {aiDraft.builtinIds.length > 0 && (
                <div className="space-y-2 text-xs">
                  <label className="flex items-center gap-2 font-semibold text-[#1A1A1A] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={aiDraft.applyBuiltins}
                      onChange={(e) =>
                        setAiDraft((prev) =>
                          prev ? { ...prev, applyBuiltins: e.target.checked } : prev,
                        )
                      }
                      className="accent-[#5A189A]"
                    />
                    <span>
                      Update Built-In Directories ({aiDraft.builtinIds.length} recommended)
                    </span>
                  </label>
                  {aiDraft.applyBuiltins && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pl-6">
                      {aiDraft.builtinIds.map((id) => {
                        const def = BUILTIN_DISCOVERY_SOURCES.find((s) => s.id === id);
                        if (!def) return null;
                        return (
                          <div
                            key={id}
                            className="p-2 rounded border border-[#E5E7EB] bg-white flex items-start justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <div className="font-medium text-[#1A1A1A]">{def.name}</div>
                              <div className="text-[11px] text-[#5C6470]">
                                {aiDraft.builtinReasons[id] || def.description}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                setAiDraft((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        builtinIds: prev.builtinIds.filter((x) => x !== id),
                                      }
                                    : prev,
                                )
                              }
                              className="text-[#8A929E] hover:text-[#DC2626] shrink-0"
                              title="Remove directory"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* 3. Suggested Source URLs */}
              <div className="space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-[#1A1A1A]">
                      Verified Working Source URLs ({aiDraft.sources.filter((s) => s.selected).length}/
                      {aiDraft.sources.length} selected)
                    </span>
                    {aiDraft.droppedBrokenUrlsCount > 0 && (
                      <span className="text-[11px] text-[#5C6470]">
                        ({aiDraft.droppedBrokenUrlsCount} broken/unreachable URL{aiDraft.droppedBrokenUrlsCount > 1 ? 's' : ''} auto-filtered)
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const nextIdx = aiDraft.sources.length;
                      setAiDraft((prev) =>
                        prev
                          ? {
                              ...prev,
                              sources: [
                                ...prev.sources,
                                {
                                  name: 'Custom Directory',
                                  endpointUrl: 'https://',
                                  accessPattern: 'SSR_HTML',
                                  reason: 'Added manually',
                                  selected: true,
                                },
                              ],
                            }
                          : prev,
                      );
                      setEditingAiSrcIdx(nextIdx);
                    }}
                    className="inline-flex items-center gap-1 text-[#5A189A] font-medium hover:underline"
                  >
                    <Plus className="w-3 h-3" />
                    Add URL
                  </button>
                </div>

                <div className="divide-y divide-[#F0F1F4] border border-[#E5E7EB] rounded-md">
                  {aiDraft.sources.map((src, idx) => (
                    <div key={idx} className="p-2.5 flex items-start justify-between gap-2.5">
                      {editingAiSrcIdx === idx ? (
                        <div className="flex-1 grid grid-cols-1 md:grid-cols-2 gap-2">
                          <input
                            type="text"
                            value={src.name}
                            onChange={(e) =>
                              setAiDraft((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      sources: prev.sources.map((s, i) =>
                                        i === idx ? { ...s, name: e.target.value } : s,
                                      ),
                                    }
                                  : prev,
                              )
                            }
                            className="px-2.5 py-1 text-xs border border-[#E5E7EB] rounded"
                          />
                          <div className="flex gap-2">
                            <input
                              type="url"
                              value={src.endpointUrl}
                              onChange={(e) =>
                                setAiDraft((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        sources: prev.sources.map((s, i) =>
                                          i === idx ? { ...s, endpointUrl: e.target.value } : s,
                                        ),
                                      }
                                    : prev,
                                )
                              }
                              className="flex-1 px-2.5 py-1 text-xs border border-[#E5E7EB] rounded"
                            />
                            <button
                              type="button"
                              onClick={() => setEditingAiSrcIdx(null)}
                              className="px-2.5 py-1 bg-[#5A189A] text-white rounded text-xs"
                            >
                              Done
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <label className="flex items-start gap-2 cursor-pointer flex-1 min-w-0">
                            <input
                              type="checkbox"
                              checked={src.selected}
                              onChange={() =>
                                setAiDraft((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        sources: prev.sources.map((s, i) =>
                                          i === idx ? { ...s, selected: !s.selected } : s,
                                        ),
                                      }
                                    : prev,
                                )
                              }
                              className="mt-0.5 accent-[#5A189A]"
                            />
                            <div className="min-w-0">
                              <div className="font-medium text-[#1A1A1A] flex flex-wrap items-center gap-1.5">
                                <span>{src.name}</span>
                                {src.verifiedHttpStatus && (
                                  <span className="text-[10px] font-mono font-semibold text-[#15803D]">
                                    Verified Working (HTTP {src.verifiedHttpStatus})
                                  </span>
                                )}
                              </div>
                              <div className="text-[#5A189A] truncate">{src.endpointUrl}</div>
                              {src.reason && (
                                <div className="text-[11px] text-[#5C6470]">{src.reason}</div>
                              )}
                            </div>
                          </label>
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => setEditingAiSrcIdx(idx)}
                              className="text-[#5C6470] hover:text-[#5A189A]"
                              title="Edit URL"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setAiDraft((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        sources: prev.sources.filter((_, i) => i !== idx),
                                      }
                                    : prev,
                                )
                              }
                              className="text-[#8A929E] hover:text-[#DC2626]"
                              title="Delete URL"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  ))}
                  {aiDraft.sources.length === 0 && (
                    <div className="p-3 text-center text-[#5C6470]">No external URLs suggested.</div>
                  )}
                </div>
              </div>

              {/* 4. Suggested Gates & Rules */}
              <div className="space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-[#1A1A1A]">
                    Suggested Gates &amp; Checks ({aiDraft.rules.filter((r) => r.selected).length}/
                    {aiDraft.rules.length} selected)
                  </span>
                  <div className="flex items-center gap-3">
                    <div className="inline-flex p-0.5 bg-[#F5F6F8] border border-[#E5E7EB] rounded text-[11px]">
                      <button
                        type="button"
                        onClick={() =>
                          setAiDraft((prev) => (prev ? { ...prev, rulesMode: 'merge' } : prev))
                        }
                        className={`px-2 py-0.5 rounded font-medium ${
                          aiDraft.rulesMode === 'merge'
                            ? 'bg-white text-[#5A189A] shadow-xs'
                            : 'text-[#5C6470]'
                        }`}
                      >
                        Add to existing ({scopedRules.length})
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setAiDraft((prev) => (prev ? { ...prev, rulesMode: 'replace' } : prev))
                        }
                        className={`px-2 py-0.5 rounded font-medium ${
                          aiDraft.rulesMode === 'replace'
                            ? 'bg-white text-[#5A189A] shadow-xs'
                            : 'text-[#5C6470]'
                        }`}
                      >
                        Replace existing gates
                      </button>
                    </div>
                  </div>
                </div>

                <div className="max-h-72 overflow-y-auto divide-y divide-[#F0F1F4] border border-[#E5E7EB] rounded-md">
                  {aiDraft.rules.map((r, idx) => (
                    <div key={idx} className="p-2.5 flex items-start justify-between gap-2.5">
                      {editingAiRuleIdx === idx ? (
                        <div className="flex-1 space-y-1.5">
                          <div className="grid grid-cols-1 md:grid-cols-4 gap-1.5">
                            <select
                              value={r.category}
                              onChange={(e) =>
                                setAiDraft((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        rules: prev.rules.map((item, i) =>
                                          i === idx
                                            ? { ...item, category: e.target.value as GateRuleCategory }
                                            : item,
                                        ),
                                      }
                                    : prev,
                                )
                              }
                              className="px-2 py-1 text-xs border border-[#E5E7EB] rounded bg-white"
                            >
                              {(Object.keys(RULE_CATEGORY_LABELS) as GateRuleCategory[]).map((c) => (
                                <option key={c} value={c}>
                                  {RULE_CATEGORY_LABELS[c]}
                                </option>
                              ))}
                            </select>
                            <input
                              type="text"
                              value={r.code}
                              onChange={(e) =>
                                setAiDraft((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        rules: prev.rules.map((item, i) =>
                                          i === idx
                                            ? { ...item, code: e.target.value.toUpperCase() }
                                            : item,
                                        ),
                                      }
                                    : prev,
                                )
                              }
                              className="px-2 py-1 text-xs font-mono border border-[#E5E7EB] rounded"
                            />
                            <input
                              type="text"
                              value={r.name}
                              onChange={(e) =>
                                setAiDraft((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        rules: prev.rules.map((item, i) =>
                                          i === idx ? { ...item, name: e.target.value } : item,
                                        ),
                                      }
                                    : prev,
                                )
                              }
                              className="md:col-span-2 px-2 py-1 text-xs border border-[#E5E7EB] rounded"
                            />
                          </div>
                          <div className="flex gap-1.5">
                            <input
                              type="text"
                              value={r.description}
                              onChange={(e) =>
                                setAiDraft((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        rules: prev.rules.map((item, i) =>
                                          i === idx
                                            ? { ...item, description: e.target.value }
                                            : item,
                                        ),
                                      }
                                    : prev,
                                )
                              }
                              className="flex-1 px-2 py-1 text-xs border border-[#E5E7EB] rounded"
                            />
                            <button
                              type="button"
                              onClick={() => setEditingAiRuleIdx(null)}
                              className="px-2.5 py-1 bg-[#5A189A] text-white rounded text-xs"
                            >
                              Done
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <label className="flex items-start gap-2 cursor-pointer flex-1 min-w-0">
                            <input
                              type="checkbox"
                              checked={r.selected}
                              onChange={() =>
                                setAiDraft((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        rules: prev.rules.map((item, i) =>
                                          i === idx ? { ...item, selected: !item.selected } : item,
                                        ),
                                      }
                                    : prev,
                                )
                              }
                              className="mt-0.5 accent-[#5A189A]"
                            />
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-mono font-semibold text-[#5A189A]">
                                  {r.code}
                                </span>
                                <span className="font-mono text-[10px] text-[#5C6470]">
                                  {r.category}
                                </span>
                                <span className="font-medium text-[#1A1A1A]">{r.name}</span>
                              </div>
                              <div className="text-[11px] text-[#5C6470]">{r.description}</div>
                            </div>
                          </label>
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => setEditingAiRuleIdx(idx)}
                              className="text-[#5C6470] hover:text-[#5A189A]"
                              title="Edit gate"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setAiDraft((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        rules: prev.rules.filter((_, i) => i !== idx),
                                      }
                                    : prev,
                                )
                              }
                              className="text-[#8A929E] hover:text-[#DC2626]"
                              title="Delete gate"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-[#F0F1F4]">
                <button
                  type="button"
                  onClick={() => setAiDraft(null)}
                  className="px-3.5 py-2 text-xs font-medium border border-[#E5E7EB] bg-white rounded-md text-[#5C6470]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={applyingAi}
                  onClick={handleApplyAiDraft}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-50"
                >
                  {applyingAi ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Applying...
                    </>
                  ) : (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      Apply Selected Recommendations
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          {/* Core Scope Settings & Collapsible Run Defaults */}
          <div className="bg-white border border-[#E5E7EB] rounded-lg p-4 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#1A1A1A]">Scope Settings</h2>
              <button
                type="button"
                onClick={() => setShowAdvancedDefaults((v) => !v)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#5C6470] hover:text-[#5A189A]"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                {showAdvancedDefaults ? 'Hide run defaults' : 'Run defaults & concurrency'}
                {showAdvancedDefaults ? (
                  <ChevronUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <label className="space-y-1">
                <span className="text-xs font-medium text-[#5C6470]">Scope Name</span>
                <input
                  type="text"
                  value={name}
                  disabled={!isAdmin}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-[#E5E7EB] rounded-md focus:outline-none focus:border-[#5A189A] disabled:bg-[#F9FAFB]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-xs font-medium text-[#5C6470]">Target Verticals</span>
                <input
                  type="text"
                  value={targetDomain}
                  disabled={!isAdmin}
                  onChange={(e) => setTargetDomain(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-[#E5E7EB] rounded-md focus:outline-none focus:border-[#5A189A] disabled:bg-[#F9FAFB]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-xs font-medium text-[#5C6470]">Status</span>
                <select
                  value={status}
                  disabled={!isAdmin}
                  onChange={(e) => setStatus(e.target.value as ScopeStatus)}
                  className="w-full px-3 py-2 text-sm border border-[#E5E7EB] rounded-md bg-white focus:outline-none focus:border-[#5A189A] disabled:bg-[#F9FAFB]"
                >
                  <option value="active">Active</option>
                  <option value="paused">Paused</option>
                  <option value="archived">Archived</option>
                </select>
              </label>
            </div>

            {/* Target Audience Multi-Select & Per-Scope Daily Email Target */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="md:col-span-2">
                <TargetAudienceMultiSelect
                  value={targetAudiences}
                  onChange={setTargetAudiences}
                  disabled={!isAdmin}
                  label="Target Audience (Multi-Select)"
                  helperText="Choose Businesses, Individuals, Decision-Makers, or add custom categories for this scope."
                />
              </div>
              <label className="space-y-1.5">
                <span className="text-xs font-medium text-[#5C6470]">
                  Daily Email Contacts Goal
                </span>
                <input
                  type="number"
                  min={1}
                  max={5000}
                  value={dailyEmailTarget}
                  disabled={!isAdmin}
                  onChange={(e) =>
                    setDailyEmailTarget(
                      Math.min(5000, Math.max(1, Number(e.target.value) || 50)),
                    )
                  }
                  className="w-full px-3 py-2 text-sm font-mono border border-[#E5E7EB] rounded-md focus:outline-none focus:border-[#5A189A] disabled:bg-[#F9FAFB]"
                />
                <span className="block text-[11px] text-[#5C6470]">
                  Per-scope daily target (1–5000). Not restricted to 50.
                </span>
              </label>
            </div>

            <CompetitorsInput
              value={competitors}
              onChange={setCompetitors}
              disabled={!isAdmin}
            />

            <label className="block space-y-1">
              <span className="text-xs font-medium text-[#5C6470]">
                Custom AI Evaluate (Plain-English Conditions)
              </span>
              <textarea
                rows={3}
                value={evaluatorPromptContext}
                disabled={!isAdmin}
                onChange={(e) => setEvaluatorPromptContext(e.target.value)}
                placeholder="Plain-English qualification criteria, purpose code conditions, and exclusions for the AI evaluator..."
                className="w-full px-3 py-2 text-sm border border-[#E5E7EB] rounded-md focus:outline-none focus:border-[#5A189A] disabled:bg-[#F9FAFB]"
              />
            </label>

            {showAdvancedDefaults && (
              <div className="space-y-4 pt-3 border-t border-[#F0F1F4]">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <label className="space-y-1">
                    <span className="text-xs font-medium text-[#5C6470]">AI Mode</span>
                    <select
                      value={aiMode}
                      disabled={!isAdmin}
                      onChange={(e) => setAiMode(e.target.value as AiEvaluationMode)}
                      className="w-full px-3 py-2 text-sm border border-[#E5E7EB] rounded-md bg-white"
                    >
                      <option value="lite_hybrid">Flash-Lite Hybrid</option>
                      <option value="lite_full">Flash-Lite Full</option>
                      <option value="hydrogen_deep">Hydrogen Deep</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="text-xs font-medium text-[#5C6470]">
                      Target Leads / Run (10–500)
                    </span>
                    <input
                      type="number"
                      min={10}
                      max={500}
                      value={maxLeadsPerRun}
                      disabled={!isAdmin}
                      onChange={(e) =>
                        setMaxLeadsPerRun(
                          Math.min(500, Math.max(10, Number(e.target.value) || 100)),
                        )
                      }
                      className="w-full px-3 py-2 text-sm font-mono border border-[#E5E7EB] rounded-md"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-xs font-medium text-[#5C6470]">
                      Worker Concurrency (1–5)
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={5}
                      value={concurrency}
                      disabled={!isAdmin}
                      onChange={(e) =>
                        setConcurrency(Math.min(5, Math.max(1, Number(e.target.value) || 5)))
                      }
                      className="w-full px-3 py-2 text-sm font-mono border border-[#E5E7EB] rounded-md"
                    />
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-6 text-sm">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={!isAdmin}
                      checked={autoEnrichTier1And2}
                      onChange={(e) => setAutoEnrichTier1And2(e.target.checked)}
                    />
                    <span>Auto-Enrich Qualified Leads</span>
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={!isAdmin}
                      checked={enableSearchGrounding}
                      onChange={(e) => setEnableSearchGrounding(e.target.checked)}
                    />
                    <span>Search Grounding</span>
                  </label>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-[#F0F1F4]">
              <div className="text-xs text-[#5C6470]">
                {savedMsg ? (
                  <span className="text-[#16A34A] font-medium">{savedMsg}</span>
                ) : (
                  <span>
                    Goal: {dailyEmailTarget} emails/day · {maxLeadsPerRun} leads/run · {targetAudiences.length} audience categor{targetAudiences.length === 1 ? 'y' : 'ies'} · {autoEnrichTier1And2 ? 'Auto-enrich on' : 'Manual enrich'}
                  </span>
                )}
              </div>
              {isAdmin ? (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => handleSave()}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-50"
                >
                  <Save className="w-4 h-4" />
                  {saving ? 'Saving & Checking...' : 'Save Changes'}
                </button>
              ) : (
                <span className="text-xs text-[#5C6470]">
                  View-only configuration (Admin required to edit scope settings)
                </span>
              )}
            </div>
          </div>

          {/* Continuous Scope Quality Check During Config */}
          <ScopeQualityPanel
            mode="config"
            report={liveQualityAudit || deterministicQualityReport}
            liveChecking={checkingQuality}
            onRunLiveCheck={() => runLiveQualityAudit(undefined, false)}
            onApplyAutoFix={
              isAdmin
                ? (patch) => {
                    if (patch.status !== undefined) setStatus(patch.status);
                    if (patch.maxLeadsPerRun !== undefined) setMaxLeadsPerRun(patch.maxLeadsPerRun);
                    if (patch.concurrency !== undefined) setConcurrency(patch.concurrency);
                    if (patch.autoEnrichTier1And2 !== undefined) {
                      setAutoEnrichTier1And2(patch.autoEnrichTier1And2);
                    }
                    if (patch.enableSearchGrounding !== undefined) {
                      setEnableSearchGrounding(patch.enableSearchGrounding);
                    }
                    setShowAdvancedDefaults(true);
                  }
                : undefined
            }
            onGenerateImprovements={
              isAdmin
                ? (selectedRecs) =>
                    handleGenerateImprovements(
                      selectedRecs,
                      liveQualityAudit || deterministicQualityReport,
                    )
                : undefined
            }
            onApplyImprovementPlan={
              isAdmin ? (plan) => handleApplyImprovementPlan(plan, false) : undefined
            }
          />
        </div>
      )}

      {/* GATE RULES TAB (with Inline Add / Edit / Delete) */}
      {subTab === 'rules' && (
        <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#E5E7EB] flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-semibold text-[#1A1A1A]">
              Active Rules for {scope.name} ({scopedRules.length})
            </span>
            <div className="flex flex-wrap items-center gap-2.5">
              {canRun && onReAuditAndEnrichScope && scopedLeads.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    onReAuditAndEnrichScope(scope, { skipAlreadyEnriched: false })
                  }
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-[#5A189A]/30 bg-[#F7F2FC] text-[#5A189A] rounded-md hover:bg-[#EFE6FA] transition-opacity ${
                    isPipelineRunning ? 'opacity-70' : ''
                  }`}
                  title={
                    isPipelineRunning
                      ? 'Another background job is active — click to view status'
                      : 'Re-evaluate scope leads under current rules and run additional enrichment'
                  }
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Re-Audit &amp; Enrich ({scopedLeads.length})
                </button>
              )}
              {isAdmin && onSaveRule && (
                <button
                  type="button"
                  onClick={() => {
                    if (showAddRule && !editingRuleId) resetRuleForm();
                    else {
                      resetRuleForm();
                      setShowAddRule(true);
                    }
                  }}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-[#1A1A1A] text-white rounded-md hover:bg-[#333333]"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Gate / Check
                </button>
              )}
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => onNavigate('rules', { scopeId: scope.scopeId })}
                  className="text-xs font-medium text-[#5A189A] hover:underline"
                >
                  Open Full Rule Engine
                </button>
              )}
            </div>
          </div>

          {showAddRule && isAdmin && onSaveRule && (
            <div className="p-4 border-b border-[#E5E7EB] bg-[#5A189A]/[0.02] space-y-2.5">
              <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
                <select
                  value={ruleFormCat}
                  onChange={(e) => setRuleFormCat(e.target.value as GateRuleCategory)}
                  className="px-2.5 py-1.5 text-xs border border-[#E5E7EB] rounded bg-white"
                >
                  {(Object.keys(RULE_CATEGORY_LABELS) as GateRuleCategory[]).map((c) => (
                    <option key={c} value={c}>
                      {RULE_CATEGORY_LABELS[c]}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  placeholder="Code (auto if blank)"
                  value={ruleFormCode}
                  onChange={(e) => setRuleFormCode(e.target.value)}
                  className="px-2.5 py-1.5 text-xs font-mono border border-[#E5E7EB] rounded bg-white"
                />
                <input
                  type="text"
                  placeholder="Gate or Check Name"
                  value={ruleFormName}
                  onChange={(e) => setRuleFormName(e.target.value)}
                  className="md:col-span-2 px-2.5 py-1.5 text-xs border border-[#E5E7EB] rounded bg-white"
                />
              </div>
              <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
                <input
                  type="text"
                  placeholder="Description / qualification criteria"
                  value={ruleFormDesc}
                  onChange={(e) => setRuleFormDesc(e.target.value)}
                  className="md:col-span-3 px-2.5 py-1.5 text-xs border border-[#E5E7EB] rounded bg-white"
                />
                <input
                  type="text"
                  placeholder="Purpose code (optional)"
                  value={ruleFormPurpose}
                  onChange={(e) => setRuleFormPurpose(e.target.value)}
                  className="px-2.5 py-1.5 text-xs font-mono border border-[#E5E7EB] rounded bg-white"
                />
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={savingRule || !ruleFormName.trim()}
                  onClick={submitRuleForm}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-[#5A189A] text-white rounded hover:bg-[#431074] disabled:opacity-40"
                >
                  <Check className="w-3.5 h-3.5" />
                  {savingRule ? 'Saving...' : editingRuleId ? 'Update Rule' : 'Save Rule'}
                </button>
                <button
                  type="button"
                  onClick={resetRuleForm}
                  className="px-3 py-1.5 text-xs border border-[#E5E7EB] bg-white rounded text-[#5C6470]"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          <div className="divide-y divide-[#F0F1F4]">
            {scopedRules.map((rule) => (
              <div key={rule.ruleId} className="px-5 py-3 flex items-center justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-[#1A1A1A]">
                    <span className="font-mono text-[#5A189A] mr-2">{rule.code}</span>
                    <span className="font-mono text-[10px] uppercase text-[#5C6470] mr-2">
                      {rule.category}
                    </span>
                    {rule.name}
                  </div>
                  <div className="text-xs text-[#5C6470] truncate">{rule.description}</div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {isAdmin && onSaveRule && (
                    <button
                      type="button"
                      onClick={() => startEditExistingRule(rule)}
                      className="p-1 text-[#5C6470] hover:text-[#5A189A]"
                      title="Edit Rule"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                  )}
                  {isAdmin && onDeleteRule && (
                    <button
                      type="button"
                      onClick={async () => {
                        await onDeleteRule(rule.ruleId);
                        setCriteriaChanged(true);
                      }}
                      className="p-1 text-[#8A929E] hover:text-[#DC2626]"
                      title="Delete Rule"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={!isAdmin}
                    onClick={async () => {
                      if (!isAdmin) return;
                      await onToggleRule(rule);
                      setCriteriaChanged(true);
                    }}
                    className={`px-3 py-1 text-xs font-medium rounded border shrink-0 disabled:opacity-70 disabled:cursor-default ${
                      rule.enabled
                        ? 'border-[#16A34A]/30 text-[#16A34A] bg-[#16A34A]/5'
                        : 'border-[#E5E7EB] text-[#5C6470] bg-[#F5F6F8]'
                    }`}
                  >
                    {rule.enabled ? 'Enabled' : 'Disabled'}
                  </button>
                </div>
              </div>
            ))}
            {scopedRules.length === 0 && (
              <div className="p-8 text-center text-xs text-[#5C6470]">
                No rules configured yet. Use <strong>Config &amp; AI Prompt</strong> to generate gates from your description or click <strong>Add Gate / Check</strong>.
              </div>
            )}
          </div>
        </div>
      )}

      {/* CATALOGUES TAB (with Inline Add / Edit / Delete Custom Source URLs) */}
      {subTab === 'catalogues' &&
        (() => {
          const activeBuiltinIds = (scope.enabledSources || []).filter((id) =>
            ALL_BUILTIN_SOURCE_IDS.includes(id),
          );
          const toggleBuiltin = (sourceId: string) => {
            if (!isAdmin) return;
            const next = activeBuiltinIds.includes(sourceId)
              ? activeBuiltinIds.filter((id) => id !== sourceId)
              : [...activeBuiltinIds, sourceId];
            onUpdateScope(scope.scopeId, { enabledSources: next });
          };

          return (
            <div className="bg-white border border-[#E5E7EB] rounded-lg p-5 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-sm font-semibold text-[#1A1A1A]">
                    Discovery Catalogues ({activeBuiltinIds.length}/{BUILTIN_DISCOVERY_SOURCES.length}{' '}
                    Built-In · {scopedCustomSources.filter((c) => c.enabled).length} Custom URLs)
                  </span>
                  <p className="text-xs text-[#5C6470] mt-0.5">
                    Toggle built-in directories or add, edit, and remove custom source URLs directly here.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  {isAdmin && onSaveCustomSource && (
                    <button
                      type="button"
                      onClick={() => {
                        if (showAddSource && !editingSourceId) resetSourceForm();
                        else {
                          resetSourceForm();
                          setShowAddSource(true);
                        }
                      }}
                      className="inline-flex items-center gap-1 px-3 py-1.5 font-medium bg-[#1A1A1A] text-white rounded-md hover:bg-[#333333]"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add Source URL
                    </button>
                  )}
                  {isAdmin && (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateScope(scope.scopeId, {
                            enabledSources: [...ALL_BUILTIN_SOURCE_IDS],
                          })
                        }
                        className="font-medium text-[#5A189A] hover:underline"
                      >
                        Select all
                      </button>
                      <span className="text-[#D1D5DB]">·</span>
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateScope(scope.scopeId, {
                            enabledSources: [],
                          })
                        }
                        className="font-medium text-[#5C6470] hover:text-[#1A1A1A] hover:underline"
                      >
                        Clear
                      </button>
                      <span className="text-[#D1D5DB]">·</span>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => onNavigate('sources', { scopeId: scope.scopeId })}
                    className="font-medium text-[#5A189A] hover:underline"
                  >
                    Open Source Catalogues
                  </button>
                </div>
              </div>

              {showAddSource && isAdmin && onSaveCustomSource && (
                <div className="p-3.5 rounded-md border border-[#5A189A]/30 bg-[#5A189A]/[0.02] space-y-2.5">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    <input
                      type="text"
                      placeholder="Source Name"
                      value={srcFormName}
                      onChange={(e) => setSrcFormName(e.target.value)}
                      className="px-3 py-1.5 text-xs bg-white border border-[#E5E7EB] rounded-md"
                    />
                    <input
                      type="url"
                      placeholder="https://directory-or-source-url..."
                      value={srcFormUrl}
                      onChange={(e) => setSrcFormUrl(e.target.value)}
                      className="px-3 py-1.5 text-xs bg-white border border-[#E5E7EB] rounded-md"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={savingSource || !srcFormName.trim() || !srcFormUrl.trim()}
                      onClick={submitSourceForm}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-40"
                    >
                      <Check className="w-3.5 h-3.5" />
                      {savingSource
                        ? 'Saving...'
                        : editingSourceId
                          ? 'Update Source'
                          : 'Save Source URL'}
                    </button>
                    <button
                      type="button"
                      onClick={resetSourceForm}
                      className="px-3 py-1.5 text-xs border border-[#E5E7EB] bg-white rounded-md text-[#5C6470]"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {scopedCustomSources.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-[#1A1A1A]">
                    Custom &amp; AI-Suggested Source URLs ({scopedCustomSources.length})
                  </div>
                  <div className="divide-y divide-[#F0F1F4] border border-[#E5E7EB] rounded-md">
                    {scopedCustomSources.map((cs) => (
                      <div
                        key={cs.sourceId}
                        className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="font-medium text-[#1A1A1A] truncate">{cs.name}</div>
                          {cs.endpointUrl ? (
                            <a
                              href={cs.endpointUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-[#5A189A] hover:underline truncate max-w-full"
                            >
                              <span className="truncate">{cs.endpointUrl}</span>
                              <ExternalLink className="w-3 h-3 shrink-0" />
                            </a>
                          ) : (
                            <div className="text-[#5C6470] font-mono">{cs.accessPattern}</div>
                          )}
                        </div>
                        <div className="flex items-center gap-2.5 shrink-0">
                          {isAdmin && onSaveCustomSource && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingSourceId(cs.sourceId);
                                setSrcFormName(cs.name);
                                setSrcFormUrl(cs.endpointUrl || '');
                                setShowAddSource(true);
                              }}
                              className="text-[#5C6470] hover:text-[#5A189A]"
                              title="Edit Source"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {isAdmin && onDeleteCustomSource && (
                            <button
                              type="button"
                              onClick={() => onDeleteCustomSource(cs.sourceId)}
                              className="text-[#8A929E] hover:text-[#DC2626]"
                              title="Delete Source"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <span
                            className={`font-mono font-semibold ${
                              cs.enabled ? 'text-[#16A34A]' : 'text-[#8A929E]'
                            }`}
                          >
                            {cs.enabled ? 'Active' : 'Paused'}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {BUILTIN_DISCOVERY_SOURCES.map((src) => {
                  const checked = activeBuiltinIds.includes(src.id);
                  return (
                    <label
                      key={src.id}
                      className={`flex items-start gap-2.5 p-3 rounded border transition-colors ${
                        checked
                          ? 'border-[#5A189A]/45 bg-[#5A189A]/[0.03]'
                          : 'border-[#E5E7EB] bg-white opacity-65'
                      } ${isAdmin ? 'cursor-pointer' : 'cursor-default'}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!isAdmin}
                        onChange={() => toggleBuiltin(src.id)}
                        aria-label={src.name}
                        className="mt-0.5 accent-[#5A189A]"
                      />
                      <div className="text-xs min-w-0">
                        <div className="font-medium text-[#1A1A1A]">{src.name}</div>
                        <div className="text-[#5C6470] font-mono">
                          {src.accessPattern} · {checked ? 'Active' : 'Removed'}
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>
          );
        })()}

      {/* RUNS & RECORDS TAB */}
      {subTab === 'runs' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#E5E7EB] flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-[#1A1A1A]">
                Scoped Runs ({scopedRuns.length})
              </span>
              {bulkDeleteProgress && (
                <span className="inline-flex items-center gap-1.5 text-xs font-mono text-[#DC2626]">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Deleting {bulkDeleteProgress.completed}/{bulkDeleteProgress.total}...
                </span>
              )}
            </div>
            <div className="divide-y divide-[#F0F1F4]">
              {scopedRuns.slice(0, 12).map((run) => {
                const runLeads = selectLeadsForScopeRun(scopedLeads, scope.scopeId, run.runId);
                const runDeleteSummary = computeBulkDeleteSummary(
                  runLeads,
                  runLeads.map((l) => l.leadId),
                  (l) => (canDeleteLead ? canDeleteLead(l) : false),
                );
                const isConfirmingRun = confirmDeleteRunId === run.runId;

                return (
                  <div
                    key={run.runId}
                    className="px-5 py-3 hover:bg-[#F9FAFB] space-y-2 text-xs"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <button
                        type="button"
                        onClick={() =>
                          onNavigate('audit-trail', { scopeId: scope.scopeId, runId: run.runId })
                        }
                        className="text-left min-w-0 flex-1"
                      >
                        <div className="font-mono font-medium text-[#1A1A1A] hover:text-[#5A189A] truncate">
                          {run.runId}
                        </div>
                        <div className="text-[#5C6470] mt-0.5">
                          {formatShortDateTime(run.createdAt)} · {run.discoveredCount} discovered ·{' '}
                          {run.tier1Count + run.tier2Count} qualified ·{' '}
                          <span className="font-mono font-medium text-[#1A1A1A]">
                            {runLeads.length} active lead{runLeads.length === 1 ? '' : 's'}
                          </span>
                        </div>
                      </button>
                      <span className="font-mono font-semibold text-[#5A189A] shrink-0">
                        {run.status}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <button
                        type="button"
                        onClick={() =>
                          onNavigate('leads', { scopeId: scope.scopeId, runId: run.runId })
                        }
                        className="text-[11px] font-medium text-[#5A189A] hover:underline"
                      >
                        View Run Leads ({runLeads.length})
                      </button>
                      <span className="text-[#D1D5DB]">·</span>
                      <button
                        type="button"
                        onClick={() =>
                          onNavigate('audit-trail', { scopeId: scope.scopeId, runId: run.runId })
                        }
                        className="text-[11px] font-medium text-[#5C6470] hover:text-[#1A1A1A]"
                      >
                        Audit Trail
                      </button>
                      {canRun && onReAuditAndEnrichScope && runLeads.length > 0 && (
                        <>
                          <span className="text-[#D1D5DB]">·</span>
                          <button
                            type="button"
                            onClick={() =>
                              onReAuditAndEnrichScope(scope, {
                                skipAlreadyEnriched: false,
                                targetLeadIds: runLeads.map((l) => l.leadId),
                                label: `run ${run.runId}`,
                              })
                            }
                            className={`inline-flex items-center gap-1 text-[11px] font-medium text-[#5A189A] hover:underline transition-opacity ${
                              isPipelineRunning || Boolean(bulkDeleteProgress) ? 'opacity-70' : ''
                            }`}
                          >
                            <RefreshCw className="w-3 h-3" />
                            Re-Audit &amp; Enrich
                          </button>
                        </>
                      )}
                      {onDeleteLeadsBulk && runDeleteSummary.deletableLeads.length > 0 && (
                        <>
                          <span className="text-[#D1D5DB]">·</span>
                          {isConfirmingRun ? (
                            <span className="inline-flex items-center gap-1.5">
                              <span className="text-[11px] font-medium text-[#DC2626]">
                                Delete {runDeleteSummary.deletableLeads.length}?
                              </span>
                              <button
                                type="button"
                                disabled={Boolean(bulkDeleteProgress)}
                                onClick={async () => {
                                  setConfirmDeleteRunId(null);
                                  await onDeleteLeadsBulk(
                                    runDeleteSummary.deletableLeads,
                                    `run ${run.runId}`,
                                  );
                                }}
                                className="px-1.5 py-0.5 text-[11px] font-semibold bg-[#DC2626] text-white rounded hover:bg-[#B91C1C]"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteRunId(null)}
                                className="text-[11px] text-[#5C6470] hover:text-[#1A1A1A]"
                              >
                                Cancel
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={Boolean(bulkDeleteProgress)}
                              onClick={() => setConfirmDeleteRunId(run.runId)}
                              className="inline-flex items-center gap-1 text-[11px] font-medium text-[#DC2626] hover:underline disabled:opacity-40"
                            >
                              <Trash2 className="w-3 h-3" />
                              Delete Run Leads ({runDeleteSummary.deletableLeads.length})
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
              {scopedRuns.length === 0 && (
                <div className="p-6 text-xs text-[#5C6470] text-center">No runs yet.</div>
              )}
            </div>
          </div>

          <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#E5E7EB] flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-[#1A1A1A]">
                Recent Harvested Records ({scopedLeads.length})
              </span>
              {scopedLeads.length > 0 && (
                <button
                  type="button"
                  onClick={() => onNavigate('leads', { scopeId: scope.scopeId })}
                  className="text-xs font-medium text-[#5A189A] hover:underline"
                >
                  Bulk Manage All →
                </button>
              )}
            </div>
            <div className="divide-y divide-[#F0F1F4]">
              {scopedLeads.slice(0, 12).map((lead) => {
                const rowDeletable = Boolean(
                  onDeleteLead && (canDeleteLead ? canDeleteLead(lead) : false),
                );
                const isRowDeleting = Boolean(deletingLeadIds[lead.leadId]);
                const isConfirmingRow = confirmDeleteRecordId === lead.leadId;

                return (
                  <div
                    key={lead.leadId}
                    className="px-5 py-3 hover:bg-[#F9FAFB] flex items-center justify-between gap-3 text-xs"
                  >
                    <button
                      type="button"
                      onClick={() => onSelectLead(lead)}
                      className="text-left min-w-0 flex-1"
                    >
                      <div className="font-medium text-[#1A1A1A] truncate">{lead.companyName}</div>
                      <div className="font-mono text-[#5C6470] truncate">{lead.domain}</div>
                    </button>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono font-medium text-[#1A1A1A]">
                        {lead.qualificationTier}
                      </span>
                      {rowDeletable && (
                        isConfirmingRow ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={isRowDeleting}
                              onClick={async () => {
                                setConfirmDeleteRecordId(null);
                                await onDeleteLead?.(lead);
                              }}
                              className="px-2 py-0.5 text-[11px] font-semibold bg-[#DC2626] text-white rounded hover:bg-[#B91C1C]"
                            >
                              Delete
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteRecordId(null)}
                              className="px-1 text-[11px] text-[#5C6470] hover:text-[#1A1A1A]"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={isRowDeleting || Boolean(bulkDeleteProgress)}
                            onClick={() => setConfirmDeleteRecordId(lead.leadId)}
                            className="p-1 text-[#8A929E] hover:text-[#DC2626] rounded hover:bg-red-50 disabled:opacity-40"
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
                );
              })}
              {scopedLeads.length === 0 && (
                <div className="p-6 text-xs text-[#5C6470] text-center">No records yet.</div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
