import {
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  KeyRound,
  Layers,
  Loader2,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  clearMcpConnectorToken,
  getMcpConnectorToken,
  hasMcpConnectorToken,
  setMcpConnectorToken,
} from '../lib/mcpSecrets.ts';
import { apiFetchJson } from '../lib/safeJson.ts';
import {
  CURATED_MCP_CATALOG,
  inferDefaultLifecycleStage,
  LEAD_LIFECYCLE_STAGES,
  LIFECYCLE_STAGE_MAP,
  MCP_CONNECTOR_CATEGORIES,
  MCP_GROWTH_OUTCOMES,
  MCP_PERSPECTIVE_OPTIONS,
} from '../shared/mcpCatalog.ts';
import {
  evaluateMcpConnectorForScope,
  getApplicableMcpConnectorsForScope,
  getApplicableScopesForConnector,
} from '../shared/mcpApplicability.ts';
import type {
  DailyConfigRecord,
  HarvestScopeRecord,
  LeadLifecycleStage,
  LeadMasterRecord,
  McpAuthType,
  McpCatalogEntry,
  McpConnectorRecord,
  McpInspectResponse,
  McpPerspective,
  McpToolDescriptor,
  McpTransportType,
} from '../shared/types.ts';

interface McpConnectorsViewProps {
  scopes: HarvestScopeRecord[];
  activeScopeId: string;
  leads: LeadMasterRecord[];
  connectors: McpConnectorRecord[];
  config: DailyConfigRecord | null;
  isAdmin: boolean;
  canManageScope: (scopeId: string) => boolean;
  onSaveConnector: (
    connector: Partial<McpConnectorRecord> & {
      scopeId: string;
      name: string;
      endpointUrl: string;
    },
  ) => Promise<string>;
  onDeleteConnector: (connectorId: string) => Promise<void>;
  onToast: (message: string, tone?: 'success' | 'info' | 'error') => void;
}

interface ConnectorDraft {
  connectorId?: string;
  catalogId: string;
  scopeId: string;
  name: string;
  provider: string;
  description: string;
  endpointUrl: string;
  docsUrl: string;
  transport: McpTransportType;
  authType: McpAuthType;
  authHeaderName: string;
  localAuthToken: string;
  hasExistingLocalToken: boolean;
  perspective: McpPerspective;
  category: string;
  lifecycleStages: LeadLifecycleStage[];
  growthOutcomes: string[];
  enabled: boolean;
  autoRunOnEnrich: boolean;
  defaultToolName: string;
  discoveredTools: McpToolDescriptor[];
  lastTestStatus: 'untested' | 'connected' | 'error';
  lastTestMessage: string;
  lastTestedAt: string;
}

function safeExternalHref(raw?: string): string | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed || /^(javascript|data|vbscript):/i.test(trimmed)) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return null;
}

function parseDiscoveredTools(jsonStr?: string): McpToolDescriptor[] {
  if (!jsonStr) return [];
  try {
    const parsed = JSON.parse(jsonStr);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((t) => t && typeof t === 'object' && typeof t.name === 'string')
      .map((t) => ({
        name: String(t.name),
        description: typeof t.description === 'string' ? t.description : '',
        inputSchema:
          t.inputSchema && typeof t.inputSchema === 'object'
            ? (t.inputSchema as Record<string, unknown>)
            : undefined,
      }));
  } catch {
    return [];
  }
}

function perspectiveLabel(p: McpPerspective): string {
  switch (p) {
    case 'lead_enrichment':
      return 'Lead Enrichment';
    case 'lead_lifecycle':
      return 'Lead Lifecycle & CRM';
    case 'business_growth':
      return 'Business Growth';
    case 'full_funnel':
      return 'Full-Funnel Ops';
    default:
      return p;
  }
}

