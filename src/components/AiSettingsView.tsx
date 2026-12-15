import { CheckCircle2, KeyRound, Play, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { useState } from 'react';
import { useOpenRouterConfig } from '../hooks/useOpenRouterConfig.ts';
import { apiFetchJson } from '../lib/safeJson.ts';
import { DEFAULT_SYSTEM_MODELS, FALLBACK_MODEL_PRESETS } from '../shared/catalog.ts';
import {
  clearStoredPersonalKey,
  detectKeyFormat,
  getMaskedKeyBadge,
  getStoredPersonalKey,
  saveStoredPersonalKey,
  validatePersonalKeyForProvider,
} from '../shared/keyFormats.ts';
import type {
  AiEvaluationMode,
  AiHealthStatus,
  DailyConfigRecord,
  EvaluatedGateAudit,
  FallbackProvider,
  GateRuleRecord,
  HarvestScopeRecord,
} from '../shared/types.ts';

interface AiSettingsViewProps {
  config: DailyConfigRecord | null;
  aiHealth: AiHealthStatus | null;
  loadingAiHealth: boolean;
  scopes: HarvestScopeRecord[];
  rules: GateRuleRecord[];
  onRefreshAiHealth: () => void;
  onUpdateConfig: (
    updates: Partial<
      Omit<DailyConfigRecord, 'configId' | 'ownerId' | 'createdAt' | 'updatedAt'>
    >,
  ) => Promise<void>;
}

export function AiSettingsView({
  config,
  aiHealth,
  loadingAiHealth,
  scopes,
  rules,
  onRefreshAiHealth,
  onUpdateConfig,
}: AiSettingsViewProps) {
  const activeScope =
    scopes.find((s) => s.scopeId === config?.activeScopeId) || scopes[0] || null;
  const activeRules = activeScope
    ? rules.filter((r) => r.scopeId === activeScope.scopeId && r.enabled && !r.isDeleted)
    : [];

  // Fallback policy state
  const fallbackProvider: FallbackProvider = config?.fallbackProvider || 'gemini';
  const fallbackModel = config?.fallbackModel || 'gemini-4-hydrogen';
  const [customModelMode, setCustomModelMode] = useState(
    !FALLBACK_MODEL_PRESETS[fallbackProvider].some((p) => p.id === fallbackModel),
  );
  const [customModelInput, setCustomModelInput] = useState(fallbackModel);

  // Personal key modal state (never pre-populates saved key in plaintext)
  const [keyModalOpen, setKeyModalOpen] = useState(false);
  const [keyDraft, setKeyDraft] = useState('');
  const [testingKey, setTestingKey] = useState(false);
  const [keyTestResult, setKeyTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [badgeTick, setBadgeTick] = useState(0);

  // Live Gate Simulator state
  const [simDomain, setSimDomain] = useState('example-agency.in');
  const [simCompany, setSimCompany] = useState('Example Digital Studio Pvt Ltd');
  const [simText, setSimText] = useState(
    'We are a Bengaluru-based Shopify Plus & SEO agency (Example Digital Studio Private Limited) serving 40+ clients across the US, UK, and Australia. Monthly retainers start at $3,500 USD via Stripe and international wire.',
  );
  const [simRunning, setSimRunning] = useState(false);
  const [simResult, setSimResult] = useState<EvaluatedGateAudit | null>(null);
  const [simError, setSimError] = useState('');

  // OpenRouter BYOK Studio
  const openRouter = useOpenRouterConfig();
  const [orKeyInput, setOrKeyInput] = useState('');
  const [orModelSearch, setOrModelSearch] = useState('');
  const [orPrompt, setOrPrompt] = useState(
    'Summarize in 2 sentences why cross-border B2B agencies optimize inbound USD wire fees.',
  );
  const [orRunning, setOrRunning] = useState(false);
  const [orResponse, setOrResponse] = useState<{
    ok: boolean;
    content: string;
    modelUsed: string;
  } | null>(null);

  // TinyFish single-instance test state
  const [tfDomain, setTfDomain] = useState('razorpay.com');
  const [tfRunning, setTfRunning] = useState(false);
  const [tfResult, setTfResult] = useState<{
    ok: boolean;
    message: string;
    legalName?: string;
    cin?: string;
    emails?: string[];
    phones?: string[];
  } | null>(null);

  // GitHub push state
  const [gitTokenInput, setGitTokenInput] = useState('');
  const [gitRepoUrlInput, setGitRepoUrlInput] = useState('https://github.com/ashunpci/Jpslvantage.git');
  const [gitPushing, setGitPushing] = useState(false);
  const [gitPushResult, setGitPushResult] = useState<{
    ok: boolean;
    message: string;
    output?: string;
  } | null>(null);

  void badgeTick;
  const geminiBadge = getMaskedKeyBadge('gemini');
  const claudeBadge = getMaskedKeyBadge('claude');
  const currentBadge = fallbackProvider === 'claude' ? claudeBadge : geminiBadge;

  const draftDetection = keyDraft.trim() ? detectKeyFormat(keyDraft) : null;
  const draftValidation = keyDraft.trim()
    ? validatePersonalKeyForProvider(keyDraft, fallbackProvider)
    : null;

  const handleTestKey = async () => {
    const keyToTest = keyDraft.trim() || getStoredPersonalKey(fallbackProvider);
    if (!keyToTest) {
      setKeyTestResult({ ok: false, message: 'Paste a personal API key to test.' });
      return;
    }
    const validation = validatePersonalKeyForProvider(keyToTest, fallbackProvider);
    if (!validation.valid) {
      setKeyTestResult({ ok: false, message: validation.error || 'Invalid key format.' });
      return;
    }
    setTestingKey(true);
    setKeyTestResult(null);
    try {
      const resp = await apiFetchJson<{ ok: boolean; message: string }>('/api/ai/test-fallback', {
        method: 'POST',
        explicitFallbackKey: validation.normalizedKey,
        body: {
          provider: fallbackProvider,
          model: fallbackModel,
        },
      });
      setKeyTestResult({ ok: resp.ok, message: resp.message });
    } catch (err) {
      setKeyTestResult({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTestingKey(false);
    }
  };

  const handleSavePersonalKey = () => {
    const validation = validatePersonalKeyForProvider(keyDraft, fallbackProvider);
    if (!validation.valid) {
      setKeyTestResult({ ok: false, message: validation.error || 'Invalid key format.' });
      return;
    }
    saveStoredPersonalKey(fallbackProvider, validation.normalizedKey);
    setKeyDraft('');
    setBadgeTick((t) => t + 1);
    setKeyTestResult({
      ok: true,
      message: `Saved locally in browser (${validation.detectedFormat}). Never persisted to Firestore.`,
    });
  };

  const handleRunSimulator = async () => {
    setSimRunning(true);
    setSimError('');
    setSimResult(null);
    try {
      const audit = await apiFetchJson<EvaluatedGateAudit>('/api/pipeline/evaluate', {
        method: 'POST',
        modelPolicy: config || undefined,
        body: {
          domain: simDomain,
          companyName: simCompany,
          aiMode: config?.aiMode || 'lite_hybrid',
          activeRules,
          scopeId: activeScope?.scopeId,
          scopeName: activeScope?.name,
          targetDomain: activeScope?.targetDomain,
          entityLabel: activeScope?.entityLabel,
          evaluatorPromptContext: activeScope?.evaluatorPromptContext,
          modelPolicy: config || undefined,
          pages: [
            {
              url: `https://${simDomain}/`,
              subpath: '/',
              httpStatus: 200,
              sha256Hash: 'simulator',
              pageTitle: simCompany,
              extractedTextClean: simText,
              emails: [`hello@${simDomain}`],
              phones: [],
              currencies: simText.includes('$') || /USD/i.test(simText) ? ['USD ($)'] : [],
              techStack: [],
              legalMentions: [],
            },
          ],
        },
      });
      setSimResult(audit);
    } catch (err) {
      setSimError(err instanceof Error ? err.message : String(err));
    } finally {
      setSimRunning(false);
    }
  };

  const filteredOrModels = openRouter.models
    .filter((m) =>
      `${m.id} ${m.name}`.toLowerCase().includes(orModelSearch.trim().toLowerCase()),
    )
    .slice(0, 60);

  return (
    <div className="space-y-6 max-w-5xl">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold text-[#1A1A1A]">AI &amp; Enrichment Integrations</h1>
        <p className="text-xs sm:text-sm text-[#5C6470]">
          The app runs out of the box using the built-in System AI key. All personal backup keys and extra enrichment connectors below are completely optional.
        </p>
      </div>

      {/* Read-only Server Enrichment Connectors Status */}
      <div className="bg-white border border-[#E5E7EB] rounded-lg p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[#1A1A1A]">
              Server Enrichment Connectors (Optional Add-Ons)
            </h2>
            <p className="text-xs text-[#5C6470]">
              Managed securely via AI Studio Secrets — never stored in the browser. Leave blank if you only want built-in website, Contact Us, and MCA/public registry enrichment.
            </p>
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div className="p-3 rounded-md bg-[#F9FAFB] border border-[#E5E7EB] space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[#1A1A1A]">TinyFish Web Agent</span>
              <span
                className={`font-mono font-semibold ${
                  aiHealth?.enrichmentIntegrations?.tinyfish ? 'text-[#16A34A]' : 'text-[#5C6470]'
                }`}
              >
                {aiHealth?.enrichmentIntegrations?.tinyfish ? 'Connected' : 'Optional'}
              </span>
            </div>
            <p className="text-[#5C6470]">
              Live browser agent for JS-heavy websites (strictly 1 instance at a time). Extracts footer/terms CIN, Contact Us emails, phones &amp; directors.
            </p>
            <div className="font-mono text-[11px] text-[#8A929E]">Secret: TINYFISH_API_KEY</div>
            {aiHealth?.enrichmentIntegrations?.tinyfish && (
              <div className="pt-2 border-t border-[#E5E7EB] space-y-1.5">
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={tfDomain}
                    onChange={(e) => setTfDomain(e.target.value)}
                    placeholder="company.in"
                    className="flex-1 min-w-0 px-2 py-1 text-[11px] font-mono bg-white border border-[#E5E7EB] rounded"
                  />
                  <button
                    type="button"
                    disabled={tfRunning || !tfDomain.trim()}
                    onClick={async () => {
                      setTfRunning(true);
                      setTfResult(null);
                      try {
                        const res = await apiFetchJson<{
                          ok: boolean;
                          message: string;
                          result?: {
                            legalName?: string;
                            cin?: string;
                            emails?: string[];
                            phones?: string[];
                          } | null;
                        }>('/api/enrichment/tinyfish-test', {
                          method: 'POST',
                          body: { domain: tfDomain.trim() },
                        });
                        setTfResult({
                          ok: res.ok,
                          message: res.message,
                          legalName: res.result?.legalName,
                          cin: res.result?.cin,
                          emails: res.result?.emails,
                          phones: res.result?.phones,
                        });
                      } catch (err) {
                        setTfResult({
                          ok: false,
                          message: err instanceof Error ? err.message : String(err),
                        });
                      } finally {
                        setTfRunning(false);
                      }
                    }}
                    className="px-2.5 py-1 text-[11px] font-medium bg-[#5A189A] text-white rounded hover:bg-[#431074] disabled:opacity-50 whitespace-nowrap"
                  >
                    {tfRunning ? 'Running...' : 'Run 1 Test'}
                  </button>
                </div>
                {tfResult && (
                  <div
                    className={`p-2 rounded text-[11px] break-words ${
                      tfResult.ok
                        ? 'bg-emerald-50 text-emerald-900 border border-emerald-200'
                        : 'bg-red-50 text-red-800 border border-red-200'
                    }`}
                  >
                    <div>{tfResult.message}</div>
                    {tfResult.ok && (tfResult.legalName || tfResult.cin) && (
                      <div className="font-mono mt-1">
                        {tfResult.legalName ? `Entity: ${tfResult.legalName}` : ''}
                        {tfResult.cin ? ` · CIN: ${tfResult.cin}` : ''}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="p-3 rounded-md bg-[#F9FAFB] border border-[#E5E7EB] space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[#1A1A1A]">GetLeads API</span>
              <span
                className={`font-mono font-semibold ${
                  aiHealth?.enrichmentIntegrations?.getleads ? 'text-[#16A34A]' : 'text-[#5C6470]'
                }`}
              >
                {aiHealth?.enrichmentIntegrations?.getleads ? 'Connected' : 'Optional'}
              </span>
            </div>
            <p className="text-[#5C6470]">
              Optional B2B decision-maker contact directory lookup by company domain.
            </p>
            <div className="font-mono text-[11px] text-[#8A929E]">Secret: GETLEADS_API_KEY</div>
          </div>

          <div className="p-3 rounded-md bg-[#F9FAFB] border border-[#E5E7EB] space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[#1A1A1A]">Hunter.io v2</span>
              <span
                className={`font-mono font-semibold ${
                  aiHealth?.enrichmentIntegrations?.hunter ? 'text-[#16A34A]' : 'text-[#5C6470]'
                }`}
              >
                {aiHealth?.enrichmentIntegrations?.hunter ? 'Connected' : 'Optional'}
              </span>
            </div>
            <p className="text-[#5C6470]">
              Optional domain email finder (50 free monthly lookups on Hunter free tier).
            </p>
            <div className="font-mono text-[11px] text-[#8A929E]">Secret: HUNTER_API_KEY</div>
          </div>
        </div>
      </div>

      {/* 1. System Health & Throughput Controls */}
      <div className="bg-white border border-[#E5E7EB] rounded-lg p-4 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#1A1A1A]">
              01. System Default AI & Health Probe
            </h2>
            <p className="text-xs text-[#5C6470]">
              Server always invokes the configured system default Gemini model first using environment secrets.
            </p>
          </div>
          <button
            type="button"
            disabled={loadingAiHealth}
            onClick={onRefreshAiHealth}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-[#E5E7EB] rounded-md hover:bg-[#F5F6F8]"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingAiHealth ? 'animate-spin' : ''}`} />
            Refresh Probe
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 py-3 border-y border-[#F0F1F4] text-xs">
          <div>
            <div className="text-[#5C6470]">System Key</div>
            <div className={`font-mono font-semibold mt-0.5 ${aiHealth?.keyConfigured ? 'text-[#16A34A]' : 'text-[#DC2626]'}`}>
              {aiHealth ? (aiHealth.keyConfigured ? 'Configured' : 'Missing') : 'Probing...'}
            </div>
          </div>
          <div>
            <div className="text-[#5C6470]">Flash-Lite</div>
            <div className={`font-mono font-semibold mt-0.5 ${aiHealth?.liteModelAvailable ? 'text-[#16A34A]' : 'text-[#D97706]'}`}>
              {aiHealth ? (aiHealth.liteModelAvailable ? 'Available' : 'Unavailable') : '—'}
            </div>
          </div>
          <div>
            <div className="text-[#5C6470]">Gemini 4 Hydrogen</div>
            <div className={`font-mono font-semibold mt-0.5 ${aiHealth?.hydrogenAvailable ? 'text-[#16A34A]' : 'text-[#D97706]'}`}>
              {aiHealth ? (aiHealth.hydrogenAvailable ? 'Available' : 'Unavailable') : '—'}
            </div>
          </div>
          <div>
            <div className="text-[#5C6470]">Search Grounding</div>
            <div className={`font-mono font-semibold mt-0.5 ${aiHealth?.searchGroundingAvailable ? 'text-[#16A34A]' : 'text-[#D97706]'}`}>
              {aiHealth ? (aiHealth.searchGroundingAvailable ? `Ready (${aiHealth.latencyMs}ms)` : 'Unavailable') : '—'}
            </div>
          </div>
        </div>

        {config && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <label className="space-y-1">
              <span className="text-xs font-medium text-[#5C6470]">System Default Model</span>
              <select
                value={config.defaultSystemModel}
                onChange={(e) => onUpdateConfig({ defaultSystemModel: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-[#E5E7EB] rounded-md bg-white"
              >
                {DEFAULT_SYSTEM_MODELS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-xs font-medium text-[#5C6470]">Default Evaluation Mode</span>
              <select
                value={config.aiMode}
                onChange={(e) => onUpdateConfig({ aiMode: e.target.value as AiEvaluationMode })}
                className="w-full px-3 py-2 text-sm border border-[#E5E7EB] rounded-md bg-white"
              >
                <option value="lite_hybrid">Flash-Lite Hybrid (0-token pre-screen)</option>
                <option value="lite_full">Flash-Lite Full AI</option>
                <option value="hydrogen_deep">Gemini 4 Hydrogen Deep</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-xs font-medium text-[#5C6470]">Default Worker Concurrency</span>
              <input
                type="number"
                min={1}
                max={5}
                value={config.defaultConcurrency}
                onChange={(e) =>
                  onUpdateConfig({
                    defaultConcurrency: Math.min(5, Math.max(1, Number(e.target.value) || 3)),
                  })
                }
                className="w-full px-3 py-2 text-sm font-mono border border-[#E5E7EB] rounded-md"
              />
            </label>
          </div>
        )}
      </div>

      {/* 2. Automatic Failover Policy & Masked Personal Key Manager */}
      {config && (
        <div className="bg-white border border-[#E5E7EB] rounded-lg p-4 sm:p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-[#1A1A1A]">
                02. Optional Backup AI Failover
              </h2>
              <p className="text-xs text-[#5C6470]">
                Not required for daily use. Only activates if the built-in System AI hits rate limits (429/503) or times out.
              </p>
            </div>
            <label className="inline-flex items-center gap-2 text-sm font-medium cursor-pointer">
              <input
                type="checkbox"
                checked={config.fallbackEnabled}
                onChange={(e) => onUpdateConfig({ fallbackEnabled: e.target.checked })}
              />
              <span>Automatic Fallback {config.fallbackEnabled ? 'ON' : 'OFF'}</span>
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="space-y-1">
              <span className="text-xs font-medium text-[#5C6470]">Fallback Provider</span>
              <select
                value={fallbackProvider}
                onChange={(e) => {
                  const nextProv = e.target.value as FallbackProvider;
                  const firstPreset = FALLBACK_MODEL_PRESETS[nextProv][0].id;
                  setCustomModelMode(false);
                  setCustomModelInput(firstPreset);
                  onUpdateConfig({ fallbackProvider: nextProv, fallbackModel: firstPreset });
                }}
                className="w-full px-3 py-2 text-sm border border-[#E5E7EB] rounded-md bg-white"
              >
                <option value="gemini">Google Gemini (AQ.* / AIza*)</option>
                <option value="claude">Anthropic Claude (sk-ant-api03/04-* / sk-ant-oat01-*)</option>
              </select>
            </label>

            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[#5C6470]">Fallback Model</span>
                <button
                  type="button"
                  onClick={() => setCustomModelMode((v) => !v)}
                  className="text-[11px] font-medium text-[#5A189A] hover:underline"
                >
                  {customModelMode ? 'Use Presets' : 'Custom Model ID'}
                </button>
              </div>
              {customModelMode ? (
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={customModelInput}
                    onChange={(e) => setCustomModelInput(e.target.value)}
                    placeholder="Enter exact model ID..."
                    className="flex-1 px-3 py-2 text-sm font-mono border border-[#E5E7EB] rounded-md"
                  />
                  <button
                    type="button"
                    onClick={() => onUpdateConfig({ fallbackModel: customModelInput.trim() })}
                    className="px-3 py-2 text-xs font-medium bg-[#1A1A1A] text-white rounded-md"
                  >
                    Apply
                  </button>
                </div>
              ) : (
                <select
                  value={fallbackModel}
                  onChange={(e) => onUpdateConfig({ fallbackModel: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-[#E5E7EB] rounded-md bg-white"
                >
                  {FALLBACK_MODEL_PRESETS[fallbackProvider].map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label} ({m.id})
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          <div className="p-4 bg-[#F9FAFB] border border-[#E5E7EB] rounded-md flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs space-y-0.5">
              <div className="font-semibold text-[#1A1A1A]">
                Personal {fallbackProvider === 'claude' ? 'Claude' : 'Gemini'} Key Status:{' '}
                <span className={currentBadge.configured ? 'text-[#16A34A]' : 'text-[#5C6470]'}>
                  {currentBadge.label}
                </span>
              </div>
              <div className="text-[#5C6470]">
                Keys live only in browser localStorage and are never written to Firestore or rendered back in plaintext.
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setKeyDraft('');
                setKeyTestResult(null);
                setKeyModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-[#5A189A] text-white rounded-md hover:bg-[#431074] whitespace-nowrap"
            >
              <KeyRound className="w-3.5 h-3.5" />
              Manage Personal Fallback Key
            </button>
          </div>
        </div>
      )}

      {/* 3. Live Gate & Exclusion Simulator */}
      <div className="bg-white border border-[#E5E7EB] rounded-lg p-4 sm:p-6 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-[#1A1A1A]">
            03. Live Gate & Exclusion Simulator
          </h2>
          <p className="text-xs text-[#5C6470]">
            Dry-run any domain + website text snippet directly against the active scope&apos;s {activeRules.length} enabled rules without crawling or writing to Firestore.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <input
            type="text"
            value={simDomain}
            onChange={(e) => setSimDomain(e.target.value)}
            placeholder="domain.com"
            className="px-3 py-2 text-sm font-mono border border-[#E5E7EB] rounded-md"
          />
          <input
            type="text"
            value={simCompany}
            onChange={(e) => setSimCompany(e.target.value)}
            placeholder="Company Name"
            className="px-3 py-2 text-sm border border-[#E5E7EB] rounded-md"
          />
        </div>

        <textarea
          rows={3}
          value={simText}
          onChange={(e) => setSimText(e.target.value)}
          className="w-full p-3 text-xs border border-[#E5E7EB] rounded-md"
        />

        <button
          type="button"
          disabled={simRunning}
          onClick={handleRunSimulator}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-[#1A1A1A] text-white rounded-md hover:bg-[#333333] disabled:opacity-50"
        >
          <Play className="w-3.5 h-3.5" />
          {simRunning ? 'Simulating...' : 'Run Live Gate Simulation'}
        </button>

        {simError && (
          <div className="p-3 text-xs text-[#DC2626] bg-[#FEF2F2] border border-[#FECACA] rounded-md">
            {simError}
          </div>
        )}

        {simResult && (
          <div className="p-4 border border-[#E5E7EB] rounded-md bg-[#F9FAFB] space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 font-mono">
              <span className="font-bold text-[#5A189A]">
                {simResult.qualificationTier} · {simResult.icpSegment}
              </span>
              <span className="text-[#5C6470]">{simResult.modelMeta.transparencySummary}</span>
            </div>
            <p className="text-sm text-[#1A1A1A]">{simResult.rationale}</p>
            <div className="font-mono text-[#5C6470]">
              Signals: {simResult.matchedSignals.join(', ') || 'None'} · Exclusions:{' '}
              {simResult.triggeredExclusions.join(', ') || 'None'}
            </div>
          </div>
        )}
      </div>

      {/* 4. OpenRouter BYOK Studio */}
      <div className="bg-white border border-[#E5E7EB] rounded-lg p-4 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#1A1A1A]">04. Optional OpenRouter Sandbox</h2>
            <p className="text-xs text-[#5C6470]">
              Optional testing playground for third-party OpenRouter models. Not needed for lead discovery or enrichment.
            </p>
          </div>
          <span className="text-xs font-mono text-[#5C6470]">{openRouter.keyStatus.label}</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <input
            type="password"
            value={orKeyInput}
            onChange={(e) => setOrKeyInput(e.target.value)}
            placeholder={openRouter.apiKey ? 'Key saved in browser (paste to replace)' : 'sk-or-v1-...'}
            className="px-3 py-2 text-sm font-mono border border-[#E5E7EB] rounded-md"
          />
          <button
            type="button"
            onClick={async () => {
              const target = orKeyInput.trim() || openRouter.apiKey;
              if (orKeyInput.trim()) {
                openRouter.saveApiKey(orKeyInput.trim());
                setOrKeyInput('');
              }
              await openRouter.verifyKey(target);
            }}
            className="px-3.5 py-2 text-xs font-medium border border-[#E5E7EB] rounded-md hover:bg-[#F5F6F8]"
          >
            Save & Verify OpenRouter Key
          </button>
          <input
            type="text"
            value={orModelSearch}
            onChange={(e) => setOrModelSearch(e.target.value)}
            placeholder="Filter OpenRouter models..."
            className="px-3 py-2 text-sm border border-[#E5E7EB] rounded-md"
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <select
            value={openRouter.selectedModel}
            onChange={(e) => openRouter.saveModel(e.target.value)}
            className="px-3 py-2 text-sm font-mono border border-[#E5E7EB] rounded-md bg-white"
          >
            {filteredOrModels.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={orRunning}
            onClick={async () => {
              setOrRunning(true);
              try {
                const res = await openRouter.sendChatCompletion(orPrompt);
                setOrResponse(res);
              } finally {
                setOrRunning(false);
              }
            }}
            className="px-4 py-2 text-xs font-medium bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-50"
          >
            {orRunning ? 'Sending Completion...' : 'Test OpenRouter Completion'}
          </button>
        </div>

        <textarea
          rows={2}
          value={orPrompt}
          onChange={(e) => setOrPrompt(e.target.value)}
          className="w-full p-2.5 text-xs border border-[#E5E7EB] rounded-md"
        />

        {orResponse && (
          <div
            className={`p-3.5 rounded-md border text-xs space-y-1 ${
              orResponse.ok
                ? 'bg-[#F9FAFB] border-[#E5E7EB] text-[#1A1A1A]'
                : 'bg-[#FEF2F2] border-[#FECACA] text-[#DC2626]'
            }`}
          >
            <div className="font-mono text-[#5C6470]">Model: {orResponse.modelUsed}</div>
            <div className="whitespace-pre-wrap">{orResponse.content}</div>
          </div>
        )}
      </div>

      {/* 05. GitHub Repository Push */}
      <div className="bg-white border border-[#E5E7EB] rounded-lg p-4 sm:p-6 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-[#1A1A1A]">05. Push Code to GitHub</h2>
          <p className="text-xs text-[#5C6470]">
            Enter your GitHub Personal Access Token (PAT) and repository URL to push the latest codebase directly to GitHub.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <input
            type="url"
            value={gitRepoUrlInput}
            onChange={(e) => setGitRepoUrlInput(e.target.value)}
            placeholder="https://github.com/ashunpci/Jpslvantage.git"
            className="px-3 py-2 text-sm font-mono border border-[#E5E7EB] rounded-md"
          />
          <input
            type="password"
            autoComplete="off"
            value={gitTokenInput}
            onChange={(e) => {
              setGitTokenInput(e.target.value);
              setGitPushResult(null);
            }}
            placeholder="GitHub Personal Access Token (ghp_...)"
            className="px-3 py-2 text-sm font-mono border border-[#E5E7EB] rounded-md"
          />
        </div>

        <button
          type="button"
          disabled={gitPushing || !gitTokenInput.trim()}
          onClick={async () => {
            setGitPushing(true);
            setGitPushResult(null);
            try {
              const res = await apiFetchJson<{
                ok: boolean;
                message: string;
                output?: string;
              }>('/api/git/push', {
                method: 'POST',
                body: {
                  token: gitTokenInput.trim(),
                  repoUrl: gitRepoUrlInput.trim() || 'https://github.com/ashunpci/Jpslvantage.git',
                },
              });
              setGitPushResult({
                ok: res.ok,
                message: res.message,
                output: res.output,
              });
              if (res.ok) {
                setGitTokenInput('');
              }
            } catch (err) {
              setGitPushResult({
                ok: false,
                message: err instanceof Error ? err.message : String(err),
              });
            } finally {
              setGitPushing(false);
            }
          }}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-50"
        >
          {gitPushing ? 'Pushing to GitHub...' : 'Push to GitHub'}
        </button>

        {gitPushResult && (
          <div
            className={`p-3.5 rounded-md border text-xs space-y-1 ${
              gitPushResult.ok
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-red-50 border-red-200 text-red-800'
            }`}
          >
            <div className="font-semibold">{gitPushResult.message}</div>
            {gitPushResult.output && (
              <pre className="font-mono text-[11px] bg-white/60 p-2 rounded border border-black/10 overflow-x-auto">
                {gitPushResult.output}
              </pre>
            )}
          </div>
        )}
      </div>

      {/* Masked Personal Fallback Key Modal */}
      {keyModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="bg-white border border-[#E5E7EB] rounded-lg max-w-lg w-full p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-[#1A1A1A]">
                Personal {fallbackProvider === 'claude' ? 'Anthropic Claude' : 'Google Gemini'} Fallback Key
              </h3>
              <button
                type="button"
                onClick={() => setKeyModalOpen(false)}
                className="text-[#5C6470] hover:text-[#1A1A1A]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="text-xs text-[#5C6470] space-y-1">
              <p>
                Current browser status:{' '}
                <strong className="text-[#1A1A1A]">{currentBadge.label}</strong>
              </p>
              <p>
                {fallbackProvider === 'gemini'
                  ? 'Accepts Google AI Studio Auth Keys (AQ.*) or classic Gemini API keys (AIza*).'
                  : 'Accepts Claude Developer API keys (sk-ant-api03-* / sk-ant-api04-*) or OAuth tokens (sk-ant-oat01-*). Org Admin keys (sk-ant-admin*) are blocked.'}
              </p>
            </div>

            <input
              type="password"
              autoComplete="off"
              value={keyDraft}
              onChange={(e) => {
                setKeyDraft(e.target.value);
                setKeyTestResult(null);
              }}
              placeholder={
                fallbackProvider === 'gemini' ? 'Paste AQ.* or AIza* key...' : 'Paste sk-ant-* key...'
              }
              className="w-full px-3 py-2 text-sm font-mono border border-[#E5E7EB] rounded-md"
            />

            {draftDetection && (
              <div className="text-xs flex flex-wrap items-center justify-between gap-2">
                <span
                  className={
                    draftValidation?.valid ? 'text-[#16A34A] font-medium' : 'text-[#DC2626]'
                  }
                >
                  Detected: {draftDetection.label}
                </span>
                {draftValidation?.suggestedProvider && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = draftValidation.suggestedProvider!;
                      onUpdateConfig({
                        fallbackProvider: target,
                        fallbackModel: FALLBACK_MODEL_PRESETS[target][0].id,
                      });
                    }}
                    className="font-semibold text-[#5A189A] hover:underline"
                  >
                    Switch to {draftValidation.suggestedProvider === 'gemini' ? 'Google Gemini' : 'Anthropic Claude'}
                  </button>
                )}
              </div>
            )}

            {keyTestResult && (
              <div
                className={`p-3 rounded-md text-xs flex items-start gap-2 ${
                  keyTestResult.ok
                    ? 'bg-[#F0FDF4] border border-[#BBF7D0] text-[#15803D]'
                    : 'bg-[#FEF2F2] border border-[#FECACA] text-[#DC2626]'
                }`}
              >
                {keyTestResult.ok && <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />}
                <span>{keyTestResult.message}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#F0F1F4]">
              <button
                type="button"
                onClick={() => {
                  clearStoredPersonalKey(fallbackProvider);
                  setKeyDraft('');
                  setBadgeTick((t) => t + 1);
                  setKeyTestResult({ ok: true, message: 'Removed stored personal key from this browser.' });
                }}
                className="text-xs font-medium text-[#DC2626] hover:underline"
              >
                Remove Saved Key
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={testingKey}
                  onClick={handleTestKey}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-[#E5E7EB] rounded-md hover:bg-[#F5F6F8] disabled:opacity-50"
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-[#5A189A]" />
                  {testingKey ? 'Testing...' : 'Test Connection'}
                </button>
                <button
                  type="button"
                  disabled={!keyDraft.trim()}
                  onClick={handleSavePersonalKey}
                  className="px-4 py-1.5 text-xs font-medium bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-40"
                >
                  Save Key
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
