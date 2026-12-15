import {
  Check,
  ChevronDown,
  ChevronUp,
  CopyPlus,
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
import { useEffect, useMemo, useState } from 'react';
import { apiFetchJson } from '../lib/safeJson.ts';
import {
  ALL_BUILTIN_SOURCE_IDS,
  BUILTIN_DISCOVERY_SOURCES,
  SCOPE_TEMPLATES,
  type GateRuleTemplateSeed,
} from '../shared/catalog.ts';
import { evaluateScopeQualityDeterministic } from '../shared/scopeQuality.ts';
import type {
  AiEvaluationMode,
  AiScopeBlueprint,
  CustomAccessPattern,
  CustomSourceRecord,
  DailyConfigRecord,
  GateRuleCategory,
  HarvestScopeRecord,
  ModelPolicyConfig,
  ScopeImprovementPlan,
  ScopeQualityAuditReport,
  ScopeQualityAutoFixPatch,
  ScopeStatus,
  ScopeTemplateKey,
} from '../shared/types.ts';
import { ScopeQualityPanel } from './ScopeQualityPanel.tsx';
import { TargetAudienceMultiSelect } from './TargetAudienceMultiSelect.tsx';

interface InlineCustomSourceDraft {
  name: string;
  accessPattern: CustomAccessPattern;
  endpointUrl: string;
  jsonArrayPath: string;
  jsonWebsiteField: string;
  jsonNameField: string;
  jsonCityField: string;
  cssLinkSelector: string;
  manualListText: string;
  enabled: boolean;
  originSourceId?: string;
  aiReason?: string;
  verifiedHttpStatus?: number;
  verifiedNote?: string;
}

interface EditableRuleDraft extends GateRuleTemplateSeed {
  isBuiltIn: boolean;
  aiReason?: string;
}

interface CreateScopeViewProps {
  existingCustomSources?: CustomSourceRecord[];
  existingScopes?: HarvestScopeRecord[];
  config?: DailyConfigRecord | null;
  onCreateScope: (params: {
    scope: {
      name: string;
      description: string;
      targetDomain: string;
      entityLabel: string;
      templateKey: ScopeTemplateKey;
      status: ScopeStatus;
      defaultPurposeCode: string;
      evaluatorPromptContext: string;
      enabledSources: string[];
      aiMode: AiEvaluationMode;
      maxLeadsPerRun: number;
      concurrency: number;
      autoEnrichTier1And2: boolean;
      enableSearchGrounding: boolean;
      dailyEmailTarget: number;
      targetAudiences: string[];
    };
    rules: Array<GateRuleTemplateSeed & { isBuiltIn: boolean }>;
    customSources: Array<
      Omit<
        InlineCustomSourceDraft,
        'originSourceId' | 'aiReason' | 'verifiedHttpStatus' | 'verifiedNote'
      >
    >;
    launchImmediately: boolean;
  }) => Promise<void>;
  onCancel: () => void;
}

const PROMPT_EXAMPLES = [
  {
    label: 'Promote Research Firm (B2B & Insights Buyers)',
    prompt:
      'Find mid-market and enterprise B2B companies and marketing/insights decision-makers across India and global markets (FMCG, BFSI, healthcare/pharma, D2C consumer brands, SaaS, and consulting/investment firms) to promote our market research firm. Prioritize companies with live corporate websites and leadership/contact pages; exclude solo freelancers, colleges, and student blogs.',
  },
  {
    label: 'Indian B2B SaaS & Dev Agencies (US/EU Export)',
    prompt:
      'Find Indian B2B SaaS, custom software engineering, and Shopify/Webflow agencies (10–120 employees) exporting services to US, UK, or EU clients with USD/EUR billing. Exclude solo freelancers, domestic-only local shops, and large 500+ IT enterprises.',
  },
  {
    label: 'Cross-Border Performance & SEO Studios',
    prompt:
      'Discover certified Indian Google Partners, HubSpot partners, and SEO/performance marketing agencies serving overseas SaaS and e-commerce brands. Require live websites with international case studies and exclude training institutes or job boards.',
  },
  {
    label: 'D2C Export Brands & Global E-Commerce',
    prompt:
      'Target Indian D2C consumer brands and specialty manufacturers selling globally via Shopify or international distributors in North America and Europe. Prioritize brands with multi-currency storefronts and active global shipping.',
  },
] as const;

const RULE_CATEGORY_LABELS: Record<GateRuleCategory, string> = {
  ICP: 'Target Segment (ICP)',
  GATE: 'Required Gate',
  EXCLUSION: 'Exclusion / Skip',
  SIGNAL: 'Positive Signal',
};

export function CreateScopeView({
  existingCustomSources = [],
  existingScopes = [],
  config = null,
  onCreateScope,
  onCancel,
}: CreateScopeViewProps) {
  // Primary prompt / description
  const [promptInput, setPromptInput] = useState('');
  const [generating, setGenerating] = useState(false);
  const [hasDraft, setHasDraft] = useState(false);
  const [aiRationale, setAiRationale] = useState('');
  const [aiModelLabel, setAiModelLabel] = useState('');
  const [builtinReasonMap, setBuiltinReasonMap] = useState<Record<string, string>>({});

  // Scope fields (AI-populated, fully editable)
  const [templateKey, setTemplateKey] = useState<ScopeTemplateKey>('custom');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [targetDomain, setTargetDomain] = useState('');
  const [entityLabel, setEntityLabel] = useState('Organization');
  const [defaultPurposeCode, setDefaultPurposeCode] = useState('');
  const [status, setStatus] = useState<ScopeStatus>('active');
  const [evaluatorPromptContext, setEvaluatorPromptContext] = useState('');
  const [aiMode, setAiMode] = useState<AiEvaluationMode>('lite_hybrid');
  const [dailyEmailTarget, setDailyEmailTarget] = useState(50);
  const [targetAudiences, setTargetAudiences] = useState<string[]>(['Businesses (B2B Companies)']);
  const [droppedBrokenUrlsCount, setDroppedBrokenUrlsCount] = useState(0);
  const [maxLeadsPerRun, setMaxLeadsPerRun] = useState(120);
  const [concurrency, setConcurrency] = useState(5);
  const [autoEnrichTier1And2, setAutoEnrichTier1And2] = useState(true);
  const [enableSearchGrounding, setEnableSearchGrounding] = useState(true);
  const [enabledSources, setEnabledSources] = useState<string[]>([]);
  const [rules, setRules] = useState<EditableRuleDraft[]>([]);
  const [customSources, setCustomSources] = useState<InlineCustomSourceDraft[]>([]);
  const [liveQualityReport, setLiveQualityReport] = useState<ScopeQualityAuditReport | null>(null);
  const [checkingQuality, setCheckingQuality] = useState(false);

  // Progressive disclosure toggles
  const [showTemplates, setShowTemplates] = useState(false);
  const [showAdvancedSettings, setShowAdvancedSettings] = useState(false);
  const [showAllBuiltins, setShowAllBuiltins] = useState(false);
  const [showReuseSources, setShowReuseSources] = useState(false);
  const [showAddSourceForm, setShowAddSourceForm] = useState(false);
  const [showAddRuleForm, setShowAddRuleForm] = useState(false);
  const [ruleFilterCat, setRuleFilterCat] = useState<'ALL' | GateRuleCategory>('ALL');

  // Inline custom source add/edit form
  const [editingCustomIdx, setEditingCustomIdx] = useState<number | null>(null);
  const [newCsName, setNewCsName] = useState('');
  const [newCsInputMode, setNewCsInputMode] = useState<'url' | 'list'>('url');
  const [newCsEndpoint, setNewCsEndpoint] = useState('');
  const [newCsManualText, setNewCsManualText] = useState('');

  // Inline rule add/edit form
  const [editingRuleIdx, setEditingRuleIdx] = useState<number | null>(null);
  const [editRuleCat, setEditRuleCat] = useState<GateRuleCategory>('GATE');
  const [editRuleCode, setEditRuleCode] = useState('');
  const [editRuleName, setEditRuleName] = useState('');
  const [editRuleDesc, setEditRuleDesc] = useState('');
  const [editRulePurpose, setEditRulePurpose] = useState('');

  const [newRuleCat, setNewRuleCat] = useState<GateRuleCategory>('GATE');
  const [newRuleCode, setNewRuleCode] = useState('');
  const [newRuleName, setNewRuleName] = useState('');
  const [newRuleDesc, setNewRuleDesc] = useState('');
  const [newRulePurpose, setNewRulePurpose] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const modelPolicy: ModelPolicyConfig = useMemo(
    () => ({
      defaultSystemModel: config?.defaultSystemModel || 'gemini-3.5-flash-lite',
      fallbackEnabled: Boolean(config?.fallbackEnabled),
      fallbackProvider: config?.fallbackProvider || 'gemini',
      fallbackModel: config?.fallbackModel || 'gemini-4-hydrogen',
    }),
    [config],
  );

  const scopeNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of existingScopes) map.set(s.scopeId, s.name);
    return map;
  }, [existingScopes]);

  const previousCatalogueSources = useMemo(() => {
    const seen = new Set<string>();
    const list: CustomSourceRecord[] = [];
    for (const src of existingCustomSources) {
      const fingerprint = `${src.name.trim().toLowerCase()}|${(src.endpointUrl || '').trim().toLowerCase()}|${(src.manualListText || '').trim().slice(0, 80)}`;
      if (seen.has(fingerprint)) continue;
      seen.add(fingerprint);
      list.push(src);
    }
    return list;
  }, [existingCustomSources]);

  const selectedPreviousIds = useMemo(
    () => new Set(customSources.map((cs) => cs.originSourceId).filter(Boolean)),
    [customSources],
  );

  const handleGenerateFromPrompt = async (explicitPrompt?: string) => {
    const text = (explicitPrompt ?? promptInput).trim();
    if (text.length < 10) {
      setErrorMsg('Please describe your target scope in at least one sentence so AI can suggest sources and gates.');
      return;
    }
    if (explicitPrompt !== undefined) {
      setPromptInput(explicitPrompt);
    }
    setErrorMsg('');
    setGenerating(true);
    try {
      const blueprint = await apiFetchJson<AiScopeBlueprint>('/api/scopes/suggest', {
        method: 'POST',
        modelPolicy,
        body: {
          prompt: text,
          dailyEmailTarget,
          targetAudiences,
          modelPolicy,
        },
      });

      setTemplateKey('custom');
      setName(blueprint.name);
      setDescription(blueprint.description || text);
      setTargetDomain(blueprint.targetDomain);
      setEntityLabel(blueprint.entityLabel || 'Organization');
      setDefaultPurposeCode(blueprint.defaultPurposeCode || '');
      setEvaluatorPromptContext(blueprint.evaluatorPromptContext);
      setAiMode(blueprint.aiMode);
      setDailyEmailTarget(blueprint.dailyEmailTarget || dailyEmailTarget);
      if (Array.isArray(blueprint.targetAudiences) && blueprint.targetAudiences.length > 0) {
        setTargetAudiences(blueprint.targetAudiences);
      }
      setDroppedBrokenUrlsCount(blueprint.droppedBrokenUrlsCount || 0);
      setMaxLeadsPerRun(blueprint.maxLeadsPerRun);
      setConcurrency(blueprint.concurrency);
      setAutoEnrichTier1And2(blueprint.autoEnrichTier1And2);
      setEnableSearchGrounding(blueprint.enableSearchGrounding);

      const recIds = blueprint.recommendedBuiltinSources.map((b) => b.sourceId);
      setEnabledSources(recIds);
      const rMap: Record<string, string> = {};
      for (const b of blueprint.recommendedBuiltinSources) {
        rMap[b.sourceId] = b.reason;
      }
      setBuiltinReasonMap(rMap);

      setCustomSources(
        blueprint.suggestedSourceUrls.map((s) => ({
          name: s.name,
          accessPattern: s.accessPattern || 'SSR_HTML',
          endpointUrl: s.endpointUrl,
          jsonArrayPath: '',
          jsonWebsiteField: 'website',
          jsonNameField: 'name',
          jsonCityField: 'city',
          cssLinkSelector: 'a[href^="http"]',
          manualListText: '',
          enabled: true,
          aiReason: s.reason,
          verifiedHttpStatus: s.verifiedHttpStatus,
          verifiedNote: s.verifiedNote,
        })),
      );

      setRules(
        blueprint.suggestedRules.map((r, idx) => ({
          category: r.category,
          code: r.code,
          name: r.name,
          description: r.description,
          purposeCode: r.purposeCode || '',
          billingModel: r.billingModel || '',
          sortOrder: (idx + 1) * 10,
          enabled: r.enabled,
          isBuiltIn: false,
          aiReason: r.reason,
        })),
      );

      setAiRationale(blueprint.summaryRationale);
      setAiModelLabel(blueprint.modelMeta?.activeModel || '');
      setHasDraft(true);
      setShowAllBuiltins(false);
      setShowTemplates(false);
      setEditingRuleIdx(null);
      setEditingCustomIdx(null);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Could not generate AI scope recommendations. Please try again.',
      );
    } finally {
      setGenerating(false);
    }
  };

  const applyTemplate = (key: ScopeTemplateKey) => {
    const tpl = SCOPE_TEMPLATES[key];
    setTemplateKey(key);
    setName(tpl.name);
    setDescription(tpl.description);
    setPromptInput(tpl.description);
    setTargetDomain(tpl.targetDomain);
    setEntityLabel(tpl.entityLabel || 'Organization');
    setDefaultPurposeCode(tpl.defaultPurposeCode || '');
    setEvaluatorPromptContext(
      tpl.defaultPurposeCode
        ? `${tpl.evaluatorPromptContext} Default RBI purpose code reference: ${tpl.defaultPurposeCode}.`
        : tpl.evaluatorPromptContext,
    );
    setEnabledSources([...ALL_BUILTIN_SOURCE_IDS]);
    setBuiltinReasonMap({});
    setRules(tpl.rules.map((r) => ({ ...r, isBuiltIn: true })));
    setAiRationale('');
    setAiModelLabel('');
    setHasDraft(true);
    setShowTemplates(false);
  };

  const toggleBuiltinSource = (sourceId: string) => {
    setEnabledSources((prev) =>
      prev.includes(sourceId) ? prev.filter((id) => id !== sourceId) : [...prev, sourceId],
    );
  };

  const togglePreviousCustomSource = (prevSrc: CustomSourceRecord) => {
    const existsIdx = customSources.findIndex((cs) => cs.originSourceId === prevSrc.sourceId);
    if (existsIdx >= 0) {
      setCustomSources((prev) => prev.filter((_, i) => i !== existsIdx));
      if (editingCustomIdx === existsIdx) resetCustomSourceForm();
      else if (editingCustomIdx !== null && editingCustomIdx > existsIdx) {
        setEditingCustomIdx(editingCustomIdx - 1);
      }
      return;
    }
    setCustomSources((prev) => [
      ...prev,
      {
        name: prevSrc.name,
        accessPattern: prevSrc.accessPattern,
        endpointUrl: prevSrc.endpointUrl || '',
        jsonArrayPath: prevSrc.jsonArrayPath || '',
        jsonWebsiteField: prevSrc.jsonWebsiteField || 'website',
        jsonNameField: prevSrc.jsonNameField || 'name',
        jsonCityField: prevSrc.jsonCityField || 'city',
        cssLinkSelector: prevSrc.cssLinkSelector || 'a[href^="http"]',
        manualListText: prevSrc.manualListText || '',
        enabled: true,
        originSourceId: prevSrc.sourceId,
      },
    ]);
  };

  const resetCustomSourceForm = () => {
    setEditingCustomIdx(null);
    setNewCsName('');
    setNewCsInputMode('url');
    setNewCsEndpoint('');
    setNewCsManualText('');
    setShowAddSourceForm(false);
  };

  const startEditCustomSource = (idx: number) => {
    const cs = customSources[idx];
    if (!cs) return;
    const isList = cs.accessPattern === 'MANUAL_LIST' && !cs.endpointUrl;
    setEditingCustomIdx(idx);
    setNewCsName(cs.name);
    setNewCsInputMode(isList ? 'list' : 'url');
    setNewCsEndpoint(cs.endpointUrl);
    setNewCsManualText(cs.manualListText);
    setShowAddSourceForm(true);
  };

  const saveInlineCustomSource = () => {
    if (!newCsName.trim()) return;
    if (newCsInputMode === 'url' && !newCsEndpoint.trim()) return;
    if (newCsInputMode === 'list' && !newCsManualText.trim()) return;

    const existingItem = editingCustomIdx !== null ? customSources[editingCustomIdx] : undefined;
    const draft: InlineCustomSourceDraft = {
      name: newCsName.trim(),
      accessPattern: newCsInputMode === 'list' ? 'MANUAL_LIST' : 'SSR_HTML',
      endpointUrl: newCsInputMode === 'list' ? '' : newCsEndpoint.trim(),
      jsonArrayPath: '',
      jsonWebsiteField: 'website',
      jsonNameField: 'name',
      jsonCityField: 'city',
      cssLinkSelector: 'a[href^="http"]',
      manualListText: newCsInputMode === 'list' ? newCsManualText.trim() : '',
      enabled: existingItem ? existingItem.enabled : true,
      originSourceId: existingItem?.originSourceId,
      aiReason: existingItem?.aiReason,
    };

    if (editingCustomIdx !== null) {
      setCustomSources((prev) => prev.map((item, i) => (i === editingCustomIdx ? draft : item)));
    } else {
      setCustomSources((prev) => [...prev, draft]);
    }
    resetCustomSourceForm();
  };

  const removeCustomSource = (idx: number) => {
    setCustomSources((prev) => prev.filter((_, i) => i !== idx));
    if (editingCustomIdx === idx) resetCustomSourceForm();
    else if (editingCustomIdx !== null && editingCustomIdx > idx) {
      setEditingCustomIdx(editingCustomIdx - 1);
    }
  };

  const startEditRule = (idx: number) => {
    const r = rules[idx];
    if (!r) return;
    setEditingRuleIdx(idx);
    setEditRuleCat(r.category);
    setEditRuleCode(r.code);
    setEditRuleName(r.name);
    setEditRuleDesc(r.description);
    setEditRulePurpose(r.purposeCode || '');
  };

  const commitEditRule = () => {
    if (editingRuleIdx === null || !editRuleName.trim()) return;
    setRules((prev) =>
      prev.map((r, i) =>
        i === editingRuleIdx
          ? {
              ...r,
              category: editRuleCat,
              code: (editRuleCode.trim() || r.code).toUpperCase(),
              name: editRuleName.trim(),
              description: editRuleDesc.trim(),
              purposeCode: editRulePurpose.trim().toUpperCase(),
            }
          : r,
      ),
    );
    setEditingRuleIdx(null);
  };

  const addInlineRule = () => {
    if (!newRuleName.trim()) return;
    const prefix =
      newRuleCat === 'ICP' ? 'ICP-' : newRuleCat === 'GATE' ? 'G' : newRuleCat === 'EXCLUSION' ? 'E' : 'S';
    const nextNum = rules.filter((r) => r.category === newRuleCat).length + 1;
    const autoCode = newRuleCat === 'ICP' ? `${prefix}${String(nextNum).padStart(2, '0')}` : `${prefix}${nextNum}`;

    setRules((prev) => [
      ...prev,
      {
        category: newRuleCat,
        code: (newRuleCode.trim() || autoCode).toUpperCase(),
        name: newRuleName.trim(),
        description: newRuleDesc.trim(),
        purposeCode: newRulePurpose.trim().toUpperCase(),
        billingModel: '',
        sortOrder: prev.length * 10 + 10,
        enabled: true,
        isBuiltIn: false,
      },
    ]);
    setNewRuleCode('');
    setNewRuleName('');
    setNewRuleDesc('');
    setNewRulePurpose('');
    setShowAddRuleForm(false);
  };

  const deterministicQualityReport = useMemo(
    () =>
      evaluateScopeQualityDeterministic({
        name,
        description: description || promptInput,
        targetDomain,
        entityLabel,
        status,
        evaluatorPromptContext,
        enabledSources,
        customSources: customSources.map((cs) => ({
          name: cs.name,
          endpointUrl: cs.endpointUrl,
          accessPattern: cs.accessPattern,
          manualListText: cs.manualListText,
          enabled: cs.enabled,
        })),
        rules: rules.map((r) => ({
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
      promptInput,
      targetDomain,
      entityLabel,
      status,
      evaluatorPromptContext,
      enabledSources,
      customSources,
      rules,
      aiMode,
      maxLeadsPerRun,
      concurrency,
      autoEnrichTier1And2,
      enableSearchGrounding,
      dailyEmailTarget,
      targetAudiences,
    ],
  );

  // Clear stale live probe report when key config fields change
  useEffect(() => {
    setLiveQualityReport(null);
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
    enabledSources.length,
    customSources.length,
    rules.length,
  ]);

  const handleRunLiveQualityCheck = async () => {
    setCheckingQuality(true);
    setErrorMsg('');
    try {
      const report = await apiFetchJson<ScopeQualityAuditReport>('/api/scopes/audit-quality', {
        method: 'POST',
        modelPolicy,
        body: {
          name,
          description: description || promptInput,
          targetDomain,
          entityLabel,
          status,
          evaluatorPromptContext,
          enabledSources,
          customSources: customSources.map((cs) => ({
            name: cs.name,
            endpointUrl: cs.endpointUrl,
            accessPattern: cs.accessPattern,
            manualListText: cs.manualListText,
            enabled: cs.enabled,
          })),
          rules: rules.map((r) => ({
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
          modelPolicy,
        },
      });
      setLiveQualityReport(report);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Live quality check failed. Please retry.',
      );
    } finally {
      setCheckingQuality(false);
    }
  };

  const handleApplyQualityAutoFix = (patch: ScopeQualityAutoFixPatch) => {
    if (patch.maxLeadsPerRun !== undefined) setMaxLeadsPerRun(patch.maxLeadsPerRun);
    if (patch.concurrency !== undefined) setConcurrency(patch.concurrency);
    if (patch.autoEnrichTier1And2 !== undefined) setAutoEnrichTier1And2(patch.autoEnrichTier1And2);
    if (patch.enableSearchGrounding !== undefined) {
      setEnableSearchGrounding(patch.enableSearchGrounding);
    }
    if (patch.status !== undefined) setStatus(patch.status);
  };

  const handleGenerateImprovements = async (
    selectedRecommendations: string[],
  ): Promise<ScopeImprovementPlan | null> => {
    const activeReport = liveQualityReport || deterministicQualityReport;
    const plan = await apiFetchJson<ScopeImprovementPlan>('/api/scopes/improve', {
      method: 'POST',
      modelPolicy,
      body: {
        name,
        description: description || promptInput,
        targetDomain,
        entityLabel,
        status,
        evaluatorPromptContext,
        enabledSources,
        customSources: customSources.map((cs) => ({
          name: cs.name,
          endpointUrl: cs.endpointUrl,
          accessPattern: cs.accessPattern,
          manualListText: cs.manualListText,
          enabled: cs.enabled,
        })),
        rules: rules.map((r) => ({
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

  const handleApplyImprovementPlan = (plan: ScopeImprovementPlan) => {
    const u = plan.scopeFieldUpdates || {};
    if (u.description !== undefined) setDescription(u.description);
    if (u.targetDomain !== undefined) setTargetDomain(u.targetDomain);
    if (u.evaluatorPromptContext !== undefined) setEvaluatorPromptContext(u.evaluatorPromptContext);
    if (u.targetAudiences !== undefined) setTargetAudiences(u.targetAudiences);
    if (u.status !== undefined) setStatus(u.status);
    if (u.maxLeadsPerRun !== undefined) setMaxLeadsPerRun(u.maxLeadsPerRun);
    if (u.concurrency !== undefined) setConcurrency(u.concurrency);
    if (u.autoEnrichTier1And2 !== undefined) setAutoEnrichTier1And2(u.autoEnrichTier1And2);
    if (u.enableSearchGrounding !== undefined) setEnableSearchGrounding(u.enableSearchGrounding);
    if (u.enabledSources !== undefined) setEnabledSources(u.enabledSources);

    if (plan.customSourceUrlsToRemove.length > 0 || plan.customSourcesToAdd.length > 0) {
      const removeKeys = new Set(
        plan.customSourceUrlsToRemove.map((r) =>
          r.endpointUrl.trim().toLowerCase().replace(/\/+$/, ''),
        ),
      );
      setCustomSources((prev) => {
        const kept = prev.filter(
          (cs) => !removeKeys.has(cs.endpointUrl.trim().toLowerCase().replace(/\/+$/, '')),
        );
        const existingKeys = new Set(
          kept.map((cs) => cs.endpointUrl.trim().toLowerCase().replace(/\/+$/, '')),
        );
        const toAdd: InlineCustomSourceDraft[] = [];
        for (const s of plan.customSourcesToAdd) {
          const key = s.endpointUrl.trim().toLowerCase().replace(/\/+$/, '');
          if (!key || existingKeys.has(key)) continue;
          existingKeys.add(key);
          toAdd.push({
            name: s.name,
            accessPattern: s.accessPattern || 'SSR_HTML',
            endpointUrl: s.endpointUrl,
            jsonArrayPath: '',
            jsonWebsiteField: 'website',
            jsonNameField: 'name',
            jsonCityField: 'city',
            cssLinkSelector: 'a[href^="http"]',
            manualListText: '',
            enabled: true,
            aiReason: s.reason,
            verifiedHttpStatus: s.verifiedHttpStatus,
            verifiedNote: s.verifiedNote,
          });
        }
        return [...kept, ...toAdd];
      });
    }

    if (plan.rulesToUpdate.length > 0 || plan.rulesToAdd.length > 0) {
      const updateMap = new Map(
        plan.rulesToUpdate.map((ru) => [ru.code.trim().toUpperCase(), ru]),
      );
      setRules((prev) => {
        const updated = prev.map((r) => {
          const upd = updateMap.get(r.code.trim().toUpperCase());
          if (!upd) return r;
          return {
            ...r,
            category: upd.newCategory ?? r.category,
            name: upd.name ?? r.name,
            description: upd.description ?? r.description,
            enabled: upd.enabled ?? r.enabled,
          };
        });
        const existingCodes = new Set(updated.map((r) => r.code.trim().toUpperCase()));
        const appended: EditableRuleDraft[] = [];
        let orderBase = updated.length * 10;
        for (const nr of plan.rulesToAdd) {
          const codeKey = nr.code.trim().toUpperCase();
          if (existingCodes.has(codeKey)) continue;
          existingCodes.add(codeKey);
          orderBase += 10;
          appended.push({
            category: nr.category,
            code: nr.code,
            name: nr.name,
            description: nr.description,
            purposeCode: nr.purposeCode || '',
            billingModel: nr.billingModel || '',
            sortOrder: orderBase,
            enabled: nr.enabled !== false,
            isBuiltIn: false,
            aiReason: nr.reason,
          });
        }
        return [...updated, ...appended];
      });
    }
  };

  const handleSubmit = async (launchImmediately: boolean) => {
    if (!name.trim() || !targetDomain.trim()) {
      setErrorMsg('Generate a scope from your prompt (or fill in Scope Name and Target Verticals).');
      return;
    }
    const activeCustomCount = customSources.filter((cs) => cs.enabled).length;
    if (enabledSources.length === 0 && activeCustomCount === 0 && !enableSearchGrounding) {
      setErrorMsg('Keep at least one source URL/directory active or enable Search Grounding.');
      return;
    }
    setErrorMsg('');
    setSubmitting(true);
    try {
      await onCreateScope({
        scope: {
          name: name.trim(),
          description: (description || promptInput).trim(),
          targetDomain: targetDomain.trim(),
          entityLabel: entityLabel.trim() || 'Organization',
          templateKey,
          status,
          defaultPurposeCode: defaultPurposeCode.trim().toUpperCase(),
          evaluatorPromptContext: evaluatorPromptContext.trim(),
          enabledSources,
          aiMode,
          maxLeadsPerRun,
          concurrency,
          autoEnrichTier1And2,
          enableSearchGrounding,
          dailyEmailTarget,
          targetAudiences,
        },
        rules: rules.map(({ aiReason: _reason, ...rest }) => rest),
        customSources: customSources.map(
          ({
            originSourceId: _origin,
            aiReason: _reason,
            verifiedHttpStatus: _vStatus,
            verifiedNote: _vNote,
            ...rest
          }) => rest,
        ),
        launchImmediately,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const visibleBuiltins = useMemo(() => {
    if (showAllBuiltins || Object.keys(builtinReasonMap).length === 0) {
      return BUILTIN_DISCOVERY_SOURCES;
    }
    const recommendedSet = new Set(Object.keys(builtinReasonMap));
    const selectedSet = new Set(enabledSources);
    const prioritized = BUILTIN_DISCOVERY_SOURCES.filter(
      (s) => recommendedSet.has(s.id) || selectedSet.has(s.id),
    );
    return prioritized.length > 0 ? prioritized : BUILTIN_DISCOVERY_SOURCES;
  }, [showAllBuiltins, builtinReasonMap, enabledSources]);

  const ruleCountsByCat = useMemo(() => {
    const counts: Record<GateRuleCategory, number> = { ICP: 0, GATE: 0, EXCLUSION: 0, SIGNAL: 0 };
    for (const r of rules) counts[r.category] = (counts[r.category] || 0) + 1;
    return counts;
  }, [rules]);

  const filteredRulesWithIndex = useMemo(
    () =>
      rules
        .map((rule, index) => ({ rule, index }))
        .filter(({ rule }) => ruleFilterCat === 'ALL' || rule.category === ruleFilterCat),
    [rules, ruleFilterCat],
  );

  return (
    <div className="space-y-6 max-w-5xl">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 sm:gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-[#1A1A1A]">
            Create New Scope with AI
          </h1>
          <p className="text-xs sm:text-sm text-[#5C6470]">
            Describe who you want to reach in plain English. AI recommends the scope, source URLs, and qualification gates — then edit, add, or delete anything before saving.
          </p>
        </div>
        <button
          type="button"
          onClick={onCancel}
          className="self-start sm:self-auto px-3.5 py-2 sm:py-1.5 text-sm border border-[#E5E7EB] bg-white rounded-md text-[#5C6470] hover:text-[#1A1A1A]"
        >
          Cancel
        </button>
      </div>

      {errorMsg && (
        <div className="p-3.5 text-sm text-[#DC2626] bg-[#FEF2F2] border border-[#FECACA] rounded-md">
          {errorMsg}
        </div>
      )}

      {/* Primary Prompt Composer */}
      <div className="bg-white border border-[#5A189A]/30 rounded-lg p-5 sm:p-6 space-y-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[#5A189A]" />
            <h2 className="text-base font-semibold text-[#1A1A1A]">
              Describe Your Target Scope
            </h2>
          </div>
          <div className="flex items-center gap-3 text-xs">
            <button
              type="button"
              onClick={() => setShowTemplates((v) => !v)}
              className="text-[#5C6470] hover:text-[#5A189A] font-medium"
            >
              {showTemplates ? 'Hide starter templates' : 'Use a starter template'}
            </button>
            {!hasDraft && (
              <>
                <span className="text-[#D1D5DB]">·</span>
                <button
                  type="button"
                  onClick={() => applyTemplate('custom')}
                  className="text-[#5C6470] hover:text-[#1A1A1A] font-medium"
                >
                  Configure manually
                </button>
              </>
            )}
          </div>
        </div>

        <textarea
          rows={3}
          value={promptInput}
          onChange={(e) => {
            setPromptInput(e.target.value);
            if (hasDraft) setDescription(e.target.value);
          }}
          placeholder="Example: Find Indian B2B SaaS, custom software, and Shopify agencies (10–120 staff) serving US/UK/EU clients with international invoicing. Skip solo freelancers, local-only shops, and 500+ staff enterprises."
          className="w-full px-3.5 py-3 text-sm text-[#1A1A1A] border border-[#D1D5DB] rounded-md focus:outline-none focus:border-[#5A189A] focus:ring-2 focus:ring-[#5A189A]/15"
        />

        {/* Example Prompts */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-medium text-[#8A929E] uppercase tracking-wide mr-1">
            Try:
          </span>
          {PROMPT_EXAMPLES.map((ex) => (
            <button
              key={ex.label}
              type="button"
              disabled={generating}
              onClick={() => setPromptInput(ex.prompt)}
              className="px-2.5 py-1 text-xs border border-[#E5E7EB] bg-[#F9FAFB] hover:border-[#5A189A]/40 hover:bg-[#5A189A]/[0.04] text-[#374151] rounded-md transition-colors disabled:opacity-50"
            >
              {ex.label}
            </button>
          ))}
        </div>

        {/* Pre-Generation Target Audience & Daily Goal Controls */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-1">
          <div className="md:col-span-2">
            <TargetAudienceMultiSelect
              value={targetAudiences}
              onChange={setTargetAudiences}
              label="Target Audience (Multi-Select)"
              helperText="Pick businesses, individuals, decision-makers, or add custom categories — AI will also refine them from your prompt."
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
              onChange={(e) =>
                setDailyEmailTarget(Math.min(5000, Math.max(1, Number(e.target.value) || 50)))
              }
              className="w-full px-3 py-2 text-sm font-mono border border-[#E5E7EB] rounded-md focus:outline-none focus:border-[#5A189A]"
            />
            <span className="block text-[11px] text-[#5C6470]">
              Define any target (e.g., 25, 50, 150, 300+). No cap at 50.
            </span>
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <p className="text-xs text-[#5C6470]">
            AI verifies every proposed source URL live (keeping only working URLs) and builds tailored gates for your audiences.
          </p>
          <button
            type="button"
            disabled={generating || promptInput.trim().length < 10}
            onClick={() => handleGenerateFromPrompt()}
            className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-50 transition-colors shrink-0"
          >
            {generating ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Drafting &amp; Verifying URLs...
              </>
            ) : hasDraft ? (
              <>
                <RefreshCw className="w-4 h-4" />
                Regenerate Recommendations
              </>
            ) : (
              <>
                <Sparkles className="w-4 h-4" />
                Generate Scope, Sources &amp; Gates
              </>
            )}
          </button>
        </div>

        {/* Optional Starter Templates Drawer */}
        {showTemplates && (
          <div className="pt-4 border-t border-[#F0F1F4] grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {(Object.keys(SCOPE_TEMPLATES) as ScopeTemplateKey[]).map((key) => {
              const tpl = SCOPE_TEMPLATES[key];
              const active = hasDraft && templateKey === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => applyTemplate(key)}
                  className={`text-left p-3.5 rounded-md border transition-colors ${
                    active
                      ? 'border-[#5A189A] bg-[#5A189A]/[0.04]'
                      : 'border-[#E5E7EB] bg-white hover:bg-[#F9FAFB]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#1A1A1A]">{tpl.name}</span>
                    <span className="text-[11px] font-mono text-[#5C6470]">
                      {tpl.rules.length} checks
                    </span>
                  </div>
                  <p className="text-xs text-[#5C6470] mt-1 line-clamp-2">{tpl.description}</p>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* AI Blueprint Review & Customization Workspace */}
      {hasDraft && (
        <>
          {aiRationale && (
            <div className="p-4 rounded-lg bg-[#5A189A]/[0.04] border border-[#5A189A]/25 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="text-xs font-semibold text-[#5A189A] flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5" />
                  AI Blueprint Ready — Review &amp; Customize Anything Below
                </div>
                <p className="text-xs text-[#374151]">{aiRationale}</p>
              </div>
              <div className="text-[11px] font-mono text-[#5C6470] shrink-0">
                {enabledSources.length} directories · {customSources.filter((c) => c.enabled).length} URLs ·{' '}
                {rules.filter((r) => r.enabled).length} active checks
                {aiModelLabel ? ` · ${aiModelLabel}` : ''}
              </div>
            </div>
          )}

          {/* 1. Scope Identity & Collapsible Run Defaults */}
          <div className="bg-white border border-[#E5E7EB] rounded-lg p-4 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-[#1A1A1A]">1. Scope Details</h2>
              <button
                type="button"
                onClick={() => setShowAdvancedSettings((v) => !v)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#5C6470] hover:text-[#5A189A]"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                {showAdvancedSettings ? 'Hide run defaults' : 'Run defaults & AI prompt'}
                {showAdvancedSettings ? (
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
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g., Indian B2B SaaS Exporters"
                  className="w-full px-3 py-2 text-sm border border-[#E5E7EB] rounded-md focus:outline-none focus:border-[#5A189A]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-xs font-medium text-[#5C6470]">Target Verticals</span>
                <input
                  type="text"
                  value={targetDomain}
                  onChange={(e) => setTargetDomain(e.target.value)}
                  placeholder="e.g., B2B SaaS, IT Agencies, Cloud Consultancies"
                  className="w-full px-3 py-2 text-sm border border-[#E5E7EB] rounded-md focus:outline-none focus:border-[#5A189A]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-xs font-medium text-[#5C6470]">Status</span>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value as ScopeStatus)}
                  className="w-full px-3 py-2 text-sm border border-[#E5E7EB] rounded-md bg-white focus:outline-none focus:border-[#5A189A]"
                >
                  <option value="active">Active</option>
                  <option value="paused">Paused</option>
                  <option value="archived">Archived</option>
                </select>
              </label>
            </div>

            {showAdvancedSettings && (
              <div className="pt-4 border-t border-[#F0F1F4] space-y-4">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-[#5C6470]">
                    AI Evaluator Instructions (Auto-written from your prompt)
                  </span>
                  <textarea
                    rows={3}
                    value={evaluatorPromptContext}
                    onChange={(e) => setEvaluatorPromptContext(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-[#E5E7EB] rounded-md focus:outline-none focus:border-[#5A189A]"
                  />
                </label>

                <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                  <label className="space-y-1">
                    <span className="text-xs font-medium text-[#5C6470]">Leads / Run (10–500)</span>
                    <input
                      type="number"
                      min={10}
                      max={500}
                      value={maxLeadsPerRun}
                      onChange={(e) =>
                        setMaxLeadsPerRun(Math.min(500, Math.max(10, Number(e.target.value) || 100)))
                      }
                      className="w-full px-3 py-2 text-sm font-mono border border-[#E5E7EB] rounded-md"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-xs font-medium text-[#5C6470]">Speed (1–5)</span>
                    <input
                      type="number"
                      min={1}
                      max={5}
                      value={concurrency}
                      onChange={(e) =>
                        setConcurrency(Math.min(5, Math.max(1, Number(e.target.value) || 5)))
                      }
                      className="w-full px-3 py-2 text-sm font-mono border border-[#E5E7EB] rounded-md"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-xs font-medium text-[#5C6470]">AI Depth</span>
                    <select
                      value={aiMode}
                      onChange={(e) => setAiMode(e.target.value as AiEvaluationMode)}
                      className="w-full px-3 py-2 text-sm border border-[#E5E7EB] rounded-md bg-white"
                    >
                      <option value="lite_hybrid">Fast &amp; Balanced</option>
                      <option value="lite_full">Thorough AI Check</option>
                      <option value="hydrogen_deep">Deep Analysis</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="text-xs font-medium text-[#5C6470]">Purpose Code (Optional)</span>
                    <input
                      type="text"
                      value={defaultPurposeCode}
                      onChange={(e) => setDefaultPurposeCode(e.target.value)}
                      placeholder="e.g., P0802"
                      className="w-full px-3 py-2 text-sm font-mono border border-[#E5E7EB] rounded-md"
                    />
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-6 text-xs text-[#374151]">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoEnrichTier1And2}
                      onChange={(e) => setAutoEnrichTier1And2(e.target.checked)}
                      className="accent-[#5A189A]"
                    />
                    <span>Auto-enrich qualified leads (contacts, MCA, LinkedIn)</span>
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={enableSearchGrounding}
                      onChange={(e) => setEnableSearchGrounding(e.target.checked)}
                      className="accent-[#5A189A]"
                    />
                    <span>Search Google &amp; public directories for extra details</span>
                  </label>
                </div>
              </div>
            )}
          </div>

          {/* 2. AI-Recommended Sources & URLs */}
          <div className="bg-white border border-[#E5E7EB] rounded-lg p-4 sm:p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-[#1A1A1A]">
                  2. Recommended Source URLs &amp; Directories
                </h2>
                <p className="text-xs text-[#5C6470] mt-0.5">
                  Toggle, edit, delete, or add any website URL or directory before saving.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    if (showAddSourceForm && editingCustomIdx === null) {
                      setShowAddSourceForm(false);
                    } else {
                      resetCustomSourceForm();
                      setShowAddSourceForm(true);
                    }
                  }}
                  className="inline-flex items-center gap-1 px-3 py-1.5 font-medium bg-[#1A1A1A] text-white rounded-md hover:bg-[#333333]"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Source URL
                </button>
                {previousCatalogueSources.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowReuseSources((v) => !v)}
                    className="inline-flex items-center gap-1 text-[#5A189A] font-medium hover:underline"
                  >
                    <CopyPlus className="w-3.5 h-3.5" />
                    Reuse from other scopes ({previousCatalogueSources.length})
                  </button>
                )}
              </div>
            </div>

            {/* Add / Edit Source URL Drawer */}
            {showAddSourceForm && (
              <div className="p-4 rounded-md border border-[#5A189A]/30 bg-[#5A189A]/[0.02] space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#1A1A1A]">
                    {editingCustomIdx !== null
                      ? `Edit Source (${customSources[editingCustomIdx]?.name || ''})`
                      : 'Add Website / Directory URL or Company List'}
                  </span>
                  <button
                    type="button"
                    onClick={resetCustomSourceForm}
                    className="text-xs text-[#5C6470] hover:text-[#1A1A1A] inline-flex items-center gap-1"
                  >
                    <X className="w-3.5 h-3.5" />
                    Close
                  </button>
                </div>

                <div className="inline-flex p-0.5 bg-white border border-[#E5E7EB] rounded-md text-xs">
                  <button
                    type="button"
                    onClick={() => setNewCsInputMode('url')}
                    className={`px-3 py-1 rounded font-medium ${
                      newCsInputMode === 'url' ? 'bg-[#5A189A] text-white' : 'text-[#5C6470]'
                    }`}
                  >
                    Website / Directory URL
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewCsInputMode('list')}
                    className={`px-3 py-1 rounded font-medium ${
                      newCsInputMode === 'list' ? 'bg-[#5A189A] text-white' : 'text-[#5C6470]'
                    }`}
                  >
                    Paste Company List
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  <input
                    type="text"
                    placeholder="Source Name (e.g., Clutch Top SaaS Agencies)"
                    value={newCsName}
                    onChange={(e) => setNewCsName(e.target.value)}
                    className="px-3 py-2 text-sm bg-white border border-[#E5E7EB] rounded-md"
                  />
                  {newCsInputMode === 'url' && (
                    <input
                      type="url"
                      placeholder="https://..."
                      value={newCsEndpoint}
                      onChange={(e) => setNewCsEndpoint(e.target.value)}
                      className="px-3 py-2 text-sm bg-white border border-[#E5E7EB] rounded-md"
                    />
                  )}
                </div>

                {newCsInputMode === 'list' && (
                  <textarea
                    rows={2}
                    placeholder={'Company A | company-a.in\nCompany B | company-b.co.in'}
                    value={newCsManualText}
                    onChange={(e) => setNewCsManualText(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono bg-white border border-[#E5E7EB] rounded-md"
                  />
                )}

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={saveInlineCustomSource}
                    disabled={
                      !newCsName.trim() ||
                      (newCsInputMode === 'url' ? !newCsEndpoint.trim() : !newCsManualText.trim())
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-40"
                  >
                    <Check className="w-3.5 h-3.5" />
                    {editingCustomIdx !== null ? 'Update Source' : 'Add Source'}
                  </button>
                  <button
                    type="button"
                    onClick={resetCustomSourceForm}
                    className="px-3 py-1.5 text-xs border border-[#E5E7EB] bg-white rounded-md text-[#5C6470]"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {/* AI-Suggested & Added Source URLs */}
            {customSources.length > 0 && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-[#1A1A1A]">
                    Verified Working &amp; Custom Source URLs ({customSources.filter((c) => c.enabled).length}/{customSources.length} active)
                  </span>
                  {droppedBrokenUrlsCount > 0 && (
                    <span className="text-[11px] text-[#5C6470]">
                      Filtered out {droppedBrokenUrlsCount} unreachable/non-working URL{droppedBrokenUrlsCount > 1 ? 's' : ''} automatically
                    </span>
                  )}
                </div>
                <div className="divide-y divide-[#F0F1F4] border border-[#E5E7EB] rounded-md">
                  {customSources.map((cs, idx) => (
                    <div
                      key={`${cs.name}_${idx}`}
                      className={`px-3.5 py-2.5 flex flex-wrap items-start justify-between gap-3 text-xs ${
                        editingCustomIdx === idx ? 'bg-[#5A189A]/[0.05]' : ''
                      }`}
                    >
                      <label className="flex items-start gap-2.5 cursor-pointer min-w-0 flex-1">
                        <input
                          type="checkbox"
                          checked={cs.enabled}
                          onChange={() =>
                            setCustomSources((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, enabled: !item.enabled } : item,
                              ),
                            )
                          }
                          className="mt-0.5 accent-[#5A189A]"
                        />
                        <div className="min-w-0 space-y-0.5">
                          <div className="font-medium text-[#1A1A1A] flex flex-wrap items-center gap-1.5">
                            <span>{cs.name}</span>
                            {cs.verifiedHttpStatus && (
                              <span className="text-[10px] font-mono font-semibold text-[#15803D]">
                                Verified Working (HTTP {cs.verifiedHttpStatus})
                              </span>
                            )}
                            {cs.aiReason && !cs.verifiedHttpStatus && (
                              <span className="text-[10px] font-mono text-[#5A189A]">
                                AI Suggested
                              </span>
                            )}
                            {cs.originSourceId && (
                              <span className="text-[10px] font-mono text-[#5C6470]">Reused</span>
                            )}
                          </div>
                          {cs.endpointUrl ? (
                            <a
                              href={cs.endpointUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex items-center gap-1 text-[#5A189A] hover:underline truncate max-w-full"
                            >
                              <span className="truncate">{cs.endpointUrl}</span>
                              <ExternalLink className="w-3 h-3 shrink-0" />
                            </a>
                          ) : (
                            <div className="text-[#5C6470]">Manual Company List</div>
                          )}
                          {cs.aiReason && (
                            <div className="text-[11px] text-[#5C6470]">{cs.aiReason}</div>
                          )}
                        </div>
                      </label>
                      <div className="flex items-center gap-3 shrink-0 pt-0.5">
                        <button
                          type="button"
                          onClick={() => startEditCustomSource(idx)}
                          className="inline-flex items-center gap-1 text-[#5A189A] hover:underline font-medium"
                        >
                          <Pencil className="w-3 h-3" />
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => removeCustomSource(idx)}
                          className="text-[#DC2626] hover:underline font-medium"
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Reuse from Other Scopes */}
            {showReuseSources && previousCatalogueSources.length > 0 && (
              <div className="p-3.5 rounded-md border border-[#E5E7EB] bg-[#F9FAFB] space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-[#1A1A1A]">
                    Saved Sources from Existing Scopes
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowReuseSources(false)}
                    className="text-[#5C6470] hover:text-[#1A1A1A]"
                  >
                    Done
                  </button>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-44 overflow-y-auto">
                  {previousCatalogueSources.map((src) => {
                    const checked = selectedPreviousIds.has(src.sourceId);
                    const originScopeName = scopeNameById.get(src.scopeId) || 'Existing Scope';
                    return (
                      <label
                        key={src.sourceId}
                        className={`flex items-start gap-2 p-2 rounded border cursor-pointer text-xs bg-white ${
                          checked ? 'border-[#5A189A]/50' : 'border-[#E5E7EB]'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => togglePreviousCustomSource(src)}
                          className="mt-0.5 accent-[#5A189A]"
                        />
                        <div className="min-w-0">
                          <div className="font-medium text-[#1A1A1A] truncate">{src.name}</div>
                          <div className="text-[11px] text-[#5C6470] truncate">
                            {originScopeName} {src.endpointUrl ? `· ${src.endpointUrl}` : ''}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Built-In Directories */}
            <div className="space-y-2.5 pt-3 border-t border-[#F0F1F4]">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-[#1A1A1A]">
                  Built-In Directories ({enabledSources.length}/{BUILTIN_DISCOVERY_SOURCES.length} selected)
                </span>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setShowAllBuiltins((v) => !v)}
                    className="font-medium text-[#5A189A] hover:underline"
                  >
                    {showAllBuiltins
                      ? 'Show recommended only'
                      : `Browse all ${BUILTIN_DISCOVERY_SOURCES.length} directories`}
                  </button>
                  <span className="text-[#D1D5DB]">·</span>
                  <button
                    type="button"
                    onClick={() => setEnabledSources([...ALL_BUILTIN_SOURCE_IDS])}
                    className="text-[#5C6470] hover:text-[#1A1A1A]"
                  >
                    Select all
                  </button>
                  <span className="text-[#D1D5DB]">·</span>
                  <button
                    type="button"
                    onClick={() => setEnabledSources([])}
                    className="text-[#5C6470] hover:text-[#1A1A1A]"
                  >
                    Clear
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-64 overflow-y-auto pr-1">
                {visibleBuiltins.map((src) => {
                  const checked = enabledSources.includes(src.id);
                  const aiReason = builtinReasonMap[src.id];
                  return (
                    <label
                      key={src.id}
                      className={`flex items-start gap-2.5 p-2.5 rounded border cursor-pointer transition-colors ${
                        checked
                          ? 'border-[#5A189A]/45 bg-[#5A189A]/[0.03]'
                          : 'border-[#E5E7EB] bg-white hover:bg-[#F9FAFB]'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleBuiltinSource(src.id)}
                        className="mt-0.5 accent-[#5A189A]"
                      />
                      <div className="text-xs min-w-0">
                        <div className="font-medium text-[#1A1A1A]">{src.name}</div>
                        <div className="text-[11px] text-[#5C6470] line-clamp-2">
                          {aiReason || src.description}
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>
          </div>

          {/* 3. AI-Suggested Qualification Gates & Rules */}
          <div className="bg-white border border-[#E5E7EB] rounded-lg p-4 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-[#1A1A1A]">
                  3. Qualification Gates &amp; Checks
                </h2>
                <p className="text-xs text-[#5C6470] mt-0.5">
                  AI generated these ICPs, hard gates, exclusions, and signals from your prompt. Edit, add, toggle, or delete any check.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddRuleForm((v) => !v)}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-[#1A1A1A] text-white rounded-md hover:bg-[#333333]"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Gate / Check
              </button>
            </div>

            {/* Category Filter Tabs */}
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              {(
                [
                  ['ALL', `All (${rules.length})`],
                  ['ICP', `Segments (${ruleCountsByCat.ICP})`],
                  ['GATE', `Gates (${ruleCountsByCat.GATE})`],
                  ['EXCLUSION', `Exclusions (${ruleCountsByCat.EXCLUSION})`],
                  ['SIGNAL', `Signals (${ruleCountsByCat.SIGNAL})`],
                ] as const
              ).map(([cat, label]) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setRuleFilterCat(cat)}
                  className={`px-3 py-1 rounded-md border font-medium transition-colors ${
                    ruleFilterCat === cat
                      ? 'border-[#5A189A] bg-[#5A189A] text-white'
                      : 'border-[#E5E7EB] bg-white text-[#5C6470] hover:text-[#1A1A1A]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Add New Rule Form */}
            {showAddRuleForm && (
              <div className="p-3.5 rounded-md border border-[#5A189A]/30 bg-[#5A189A]/[0.02] space-y-2.5">
                <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
                  <select
                    value={newRuleCat}
                    onChange={(e) => setNewRuleCat(e.target.value as GateRuleCategory)}
                    className="px-3 py-1.5 text-xs border border-[#E5E7EB] rounded-md bg-white"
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
                    value={newRuleCode}
                    onChange={(e) => setNewRuleCode(e.target.value)}
                    className="px-3 py-1.5 text-xs font-mono bg-white border border-[#E5E7EB] rounded-md"
                  />
                  <input
                    type="text"
                    placeholder="Gate or Check Name"
                    value={newRuleName}
                    onChange={(e) => setNewRuleName(e.target.value)}
                    className="md:col-span-2 px-3 py-1.5 text-xs bg-white border border-[#E5E7EB] rounded-md"
                  />
                </div>
                <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
                  <input
                    type="text"
                    placeholder="Clear rule criteria description..."
                    value={newRuleDesc}
                    onChange={(e) => setNewRuleDesc(e.target.value)}
                    className="md:col-span-3 px-3 py-1.5 text-xs bg-white border border-[#E5E7EB] rounded-md"
                  />
                  <input
                    type="text"
                    placeholder="Purpose code (optional)"
                    value={newRulePurpose}
                    onChange={(e) => setNewRulePurpose(e.target.value)}
                    className="px-3 py-1.5 text-xs font-mono bg-white border border-[#E5E7EB] rounded-md"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={!newRuleName.trim()}
                    onClick={addInlineRule}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-40"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add Check
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowAddRuleForm(false)}
                    className="px-3 py-1.5 text-xs border border-[#E5E7EB] bg-white rounded-md text-[#5C6470]"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {/* Rule List with Full Inline Edit & Delete */}
            <div className="max-h-96 overflow-y-auto border border-[#E5E7EB] rounded-md divide-y divide-[#F0F1F4]">
              {filteredRulesWithIndex.map(({ rule: r, index: idx }) => {
                const isEditing = editingRuleIdx === idx;
                if (isEditing) {
                  return (
                    <div key={`edit_${idx}`} className="p-3 bg-[#5A189A]/[0.03] space-y-2">
                      <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
                        <select
                          value={editRuleCat}
                          onChange={(e) => setEditRuleCat(e.target.value as GateRuleCategory)}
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
                          value={editRuleCode}
                          onChange={(e) => setEditRuleCode(e.target.value)}
                          className="px-2.5 py-1.5 text-xs font-mono border border-[#E5E7EB] rounded bg-white"
                        />
                        <input
                          type="text"
                          value={editRuleName}
                          onChange={(e) => setEditRuleName(e.target.value)}
                          className="md:col-span-2 px-2.5 py-1.5 text-xs border border-[#E5E7EB] rounded bg-white"
                        />
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
                        <input
                          type="text"
                          value={editRuleDesc}
                          onChange={(e) => setEditRuleDesc(e.target.value)}
                          placeholder="Rule description"
                          className="md:col-span-3 px-2.5 py-1.5 text-xs border border-[#E5E7EB] rounded bg-white"
                        />
                        <input
                          type="text"
                          value={editRulePurpose}
                          onChange={(e) => setEditRulePurpose(e.target.value)}
                          placeholder="Purpose code"
                          className="px-2.5 py-1.5 text-xs font-mono border border-[#E5E7EB] rounded bg-white"
                        />
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={commitEditRule}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-[#5A189A] text-white rounded"
                        >
                          <Check className="w-3 h-3" />
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingRuleIdx(null)}
                          className="px-2.5 py-1 text-xs border border-[#E5E7EB] bg-white rounded text-[#5C6470]"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  );
                }

                return (
                  <div
                    key={`${r.category}_${r.code}_${idx}`}
                    className="px-3.5 py-2.5 flex items-start justify-between gap-3 text-xs hover:bg-[#FAFAFC]"
                  >
                    <label className="flex items-start gap-2.5 cursor-pointer flex-1 min-w-0">
                      <input
                        type="checkbox"
                        checked={r.enabled}
                        onChange={() =>
                          setRules((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, enabled: !item.enabled } : item,
                            ),
                          )
                        }
                        className="mt-0.5 accent-[#5A189A]"
                      />
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-semibold text-[#5A189A]">{r.code}</span>
                          <span className="font-mono text-[10px] uppercase text-[#5C6470]">
                            {r.category}
                          </span>
                          <span className="font-medium text-[#1A1A1A]">{r.name}</span>
                          {r.purposeCode && (
                            <span className="font-mono text-[10px] text-[#5C6470]">
                              ({r.purposeCode})
                            </span>
                          )}
                        </div>
                        {r.description && (
                          <div className="text-[#5C6470]">{r.description}</div>
                        )}
                      </div>
                    </label>
                    <div className="flex items-center gap-2 shrink-0 pt-0.5">
                      <button
                        type="button"
                        onClick={() => startEditRule(idx)}
                        className="text-[#5C6470] hover:text-[#5A189A]"
                        title="Edit Check"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setRules((prev) => prev.filter((_, i) => i !== idx));
                          if (editingRuleIdx === idx) setEditingRuleIdx(null);
                        }}
                        className="text-[#8A929E] hover:text-[#DC2626]"
                        title="Delete Check"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}

              {filteredRulesWithIndex.length === 0 && (
                <div className="p-6 text-center text-xs text-[#5C6470]">
                  No checks in this category yet. Click &ldquo;Add Gate / Check&rdquo; to create one.
                </div>
              )}
            </div>
          </div>

          {/* 4. Live Scope Quality & Daily Readiness Check */}
          <ScopeQualityPanel
            mode="config"
            report={liveQualityReport || deterministicQualityReport}
            liveChecking={checkingQuality}
            onRunLiveCheck={handleRunLiveQualityCheck}
            onApplyAutoFix={handleApplyQualityAutoFix}
            onGenerateImprovements={handleGenerateImprovements}
            onApplyImprovementPlan={handleApplyImprovementPlan}
          />

          {/* Action Footer */}
          <div className="flex flex-wrap items-center justify-end gap-3 pb-6">
            <button
              type="button"
              disabled={submitting}
              onClick={() => handleSubmit(false)}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium border border-[#E5E7EB] bg-white text-[#1A1A1A] rounded-md hover:bg-[#F5F6F8] disabled:opacity-50"
            >
              <Save className="w-4 h-4" />
              {submitting ? 'Saving...' : 'Save Scope & Check Effectiveness'}
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => handleSubmit(true)}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-50"
            >
              <Play className="w-4 h-4" />
              {submitting ? 'Starting...' : 'Save & Run'}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