export function McpConnectorsView({
  scopes,
  activeScopeId,
  leads,
  connectors,
  config,
  isAdmin,
  canManageScope,
  onSaveConnector,
  onDeleteConnector,
  onToast,
}: McpConnectorsViewProps) {
  const [subTab, setSubTab] = useState<'discover' | 'connected' | 'lifecycle'>('discover');

  // Discovery filter state
  const [perspectiveFilter, setPerspectiveFilter] = useState<'ALL' | McpPerspective>('ALL');
  const [stageFilter, setStageFilter] = useState<'ALL' | LeadLifecycleStage>('ALL');
  const [outcomeFilter, setOutcomeFilter] = useState<string>('ALL');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  // Live MCP Registry + Gemini Web discovery results
  const [liveEntries, setLiveEntries] = useState<McpCatalogEntry[]>([]);
  const [discoveringLive, setDiscoveringLive] = useState(false);
  const [liveDiscoverySummary, setLiveDiscoverySummary] = useState('');

  // Connected view controls
  const [showAllScopes, setShowAllScopes] = useState(false);
  const [testingConnectorIds, setTestingConnectorIds] = useState<Record<string, boolean>>({});
  const [expandedToolsIds, setExpandedToolsIds] = useState<Record<string, boolean>>({});
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Add / Edit modal drawer state & inline quick-attach state
  const [draft, setDraft] = useState<ConnectorDraft | null>(null);
  const [showAttachPanel, setShowAttachPanel] = useState(false);
  const [attachName, setAttachName] = useState('');
  const [attachProvider, setAttachProvider] = useState('');
  const [attachEndpointUrl, setAttachEndpointUrl] = useState('');
  const [attachScopeId, setAttachScopeId] = useState('');
  const [attachTransport, setAttachTransport] = useState<McpTransportType>('streamable_http');
  const [attachAuthType, setAttachAuthType] = useState<McpAuthType>('bearer');
  const [attachAuthHeaderName, setAttachAuthHeaderName] = useState('Authorization');
  const [attachLocalToken, setAttachLocalToken] = useState('');
  const [attachPerspective, setAttachPerspective] = useState<McpPerspective>('lead_enrichment');
  const [attachCategory, setAttachCategory] = useState<string>('Lead & Contact Enrichment');
  const [attachDescription, setAttachDescription] = useState('');
  const [attachDefaultToolName, setAttachDefaultToolName] = useState('');
  const [attachAutoRun, setAttachAutoRun] = useState(true);
  const [attachDiscoveredTools, setAttachDiscoveredTools] = useState<McpToolDescriptor[]>([]);
  const [attachTestStatus, setAttachTestStatus] = useState<'untested' | 'connected' | 'error'>('untested');
  const [attachTestMessage, setAttachTestMessage] = useState('');
  const [testingAttach, setTestingAttach] = useState(false);
  const [savingAttach, setSavingAttach] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [testingDraft, setTestingDraft] = useState(false);

  const activeScope = useMemo(
    () => scopes.find((s) => s.scopeId === activeScopeId) || scopes[0] || null,
    [scopes, activeScopeId],
  );
  const effectiveScopeId = activeScope?.scopeId || '';
  const scopeNameById = useMemo(() => new Map(scopes.map((s) => [s.scopeId, s.name])), [scopes]);

  const canManageConnector = (scopeId: string) =>
    scopeId === 'ALL' ? isAdmin : canManageScope(scopeId);

  const canCreateAnyConnector =
    isAdmin || scopes.some((s) => canManageScope(s.scopeId));

  const combinedCatalog = useMemo(() => {
    const seen = new Set<string>();
    const merged: McpCatalogEntry[] = [];
    for (const item of [...CURATED_MCP_CATALOG, ...liveEntries]) {
      const key = item.defaultEndpointUrl.toLowerCase().replace(/\/+$/, '');
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
    }
    return merged;
  }, [liveEntries]);

  const filteredCatalog = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return combinedCatalog.filter((entry) => {
      if (
        perspectiveFilter !== 'ALL' &&
        entry.perspective !== perspectiveFilter &&
        entry.perspective !== 'full_funnel'
      ) {
        return false;
      }
      if (stageFilter !== 'ALL' && !entry.lifecycleStages.includes(stageFilter)) {
        return false;
      }
      if (outcomeFilter !== 'ALL' && !entry.growthOutcomes.includes(outcomeFilter)) {
        return false;
      }
      if (categoryFilter !== 'ALL' && entry.category !== categoryFilter) {
        return false;
      }
      if (q) {
        const hay = `${entry.name} ${entry.provider} ${entry.description} ${entry.category} ${entry.recommendedFor} ${entry.growthOutcomes.join(' ')} ${entry.sampleTools.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    combinedCatalog,
    perspectiveFilter,
    stageFilter,
    outcomeFilter,
    categoryFilter,
    searchQuery,
  ]);

  const configuredCatalogIds = useMemo(
    () => new Set(connectors.map((c) => c.catalogId).filter(Boolean)),
    [connectors],
  );
  const configuredEndpointKeys = useMemo(
    () =>
      new Set(
        connectors.map((c) => c.endpointUrl.toLowerCase().replace(/\/+$/, '')).filter(Boolean),
      ),
    [connectors],
  );

  const visibleConnectors = useMemo(() => {
    return connectors
      .filter((c) => {
        if (showAllScopes || !activeScope) return true;
        if (c.scopeId === 'ALL' || c.scopeId === activeScope.scopeId) return true;
        return evaluateMcpConnectorForScope(c, activeScope, { allowCrossScopeAll: true }).applicable;
      })
      .sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name));
  }, [connectors, showAllScopes, activeScope]);

  const singleScopeConnectors = useMemo(
    () => connectors.filter((c) => c.scopeId !== 'ALL'),
    [connectors],
  );

  const activeScopeLeads = useMemo(
    () => (effectiveScopeId ? leads.filter((l) => l.scopeId === effectiveScopeId) : leads),
    [leads, effectiveScopeId],
  );

  const stageCounts = useMemo(() => {
    const map: Record<LeadLifecycleStage, number> = {
      NEW: 0,
      ENRICHING: 0,
      QUALIFIED: 0,
      OUTREACH: 0,
      ENGAGED: 0,
      PROPOSAL: 0,
      WON: 0,
      NURTURE: 0,
      DISQUALIFIED: 0,
    };
    for (const l of activeScopeLeads) {
      const s = inferDefaultLifecycleStage(l);
      map[s] = (map[s] || 0) + 1;
    }
    return map;
  }, [activeScopeLeads]);

  const enabledConnectorsForActiveScope = useMemo(
    () =>
      getApplicableMcpConnectorsForScope(connectors, activeScope, {
        allowCrossScopeAll: true,
      }).map((m) => m.connector),
    [connectors, activeScope],
  );

  const getDefaultScopeAssignment = () =>
    isAdmin
      ? 'ALL'
      : scopes.find((s) => canManageScope(s.scopeId))?.scopeId || effectiveScopeId || 'ALL';

  const openAttachInlinePanel = () => {
    setAttachName('');
    setAttachProvider('');
    setAttachEndpointUrl('');
    setAttachScopeId(getDefaultScopeAssignment());
    setAttachTransport('streamable_http');
    setAttachAuthType('bearer');
    setAttachAuthHeaderName('Authorization');
    setAttachLocalToken('');
    setAttachPerspective(perspectiveFilter === 'ALL' ? 'lead_enrichment' : perspectiveFilter);
    setAttachCategory('Lead & Contact Enrichment');
    setAttachDescription('');
    setAttachDefaultToolName('');
    setAttachAutoRun(true);
    setAttachDiscoveredTools([]);
    setAttachTestStatus('untested');
    setAttachTestMessage('');
    setShowAttachPanel(true);
  };

  const openNewCustomDraft = () => {
    const defaultScopeId = getDefaultScopeAssignment();

    setDraft({
      catalogId: '',
      scopeId: attachScopeId || defaultScopeId,
      name: attachName,
      provider: attachProvider,
      description: attachDescription,
      endpointUrl: attachEndpointUrl,
      docsUrl: '',
      transport: attachTransport,
      authType: attachAuthType,
      authHeaderName: attachAuthHeaderName || 'Authorization',
      localAuthToken: attachLocalToken,
      hasExistingLocalToken: false,
      perspective: attachPerspective,
      category: attachCategory,
      lifecycleStages: ['ENRICHING', 'QUALIFIED'],
      growthOutcomes: ['Contact & Email Coverage'],
      enabled: true,
      autoRunOnEnrich: attachAutoRun,
      defaultToolName: attachDefaultToolName,
      discoveredTools: attachDiscoveredTools,
      lastTestStatus: attachTestStatus,
      lastTestMessage: attachTestMessage,
      lastTestedAt: '',
    });
  };

  const openDraftFromCatalog = (entry: McpCatalogEntry) => {
    const defaultScopeId = isAdmin
      ? 'ALL'
      : scopes.find((s) => canManageScope(s.scopeId))?.scopeId || effectiveScopeId;

    setDraft({
      catalogId: entry.catalogId,
      scopeId: defaultScopeId || 'ALL',
      name: entry.name,
      provider: entry.provider,
      description: entry.description,
      endpointUrl: entry.defaultEndpointUrl,
      docsUrl: entry.docsUrl,
      transport: entry.transport,
      authType: entry.authType,
      authHeaderName: entry.authHeaderName || (entry.authType === 'api_key' ? 'X-API-Key' : 'Authorization'),
      localAuthToken: '',
      hasExistingLocalToken: false,
      perspective: entry.perspective,
      category: entry.category,
      lifecycleStages: entry.lifecycleStages.length > 0 ? [...entry.lifecycleStages] : ['ENRICHING'],
      growthOutcomes: entry.growthOutcomes.length > 0 ? [...entry.growthOutcomes] : [],
      enabled: true,
      autoRunOnEnrich: true,
      defaultToolName: entry.sampleTools[0] || '',
      discoveredTools: [],
      lastTestStatus: 'untested',
      lastTestMessage: '',
      lastTestedAt: '',
    });
  };

  const openEditDraft = (connector: McpConnectorRecord) => {
    setDraft({
      connectorId: connector.connectorId,
      catalogId: connector.catalogId || '',
      scopeId: connector.scopeId || 'ALL',
      name: connector.name,
      provider: connector.provider || '',
      description: connector.description || '',
      endpointUrl: connector.endpointUrl,
      docsUrl: connector.docsUrl || '',
      transport: connector.transport || 'streamable_http',
      authType: connector.authType || 'none',
      authHeaderName:
        connector.authHeaderName ||
        (connector.authType === 'api_key' ? 'X-API-Key' : 'Authorization'),
      localAuthToken: '',
      hasExistingLocalToken: hasMcpConnectorToken(connector.connectorId),
      perspective: connector.perspective || 'lead_enrichment',
      category: connector.category || 'Lead & Contact Enrichment',
      lifecycleStages:
        Array.isArray(connector.lifecycleStages) && connector.lifecycleStages.length > 0
          ? [...connector.lifecycleStages]
          : ['ENRICHING'],
      growthOutcomes: Array.isArray(connector.growthOutcomes) ? [...connector.growthOutcomes] : [],
      enabled: connector.enabled,
      autoRunOnEnrich: Boolean(connector.autoRunOnEnrich),
      defaultToolName: connector.defaultToolName || '',
      discoveredTools: parseDiscoveredTools(connector.discoveredToolsJson),
      lastTestStatus: connector.lastTestStatus || 'untested',
      lastTestMessage: connector.lastTestMessage || '',
      lastTestedAt: connector.lastTestedAt || '',
    });
  };

  const handleDiscoverLive = async () => {
    setDiscoveringLive(true);
    setLiveDiscoverySummary('');
    try {
      const result = await apiFetchJson<{
        connectors: McpCatalogEntry[];
        registryCount: number;
        webDiscoveredCount: number;
      }>('/api/mcp/discover', {
        method: 'POST',
        body: {
          query: searchQuery.trim(),
          perspective: perspectiveFilter === 'ALL' ? 'all' : perspectiveFilter,
          lifecycleStage: stageFilter,
          growthOutcome: outcomeFilter === 'ALL' ? '' : outcomeFilter,
          includeLiveWebSearch: true,
          modelPolicy: config
            ? {
                defaultSystemModel: config.defaultSystemModel,
                fallbackEnabled: config.fallbackEnabled,
                fallbackProvider: config.fallbackProvider,
                fallbackModel: config.fallbackModel,
              }
            : undefined,
        },
      });
      setLiveEntries(result.connectors || []);
      setLiveDiscoverySummary(
        `Live scan complete: ${result.registryCount} from Official MCP Registry · ${result.webDiscoveredCount} web-discovered (${result.connectors.length} net-new added to directory).`,
      );
      if (result.connectors.length > 0) {
        onToast(`Discovered ${result.connectors.length} additional live MCP connector(s).`, 'success');
      } else {
        onToast('Live scan finished; all top matches are already in the curated catalog.', 'info');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Live MCP discovery failed.';
      setLiveDiscoverySummary(msg);
      onToast(msg, 'error');
    } finally {
      setDiscoveringLive(false);
    }
  };

  const handleTestDraftConnection = async () => {
    if (!draft) return;
    const url = draft.endpointUrl.trim();
    if (!/^https?:\/\//i.test(url)) {
      onToast('Enter a valid https:// MCP endpoint URL before testing.', 'error');
      return;
    }

    setTestingDraft(true);
    try {
      const tokenToUse =
        draft.localAuthToken.trim() ||
        (draft.connectorId ? getMcpConnectorToken(draft.connectorId) : '');
      const headers: Record<string, string> = {};
      if (tokenToUse && draft.authType !== 'none') {
        headers['X-MCP-Auth-Token'] = tokenToUse;
      }

      const res = await apiFetchJson<McpInspectResponse>('/api/mcp/inspect', {
        method: 'POST',
        extraHeaders: headers,
        body: {
          endpointUrl: url,
          authType: draft.authType,
          authHeaderName: draft.authHeaderName,
        },
      });

      const tools = res.tools || [];
      setDraft((prev) =>
        prev
          ? {
              ...prev,
              discoveredTools: tools,
              defaultToolName: prev.defaultToolName || tools[0]?.name || '',
              lastTestStatus: res.ok ? 'connected' : 'error',
              lastTestMessage: res.message,
              lastTestedAt: new Date().toISOString(),
            }
          : null,
      );
      onToast(
        res.ok
          ? `Connected to ${res.serverName || draft.name || 'MCP server'} (${tools.length} tool(s), ${res.latencyMs}ms).`
          : res.message,
        res.ok ? 'success' : 'error',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not connect to MCP server.';
      setDraft((prev) =>
        prev
          ? {
              ...prev,
              lastTestStatus: 'error',
              lastTestMessage: msg,
              lastTestedAt: new Date().toISOString(),
            }
          : null,
      );
      onToast(msg, 'error');
    } finally {
      setTestingDraft(false);
    }
  };

  const handleSaveDraft = async () => {
    if (!draft) return;
    const cleanName = draft.name.trim();
    const cleanUrl = draft.endpointUrl.trim();
    if (!cleanName) {
      onToast('Connector name is required.', 'error');
      return;
    }
    if (!/^https:\/\//i.test(cleanUrl)) {
      onToast('MCP endpoint URL must start with https://', 'error');
      return;
    }
    if (!canManageConnector(draft.scopeId)) {
      onToast('You do not have admin rights for the selected scope.', 'error');
      return;
    }

    setSavingDraft(true);
    try {
      const savedId = await onSaveConnector({
        connectorId: draft.connectorId,
        catalogId: draft.catalogId,
        scopeId: draft.scopeId,
        name: cleanName,
        provider: draft.provider.trim(),
        description: draft.description.trim(),
        endpointUrl: cleanUrl,
        docsUrl: draft.docsUrl.trim(),
        transport: draft.transport,
        authType: draft.authType,
        authHeaderName: draft.authHeaderName.trim(),
        perspective: draft.perspective,
        category: draft.category,
        lifecycleStages:
          draft.lifecycleStages.length > 0 ? draft.lifecycleStages : ['ENRICHING'],
        growthOutcomes: draft.growthOutcomes,
        enabled: draft.enabled,
        autoRunOnEnrich: draft.autoRunOnEnrich,
        defaultToolName: draft.defaultToolName.trim(),
        discoveredToolsJson: JSON.stringify(draft.discoveredTools.slice(0, 60)),
        lastTestStatus: draft.lastTestStatus,
        lastTestMessage: draft.lastTestMessage,
        lastTestedAt: draft.lastTestedAt,
      });

      if (draft.authType === 'none') {
        clearMcpConnectorToken(savedId);
      } else if (draft.localAuthToken.trim()) {
        setMcpConnectorToken(savedId, draft.localAuthToken.trim());
      }

      onToast(
        draft.connectorId
          ? `Updated MCP connector "${cleanName}".`
          : `Attached MCP connector "${cleanName}".`,
        'success',
      );
      setDraft(null);
      setShowAttachPanel(false);
      setSubTab('connected');
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'Could not save MCP connector.',
        'error',
      );
    } finally {
      setSavingDraft(false);
    }
  };

  const handleTestInlineAttach = async () => {
    const url = attachEndpointUrl.trim();
    if (!/^https?:\/\//i.test(url)) {
      onToast('Enter a valid https:// MCP endpoint URL before testing.', 'error');
      return;
    }
    setTestingAttach(true);
    try {
      const headers: Record<string, string> = {};
      if (attachLocalToken.trim() && attachAuthType !== 'none') {
        headers['X-MCP-Auth-Token'] = attachLocalToken.trim();
      }
      const res = await apiFetchJson<McpInspectResponse>('/api/mcp/inspect', {
        method: 'POST',
        extraHeaders: headers,
        body: {
          endpointUrl: url,
          authType: attachAuthType,
          authHeaderName: attachAuthHeaderName,
        },
      });
      const tools = res.tools || [];
      setAttachDiscoveredTools(tools);
      if (!attachName.trim() && res.serverName) {
        setAttachName(res.serverName);
      }
      if (!attachDefaultToolName && tools[0]?.name) {
        setAttachDefaultToolName(tools[0].name);
      }
      setAttachTestStatus(res.ok ? 'connected' : 'error');
      setAttachTestMessage(res.message);
      onToast(
        res.ok
          ? `Connected to ${res.serverName || attachName || 'MCP server'} (${tools.length} tool(s), ${res.latencyMs}ms).`
          : res.message,
        res.ok ? 'success' : 'error',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not connect to MCP server.';
      setAttachTestStatus('error');
      setAttachTestMessage(msg);
      onToast(msg, 'error');
    } finally {
      setTestingAttach(false);
    }
  };

  const handleSaveInlineAttach = async () => {
    const cleanUrl = attachEndpointUrl.trim();
    const targetScopeId = attachScopeId || getDefaultScopeAssignment();
    const derivedName =
      attachName.trim() ||
      (() => {
        try {
          return new URL(cleanUrl).hostname.replace(/^www\./, '');
        } catch {
          return '';
        }
      })();
    if (!derivedName) {
      onToast('Enter an MCP connector name.', 'error');
      return;
    }
    if (!/^https:\/\//i.test(cleanUrl)) {
      onToast('MCP endpoint URL must start with https://', 'error');
      return;
    }
    if (!canManageConnector(targetScopeId)) {
      onToast('You do not have Full Access for the selected scope.', 'error');
      return;
    }

    setSavingAttach(true);
    try {
      const savedId = await onSaveConnector({
        catalogId: '',
        scopeId: targetScopeId,
        name: derivedName,
        provider: attachProvider.trim() || derivedName,
        description: attachDescription.trim(),
        endpointUrl: cleanUrl,
        docsUrl: '',
        transport: attachTransport,
        authType: attachAuthType,
        authHeaderName: attachAuthHeaderName.trim(),
        perspective: attachPerspective,
        category: attachCategory,
        lifecycleStages: ['ENRICHING', 'QUALIFIED'],
        growthOutcomes: ['Contact & Email Coverage'],
        enabled: true,
        autoRunOnEnrich: attachAutoRun,
        defaultToolName: attachDefaultToolName.trim(),
        discoveredToolsJson: JSON.stringify(attachDiscoveredTools.slice(0, 60)),
        lastTestStatus: attachTestStatus,
        lastTestMessage: attachTestMessage,
        lastTestedAt: attachTestStatus !== 'untested' ? new Date().toISOString() : '',
      });

      if (attachAuthType === 'none') {
        clearMcpConnectorToken(savedId);
      } else if (attachLocalToken.trim()) {
        setMcpConnectorToken(savedId, attachLocalToken.trim());
      }

      onToast(`Attached new MCP server "${derivedName}".`, 'success');
      setShowAttachPanel(false);
      setSubTab('connected');
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'Could not attach MCP connector.',
        'error',
      );
    } finally {
      setSavingAttach(false);
    }
  };

  const handleTestSavedConnector = async (connector: McpConnectorRecord) => {
    setTestingConnectorIds((prev) => ({ ...prev, [connector.connectorId]: true }));
    try {
      const localToken = getMcpConnectorToken(connector.connectorId);
      const headers: Record<string, string> = {};
      if (localToken && connector.authType !== 'none') {
        headers['X-MCP-Auth-Token'] = localToken;
      }

      const res = await apiFetchJson<McpInspectResponse>('/api/mcp/inspect', {
        method: 'POST',
        extraHeaders: headers,
        body: {
          endpointUrl: connector.endpointUrl,
          authType: connector.authType,
          authHeaderName: connector.authHeaderName,
        },
      });

      if (canManageConnector(connector.scopeId)) {
        await onSaveConnector({
          ...connector,
          discoveredToolsJson: JSON.stringify((res.tools || []).slice(0, 60)),
          defaultToolName: connector.defaultToolName || res.tools?.[0]?.name || '',
          lastTestStatus: res.ok ? 'connected' : 'error',
          lastTestMessage: res.message,
          lastTestedAt: new Date().toISOString(),
        });
      }

      onToast(
        res.ok
          ? `${connector.name}: connected (${res.tools.length} tool(s), ${res.latencyMs}ms).`
          : `${connector.name}: ${res.message}`,
        res.ok ? 'success' : 'error',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'MCP server inspection failed.';
      if (canManageConnector(connector.scopeId)) {
        await onSaveConnector({
          ...connector,
          lastTestStatus: 'error',
          lastTestMessage: msg,
          lastTestedAt: new Date().toISOString(),
        }).catch(() => {});
      }
      onToast(`${connector.name}: ${msg}`, 'error');
    } finally {
      setTestingConnectorIds((prev) => {
        const next = { ...prev };
        delete next[connector.connectorId];
        return next;
      });
    }
  };

  const handleToggleConnectorFlag = async (
    connector: McpConnectorRecord,
    field: 'enabled' | 'autoRunOnEnrich',
  ) => {
    if (!canManageConnector(connector.scopeId)) return;
    try {
      const nextVal = !connector[field];
      await onSaveConnector({
        ...connector,
        [field]: nextVal,
      });
      onToast(
        field === 'enabled'
          ? `${connector.name} ${nextVal ? 'enabled' : 'disabled'}.`
          : `${connector.name} auto-run on enrich ${nextVal ? 'enabled' : 'disabled'}.`,
        'info',
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Update failed.', 'error');
    }
  };

  const handlePromoteAllToApplicableScopes = async () => {
    if (!isAdmin || singleScopeConnectors.length === 0) return;
    try {
      let updated = 0;
      for (const c of singleScopeConnectors) {
        await onSaveConnector({
          ...c,
          scopeId: 'ALL',
        });
        updated += 1;
      }
      onToast(
        `Shared ${updated} MCP connector(s) across all applicable scopes.`,
        'success',
      );
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'Could not update connector scope assignment.',
        'error',
      );
    }
  };

  const handleDeleteSavedConnector = async (connector: McpConnectorRecord) => {
    if (!canManageConnector(connector.scopeId)) return;
    setDeletingId(connector.connectorId);
    try {
      await onDeleteConnector(connector.connectorId);
      clearMcpConnectorToken(connector.connectorId);
      onToast(`Removed MCP connector "${connector.name}".`, 'info');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Delete failed.', 'error');
    } finally {
      setDeletingId(null);
    }
  };

  const activePerspectiveMeta =
    MCP_PERSPECTIVE_OPTIONS.find((p) => p.id === perspectiveFilter) ||
    MCP_PERSPECTIVE_OPTIONS[0];

  const manageableScopes = scopes.filter((s) => canManageScope(s.scopeId));

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4">
        <div className="space-y-1 min-w-0 flex-1">
          {activeScope && (
            <p className="text-xs font-medium text-[#5A189A]">
              Active Scope · {activeScope.name}
            </p>
          )}
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#1A1A1A]">
            MCP Connectors &amp; Lead Lifecycle Hub
          </h1>
          <p className="text-xs sm:text-sm text-[#5C6470] max-w-2xl">
            Discover and connect Model Context Protocol (MCP) servers filtered by lead enrichment, CRM lifecycle operations, and business growth outcomes.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="inline-flex items-center h-9 text-xs font-mono tabular-nums text-[#5C6470] px-3 bg-white border border-[#E5E7EB] rounded-md whitespace-nowrap">
            <span className="font-semibold text-[#1A1A1A]">
              {enabledConnectorsForActiveScope.length}
            </span>
            <span className="mx-1">active ·</span>
            <span className="font-semibold text-[#1A1A1A] mr-1">{connectors.length}</span>total
          </div>
          {canCreateAnyConnector && (
            <button
              type="button"
              onClick={() => {
                if (showAttachPanel) {
                  setShowAttachPanel(false);
                } else {
                  openAttachInlinePanel();
                }
              }}
              className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              {showAttachPanel ? 'Close Attach Panel' : 'Attach New MCP Server'}
            </button>
          )}
        </div>
      </div>

      {/* INLINE ATTACH NEW MCP SERVER WORKSPACE PANEL */}
      {showAttachPanel && canCreateAnyConnector && (
        <div className="bg-white border border-[#5A189A]/35 rounded-lg p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-3 border-b border-[#F0F1F4]">
            <div>
              <h2 className="text-sm font-bold text-[#1A1A1A]">Attach New MCP Server</h2>
              <p className="text-xs text-[#5C6470]">
                Connect any remote Streamable HTTP or SSE MCP server to Jio Vantage, test live tools, and attach it to a scope or across all applicable scopes.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={openNewCustomDraft}
                className="px-2.5 py-1.5 text-xs font-medium border border-[#E5E7EB] text-[#374151] rounded-md hover:bg-[#F5F6F8] whitespace-nowrap"
              >
                Full Lifecycle Options
              </button>
              <button
                type="button"
                onClick={() => setShowAttachPanel(false)}
                aria-label="Close attach MCP panel"
                className="p-1.5 text-[#5C6470] hover:text-[#1A1A1A] rounded"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <label className="space-y-1">
              <span className="font-medium text-[#1A1A1A]">MCP Server Name *</span>
              <input
                type="text"
                value={attachName}
                onChange={(e) => setAttachName(e.target.value)}
                placeholder="e.g., Internal CRM MCP / Clearbit MCP"
                className="w-full px-3 py-2 border border-[#E5E7EB] rounded-md text-[#1A1A1A] focus:outline-none focus:border-[#5A189A]"
              />
            </label>

            <label className="space-y-1 md:col-span-2">
              <span className="font-medium text-[#1A1A1A]">Remote MCP Endpoint URL (HTTPS) *</span>
              <input
                type="url"
                value={attachEndpointUrl}
                onChange={(e) => setAttachEndpointUrl(e.target.value)}
                placeholder="https://mcp.your-provider.com/mcp"
                className="w-full px-3 py-2 font-mono border border-[#E5E7EB] rounded-md text-[#1A1A1A] focus:outline-none focus:border-[#5A189A]"
              />
            </label>

            <label className="space-y-1">
              <span className="font-medium text-[#1A1A1A]">Attach To Scope</span>
              <select
                value={attachScopeId || getDefaultScopeAssignment()}
                onChange={(e) => setAttachScopeId(e.target.value)}
                className="w-full px-3 py-2 bg-white border border-[#E5E7EB] rounded-md text-[#1A1A1A] focus:outline-none focus:border-[#5A189A]"
              >
                {isAdmin && (
                  <option value="ALL">All Applicable Scopes (Auto-Matched)</option>
                )}
                {manageableScopes.map((s) => (
                  <option key={s.scopeId} value={s.scopeId}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="font-medium text-[#1A1A1A]">Transport Protocol</span>
              <select
                value={attachTransport}
                onChange={(e) => setAttachTransport(e.target.value as McpTransportType)}
                className="w-full px-3 py-2 bg-white border border-[#E5E7EB] rounded-md text-[#1A1A1A] focus:outline-none focus:border-[#5A189A]"
              >
                <option value="streamable_http">Streamable HTTP (JSON-RPC 2.0)</option>
                <option value="sse">HTTP + SSE Stream</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="font-medium text-[#1A1A1A]">Perspective</span>
              <select
                value={attachPerspective}
                onChange={(e) => setAttachPerspective(e.target.value as McpPerspective)}
                className="w-full px-3 py-2 bg-white border border-[#E5E7EB] rounded-md text-[#1A1A1A] focus:outline-none focus:border-[#5A189A]"
              >
                {MCP_PERSPECTIVE_OPTIONS.filter((o) => o.id !== 'ALL').map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <label className={`space-y-1 ${attachAuthType === 'none' ? 'md:col-span-3' : ''}`}>
              <span className="font-medium text-[#1A1A1A]">Auth Mode</span>
              <select
                value={attachAuthType}
                onChange={(e) => {
                  const next = e.target.value as McpAuthType;
                  setAttachAuthType(next);
                  setAttachAuthHeaderName(
                    next === 'api_key' ? 'X-API-Key' : next === 'bearer' ? 'Authorization' : '',
                  );
                }}
                className="w-full h-9 px-3 bg-white border border-[#E5E7EB] rounded-md text-[#1A1A1A]"
              >
                <option value="none">No Auth (Public Endpoint)</option>
                <option value="bearer">Bearer Token</option>
                <option value="api_key">Custom API Key Header</option>
              </select>
            </label>

            {attachAuthType === 'api_key' && (
              <label className="space-y-1">
                <span className="font-medium text-[#1A1A1A]">API Key Header Name</span>
                <input
                  type="text"
                  value={attachAuthHeaderName}
                  onChange={(e) => setAttachAuthHeaderName(e.target.value)}
                  placeholder="X-API-Key"
                  className="w-full px-3 py-2 font-mono border border-[#E5E7EB] rounded-md text-[#1A1A1A]"
                />
              </label>
            )}

            {attachAuthType !== 'none' && (
              <label
                className={`space-y-1 ${attachAuthType === 'api_key' ? '' : 'md:col-span-2'}`}
              >
                <span className="font-medium text-[#1A1A1A]">
                  Access Token / API Key (Stored Only in Browser)
                </span>
                <input
                  type="password"
                  autoComplete="off"
                  value={attachLocalToken}
                  onChange={(e) => setAttachLocalToken(e.target.value)}
                  placeholder="Paste secret token or API key..."
                  className="w-full px-3 py-2 font-mono border border-[#E5E7EB] rounded-md text-[#1A1A1A]"
                />
              </label>
            )}

            <label className="space-y-1">
              <span className="font-medium text-[#1A1A1A]">Default Tool Name (Optional)</span>
              {attachDiscoveredTools.length > 0 ? (
                <select
                  value={attachDefaultToolName}
                  onChange={(e) => setAttachDefaultToolName(e.target.value)}
                  className="w-full px-3 py-2 font-mono bg-white border border-[#E5E7EB] rounded-md text-[#1A1A1A]"
                >
                  <option value="">Select discovered tool...</option>
                  {attachDiscoveredTools.map((t) => (
                    <option key={t.name} value={t.name}>
                      {t.name}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={attachDefaultToolName}
                  onChange={(e) => setAttachDefaultToolName(e.target.value)}
                  placeholder="e.g., enrich_company"
                  className="w-full px-3 py-2 font-mono border border-[#E5E7EB] rounded-md text-[#1A1A1A]"
                />
              )}
            </label>

            <label className="space-y-1 md:col-span-2">
              <span className="font-medium text-[#1A1A1A]">Purpose / Description (Optional)</span>
              <input
                type="text"
                value={attachDescription}
                onChange={(e) => setAttachDescription(e.target.value)}
                placeholder="Briefly describe what lead enrichment or CRM sync actions this MCP server provides"
                className="w-full px-3 py-2 border border-[#E5E7EB] rounded-md text-[#1A1A1A]"
              />
            </label>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-3 border-t border-[#F0F1F4]">
            <div className="flex flex-wrap items-center gap-4 text-xs">
              <label className="inline-flex items-center gap-2 cursor-pointer text-[#1A1A1A] font-medium">
                <input
                  type="checkbox"
                  checked={attachAutoRun}
                  onChange={(e) => setAttachAutoRun(e.target.checked)}
                  className="accent-[#5A189A]"
                />
                Auto-run default tool during lead enrichment
              </label>
              {attachTestStatus === 'connected' && (
                <span className="font-mono text-[11px] text-[#16A34A] font-semibold">
                  Connected · {attachDiscoveredTools.length} tool(s) loaded
                </span>
              )}
              {attachTestStatus === 'error' && (
                <span className="font-mono text-[11px] text-[#DC2626]">
                  {attachTestMessage}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={testingAttach}
                onClick={handleTestInlineAttach}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-[#E5E7EB] bg-white text-[#1A1A1A] rounded-md hover:bg-[#F5F6F8] disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                {testingAttach ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#5A189A]" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5 text-[#5A189A]" />
                )}
                {testingAttach ? 'Testing...' : 'Test & Discover Tools'}
              </button>

              <button
                type="button"
                disabled={savingAttach}
                onClick={handleSaveInlineAttach}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                {savingAttach ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Check className="w-3.5 h-3.5" />
                )}
                {savingAttach ? 'Attaching...' : 'Attach MCP Connector'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Primary Sub-Navigation Tabs */}
      <div className="flex items-center gap-1 p-1 bg-white border border-[#E5E7EB] rounded-lg w-full sm:w-fit overflow-x-auto no-scrollbar">
        {(
          [
            ['discover', `Discover & Filter (${combinedCatalog.length})`],
            ['connected', `Connected Servers (${visibleConnectors.length})`],
            ['lifecycle', 'Lifecycle Coverage Map'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setSubTab(id)}
            className={`px-3.5 py-2 sm:py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              subTab === id
                ? 'bg-[#5A189A] text-white'
                : 'text-[#5C6470] hover:text-[#1A1A1A] hover:bg-[#F5F6F8]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* TAB 1: DISCOVER & FILTER DIRECTORY */}
      {subTab === 'discover' && (
        <div className="space-y-4">
          {/* Perspective Switcher */}
          <div className="bg-white border border-[#E5E7EB] rounded-lg p-4 space-y-3">
            <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2">
              <div>
                <div className="text-xs font-semibold text-[#1A1A1A]">
                  Filter by Business Perspective
                </div>
                <p className="text-xs text-[#5C6470] mt-0.5">{activePerspectiveMeta.description}</p>
              </div>
              <div className="flex items-center gap-1 p-1 bg-[#F5F6F8] border border-[#E5E7EB] rounded-md overflow-x-auto no-scrollbar">
                {MCP_PERSPECTIVE_OPTIONS.map((opt) => {
                  const active = perspectiveFilter === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setPerspectiveFilter(opt.id)}
                      className={`px-2.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                        active
                          ? 'bg-white text-[#5A189A] border border-[#E5E7EB] font-semibold'
                          : 'text-[#5C6470] hover:text-[#1A1A1A]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Granular Filter Controls + Live Discovery Trigger */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 pt-3 border-t border-[#F0F1F4]">
              <div className="relative lg:col-span-2">
                <Search className="w-3.5 h-3.5 text-[#8A929E] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search CRM, email enrichment, SEO, billing, Slack..."
                  className="w-full pl-8 pr-3 py-2 text-xs bg-white border border-[#E5E7EB] rounded-md text-[#1A1A1A] focus:outline-none focus:border-[#5A189A]"
                />
              </div>

              <select
                aria-label="Filter by Lead Lifecycle Stage"
                value={stageFilter}
                onChange={(e) => setStageFilter(e.target.value as 'ALL' | LeadLifecycleStage)}
                className="px-2.5 py-2 text-xs bg-white border border-[#E5E7EB] rounded-md text-[#1A1A1A] focus:outline-none focus:border-[#5A189A]"
              >
                <option value="ALL">All Lifecycle Stages</option>
                {LEAD_LIFECYCLE_STAGES.map((st) => (
                  <option key={st.stage} value={st.stage}>
                    {String(st.order).padStart(2, '0')}. {st.label}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by Growth Outcome"
                value={outcomeFilter}
                onChange={(e) => setOutcomeFilter(e.target.value)}
                className="px-2.5 py-2 text-xs bg-white border border-[#E5E7EB] rounded-md text-[#1A1A1A] focus:outline-none focus:border-[#5A189A]"
              >
                <option value="ALL">All Growth Outcomes</option>
                {MCP_GROWTH_OUTCOMES.map((out) => (
                  <option key={out} value={out}>
                    {out}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by Connector Category"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="px-2.5 py-2 text-xs bg-white border border-[#E5E7EB] rounded-md text-[#1A1A1A] focus:outline-none focus:border-[#5A189A]"
              >
                <option value="ALL">All Categories</option>
                {MCP_CONNECTOR_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pt-1">
              <div className="text-xs text-[#5C6470]">
                Showing{' '}
                <span className="font-mono font-semibold text-[#1A1A1A] tabular-nums">
                  {filteredCatalog.length}
                </span>{' '}
                connector(s) matching filters
                {(perspectiveFilter !== 'ALL' ||
                  stageFilter !== 'ALL' ||
                  outcomeFilter !== 'ALL' ||
                  categoryFilter !== 'ALL' ||
                  searchQuery.trim()) && (
                  <>
                    {' · '}
                    <button
                      type="button"
                      onClick={() => {
                        setPerspectiveFilter('ALL');
                        setStageFilter('ALL');
                        setOutcomeFilter('ALL');
                        setCategoryFilter('ALL');
                        setSearchQuery('');
                      }}
                      className="text-[#5A189A] font-medium hover:underline"
                    >
                      Reset filters
                    </button>
                  </>
                )}
              </div>

              <button
                type="button"
                disabled={discoveringLive}
                onClick={handleDiscoverLive}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-[#E5E7EB] bg-white text-[#1A1A1A] rounded-md hover:bg-[#F5F6F8] disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                {discoveringLive ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#5A189A]" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5 text-[#5A189A]" />
                )}
                {discoveringLive ? 'Scanning Live Registry & Web...' : 'Search Live MCP Registry & Web'}
              </button>
            </div>

            {liveDiscoverySummary && (
              <div className="text-xs text-[#5C6470] bg-[#F9FAFB] border border-[#E5E7EB] rounded-md px-3 py-2">
                {liveDiscoverySummary}
              </div>
            )}
          </div>

          {/* 2-Column Connector Directory Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {filteredCatalog.map((entry) => {
              const endpointKey = entry.defaultEndpointUrl.toLowerCase().replace(/\/+$/, '');
              const alreadyAdded =
                configuredCatalogIds.has(entry.catalogId) ||
                configuredEndpointKeys.has(endpointKey);
              const docsHref = safeExternalHref(entry.docsUrl);

              return (
                <div
                  key={entry.catalogId}
                  className="bg-white border border-[#E5E7EB] rounded-lg p-4 flex flex-col justify-between gap-3.5 hover:border-[#D1D5DB] transition-colors"
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h3 className="text-sm font-semibold text-[#1A1A1A] truncate">
                            {entry.name}
                          </h3>
                          {alreadyAdded && (
                            <span className="text-[11px] font-mono font-semibold text-[#16A34A]">
                              · Connected
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] font-mono text-[#5C6470] mt-0.5">
                          {entry.provider} · {perspectiveLabel(entry.perspective)} ·{' '}
                          {entry.category}
                          {entry.sourceOrigin === 'mcp_registry'
                            ? ' · Live Registry'
                            : entry.sourceOrigin === 'web_discovered'
                              ? ' · Web Discovered'
                              : entry.verifiedOfficial
                                ? ' · Official Vendor'
                                : ''}
                        </div>
                      </div>
                      {docsHref && (
                        <a
                          href={docsHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-[#5A189A] hover:underline whitespace-nowrap shrink-0"
                        >
                          Docs
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>

                    <p className="text-xs text-[#374151] leading-relaxed">{entry.description}</p>

                    <div className="text-xs text-[#5C6470] bg-[#F9FAFB] border border-[#F0F1F4] rounded-md px-3 py-2 space-y-1">
                      <div>
                        <span className="font-semibold text-[#1A1A1A]">Business impact: </span>
                        {entry.recommendedFor}
                      </div>
                      <div className="text-[11px] font-mono text-[#5C6470]">
                        Stages:{' '}
                        {entry.lifecycleStages
                          .map((s) => LIFECYCLE_STAGE_MAP[s]?.shortLabel || s)
                          .join(' · ')}
                      </div>
                      {entry.growthOutcomes.length > 0 && (
                        <div className="text-[11px] font-mono text-[#5C6470]">
                          Growth: {entry.growthOutcomes.join(' · ')}
                        </div>
                      )}
                    </div>

                    {entry.sampleTools.length > 0 && (
                      <div className="text-[11px] font-mono text-[#5C6470] truncate">
                        Tools: {entry.sampleTools.join(' · ')}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2.5 border-t border-[#F0F1F4]">
                    <span
                      className="text-[11px] font-mono text-[#8A929E] truncate"
                      title={entry.defaultEndpointUrl}
                    >
                      {entry.defaultEndpointUrl}
                    </span>
                    {canCreateAnyConnector ? (
                      <button
                        type="button"
                        onClick={() => openDraftFromCatalog(entry)}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 transition-colors ${
                          alreadyAdded
                            ? 'border border-[#E5E7EB] text-[#1A1A1A] hover:bg-[#F5F6F8]'
                            : 'bg-[#5A189A] text-white hover:bg-[#431074]'
                        }`}
                      >
                        <Plus className="w-3.5 h-3.5" />
                        {alreadyAdded ? 'Configure Another' : 'Add to Workspace'}
                      </button>
                    ) : (
                      <span className="text-[11px] text-[#8A929E] whitespace-nowrap shrink-0">
                        Admin required
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {filteredCatalog.length === 0 && (
            <div className="bg-white border border-[#E5E7EB] rounded-lg p-10 text-center space-y-3">
              <p className="text-sm text-[#5C6470]">
                No curated connectors matched your current filter combination.
              </p>
              <button
                type="button"
                disabled={discoveringLive}
                onClick={handleDiscoverLive}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-60"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Search Live MCP Registry &amp; Web for &ldquo;{searchQuery.trim() || perspectiveLabel(perspectiveFilter === 'ALL' ? 'lead_enrichment' : perspectiveFilter)}&rdquo;
              </button>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: CONNECTED MCP SERVERS */}
      {subTab === 'connected' && (
        <div className="space-y-4">
          <div className="bg-white border border-[#E5E7EB] rounded-lg p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-sm font-semibold text-[#1A1A1A]">
                Workspace MCP Servers ({visibleConnectors.length})
              </div>
              <p className="text-xs text-[#5C6470]">
                Auth tokens are stored exclusively in your browser local storage and forwarded only in request headers during live MCP tool execution.
              </p>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <label className="inline-flex items-center gap-2 text-xs text-[#374151] cursor-pointer">
                <input
                  type="checkbox"
                  checked={showAllScopes}
                  onChange={(e) => setShowAllScopes(e.target.checked)}
                  className="accent-[#5A189A]"
                />
                Show all scopes
              </label>
              {canCreateAnyConnector && (
                <button
                  type="button"
                  onClick={openAttachInlinePanel}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Attach New MCP
                </button>
              )}
            </div>
          </div>

          {isAdmin && singleScopeConnectors.length > 0 && (
            <div className="bg-[#5A189A]/[0.05] border border-[#5A189A]/25 rounded-lg p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 text-xs">
              <div className="text-[#1A1A1A]">
                <strong>{singleScopeConnectors.length} connector{singleScopeConnectors.length === 1 ? ' is' : 's are'}</strong> currently assigned to a single scope. Promote them to{' '}
                <strong>All Applicable Scopes</strong> so every non-admin scope user also gets automatic MCP enrichment wherever applicable.
              </div>
              <button
                type="button"
                onClick={handlePromoteAllToApplicableScopes}
                className="px-3 py-1.5 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] whitespace-nowrap shrink-0"
              >
                Enable for All Applicable Scopes
              </button>
            </div>
          )}

          {visibleConnectors.length === 0 ? (
            <div className="bg-white border border-[#E5E7EB] rounded-lg p-10 text-center space-y-3">
              <Plug className="w-7 h-7 text-[#8A929E] mx-auto" />
              <div className="text-sm font-semibold text-[#1A1A1A]">
                No MCP connectors configured yet
              </div>
              <p className="text-xs text-[#5C6470] max-w-md mx-auto">
                Add connectors from the Discover &amp; Filter catalog (HubSpot, Apollo, Firecrawl, Exa, Zoho CRM, Stripe, Ahrefs) or attach any custom HTTPS MCP endpoint directly. Applicable connectors run automatically across all matching scopes.
              </p>
              <div className="flex items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setSubTab('discover')}
                  className="px-3.5 py-2 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074]"
                >
                  Browse Connector Directory
                </button>
                {canCreateAnyConnector && (
                  <button
                    type="button"
                    onClick={openAttachInlinePanel}
                    className="px-3.5 py-2 text-xs font-medium border border-[#E5E7EB] text-[#1A1A1A] rounded-md hover:bg-[#F5F6F8]"
                  >
                    Attach New MCP Endpoint
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {visibleConnectors.map((c) => {
                const tools = parseDiscoveredTools(c.discoveredToolsJson);
                const manageable = canManageConnector(c.scopeId);
                const isTesting = Boolean(testingConnectorIds[c.connectorId]);
                const toolsOpen = Boolean(expandedToolsIds[c.connectorId]);
                const tokenPresent = hasMcpConnectorToken(c.connectorId);
                const applicableScopes = getApplicableScopesForConnector(c, scopes, true);
                const activeMatch = activeScope
                  ? evaluateMcpConnectorForScope(c, activeScope, { allowCrossScopeAll: true })
                  : null;

                return (
                  <div
                    key={c.connectorId}
                    className="bg-white border border-[#E5E7EB] rounded-lg p-4 space-y-3"
                  >
                    <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <h3 className="text-sm font-semibold text-[#1A1A1A]">{c.name}</h3>
                          <span className="text-xs font-mono text-[#5C6470]">
                            ·{' '}
                            {c.scopeId === 'ALL'
                              ? 'All Applicable Scopes'
                              : `${scopeNameById.get(c.scopeId) || c.scopeId} (Cross-Scope Eligible)`}
                          </span>
                          <span
                            className={`text-xs font-mono font-semibold ${
                              c.enabled ? 'text-[#16A34A]' : 'text-[#8A929E]'
                            }`}
                          >
                            · {c.enabled ? 'Enabled' : 'Disabled'}
                          </span>
                          {c.autoRunOnEnrich && (
                            <span className="text-xs font-mono font-semibold text-[#5A189A]">
                              · Auto-Run Active
                            </span>
                          )}
                        </div>

                        <div className="text-xs font-mono text-[#5C6470] break-all">
                          {c.endpointUrl}
                        </div>

                        <div className="text-xs text-[#5C6470]">
                          {perspectiveLabel(c.perspective)} · {c.category} · Stages:{' '}
                          {(c.lifecycleStages || [])
                            .map((s) => LIFECYCLE_STAGE_MAP[s]?.shortLabel || s)
                            .join(' · ') || 'General'}
                        </div>

                        {applicableScopes.length > 0 && (
                          <div className="text-[11px] text-[#374151] pt-0.5">
                            <span className="font-semibold text-[#5A189A]">
                              Applies to {applicableScopes.length}/{scopes.length} scope
                              {scopes.length === 1 ? '' : 's'}:
                            </span>{' '}
                            <span className="font-mono text-[#5C6470]">
                              {applicableScopes.map((entry) => entry.scope.name).join(' · ')}
                            </span>
                            {activeMatch && activeMatch.reasons[0] && (
                              <span className="text-[#8A929E]"> · {activeMatch.reasons[0]}</span>
                            )}
                          </div>
                        )}

                        {c.description && (
                          <p className="text-xs text-[#374151] pt-0.5">{c.description}</p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={isTesting}
                          onClick={() => handleTestSavedConnector(c)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-[#E5E7EB] text-[#1A1A1A] rounded-md hover:bg-[#F5F6F8] disabled:opacity-60 whitespace-nowrap"
                        >
                          {isTesting ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#5A189A]" />
                          ) : (
                            <RefreshCw className="w-3.5 h-3.5 text-[#5A189A]" />
                          )}
                          {isTesting ? 'Testing...' : 'Test & Discover Tools'}
                        </button>

                        {manageable && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleToggleConnectorFlag(c, 'enabled')}
                              className="px-2.5 py-1.5 text-xs font-medium border border-[#E5E7EB] text-[#374151] rounded-md hover:bg-[#F5F6F8] whitespace-nowrap"
                            >
                              {c.enabled ? 'Disable' : 'Enable'}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleToggleConnectorFlag(c, 'autoRunOnEnrich')}
                              className="px-2.5 py-1.5 text-xs font-medium border border-[#E5E7EB] text-[#374151] rounded-md hover:bg-[#F5F6F8] whitespace-nowrap"
                              title="Automatically run default tool during lead enrichment"
                            >
                              {c.autoRunOnEnrich ? 'Auto: ON' : 'Auto: OFF'}
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditDraft(c)}
                              aria-label={`Edit ${c.name}`}
                              className="p-1.5 text-[#5C6470] hover:text-[#1A1A1A] border border-[#E5E7EB] rounded-md hover:bg-[#F5F6F8]"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={deletingId === c.connectorId}
                              onClick={() => handleDeleteSavedConnector(c)}
                              aria-label={`Delete ${c.name}`}
                              className="p-1.5 text-[#8A929E] hover:text-[#DC2626] border border-[#E5E7EB] rounded-md hover:bg-[#FEF2F2] disabled:opacity-40"
                            >
                              {deletingId === c.connectorId ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Trash2 className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Status & Tool Discovery Strip */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-[#F0F1F4] text-xs font-mono text-[#5C6470]">
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                        <span
                          className={
                            c.lastTestStatus === 'connected'
                              ? 'text-[#16A34A] font-semibold'
                              : c.lastTestStatus === 'error'
                                ? 'text-[#DC2626] font-semibold'
                                : 'text-[#5C6470]'
                          }
                        >
                          {c.lastTestStatus === 'connected'
                            ? 'Connected'
                            : c.lastTestStatus === 'error'
                              ? 'Last Test Failed'
                              : 'Untested'}
                        </span>
                        <span>·</span>
                        <span className="tabular-nums">{tools.length} discovered tool(s)</span>
                        {c.defaultToolName && (
                          <>
                            <span>·</span>
                            <span>Default: {c.defaultToolName}</span>
                          </>
                        )}
                        {c.authType !== 'none' && (
                          <>
                            <span>·</span>
                            <span className="inline-flex items-center gap-1">
                              <KeyRound className="w-3 h-3" />
                              {tokenPresent ? 'Token saved in browser' : 'No local token set'}
                            </span>
                          </>
                        )}
                      </div>

                      {tools.length > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedToolsIds((prev) => ({
                              ...prev,
                              [c.connectorId]: !prev[c.connectorId],
                            }))
                          }
                          className="inline-flex items-center gap-1 text-[#5A189A] hover:underline font-sans font-medium"
                        >
                          {toolsOpen ? 'Hide Tools' : 'View Tools'}
                          {toolsOpen ? (
                            <ChevronUp className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5" />
                          )}
                        </button>
                      )}
                    </div>

                    {c.lastTestMessage && (
                      <div
                        className={`text-xs px-3 py-2 rounded-md border ${
                          c.lastTestStatus === 'error'
                            ? 'bg-red-50 border-red-200 text-red-800'
                            : 'bg-[#F9FAFB] border-[#F0F1F4] text-[#5C6470]'
                        }`}
                      >
                        {c.lastTestMessage}
                      </div>
                    )}

                    {toolsOpen && tools.length > 0 && (
                      <div className="divide-y divide-[#F0F1F4] border border-[#E5E7EB] rounded-md bg-[#F9FAFB]">
                        {tools.map((tool) => (
                          <div key={tool.name} className="px-3 py-2 text-xs space-y-0.5">
                            <div className="font-mono font-semibold text-[#1A1A1A]">
                              {tool.name}
                              {tool.name === c.defaultToolName && (
                                <span className="text-[#5A189A] ml-2">· default</span>
                              )}
                            </div>
                            {tool.description && (
                              <div className="text-[#5C6470]">{tool.description}</div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: LIFECYCLE COVERAGE MAP */}
      {subTab === 'lifecycle' && (
        <div className="space-y-4">
          <div className="bg-white border border-[#E5E7EB] rounded-lg p-4 space-y-1">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#1A1A1A]">
              <Layers className="w-4 h-4 text-[#5A189A]" />
              End-to-End Lead Lifecycle MCP Coverage
            </div>
            <p className="text-xs text-[#5C6470]">
              Shows live lead counts across every lifecycle stage for{' '}
              <span className="font-semibold text-[#1A1A1A]">
                {activeScope?.name || 'this workspace'}
              </span>{' '}
              and which enabled MCP servers support each stage. Click &ldquo;Find Connectors&rdquo; to fill any lifecycle gap.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
            {LEAD_LIFECYCLE_STAGES.map((st) => {
              const count = stageCounts[st.stage] || 0;
              const mapped = enabledConnectorsForActiveScope.filter((c) =>
                (c.lifecycleStages || []).includes(st.stage),
              );
              return (
                <div
                  key={st.stage}
                  className="bg-white border border-[#E5E7EB] rounded-lg p-4 flex flex-col justify-between gap-3"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <div className="text-xs font-mono text-[#5C6470]">
                        {String(st.order).padStart(2, '0')} · {st.stage}
                      </div>
                      <div className="text-lg font-bold font-mono tabular-nums text-[#1A1A1A]">
                        {count}
                      </div>
                    </div>
                    <h3 className={`text-sm font-semibold ${st.colorClass}`}>{st.label}</h3>
                    <p className="text-xs text-[#5C6470] leading-relaxed">{st.description}</p>
                  </div>

                  <div className="space-y-2 pt-2.5 border-t border-[#F0F1F4]">
                    {mapped.length > 0 ? (
                      <div className="space-y-1">
                        <div className="text-[11px] font-medium text-[#1A1A1A]">
                          Active MCP Connectors ({mapped.length})
                        </div>
                        <div className="text-[11px] font-mono text-[#5A189A] break-words">
                          {mapped.map((m) => m.name).join(' · ')}
                        </div>
                      </div>
                    ) : (
                      <div className="text-[11px] text-[#8A929E]">
                        No enabled MCP connector mapped yet.
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setStageFilter(st.stage);
                        setPerspectiveFilter('ALL');
                        setOutcomeFilter('ALL');
                        setCategoryFilter('ALL');
                        setSubTab('discover');
                      }}
                      className="text-xs font-medium text-[#5A189A] hover:underline"
                    >
                      Find Connectors for {st.shortLabel} →
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ADD / EDIT CONNECTOR SLIDE-OVER DRAWER */}
      {draft && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[1px]"
          onClick={(e) => {
            if (e.target === e.currentTarget && !savingDraft) setDraft(null);
          }}
        >
          <div className="w-full max-w-2xl bg-white h-full border-l border-[#E5E7EB] flex flex-col">
            <div className="px-5 py-4 border-b border-[#E5E7EB] flex items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-[#1A1A1A]">
                  {draft.connectorId ? 'Edit MCP Connector' : 'Attach MCP Connector'}
                </h2>
                <p className="text-xs text-[#5C6470]">
                  Connect any remote Streamable HTTP or SSE MCP server for lead enrichment or CRM lifecycle actions.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDraft(null)}
                aria-label="Close connector form"
                className="p-1.5 text-[#5C6470] hover:text-[#1A1A1A] rounded"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
              {/* Identity & Endpoint */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <label className="space-y-1">
                  <span className="font-medium text-[#1A1A1A]">Connector Name *</span>
                  <input
                    type="text"
                    value={draft.name}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    placeholder="e.g., HubSpot CRM MCP"
                    className="w-full px-3 py-2 border border-[#E5E7EB] rounded-md text-[#1A1A1A] focus:outline-none focus:border-[#5A189A]"
                  />
                </label>

                <label className="space-y-1">
                  <span className="font-medium text-[#1A1A1A]">Provider</span>
                  <input
                    type="text"
                    value={draft.provider}
                    onChange={(e) => setDraft({ ...draft, provider: e.target.value })}
                    placeholder="e.g., HubSpot, Apollo, Custom"
                    className="w-full px-3 py-2 border border-[#E5E7EB] rounded-md text-[#1A1A1A] focus:outline-none focus:border-[#5A189A]"
                  />
                </label>

                <label className="space-y-1 sm:col-span-2">
                  <span className="font-medium text-[#1A1A1A]">MCP Server Endpoint URL (HTTPS) *</span>
                  <input
                    type="url"
                    value={draft.endpointUrl}
                    onChange={(e) => setDraft({ ...draft, endpointUrl: e.target.value })}
                    placeholder="https://mcp.example.com/mcp"
                    className="w-full px-3 py-2 font-mono border border-[#E5E7EB] rounded-md text-[#1A1A1A] focus:outline-none focus:border-[#5A189A]"
                  />
                </label>

                <label className="space-y-1">
                  <span className="font-medium text-[#1A1A1A]">Scope Assignment</span>
                  <select
                    value={draft.scopeId}
                    onChange={(e) => setDraft({ ...draft, scopeId: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-[#E5E7EB] rounded-md text-[#1A1A1A] focus:outline-none focus:border-[#5A189A]"
                  >
                    {isAdmin && (
                      <option value="ALL">All Applicable Scopes (Auto-Matched · Recommended)</option>
                    )}
                    {manageableScopes.map((s) => (
                      <option key={s.scopeId} value={s.scopeId}>
                        Primary: {s.name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="font-medium text-[#1A1A1A]">Transport Protocol</span>
                  <select
                    value={draft.transport}
                    onChange={(e) =>
                      setDraft({ ...draft, transport: e.target.value as McpTransportType })
                    }
                    className="w-full px-3 py-2 bg-white border border-[#E5E7EB] rounded-md text-[#1A1A1A] focus:outline-none focus:border-[#5A189A]"
                  >
                    <option value="streamable_http">Streamable HTTP (JSON-RPC 2.0)</option>
                    <option value="sse">HTTP + SSE Stream</option>
                  </select>
                </label>

                <label className="space-y-1 sm:col-span-2">
                  <span className="font-medium text-[#1A1A1A]">Description</span>
                  <textarea
                    rows={2}
                    value={draft.description}
                    onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                    placeholder="What lead enrichment or lifecycle workflow does this MCP server perform?"
                    className="w-full px-3 py-2 border border-[#E5E7EB] rounded-md text-[#1A1A1A] focus:outline-none focus:border-[#5A189A]"
                  />
                </label>
              </div>

              {/* Auth Section (Browser-Local Secret Storage) */}
              <div className="p-3.5 rounded-lg border border-[#E5E7EB] bg-[#F9FAFB] space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-semibold text-[#1A1A1A]">
                    <ShieldCheck className="w-4 h-4 text-[#5A189A]" />
                    Authentication (Browser-Local Secret Storage)
                  </div>
                  {draft.hasExistingLocalToken && (
                    <span className="font-mono text-[11px] text-[#16A34A]">
                      Token saved on this device
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="space-y-1">
                    <span className="font-medium text-[#374151]">Auth Mode</span>
                    <select
                      value={draft.authType}
                      onChange={(e) => {
                        const next = e.target.value as McpAuthType;
                        setDraft({
                          ...draft,
                          authType: next,
                          authHeaderName:
                            next === 'api_key'
                              ? draft.authHeaderName || 'X-API-Key'
                              : next === 'bearer'
                                ? 'Authorization'
                                : '',
                        });
                      }}
                      className="w-full px-3 py-2 bg-white border border-[#E5E7EB] rounded-md text-[#1A1A1A]"
                    >
                      <option value="none">No Auth (Public Server)</option>
                      <option value="bearer">Bearer Token</option>
                      <option value="api_key">Custom API Key Header</option>
                    </select>
                  </label>

                  {draft.authType === 'api_key' && (
                    <label className="space-y-1">
                      <span className="font-medium text-[#374151]">Header Name</span>
                      <input
                        type="text"
                        value={draft.authHeaderName}
                        onChange={(e) => setDraft({ ...draft, authHeaderName: e.target.value })}
                        placeholder="X-API-Key"
                        className="w-full px-3 py-2 font-mono bg-white border border-[#E5E7EB] rounded-md text-[#1A1A1A]"
                      />
                    </label>
                  )}

                  {draft.authType !== 'none' && (
                    <label className="space-y-1 sm:col-span-2">
                      <span className="font-medium text-[#374151]">
                        {draft.hasExistingLocalToken
                          ? 'Replace Token / API Key (leave blank to keep existing)'
                          : 'Access Token / API Key'}
                      </span>
                      <input
                        type="password"
                        autoComplete="off"
                        value={draft.localAuthToken}
                        onChange={(e) => setDraft({ ...draft, localAuthToken: e.target.value })}
                        placeholder={
                          draft.hasExistingLocalToken
                            ? '•••••••••••• (saved locally in browser)'
                            : 'Paste token or API key...'
                        }
                        className="w-full px-3 py-2 font-mono bg-white border border-[#E5E7EB] rounded-md text-[#1A1A1A]"
                      />
                      <p className="text-[11px] text-[#5C6470]">
                        Never persisted to Firestore. Stored only in this browser&apos;s local storage and sent directly via <code className="font-mono">X-MCP-Auth-Token</code> when testing or executing tools.
                      </p>
                    </label>
                  )}
                </div>

                {/* Live Inspect & Tool Discovery */}
                <div className="pt-2 border-t border-[#E5E7EB] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                  <div className="text-[11px] text-[#5C6470]">
                    {draft.lastTestStatus === 'connected' ? (
                      <span className="text-[#16A34A] font-medium">
                        Connected · {draft.discoveredTools.length} tool(s) discovered
                      </span>
                    ) : draft.lastTestStatus === 'error' ? (
                      <span className="text-[#DC2626]">{draft.lastTestMessage}</span>
                    ) : (
                      'Test handshake to auto-load available MCP tools.'
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={testingDraft}
                    onClick={handleTestDraftConnection}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-[#E5E7EB] text-[#1A1A1A] rounded-md hover:bg-[#F5F6F8] disabled:opacity-60 whitespace-nowrap"
                  >
                    {testingDraft ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#5A189A]" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5 text-[#5A189A]" />
                    )}
                    {testingDraft ? 'Testing...' : 'Test Connection & Load Tools'}
                  </button>
                </div>
              </div>

              {/* Perspective, Category & Default Tool */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <label className="space-y-1">
                  <span className="font-medium text-[#1A1A1A]">Perspective</span>
                  <select
                    value={draft.perspective}
                    onChange={(e) =>
                      setDraft({ ...draft, perspective: e.target.value as McpPerspective })
                    }
                    className="w-full px-3 py-2 bg-white border border-[#E5E7EB] rounded-md text-[#1A1A1A]"
                  >
                    {MCP_PERSPECTIVE_OPTIONS.filter((o) => o.id !== 'ALL').map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="font-medium text-[#1A1A1A]">Category</span>
                  <select
                    value={draft.category}
                    onChange={(e) => setDraft({ ...draft, category: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-[#E5E7EB] rounded-md text-[#1A1A1A]"
                  >
                    {MCP_CONNECTOR_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1 sm:col-span-2">
                  <span className="font-medium text-[#1A1A1A]">
                    Default Tool Name (used for 1-click enrichment &amp; auto-run)
                  </span>
                  {draft.discoveredTools.length > 0 ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <select
                        value={
                          draft.discoveredTools.some((t) => t.name === draft.defaultToolName)
                            ? draft.defaultToolName
                            : ''
                        }
                        onChange={(e) =>
                          setDraft({ ...draft, defaultToolName: e.target.value })
                        }
                        className="px-3 py-2 font-mono bg-white border border-[#E5E7EB] rounded-md text-[#1A1A1A]"
                      >
                        <option value="">Select discovered tool...</option>
                        {draft.discoveredTools.map((t) => (
                          <option key={t.name} value={t.name}>
                            {t.name}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={draft.defaultToolName}
                        onChange={(e) =>
                          setDraft({ ...draft, defaultToolName: e.target.value })
                        }
                        placeholder="Or type custom tool name"
                        className="px-3 py-2 font-mono border border-[#E5E7EB] rounded-md text-[#1A1A1A]"
                      />
                    </div>
                  ) : (
                    <input
                      type="text"
                      value={draft.defaultToolName}
                      onChange={(e) => setDraft({ ...draft, defaultToolName: e.target.value })}
                      placeholder="e.g., enrich_organization, search_crm_objects"
                      className="w-full px-3 py-2 font-mono border border-[#E5E7EB] rounded-md text-[#1A1A1A]"
                    />
                  )}
                </label>
              </div>

              {/* Lifecycle Stages Multi-Select */}
              <div className="space-y-2">
                <div className="font-medium text-[#1A1A1A]">Mapped Lead Lifecycle Stages</div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {LEAD_LIFECYCLE_STAGES.map((st) => {
                    const checked = draft.lifecycleStages.includes(st.stage);
                    return (
                      <label
                        key={st.stage}
                        className={`flex items-center gap-2 px-2.5 py-2 rounded-md border cursor-pointer transition-colors ${
                          checked
                            ? 'border-[#5A189A] bg-[#5A189A]/[0.05] text-[#1A1A1A]'
                            : 'border-[#E5E7EB] bg-white text-[#5C6470]'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {
                            const next = checked
                              ? draft.lifecycleStages.filter((s) => s !== st.stage)
                              : [...draft.lifecycleStages, st.stage];
                            setDraft({ ...draft, lifecycleStages: next });
                          }}
                          className="accent-[#5A189A]"
                        />
                        <span className="truncate font-medium">{st.shortLabel}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Growth Outcomes Multi-Select */}
              <div className="space-y-2">
                <div className="font-medium text-[#1A1A1A]">Business Growth Outcomes</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {MCP_GROWTH_OUTCOMES.map((out) => {
                    const checked = draft.growthOutcomes.includes(out);
                    return (
                      <label
                        key={out}
                        className={`flex items-center gap-2 px-2.5 py-2 rounded-md border cursor-pointer transition-colors ${
                          checked
                            ? 'border-[#5A189A] bg-[#5A189A]/[0.05] text-[#1A1A1A]'
                            : 'border-[#E5E7EB] bg-white text-[#5C6470]'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {
                            const next = checked
                              ? draft.growthOutcomes.filter((o) => o !== out)
                              : [...draft.growthOutcomes, out];
                            setDraft({ ...draft, growthOutcomes: next });
                          }}
                          className="accent-[#5A189A]"
                        />
                        <span className="truncate">{out}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Execution Policy Toggles */}
              <div className="flex flex-col sm:flex-row sm:items-center gap-4 pt-2 border-t border-[#F0F1F4]">
                <label className="inline-flex items-center gap-2 cursor-pointer text-[#1A1A1A] font-medium">
                  <input
                    type="checkbox"
                    checked={draft.enabled}
                    onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
                    className="accent-[#5A189A]"
                  />
                  Connector Enabled
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer text-[#1A1A1A] font-medium">
                  <input
                    type="checkbox"
                    checked={draft.autoRunOnEnrich}
                    onChange={(e) => setDraft({ ...draft, autoRunOnEnrich: e.target.checked })}
                    className="accent-[#5A189A]"
                  />
                  Auto-run default tool during lead enrichment
                </label>
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-[#E5E7EB] bg-[#F9FAFB] flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={savingDraft}
                onClick={() => setDraft(null)}
                className="px-4 py-2 text-xs font-medium border border-[#E5E7EB] bg-white text-[#1A1A1A] rounded-md hover:bg-[#F5F6F8]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingDraft}
                onClick={handleSaveDraft}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-60"
              >
                {savingDraft ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Check className="w-3.5 h-3.5" />
                )}
                {savingDraft ? 'Saving...' : draft.connectorId ? 'Save Changes' : 'Attach MCP Connector'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
