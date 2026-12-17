import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { collection, doc, limit, onSnapshot, query, where } from 'firebase/firestore';
import {
  Activity,
  AlertTriangle,
  ChevronDown,
  Database,
  FileSpreadsheet,
  FileText,
  FolderKanban,
  Home,
  Layers,
  Lock,
  LogOut,
  Menu,
  Play,
  PlayCircle,
  Plug,
  PlusCircle,
  RefreshCw,
  Scale,
  ScrollText,
  ShieldCheck,
  Sliders,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AdminAccessView } from './components/AdminAccessView.tsx';
import { AiSettingsView } from './components/AiSettingsView.tsx';
import { AuditTrailView } from './components/AuditTrailView.tsx';
import { ContactsExportView } from './components/ContactsExportView.tsx';
import { CreateScopeView } from './components/CreateScopeView.tsx';
import { DailyConsoleView } from './components/DailyConsoleView.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { GateExceptionsView } from './components/GateExceptionsView.tsx';
import { GateRuleEngineView } from './components/GateRuleEngineView.tsx';
import { HomeView } from './components/HomeView.tsx';
import { LeadInspectorDrawer } from './components/LeadInspectorDrawer.tsx';
import { LeadMasterView } from './components/LeadMasterView.tsx';
import { McpConnectorsView } from './components/McpConnectorsView.tsx';
import {
  ScopeAssistantDrawer,
  type ActionExecutionResult,
} from './components/ScopeAssistantDrawer.tsx';
import { ScopeDetailView } from './components/ScopeDetailView.tsx';
import { ScopesView } from './components/ScopesView.tsx';
import { SourceCatalogView } from './components/SourceCatalogView.tsx';
import { TechLogsView } from './components/TechLogsView.tsx';
import { useUrlFilters } from './hooks/useUrlFilters.ts';
import { auth, db, googleProvider, handleFirestoreError, OperationType } from './lib/firebase.ts';
import {
  APP_VERSION,
  applyActiveUserTypeOverride,
  applyMcpExecutionToLead,
  BOOTSTRAP_ADMIN_EMAILS,
  canAdminScope,
  canRunScopeForUser,
  computeEffectivePermissions,
  createHarvestScopeWithResources,
  deleteAccessGrant,
  deleteCustomSource,
  deleteGateRule,
  deleteHarvestScope,
  deleteLeadRecord,
  deleteLeadRecordsBulk,
  deleteMcpConnector,
  ensureInitialWorkspaceData,
  fetchAllContactsForWorkspace,
  isValidEmailAddress,
  normalizeEmailId,
  restoreDefaultRulesForScope,
  saveAccessGrant,
  saveCustomSource,
  saveGateRule,
  saveMcpConnector,
  syncWorkspaceDatabases,
  toDateSafe,
  updateAccessGrant,
  updateDailyConfig,
  updateHarvestScope,
  updateLeadLifecycle,
} from './lib/firestoreStore.ts';
import { getMcpConnectorToken, setMcpConnectorToken } from './lib/mcpSecrets.ts';
import {
  attachToBackgroundJob,
  attachToBatchEnrichJob,
  enrichPendingLeadsBatch,
  enrichSingleLeadDirect,
  jobProgressToLiveProgress,
  resumeBatchEnrichJob,
  resumeHarvestPipeline,
  runHarvestPipeline,
  syncFinishedBackgroundJob,
  type BulkEnrichProgress,
  type LivePipelineProgress,
  type ResumablePipelineRunInfo,
} from './lib/pipelineRunner.ts';
import {
  apiDismissBackgroundJob,
  apiDownloadProductDoc,
  apiDownloadXlsx,
  apiFetchBackgroundJob,
  apiFetchJson,
  apiListBackgroundJobs,
} from './lib/safeJson.ts';
import { BUILTIN_DISCOVERY_SOURCES } from './shared/catalog.ts';
import { buildCompanyContactRows } from './shared/companyContacts.ts';
import { getApplicableMcpConnectorsForScope } from './shared/mcpApplicability.ts';
import {
  allocateUniqueRuleCode,
  findMatchingRuleForUpdate,
  normalizeSourceUrlKey,
} from './shared/scopeQuality.ts';
import type {
  AccessGrantRecord,
  AiHealthStatus,
  AssistantAction,
  AssistantScopeContext,
  AssistantTabId,
  BackgroundJobProgress,
  CustomSourceRecord,
  DailyConfigRecord,
  DatabaseSyncReport,
  DiscoveredCandidate,
  GateRuleCategory,
  GateRuleRecord,
  HarvestScopeRecord,
  LeadContactRecord,
  LeadLifecycleStage,
  LeadMasterRecord,
  McpConnectorRecord,
  McpExecuteResponse,
  NavTab,
  PipelineRunRecord,
  PipelineStageMode,
  RunTriggerMode,
  ScopeImprovementPlan,
  UrlFilterState,
  UserType,
  WorkspaceCodeApplyResponse,
} from './shared/types.ts';

interface NavItemConfig {
  tab: NavTab;
  label: string;
  icon: typeof Home;
  matchTabs?: NavTab[];
  requiresAdmin?: boolean;
  requiresScopeAdmin?: boolean;
  requiresCreateScope?: boolean;
  requiresRun?: boolean;
}

const NAV_GROUPS: Array<{
  title: string;
  items: NavItemConfig[];
}> = [
  {
    title: 'Workspace',
    items: [
      { tab: 'home', label: 'Home', icon: Home },
      { tab: 'console', label: 'Run Pipeline', icon: Terminal, requiresRun: true },
      {
        tab: 'leads',
        label: 'Leads & Contacts',
        icon: Database,
        matchTabs: ['leads', 'gate-exceptions', 'contacts'],
      },
      { tab: 'audit-trail', label: 'Audit Trail', icon: Activity },
    ],
  },
  {
    title: 'Scope Setup',
    items: [
      {
        tab: 'scopes',
        label: 'Scopes',
        icon: Layers,
        matchTabs: ['scopes', 'scope-detail', 'create-scope'],
      },
      {
        tab: 'sources',
        label: 'Sources & Rules',
        icon: PlayCircle,
        matchTabs: ['sources', 'rules', 'mcp-connectors'],
      },
    ],
  },
  {
    title: 'Admin',
    items: [
      { tab: 'ai-settings', label: 'AI Settings', icon: Sliders, requiresAdmin: true },
      { tab: 'admin-access', label: 'Team Access', icon: ShieldCheck, requiresAdmin: true },
      { tab: 'tech-logs', label: 'Technical Logs & Audit', icon: ScrollText, requiresAdmin: true },
    ],
  },
];

const TAB_DISPLAY_LABELS: Record<NavTab, { parent?: string; label: string }> = {
  home: { label: 'Home' },
  console: { label: 'Run Pipeline' },
  leads: { parent: 'Leads & Contacts', label: 'All Leads' },
  'gate-exceptions': { parent: 'Leads & Contacts', label: 'Needs Review' },
  contacts: { parent: 'Leads & Contacts', label: 'Contacts & Export' },
  'audit-trail': { label: 'Audit Trail' },
  scopes: { parent: 'Scopes', label: 'All Scopes' },
  'scope-detail': { parent: 'Scopes', label: 'Active Scope' },
  'create-scope': { parent: 'Scopes', label: 'New Scope' },
  sources: { parent: 'Sources & Rules', label: 'Lead Sources' },
  rules: { parent: 'Sources & Rules', label: 'Qualification Rules' },
  'mcp-connectors': { parent: 'Sources & Rules', label: 'MCP Connectors' },
  'ai-settings': { parent: 'Admin', label: 'AI Settings' },
  'admin-access': { parent: 'Admin', label: 'Team Access' },
  'tech-logs': { parent: 'Admin', label: 'Technical Logs & Audit' },
};

