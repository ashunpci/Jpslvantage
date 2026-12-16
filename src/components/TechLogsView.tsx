import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Cpu,
  Database,
  Download,
  FileJson,
  FileSpreadsheet,
  GitBranch,
  History,
  RefreshCw,
  ScrollText,
  Search,
  Server,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { auth } from '../lib/firebase.ts';
import {
  APP_VERSION,
  fetchAppVersionChanges,
  fetchPipelineRunTechLogs,
} from '../lib/firestoreStore.ts';
import {
  apiClearTechLogs,
  apiDownloadTechLogsXlsx,
  apiFetchRunTechLogs,
  apiFetchTechLogs,
} from '../lib/safeJson.ts';
import type {
  AppVersionChangeRecord,
  DatabaseSyncReport,
  HarvestScopeRecord,
  NavTab,
  PipelineRunRecord,
  TechLogEntry,
  TechLogsResponse,
  UserType,
} from '../shared/types.ts';

interface TechLogsViewProps {
  activePersona: UserType;
  scopes: HarvestScopeRecord[];
  runs: PipelineRunRecord[];
  initialRunId?: string;
  onSyncDatabases: () => Promise<DatabaseSyncReport | null>;
  syncingDatabases?: boolean;
  lastSyncReport?: DatabaseSyncReport | null;
  onNavigate: (tab: NavTab, opts?: { scopeId?: string }) => void;
}

type ObservabilityTab = 'logs' | 'versions' | 'metrics';

const SUBSYSTEM_OPTIONS = [
  { value: 'ALL', label: 'All Subsystems' },
  { value: 'ai', label: 'AI / Gemini' },
  { value: 'api', label: 'API Requests' },
  { value: 'bot', label: 'Bots & Headless' },
  { value: 'crawler', label: 'Web Crawlers' },
  { value: 'mcp', label: 'MCP Connectors' },
  { value: 'service', label: 'Pipeline Services' },
  { value: 'database', label: 'Database / Sync' },
  { value: 'auth', label: 'Auth & Access' },
  { value: 'export', label: 'Exports' },
];

const VERSION_CATEGORIES = [
  { value: 'ALL', label: 'All Categories' },
  { value: 'scope', label: 'Scopes' },
  { value: 'gate_rule', label: 'Gate Rules' },
  { value: 'custom_source', label: 'Custom Sources' },
  { value: 'access_control', label: 'Access Control' },
  { value: 'ai_policy', label: 'AI Policy' },
  { value: 'mcp_connector', label: 'MCP Connectors' },
  { value: 'database_sync', label: 'Database Sync' },
  { value: 'system', label: 'System' },
];

