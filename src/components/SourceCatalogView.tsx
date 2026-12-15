import {
  Check,
  CopyPlus,
  FlaskConical,
  Globe,
  List,
  Pencil,
  Play,
  Plus,
  Save,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { apiFetchJson } from '../lib/safeJson.ts';
import {
  ALL_BUILTIN_SOURCE_IDS,
  BUILTIN_DISCOVERY_SOURCES,
  ENRICHMENT_HARD_RULES,
  PIPELINE_PHASE_DEFINITIONS,
  PIPELINE_PHASE_SOURCES,
} from '../shared/catalog.ts';
import type {
  CustomAccessPattern,
  CustomSourceRecord,
  DiscoveredCandidate,
  HarvestScopeRecord,
  PipelinePhaseKey,
  PipelinePhaseSourceStatus,
} from '../shared/types.ts';

interface SourceCatalogViewProps {
  scopes: HarvestScopeRecord[];
  selectedScopeId: string;
  customSources: CustomSourceRecord[];
  isPipelineRunning: boolean;
  canRun?: boolean;
  isAdmin?: boolean;
  onSelectScope: (scopeId: string) => void;
  onUpdateScopeSources: (
    scopeId: string,
    updates: { enabledSources?: string[]; maxLeadsPerRun?: number; autoEnrichTier1And2?: boolean },
  ) => Promise<void>;
  onSaveCustomSource: (
    source: Partial<CustomSourceRecord> & {
      scopeId: string;
      name: string;
      accessPattern: CustomAccessPattern;
    },
  ) => Promise<void>;
  onDeleteCustomSource: (sourceId: string) => Promise<void>;
  onHarvestSingleSource: (scope: HarvestScopeRecord, sourceId: string) => void;
  onToast?: (message: string, tone?: 'success' | 'info' | 'error') => void;
}

type PhaseFilterKey = 'all' | PipelinePhaseKey;

function friendlySourceType(pattern?: string): string {
  switch (pattern) {
    case 'JSON_API':
      return 'Live Feed (Auto-detected)';
    case 'XML_SITEMAP':
      return 'Website Sitemap (Auto-detected)';
    case 'MANUAL_LIST':
      return 'Company List';
    case 'SSR_HTML':
      return 'Website URL (Auto-detected)';
    case 'BROWSER_SPA_GROUNDED':
      return 'Partner Directory';
    case 'API_DIRECTORY':
      return 'Live Directory';
    default:
      return 'Web Directory';
  }
}

function statusTextClass(status: PipelinePhaseSourceStatus): string {
  switch (status) {
    case 'active':
      return 'text-[#16A34A]';
    case 'fallback':
      return 'text-[#D97706]';
    case 'optional':
      return 'text-[#5A189A]';
    case 'disabled_policy':
      return 'text-[#DC2626]';
    default:
      return 'text-[#5C6470]';
  }
}

export function SourceCatalogView({
  scopes,
  selectedScopeId,
  customSources,
  isPipelineRunning,
  canRun = true,
  isAdmin = true,
  onSelectScope,
  onUpdateScopeSources,
  onSaveCustomSource,
  onDeleteCustomSource,
  onHarvestSingleSource,
  onToast,
}: SourceCatalogViewProps) {
  const scope = scopes.find((s) => s.scopeId === selectedScopeId) || scopes[0] || null;
  const scopedCustom = scope
    ? customSources.filter((cs) => cs.scopeId === scope.scopeId)
    : [];

  const builderRef = useRef<HTMLDivElement | null>(null);

  // All-phase view filter (Stage 0..5 or All Phases)
  const [activePhase, setActivePhase] = useState<PhaseFilterKey>('all');

  // Simplified URL-first source form (backend auto-detects JSON, XML, HTML, or Manual List)
  const [editingSourceId, setEditingSourceId] = useState<string | null>(null);
  const [csName, setCsName] = useState('');
  const [inputMode, setInputMode] = useState<'url' | 'list'>('url');
  const [csEndpoint, setCsEndpoint] = useState('');
  const [csManualText, setCsManualText] = useState('');
  const [detectedPattern, setDetectedPattern] = useState<CustomAccessPattern>('SSR_HTML');
  const [detectedLabel, setDetectedLabel] = useState('');
  const [csEnabled, setCsEnabled] = useState(true);

  // Previous catalogue reuse selection
  const [selectedReuseIds, setSelectedReuseIds] = useState<string[]>([]);
  const [importingReuse, setImportingReuse] = useState(false);

  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState('');
  const [previewCandidates, setPreviewCandidates] = useState<DiscoveredCandidate[]>([]);
  const [saving, setSaving] = useState(false);

  const scopeNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of scopes) map.set(s.scopeId, s.name);
    return map;
  }, [scopes]);

  const activeBuiltinIds = useMemo(() => {
    if (!scope) return [];
    return (scope.enabledSources || []).filter((id) => ALL_BUILTIN_SOURCE_IDS.includes(id));
  }, [scope]);

  const scopedFingerprints = useMemo(() => {
    const set = new Set<string>();
    for (const cs of scopedCustom) {
      set.add(
        `${cs.name.trim().toLowerCase()}|${(cs.endpointUrl || '').trim().toLowerCase()}`,
      );
    }
    return set;
  }, [scopedCustom]);

  // Previous custom sources created in other scopes (deduplicated)
  const previousCatalogueSources = useMemo(() => {
    if (!scope) return [];
    const seen = new Set<string>();
    const list: CustomSourceRecord[] = [];
    for (const src of customSources) {
      if (src.scopeId === scope.scopeId) continue;
      const fp = `${src.name.trim().toLowerCase()}|${(src.endpointUrl || '').trim().toLowerCase()}|${(src.manualListText || '').trim().slice(0, 80)}`;
      if (seen.has(fp)) continue;
      seen.add(fp);
      list.push(src);
    }
    return list;
  }, [customSources, scope]);

  if (!scope) {
    return (
      <div className="bg-white border border-[#E5E7EB] rounded-lg p-8 text-sm text-[#5C6470]">
        Create a target scope first to manage lead sources.
      </div>
    );
  }

  const resetForm = () => {
    setEditingSourceId(null);
    setCsName('');
    setInputMode('url');
    setCsEndpoint('');
    setCsManualText('');
    setDetectedPattern('SSR_HTML');
    setDetectedLabel('');
    setCsEnabled(true);
    setPreviewCandidates([]);
    setTestError('');
  };

  const handleStartEdit = (cs: CustomSourceRecord) => {
    const isList = cs.accessPattern === 'MANUAL_LIST' && !cs.endpointUrl;
    setEditingSourceId(cs.sourceId);
    setCsName(cs.name);
    setInputMode(isList ? 'list' : 'url');
    setCsEndpoint(cs.endpointUrl || '');
    setCsManualText(cs.manualListText || '');
    setDetectedPattern(cs.accessPattern || 'SSR_HTML');
    setDetectedLabel('');
    setCsEnabled(cs.enabled);
    setTestError('');
    setPreviewCandidates([]);
    if (activePhase !== 'all' && activePhase !== 'stage_0_discovery') {
      setActivePhase('stage_0_discovery');
    }
    setTimeout(() => {
      builderRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 50);
  };

  const handleToggleBuiltinSource = async (sourceId: string) => {
    if (!isAdmin) return;
    const exists = activeBuiltinIds.includes(sourceId);
    const next = exists
      ? activeBuiltinIds.filter((id) => id !== sourceId)
      : [...activeBuiltinIds, sourceId];
    try {
      await onUpdateScopeSources(scope.scopeId, { enabledSources: next });
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Failed to update source.', 'error');
    }
  };

  const handleToggleCustomEnabled = async (cs: CustomSourceRecord) => {
    if (!isAdmin) return;
    try {
      await onSaveCustomSource({
        ...cs,
        enabled: !cs.enabled,
      });
      onToast?.(
        `"${cs.name}" ${!cs.enabled ? 'turned on' : 'paused'} for ${scope.name}.`,
        'info',
      );
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Failed to update source.', 'error');
    }
  };

  const handleAddPreviousSource = async (src: CustomSourceRecord) => {
    if (!isAdmin) return;
    setImportingReuse(true);
    try {
      await onSaveCustomSource({
        scopeId: scope.scopeId,
        name: src.name,
        accessPattern: src.accessPattern,
        endpointUrl: src.endpointUrl || '',
        jsonArrayPath: src.jsonArrayPath || '',
        jsonWebsiteField: src.jsonWebsiteField || 'website',
        jsonNameField: src.jsonNameField || 'name',
        jsonCityField: src.jsonCityField || 'city',
        cssLinkSelector: src.cssLinkSelector || 'a[href^="http"]',
        manualListText: src.manualListText || '',
        enabled: true,
      });
      setSelectedReuseIds((prev) => prev.filter((id) => id !== src.sourceId));
      onToast?.(`Added "${src.name}" to ${scope.name}.`, 'success');
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Failed to add source.', 'error');
    } finally {
      setImportingReuse(false);
    }
  };

  const handleAddSelectedPrevious = async () => {
    if (!isAdmin || selectedReuseIds.length === 0) return;
    const toAdd = previousCatalogueSources.filter((s) => selectedReuseIds.includes(s.sourceId));
    if (toAdd.length === 0) return;
    setImportingReuse(true);
    try {
      for (const src of toAdd) {
        await onSaveCustomSource({
          scopeId: scope.scopeId,
          name: src.name,
          accessPattern: src.accessPattern,
          endpointUrl: src.endpointUrl || '',
          jsonArrayPath: src.jsonArrayPath || '',
          jsonWebsiteField: src.jsonWebsiteField || 'website',
          jsonNameField: src.jsonNameField || 'name',
          jsonCityField: src.jsonCityField || 'city',
          cssLinkSelector: src.cssLinkSelector || 'a[href^="http"]',
          manualListText: src.manualListText || '',
          enabled: true,
        });
      }
      setSelectedReuseIds([]);
      onToast?.(
        `Added ${toAdd.length} saved source${toAdd.length === 1 ? '' : 's'} to ${scope.name}.`,
        'success',
      );
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Failed to import sources.', 'error');
    } finally {
      setImportingReuse(false);
    }
  };

  const handleTestCustom = async () => {
    const endpoint = inputMode === 'url' ? csEndpoint.trim() : '';
    const manual = inputMode === 'list' ? csManualText.trim() : '';
    if (!endpoint && !manual) {
      setTestError(
        inputMode === 'url'
          ? 'Paste a website URL above to test it.'
          : 'Paste at least one company website above to test it.',
      );
      return;
    }

    setTesting(true);
    setTestError('');
    setPreviewCandidates([]);
    setDetectedLabel('');
    try {
      const resp = await apiFetchJson<{
        candidates: DiscoveredCandidate[];
        count: number;
        detectedPattern?: CustomAccessPattern;
        detectedFormatLabel?: string;
      }>('/api/sources/test', {
        method: 'POST',
        body: {
          limit: 5,
          customSource: {
            sourceId: editingSourceId || 'preview_test',
            name: csName || 'Preview Source',
            accessPattern: inputMode === 'list' ? 'MANUAL_LIST' : detectedPattern,
            endpointUrl: endpoint,
            manualListText: manual,
          },
        },
      });
      if (resp.detectedPattern) setDetectedPattern(resp.detectedPattern);
      if (resp.detectedFormatLabel) setDetectedLabel(resp.detectedFormatLabel);
      setPreviewCandidates(resp.candidates || []);
      if ((resp.candidates || []).length === 0) {
        setTestError('Website opened cleanly, but no company links were detected on this page.');
      }
    } catch (err) {
      setTestError(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  };

  const handleSaveCustom = async () => {
    if (!csName.trim()) {
      setTestError('Give this source a friendly name before saving.');
      return;
    }
    if (inputMode === 'url' && !csEndpoint.trim()) {
      setTestError('Paste the website URL to pull leads from.');
      return;
    }
    if (inputMode === 'list' && !csManualText.trim()) {
      setTestError('Paste at least one company name or website.');
      return;
    }

    setSaving(true);
    setTestError('');
    try {
      const isEditing = Boolean(editingSourceId);
      const patternToSave: CustomAccessPattern =
        inputMode === 'list'
          ? 'MANUAL_LIST'
          : detectedPattern === 'MANUAL_LIST'
            ? 'SSR_HTML'
            : detectedPattern;

      await onSaveCustomSource({
        ...(editingSourceId ? { sourceId: editingSourceId } : {}),
        scopeId: scope.scopeId,
        name: csName.trim(),
        accessPattern: patternToSave,
        endpointUrl: inputMode === 'list' ? '' : csEndpoint.trim(),
        jsonArrayPath: '',
        jsonWebsiteField: 'website',
        jsonNameField: 'name',
        jsonCityField: 'city',
        cssLinkSelector: 'a[href^="http"]',
        manualListText: inputMode === 'list' ? csManualText.trim() : '',
        enabled: csEnabled,
      });
      onToast?.(
        isEditing ? `Updated source "${csName.trim()}".` : `Added source "${csName.trim()}".`,
        'success',
      );
      resetForm();
    } catch (err) {
      setTestError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteCustom = async (cs: CustomSourceRecord) => {
    try {
      await onDeleteCustomSource(cs.sourceId);
      if (editingSourceId === cs.sourceId) resetForm();
      onToast?.(`Removed source "${cs.name}".`, 'info');
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Failed to remove source.', 'error');
    }
  };

  const enabledCustomCount = scopedCustom.filter((c) => c.enabled).length;
  const showStage0 = activePhase === 'all' || activePhase === 'stage_0_discovery';
  const nonDiscoveryPhases = PIPELINE_PHASE_DEFINITIONS.filter(
    (p) => p.key !== 'stage_0_discovery',
  );
  const visiblePipelinePhases =
    activePhase === 'all'
      ? nonDiscoveryPhases
      : nonDiscoveryPhases.filter((p) => p.key === activePhase);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 sm:gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-[#1A1A1A]">
            All-Phase Lead Source Catalogue
          </h1>
          <p className="text-xs sm:text-sm text-[#5C6470]">
            Complete map of every source used across all 6 stages — finding leads, checking websites against gateway rules (G1–G7), discovering people &amp; emails, and verifying domains.
          </p>
        </div>

        <select
          value={scope.scopeId}
          onChange={(e) => {
            onSelectScope(e.target.value);
            resetForm();
            setSelectedReuseIds([]);
          }}
          className="w-full sm:w-auto sm:min-w-[240px] px-3 py-2.5 sm:py-2 text-sm bg-white border border-[#E5E7EB] rounded-md text-[#1A1A1A]"
        >
          {scopes.map((s) => (
            <option key={s.scopeId} value={s.scopeId}>
              Scope: {s.name}
            </option>
          ))}
        </select>
      </div>

      {/* Phase Navigation Strip (Stage 0 .. Stage 5) */}
      <div className="bg-white border border-[#E5E7EB] rounded-lg p-3 space-y-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setActivePhase('all')}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
              activePhase === 'all'
                ? 'bg-[#5A189A] text-white'
                : 'text-[#5C6470] hover:bg-[#F5F6F8] hover:text-[#1A1A1A]'
            }`}
          >
            All 6 Stages
          </button>
          {PIPELINE_PHASE_DEFINITIONS.map((phase) => {
            const count =
              phase.key === 'stage_0_discovery'
                ? BUILTIN_DISCOVERY_SOURCES.length + scopedCustom.length
                : PIPELINE_PHASE_SOURCES.filter((s) => s.phase === phase.key).length;
            const active = activePhase === phase.key;
            return (
              <button
                key={phase.key}
                type="button"
                onClick={() => setActivePhase(phase.key)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                  active
                    ? 'bg-[#5A189A] text-white'
                    : 'text-[#5C6470] hover:bg-[#F5F6F8] hover:text-[#1A1A1A]'
                }`}
              >
                {phase.stageBadge} · {phase.title.split('(')[0].trim()} ({count})
              </button>
            );
          })}
        </div>

        {/* Simple Lead Target Settings */}
        <div className="pt-3 border-t border-[#F0F1F4] flex flex-wrap items-center justify-between gap-4 text-sm">
          <div className="flex flex-wrap items-center gap-5">
            <label className="inline-flex items-center gap-2 text-xs">
              <span className="text-[#5C6470] font-medium">Fresh Leads Per Search (100–250):</span>
              <input
                type="number"
                min={100}
                max={250}
                disabled={!isAdmin}
                value={Math.max(100, scope.maxLeadsPerRun || 100)}
                onChange={(e) =>
                  isAdmin &&
                  onUpdateScopeSources(scope.scopeId, {
                    maxLeadsPerRun: Math.min(250, Math.max(100, Number(e.target.value) || 100)),
                  })
                }
                className="w-20 px-2 py-1 font-mono border border-[#E5E7EB] rounded text-xs disabled:bg-slate-50"
              />
            </label>
            <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
              <input
                type="checkbox"
                disabled={!isAdmin}
                checked={scope.autoEnrichTier1And2}
                onChange={(e) =>
                  isAdmin &&
                  onUpdateScopeSources(scope.scopeId, {
                    autoEnrichTier1And2: e.target.checked,
                  })
                }
              />
              <span>Auto-run Stages 3–5 (Contact Us, LinkedIn, Google Business &amp; MX check) on qualified leads</span>
            </label>
          </div>
          <span className="text-xs font-mono text-[#5A189A] font-medium">
            {activeBuiltinIds.length} / {BUILTIN_DISCOVERY_SOURCES.length} Directories ·{' '}
            {enabledCustomCount} Custom URL{enabledCustomCount === 1 ? '' : 's'} ·{' '}
            {PIPELINE_PHASE_SOURCES.length} Enrichment &amp; Audit Sources
          </span>
        </div>
      </div>

      {/* ==================== STAGE 0: LEAD DISCOVERY ==================== */}
      {showStage0 && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#5A189A]">
                Stage 0 · Find Leads (Discovery)
              </div>
              <h2 className="text-base sm:text-lg font-bold text-[#1A1A1A]">
                Partner Directories, India Registries &amp; Custom Source URLs
              </h2>
              <p className="text-xs text-[#5C6470]">
                Where new companies enter the pipeline — includes Google Partners, Shopify, HubSpot, Clutch, GoodFirms, DesignRush, TheCompanyCheck, ZaubaCorp, and any custom URL you add.
              </p>
            </div>
          </div>

          {/* Add / Edit Source URL Card */}
          {isAdmin && (
            <div
              ref={builderRef}
              className="bg-white border border-[#E5E7EB] rounded-lg p-4 sm:p-6 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-base font-semibold text-[#1A1A1A]">
                    {editingSourceId ? 'Edit Source URL' : 'Add a New Source URL'}
                  </h3>
                  <p className="text-xs text-[#5C6470]">
                    {editingSourceId
                      ? 'Update the name, website URL, or company list below and click Update Source.'
                      : 'Just give your source a name and paste any website, directory, sitemap, or feed URL. Jio Vantage automatically detects the format in the background.'}
                  </p>
                </div>
                {editingSourceId && (
                  <button
                    type="button"
                    onClick={resetForm}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium border border-[#E5E7EB] rounded text-[#5C6470] hover:text-[#1A1A1A]"
                  >
                    <X className="w-3.5 h-3.5" />
                    Cancel Edit
                  </button>
                )}
              </div>

              <div className="inline-flex p-1 bg-[#F5F6F8] border border-[#E5E7EB] rounded-md text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setInputMode('url');
                    setTestError('');
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded font-medium transition-colors ${
                    inputMode === 'url'
                      ? 'bg-white text-[#5A189A] shadow-xs'
                      : 'text-[#5C6470] hover:text-[#1A1A1A]'
                  }`}
                >
                  <Globe className="w-3.5 h-3.5" />
                  Website / Directory URL
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setInputMode('list');
                    setTestError('');
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded font-medium transition-colors ${
                    inputMode === 'list'
                      ? 'bg-white text-[#5A189A] shadow-xs'
                      : 'text-[#5C6470] hover:text-[#1A1A1A]'
                  }`}
                >
                  <List className="w-3.5 h-3.5" />
                  Paste Company List
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="text-xs font-medium text-[#5C6470]">Source Name</span>
                  <input
                    type="text"
                    placeholder="e.g., Clutch Top Agencies India"
                    value={csName}
                    onChange={(e) => setCsName(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-[#E5E7EB] rounded-md focus:outline-none focus:border-[#5A189A]"
                  />
                </label>

                {inputMode === 'url' && (
                  <label className="space-y-1">
                    <span className="text-xs font-medium text-[#5C6470]">Website URL to Search</span>
                    <input
                      type="url"
                      placeholder="https://example.com/partners or sitemap/feed URL"
                      value={csEndpoint}
                      onChange={(e) => setCsEndpoint(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-[#E5E7EB] rounded-md focus:outline-none focus:border-[#5A189A]"
                    />
                  </label>
                )}
              </div>

              {inputMode === 'list' && (
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-[#5C6470]">
                    Company Names &amp; Websites (one per line)
                  </span>
                  <textarea
                    rows={4}
                    placeholder={'Acme Digital | acme-digital.in\nBright Labs | brightlabs.co.in'}
                    value={csManualText}
                    onChange={(e) => setCsManualText(e.target.value)}
                    className="w-full p-3 text-xs font-mono border border-[#E5E7EB] rounded-md focus:outline-none focus:border-[#5A189A]"
                  />
                </label>
              )}

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={testing}
                  onClick={handleTestCustom}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium border border-[#E5E7EB] bg-white rounded-md hover:bg-[#F5F6F8] disabled:opacity-50"
                >
                  <FlaskConical className="w-3.5 h-3.5 text-[#5A189A]" />
                  {testing ? 'Checking URL...' : 'Test Source URL'}
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleSaveCustom}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-50"
                >
                  {editingSourceId ? <Save className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                  {saving ? 'Saving...' : editingSourceId ? 'Update Source' : 'Save Source'}
                </button>
                {editingSourceId && (
                  <button
                    type="button"
                    onClick={resetForm}
                    className="px-3.5 py-2 text-xs font-medium border border-[#E5E7EB] bg-white text-[#5C6470] rounded-md hover:bg-[#F5F6F8]"
                  >
                    Cancel
                  </button>
                )}
              </div>

              {testError && (
                <div className="p-3 text-xs text-[#DC2626] bg-[#FEF2F2] border border-[#FECACA] rounded-md">
                  {testError}
                </div>
              )}

              {previewCandidates.length > 0 && (
                <div className="border border-[#E5E7EB] rounded-md overflow-hidden">
                  <div className="px-3 py-2 bg-[#F9FAFB] border-b border-[#E5E7EB] text-xs font-semibold text-[#16A34A]">
                    Ready to use · Auto-detected {detectedLabel || friendlySourceType(detectedPattern)} · Found {previewCandidates.length} sample companies
                  </div>
                  <div className="divide-y divide-[#F0F1F4] text-xs">
                    {previewCandidates.map((c) => (
                      <div key={c.leadId} className="px-3 py-2 flex items-center justify-between gap-2">
                        <span className="font-medium text-[#1A1A1A] truncate">{c.companyName}</span>
                        <span className="font-mono text-[#5A189A] shrink-0">{c.domain}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Your Added Source URLs for Active Scope */}
          <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#E5E7EB] flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[#1A1A1A]">
                  Your Added URLs &amp; Lists for {scope.name} ({scopedCustom.length})
                </h3>
                <p className="text-xs text-[#5C6470]">
                  Turn sources on or off, edit the URL, run a quick search, or remove them anytime.
                </p>
              </div>
            </div>
            {scopedCustom.length === 0 ? (
              <div className="p-6 text-xs text-[#5C6470] text-center">
                No custom URLs added to this scope yet.
                {isAdmin ? ' Paste a website URL above or pick from your previously saved sources below.' : ''}
              </div>
            ) : (
              <div className="divide-y divide-[#F0F1F4]">
                {scopedCustom.map((cs) => (
                  <div
                    key={cs.sourceId}
                    className={`px-4 sm:px-5 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs ${
                      editingSourceId === cs.sourceId ? 'bg-[#5A189A]/[0.05]' : 'hover:bg-[#F9FAFB]'
                    } ${!cs.enabled ? 'opacity-65' : ''}`}
                  >
                    <label
                      className={`flex items-start gap-3 min-w-0 flex-1 ${
                        isAdmin ? 'cursor-pointer' : 'cursor-default'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={cs.enabled}
                        disabled={!isAdmin}
                        onChange={() => handleToggleCustomEnabled(cs)}
                        className="mt-0.5 shrink-0 accent-[#5A189A]"
                      />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-sm text-[#1A1A1A]">{cs.name}</span>
                          <span
                            className={`text-[11px] font-medium ${
                              cs.enabled ? 'text-[#16A34A]' : 'text-[#8A929E]'
                            }`}
                          >
                            {cs.enabled ? 'Active' : 'Paused'}
                          </span>
                        </div>
                        <div className="text-[#5C6470] break-all mt-0.5">
                          {friendlySourceType(cs.accessPattern)}
                          {cs.endpointUrl ? ` · ${cs.endpointUrl}` : ''}
                        </div>
                      </div>
                    </label>
                    <div className="flex items-center gap-2 sm:gap-3 shrink-0 self-end sm:self-auto">
                      {canRun && (
                        <button
                          type="button"
                          disabled={isPipelineRunning}
                          onClick={() => onHarvestSingleSource(scope, cs.sourceId)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-[#E5E7EB] bg-white rounded hover:bg-[#F5F6F8] disabled:opacity-40 font-medium"
                        >
                          <Play className="w-3 h-3 text-[#5A189A]" />
                          Run
                        </button>
                      )}
                      {isAdmin && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleStartEdit(cs)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-[#E5E7EB] bg-white text-[#5A189A] rounded hover:bg-[#5A189A]/[0.05] font-medium"
                          >
                            <Pencil className="w-3 h-3" />
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteCustom(cs)}
                            className="inline-flex items-center justify-center p-1.5 text-[#8A929E] hover:text-[#DC2626] rounded hover:bg-rose-50"
                            title="Remove Source"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Reuse Previously Added Sources from Other Scopes */}
          {isAdmin && previousCatalogueSources.length > 0 && (
            <div className="bg-white border border-[#E5E7EB] rounded-lg p-4 sm:p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <CopyPlus className="w-4 h-4 text-[#5A189A]" />
                    <h3 className="text-base font-semibold text-[#1A1A1A]">
                      Reuse Saved Sources from Other Scopes ({previousCatalogueSources.length})
                    </h3>
                  </div>
                  <p className="text-xs text-[#5C6470] mt-0.5">
                    Already added a good website URL in another scope? Add it to{' '}
                    <span className="font-medium text-[#1A1A1A]">{scope.name}</span> in one click.
                  </p>
                </div>
                {selectedReuseIds.length > 0 && (
                  <button
                    type="button"
                    disabled={importingReuse}
                    onClick={handleAddSelectedPrevious}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-50"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {importingReuse ? 'Adding...' : `Add ${selectedReuseIds.length} Selected`}
                  </button>
                )}
              </div>

              <div className="divide-y divide-[#F0F1F4] border border-[#E5E7EB] rounded-md max-h-60 overflow-y-auto">
                {previousCatalogueSources.map((src) => {
                  const fp = `${src.name.trim().toLowerCase()}|${(src.endpointUrl || '').trim().toLowerCase()}`;
                  const alreadyInScope = scopedFingerprints.has(fp);
                  const checked = selectedReuseIds.includes(src.sourceId);
                  const originScopeName = scopeNameById.get(src.scopeId) || 'Other Scope';
                  return (
                    <div
                      key={src.sourceId}
                      className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs hover:bg-[#F9FAFB]"
                    >
                      <label className="flex items-start gap-2.5 min-w-0 flex-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={alreadyInScope}
                          onChange={() =>
                            setSelectedReuseIds((prev) =>
                              prev.includes(src.sourceId)
                                ? prev.filter((id) => id !== src.sourceId)
                                : [...prev, src.sourceId],
                            )
                          }
                          className="mt-0.5 accent-[#5A189A]"
                        />
                        <div className="min-w-0">
                          <div className="font-medium text-[#1A1A1A] truncate">{src.name}</div>
                          <div className="text-[11px] text-[#5C6470] truncate">
                            From {originScopeName}
                            {src.endpointUrl
                              ? ` · ${src.endpointUrl}`
                              : ` · ${friendlySourceType(src.accessPattern)}`}
                          </div>
                        </div>
                      </label>

                      {alreadyInScope ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#16A34A] shrink-0">
                          <Check className="w-3.5 h-3.5" />
                          Added
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={importingReuse}
                          onClick={() => handleAddPreviousSource(src)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium border border-[#E5E7EB] bg-white text-[#5A189A] rounded hover:bg-[#5A189A]/[0.05] disabled:opacity-40 shrink-0"
                        >
                          <Plus className="w-3 h-3" />
                          Add
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Built-In Partner Directories & India Registries (18 Sources) */}
          <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#E5E7EB] flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="text-sm font-semibold text-[#1A1A1A]">
                  Built-In Partner Directories &amp; India Registries ({activeBuiltinIds.length} of{' '}
                  {BUILTIN_DISCOVERY_SOURCES.length} Selected)
                </span>
                <p className="text-xs text-[#5C6470]">
                  Turn directories on or off for this scope. Previously found companies are automatically skipped.
                </p>
              </div>
              {isAdmin && (
                <div className="flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateScopeSources(scope.scopeId, {
                        enabledSources: [...ALL_BUILTIN_SOURCE_IDS],
                      })
                    }
                    className="font-medium text-[#5A189A] hover:underline"
                  >
                    Select all {BUILTIN_DISCOVERY_SOURCES.length}
                  </button>
                  <span className="text-[#D1D5DB]">·</span>
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateScopeSources(scope.scopeId, {
                        enabledSources: [],
                      })
                    }
                    className="font-medium text-[#5C6470] hover:text-[#1A1A1A] hover:underline"
                  >
                    Unselect all
                  </button>
                </div>
              )}
            </div>
            <div className="divide-y divide-[#F0F1F4]">
              {BUILTIN_DISCOVERY_SOURCES.map((src) => {
                const checked = activeBuiltinIds.includes(src.id);
                return (
                  <div
                    key={src.id}
                    className={`px-4 sm:px-5 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 hover:bg-[#F9FAFB] ${
                      !checked ? 'opacity-65' : ''
                    }`}
                  >
                    <label
                      className={`flex items-start gap-3 flex-1 min-w-0 ${
                        isAdmin ? 'cursor-pointer' : 'cursor-default'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!isAdmin}
                        onChange={() => handleToggleBuiltinSource(src.id)}
                        aria-label={src.name}
                        className="mt-1 shrink-0 accent-[#5A189A]"
                      />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span className="text-sm font-medium text-[#1A1A1A]">{src.name}</span>
                          <span
                            className={`text-[11px] font-medium ${
                              checked ? 'text-[#16A34A]' : 'text-[#8A929E]'
                            }`}
                          >
                            {checked ? 'Active' : 'Off'}
                          </span>
                        </div>
                        <div className="text-xs text-[#5C6470] break-words">
                          {src.description}
                        </div>
                        <div className="text-[11px] font-mono text-[#8A929E] truncate mt-0.5">
                          {src.endpointUrl}
                        </div>
                      </div>
                    </label>

                    {canRun && (
                      <button
                        type="button"
                        disabled={isPipelineRunning}
                        onClick={() => onHarvestSingleSource(scope, src.id)}
                        className="self-end sm:self-auto inline-flex items-center justify-center gap-1.5 px-3.5 py-2 sm:py-1.5 text-xs font-medium border border-[#E5E7EB] bg-white text-[#1A1A1A] rounded hover:bg-[#F5F6F8] disabled:opacity-40 whitespace-nowrap shrink-0"
                      >
                        <Play className="w-3.5 h-3.5 text-[#5A189A]" />
                        Run
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* ==================== STAGES 1–5: CRAWL, GATES, ENRICHMENT & VERIFICATION ==================== */}
      {visiblePipelinePhases.map((phase) => {
        const items = PIPELINE_PHASE_SOURCES.filter((s) => s.phase === phase.key);
        return (
          <div key={phase.key} className="space-y-3">
            <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-hidden">
              <div className="px-5 py-4 border-b border-[#E5E7EB] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#5A189A]">
                    {phase.stageBadge} · {phase.title}
                  </div>
                  <p className="text-xs text-[#5C6470] mt-0.5">{phase.subtitle}</p>
                </div>
                <span className="text-[11px] font-medium text-[#5C6470]">
                  {phase.gateFocus}
                </span>
              </div>

              <div className="divide-y divide-[#F0F1F4]">
                {items.map((item) => (
                  <div
                    key={item.id}
                    className="px-4 sm:px-5 py-3.5 grid grid-cols-1 lg:grid-cols-12 gap-2 lg:gap-4 items-start hover:bg-[#F9FAFB]"
                  >
                    <div className="lg:col-span-4 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-[#1A1A1A]">
                          {item.name}
                        </span>
                        <span
                          className={`text-[11px] font-semibold ${statusTextClass(item.status)}`}
                        >
                          · {item.statusLabel}
                        </span>
                      </div>
                      <div className="text-[11px] font-mono text-[#5C6470] break-all mt-0.5">
                        {item.endpointOrUrl}
                      </div>
                    </div>

                    <div className="lg:col-span-5 text-xs text-[#374151] leading-relaxed">
                      {item.purpose}
                    </div>

                    <div className="lg:col-span-3 lg:text-right text-[11px] font-medium text-[#5A189A]">
                      {item.gateMapping}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {phase.key === 'stage_5_verify' && (
              <div className="bg-white border border-[#E5E7EB] rounded-lg p-5 space-y-3">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#5A189A]" />
                  <h3 className="text-sm font-semibold text-[#1A1A1A]">
                    Hard Data Quality Rules Across All Stages
                  </h3>
                </div>
                <ul className="space-y-1.5 text-xs text-[#374151] list-disc pl-5">
                  {ENRICHMENT_HARD_RULES.map((rule) => (
                    <li key={rule}>{rule}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