function PortalShell() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState('');

  const {
    filters,
    updateFilters,
    navigateTo,
    resetFilters,
    copyShareableLink,
    activeFilterCount,
  } = useUrlFilters();

  const [config, setConfig] = useState<DailyConfigRecord | null>(null);
  const [scopes, setScopes] = useState<HarvestScopeRecord[]>([]);
  const [rules, setRules] = useState<GateRuleRecord[]>([]);
  const [customSources, setCustomSources] = useState<CustomSourceRecord[]>([]);
  const [mcpConnectors, setMcpConnectors] = useState<McpConnectorRecord[]>([]);
  const [leads, setLeads] = useState<LeadMasterRecord[]>([]);
  const [workspaceRuns, setWorkspaceRuns] = useState<PipelineRunRecord[]>([]);
  const [activeScopeRuns, setActiveScopeRuns] = useState<PipelineRunRecord[]>([]);
  const [contacts, setContacts] = useState<LeadContactRecord[]>([]);
  const [accessGrants, setAccessGrants] = useState<AccessGrantRecord[]>([]);

  const runs = useMemo(() => {
    const merged = new Map<string, PipelineRunRecord>();
    for (const r of workspaceRuns) merged.set(r.runId, r);
    for (const r of activeScopeRuns) merged.set(r.runId, r);
    return Array.from(merged.values()).sort(
      (a, b) => (toDateSafe(b.createdAt)?.getTime() || 0) - (toDateSafe(a.createdAt)?.getTime() || 0),
    );
  }, [workspaceRuns, activeScopeRuns]);

  const [myGrant, setMyGrant] = useState<AccessGrantRecord | null>(null);
  const [grantLoaded, setGrantLoaded] = useState(false);
  const [grantRefreshTick, setGrantRefreshTick] = useState(0);
  const [toast, setToast] = useState<{ message: string; tone: 'success' | 'info' | 'error' } | null>(
    null,
  );

  const [aiHealth, setAiHealth] = useState<AiHealthStatus | null>(null);
  const [loadingAiHealth, setLoadingAiHealth] = useState(false);

  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(null);
  const [justCreatedScopeId, setJustCreatedScopeId] = useState<string>('');
  const [dossierRefreshKey, setDossierRefreshKey] = useState(0);
  const [enrichingLeadIds, setEnrichingLeadIds] = useState<Record<string, boolean>>({});
  const [bulkEnrichProgress, setBulkEnrichProgress] = useState<BulkEnrichProgress | null>(null);
  const [deletingLeadIds, setDeletingLeadIds] = useState<Record<string, boolean>>({});
  const [bulkDeleteProgress, setBulkDeleteProgress] = useState<{
    completed: number;
    total: number;
    deleted: number;
    failed: number;
    currentLeadId: string;
  } | null>(null);
  const [liveProgress, setLiveProgress] = useState<LivePipelineProgress | null>(null);
  const [backgroundJobs, setBackgroundJobs] = useState<BackgroundJobProgress[]>([]);
  const [resumingRunId, setResumingRunId] = useState<string | null>(null);
  const [dismissedResumeIds, setDismissedResumeIds] = useState<string[]>([]);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [downloadingProductDoc, setDownloadingProductDoc] = useState(false);
  const [syncingDatabases, setSyncingDatabases] = useState(false);
  const [lastSyncReport, setLastSyncReport] = useState<DatabaseSyncReport | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const batchEnrichAbortRef = useRef<AbortController | null>(null);
  const autoAttachedRunsRef = useRef<Set<string>>(new Set());
  const toastTimerRef = useRef<number | null>(null);

  const selectedLead = useMemo(
    () => (selectedLeadId ? leads.find((l) => l.leadId === selectedLeadId) || null : null),
    [leads, selectedLeadId],
  );

  const handleSelectLead = useCallback((lead: LeadMasterRecord | null) => {
    setSelectedLeadId(lead ? lead.leadId : null);
  }, []);

  const showToast = useCallback((message: string, tone: 'success' | 'info' | 'error' = 'info') => {
    setToast({ message, tone });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 4500);
  }, []);

  const handleDownloadProductDoc = useCallback(async () => {
    if (downloadingProductDoc) return;
    setDownloadingProductDoc(true);
    try {
      await apiDownloadProductDoc();
      showToast('Downloaded Jio_Vantage_Product_Feature_Document.docx', 'success');
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Failed to download Product Feature Document.',
        'error',
      );
    } finally {
      setDownloadingProductDoc(false);
    }
  }, [downloadingProductDoc, showToast]);

  const refreshAiHealth = useCallback(async (force = false) => {
    setLoadingAiHealth(true);
    try {
      const status = await apiFetchJson<AiHealthStatus>(
        `/api/ai/status${force ? '?refresh=1' : ''}`,
      );
      setAiHealth(status);
    } catch {
      // keep existing status
    } finally {
      setLoadingAiHealth(false);
    }
  }, []);

  // Auth subscription
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (!nextUser) {
        setMyGrant(null);
        setGrantLoaded(false);
        setScopes([]);
        setLeads([]);
        setWorkspaceRuns([]);
        setActiveScopeRuns([]);
        setRules([]);
        setCustomSources([]);
        setMcpConnectors([]);
        setContacts([]);
        setAccessGrants([]);
        setBackgroundJobs([]);
        autoAttachedRunsRef.current.clear();
      }
    });
    return unsub;
  }, []);

  const uid = user?.uid || '';
  const userEmailLower = normalizeEmailId(user?.email || '');

  // Subscribe live to the signed-in user's own access grant document
  useEffect(() => {
    if (!authReady || !uid || !isValidEmailAddress(userEmailLower)) {
      setMyGrant(null);
      setGrantLoaded(Boolean(authReady));
      return;
    }

    setGrantLoaded(false);
    const unsub = onSnapshot(
      doc(db, 'accessGrants', userEmailLower),
      (snap) => {
        setMyGrant(snap.exists() ? (snap.data() as AccessGrantRecord) : null);
        setGrantLoaded(true);
      },
      () => {
        setMyGrant(null);
        setGrantLoaded(true);
      },
    );

    return unsub;
  }, [authReady, uid, userEmailLower, grantRefreshTick]);

  const basePermissions = useMemo(
    () => computeEffectivePermissions(user?.email, myGrant, !grantLoaded),
    [user?.email, myGrant, grantLoaded],
  );

  const [activeUserType, setActiveUserType] = useState<UserType>('business');

  useEffect(() => {
    if (!basePermissions.hasAccess) {
      setActiveUserType('business');
      return;
    }
    const storageKey = userEmailLower ? `jv_active_user_type:${userEmailLower}` : '';
    let stored: UserType | null = null;
    if (storageKey) {
      try {
        const raw = window.localStorage.getItem(storageKey);
        if (raw === 'super_admin' || raw === 'business') {
          stored = raw;
        } else if (raw === 'tech') {
          stored = 'business';
        }
      } catch {
        // ignore storage restrictions
      }
    }
    if (stored && basePermissions.availableUserTypes.includes(stored)) {
      setActiveUserType(stored);
    } else {
      setActiveUserType(basePermissions.baseUserType);
    }
  }, [
    userEmailLower,
    basePermissions.hasAccess,
    basePermissions.baseUserType,
    basePermissions.availableUserTypes,
  ]);

  const permissions = useMemo(
    () => applyActiveUserTypeOverride(basePermissions, activeUserType),
    [basePermissions, activeUserType],
  );

  const allowedScopeIdsKey = basePermissions.allowedScopeIds.slice(0, 30).join(',');

  const refreshContacts = useCallback(
    async (visibleLeadsOverride?: LeadMasterRecord[]) => {
      if (!basePermissions.hasAccess) return;
      try {
        const list = await fetchAllContactsForWorkspace({
          isAdmin: basePermissions.isAdmin,
          allScopes: basePermissions.allScopes,
          visibleLeads: visibleLeadsOverride ?? leads,
        });
        setContacts(list);
      } catch {
        // Handled inside helper
      }
    },
    [basePermissions.hasAccess, basePermissions.isAdmin, basePermissions.allScopes, leads],
  );

  const refreshBackgroundJobs = useCallback(async (): Promise<BackgroundJobProgress[]> => {
    if (!user || !basePermissions.hasAccess) return [];
    try {
      const idToken = await user.getIdToken();
      const resp = await apiListBackgroundJobs({
        idToken,
        activePersona: permissions.userType,
      });
      if (resp.ok && Array.isArray(resp.jobs)) {
        setBackgroundJobs(resp.jobs);
        return resp.jobs;
      }
    } catch {
      // Non-fatal background poll
    }
    return [];
  }, [user, basePermissions.hasAccess, permissions.userType]);

  // Load persisted dismissed-resume IDs per user
  useEffect(() => {
    if (!uid) {
      setDismissedResumeIds([]);
      return;
    }
    try {
      const raw = window.localStorage.getItem(`jv_dismissed_resumes:${uid}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          setDismissedResumeIds(parsed.filter((id): id is string => typeof id === 'string'));
          return;
        }
      }
    } catch {
      // ignore storage errors
    }
    setDismissedResumeIds([]);
  }, [uid]);

  // Bootstrap shared workspace & subscribe to Firestore collections strictly after permission check
  // Uses basePermissions so stepping down active working role never breaks live Firestore snapshots
  useEffect(() => {
    if (!authReady || !uid || basePermissions.loading) return;

    if (!basePermissions.hasAccess) {
      setScopes([]);
      setLeads([]);
      setWorkspaceRuns([]);
      setActiveScopeRuns([]);
      setRules([]);
      setCustomSources([]);
      setMcpConnectors([]);
      setContacts([]);
      setAccessGrants([]);
      return;
    }

    let unsubs: Array<() => void> = [];
    let cancelled = false;
    const scopedIds = allowedScopeIdsKey ? allowedScopeIdsKey.split(',').filter(Boolean) : [];
    const unrestrictedScopes = basePermissions.isAdmin || basePermissions.allScopes;

    ensureInitialWorkspaceData(uid, {
      isAdmin: basePermissions.isAdmin,
      defaultScopeIdHint: scopedIds[0] || '',
    })
      .then(() => {
        if (cancelled) return;

        // 1. Personal Daily Config
        unsubs.push(
          onSnapshot(
            doc(db, 'dailyConfigs', uid),
            (snap) => {
              if (snap.exists()) setConfig(snap.data() as DailyConfigRecord);
            },
            (err) => handleFirestoreError(err, OperationType.GET, `dailyConfigs/${uid}`),
          ),
        );

        // Helper to subscribe to either unrestricted collection or merged (owned + assigned scopes)
        // so Business Users immediately see and run any new scopes they create alongside assigned scopes.
        const subscribeScopedCollection = <T,>(opts: {
          collectionName: string;
          maxDocs: number;
          includeAllSentinel?: boolean;
          onData: (items: T[]) => void;
          sortFn?: (a: T, b: T) => number;
        }) => {
          const { collectionName, maxDocs, includeAllSentinel, onData, sortFn } = opts;
          if (unrestrictedScopes) {
            unsubs.push(
              onSnapshot(
                query(collection(db, collectionName), limit(maxDocs)),
                (snap) => {
                  const list = snap.docs.map((d) => d.data() as T);
                  if (sortFn) list.sort(sortFn);
                  onData(list);
                },
                (err) => handleFirestoreError(err, OperationType.LIST, collectionName),
              ),
            );
            return;
          }

          const ownedDocs = new Map<string, T>();
          const assignedDocs = new Map<string, T>();
          const emitMerged = () => {
            const merged = new Map<string, T>(assignedDocs);
            for (const [docId, value] of ownedDocs.entries()) {
              merged.set(docId, value);
            }
            const list = Array.from(merged.values());
            if (sortFn) list.sort(sortFn);
            onData(list);
          };

          // Stream 1: Records owned by the signed-in user (e.g. newly created Business User scopes & runs)
          unsubs.push(
            onSnapshot(
              query(
                collection(db, collectionName),
                where('ownerId', '==', uid),
                limit(maxDocs),
              ),
              (snap) => {
                ownedDocs.clear();
                for (const d of snap.docs) {
                  ownedDocs.set(d.id, d.data() as T);
                }
                emitMerged();
              },
              (err) => handleFirestoreError(err, OperationType.LIST, collectionName),
            ),
          );

          // Stream 2: Shared records in assigned scopes (plus 'ALL' for workspace MCP connectors)
          const scopeFilterValues = includeAllSentinel
            ? ['ALL', ...scopedIds.slice(0, 29)]
            : scopedIds.slice(0, 30);

          if (scopeFilterValues.length > 0) {
            unsubs.push(
              onSnapshot(
                query(
                  collection(db, collectionName),
                  where('scopeId', 'in', scopeFilterValues),
                  limit(maxDocs),
                ),
                (snap) => {
                  assignedDocs.clear();
                  for (const d of snap.docs) {
                    assignedDocs.set(d.id, d.data() as T);
                  }
                  emitMerged();
                },
                (err) => handleFirestoreError(err, OperationType.LIST, collectionName),
              ),
            );
          }
        };

        // 2. Shared Harvest Scopes
        subscribeScopedCollection<HarvestScopeRecord>({
          collectionName: 'harvestScopes',
          maxDocs: unrestrictedScopes ? 200 : 50,
          sortFn: (a, b) =>
            (toDateSafe(b.createdAt)?.getTime() || 0) -
            (toDateSafe(a.createdAt)?.getTime() || 0),
          onData: setScopes,
        });

        // 3. Shared Gate Rules
        subscribeScopedCollection<GateRuleRecord>({
          collectionName: 'gateRules',
          maxDocs: unrestrictedScopes ? 1200 : 400,
          onData: setRules,
        });

        // 4. Shared Custom Sources
        subscribeScopedCollection<CustomSourceRecord>({
          collectionName: 'customSources',
          maxDocs: unrestrictedScopes ? 400 : 150,
          onData: setCustomSources,
        });

        // 4b. Shared MCP Connectors (workspace-wide 'ALL' + permitted/owned scopes)
        subscribeScopedCollection<McpConnectorRecord>({
          collectionName: 'mcpConnectors',
          maxDocs: unrestrictedScopes ? 300 : 150,
          includeAllSentinel: true,
          onData: setMcpConnectors,
        });

        // 5. Shared Lead Master
        subscribeScopedCollection<LeadMasterRecord>({
          collectionName: 'leads',
          maxDocs: unrestrictedScopes ? 5000 : 1000,
          sortFn: (a, b) =>
            (toDateSafe(b.updatedAt)?.getTime() || 0) -
            (toDateSafe(a.updatedAt)?.getTime() || 0),
          onData: setLeads,
        });

        // 6. Shared Pipeline Runs
        subscribeScopedCollection<PipelineRunRecord>({
          collectionName: 'pipelineRuns',
          maxDocs: unrestrictedScopes ? 200 : 80,
          sortFn: (a, b) =>
            (toDateSafe(b.createdAt)?.getTime() || 0) -
            (toDateSafe(a.createdAt)?.getTime() || 0),
          onData: setWorkspaceRuns,
        });

        // 7. Admin Access Grants directory (Admins only)
        if (basePermissions.isAdmin) {
          unsubs.push(
            onSnapshot(
              query(collection(db, 'accessGrants'), limit(200)),
              (snap) => {
                setAccessGrants(snap.docs.map((d) => d.data() as AccessGrantRecord));
              },
              (err) => handleFirestoreError(err, OperationType.LIST, 'accessGrants'),
            ),
          );
        } else {
          setAccessGrants([]);
        }

        refreshAiHealth(false);
      })
      .catch((err) => {
        console.error('Workspace bootstrap failed:', err);
      });

    return () => {
      cancelled = true;
      unsubs.forEach((u) => u());
    };
  }, [
    authReady,
    uid,
    basePermissions.loading,
    basePermissions.hasAccess,
    basePermissions.isAdmin,
    basePermissions.allScopes,
    allowedScopeIdsKey,
    refreshAiHealth,
  ]);

  // On workspace load/reconnect, attach to any background server jobs and flush unsynced deltas
  useEffect(() => {
    if (
      !authReady ||
      !uid ||
      !basePermissions.hasAccess ||
      !grantLoaded ||
      scopes.length === 0
    ) {
      return;
    }

    let cancelled = false;
    refreshBackgroundJobs().then((jobs) => {
      if (cancelled || jobs.length === 0) return;

      for (const job of jobs) {
        if (!job.running && job.unsyncedDeltasCount > 0 && !autoAttachedRunsRef.current.has(job.runId)) {
          autoAttachedRunsRef.current.add(job.runId);
          syncFinishedBackgroundJob({
            ownerId: uid,
            job,
            onDeltasSynced: () => refreshContacts(),
          })
            .finally(() => {
              if (!cancelled) {
                refreshContacts();
                refreshBackgroundJobs();
              }
            });
        }
      }

      const activePipelineJob = jobs.find((j) => j.running && j.jobType === 'pipeline');
      if (
        activePipelineJob &&
        !liveProgress?.running &&
        !autoAttachedRunsRef.current.has(activePipelineJob.runId)
      ) {
        autoAttachedRunsRef.current.add(activePipelineJob.runId);
        const controller = new AbortController();
        abortRef.current = controller;
        attachToBackgroundJob({
          ownerId: uid,
          job: activePipelineJob,
          signal: controller.signal,
          onProgress: (p) => setLiveProgress(p),
          onDeltasSynced: () => refreshContacts(),
        }).finally(() => {
          abortRef.current = null;
          if (!cancelled) {
            refreshContacts();
            refreshBackgroundJobs();
          }
        });
      }

      const activeBatchJob = jobs.find((j) => j.running && j.jobType === 'enrich_pending_batch');
      if (
        activeBatchJob &&
        !bulkEnrichProgress &&
        !autoAttachedRunsRef.current.has(activeBatchJob.runId)
      ) {
        autoAttachedRunsRef.current.add(activeBatchJob.runId);
        const controller = new AbortController();
        batchEnrichAbortRef.current = controller;
        attachToBatchEnrichJob({
          ownerId: uid,
          job: activeBatchJob,
          signal: controller.signal,
          onProgress: (st) => setBulkEnrichProgress(st),
          onDeltasSynced: () => refreshContacts(),
        })
          .then((summary) => {
            if (!cancelled) {
              setDossierRefreshKey((k) => k + 1);
              showToast(
                summary.aborted
                  ? `Paused batch enrichment at checkpoint (${summary.succeeded} enriched).`
                  : `Background enrichment finished: ${summary.succeeded} enriched.`,
                summary.aborted ? 'info' : 'success',
              );
            }
          })
          .finally(() => {
            batchEnrichAbortRef.current = null;
            setBulkEnrichProgress(null);
            if (!cancelled) {
              refreshContacts();
              refreshBackgroundJobs();
            }
          });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [
    authReady,
    uid,
    basePermissions.hasAccess,
    grantLoaded,
    scopes.length,
    liveProgress?.running,
    bulkEnrichProgress,
    refreshBackgroundJobs,
    refreshContacts,
    showToast,
  ]);

  // Keep contacts synced for both unrestricted and scoped team members
  const leadsWithContactsKey = useMemo(
    () =>
      leads
        .filter((l) => l.contactsCount > 0)
        .map((l) => `${l.leadId}:${l.contactsCount}`)
        .join('|'),
    [leads],
  );

  useEffect(() => {
    if (!permissions.hasAccess) return;
    fetchAllContactsForWorkspace({
      isAdmin: permissions.isAdmin,
      allScopes: permissions.allScopes,
      visibleLeads: leads,
    })
      .then((list) => setContacts(list))
      .catch(() => {
        // Handled inside helper
      });
  }, [permissions.hasAccess, permissions.isAdmin, permissions.allScopes, leadsWithContactsKey]);

  const ownedScopeIds = useMemo(
    () => new Set(scopes.filter((s) => s.ownerId === uid).map((s) => s.scopeId)),
    [scopes, uid],
  );

  const canAdminForScope = useCallback(
    (scopeId?: string) => canAdminScope(permissions, scopeId, ownedScopeIds),
    [permissions, ownedScopeIds],
  );

  const canRunForScope = useCallback(
    (scopeId?: string) => canRunScopeForUser(permissions, scopeId, ownedScopeIds),
    [permissions, ownedScopeIds],
  );

  const canViewScope = useCallback(
    (scopeId?: string) => {
      if (!permissions.hasAccess) return false;
      if (permissions.isAdmin || permissions.allScopes) return true;
      if (scopeId && ownedScopeIds.has(scopeId)) return true;
      return Boolean(scopeId && permissions.allowedScopeIds.includes(scopeId));
    },
    [permissions, ownedScopeIds],
  );

  const accessibleScopes = useMemo(
    () => scopes.filter((s) => canViewScope(s.scopeId)),
    [scopes, canViewScope],
  );

  const canRunAnyScope = permissions.canRun || ownedScopeIds.size > 0;
  const canAdminAnyScope = permissions.isScopeAdmin || ownedScopeIds.size > 0;

  const canDeleteLead = useCallback(
    (lead?: LeadMasterRecord | null) => {
      if (!lead || !uid) return false;
      return canAdminForScope(lead.scopeId) || lead.ownerId === uid;
    },
    [canAdminForScope, uid],
  );

  const executePipeline = useCallback(
    async (params: {
      scope: HarvestScopeRecord;
      triggerMode: RunTriggerMode;
      overrideSourceIds?: string[];
      manualInput?: string;
      forceEnrichAll?: boolean;
      stageMode?: PipelineStageMode;
      targetLeadIds?: string[];
      skipAlreadyEnriched?: boolean;
      uploadedCandidates?: DiscoveredCandidate[];
      reprocessCompleted?: boolean;
      importOnly?: boolean;
      useApplicableMcpConnectors?: boolean;
      overrideRules?: GateRuleRecord[];
      overrideCustomSources?: CustomSourceRecord[];
    }) => {
      if (!uid) return;
      if (bulkDeleteProgress) {
        showToast('Wait for bulk lead deletion to finish before launching Re-Audit & Enrich.', 'info');
        return;
      }
      if (bulkEnrichProgress) {
        showToast('Batch enrichment is running — pause or wait for completion before launching another job.', 'info');
        return;
      }
      if (liveProgress?.running) {
        let stillRunning = true;
        if (liveProgress.runId && user) {
          try {
            const idToken = await user.getIdToken();
            const snap = await apiFetchBackgroundJob({
              runId: liveProgress.runId,
              idToken,
              activePersona: permissions.userType,
            });
            stillRunning = Boolean(snap?.job?.running);
            if (!stillRunning && snap?.job) {
              setLiveProgress(jobProgressToLiveProgress(snap.job));
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (/404|not found/i.test(msg)) {
              stillRunning = false;
              setLiveProgress((prev) =>
                prev
                  ? {
                      ...prev,
                      running: false,
                      status: 'aborted',
                      phaseLabel: 'Background Job Closed',
                    }
                  : null,
              );
            }
          }
        }
        if (stillRunning) {
          navigateTo('console', { scopeId: liveProgress.scopeId || params.scope.scopeId });
          showToast(
            `A background job is currently running (${liveProgress.scopeName || 'Active Scope'}). Pause it or wait for completion first.`,
            'info',
          );
          return;
        }
      }
      const allowedToRunThisScope =
        canRunForScope(params.scope.scopeId) ||
        (permissions.hasAccess && params.scope.ownerId === uid);
      if (!allowedToRunThisScope) {
        showToast('Your account has view-only access for this scope. Ask an admin for Run rights or create your own scope.', 'error');
        return;
      }

      const effectiveConfig: DailyConfigRecord = config || {
        configId: uid,
        ownerId: uid,
        activeScopeId: params.scope.scopeId,
        aiMode: params.scope.aiMode || 'lite_hybrid',
        defaultSystemModel: 'gemini-3.5-flash-lite',
        fallbackEnabled: false,
        fallbackProvider: 'gemini',
        fallbackModel: 'gemini-4-hydrogen',
        defaultMaxLeadsPerSource: Math.max(100, params.scope.maxLeadsPerRun || 100),
        defaultConcurrency: params.scope.concurrency || 5,
        enableSearchGrounding: params.scope.enableSearchGrounding ?? true,
        autoEnrichTier1And2: params.scope.autoEnrichTier1And2 ?? true,
      };

      const controller = new AbortController();
      abortRef.current = controller;

      updateDailyConfig(uid, { activeScopeId: params.scope.scopeId }).catch(() => {});
      navigateTo('console', { scopeId: params.scope.scopeId });

      const stateRulesForScope = rules.filter(
        (r) => r.scopeId === params.scope.scopeId && r.enabled && !r.isDeleted,
      );
      const activeRulesForScope =
        stateRulesForScope.length > 0
          ? stateRulesForScope
          : (params.overrideRules || []).filter(
              (r) => r.scopeId === params.scope.scopeId && r.enabled && !r.isDeleted,
            );

      const effectiveCustomSources = (() => {
        if (!params.overrideCustomSources?.length) return customSources;
        const map = new Map<string, CustomSourceRecord>();
        for (const s of customSources) map.set(s.sourceId, s);
        for (const s of params.overrideCustomSources) map.set(s.sourceId, s);
        return Array.from(map.values());
      })();

      const scopeLeads = leads.filter((l) => l.scopeId === params.scope.scopeId);
      const existingDomains = scopeLeads.map((l) => l.domain).filter(Boolean);

      try {
        await runHarvestPipeline({
          ownerId: uid,
          scope: params.scope,
          allScopes: accessibleScopes,
          config: effectiveConfig,
          activeRules: activeRulesForScope,
          customSources: effectiveCustomSources,
          mcpConnectors,
          triggerMode: params.triggerMode,
          stageMode: params.stageMode,
          overrideSourceIds: params.overrideSourceIds,
          existingDomains,
          existingScopeLeads: scopeLeads,
          targetLeadIds: params.targetLeadIds,
          uploadedCandidates: params.uploadedCandidates,
          reprocessCompleted: params.reprocessCompleted,
          skipAlreadyEnriched: params.skipAlreadyEnriched,
          importOnly: params.importOnly,
          useApplicableMcpConnectors: params.useApplicableMcpConnectors ?? true,
          manualInput: params.manualInput,
          forceEnrichAll: params.forceEnrichAll,
          signal: controller.signal,
          onProgress: (p) => setLiveProgress(p),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Lead search encountered an error.';
        showToast(msg, 'error');
      } finally {
        abortRef.current = null;
        refreshContacts();
        refreshBackgroundJobs();
      }
    },
    [
      uid,
      user,
      config,
      liveProgress?.running,
      liveProgress?.runId,
      liveProgress?.scopeId,
      liveProgress?.scopeName,
      bulkDeleteProgress,
      bulkEnrichProgress,
      permissions.userType,
      canRunForScope,
      permissions.hasAccess,
      accessibleScopes,
      rules,
      customSources,
      mcpConnectors,
      leads,
      navigateTo,
      refreshContacts,
      refreshBackgroundJobs,
      showToast,
    ],
  );

  const handleDismissResumableRun = useCallback(
    async (runId: string) => {
      if (!runId || !uid) return;
      setDismissedResumeIds((prev) => {
        const next = prev.includes(runId) ? prev : [runId, ...prev].slice(0, 60);
        try {
          window.localStorage.setItem(`jv_dismissed_resumes:${uid}`, JSON.stringify(next));
        } catch {
          // ignore storage errors
        }
        return next;
      });
      if (user) {
        try {
          const idToken = await user.getIdToken();
          await apiDismissBackgroundJob({
            runId,
            idToken,
            activePersona: permissions.userType,
          });
        } catch {
          // Ignore 404 for Firestore-only records
        }
      }
      refreshBackgroundJobs();
      showToast('Dismissed saved checkpoint.', 'info');
    },
    [uid, user, permissions.userType, refreshBackgroundJobs, showToast],
  );

  const handleResumePipelineRun = useCallback(
    async (info: ResumablePipelineRunInfo) => {
      if (!uid) return;
      if (liveProgress?.running) {
        navigateTo('console', { scopeId: liveProgress.scopeId });
        showToast('Another pipeline run is already active. Showing live progress.', 'info');
        return;
      }
      const targetScope = scopes.find((s) => s.scopeId === info.scopeId);
      if (!targetScope) {
        showToast('Target scope not found for this checkpoint.', 'error');
        return;
      }
      const allowedToRunThisScope =
        canRunForScope(targetScope.scopeId) ||
        (permissions.hasAccess && targetScope.ownerId === uid);
      if (!allowedToRunThisScope) {
        showToast('Run rights are required to resume this scope.', 'error');
        return;
      }

      const effectiveConfig: DailyConfigRecord = config || {
        configId: uid,
        ownerId: uid,
        activeScopeId: targetScope.scopeId,
        aiMode: targetScope.aiMode || 'lite_hybrid',
        defaultSystemModel: 'gemini-3.5-flash-lite',
        fallbackEnabled: false,
        fallbackProvider: 'gemini',
        fallbackModel: 'gemini-4-hydrogen',
        defaultMaxLeadsPerSource: Math.max(100, targetScope.maxLeadsPerRun || 100),
        defaultConcurrency: targetScope.concurrency || 5,
        enableSearchGrounding: targetScope.enableSearchGrounding ?? true,
        autoEnrichTier1And2: targetScope.autoEnrichTier1And2 ?? true,
      };

      const controller = new AbortController();
      abortRef.current = controller;
      setResumingRunId(info.runId);
      updateDailyConfig(uid, { activeScopeId: targetScope.scopeId }).catch(() => {});
      navigateTo('console', { scopeId: targetScope.scopeId });

      const activeRulesForScope = rules.filter(
        (r) => r.scopeId === targetScope.scopeId && r.enabled && !r.isDeleted,
      );
      const scopeLeads = leads.filter((l) => l.scopeId === targetScope.scopeId);

      try {
        await resumeHarvestPipeline({
          ownerId: uid,
          runId: info.runId,
          scope: targetScope,
          allScopes: accessibleScopes,
          config: effectiveConfig,
          activeRules: activeRulesForScope,
          customSources,
          mcpConnectors,
          existingScopeLeads: scopeLeads,
          stageMode: info.stageMode,
          triggerMode: info.triggerMode,
          signal: controller.signal,
          onProgress: (p) => setLiveProgress(p),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Could not resume checkpoint.';
        showToast(msg, 'error');
      } finally {
        abortRef.current = null;
        setResumingRunId(null);
        refreshContacts();
        refreshBackgroundJobs();
      }
    },
    [
      uid,
      liveProgress?.running,
      liveProgress?.scopeId,
      scopes,
      canRunForScope,
      permissions.hasAccess,
      config,
      rules,
      leads,
      accessibleScopes,
      customSources,
      mcpConnectors,
      navigateTo,
      refreshContacts,
      refreshBackgroundJobs,
      showToast,
    ],
  );

  const handleEnrichLeadDirect = useCallback(
    async (lead: LeadMasterRecord) => {
      if (!uid) return;
      if (!canRunForScope(lead.scopeId)) {
        showToast('Your account has view-only access for this scope. Ask an admin for Run rights.', 'error');
        return;
      }
      const isQualified =
        lead.qualificationTier === 'TIER_1_CLEAN' ||
        lead.qualificationTier === 'TIER_2_OVERCAP';
      if (!isQualified) {
        showToast('Enrichment is only available for qualified leads.', 'info');
        return;
      }
      if (enrichingLeadIds[lead.leadId]) return;

      setEnrichingLeadIds((prev) => ({ ...prev, [lead.leadId]: true }));
      try {
        const targetScope = scopes.find((s) => s.scopeId === lead.scopeId) || null;
        const activeRulesForScope = rules.filter(
          (r) => r.scopeId === lead.scopeId && r.enabled && !r.isDeleted,
        );
        const result = await enrichSingleLeadDirect({
          ownerId: uid,
          lead,
          scope: targetScope,
          config,
          activeRules: activeRulesForScope,
          mcpConnectors,
        });
        setDossierRefreshKey((k) => k + 1);
        await refreshContacts();
        const details: string[] = [];
        if (result.contacts.length > 0) details.push(`${result.contacts.length} contact(s)`);
        if (result.companyPhones.length > 0) details.push(`${result.companyPhones.length} phone(s)`);
        if (result.annualTurnover && result.annualTurnover !== 'Unverified') {
          details.push(`turnover ${result.annualTurnover}`);
        }
        showToast(
          `Enriched ${lead.companyName}${details.length > 0 ? ` (${details.join(', ')})` : ''} from ${result.forumSources.length || 1} source(s).`,
          'success',
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Enrichment failed.';
        showToast(`Could not enrich ${lead.companyName}: ${msg}`, 'error');
      } finally {
        setEnrichingLeadIds((prev) => {
          const next = { ...prev };
          delete next[lead.leadId];
          return next;
        });
      }
    },
    [uid, canRunForScope, enrichingLeadIds, scopes, rules, config, mcpConnectors, refreshContacts, showToast],
  );

  const handleEnrichPendingLeads = useCallback(
    async (pendingLeads: LeadMasterRecord[]) => {
      if (!uid || pendingLeads.length === 0 || bulkEnrichProgress) return;
      if (!canRunForScope(pendingLeads[0]?.scopeId)) {
        showToast('Your account has view-only access for this scope. Ask an admin for Run rights.', 'error');
        return;
      }

      const qualifiedPending = pendingLeads.filter(
        (l) =>
          (l.qualificationTier === 'TIER_1_CLEAN' ||
            l.qualificationTier === 'TIER_2_OVERCAP') &&
          l.pipelineStatus !== 'ENRICHED',
      );
      if (qualifiedPending.length === 0) {
        showToast('No qualified leads are pending enrichment.', 'info');
        return;
      }

      const targetScope = scopes.find((s) => s.scopeId === qualifiedPending[0].scopeId) || null;
      const activeRulesForScope = rules.filter(
        (r) => r.scopeId === qualifiedPending[0].scopeId && r.enabled && !r.isDeleted,
      );

      const controller = new AbortController();
      batchEnrichAbortRef.current = controller;

      setBulkEnrichProgress({
        completed: 0,
        total: qualifiedPending.length,
        succeeded: 0,
        failed: 0,
        currentDomain: qualifiedPending[0].domain,
      });

      try {
        const summary = await enrichPendingLeadsBatch({
          ownerId: uid,
          leads: qualifiedPending,
          scope: targetScope,
          config,
          activeRules: activeRulesForScope,
          mcpConnectors,
          signal: controller.signal,
          onProgress: (status) => setBulkEnrichProgress(status),
          onDeltasSynced: () => refreshContacts(),
        });
        setDossierRefreshKey((k) => k + 1);
        await refreshContacts();
        if (summary.aborted) {
          showToast(
            `Batch enrichment paused at ${summary.succeeded}/${qualifiedPending.length} enriched — resume anytime.`,
            'info',
          );
        } else {
          showToast(
            `Qualified lead enrichment finished: ${summary.succeeded} enriched${summary.failed > 0 ? `, ${summary.failed} still pending` : ''}.`,
            summary.succeeded > 0 ? 'success' : 'error',
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Batch enrichment failed.';
        showToast(msg, 'error');
      } finally {
        batchEnrichAbortRef.current = null;
        setBulkEnrichProgress(null);
        refreshBackgroundJobs();
      }
    },
    [
      uid,
      bulkEnrichProgress,
      canRunForScope,
      scopes,
      rules,
      config,
      mcpConnectors,
      refreshContacts,
      refreshBackgroundJobs,
      showToast,
    ],
  );

  const handleStopBatchEnrich = useCallback(() => {
    batchEnrichAbortRef.current?.abort();
    showToast('Pausing batch enrichment cleanly at checkpoint...', 'info');
  }, [showToast]);

  const handleResumeBatchEnrich = useCallback(
    async (job: BackgroundJobProgress) => {
      if (!uid || bulkEnrichProgress) return;
      if (!canRunForScope(job.scopeId)) {
        showToast('Run rights are required to resume enrichment for this scope.', 'error');
        return;
      }

      const targetScope = scopes.find((s) => s.scopeId === job.scopeId) || null;
      const activeRulesForScope = rules.filter(
        (r) => r.scopeId === job.scopeId && r.enabled && !r.isDeleted,
      );
      const fallbackLeads = leads.filter((l) => l.scopeId === job.scopeId);

      const controller = new AbortController();
      batchEnrichAbortRef.current = controller;
      setBulkEnrichProgress({
        runId: job.runId,
        completed: job.processedCandidates,
        total: job.totalCandidates,
        succeeded: job.enrichedCount,
        failed: job.failedCount,
        currentDomain: job.currentDomain || job.scopeName,
      });

      try {
        const summary = await resumeBatchEnrichJob({
          ownerId: uid,
          runId: job.runId,
          fallbackLeads,
          scope: targetScope,
          config,
          activeRules: activeRulesForScope,
          mcpConnectors,
          signal: controller.signal,
          onProgress: (st) => setBulkEnrichProgress(st),
          onDeltasSynced: () => refreshContacts(),
        });
        setDossierRefreshKey((k) => k + 1);
        await refreshContacts();
        if (summary.aborted) {
          showToast(
            `Batch enrichment paused at checkpoint (${summary.succeeded} enriched).`,
            'info',
          );
        } else {
          showToast(
            `Resumed batch enrichment finished: ${summary.succeeded} enriched${summary.failed > 0 ? `, ${summary.failed} pending` : ''}.`,
            'success',
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Could not resume batch enrichment.';
        showToast(msg, 'error');
      } finally {
        batchEnrichAbortRef.current = null;
        setBulkEnrichProgress(null);
        refreshBackgroundJobs();
      }
    },
    [
      uid,
      bulkEnrichProgress,
      canRunForScope,
      scopes,
      rules,
      leads,
      config,
      mcpConnectors,
      refreshContacts,
      refreshBackgroundJobs,
      showToast,
    ],
  );

  const handleDeleteLead = useCallback(
    async (lead: LeadMasterRecord) => {
      if (!canDeleteLead(lead)) {
        showToast('Scope Admin or lead owner access is required to delete this lead.', 'error');
        return;
      }
      if (deletingLeadIds[lead.leadId]) return;
      setDeletingLeadIds((prev) => ({ ...prev, [lead.leadId]: true }));
      try {
        await deleteLeadRecord(lead.leadId);
        if (selectedLeadId === lead.leadId) {
          setSelectedLeadId(null);
        }
        await refreshContacts();
        showToast(`Deleted ${lead.companyName}.`, 'info');
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : 'Could not delete lead.',
          'error',
        );
        throw err;
      } finally {
        setDeletingLeadIds((prev) => {
          const next = { ...prev };
          delete next[lead.leadId];
          return next;
        });
      }
    },
    [canDeleteLead, deletingLeadIds, selectedLeadId, refreshContacts, showToast],
  );

  const handleDeleteLeadsBulk = useCallback(
    async (leadsToDelete: LeadMasterRecord[], label?: string) => {
      if (bulkDeleteProgress || leadsToDelete.length === 0) return;
      const deletable = leadsToDelete.filter((l) => canDeleteLead(l));
      if (deletable.length === 0) {
        showToast('You do not have delete permission for the selected leads.', 'error');
        return;
      }
      const ids = deletable.map((l) => l.leadId);
      setBulkDeleteProgress({
        completed: 0,
        total: ids.length,
        deleted: 0,
        failed: 0,
        currentLeadId: ids[0],
      });
      try {
        const res = await deleteLeadRecordsBulk(ids, (prog) => setBulkDeleteProgress(prog));
        if (selectedLeadId && res.deletedIds.includes(selectedLeadId)) {
          setSelectedLeadId(null);
        }
        await refreshContacts();
        const suffix = label ? ` from ${label}` : '';
        if (res.failedIds.length > 0) {
          showToast(
            `Deleted ${res.deletedIds.length} lead(s)${suffix}; ${res.failedIds.length} could not be deleted.`,
            res.deletedIds.length > 0 ? 'info' : 'error',
          );
        } else {
          showToast(
            `Deleted ${res.deletedIds.length} lead${res.deletedIds.length === 1 ? '' : 's'}${suffix}.`,
            'success',
          );
        }
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : 'Bulk lead deletion failed.',
          'error',
        );
      } finally {
        setBulkDeleteProgress(null);
      }
    },
    [bulkDeleteProgress, canDeleteLead, selectedLeadId, refreshContacts, showToast],
  );

  const handleReAuditAndEnrichScope = useCallback(
    (
      scope: HarvestScopeRecord,
      options: { skipAlreadyEnriched: boolean; targetLeadIds?: string[]; label?: string },
    ) => {
      executePipeline({
        scope,
        triggerMode: 'stage_run',
        stageMode: 'from_stage_3_to_4',
        reprocessCompleted: true,
        skipAlreadyEnriched: options.skipAlreadyEnriched,
        targetLeadIds: options.targetLeadIds,
        useApplicableMcpConnectors: true,
      });
    },
    [executePipeline],
  );

  const handleReAuditAndEnrichLeads = useCallback(
    (
      leadsToProcess: LeadMasterRecord[],
      options?: {
        stageMode?: 'from_stage_3_to_4' | 'stage_4_enrich';
        skipAlreadyEnriched?: boolean;
        forceEnrichAll?: boolean;
        label?: string;
      },
    ) => {
      if (leadsToProcess.length === 0) {
        showToast('No matching leads available to re-audit and enrich.', 'info');
        return;
      }

      const resolvedActiveScopeId =
        filters.scopeId || config?.activeScopeId || accessibleScopes[0]?.scopeId || '';
      const activeScopeLead = resolvedActiveScopeId
        ? leadsToProcess.find((l) => l.scopeId === resolvedActiveScopeId)
        : undefined;
      const scopeMap = new Map(scopes.map((s) => [s.scopeId, s]));
      const preferredLead =
        (activeScopeLead && scopeMap.has(activeScopeLead.scopeId) ? activeScopeLead : undefined) ||
        leadsToProcess.find((l) => scopeMap.has(l.scopeId));
      const targetScope =
        (preferredLead ? scopeMap.get(preferredLead.scopeId) : undefined) ||
        (resolvedActiveScopeId ? scopeMap.get(resolvedActiveScopeId) : undefined) ||
        null;

      if (!targetScope) {
        showToast('No active scope found for the selected leads.', 'error');
        return;
      }

      const sameScopeIds = leadsToProcess
        .filter((l) => l.scopeId === targetScope.scopeId)
        .map((l) => l.leadId);
      if (sameScopeIds.length === 0) {
        showToast(`No leads belong to scope "${targetScope.name}".`, 'error');
        return;
      }

      if (sameScopeIds.length < leadsToProcess.length) {
        showToast(
          `Running on ${sameScopeIds.length} lead(s) in "${targetScope.name}" (multi-scope batches run one scope at a time).`,
          'info',
        );
      }

      executePipeline({
        scope: targetScope,
        triggerMode: 'stage_run',
        stageMode: options?.stageMode || 'from_stage_3_to_4',
        reprocessCompleted: true,
        skipAlreadyEnriched: options?.skipAlreadyEnriched ?? false,
        forceEnrichAll: options?.forceEnrichAll,
        targetLeadIds: sameScopeIds,
        useApplicableMcpConnectors: true,
      });
    },
    [scopes, accessibleScopes, filters.scopeId, config?.activeScopeId, executePipeline, showToast],
  );

  const handleApplyScopeRemarksPlan = useCallback(
    async (scopeId: string, plan: ScopeImprovementPlan) => {
      if (!uid || !canAdminForScope(scopeId)) {
        showToast('Scope Admin or Global Admin rights are required to modify this scope.', 'error');
        return;
      }
      const targetScope = scopes.find((s) => s.scopeId === scopeId);
      if (!targetScope) return;

      const u = plan.scopeFieldUpdates || {};
      const scopePatch: Partial<HarvestScopeRecord> = {};
      if (u.description !== undefined) scopePatch.description = u.description;
      if (u.targetDomain !== undefined) scopePatch.targetDomain = u.targetDomain;
      if (u.evaluatorPromptContext !== undefined) {
        scopePatch.evaluatorPromptContext = u.evaluatorPromptContext;
      }
      if (u.targetAudiences !== undefined) scopePatch.targetAudiences = u.targetAudiences;
      if (u.dailyEmailTarget !== undefined) scopePatch.dailyEmailTarget = u.dailyEmailTarget;
      if (u.status !== undefined) scopePatch.status = u.status;
      if (u.maxLeadsPerRun !== undefined) scopePatch.maxLeadsPerRun = u.maxLeadsPerRun;
      if (u.concurrency !== undefined) scopePatch.concurrency = u.concurrency;
      if (u.autoEnrichTier1And2 !== undefined) {
        scopePatch.autoEnrichTier1And2 = u.autoEnrichTier1And2;
      }
      if (u.enableSearchGrounding !== undefined) {
        scopePatch.enableSearchGrounding = u.enableSearchGrounding;
      }
      if (u.enabledSources !== undefined) scopePatch.enabledSources = u.enabledSources;

      if (Object.keys(scopePatch).length > 0) {
        await updateHarvestScope(scopeId, scopePatch);
      }

      const scopedCustom = customSources.filter((cs) => cs.scopeId === scopeId);
      const removeKeys = new Set(
        (plan.customSourceUrlsToRemove || [])
          .map((r) => normalizeSourceUrlKey(r.endpointUrl))
          .filter(Boolean),
      );
      const removeNames = new Set(
        (plan.customSourceUrlsToRemove || [])
          .map((r) => String(r.name || '').trim().toLowerCase())
          .filter(Boolean),
      );
      const removedSourceIds = new Set<string>();
      for (const cs of scopedCustom) {
        const key = normalizeSourceUrlKey(cs.endpointUrl);
        const csName = String(cs.name || '').trim().toLowerCase();
        if ((key && removeKeys.has(key)) || (csName && removeNames.has(csName))) {
          await deleteCustomSource(cs.sourceId);
          removedSourceIds.add(cs.sourceId);
        }
      }

      const existingUrlKeys = new Set(
        scopedCustom
          .filter((cs) => !removedSourceIds.has(cs.sourceId))
          .map((cs) => normalizeSourceUrlKey(cs.endpointUrl))
          .filter(Boolean),
      );
      let addedSourcesCount = 0;
      for (const s of plan.customSourcesToAdd || []) {
        const key = normalizeSourceUrlKey(s.endpointUrl);
        if (!key || existingUrlKeys.has(key)) continue;
        existingUrlKeys.add(key);
        await saveCustomSource(uid, {
          scopeId,
          name: s.name,
          accessPattern: s.accessPattern || 'SSR_HTML',
          endpointUrl: s.endpointUrl,
          enabled: true,
          jsonArrayPath: '',
          jsonWebsiteField: 'website',
          jsonNameField: 'name',
          jsonCityField: 'city',
          cssLinkSelector: '',
          manualListText: '',
        });
        addedSourcesCount += 1;
      }

      const scopedRules = rules.filter((r) => r.scopeId === scopeId && !r.isDeleted);
      const updatesByRuleId = new Map<string, (typeof plan.rulesToUpdate)[number]>();
      for (const ru of plan.rulesToUpdate || []) {
        const matched = findMatchingRuleForUpdate(scopedRules, ru);
        if (matched && !updatesByRuleId.has(matched.ruleId)) {
          updatesByRuleId.set(matched.ruleId, ru);
        }
      }
      for (const existingRule of scopedRules) {
        const upd = updatesByRuleId.get(existingRule.ruleId);
        if (!upd) continue;
        await saveGateRule(uid, {
          ...existingRule,
          scopeId,
          category: upd.newCategory ?? existingRule.category,
          name: upd.name ?? existingRule.name,
          description: upd.description ?? existingRule.description,
          enabled: upd.enabled ?? existingRule.enabled,
        });
      }

      const usedCodes = new Set(
        scopedRules.map((r) => String(r.code || '').trim().toUpperCase()).filter(Boolean),
      );
      let nextSortOrder =
        scopedRules.reduce((max, r) => Math.max(max, r.sortOrder || 0), 0) + 10;
      let addedRulesCount = 0;
      for (const nr of plan.rulesToAdd || []) {
        const allocatedCode = allocateUniqueRuleCode(nr.category, nr.code, usedCodes);
        await saveGateRule(uid, {
          scopeId,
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
        nextSortOrder += 10;
        addedRulesCount += 1;
      }

      const details: string[] = [];
      if (addedSourcesCount > 0) details.push(`+${addedSourcesCount} source(s)`);
      if (removedSourceIds.size > 0) details.push(`-${removedSourceIds.size} broken source(s)`);
      if (addedRulesCount > 0) details.push(`+${addedRulesCount} rule(s)`);
      if (updatesByRuleId.size > 0) details.push(`${updatesByRuleId.size} gate(s) updated`);
      showToast(
        details.length > 0
          ? `Scope "${targetScope.name}" updated (${details.join(', ')}).`
          : `Scope "${targetScope.name}" updated from your business remarks.`,
        'success',
      );
    },
    [uid, canAdminForScope, scopes, customSources, rules, showToast],
  );

  const handleRunMcpToolOnLead = useCallback(
    async (params: {
      lead: LeadMasterRecord;
      connector: McpConnectorRecord;
      toolName: string;
      toolSchema?: Record<string, unknown>;
      customArgs?: Record<string, unknown>;
      applySuggestedStage?: boolean;
    }): Promise<McpExecuteResponse> => {
      if (!uid) {
        throw new Error('Sign in required.');
      }
      const token = getMcpConnectorToken(params.connector.connectorId);
      const extraHeaders: Record<string, string> = {};
      if (token && params.connector.authType !== 'none') {
        extraHeaders['X-MCP-Auth-Token'] = token;
      }
      const res = await apiFetchJson<McpExecuteResponse>('/api/mcp/execute', {
        method: 'POST',
        extraHeaders,
        body: {
          endpointUrl: params.connector.endpointUrl,
          authType: params.connector.authType,
          authHeaderName: params.connector.authHeaderName,
          toolName: params.toolName,
          toolSchema: params.toolSchema,
          customArgs: params.customArgs,
          lead: {
            leadId: params.lead.leadId,
            companyName: params.lead.companyName,
            domain: params.lead.domain,
            city: params.lead.city,
            country: params.lead.country,
            primaryEmail: params.lead.primaryEmail || '',
            primaryPhone: params.lead.primaryPhone || '',
            lifecycleStage: params.lead.lifecycleStage || 'NEW',
            icpSegment: params.lead.icpSegment || '',
            summary: params.lead.summary || '',
          },
        },
      });
      await applyMcpExecutionToLead({
        ownerId: uid,
        lead: params.lead,
        connector: params.connector,
        result: res,
        applySuggestedStage: params.applySuggestedStage,
      });
      setDossierRefreshKey((k) => k + 1);
      await refreshContacts();
      showToast(
        res.ok
          ? `${params.connector.name} (${params.toolName}) completed on ${params.lead.companyName}.`
          : `${params.connector.name}: ${res.summary}`,
        res.ok ? 'success' : 'error',
      );
      return res;
    },
    [uid, refreshContacts, showToast],
  );

  const activeScope = useMemo(
    () =>
      accessibleScopes.find((s) => s.scopeId === filters.scopeId) ||
      accessibleScopes.find((s) => s.scopeId === config?.activeScopeId) ||
      accessibleScopes[0] ||
      null,
    [accessibleScopes, filters.scopeId, config?.activeScopeId],
  );
  const activeScopeId = activeScope?.scopeId || '';

  // Dedicated real-time stream for the active scope's pipeline runs so switching to any scope
  // always loads its full run history (never truncated by the global 80-run workspace cap).
  useEffect(() => {
    if (!authReady || !uid || !basePermissions.hasAccess || !activeScopeId) {
      setActiveScopeRuns([]);
      return;
    }

    const scopeInAssigned =
      basePermissions.allScopes ||
      basePermissions.isAdmin ||
      basePermissions.allowedScopeIds.includes(activeScopeId);

    const activeScopeRunQuery = scopeInAssigned
      ? query(
          collection(db, 'pipelineRuns'),
          where('scopeId', '==', activeScopeId),
          limit(60),
        )
      : query(
          collection(db, 'pipelineRuns'),
          where('scopeId', '==', activeScopeId),
          where('ownerId', '==', uid),
          limit(60),
        );

    const unsub = onSnapshot(
      activeScopeRunQuery,
      (snap) => {
        const list = snap.docs
          .map((d) => d.data() as PipelineRunRecord)
          .sort(
            (a, b) =>
              (toDateSafe(b.createdAt)?.getTime() || 0) -
              (toDateSafe(a.createdAt)?.getTime() || 0),
          );
        setActiveScopeRuns(list);
      },
      (err) => {
        console.warn('Active scope pipelineRuns subscription warning:', err);
      },
    );

    return () => unsub();
  }, [
    authReady,
    uid,
    basePermissions.hasAccess,
    basePermissions.allScopes,
    basePermissions.isAdmin,
    allowedScopeIdsKey,
    activeScopeId,
  ]);

  // Keep URL scopeId synced to a valid active scope once scopes load, and close drawer if lead belongs to another scope
  useEffect(() => {
    if (!activeScopeId) return;
    if (filters.scopeId !== activeScopeId) {
      updateFilters({ scopeId: activeScopeId, runId: '', icp: '' }, { replace: true });
    }
  }, [activeScopeId, filters.scopeId, updateFilters]);

  useEffect(() => {
    if (selectedLead && activeScopeId && selectedLead.scopeId !== activeScopeId) {
      setSelectedLeadId(null);
    }
  }, [selectedLead, activeScopeId]);

  const selectActiveScope = useCallback(
    (nextScopeId: string) => {
      if (!nextScopeId) return;
      updateFilters({ scopeId: nextScopeId, runId: '', icp: '' });
      if (uid) {
        updateDailyConfig(uid, { activeScopeId: nextScopeId }).catch(() => {});
      }
      setSelectedLeadId((prevId) => {
        if (!prevId) return null;
        const found = leads.find((l) => l.leadId === prevId);
        return found && found.scopeId === nextScopeId ? prevId : null;
      });
    },
    [uid, leads, updateFilters],
  );

  const handleUpdateFilters = useCallback(
    (patch: Partial<UrlFilterState>, options?: { replace?: boolean; clearOthers?: boolean }) => {
      const normalizedPatch: Partial<UrlFilterState> = { ...patch };
      if (patch.scopeId && patch.scopeId !== activeScopeId) {
        if (uid) {
          updateDailyConfig(uid, { activeScopeId: patch.scopeId }).catch(() => {});
        }
        setSelectedLeadId(null);
        // Always reset runId and icp when switching scopes so previous scope's run never leaks
        if (patch.runId === undefined) normalizedPatch.runId = '';
        if (patch.icp === undefined) normalizedPatch.icp = '';
      }
      updateFilters(normalizedPatch, options);
    },
    [activeScopeId, uid, updateFilters],
  );

  const [assistantOpen, setAssistantOpen] = useState(false);

  const handleNavigate = useCallback(
    (tab: NavTab, patch: Partial<Omit<UrlFilterState, 'tab'>> = {}) => {
      const targetScopeId = patch.scopeId || activeScopeId;
      if (patch.scopeId && patch.scopeId !== activeScopeId && uid) {
        updateDailyConfig(uid, { activeScopeId: patch.scopeId }).catch(() => {});
        setSelectedLeadId(null);
      }
      navigateTo(tab, targetScopeId ? { ...patch, scopeId: targetScopeId } : patch, true);
    },
    [activeScopeId, uid, navigateTo],
  );

  const handleSwitchActiveUserType = useCallback(
    (nextType: UserType) => {
      const normalizedType: UserType = nextType === 'super_admin' ? 'super_admin' : 'business';
      if (!basePermissions.availableUserTypes.includes(normalizedType)) {
        showToast('You do not have access to switch to that view.', 'error');
        return;
      }
      setActiveUserType(normalizedType);
      if (userEmailLower) {
        try {
          window.localStorage.setItem(`jv_active_user_type:${userEmailLower}`, normalizedType);
        } catch {
          // ignore storage restrictions
        }
      }
      if (
        normalizedType !== 'super_admin' &&
        (filters.tab === 'admin-access' || filters.tab === 'ai-settings' || filters.tab === 'tech-logs')
      ) {
        handleNavigate('home');
      }
      const modeName =
        normalizedType === 'super_admin'
          ? 'Super Admin View (Full Control)'
          : 'Business View (Assigned & Own Scopes)';
      showToast(`Switched to ${modeName}.`, 'info');
    },
    [basePermissions.availableUserTypes, userEmailLower, filters.tab, handleNavigate, showToast],
  );

  // Guard admin-only routes immediately when switching away from Super Admin View
  useEffect(() => {
    if (
      !permissions.loading &&
      permissions.hasAccess &&
      !permissions.isAdmin &&
      (filters.tab === 'tech-logs' || filters.tab === 'admin-access' || filters.tab === 'ai-settings')
    ) {
      handleNavigate('home');
    }
  }, [permissions.loading, permissions.hasAccess, permissions.isAdmin, filters.tab, handleNavigate]);

  const handleSyncDatabases = useCallback(async (): Promise<DatabaseSyncReport | null> => {
    if (syncingDatabases || !permissions.hasAccess) return null;
    setSyncingDatabases(true);
    try {
      const report = await syncWorkspaceDatabases({
        isAdmin: permissions.isAdmin,
        visibleLeads: leads,
        actorEmail: user?.email || '',
      });
      setLastSyncReport(report);
      await refreshContacts();
      showToast(
        `Synchronized all databases (${report.scopesCount} scopes, ${report.leadsCount} leads, ${report.contactsCount} contacts${
          report.repairedLeadsCount > 0 ? `, ${report.repairedLeadsCount} repaired` : ''
        }) in ${report.durationMs}ms.`,
        'success',
      );
      return report;
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Database synchronization failed.', 'error');
      return null;
    } finally {
      setSyncingDatabases(false);
    }
  }, [syncingDatabases, permissions.hasAccess, permissions.isAdmin, leads, user?.email, refreshContacts, showToast]);

  const handleDownloadAllScopesXlsx = useCallback(async () => {
    if (!permissions.isAdmin || !permissions.canDownload) {
      showToast('Super Admin download rights are required to export across all scopes.', 'error');
      return;
    }
    if (leads.length === 0) {
      showToast('No leads found across scopes to export yet.', 'info');
      return;
    }
    try {
      await apiDownloadXlsx({ leads, contacts, scopes });
      showToast(`Downloaded ${leads.length} lead(s) across ${scopes.length} scope(s) to Excel.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Cross-scope Excel export failed.', 'error');
    }
  }, [permissions.isAdmin, permissions.canDownload, leads, contacts, scopes, showToast]);

  const assistantContext = useMemo<AssistantScopeContext>(() => {
    const scopeLeads = activeScopeId ? leads.filter((l) => l.scopeId === activeScopeId) : [];
    const scopeLeadIds = new Set(scopeLeads.map((l) => l.leadId));
    const scopeContacts = contacts.filter((c) => scopeLeadIds.has(c.leadId));
    const scopeRules = activeScopeId
      ? rules.filter((r) => r.scopeId === activeScopeId && !r.isDeleted)
      : [];
    const scopeCustomSources = activeScopeId
      ? customSources.filter((s) => s.scopeId === activeScopeId)
      : [];
    const scopeRuns = activeScopeId ? runs.filter((r) => r.scopeId === activeScopeId) : [];
    const scopeConnectors = getApplicableMcpConnectorsForScope(mcpConnectors, activeScope, {
      allowCrossScopeAll: true,
    }).map((m) => m.connector);
    const qualifiedLeads = scopeLeads.filter(
      (l) =>
        l.qualificationTier === 'TIER_1_CLEAN' || l.qualificationTier === 'TIER_2_OVERCAP',
    );
    const pendingEnrichLeads = qualifiedLeads.filter((l) => l.pipelineStatus !== 'ENRICHED');

    const safeActiveTab: AssistantTabId = filters.tab as AssistantTabId;

    return {
      activeTab: safeActiveTab,
      permissions: {
        email: user?.email || '',
        roleLabel: permissions.roleLabel,
        userType: permissions.userType,
        availableUserTypes: basePermissions.availableUserTypes,
        isSuperAdmin: permissions.isSuperAdmin,
        isGlobalAdmin: permissions.isAdmin,
        canEditCode: permissions.canEditCode,
        canCreateScope: permissions.canCreateScope,
        canAdminActiveScope: canAdminForScope(activeScopeId),
        canView: permissions.canView,
        canRun: canRunForScope(activeScopeId),
        canDownload: permissions.canDownload,
        allScopes: permissions.allScopes,
        allowedScopeIds: permissions.allowedScopeIds,
      },
      activeScope: activeScope
        ? {
            scopeId: activeScope.scopeId,
            name: activeScope.name,
            description: activeScope.description,
            targetDomain: activeScope.targetDomain,
            entityLabel: activeScope.entityLabel,
            status: activeScope.status,
            aiMode: activeScope.aiMode,
            maxLeadsPerRun: activeScope.maxLeadsPerRun,
            concurrency: activeScope.concurrency,
            autoEnrichTier1And2: activeScope.autoEnrichTier1And2,
            enableSearchGrounding: activeScope.enableSearchGrounding,
            dailyEmailTarget: activeScope.dailyEmailTarget,
            targetAudiences: activeScope.targetAudiences || [],
            competitors: activeScope.competitors || [],
            enabledSources: activeScope.enabledSources || [],
            evaluatorPromptContext: activeScope.evaluatorPromptContext || '',
          }
        : null,
      availableScopes: scopes.map((s) => ({
        scopeId: s.scopeId,
        name: s.name,
        targetDomain: s.targetDomain,
        status: s.status,
        canAdmin: canAdminForScope(s.scopeId),
      })),
      activeRules: scopeRules.map((r) => ({
        ruleId: r.ruleId,
        category: r.category,
        code: r.code,
        name: r.name,
        description: r.description,
        enabled: r.enabled,
      })),
      customSources: scopeCustomSources.map((cs) => ({
        sourceId: cs.sourceId,
        name: cs.name,
        accessPattern: cs.accessPattern,
        url: cs.endpointUrl,
        enabled: cs.enabled,
      })),
      builtInSourceIds: BUILTIN_DISCOVERY_SOURCES.map((s) => s.id),
      metrics: {
        totalLeads: scopeLeads.length,
        qualifiedLeads: qualifiedLeads.length,
        enrichedLeads: scopeLeads.filter((l) => l.pipelineStatus === 'ENRICHED').length,
        pendingEnrichLeads: pendingEnrichLeads.length,
        excludedLeads: scopeLeads.filter((l) => l.isExcluded).length,
        totalContacts: scopeContacts.length,
        activeMcpConnectors: scopeConnectors.length,
        recentRunsCount: scopeRuns.length,
      },
      ...(permissions.isAdmin
        ? {
            teamGrants: accessGrants.map((g) => ({
              email: g.email,
              displayName: g.displayName,
              role: g.role,
              userType: g.role === 'admin' && g.allScopes ? 'super_admin' : 'business',
              allowedUserTypes: g.allowedUserTypes,
              isActive: g.isActive,
              allScopes: g.role === 'admin' && g.allScopes,
              allowedScopeIds: g.allowedScopeIds || [],
              canView: g.canView,
              canRun: g.canRun,
              canDownload: g.canDownload,
            })),
          }
        : {}),
    };
  }, [
    activeScope,
    activeScopeId,
    scopes,
    leads,
    contacts,
    rules,
    customSources,
    runs,
    mcpConnectors,
    accessGrants,
    filters.tab,
    permissions,
    canAdminForScope,
    canRunForScope,
    basePermissions.availableUserTypes,
    user?.email,
  ]);

  const handleExecuteAssistantAction = useCallback(
    async (action: AssistantAction): Promise<ActionExecutionResult> => {
      if (!uid || !user) {
        return { ok: false, message: 'Sign in required.' };
      }
      const p = action.payload || {};

      if (action.type === 'navigate') {
        const tab = String(p.tab || 'home') as NavTab;
        if ((tab === 'admin-access' || tab === 'ai-settings' || tab === 'tech-logs') && !permissions.isAdmin) {
          return { ok: false, message: 'Super Admin rights are required to open this view.' };
        }
        const f =
          p.filters && typeof p.filters === 'object'
            ? (p.filters as Record<string, string>)
            : {};
        handleNavigate(tab, {
          ...(f.tier ? { tier: f.tier as UrlFilterState['tier'] } : {}),
          ...(f.status ? { status: f.status as UrlFilterState['status'] } : {}),
          ...(f.q ? { q: f.q } : {}),
          ...(f.icp ? { icp: f.icp } : {}),
        });
        return { ok: true, message: `Opened ${tab.replace(/-/g, ' ')}.` };
      }

      if (action.type === 'switch_scope') {
        const targetScopeId = String(p.scopeId || '');
        const found = scopes.find((s) => s.scopeId === targetScopeId);
        if (!found) {
          return { ok: false, message: 'That scope is not assigned to your account.' };
        }
        selectActiveScope(found.scopeId);
        showToast(`Switched active scope to "${found.name}".`, 'info');
        return { ok: true, message: `Active scope switched to ${found.name}.` };
      }

      if (action.type === 'update_scope_config') {
        const targetScopeId = String(p.scopeId || activeScopeId);
        if (!targetScopeId || !canAdminForScope(targetScopeId)) {
          return {
            ok: false,
            message: 'Scope Admin or Global Admin rights are required to update scope configuration.',
          };
        }
        const patch =
          p.patch && typeof p.patch === 'object'
            ? (p.patch as Partial<HarvestScopeRecord>)
            : {};
        if (Object.keys(patch).length === 0) {
          return { ok: false, message: 'No valid scope fields to update.' };
        }
        await updateHarvestScope(targetScopeId, patch);
        showToast(`Updated scope configuration (${Object.keys(patch).join(', ')}).`, 'success');
        return { ok: true, message: `Saved ${Object.keys(patch).join(', ')} to scope.` };
      }

      if (action.type === 'add_rule') {
        const targetScopeId = String(p.scopeId || activeScopeId);
        if (!targetScopeId || !canAdminForScope(targetScopeId)) {
          return {
            ok: false,
            message: 'Scope Admin or Global Admin rights are required to add rules.',
          };
        }
        const scopedRules = rules.filter((r) => r.scopeId === targetScopeId && !r.isDeleted);
        const nextOrder = scopedRules.reduce((max, r) => Math.max(max, r.sortOrder || 0), 0) + 10;
        const code = String(p.code || `RULE_${Date.now().toString(36).slice(-4).toUpperCase()}`);
        await saveGateRule(uid, {
          scopeId: targetScopeId,
          category: String(p.category || 'GATE') as GateRuleCategory,
          code,
          name: String(p.name || code),
          description: String(p.description || ''),
          purposeCode: String(p.purposeCode || ''),
          billingModel: String(p.billingModel || ''),
          sortOrder: nextOrder,
          enabled: true,
          isBuiltIn: false,
          isDeleted: false,
        });
        showToast(`Added rule ${code}.`, 'success');
        return { ok: true, message: `Rule ${code} added and enabled.` };
      }

      if (action.type === 'toggle_rule') {
        const ruleId = String(p.ruleId || '');
        const target = rules.find((r) => r.ruleId === ruleId);
        if (!target || !canAdminForScope(target.scopeId)) {
          return { ok: false, message: 'Cannot modify this rule with your current permissions.' };
        }
        const nextEnabled = typeof p.enabled === 'boolean' ? p.enabled : !target.enabled;
        await saveGateRule(uid, { ...target, enabled: nextEnabled });
        showToast(`${nextEnabled ? 'Enabled' : 'Disabled'} rule ${target.code}.`, 'success');
        return {
          ok: true,
          message: `Rule ${target.code} ${nextEnabled ? 'enabled' : 'disabled'}.`,
        };
      }

      if (action.type === 'update_rule') {
        const ruleId = String(p.ruleId || '');
        const target = rules.find((r) => r.ruleId === ruleId);
        if (!target || !canAdminForScope(target.scopeId)) {
          return { ok: false, message: 'Cannot modify this rule with your current permissions.' };
        }
        const updates =
          p.updates && typeof p.updates === 'object'
            ? (p.updates as Partial<GateRuleRecord>)
            : {};
        await saveGateRule(uid, { ...target, ...updates });
        showToast(`Updated rule ${target.code}.`, 'success');
        return { ok: true, message: `Updated rule ${target.code}.` };
      }

      if (action.type === 'add_custom_source') {
        const targetScopeId = String(p.scopeId || activeScopeId);
        if (!targetScopeId || !canAdminForScope(targetScopeId)) {
          return {
            ok: false,
            message: 'Scope Admin or Global Admin rights are required to add sources.',
          };
        }
        const sourceType = p.sourceType === 'manual_list' ? 'manual_list' : 'directory_url';
        const manualDomains = Array.isArray(p.manualDomains)
          ? p.manualDomains.filter((d): d is string => typeof d === 'string')
          : [];
        const name = String(p.name || 'Custom Source');
        await saveCustomSource(uid, {
          scopeId: targetScopeId,
          name,
          accessPattern: sourceType === 'manual_list' ? 'MANUAL_LIST' : 'SSR_HTML',
          endpointUrl: sourceType === 'directory_url' ? String(p.url || '') : '',
          enabled: true,
          jsonArrayPath: '',
          jsonWebsiteField: 'website',
          jsonNameField: 'name',
          jsonCityField: 'city',
          cssLinkSelector: 'a[href^="http"]',
          manualListText: manualDomains.join('\n'),
        });
        showToast(`Added custom source "${name}".`, 'success');
        return { ok: true, message: `Source "${name}" added to this scope.` };
      }

      if (action.type === 'run_pipeline') {
        const targetScope = scopes.find((s) => s.scopeId === String(p.scopeId || activeScopeId)) || activeScope;
        if (!targetScope) {
          return { ok: false, message: 'No active scope selected.' };
        }
        if (!canRunForScope(targetScope.scopeId)) {
          return { ok: false, message: 'Run permission is required to launch discovery on this scope.' };
        }
        const manualDomains = Array.isArray(p.manualDomains)
          ? p.manualDomains.filter((d): d is string => typeof d === 'string')
          : [];
        void executePipeline({
          scope: targetScope,
          triggerMode: manualDomains.length > 0 ? 'manual_domains' : 'daily_batch',
          manualInput: manualDomains.length > 0 ? manualDomains.join('\n') : undefined,
        });
        return {
          ok: true,
          message: `Launched lead search on "${targetScope.name}" — check Live Console for progress.`,
        };
      }

      if (action.type === 'enrich_pending_leads') {
        const targetScopeId = String(p.scopeId || activeScopeId);
        if (!canRunForScope(targetScopeId)) {
          return { ok: false, message: 'Run permission is required to enrich leads in this scope.' };
        }
        const pending = leads.filter(
          (l) =>
            l.scopeId === targetScopeId &&
            (l.qualificationTier === 'TIER_1_CLEAN' || l.qualificationTier === 'TIER_2_OVERCAP') &&
            l.pipelineStatus !== 'ENRICHED',
        );
        if (pending.length === 0) {
          return { ok: false, message: 'No qualified leads are currently pending enrichment in this scope.' };
        }
        void handleEnrichPendingLeads(pending);
        return {
          ok: true,
          message: `Started enrichment for ${pending.length} qualified lead(s).`,
        };
      }

      if (action.type === 'export_leads') {
        if (!permissions.canDownload) {
          return { ok: false, message: 'Download permission is required to export leads.' };
        }
        const targetScopeId = String(p.scopeId || activeScopeId);
        const scopeLeads = leads.filter((l) => l.scopeId === targetScopeId);
        if (scopeLeads.length === 0) {
          return { ok: false, message: 'No leads in this scope to export yet.' };
        }
        const leadIds = new Set(scopeLeads.map((l) => l.leadId));
        const scopeContacts = contacts.filter((c) => leadIds.has(c.leadId));
        await apiDownloadXlsx({ leads: scopeLeads, contacts: scopeContacts, scopes });
        showToast(`Downloaded ${scopeLeads.length} lead(s) to Excel.`, 'success');
        return {
          ok: true,
          message: `Downloaded ${scopeLeads.length} lead(s) and ${scopeContacts.length} contact(s).`,
        };
      }

      if (action.type === 'grant_scope_access') {
        if (!permissions.isAdmin) {
          return { ok: false, message: 'Only a Super Admin can grant user access.' };
        }
        const email = normalizeEmailId(String(p.email || ''));
        if (!isValidEmailAddress(email)) {
          return { ok: false, message: `Invalid email address: ${email}` };
        }
        const isFullRight =
          p.role === 'admin' || p.role === 'operator' || p.accessLevel === 'full' || Boolean(p.canRun);
        const role =
          p.role === 'admin' || p.role === 'operator' || p.role === 'viewer'
            ? p.role
            : isFullRight
              ? 'operator'
              : 'viewer';
        const rawUserType = String(p.userType || '').toLowerCase();
        // Strict RBAC invariant: only Super Admin may hold allScopes === true; strictly 2 personas
        const allScopes =
          rawUserType === 'super_admin' || (role === 'admin' && Boolean(p.allScopes));
        const userType: UserType = allScopes ? 'super_admin' : 'business';
        const requestedScopeIds = Array.isArray(p.allowedScopeIds)
          ? p.allowedScopeIds.filter((id): id is string => typeof id === 'string')
          : [];
        const existingGrant = accessGrants.find((g) => g.email === email);
        const mergeExisting = p.mergeExistingScopes !== false;
        const mergedScopeIds = allScopes
          ? []
          : Array.from(
              new Set([
                ...(mergeExisting && existingGrant ? existingGrant.allowedScopeIds || [] : []),
                ...requestedScopeIds,
              ]),
            );
        if (!allScopes && mergedScopeIds.length === 0) {
          return { ok: false, message: 'Select at least one scope for this user.' };
        }

        const requestedAllowedUserTypes = Array.isArray(p.allowedUserTypes)
          ? p.allowedUserTypes.filter(
              (t): t is UserType => t === 'business' || t === 'super_admin',
            )
          : undefined;

        await saveAccessGrant({
          email,
          displayName: String(p.displayName || existingGrant?.displayName || ''),
          role: allScopes ? 'admin' : role,
          userType,
          allowedUserTypes: allScopes ? ['super_admin', 'business'] : requestedAllowedUserTypes,
          isActive: true,
          allScopes,
          allowedScopeIds: mergedScopeIds,
          canView: p.canView !== undefined ? Boolean(p.canView) : true,
          canRun: role === 'admin' || allScopes ? true : isFullRight,
          canDownload: role === 'admin' || allScopes ? true : isFullRight || Boolean(p.canDownload),
          notes: String(p.notes || existingGrant?.notes || 'Configured via Vantage'),
          grantedByEmail: user.email || 'admin',
          grantedByUid: uid,
        });
        const label = allScopes
          ? 'Super Admin View (Full Access · All Scopes)'
          : `Business View (${isFullRight ? 'Full Access' : 'Read-Only Access'}) on ${mergedScopeIds.length} scope(s)`;
        showToast(
          existingGrant
            ? `Superseded rights for ${email} (${label}).`
            : `Access enabled for ${email} (${label}).`,
          'success',
        );
        return {
          ok: true,
          message: existingGrant
            ? `Logically superseded rights for ${email} (${label}).`
            : `Saved ${label} for ${email}.`,
        };
      }

      if (action.type === 'revoke_scope_access') {
        if (!permissions.isAdmin) {
          return { ok: false, message: 'Only a Super Admin can revoke user access.' };
        }
        const email = normalizeEmailId(String(p.email || ''));
        if (!isValidEmailAddress(email)) {
          return { ok: false, message: `Invalid email address: ${email}` };
        }
        if (email === normalizeEmailId(user.email || '')) {
          return { ok: false, message: 'You cannot revoke your own Super Admin access.' };
        }
        const existingGrant = accessGrants.find((g) => g.email === email);
        if (!existingGrant) {
          return { ok: false, message: `No access grant found for ${email}.` };
        }
        const scopeIdToRemove = String(p.scopeId || '');
        const revokeAll = Boolean(p.revokeAll) || !scopeIdToRemove;
        if (revokeAll) {
          await deleteAccessGrant(email);
          showToast(`Revoked all access for ${email}.`, 'info');
          return { ok: true, message: `Revoked workspace access for ${email}.` };
        }
        const remaining = (existingGrant.allowedScopeIds || []).filter((id) => id !== scopeIdToRemove);
        if (remaining.length === 0) {
          await deleteAccessGrant(email);
          showToast(`Removed last scope and revoked access for ${email}.`, 'info');
          return { ok: true, message: `Removed last scope and revoked access for ${email}.` };
        }
        await updateAccessGrant(
          email,
          { allScopes: false, allowedScopeIds: remaining },
          { email: user.email || 'admin', uid },
        );
        showToast(`Removed ${email} from scope.`, 'success');
        return { ok: true, message: `Removed ${email} from scope (${remaining.length} scope(s) remaining).` };
      }

      if (action.type === 'inspect_code_file') {
        if (!permissions.canEditCode) {
          return {
            ok: false,
            message: basePermissions.availableUserTypes.includes('super_admin')
              ? 'Currently in Business View. Switch to Super Admin View to inspect code.'
              : 'Code inspection is available only in Super Admin View.',
          };
        }
        const filePath = String(p.filePath || '');
        const token = await user.getIdToken();
        const res = await apiFetchJson<{ ok: boolean; filePath?: string; content?: string; error?: string }>(
          '/api/assistant/workspace/read',
          {
            method: 'POST',
            extraHeaders: {
              Authorization: `Bearer ${token}`,
              'X-Active-Persona': permissions.userType,
            },
            body: { filePath, activeUserType: permissions.userType },
          },
        );
        if (!res.ok) {
          return { ok: false, message: res.error || `Could not read ${filePath}.` };
        }
        return {
          ok: true,
          message: `Inspected ${res.filePath || filePath}.`,
          filePath: res.filePath || filePath,
          codePreview: res.content || '',
        };
      }

      if (action.type === 'edit_code_file' || action.type === 'create_code_file') {
        if (!permissions.canEditCode) {
          return {
            ok: false,
            message: basePermissions.availableUserTypes.includes('super_admin')
              ? 'Currently in Business View. Switch to Super Admin View to edit code.'
              : 'Code changes are available only in Super Admin View.',
          };
        }
        const filePath = String(p.filePath || '');
        const token = await user.getIdToken();
        const mode = action.type === 'create_code_file' ? 'create' : 'edit';
        const res = await apiFetchJson<WorkspaceCodeApplyResponse>('/api/assistant/workspace/apply', {
          method: 'POST',
          extraHeaders: {
            Authorization: `Bearer ${token}`,
            'X-Active-Persona': permissions.userType,
          },
          body: {
            filePath,
            mode,
            activeUserType: permissions.userType,
            findText: mode === 'edit' ? String(p.findText || '') : undefined,
            replaceText: mode === 'edit' ? String(p.replaceText || '') : undefined,
            fullContent: mode === 'create' ? String(p.fullContent || '') : undefined,
          },
        });
        if (!res.ok) {
          return { ok: false, message: res.message || `Could not apply change to ${filePath}.` };
        }
        showToast(res.message, 'success');
        return {
          ok: true,
          message: res.message,
          filePath: res.filePath,
          previousContent: res.previousContent,
          codePreview: res.updatedSnippet,
        };
      }

      return { ok: false, message: `Unsupported action: ${action.type}` };
    },
    [
      uid,
      user,
      permissions,
      canAdminForScope,
      canRunForScope,
      basePermissions.availableUserTypes,
      scopes,
      activeScope,
      activeScopeId,
      rules,
      leads,
      contacts,
      accessGrants,
      handleNavigate,
      selectActiveScope,
      executePipeline,
      handleEnrichPendingLeads,
      showToast,
    ],
  );

  const activeScopeLeads = activeScopeId
    ? leads.filter((l) => l.scopeId === activeScopeId)
    : leads;
  const activeScopeLeadsCount = activeScopeLeads.length;
  const activeScopeReviewCount = activeScopeLeads.filter(
    (l) => l.qualificationTier === 'TIER_3_REVIEW' || l.qualificationTier === 'TIER_4_FAIL',
  ).length;
  const activeScopeContacts = activeScopeId
    ? contacts.filter((c) => c.scopeId === activeScopeId)
    : contacts;
  const activeScopeContactsCount = buildCompanyContactRows(
    activeScopeLeads,
    activeScopeContacts,
    {
      includeLeadsWithoutContacts: false,
      includeLeadsWithDirectChannels: true,
    },
  ).length;

  const isPipelineRunning = Boolean(liveProgress?.running);

  const resumablePipelineRuns = useMemo<ResumablePipelineRunInfo[]>(() => {
    const dismissedSet = new Set(dismissedResumeIds);
    const serverByRunId = new Map<string, BackgroundJobProgress>();
    const serverRunningIds = new Set<string>();
    for (const j of backgroundJobs) {
      serverByRunId.set(j.runId, j);
      if (j.running) serverRunningIds.add(j.runId);
    }

    const itemsByRunId = new Map<string, ResumablePipelineRunInfo>();

    for (const j of backgroundJobs) {
      if (j.jobType !== 'pipeline' || j.running || !j.resumable || j.status === 'completed') {
        continue;
      }
      if (dismissedSet.has(j.runId) || !canRunForScope(j.scopeId)) continue;
      if (liveProgress?.running && liveProgress.runId === j.runId) continue;
      itemsByRunId.set(j.runId, {
        runId: j.runId,
        scopeId: j.scopeId,
        scopeName: j.scopeName,
        stageMode: j.stageMode,
        triggerMode: j.triggerMode,
        status: j.status,
        phaseLabel: j.phaseLabel,
        processedCount: j.processedCandidates,
        totalCount: j.totalCandidates,
        pendingLeadIds: j.pendingLeadIds || [],
        hasServerCheckpoint: true,
        updatedAt: j.updatedAt,
      });
    }

    for (const r of runs) {
      if (itemsByRunId.has(r.runId)) continue;
      if (dismissedSet.has(r.runId) || !canRunForScope(r.scopeId)) continue;
      if (liveProgress?.running && liveProgress.runId === r.runId) continue;
      if (serverRunningIds.has(r.runId)) continue;
      if (r.status === 'completed') continue;

      const hasExplicitPending = Array.isArray(r.pendingLeadIds) && r.pendingLeadIds.length > 0;
      const hasCheckpointedStage =
        Boolean(r.stageMode) &&
        (r.status === 'aborted' || r.status === 'failed' || r.status === 'running');
      if (!hasExplicitPending && !hasCheckpointedStage) continue;

      const totalCount =
        r.checkpointTotal ??
        ((r.checkpointCompleted || 0) + (r.pendingLeadIds?.length || 0));
      const processedCount = r.checkpointCompleted || 0;

      itemsByRunId.set(r.runId, {
        runId: r.runId,
        scopeId: r.scopeId,
        scopeName: r.scopeName,
        stageMode: r.stageMode || 'full_pipeline',
        triggerMode: r.triggerMode,
        status: r.status === 'running' ? 'aborted' : r.status,
        phaseLabel:
          r.status === 'failed'
            ? 'Failed (Checkpoint Saved — Can Resume)'
            : 'Paused at Checkpoint (Ready to Resume)',
        processedCount,
        totalCount,
        pendingLeadIds: r.pendingLeadIds || [],
        hasServerCheckpoint: false,
      });
    }

    return Array.from(itemsByRunId.values()).slice(0, 12);
  }, [backgroundJobs, runs, dismissedResumeIds, canRunForScope, liveProgress?.running, liveProgress?.runId]);

  const resumableBatchEnrichJobs = useMemo(
    () =>
      backgroundJobs.filter(
        (j) =>
          j.jobType === 'enrich_pending_batch' &&
          !j.running &&
          j.resumable &&
          j.status !== 'completed' &&
          !dismissedResumeIds.includes(j.runId) &&
          canRunForScope(j.scopeId),
      ),
    [backgroundJobs, dismissedResumeIds, canRunForScope],
  );

  const activeScopeResumableRun = useMemo(
    () => resumablePipelineRuns.find((r) => r.scopeId === activeScopeId) || null,
    [resumablePipelineRuns, activeScopeId],
  );

  const handleSignIn = async () => {
    setAuthError('');
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed.');
    }
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#F5F6F8] flex items-center justify-center gap-3 text-sm text-[#5C6470]">
        <img
          src="/assets/aistudio/images__2__35db3820.jpeg"
          alt="Jio Vantage"
          className="w-7 h-7 rounded-full object-cover"
        />
        <span>Initializing Jio Vantage...</span>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen bg-[#F5F6F8] flex items-center justify-center p-4 sm:p-6">
        <div className="max-w-md w-full bg-white border border-[#E5E7EB] rounded-xl p-6 sm:p-8 space-y-6">
          <div className="space-y-1.5">
            <div className="flex items-center gap-3 mb-2">
              <img
                src="/assets/aistudio/images__2__35db3820.jpeg"
                alt="Jio Vantage"
                className="w-10 h-10 rounded-full object-cover shrink-0"
              />
              <div>
                <p className="text-lg font-bold font-display tracking-tight text-[#1A1A1A] leading-tight">
                  Jio Vantage
                </p>
                <p className="text-xs text-[#5C6470]">
                  B2B Lead Finder &amp; Outreach Portal
                </p>
              </div>
            </div>
            <h1 className="text-xl font-bold tracking-tight text-[#1A1A1A]">
              Sign in to Jio Vantage
            </h1>
            <p className="text-sm text-[#5C6470]">
              Sign in with your Google account to find qualified B2B leads, collect verified contact details, and export outreach lists to Excel.
            </p>
          </div>

          {authError && (
            <div className="p-3 text-xs text-[#DC2626] bg-[#FEF2F2] border border-[#FECACA] rounded-md">
              {authError}
            </div>
          )}

          <button
            type="button"
            onClick={handleSignIn}
            className="w-full py-2.5 px-4 text-sm font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] transition-colors"
          >
            Sign in with Google
          </button>

          <p className="text-xs text-[#8A929E]">
            Shared role-based workspace with verified Google account access controls.
          </p>
        </div>
      </div>
    );
  }

  if (permissions.loading) {
    return (
      <div className="min-h-screen bg-[#F5F6F8] flex items-center justify-center gap-3 text-sm text-[#5C6470]">
        <img
          src="/assets/aistudio/images__2__35db3820.jpeg"
          alt="Jio Vantage"
          className="w-7 h-7 rounded-full object-cover"
        />
        <span>Verifying workspace permissions...</span>
      </div>
    );
  }

  if (!permissions.hasAccess) {
    return (
      <div className="min-h-screen bg-[#F5F6F8] flex items-center justify-center p-4 sm:p-6">
        <div className="max-w-md w-full bg-white border border-[#E5E7EB] rounded-xl p-6 sm:p-8 space-y-5">
          <div className="flex items-center gap-3">
            <img
              src="/assets/aistudio/images__2__35db3820.jpeg"
              alt="Jio Vantage"
              className="w-10 h-10 rounded-full object-cover shrink-0"
            />
            <div>
              <p className="text-lg font-bold font-display tracking-tight text-[#1A1A1A] leading-tight">
                Jio Vantage
              </p>
              <p className="text-xs text-[#5C6470]">
                B2B Lead Finder &amp; Outreach Portal
              </p>
            </div>
          </div>

          <div className="p-4 rounded-lg bg-[#F9FAFB] border border-[#E5E7EB] space-y-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#1A1A1A]">
              <Lock className="w-4 h-4 text-[#5A189A]" />
              <span>Workspace Access Pending</span>
            </div>
            <p className="text-xs text-[#5C6470] leading-relaxed">
              You are signed in as{' '}
              <span className="font-mono font-semibold text-[#1A1A1A] break-all">
                {user.email}
              </span>
              , but this email does not have active scope permissions yet.
            </p>
            <p className="text-xs text-[#5C6470] leading-relaxed">
              Ask a workspace administrator ({BOOTSTRAP_ADMIN_EMAILS[0]}) to add your email in{' '}
              <span className="font-medium text-[#1A1A1A]">Admin Access</span> with View, Run, or Download rights. Access activates immediately once granted.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row gap-2.5">
            <button
              type="button"
              onClick={() => setGrantRefreshTick((t) => t + 1)}
              className="flex-1 inline-flex items-center justify-center gap-2 py-2.5 px-4 text-sm font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] transition-colors"
            >
              <RefreshCw className="w-4 h-4" />
              Check Access Again
            </button>
            <button
              type="button"
              onClick={() => signOut(auth)}
              className="inline-flex items-center justify-center gap-2 py-2.5 px-4 text-sm font-medium border border-[#E5E7EB] text-[#1A1A1A] rounded-md hover:bg-[#F5F6F8] transition-colors"
            >
              <LogOut className="w-4 h-4" />
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  const visibleNavGroups = NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => {
      if (item.requiresAdmin && !permissions.isAdmin) return false;
      if (item.requiresScopeAdmin && !canAdminAnyScope) return false;
      if (item.requiresCreateScope && !permissions.canCreateScope) return false;
      if (item.requiresRun && !canRunAnyScope) return false;
      return true;
    }),
  })).filter((group) => group.items.length > 0);

  const currentBreadcrumb = TAB_DISPLAY_LABELS[filters.tab] || { label: 'Home' };

  const handleMobileNavigate = (tab: NavTab) => {
    handleNavigate(tab);
    setMobileMenuOpen(false);
  };

  const renderNavSections = (isMobile = false) => (
    <nav className="p-3 space-y-5">
      {visibleNavGroups.map((group) => (
        <div key={group.title} className="space-y-1">
          <div className="px-2.5 text-[11px] font-semibold uppercase tracking-wider text-[#8A929E]">
            {group.title}
          </div>
          {group.items.map((item) => {
            const Icon = item.icon;
            const active = item.matchTabs
              ? item.matchTabs.includes(filters.tab)
              : filters.tab === item.tab;
            return (
              <button
                key={item.tab}
                type="button"
                onClick={() => handleMobileNavigate(item.tab)}
                className={`w-full flex items-center gap-2.5 px-3 ${
                  isMobile ? 'min-h-[44px] py-2.5 text-sm' : 'py-2 text-sm'
                } rounded-md transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[#5A189A]/10 text-[#5A189A] font-semibold'
                    : 'text-[#4B5563] hover:bg-[#F5F6F8] hover:text-[#1A1A1A]'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </div>
      ))}
    </nav>
  );

  return (
    <div className="min-h-screen bg-[#F5F6F8] flex w-full overflow-x-clip">
      {/* Desktop Fixed 256px Left Navigation Sidebar */}
      <aside className="hidden lg:flex w-64 shrink-0 bg-white border-r border-[#E5E7EB] flex-col justify-between sticky top-0 h-screen overflow-y-auto">
        <div>
          <div className="px-5 py-4 border-b border-[#E5E7EB]">
            <button
              type="button"
              onClick={() => handleNavigate('home')}
              className="flex items-center gap-3 text-left w-full"
            >
              <img
                src="/assets/aistudio/images__2__35db3820.jpeg"
                alt="Jio Vantage"
                className="w-9 h-9 rounded-full object-cover shrink-0"
              />
              <div className="min-w-0">
                <div className="text-base font-bold font-display tracking-tight text-[#1A1A1A] whitespace-nowrap leading-tight">
                  Jio Vantage
                </div>
                <div className="text-[11px] text-[#5C6470] truncate">
                  Lead Finder &amp; Outreach · v{APP_VERSION}
                </div>
              </div>
            </button>
          </div>

          {renderNavSections(false)}
        </div>

        {/* Account Footer + Working Role Switcher */}
        <div className="p-3 border-t border-[#E5E7EB] space-y-2.5">
          <button
            type="button"
            onClick={handleDownloadProductDoc}
            disabled={downloadingProductDoc}
            className="w-full flex items-center justify-center gap-2 px-2.5 py-1.5 text-xs font-medium text-[#5A189A] bg-[#5A189A]/5 hover:bg-[#5A189A]/10 border border-[#5A189A]/20 rounded-md transition-colors disabled:opacity-60"
            title="Download complete Jio Vantage Product Feature Document in Microsoft Word (.docx) format"
          >
            <FileText className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              {downloadingProductDoc ? 'Generating Word Doc…' : 'Product Doc (.docx)'}
            </span>
          </button>
          {basePermissions.availableUserTypes.length > 1 && (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-[#8A929E]">
                <span>Workspace View</span>
                {permissions.userType !== basePermissions.baseUserType && (
                  <span className="text-amber-700 normal-case font-medium">Switched</span>
                )}
              </div>
              <div className="grid grid-cols-2 gap-1 bg-[#F5F6F8] p-0.5 rounded-md border border-[#E5E7EB]">
                {basePermissions.availableUserTypes.map((roleOpt) => {
                  const active = permissions.userType === roleOpt;
                  const shortLabel = roleOpt === 'super_admin' ? 'Super Admin' : 'Business';
                  return (
                    <button
                      key={roleOpt}
                      type="button"
                      onClick={() => handleSwitchActiveUserType(roleOpt)}
                      className={`px-1.5 py-1 text-[11px] font-semibold rounded transition-colors ${
                        active
                          ? roleOpt === 'super_admin'
                            ? 'bg-[#5A189A] text-white'
                            : 'bg-slate-800 text-white'
                          : 'text-[#5C6470] hover:text-[#1A1A1A] hover:bg-white'
                      }`}
                    >
                      {shortLabel}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-medium text-[#1A1A1A] truncate">
                {user.displayName || 'Workspace Member'}{' '}
                <span className="text-[10px] font-semibold text-[#5A189A]">
                  · {permissions.roleLabel}
                </span>
              </div>
              <div className="text-[11px] text-[#5C6470] truncate">{user.email}</div>
            </div>
            <button
              type="button"
              onClick={() => signOut(auth)}
              className="p-2 text-[#5C6470] hover:text-[#1A1A1A] rounded hover:bg-[#F5F6F8]"
              title="Sign Out"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Slide-Over Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <button
            type="button"
            aria-label="Close navigation menu"
            onClick={() => setMobileMenuOpen(false)}
            className="fixed inset-0 bg-black/40 backdrop-blur-[1px]"
          />
          <aside className="relative z-10 w-[82vw] max-w-[300px] bg-white h-full border-r border-[#E5E7EB] flex flex-col justify-between overflow-y-auto shadow-xl">
            <div>
              <div className="px-4 py-3.5 border-b border-[#E5E7EB] flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => handleMobileNavigate('home')}
                  className="flex items-center gap-2.5 text-left min-w-0"
                >
                  <img
                    src="/assets/aistudio/images__2__35db3820.jpeg"
                    alt="Jio Vantage"
                    className="w-8 h-8 rounded-full object-cover shrink-0"
                  />
                  <div className="min-w-0">
                    <div className="text-base font-bold font-display tracking-tight text-[#1A1A1A] leading-tight">
                      Jio Vantage
                    </div>
                    <div className="text-[11px] text-[#5C6470] truncate">
                      Lead Finder Portal
                    </div>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  aria-label="Close menu"
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center text-[#5C6470] hover:text-[#1A1A1A] rounded-md"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {renderNavSections(true)}
            </div>

            <div className="p-4 border-t border-[#E5E7EB] space-y-3 pb-safe">
              <button
                type="button"
                onClick={handleDownloadProductDoc}
                disabled={downloadingProductDoc}
                className="w-full min-h-[40px] flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-[#5A189A] bg-[#5A189A]/5 hover:bg-[#5A189A]/10 border border-[#5A189A]/20 rounded-md transition-colors disabled:opacity-60"
              >
                <FileText className="w-4 h-4 shrink-0" />
                <span className="truncate">
                  {downloadingProductDoc ? 'Generating Word Doc…' : 'Product Doc (.docx)'}
                </span>
              </button>
              {basePermissions.availableUserTypes.length > 1 && (
                <div className="space-y-1.5">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8A929E]">
                    Switch Workspace View
                  </div>
                  <div className="grid grid-cols-2 gap-1 bg-[#F5F6F8] p-1 rounded-md border border-[#E5E7EB]">
                    {basePermissions.availableUserTypes.map((roleOpt) => {
                      const active = permissions.userType === roleOpt;
                      const shortLabel = roleOpt === 'super_admin' ? 'Super Admin' : 'Business';
                      return (
                        <button
                          key={roleOpt}
                          type="button"
                          onClick={() => handleSwitchActiveUserType(roleOpt)}
                          className={`min-h-[36px] px-2 py-1 text-xs font-semibold rounded transition-colors ${
                            active
                              ? roleOpt === 'super_admin'
                                ? 'bg-[#5A189A] text-white'
                                : 'bg-slate-800 text-white'
                              : 'text-[#5C6470] hover:text-[#1A1A1A] hover:bg-white'
                          }`}
                        >
                          {shortLabel}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-[#1A1A1A] truncate">
                    {user.displayName || 'Workspace Member'}{' '}
                    <span className="text-[10px] font-semibold text-[#5A189A]">
                      · {permissions.roleLabel}
                    </span>
                  </div>
                  <div className="text-[11px] text-[#5C6470] truncate">{user.email}</div>
                </div>
                <button
                  type="button"
                  onClick={() => signOut(auth)}
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center text-[#5C6470] hover:text-[#1A1A1A] rounded-md hover:bg-[#F5F6F8]"
                  title="Sign Out"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Compact Top Bar: Jio Vantage brand on left, interactive Scope Selector + contextual action on right */}
        <header className="bg-white/95 backdrop-blur-md border-b border-[#E5E7EB] px-3 sm:px-5 lg:px-6 h-14 flex items-center justify-between gap-2.5 lg:gap-4 sticky top-0 z-20">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden min-h-[40px] min-w-[40px] -ml-1.5 flex items-center justify-center text-[#1A1A1A] rounded-md hover:bg-[#F5F6F8] shrink-0"
            >
              <Menu className="w-5 h-5" />
            </button>

            <button
              type="button"
              onClick={() => handleNavigate('home')}
              className="lg:hidden flex items-center gap-2 text-left shrink-0"
            >
              <img
                src="/assets/aistudio/images__2__35db3820.jpeg"
                alt="Jio Vantage"
                className="w-7 h-7 rounded-full object-cover shrink-0"
              />
              <span className="text-base font-bold font-display tracking-tight text-[#1A1A1A] whitespace-nowrap">
                Jio Vantage
              </span>
            </button>

            <div className="hidden lg:flex items-center min-w-0 text-sm text-[#5C6470] whitespace-nowrap truncate">
              <span className="shrink-0">Jio Vantage</span>
              {currentBreadcrumb.parent && (
                <>
                  <span className="mx-2 text-[#D1D5DB] shrink-0">/</span>
                  <span className="truncate">{currentBreadcrumb.parent}</span>
                </>
              )}
              <span className="mx-2 text-[#D1D5DB] shrink-0">/</span>
              <span className="font-semibold text-[#1A1A1A] truncate">{currentBreadcrumb.label}</span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Active Working Persona View Switcher (Super Admin View <-> Business View) */}
            {basePermissions.availableUserTypes.length > 1 && (
              <div className="hidden sm:flex items-center gap-1.5 shrink-0">
                <span className="hidden xl:inline text-[11px] font-medium text-[#5C6470] whitespace-nowrap">
                  View:
                </span>
                <div className="relative">
                  <select
                    aria-label="Switch workspace view"
                    value={permissions.userType}
                    onChange={(e) => handleSwitchActiveUserType(e.target.value as UserType)}
                    className={`appearance-none h-9 sm:h-8 pl-2.5 pr-7 text-xs font-semibold border rounded-md max-w-[145px] sm:max-w-[165px] focus:outline-none transition-colors cursor-pointer ${
                      permissions.userType === 'super_admin'
                        ? 'bg-[#5A189A]/[0.08] border-[#5A189A]/30 text-[#5A189A] focus:border-[#5A189A]'
                        : 'bg-slate-100 border-slate-300 text-slate-800 focus:border-slate-500'
                    }`}
                  >
                    {basePermissions.availableUserTypes.map((roleOpt) => (
                      <option key={roleOpt} value={roleOpt}>
                        {roleOpt === 'super_admin' ? 'Super Admin View' : 'Business View'}
                      </option>
                    ))}
                  </select>
                  <ChevronDown
                    className={`w-3.5 h-3.5 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 ${
                      permissions.userType === 'super_admin'
                        ? 'text-[#5A189A]'
                        : 'text-slate-600'
                    }`}
                  />
                </div>
              </div>
            )}

            {/* Interactive Active Scope Selector Button */}
            {accessibleScopes.length > 0 && (
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="hidden xl:inline text-[11px] font-medium text-[#5C6470] whitespace-nowrap">
                  Scope:
                </span>
                <div className="relative min-w-0 max-w-[135px] sm:max-w-[185px] xl:max-w-[230px]">
                  <select
                    aria-label="Select active scope"
                    value={activeScope?.scopeId || ''}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      if (nextId === '__create__') {
                        if (permissions.canCreateScope) handleNavigate('create-scope');
                        return;
                      }
                      if (nextId) {
                        selectActiveScope(nextId);
                      }
                    }}
                    className="w-full appearance-none h-9 sm:h-8 pl-2.5 pr-7 text-xs font-semibold bg-[#5A189A]/[0.06] hover:bg-[#5A189A]/[0.1] border border-[#5A189A]/25 rounded-md text-[#1A1A1A] truncate focus:outline-none focus:border-[#5A189A] transition-colors cursor-pointer"
                  >
                    {accessibleScopes.map((s) => (
                      <option key={s.scopeId} value={s.scopeId}>
                        {s.name}
                      </option>
                    ))}
                    {permissions.canCreateScope && (
                      <option value="__create__">+ Create New Scope</option>
                    )}
                  </select>
                  <ChevronDown className="w-3.5 h-3.5 text-[#5A189A] pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
                </div>
              </div>
            )}

            {isPipelineRunning ? (
              <button
                type="button"
                onClick={() => handleNavigate('console')}
                className="inline-flex items-center justify-center gap-1.5 h-9 sm:h-8 px-2.5 sm:px-3.5 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] whitespace-nowrap shrink-0 tabular-nums"
              >
                <span className="w-2 h-2 rounded-full bg-emerald-300 animate-pulse shrink-0" />
                <span className="sm:hidden">
                  {liveProgress?.processedCandidates}/{liveProgress?.totalCandidates}
                </span>
                <span className="hidden sm:inline">
                  Live Progress ({liveProgress?.processedCandidates}/{liveProgress?.totalCandidates})
                </span>
              </button>
            ) : (
              canRunForScope(activeScopeId) && (
                <div className="hidden sm:inline-flex items-center gap-1.5 shrink-0">
                  {activeScopeResumableRun && (
                    <button
                      type="button"
                      disabled={resumingRunId === activeScopeResumableRun.runId}
                      onClick={() => handleResumePipelineRun(activeScopeResumableRun)}
                      className="inline-flex items-center justify-center gap-1 h-8 px-3 text-xs font-semibold bg-amber-600 text-white rounded-md hover:bg-amber-700 disabled:opacity-60 whitespace-nowrap"
                      title={`Resume paused run at ${activeScopeResumableRun.processedCount}/${activeScopeResumableRun.totalCount}`}
                    >
                      <Play className="w-3 h-3" />
                      Resume ({activeScopeResumableRun.processedCount}/
                      {activeScopeResumableRun.totalCount || '?'})
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleNavigate('console')}
                    className="inline-flex items-center justify-center h-8 px-3.5 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] whitespace-nowrap shrink-0"
                  >
                    Run
                  </button>
                </div>
              )
            )}

            <button
              type="button"
              onClick={() => setAssistantOpen((prev) => !prev)}
              aria-label="Toggle Vantage"
              className={`inline-flex items-center justify-center gap-1.5 h-9 sm:h-8 px-2.5 sm:px-3 text-xs font-semibold rounded-md border whitespace-nowrap shrink-0 transition-colors ${
                assistantOpen
                  ? 'bg-[#5A189A] text-white border-[#5A189A]'
                  : 'bg-white text-[#5A189A] border-[#5A189A]/30 hover:bg-[#5A189A]/[0.06]'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Vantage</span>
            </button>
          </div>
        </header>

        <main className="flex-1 px-4 py-4 sm:px-5 sm:py-5 lg:p-6 pb-24 lg:pb-8 max-w-[1440px] w-full mx-auto">
          {toast && (
            <div
              className={`mb-4 px-4 py-2.5 rounded-lg border text-xs font-medium flex items-center justify-between gap-3 ${
                toast.tone === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : toast.tone === 'error'
                    ? 'bg-rose-50 border-rose-200 text-rose-900'
                    : 'bg-white border-slate-200 text-slate-800'
              }`}
            >
              <span>{toast.message}</span>
              <button
                type="button"
                onClick={() => setToast(null)}
                className="text-current opacity-60 hover:opacity-100"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {filters.tab === 'home' && (
            <HomeView
              scopes={accessibleScopes}
              activeScope={activeScope}
              leads={leads}
              contacts={contacts}
              runs={runs}
              rules={rules}
              customSources={customSources}
              mcpConnectors={mcpConnectors}
              config={config}
              aiHealth={aiHealth}
              loadingAiHealth={loadingAiHealth}
              isPipelineRunning={isPipelineRunning}
              canRun={canRunForScope(activeScopeId)}
              canRunScope={canRunForScope}
              canManageScope={canAdminForScope}
              canDownload={permissions.canDownload}
              canCreateScope={permissions.canCreateScope}
              isAdmin={permissions.isAdmin}
              canManageActiveScope={canAdminForScope(activeScopeId)}
              roleLabel={permissions.roleLabel}
              onRefreshAiHealth={() => refreshAiHealth(true)}
              onNavigate={handleNavigate}
              onRunScope={(scope) =>
                executePipeline({ scope, triggerMode: 'daily_batch' })
              }
              resumableRuns={resumablePipelineRuns}
              resumingRunId={resumingRunId}
              onResumeRun={handleResumePipelineRun}
              onDownloadXlsx={async (leadsToExport, contactsToExport, scopesSubset) => {
                if (!permissions.canDownload) {
                  showToast('Download permission is required to export records.', 'error');
                  return;
                }
                if (leadsToExport.length === 0 && contactsToExport.length === 0) {
                  showToast('No leads or contacts available to download yet.', 'info');
                  return;
                }
                try {
                  await apiDownloadXlsx({
                    leads: leadsToExport,
                    contacts: contactsToExport,
                    scopes: scopesSubset.length > 0 ? scopesSubset : accessibleScopes,
                  });
                  showToast(
                    `Downloaded ${leadsToExport.length} lead(s) across ${scopesSubset.length || 1} scope(s) to Excel.`,
                    'success',
                  );
                } catch (err) {
                  showToast(
                    err instanceof Error ? err.message : 'Download failed. Please try again.',
                    'error',
                  );
                }
              }}
              onApplyScopeRemarksPlan={handleApplyScopeRemarksPlan}
            />
          )}

          {/* Unified Section Sub-Navigation Bars for Merged Sidebar Groups */}
          {(filters.tab === 'leads' ||
            filters.tab === 'gate-exceptions' ||
            filters.tab === 'contacts') && (
            <div className="mb-4 flex items-center gap-1 p-1 bg-white border border-[#E5E7EB] rounded-lg overflow-x-auto no-scrollbar w-full sm:w-fit">
              {(
                [
                  { tab: 'leads' as NavTab, label: 'All Leads', count: activeScopeLeadsCount, icon: Database },
                  { tab: 'gate-exceptions' as NavTab, label: 'Needs Review', count: activeScopeReviewCount, icon: AlertTriangle },
                  { tab: 'contacts' as NavTab, label: 'Contacts & Export', count: activeScopeContactsCount, icon: FileSpreadsheet },
                ] as const
              ).map((sub) => {
                const SubIcon = sub.icon;
                const active = filters.tab === sub.tab;
                return (
                  <button
                    key={sub.tab}
                    type="button"
                    onClick={() => handleNavigate(sub.tab)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? 'bg-[#5A189A] text-white'
                        : 'text-[#5C6470] hover:text-[#1A1A1A] hover:bg-[#F5F6F8]'
                    }`}
                  >
                    <SubIcon className="w-3.5 h-3.5 shrink-0" />
                    <span>{sub.label}</span>
                    <span className="font-mono tabular-nums opacity-80">({sub.count})</span>
                  </button>
                );
              })}
            </div>
          )}

          {(filters.tab === 'scopes' ||
            filters.tab === 'scope-detail' ||
            filters.tab === 'create-scope') && (
            <div className="mb-4 flex items-center gap-1 p-1 bg-white border border-[#E5E7EB] rounded-lg overflow-x-auto no-scrollbar w-full sm:w-fit">
              {(
                [
                  { tab: 'scopes' as NavTab, label: 'All Scopes', icon: Layers, visible: true },
                  { tab: 'scope-detail' as NavTab, label: 'Active Scope', icon: FolderKanban, visible: Boolean(activeScope) },
                  { tab: 'create-scope' as NavTab, label: 'New Scope', icon: PlusCircle, visible: permissions.canCreateScope },
                ] as const
              )
                .filter((sub) => sub.visible)
                .map((sub) => {
                  const SubIcon = sub.icon;
                  const active = filters.tab === sub.tab;
                  return (
                    <button
                      key={sub.tab}
                      type="button"
                      onClick={() => handleNavigate(sub.tab)}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        active
                          ? 'bg-[#5A189A] text-white'
                          : 'text-[#5C6470] hover:text-[#1A1A1A] hover:bg-[#F5F6F8]'
                      }`}
                    >
                      <SubIcon className="w-3.5 h-3.5 shrink-0" />
                      <span>{sub.label}</span>
                    </button>
                  );
                })}
            </div>
          )}

          {(filters.tab === 'sources' ||
            filters.tab === 'rules' ||
            filters.tab === 'mcp-connectors') && (
            <div className="mb-4 flex items-center gap-1 p-1 bg-white border border-[#E5E7EB] rounded-lg overflow-x-auto no-scrollbar w-full sm:w-fit">
              {(
                [
                  { tab: 'sources' as NavTab, label: 'Lead Sources', icon: PlayCircle, visible: true },
                  { tab: 'rules' as NavTab, label: 'Qualification Rules', icon: Scale, visible: canAdminAnyScope },
                  { tab: 'mcp-connectors' as NavTab, label: 'MCP Connectors', icon: Plug, visible: true },
                ] as const
              )
                .filter((sub) => sub.visible)
                .map((sub) => {
                  const SubIcon = sub.icon;
                  const active = filters.tab === sub.tab;
                  return (
                    <button
                      key={sub.tab}
                      type="button"
                      onClick={() => handleNavigate(sub.tab)}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        active
                          ? 'bg-[#5A189A] text-white'
                          : 'text-[#5C6470] hover:text-[#1A1A1A] hover:bg-[#F5F6F8]'
                      }`}
                    >
                      <SubIcon className="w-3.5 h-3.5 shrink-0" />
                      <span>{sub.label}</span>
                    </button>
                  );
                })}
            </div>
          )}

          {filters.tab === 'create-scope' &&
            (permissions.canCreateScope ? (
              <CreateScopeView
                config={config}
                isAdmin={permissions.isAdmin}
                existingConnectors={mcpConnectors}
                onCancel={() => handleNavigate('scopes')}
                onCreateScope={async ({
                  scope,
                  rules: draftRules,
                  customSources: draftSources,
                  mcpConnectors: draftMcpConnectors = [],
                  launchImmediately,
                }) => {
                  const newScopeId = await createHarvestScopeWithResources({
                    ownerId: uid,
                    scope,
                    rules: draftRules.map((r) => ({ ...r, isDeleted: false })),
                    customSources: draftSources,
                  });

                  let attachedMcpCount = 0;
                  for (const item of draftMcpConnectors) {
                    const targetScopeId =
                      item.connector.scopeId === 'ALL' && permissions.isAdmin
                        ? 'ALL'
                        : newScopeId;
                    try {
                      const savedMcpId = await saveMcpConnector(uid, {
                        ...item.connector,
                        scopeId: targetScopeId,
                      });
                      if (item.connector.authType !== 'none' && item.localAuthToken) {
                        setMcpConnectorToken(savedMcpId, item.localAuthToken);
                      }
                      attachedMcpCount += 1;
                    } catch {
                      // Non-fatal if an individual optional MCP attachment fails
                    }
                  }

                  await updateDailyConfig(uid, { activeScopeId: newScopeId });
                  if (attachedMcpCount > 0) {
                    showToast(
                      `Created "${scope.name}" and attached ${attachedMcpCount} MCP connector${attachedMcpCount === 1 ? '' : 's'}.`,
                      'success',
                    );
                  }

                  if (launchImmediately) {
                    const createdScope: HarvestScopeRecord = {
                      ...scope,
                      scopeId: newScopeId,
                      ownerId: uid,
                    };
                    const createdRules: GateRuleRecord[] = draftRules.map((r, idx) => ({
                      ...r,
                      ruleId: `draft_rule_${idx}`,
                      ownerId: uid,
                      scopeId: newScopeId,
                      isDeleted: false,
                    }));
                    const createdCustomSources: CustomSourceRecord[] = draftSources.map((s, idx) => ({
                      ...s,
                      sourceId: `draft_src_${idx}`,
                      ownerId: uid,
                      scopeId: newScopeId,
                    }));
                    await executePipeline({
                      scope: createdScope,
                      triggerMode: 'daily_batch',
                      overrideRules: createdRules,
                      overrideCustomSources: createdCustomSources,
                    });
                  } else {
                    setJustCreatedScopeId(newScopeId);
                    handleNavigate('scope-detail', { scopeId: newScopeId });
                  }
                }}
              />
            ) : (
              <div className="bg-white border border-[#E5E7EB] rounded-lg p-8 text-center text-sm text-[#5C6470]">
                Active workspace access is required to create new harvest scopes.
              </div>
            ))}

          {filters.tab === 'scopes' && (
            <ScopesView
              scopes={scopes}
              activeScopeId={activeScopeId}
              leads={leads}
              contacts={contacts}
              runs={runs}
              rules={rules}
              filters={filters}
              activeFilterCount={activeFilterCount}
              isPipelineRunning={isPipelineRunning}
              canRun={canRunAnyScope}
              canRunScope={canRunForScope}
              canCreateScope={permissions.canCreateScope}
              canDownload={permissions.canDownload}
              isAdmin={permissions.isAdmin}
              canManageScope={canAdminForScope}
              canDeleteScope={(scopeId) => permissions.isAdmin || ownedScopeIds.has(scopeId)}
              onSelectScope={(scopeId) => {
                selectActiveScope(scopeId);
                const target = scopes.find((s) => s.scopeId === scopeId);
                if (target) showToast(`Switched active scope to "${target.name}".`, 'info');
              }}
              onUpdateFilters={handleUpdateFilters}
              onResetFilters={resetFilters}
              onCopyLink={copyShareableLink}
              onNavigate={handleNavigate}
              onToggleStatus={async (scope) => {
                if (!canAdminForScope(scope.scopeId)) return;
                try {
                  const nextStatus = scope.status === 'active' ? 'paused' : 'active';
                  await updateHarvestScope(scope.scopeId, { status: nextStatus });
                  showToast(
                    `${scope.name} ${nextStatus === 'active' ? 'activated' : 'paused'}.`,
                    'success',
                  );
                } catch (err) {
                  showToast(
                    err instanceof Error ? err.message : 'Could not update scope status.',
                    'error',
                  );
                }
              }}
              onDeleteScope={async (scope) => {
                if (!permissions.isAdmin && !ownedScopeIds.has(scope.scopeId)) return;
                try {
                  await deleteHarvestScope(scope.scopeId);
                  showToast(`Deleted scope "${scope.name}".`, 'info');
                } catch (err) {
                  showToast(
                    err instanceof Error ? err.message : 'Could not delete scope.',
                    'error',
                  );
                }
              }}
              onRunScope={(scope) =>
                executePipeline({ scope, triggerMode: 'daily_batch' })
              }
              onDownloadAllScopes={handleDownloadAllScopesXlsx}
              onSyncDatabases={async () => {
                await handleSyncDatabases();
              }}
            />
          )}

          {filters.tab === 'scope-detail' && (
            <ScopeDetailView
              scope={activeScope}
              rules={rules}
              customSources={customSources}
              leads={leads}
              runs={runs}
              config={config}
              isPipelineRunning={isPipelineRunning}
              canRun={canRunForScope(activeScope?.scopeId)}
              isAdmin={canAdminForScope(activeScope?.scopeId)}
              autoAuditOnMount={Boolean(
                activeScope && justCreatedScopeId === activeScope.scopeId,
              )}
              onAutoAuditConsumed={() => setJustCreatedScopeId('')}
              onUpdateScope={async (scopeId, updates) => {
                if (!canAdminForScope(scopeId)) return;
                try {
                  await updateHarvestScope(scopeId, updates);
                } catch (err) {
                  const msg = err instanceof Error ? err.message : 'Could not save scope changes.';
                  showToast(msg, 'error');
                  throw err;
                }
              }}
              onToggleRule={async (rule) => {
                if (!canAdminForScope(rule.scopeId)) return;
                try {
                  await saveGateRule(uid, { ...rule, enabled: !rule.enabled });
                } catch (err) {
                  showToast(
                    err instanceof Error ? err.message : 'Could not toggle rule.',
                    'error',
                  );
                }
              }}
              onSaveRule={async (rule) => {
                if (!canAdminForScope(rule.scopeId)) return;
                try {
                  await saveGateRule(uid, rule);
                  showToast(
                    rule.ruleId ? `Updated rule ${rule.code}.` : `Added rule ${rule.code}.`,
                    'success',
                  );
                } catch (err) {
                  const msg = err instanceof Error ? err.message : 'Could not save rule.';
                  showToast(msg, 'error');
                  throw err;
                }
              }}
              onDeleteRule={async (ruleId) => {
                const target = rules.find((r) => r.ruleId === ruleId);
                if (!target || !canAdminForScope(target.scopeId)) return;
                try {
                  await deleteGateRule(target);
                  showToast(`Removed rule ${target.code}.`, 'info');
                } catch (err) {
                  const msg = err instanceof Error ? err.message : 'Could not remove rule.';
                  showToast(msg, 'error');
                  throw err;
                }
              }}
              onSaveCustomSource={async (src) => {
                if (!canAdminForScope(src.scopeId)) return;
                const existing = src.sourceId
                  ? customSources.find((c) => c.sourceId === src.sourceId)
                  : undefined;
                try {
                  await saveCustomSource(uid, {
                    ...src,
                    jsonArrayPath: existing?.jsonArrayPath ?? '',
                    jsonWebsiteField: existing?.jsonWebsiteField ?? 'website',
                    jsonNameField: existing?.jsonNameField ?? 'name',
                    jsonCityField: existing?.jsonCityField ?? 'city',
                    cssLinkSelector: existing?.cssLinkSelector ?? '',
                    manualListText: src.manualListText ?? existing?.manualListText ?? '',
                  });
                  showToast(
                    src.sourceId ? `Updated source "${src.name}".` : `Added source "${src.name}".`,
                    'success',
                  );
                } catch (err) {
                  const msg = err instanceof Error ? err.message : 'Could not save source URL.';
                  showToast(msg, 'error');
                  throw err;
                }
              }}
              onDeleteCustomSource={async (sourceId) => {
                const target = customSources.find((c) => c.sourceId === sourceId);
                if (!target || !canAdminForScope(target.scopeId)) return;
                try {
                  await deleteCustomSource(sourceId);
                  showToast(`Removed source "${target.name}".`, 'info');
                } catch (err) {
                  const msg = err instanceof Error ? err.message : 'Could not delete source.';
                  showToast(msg, 'error');
                  throw err;
                }
              }}
              onApplyAiRecommendations={async ({
                scopeId,
                scopeUpdates,
                rulesMode,
                rulesToAdd,
                customSourcesToAdd,
              }) => {
                if (!canAdminForScope(scopeId)) return;
                try {
                  await updateHarvestScope(scopeId, scopeUpdates);

                  const existingScopeRules = rules.filter(
                    (r) => r.scopeId === scopeId && !r.isDeleted,
                  );
                  if (rulesMode === 'replace') {
                    for (const existing of existingScopeRules) {
                      await deleteGateRule(existing);
                    }
                  }

                  const existingNameKeys = new Set(
                    rulesMode === 'merge'
                      ? existingScopeRules.map(
                          (r) => `${r.category}:${r.name.trim().toLowerCase()}`,
                        )
                      : [],
                  );
                  const usedCodes = new Set(
                    rulesMode === 'merge'
                      ? existingScopeRules
                          .map((r) => String(r.code || '').trim().toUpperCase())
                          .filter(Boolean)
                      : [],
                  );
                  let addedRules = 0;
                  let sortCursor =
                    rulesMode === 'merge'
                      ? existingScopeRules.reduce((max, r) => Math.max(max, r.sortOrder || 0), 0) + 10
                      : 10;
                  for (const rule of rulesToAdd) {
                    const nameKey = `${rule.category}:${rule.name.trim().toLowerCase()}`;
                    if (existingNameKeys.has(nameKey)) continue;
                    existingNameKeys.add(nameKey);
                    const allocatedCode = allocateUniqueRuleCode(
                      rule.category,
                      rule.code,
                      usedCodes,
                    );
                    await saveGateRule(uid, {
                      scopeId,
                      category: rule.category,
                      code: allocatedCode,
                      name: rule.name,
                      description: rule.description,
                      purposeCode: rule.purposeCode,
                      billingModel: rule.billingModel,
                      sortOrder: sortCursor,
                      enabled: rule.enabled,
                      isBuiltIn: false,
                      isDeleted: false,
                    });
                    sortCursor += 10;
                    addedRules += 1;
                  }

                  const existingSourceUrls = new Set(
                    customSources
                      .filter((c) => c.scopeId === scopeId)
                      .map((c) => normalizeSourceUrlKey(c.endpointUrl))
                      .filter(Boolean),
                  );
                  let addedSources = 0;
                  for (const src of customSourcesToAdd) {
                    const normUrl = normalizeSourceUrlKey(src.endpointUrl);
                    if (!normUrl || existingSourceUrls.has(normUrl)) continue;
                    existingSourceUrls.add(normUrl);
                    await saveCustomSource(uid, {
                      scopeId,
                      name: src.name,
                      accessPattern: src.accessPattern,
                      endpointUrl: src.endpointUrl,
                      enabled: true,
                      jsonArrayPath: '',
                      jsonWebsiteField: 'website',
                      jsonNameField: 'name',
                      jsonCityField: 'city',
                      cssLinkSelector: '',
                      manualListText: '',
                    });
                    addedSources += 1;
                  }

                  const parts: string[] = ['scope config updated'];
                  if (addedRules > 0) parts.push(`${addedRules} rule(s) applied`);
                  if (addedSources > 0) parts.push(`${addedSources} source URL(s) added`);
                  showToast(`AI recommendations applied: ${parts.join(', ')}.`, 'success');
                } catch (err) {
                  const msg =
                    err instanceof Error ? err.message : 'Could not apply AI recommendations.';
                  showToast(msg, 'error');
                  throw err;
                }
              }}
              onRunScope={(scope) =>
                executePipeline({ scope, triggerMode: 'daily_batch' })
              }
              onReAuditAndEnrichScope={handleReAuditAndEnrichScope}
              canDeleteLead={canDeleteLead}
              deletingLeadIds={deletingLeadIds}
              bulkDeleteProgress={bulkDeleteProgress}
              onDeleteLead={handleDeleteLead}
              onDeleteLeadsBulk={handleDeleteLeadsBulk}
              onSelectLead={handleSelectLead}
              onNavigate={handleNavigate}
            />
          )}

          {filters.tab === 'console' &&
            (canRunAnyScope ? (
              <DailyConsoleView
                scopes={scopes}
                activeScopeId={activeScopeId}
                leads={leads}
                mcpConnectors={mcpConnectors}
                progress={liveProgress}
                canRun={canRunForScope(activeScopeId)}
                onSelectActiveScope={selectActiveScope}
                onLaunchDailyBatch={(scope) =>
                  executePipeline({
                    scope,
                    triggerMode: 'daily_batch',
                    stageMode: 'full_pipeline',
                  })
                }
                onLaunchManualBatch={(scope, manualText) =>
                  executePipeline({
                    scope,
                    triggerMode: 'manual_domains',
                    manualInput: manualText,
                  })
                }
                onLaunchStageRun={(scope, stageMode, opts) =>
                  executePipeline({
                    scope,
                    triggerMode: 'stage_run',
                    stageMode,
                    reprocessCompleted: opts?.reprocessCompleted,
                    skipAlreadyEnriched: opts?.skipAlreadyEnriched,
                    useApplicableMcpConnectors: opts?.useApplicableMcpConnectors ?? true,
                  })
                }
                onLaunchUploadedLeadsStage2={(scope, candidates, opts) =>
                  executePipeline({
                    scope,
                    triggerMode: 'uploaded_stage2',
                    stageMode:
                      opts.mode === 'from_stage_2_to_4' ? 'from_stage_2_to_4' : 'stage_2_crawl',
                    uploadedCandidates: candidates,
                    importOnly: opts.mode === 'import_only',
                    useApplicableMcpConnectors: opts.useApplicableMcpConnectors ?? true,
                  })
                }
                onStopRun={() => abortRef.current?.abort()}
                resumableRuns={resumablePipelineRuns}
                resumingRunId={resumingRunId}
                onResumeRun={handleResumePipelineRun}
                onDismissResumableRun={handleDismissResumableRun}
                onNavigate={handleNavigate}
              />
            ) : (
              <div className="bg-white border border-[#E5E7EB] rounded-lg p-8 text-center space-y-3">
                <p className="text-sm text-[#5C6470]">
                  Run permission is required to start new lead searches. You can browse all existing leads and contacts.
                </p>
                <button
                  type="button"
                  onClick={() => handleNavigate('leads')}
                  className="px-4 py-2 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074]"
                >
                  Open All Leads
                </button>
              </div>
            ))}

          {filters.tab === 'audit-trail' && (
            <AuditTrailView
              key={activeScopeId || 'no-scope'}
              scopes={scopes}
              runs={runs}
              leads={leads}
              activeScopeId={activeScopeId}
              filters={filters}
              activeFilterCount={activeFilterCount}
              canRun={canRunForScope(filters.scopeId || activeScopeId)}
              isPipelineRunning={isPipelineRunning}
              canDeleteLead={canDeleteLead}
              deletingLeadIds={deletingLeadIds}
              bulkDeleteProgress={bulkDeleteProgress}
              onUpdateFilters={handleUpdateFilters}
              onResetFilters={resetFilters}
              onCopyLink={copyShareableLink}
              onSelectLead={handleSelectLead}
              onDeleteLead={handleDeleteLead}
              onDeleteLeadsBulk={handleDeleteLeadsBulk}
              onReAuditAndEnrichLeads={handleReAuditAndEnrichLeads}
            />
          )}

          {filters.tab === 'leads' && (
            <LeadMasterView
              leads={leads}
              scopes={scopes}
              runs={runs}
              activeScopeId={activeScopeId}
              filters={filters}
              activeFilterCount={activeFilterCount}
              canDownload={permissions.canDownload}
              canRun={canRunForScope(filters.scopeId || activeScopeId)}
              canRunScope={canRunForScope}
              isAdmin={permissions.isAdmin}
              canDeleteLead={canDeleteLead}
              isPipelineRunning={isPipelineRunning}
              enrichingLeadIds={enrichingLeadIds}
              deletingLeadIds={deletingLeadIds}
              bulkEnrichProgress={bulkEnrichProgress}
              bulkDeleteProgress={bulkDeleteProgress}
              onUpdateFilters={handleUpdateFilters}
              onResetFilters={resetFilters}
              onCopyLink={copyShareableLink}
              onSelectLead={handleSelectLead}
              onEnrichLead={handleEnrichLeadDirect}
              onEnrichPendingLeads={handleEnrichPendingLeads}
              onStopBatchEnrich={handleStopBatchEnrich}
              resumableBatchEnrichJobs={resumableBatchEnrichJobs}
              onResumeBatchEnrich={handleResumeBatchEnrich}
              onDeleteLead={handleDeleteLead}
              onDeleteLeadsBulk={handleDeleteLeadsBulk}
              onReAuditAndEnrichLeads={handleReAuditAndEnrichLeads}
              onDownloadAllScopes={handleDownloadAllScopesXlsx}
              onExportFiltered={async (filteredLeads) => {
                if (!permissions.canDownload) {
                  showToast('Download permission is required to export records.', 'error');
                  return;
                }
                if (filteredLeads.length === 0) {
                  showToast('No matching leads to download yet.', 'info');
                  return;
                }
                try {
                  const leadIds = new Set(filteredLeads.map((l) => l.leadId));
                  const matchingContacts = contacts.filter((c) => leadIds.has(c.leadId));
                  await apiDownloadXlsx({ leads: filteredLeads, contacts: matchingContacts, scopes });
                  showToast(`Downloaded ${filteredLeads.length} lead(s) to Excel.`, 'success');
                } catch (err) {
                  showToast(
                    err instanceof Error ? err.message : 'Download failed. Please try again.',
                    'error',
                  );
                }
              }}
            />
          )}

          {filters.tab === 'gate-exceptions' && (
            <GateExceptionsView
              leads={leads}
              scopes={scopes}
              runs={runs}
              activeScopeId={activeScopeId}
              filters={filters}
              activeFilterCount={activeFilterCount}
              isPipelineRunning={isPipelineRunning}
              canRun={canRunForScope(activeScopeId)}
              enrichingLeadIds={enrichingLeadIds}
              onUpdateFilters={handleUpdateFilters}
              onResetFilters={resetFilters}
              onCopyLink={copyShareableLink}
              onSelectLead={handleSelectLead}
              onEnrichLead={handleEnrichLeadDirect}
              onReAuditLead={(lead) => {
                const scope = scopes.find((s) => s.scopeId === lead.scopeId) || activeScope;
                if (!scope) {
                  showToast('No active scope available to re-audit this lead.', 'error');
                  return;
                }
                executePipeline({
                  scope,
                  triggerMode: 'single_reenrich',
                  manualInput: `${lead.companyName} | ${lead.domain}`,
                  forceEnrichAll: false,
                });
              }}
            />
          )}

          {filters.tab === 'contacts' && (
            <ContactsExportView
              contacts={contacts}
              leads={leads}
              scopes={scopes}
              runs={runs}
              activeScopeId={activeScopeId}
              filters={filters}
              activeFilterCount={activeFilterCount}
              canDownload={permissions.canDownload}
              isAdmin={permissions.isAdmin}
              onUpdateFilters={handleUpdateFilters}
              onResetFilters={resetFilters}
              onCopyLink={copyShareableLink}
              onSelectLead={handleSelectLead}
              onExportAllScopesXlsx={handleDownloadAllScopesXlsx}
              onExportXlsx={async (leadsToExport, contactsToExport) => {
                if (!permissions.canDownload) {
                  showToast('Download permission is required to export contacts.', 'error');
                  return;
                }
                if (leadsToExport.length === 0 && contactsToExport.length === 0) {
                  showToast('No contacts or leads available to download yet.', 'info');
                  return;
                }
                try {
                  await apiDownloadXlsx({ leads: leadsToExport, contacts: contactsToExport, scopes });
                  const exportedCompaniesCount = buildCompanyContactRows(
                    leadsToExport,
                    contactsToExport,
                    { includeLeadsWithoutContacts: true, includeLeadsWithDirectChannels: true },
                  ).length;
                  showToast(
                    `Downloaded ${exportedCompaniesCount} ${exportedCompaniesCount === 1 ? 'company' : 'companies'} (${contactsToExport.length} contact${contactsToExport.length === 1 ? '' : 's'}) to Excel.`,
                    'success',
                  );
                } catch (err) {
                  showToast(
                    err instanceof Error ? err.message : 'Download failed. Please try again.',
                    'error',
                  );
                }
              }}
            />
          )}

          {filters.tab === 'sources' && (
            <SourceCatalogView
              scopes={scopes}
              selectedScopeId={activeScopeId}
              customSources={customSources}
              isPipelineRunning={isPipelineRunning}
              canRun={canRunForScope(activeScopeId)}
              isAdmin={canAdminForScope(activeScopeId)}
              onSelectScope={selectActiveScope}
              onUpdateScopeSources={async (scopeId, updates) => {
                if (!canAdminForScope(scopeId)) return;
                try {
                  await updateHarvestScope(scopeId, updates);
                } catch (err) {
                  showToast(
                    err instanceof Error ? err.message : 'Could not update lead sources.',
                    'error',
                  );
                }
              }}
              onSaveCustomSource={async (src) => {
                if (!canAdminForScope(src.scopeId)) return;
                await saveCustomSource(uid, src);
              }}
              onDeleteCustomSource={async (sourceId) => {
                const target = customSources.find((c) => c.sourceId === sourceId);
                if (!canAdminForScope(target?.scopeId)) return;
                await deleteCustomSource(sourceId);
              }}
              onHarvestSingleSource={(scope, sourceId) =>
                executePipeline({
                  scope,
                  triggerMode: 'source_harvest',
                  overrideSourceIds: [sourceId],
                })
              }
              onToast={showToast}
            />
          )}

          {filters.tab === 'mcp-connectors' && (
            <McpConnectorsView
              scopes={scopes}
              activeScopeId={activeScopeId}
              leads={leads}
              connectors={mcpConnectors}
              config={config}
              isAdmin={permissions.isAdmin}
              canManageScope={canAdminForScope}
              onSaveConnector={async (connector) => {
                if (connector.scopeId === 'ALL' && !permissions.isAdmin) {
                  throw new Error('Global Admin access is required for workspace-wide MCP connectors.');
                }
                if (
                  connector.scopeId !== 'ALL' &&
                  !canAdminForScope(connector.scopeId)
                ) {
                  throw new Error('Scope Admin access is required to manage connectors for this scope.');
                }
                return saveMcpConnector(uid, connector);
              }}
              onDeleteConnector={async (connectorId) => {
                const target = mcpConnectors.find((c) => c.connectorId === connectorId);
                if (!target) return;
                if (target.scopeId === 'ALL' && !permissions.isAdmin) return;
                if (target.scopeId !== 'ALL' && !canAdminForScope(target.scopeId)) return;
                await deleteMcpConnector(connectorId);
              }}
              onToast={showToast}
            />
          )}

          {filters.tab === 'ai-settings' &&
            (permissions.isAdmin ? (
              <AiSettingsView
                config={config}
                aiHealth={aiHealth}
                loadingAiHealth={loadingAiHealth}
                scopes={scopes}
                rules={rules}
                onRefreshAiHealth={() => refreshAiHealth(true)}
                onUpdateConfig={async (updates) => {
                  try {
                    await updateDailyConfig(uid, updates);
                    showToast('AI policy updated.', 'success');
                  } catch (err) {
                    showToast(
                      err instanceof Error ? err.message : 'Could not save AI settings.',
                      'error',
                    );
                  }
                }}
              />
            ) : (
              <div className="bg-white border border-[#E5E7EB] rounded-lg p-8 text-center text-sm text-[#5C6470]">
                Administrator access is required to modify AI model policies.
              </div>
            ))}

          {filters.tab === 'rules' &&
            (canAdminAnyScope ? (() => {
              const rulesScopeId = canAdminForScope(activeScopeId)
                ? activeScopeId
                : scopes.find((s) => canAdminForScope(s.scopeId))?.scopeId || '';
              const rulesScopeLeadCount = leads.filter((l) => l.scopeId === rulesScopeId).length;
              return (
              <GateRuleEngineView
                scopes={scopes.filter((s) => canAdminForScope(s.scopeId))}
                selectedScopeId={rulesScopeId}
                rules={rules}
                scopeLeadsCount={rulesScopeLeadCount}
                canRun={canRunForScope(rulesScopeId)}
                isPipelineRunning={isPipelineRunning}
                onSelectScope={selectActiveScope}
                onSaveRule={async (rule) => {
                  if (!canAdminForScope(rule.scopeId)) return;
                  try {
                    await saveGateRule(uid, rule);
                  } catch (err) {
                    showToast(
                      err instanceof Error ? err.message : 'Could not save rule.',
                      'error',
                    );
                    throw err;
                  }
                }}
                onDeleteRule={async (rule) => {
                  if (!canAdminForScope(rule.scopeId)) return;
                  try {
                    await deleteGateRule(rule);
                    showToast(`Removed rule ${rule.code}.`, 'info');
                  } catch (err) {
                    showToast(
                      err instanceof Error ? err.message : 'Could not remove rule.',
                      'error',
                    );
                  }
                }}
                onRestoreDefaults={async (scope) => {
                  if (!canAdminForScope(scope.scopeId)) return;
                  try {
                    await restoreDefaultRulesForScope(
                      uid,
                      scope.scopeId,
                      scope.templateKey,
                      rules.filter((r) => r.scopeId === scope.scopeId),
                    );
                    showToast(`Restored default rules for ${scope.name}.`, 'success');
                  } catch (err) {
                    showToast(
                      err instanceof Error ? err.message : 'Could not restore default rules.',
                      'error',
                    );
                  }
                }}
                onReAuditAndEnrichScope={handleReAuditAndEnrichScope}
              />
              );
            })() : (
              <div className="bg-white border border-[#E5E7EB] rounded-lg p-8 text-center text-sm text-[#5C6470]">
                Scope Admin or Global Admin access is required to modify gate rules.
              </div>
            ))}

          {filters.tab === 'admin-access' &&
            (permissions.isAdmin ? (
              <AdminAccessView
                grants={accessGrants}
                scopes={scopes}
                currentUserEmail={user.email || ''}
                currentUserUid={uid}
                onToast={showToast}
              />
            ) : (
              <div className="bg-white border border-[#E5E7EB] rounded-lg p-8 text-center text-sm text-[#5C6470]">
                Super Admin access is required to manage team permissions.
              </div>
            ))}

          {filters.tab === 'tech-logs' &&
            (permissions.isAdmin ? (
              <TechLogsView
                activePersona={permissions.userType}
                scopes={scopes}
                runs={runs}
                initialRunId={filters.runId}
                onSyncDatabases={handleSyncDatabases}
                syncingDatabases={syncingDatabases}
                lastSyncReport={lastSyncReport}
                onNavigate={(tab, opts) => {
                  if (opts?.scopeId) handleNavigate(tab, { scopeId: opts.scopeId });
                  else handleNavigate(tab);
                }}
              />
            ) : (
              <div className="bg-white border border-[#E5E7EB] rounded-lg p-8 text-center text-sm text-[#5C6470]">
                Super Admin View is required to inspect technical logs and version management audit history.
              </div>
            ))}
        </main>
      </div>

      {/* Mobile Thumb-Zone Bottom Navigation Bar */}
      <nav
        aria-label="Mobile quick navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur-md border-t border-[#E5E7EB] pb-safe"
      >
        <div className="grid grid-cols-5 h-16 items-center">
          {(
            [
              { tab: 'home', label: 'Home', icon: Home, matchTabs: ['home'] },
              canRunAnyScope
                ? { tab: 'console', label: 'Run', icon: Terminal, matchTabs: ['console'] }
                : { tab: 'contacts', label: 'Contacts', icon: FileSpreadsheet, matchTabs: ['contacts'] },
              {
                tab: 'leads',
                label: 'Leads',
                icon: Database,
                matchTabs: canRunAnyScope
                  ? ['leads', 'gate-exceptions', 'contacts']
                  : ['leads', 'gate-exceptions'],
              },
              { tab: 'scopes', label: 'Scopes', icon: Layers, matchTabs: ['scopes', 'scope-detail', 'create-scope'] },
            ] as Array<{ tab: NavTab; label: string; icon: typeof Home; matchTabs: NavTab[] }>
          ).map((item, idx) => {
            const Icon = item.icon;
            const active = item.matchTabs.includes(filters.tab);
            return (
              <button
                key={`${item.tab}-${idx}`}
                type="button"
                onClick={() => handleMobileNavigate(item.tab)}
                className={`flex flex-col items-center justify-center min-h-[48px] gap-1 transition-colors ${
                  active ? 'text-[#5A189A]' : 'text-[#5C6470]'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="text-[10px] font-medium leading-none">{item.label}</span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            className={`flex flex-col items-center justify-center min-h-[48px] gap-1 transition-colors ${
              mobileMenuOpen ||
              ['audit-trail', 'sources', 'rules', 'mcp-connectors', 'ai-settings', 'admin-access', 'tech-logs'].includes(filters.tab)
                ? 'text-[#5A189A]'
                : 'text-[#5C6470]'
            }`}
          >
            <Menu className="w-5 h-5" />
            <span className="text-[10px] font-medium leading-none">More</span>
          </button>
        </div>
      </nav>

      {/* 6-Tab Executive Record Inspector Drawer */}
      <LeadInspectorDrawer
        lead={selectedLead}
        scope={
          selectedLead
            ? scopes.find((s) => s.scopeId === selectedLead.scopeId) || activeScope
            : activeScope
        }
        refreshKey={dossierRefreshKey}
        isPipelineRunning={isPipelineRunning}
        isEnriching={Boolean(selectedLead && enrichingLeadIds[selectedLead.leadId])}
        canRun={canRunForScope(selectedLead?.scopeId)}
        canDelete={canDeleteLead(selectedLead)}
        mcpConnectors={mcpConnectors}
        onClose={() => setSelectedLeadId(null)}
        onEnrichLeadDirect={handleEnrichLeadDirect}
        onReAuditAndEnrichLead={(lead) => {
          setSelectedLeadId(null);
          handleReAuditAndEnrichLeads([lead], {
            stageMode: 'from_stage_3_to_4',
            skipAlreadyEnriched: false,
            label: lead.companyName,
          });
        }}
        onReEnrichLead={(lead) => {
          const scope = scopes.find((s) => s.scopeId === lead.scopeId) || activeScope;
          if (!scope) {
            showToast('No active scope available to re-check this website.', 'error');
            return;
          }
          setSelectedLeadId(null);
          executePipeline({
            scope,
            triggerMode: 'single_reenrich',
            manualInput: `${lead.companyName} | ${lead.domain}`,
            forceEnrichAll: false,
          });
        }}
        onDeleteLead={handleDeleteLead}
        onUpdateLifecycle={async (
          leadId: string,
          updates: {
            lifecycleStage?: LeadLifecycleStage;
            lifecycleNotes?: string;
            crmExternalUrl?: string;
          },
        ) => {
          const targetLead = leads.find((l) => l.leadId === leadId);
          if (!canRunForScope(targetLead?.scopeId)) return;
          try {
            await updateLeadLifecycle(leadId, updates);
            showToast('Lead lifecycle updated.', 'success');
          } catch (err) {
            showToast(
              err instanceof Error ? err.message : 'Could not update lead lifecycle.',
              'error',
            );
          }
        }}
        onRunMcpTool={handleRunMcpToolOnLead}
        onOpenMcpHub={() => handleNavigate('mcp-connectors')}
      />

      {/* Scope-Aware AI Chatbot Assistant */}
      <ScopeAssistantDrawer
        isOpen={assistantOpen}
        onOpenChange={setAssistantOpen}
        context={assistantContext}
        availableUserTypes={basePermissions.availableUserTypes}
        onSwitchUserType={handleSwitchActiveUserType}
        modelPolicy={config || undefined}
        onGetAuthToken={async () => (user ? user.getIdToken() : null)}
        onExecuteAction={handleExecuteAssistantAction}
        onRevertCodeFile={async (filePath, previousContent) => {
          if (!user || !permissions.canEditCode) {
            return { ok: false, message: 'Super Admin View is required.' };
          }
          const token = await user.getIdToken();
          const res = await apiFetchJson<WorkspaceCodeApplyResponse>(
            '/api/assistant/workspace/apply',
            {
              method: 'POST',
              extraHeaders: {
                Authorization: `Bearer ${token}`,
                'X-Active-Persona': permissions.userType,
              },
              body: {
                filePath,
                mode: 'revert',
                activeUserType: permissions.userType,
                fullContent: previousContent,
              },
            },
          );
          if (res.ok) showToast(res.message, 'info');
          return { ok: res.ok, message: res.message, filePath: res.filePath };
        }}
      />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <PortalShell />
    </ErrorBoundary>
  );
}