function csvEscape(v: unknown): string {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function formatTs(val: unknown): string {
  if (!val) return '—';
  if (typeof val === 'string') return val.replace('T', ' ').slice(0, 19);
  if (typeof val === 'object' && val !== null && 'toDate' in val && typeof (val as { toDate: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString().replace('T', ' ').slice(0, 19);
  }
  return String(val);
}

export const TechLogsView: React.FC<TechLogsViewProps> = ({
  activePersona,
  scopes,
  runs,
  initialRunId,
  onSyncDatabases,
  syncingDatabases = false,
  lastSyncReport = null,
  onNavigate,
}) => {
  const [subTab, setSubTab] = useState<ObservabilityTab>('logs');

  // Technical logs filters & state
  const [logs, setLogs] = useState<TechLogEntry[]>([]);
  const [totalBuffered, setTotalBuffered] = useState(0);
  const [runtime, setRuntime] = useState<TechLogsResponse['runtime'] | null>(null);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [levelFilter, setLevelFilter] = useState<'all' | 'info' | 'warn' | 'error'>('all');
  const [subsystemFilter, setSubsystemFilter] = useState('ALL');
  const [runIdFilter, setRunIdFilter] = useState(initialRunId || '');
  const [scopeFilter, setScopeFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedLogIds, setExpandedLogIds] = useState<Record<string, boolean>>({});
  const [clearingBuffer, setClearingBuffer] = useState(false);

  // Version management & change audit state
  const [versionChanges, setVersionChanges] = useState<AppVersionChangeRecord[]>([]);
  const [loadingVersions, setLoadingVersions] = useState(false);
  const [versionsError, setVersionsError] = useState<string | null>(null);
  const [versionCatFilter, setVersionCatFilter] = useState('ALL');
  const [versionQuery, setVersionQuery] = useState('');
  const [expandedVersionIds, setExpandedVersionIds] = useState<Record<string, boolean>>({});

  // Export state
  const [exportingXlsx, setExportingXlsx] = useState(false);

  useEffect(() => {
    if (initialRunId) {
      setRunIdFilter(initialRunId);
      setSubTab('logs');
    }
  }, [initialRunId]);

  const scopeNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of scopes) {
      map.set(s.scopeId, s.name);
    }
    return map;
  }, [scopes]);

  const loadTechnicalLogs = useCallback(async () => {
    setLoadingLogs(true);
    setLogsError(null);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) {
        setLogsError('Sign in required to read technical observability logs.');
        return;
      }

      const [liveResp, persistedRunLogs, serverRunLogsResp] = await Promise.all([
        apiFetchTechLogs({
          idToken,
          activePersona,
          level: levelFilter,
          subsystem: subsystemFilter,
          runId: runIdFilter || undefined,
          scopeId: scopeFilter || undefined,
          q: searchQuery.trim() || undefined,
          limit: 500,
        }),
        runIdFilter ? fetchPipelineRunTechLogs(runIdFilter) : Promise.resolve([]),
        runIdFilter
          ? apiFetchRunTechLogs({ runId: runIdFilter, idToken, activePersona }).catch(() => ({
              ok: false,
              runId: runIdFilter,
              logs: [] as TechLogEntry[],
            }))
          : Promise.resolve({ ok: false, runId: '', logs: [] as TechLogEntry[] }),
      ]);

      setTotalBuffered(liveResp.totalBuffered || 0);
      if (liveResp.runtime) setRuntime(liveResp.runtime);

      const seen = new Set<string>();
      const merged: TechLogEntry[] = [];
      for (const item of [
        ...(liveResp.logs || []),
        ...(serverRunLogsResp.logs || []),
        ...persistedRunLogs,
      ]) {
        if (!item) continue;
        const key = item.id || `${item.timestamp}_${item.subsystem}_${item.message}`;
        if (seen.has(key)) continue;
        seen.add(key);

        if (levelFilter !== 'all' && item.level !== levelFilter) continue;
        if (subsystemFilter !== 'ALL' && item.subsystem !== subsystemFilter) continue;
        if (scopeFilter && item.scopeId !== scopeFilter) continue;
        if (searchQuery.trim()) {
          const q = searchQuery.trim().toLowerCase();
          const hay = `${item.message} ${item.subsystem} ${item.provider || ''} ${item.model || ''} ${item.path || ''} ${item.targetUrl || ''} ${item.domain || ''} ${item.runId || ''} ${item.actorEmail || ''} ${item.details || ''}`.toLowerCase();
          if (!hay.includes(q)) continue;
        }
        merged.push(item);
      }

      merged.sort((a, b) => (a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : 0));
      setLogs(merged);
    } catch (err) {
      setLogsError(err instanceof Error ? err.message : 'Failed to load technical logs.');
    } finally {
      setLoadingLogs(false);
    }
  }, [activePersona, levelFilter, subsystemFilter, runIdFilter, scopeFilter, searchQuery]);

  const loadVersionAudit = useCallback(async () => {
    setLoadingVersions(true);
    setVersionsError(null);
    try {
      const items = await fetchAppVersionChanges(250);
      setVersionChanges(items);
    } catch (err) {
      setVersionsError(err instanceof Error ? err.message : 'Failed to load version change history.');
    } finally {
      setLoadingVersions(false);
    }
  }, []);

  useEffect(() => {
    void loadTechnicalLogs();
  }, [loadTechnicalLogs]);

  useEffect(() => {
    void loadVersionAudit();
  }, [loadVersionAudit]);

  const filteredVersionChanges = useMemo(() => {
    const q = versionQuery.trim().toLowerCase();
    return versionChanges.filter((item) => {
      if (versionCatFilter !== 'ALL' && item.category !== versionCatFilter) return false;
      if (q) {
        const hay = `${item.appVersion} ${item.category} ${item.action} ${item.targetName} ${item.targetId} ${item.actorEmail} ${item.actorRole} ${item.summary} ${item.beforeJson} ${item.afterJson}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [versionChanges, versionCatFilter, versionQuery]);

  const logStats = useMemo(() => {
    let aiCount = 0;
    let apiCount = 0;
    let botCrawlerCount = 0;
    let mcpServiceCount = 0;
    let errorCount = 0;
    for (const l of logs) {
      if (l.subsystem === 'ai') aiCount += 1;
      else if (l.subsystem === 'api') apiCount += 1;
      else if (l.subsystem === 'bot' || l.subsystem === 'crawler') botCrawlerCount += 1;
      else mcpServiceCount += 1;
      if (l.level === 'error') errorCount += 1;
    }
    return { aiCount, apiCount, botCrawlerCount, mcpServiceCount, errorCount };
  }, [logs]);

  const handleClearLiveBuffer = async () => {
    setClearingBuffer(true);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) return;
      await apiClearTechLogs({ idToken, activePersona });
      await loadTechnicalLogs();
    } catch (err) {
      setLogsError(err instanceof Error ? err.message : 'Failed to clear live log buffer.');
    } finally {
      setClearingBuffer(false);
    }
  };

  const handleExportXlsx = async (overrideRunId?: string) => {
    setExportingXlsx(true);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error('Sign in required to export observability logs.');
      const targetRunId = overrideRunId ?? (runIdFilter || '');
      let exportLogs = logs;
      if (overrideRunId && overrideRunId !== runIdFilter) {
        const [srv, fs] = await Promise.all([
          apiFetchRunTechLogs({ runId: overrideRunId, idToken, activePersona }).catch(() => ({ logs: [] })),
          fetchPipelineRunTechLogs(overrideRunId).catch(() => []),
        ]);
        exportLogs = [...(srv.logs || []), ...fs];
      }
      await apiDownloadTechLogsXlsx({
        idToken,
        activePersona,
        runId: targetRunId,
        techLogs: exportLogs,
        versionChanges,
        runs,
        scopes: scopes.map((s) => ({ scopeId: s.scopeId, name: s.name })),
      });
    } catch (err) {
      setLogsError(err instanceof Error ? err.message : 'Failed to export observability workbook.');
    } finally {
      setExportingXlsx(false);
    }
  };

  const handleExportCsv = () => {
    const headers = [
      'Timestamp',
      'Level',
      'Subsystem',
      'Run ID',
      'Scope',
      'Provider',
      'Model',
      'Method',
      'Path / Target URL',
      'Domain',
      'Status',
      'Duration (ms)',
      'Actor Email',
      'Message',
      'Technical Details',
    ];
    const rows = logs.map((l) => [
      l.timestamp,
      l.level.toUpperCase(),
      l.subsystem,
      l.runId || '',
      l.scopeId ? scopeNameById.get(l.scopeId) || l.scopeId : '',
      l.provider || '',
      l.model || '',
      l.method || '',
      l.targetUrl || l.path || '',
      l.domain || '',
      l.status ?? '',
      l.durationMs ?? '',
      l.actorEmail || '',
      l.message,
      l.details || l.stack || '',
    ]);
    const csv = [headers, ...rows].map((row) => row.map(csvEscape).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `jio-vantage-tech-logs-${runIdFilter || 'all'}-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1200);
  };

  const handleExportJson = () => {
    const payload = {
      appVersion: APP_VERSION,
      exportedAt: new Date().toISOString(),
      runIdFilter: runIdFilter || 'ALL',
      runtime,
      lastSyncReport,
      logs,
      versionChanges,
      runs: runs.slice(0, 100),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `jio-vantage-observability-${runIdFilter || 'all'}-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1200);
  };

  if (activePersona !== 'super_admin') {
    return (
      <div className="bg-white border border-[#E5E7EB] rounded-lg p-8 text-center space-y-3">
        <ShieldAlert className="w-8 h-8 text-[#DC2626] mx-auto" />
        <h2 className="text-base font-semibold text-[#1A1A1A]">Super Admin View Required</h2>
        <p className="text-sm text-[#5C6470] max-w-md mx-auto">
          Technical observability logs and application version change audits are strictly hidden in Business View.
        </p>
        <button
          type="button"
          onClick={() => onNavigate('home')}
          className="px-4 py-2 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074]"
        >
          Return to Overview
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-bold text-[#1A1A1A]">
              Technical Logs &amp; Version Audit
            </h1>
            <span className="px-2 py-0.5 text-xs font-mono font-semibold bg-[#F7F2FC] text-[#5A189A] border border-[#5A189A]/25 rounded shrink-0">
              App v{APP_VERSION}
            </span>
          </div>
          <p className="text-xs sm:text-sm text-[#5C6470] mt-1">
            Super Admin observability across AI calls, API routes, bots, crawlers, MCP connectors, services, and application version change history.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void onSyncDatabases().then(() => loadVersionAudit())}
            disabled={syncingDatabases}
            className="inline-flex items-center justify-center gap-1.5 h-9 px-3 text-xs font-semibold border border-[#E5E7EB] bg-white text-[#1A1A1A] rounded-md hover:bg-[#F9FAFB] disabled:opacity-50 whitespace-nowrap"
          >
            <Database className={`w-3.5 h-3.5 text-[#5A189A] ${syncingDatabases ? 'animate-pulse' : ''}`} />
            {syncingDatabases ? 'Syncing Databases...' : 'Sync All Databases'}
          </button>
          <button
            type="button"
            onClick={() => void handleExportXlsx()}
            disabled={exportingXlsx}
            className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-50 whitespace-nowrap"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            {exportingXlsx ? 'Exporting...' : 'Export Observability (.xlsx)'}
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={logs.length === 0}
            className="inline-flex items-center justify-center gap-1.5 h-9 px-3 text-xs font-medium border border-[#E5E7EB] bg-white text-[#1A1A1A] rounded-md hover:bg-[#F9FAFB] disabled:opacity-40 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            CSV
          </button>
          <button
            type="button"
            onClick={handleExportJson}
            className="inline-flex items-center justify-center gap-1.5 h-9 px-3 text-xs font-medium border border-[#E5E7EB] bg-white text-[#1A1A1A] rounded-md hover:bg-[#F9FAFB] whitespace-nowrap"
          >
            <FileJson className="w-3.5 h-3.5" />
            JSON
          </button>
        </div>
      </div>

      {/* Database Sync Summary Banner */}
      {lastSyncReport && (
        <div className="bg-white border border-[#16A34A]/30 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs text-[#1A1A1A]">
            <Database className="w-4 h-4 text-[#16A34A] shrink-0" />
            <div>
              <span className="font-semibold">Last Database Sync ({formatTs(lastSyncReport.syncedAt)} · {lastSyncReport.durationMs}ms): </span>
              <span className="text-[#5C6470]">
                {lastSyncReport.scopesCount} scopes · {lastSyncReport.leadsCount} leads · {lastSyncReport.contactsCount} contacts · {lastSyncReport.gateRulesCount} rules · {lastSyncReport.customSourcesCount} sources · {lastSyncReport.mcpConnectorsCount} MCP · {lastSyncReport.pipelineRunsCount} runs · {lastSyncReport.accessGrantsCount} grants · {lastSyncReport.repairedLeadsCount} repaired
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Summary KPI Row */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <div className="bg-white border border-[#E5E7EB] rounded-lg p-3.5">
          <div className="text-[11px] font-medium text-[#5C6470]">Visible / Buffered Logs</div>
          <div className="text-xl font-bold font-mono text-[#1A1A1A] mt-0.5">
            {logs.length} <span className="text-xs font-normal text-[#8A929E]">/ {totalBuffered}</span>
          </div>
        </div>
        <div className="bg-white border border-[#E5E7EB] rounded-lg p-3.5">
          <div className="text-[11px] font-medium text-[#5C6470]">AI &amp; API Calls</div>
          <div className="text-xl font-bold font-mono text-[#5A189A] mt-0.5">
            {logStats.aiCount} <span className="text-xs font-normal text-[#8A929E]">AI · {logStats.apiCount} API</span>
          </div>
        </div>
        <div className="bg-white border border-[#E5E7EB] rounded-lg p-3.5">
          <div className="text-[11px] font-medium text-[#5C6470]">Bots, Crawlers &amp; MCP</div>
          <div className="text-xl font-bold font-mono text-[#0D9488] mt-0.5">
            {logStats.botCrawlerCount} <span className="text-xs font-normal text-[#8A929E]">Crawl · {logStats.mcpServiceCount} Svc</span>
          </div>
        </div>
        <div className="bg-white border border-[#E5E7EB] rounded-lg p-3.5">
          <div className="text-[11px] font-medium text-[#5C6470]">Errors Flagged</div>
          <div className={`text-xl font-bold font-mono mt-0.5 ${logStats.errorCount > 0 ? 'text-[#DC2626]' : 'text-[#16A34A]'}`}>
            {logStats.errorCount}
          </div>
        </div>
        <div className="bg-white border border-[#E5E7EB] rounded-lg p-3.5">
          <div className="text-[11px] font-medium text-[#5C6470]">Version Audit Entries</div>
          <div className="text-xl font-bold font-mono text-[#1A1A1A] mt-0.5">
            {versionChanges.length}
          </div>
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex items-center gap-1 p-1 bg-white border border-[#E5E7EB] rounded-lg overflow-x-auto no-scrollbar max-w-full sm:w-fit">
        <button
          type="button"
          onClick={() => setSubTab('logs')}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap transition-colors ${
            subTab === 'logs'
              ? 'bg-[#5A189A] text-white'
              : 'text-[#5C6470] hover:bg-[#F5F6F8] hover:text-[#1A1A1A]'
          }`}
        >
          <ScrollText className="w-3.5 h-3.5" />
          Technical Calls Log
        </button>
        <button
          type="button"
          onClick={() => setSubTab('versions')}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap transition-colors ${
            subTab === 'versions'
              ? 'bg-[#5A189A] text-white'
              : 'text-[#5C6470] hover:bg-[#F5F6F8] hover:text-[#1A1A1A]'
          }`}
        >
          <GitBranch className="w-3.5 h-3.5" />
          Version Management &amp; Change Audit ({versionChanges.length})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('metrics')}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap transition-colors ${
            subTab === 'metrics'
              ? 'bg-[#5A189A] text-white'
              : 'text-[#5C6470] hover:bg-[#F5F6F8] hover:text-[#1A1A1A]'
          }`}
        >
          <Cpu className="w-3.5 h-3.5" />
          Runtime &amp; Run Observability ({runs.length})
        </button>
      </div>

      {/* TAB 1: TECHNICAL CALLS LOG */}
      {subTab === 'logs' && (
        <div className="space-y-4">
          <div className="bg-white border border-[#E5E7EB] rounded-lg p-3.5 sm:p-4 space-y-2.5">
            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
              <div className="relative flex-1 min-w-0">
                <Search className="w-4 h-4 text-[#8A929E] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search message, domain, URL, model, actor..."
                  className="w-full h-9 pl-9 pr-3 text-xs sm:text-sm bg-[#F5F6F8] border border-[#E5E7EB] rounded-md text-[#1A1A1A] placeholder:text-[#8A929E] focus:outline-none focus:border-[#5A189A] focus:bg-white transition-colors"
                />
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void loadTechnicalLogs()}
                  disabled={loadingLogs}
                  className="inline-flex items-center justify-center gap-1.5 h-9 px-3 text-xs font-medium border border-[#E5E7EB] rounded-md bg-white text-[#1A1A1A] hover:bg-[#F9FAFB] disabled:opacity-50 whitespace-nowrap"
                  title="Refresh logs"
                >
                  <RefreshCw className={`w-3.5 h-3.5 text-[#5C6470] ${loadingLogs ? 'animate-spin' : ''}`} />
                  Refresh
                </button>
                <button
                  type="button"
                  onClick={handleClearLiveBuffer}
                  disabled={clearingBuffer}
                  className="inline-flex items-center justify-center gap-1.5 h-9 px-3 text-xs font-medium border border-[#E5E7EB] rounded-md bg-white hover:bg-[#FEF2F2] text-[#DC2626] disabled:opacity-50 whitespace-nowrap"
                  title="Clear in-memory live buffer (persisted run logs remain safe)"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Clear Buffer
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              <select
                value={runIdFilter}
                onChange={(e) => setRunIdFilter(e.target.value)}
                className="w-full h-9 px-2.5 text-xs border border-[#E5E7EB] rounded-md bg-white text-[#1A1A1A]"
              >
                <option value="">All Runs (Live + Buffered)</option>
                {runs.map((r) => (
                  <option key={r.runId} value={r.runId}>
                    {r.runId.slice(0, 14)} · {r.scopeName || r.scopeId} ({r.status})
                  </option>
                ))}
              </select>

              <select
                value={scopeFilter}
                onChange={(e) => setScopeFilter(e.target.value)}
                className="w-full h-9 px-2.5 text-xs border border-[#E5E7EB] rounded-md bg-white text-[#1A1A1A]"
              >
                <option value="">All Scopes</option>
                {scopes.map((s) => (
                  <option key={s.scopeId} value={s.scopeId}>
                    {s.name}
                  </option>
                ))}
              </select>

              <select
                value={subsystemFilter}
                onChange={(e) => setSubsystemFilter(e.target.value)}
                className="w-full h-9 px-2.5 text-xs border border-[#E5E7EB] rounded-md bg-white text-[#1A1A1A]"
              >
                {SUBSYSTEM_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>

              <select
                value={levelFilter}
                onChange={(e) => setLevelFilter(e.target.value as 'all' | 'info' | 'warn' | 'error')}
                className="w-full h-9 px-2.5 text-xs border border-[#E5E7EB] rounded-md bg-white text-[#1A1A1A]"
              >
                <option value="all">All Levels</option>
                <option value="info">Info</option>
                <option value="warn">Warn</option>
                <option value="error">Error</option>
              </select>
            </div>
          </div>

          {logsError && (
            <div className="p-3 bg-[#FEF2F2] border border-[#DC2626]/30 rounded-md text-xs text-[#DC2626] flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              {logsError}
            </div>
          )}

          <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-[#F9FAFB] border-b border-[#E5E7EB] text-[#5C6470]">
                    <th className="py-2.5 px-3 w-8" />
                    <th className="py-2.5 px-3 font-semibold">Timestamp</th>
                    <th className="py-2.5 px-3 font-semibold">Level</th>
                    <th className="py-2.5 px-3 font-semibold">Subsystem</th>
                    <th className="py-2.5 px-3 font-semibold">Target / Model / Route</th>
                    <th className="py-2.5 px-3 font-semibold">Run / Scope</th>
                    <th className="py-2.5 px-3 font-semibold">Status &amp; Latency</th>
                    <th className="py-2.5 px-3 font-semibold">Message</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F0F1F4]">
                  {logs.map((entry) => {
                    const rowId = entry.id || `${entry.timestamp}_${entry.message}`;
                    const expanded = Boolean(expandedLogIds[rowId]);
                    const hasDetail = Boolean(entry.details || entry.stack || entry.actorEmail || entry.targetUrl);
                    return (
                      <React.Fragment key={rowId}>
                        <tr className="hover:bg-[#F9FAFB] align-top">
                          <td className="py-2 px-3">
                            {hasDetail && (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedLogIds((prev) => ({ ...prev, [rowId]: !prev[rowId] }))
                                }
                                className="text-[#5C6470] hover:text-[#1A1A1A]"
                              >
                                {expanded ? (
                                  <ChevronDown className="w-3.5 h-3.5" />
                                ) : (
                                  <ChevronRight className="w-3.5 h-3.5" />
                                )}
                              </button>
                            )}
                          </td>
                          <td className="py-2 px-3 font-mono text-[11px] text-[#5C6470] whitespace-nowrap">
                            {formatTs(entry.timestamp)}
                          </td>
                          <td className="py-2 px-3">
                            <span
                              className={`inline-block px-1.5 py-0.5 rounded font-mono text-[10px] font-semibold uppercase ${
                                entry.level === 'error'
                                  ? 'bg-[#FEF2F2] text-[#DC2626]'
                                  : entry.level === 'warn'
                                    ? 'bg-[#FFFBEB] text-[#D97706]'
                                    : 'bg-[#F0FDF4] text-[#16A34A]'
                              }`}
                            >
                              {entry.level}
                            </span>
                          </td>
                          <td className="py-2 px-3 font-mono text-[11px] font-semibold text-[#5A189A] uppercase">
                            {entry.subsystem}
                          </td>
                          <td className="py-2 px-3 max-w-[240px]">
                            <div className="font-mono text-[11px] text-[#1A1A1A] truncate">
                              {entry.method ? `${entry.method} ` : ''}
                              {entry.model || entry.targetUrl || entry.path || entry.domain || entry.provider || '—'}
                            </div>
                            {entry.provider && entry.model && (
                              <div className="text-[10px] text-[#8A929E]">{entry.provider}</div>
                            )}
                          </td>
                          <td className="py-2 px-3 max-w-[180px]">
                            <div className="font-mono text-[10px] text-[#5C6470] truncate">
                              {entry.runId || '—'}
                            </div>
                            {entry.scopeId && (
                              <div className="text-[10px] text-[#8A929E] truncate">
                                {scopeNameById.get(entry.scopeId) || entry.scopeId}
                              </div>
                            )}
                          </td>
                          <td className="py-2 px-3 font-mono text-[11px] whitespace-nowrap text-[#5C6470]">
                            {entry.status !== undefined ? `${entry.status} · ` : ''}
                            {entry.durationMs !== undefined ? `${entry.durationMs}ms` : '—'}
                          </td>
                          <td className="py-2 px-3 text-[#1A1A1A] max-w-[360px]">
                            {entry.message}
                          </td>
                        </tr>
                        {expanded && (
                          <tr className="bg-[#F9FAFB]">
                            <td colSpan={8} className="px-4 py-3 text-[11px] font-mono text-[#374151] space-y-1.5">
                              {entry.actorEmail && (
                                <div>
                                  <span className="font-semibold text-[#5C6470]">Actor: </span>
                                  {entry.actorEmail}
                                </div>
                              )}
                              {entry.targetUrl && (
                                <div className="break-all">
                                  <span className="font-semibold text-[#5C6470]">Target URL: </span>
                                  {entry.targetUrl}
                                </div>
                              )}
                              {entry.details && (
                                <pre className="p-2 bg-white border border-[#E5E7EB] rounded overflow-x-auto whitespace-pre-wrap">
                                  {entry.details}
                                </pre>
                              )}
                              {entry.stack && (
                                <pre className="p-2 bg-[#FEF2F2] border border-[#DC2626]/20 rounded text-[#DC2626] overflow-x-auto whitespace-pre-wrap">
                                  {entry.stack}
                                </pre>
                              )}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                  {logs.length === 0 && !loadingLogs && (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-xs text-[#5C6470]">
                        No technical log entries match the current filters. Run a pipeline or API call to inspect live traces.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: VERSION MANAGEMENT & CHANGE AUDIT */}
      {subTab === 'versions' && (
        <div className="space-y-4">
          <div className="bg-white border border-[#E5E7EB] rounded-lg p-4 flex flex-wrap items-center gap-3">
            <div className="flex-1 min-w-[220px] relative">
              <Search className="w-4 h-4 text-[#8A929E] absolute left-3 top-2.5" />
              <input
                type="text"
                value={versionQuery}
                onChange={(e) => setVersionQuery(e.target.value)}
                placeholder="Search version audit by actor, target, summary, or JSON diff..."
                className="w-full pl-9 pr-3 py-2 text-xs border border-[#E5E7EB] rounded-md focus:outline-none focus:border-[#5A189A]"
              />
            </div>
            <select
              value={versionCatFilter}
              onChange={(e) => setVersionCatFilter(e.target.value)}
              className="px-3 py-2 text-xs border border-[#E5E7EB] rounded-md bg-white"
            >
              {VERSION_CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => void loadVersionAudit()}
              disabled={loadingVersions}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-[#E5E7EB] rounded-md hover:bg-[#F9FAFB]"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingVersions ? 'animate-spin' : ''}`} />
              Refresh Audit
            </button>
          </div>

          {versionsError && (
            <div className="p-3 bg-[#FEF2F2] border border-[#DC2626]/30 rounded-md text-xs text-[#DC2626]">
              {versionsError}
            </div>
          )}

          <div className="bg-white border border-[#E5E7EB] rounded-lg divide-y divide-[#F0F1F4]">
            {filteredVersionChanges.map((chg) => {
              const isOpen = Boolean(expandedVersionIds[chg.changeId]);
              const hasDiff = Boolean(chg.beforeJson || chg.afterJson);
              return (
                <div key={chg.changeId} className="p-4 space-y-2">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-1.5 py-0.5 text-[10px] font-mono font-semibold bg-[#F7F2FC] text-[#5A189A] rounded">
                          v{chg.appVersion}
                        </span>
                        <span className="px-1.5 py-0.5 text-[10px] font-mono uppercase bg-[#F3F4F6] text-[#374151] rounded">
                          {chg.category}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 text-[10px] font-mono uppercase rounded ${
                            chg.action === 'delete'
                              ? 'bg-[#FEF2F2] text-[#DC2626]'
                              : chg.action === 'create'
                                ? 'bg-[#F0FDF4] text-[#16A34A]'
                                : 'bg-[#EFF6FF] text-[#2563EB]'
                          }`}
                        >
                          {chg.action}
                        </span>
                        <span className="text-sm font-semibold text-[#1A1A1A]">
                          {chg.targetName || chg.targetId}
                        </span>
                      </div>
                      <p className="text-xs text-[#5C6470]">{chg.summary}</p>
                      <div className="text-[11px] text-[#8A929E] font-mono">
                        {formatTs(chg.createdAt)} · Actor: {chg.actorEmail} ({chg.actorRole})
                        {chg.scopeId ? ` · Scope: ${scopeNameById.get(chg.scopeId) || chg.scopeId}` : ''}
                      </div>
                    </div>

                    {hasDiff && (
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedVersionIds((prev) => ({
                            ...prev,
                            [chg.changeId]: !prev[chg.changeId],
                          }))
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium border border-[#E5E7EB] rounded hover:bg-[#F9FAFB] text-[#5C6470]"
                      >
                        <History className="w-3.5 h-3.5" />
                        {isOpen ? 'Hide State Diff' : 'Inspect State Diff'}
                      </button>
                    )}
                  </div>

                  {isOpen && hasDiff && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2">
                      <div>
                        <div className="text-[11px] font-semibold text-[#5C6470] mb-1">Before State</div>
                        <pre className="p-2.5 bg-[#F9FAFB] border border-[#E5E7EB] rounded text-[11px] font-mono overflow-x-auto whitespace-pre-wrap max-h-56">
                          {chg.beforeJson || '— (new record)'}
                        </pre>
                      </div>
                      <div>
                        <div className="text-[11px] font-semibold text-[#5C6470] mb-1">After State</div>
                        <pre className="p-2.5 bg-[#F9FAFB] border border-[#E5E7EB] rounded text-[11px] font-mono overflow-x-auto whitespace-pre-wrap max-h-56">
                          {chg.afterJson || '— (deleted)'}
                        </pre>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

            {filteredVersionChanges.length === 0 && !loadingVersions && (
              <div className="p-8 text-center text-xs text-[#5C6470]">
                No application version change records recorded yet for the selected filters.
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: RUNTIME & RUN OBSERVABILITY */}
      {subTab === 'metrics' && (
        <div className="space-y-4">
          {runtime && (
            <div className="bg-white border border-[#E5E7EB] rounded-lg p-4 grid grid-cols-2 md:grid-cols-6 gap-4">
              <div>
                <div className="text-[11px] text-[#5C6470] flex items-center gap-1">
                  <Server className="w-3.5 h-3.5 text-[#5A189A]" /> Node Version
                </div>
                <div className="text-sm font-mono font-semibold text-[#1A1A1A] mt-0.5">
                  {runtime.nodeVersion}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[#5C6470]">Platform</div>
                <div className="text-sm font-mono font-semibold text-[#1A1A1A] mt-0.5">
                  {runtime.platform}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[#5C6470]">Uptime</div>
                <div className="text-sm font-mono font-semibold text-[#1A1A1A] mt-0.5">
                  {runtime.uptimeSeconds}s
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[#5C6470]">Memory RSS</div>
                <div className="text-sm font-mono font-semibold text-[#1A1A1A] mt-0.5">
                  {runtime.memoryRssMb} MB
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[#5C6470]">Heap Used</div>
                <div className="text-sm font-mono font-semibold text-[#1A1A1A] mt-0.5">
                  {runtime.heapUsedMb} MB
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[#5C6470]">Heap Total</div>
                <div className="text-sm font-mono font-semibold text-[#1A1A1A] mt-0.5">
                  {runtime.heapTotalMb} MB
                </div>
              </div>
            </div>
          )}

          <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-[#E5E7EB] flex items-center justify-between">
              <span className="text-sm font-semibold text-[#1A1A1A] inline-flex items-center gap-1.5">
                <Activity className="w-4 h-4 text-[#5A189A]" />
                Pipeline Runs Observability ({runs.length})
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-[#F9FAFB] border-b border-[#E5E7EB] text-[#5C6470]">
                    <th className="py-2.5 px-3 font-semibold">Run ID</th>
                    <th className="py-2.5 px-3 font-semibold">Scope</th>
                    <th className="py-2.5 px-3 font-semibold">Status</th>
                    <th className="py-2.5 px-3 font-semibold">Model &amp; Fallback</th>
                    <th className="py-2.5 px-3 font-semibold">Counts</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Observability Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F0F1F4]">
                  {runs.map((r) => (
                    <tr key={r.runId} className="hover:bg-[#F9FAFB]">
                      <td className="py-2.5 px-3 font-mono text-[11px] text-[#1A1A1A]">
                        {r.runId}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-medium text-[#1A1A1A]">
                          {r.scopeName || scopeNameById.get(r.scopeId) || r.scopeId}
                        </div>
                        <div className="text-[11px] text-[#8A929E]">{r.triggerMode}</div>
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`px-2 py-0.5 rounded font-mono text-[10px] font-semibold uppercase ${
                            r.status === 'completed'
                              ? 'bg-[#F0FDF4] text-[#16A34A]'
                              : r.status === 'failed'
                                ? 'bg-[#FEF2F2] text-[#DC2626]'
                                : 'bg-[#FFFBEB] text-[#D97706]'
                          }`}
                        >
                          {r.status}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[11px] text-[#5C6470]">
                        {r.primaryModel}
                        {r.usedFallback ? ` (Fallback x${r.fallbackCount})` : ''}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[11px] text-[#5C6470]">
                        {r.discoveredCount} disc · {r.crawledCount} crawl · {r.enrichedCount} enr · {r.contactsFoundCount} cnt
                      </td>
                      <td className="py-2.5 px-3 text-right space-x-2 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => {
                            setRunIdFilter(r.runId);
                            setSubTab('logs');
                          }}
                          className="px-2.5 py-1 text-xs font-medium border border-[#E5E7EB] rounded hover:bg-[#F7F2FC] hover:text-[#5A189A]"
                        >
                          Inspect Run Logs
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleExportXlsx(r.runId)}
                          className="px-2.5 py-1 text-xs font-medium bg-[#5A189A] text-white rounded hover:bg-[#431074]"
                        >
                          Export Run (.xlsx)
                        </button>
                      </td>
                    </tr>
                  ))}
                  {runs.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-xs text-[#5C6470]">
                        No pipeline runs recorded yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
