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
  PlayCircle,
  Plug,
  PlusCircle,
  RefreshCw,
  Scale,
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
import { useUrlFilters } from './hooks/useUrlFilters.ts';
import { auth, db, googleProvider, handleFirestoreError, OperationType } from './lib/firebase.ts';
import {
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
  toDateSafe,
  updateAccessGrant,
  updateDailyConfig,
  updateHarvestScope,
  updateLeadLifecycle,
} from './lib/firestoreStore.ts';
import { getMcpConnectorToken } from './lib/mcpSecrets.ts';
import {
  enrichPendingLeadsBatch,
  enrichSingleLeadDirect,
  runHarvestPipeline,
  type LivePipelineProgress,
} from './lib/pipelineRunner.ts';
import { apiDownloadProductDoc, apiDownloadXlsx, apiFetchJson } from './lib/safeJson.ts';
import { BUILTIN_DISCOVERY_SOURCES } from './shared/catalog.ts';
import { getApplicableMcpConnectorsForScope } from './shared/mcpApplicability.ts';
import type {
  AccessGrantRecord,
  AiHealthStatus,
  AssistantAction,
  AssistantScopeContext,
  AssistantTabId,
  CustomSourceRecord,
  DailyConfigRecord,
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
    title: 'Lead Generation',
    items: [
      { tab: 'home', label: 'Home', icon: Home },
      { tab: 'console', label: 'Find Leads', icon: Terminal, requiresRun: true },
      { tab: 'leads', label: 'All Leads', icon: Database },
      { tab: 'contacts', label: 'Contacts & Export', icon: FileSpreadsheet },
    ],
  },
  {
    title: 'Campaign Setup',
    items: [
      { tab: 'scopes', label: 'Target Scopes', icon: Layers },
      { tab: 'create-scope', label: 'Create Scope', icon: PlusCircle, requiresCreateScope: true },
      { tab: 'scope-detail', label: 'Scope Overview', icon: FolderKanban },
      { tab: 'sources', label: 'Lead Sources', icon: PlayCircle },
      { tab: 'mcp-connectors', label: 'MCP Connectors', icon: Plug },
    ],
  },
  {
    title: 'Review & Settings',
    items: [
      { tab: 'gate-exceptions', label: 'Needs Review', icon: AlertTriangle },
      { tab: 'audit-trail', label: 'Run History', icon: Activity },
      { tab: 'rules', label: 'Qualification Rules', icon: Scale, requiresScopeAdmin: true },
      { tab: 'ai-settings', label: 'AI Settings', icon: Sliders, requiresAdmin: true },
      { tab: 'admin-access', label: 'Team Access', icon: ShieldCheck, requiresAdmin: true },
    ],
  },
];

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
  const [runs, setRuns] = useState<PipelineRunRecord[]>([]);
  const [contacts, setContacts] = useState<LeadContactRecord[]>([]);
  const [accessGrants, setAccessGrants] = useState<AccessGrantRecord[]>([]);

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
  const [bulkEnrichProgress, setBulkEnrichProgress] = useState<{
    completed: number;
    total: number;
    succeeded: number;
    failed: number;
    currentDomain: string;
  } | null>(null);
  const [deletingLeadIds, setDeletingLeadIds] = useState<Record<string, boolean>>({});
  const [bulkDeleteProgress, setBulkDeleteProgress] = useState<{
    completed: number;
    total: number;
    deleted: number;
    failed: number;
    currentLeadId: string;
  } | null>(null);
  const [liveProgress, setLiveProgress] = useState<LivePipelineProgress | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [downloadingProductDoc, setDownloadingProductDoc] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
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
        setRuns([]);
        setRules([]);
        setCustomSources([]);
        setMcpConnectors([]);
        setContacts([]);
        setAccessGrants([]);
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
        if (raw === 'super_admin' || raw === 'tech' || raw === 'business') {
          stored = raw;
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

  // Bootstrap shared workspace & subscribe to Firestore collections strictly after permission check
  // Uses basePermissions so stepping down active working role never breaks live Firestore snapshots
  useEffect(() => {
    if (!authReady || !uid || basePermissions.loading) return;

    if (!basePermissions.hasAccess) {
      setScopes([]);
      setLeads([]);
      setRuns([]);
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
          maxDocs: 50,
          sortFn: (a, b) =>
            (toDateSafe(b.createdAt)?.getTime() || 0) -
            (toDateSafe(a.createdAt)?.getTime() || 0),
          onData: setScopes,
        });

        // 3. Shared Gate Rules
        subscribeScopedCollection<GateRuleRecord>({
          collectionName: 'gateRules',
          maxDocs: 400,
          onData: setRules,
        });

        // 4. Shared Custom Sources
        subscribeScopedCollection<CustomSourceRecord>({
          collectionName: 'customSources',
          maxDocs: 150,
          onData: setCustomSources,
        });

        // 4b. Shared MCP Connectors (workspace-wide 'ALL' + permitted/owned scopes)
        subscribeScopedCollection<McpConnectorRecord>({
          collectionName: 'mcpConnectors',
          maxDocs: 150,
          includeAllSentinel: true,
          onData: setMcpConnectors,
        });

        // 5. Shared Lead Master
        subscribeScopedCollection<LeadMasterRecord>({
          collectionName: 'leads',
          maxDocs: 1000,
          sortFn: (a, b) =>
            (toDateSafe(b.updatedAt)?.getTime() || 0) -
            (toDateSafe(a.updatedAt)?.getTime() || 0),
          onData: setLeads,
        });

        // 6. Shared Pipeline Runs
        subscribeScopedCollection<PipelineRunRecord>({
          collectionName: 'pipelineRuns',
          maxDocs: 80,
          sortFn: (a, b) =>
            (toDateSafe(b.createdAt)?.getTime() || 0) -
            (toDateSafe(a.createdAt)?.getTime() || 0),
          onData: setRuns,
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
    }) => {
      if (!uid) return;
      if (liveProgress?.running) {
        navigateTo('console', { scopeId: params.scope.scopeId });
        showToast('A lead search is already running. Showing live progress.', 'info');
        return;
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

      const activeRulesForScope = rules.filter(
        (r) => r.scopeId === params.scope.scopeId && r.enabled && !r.isDeleted,
      );

      const scopeLeads = leads.filter((l) => l.scopeId === params.scope.scopeId);
      const existingDomains = scopeLeads.map((l) => l.domain).filter(Boolean);

      try {
        await runHarvestPipeline({
          ownerId: uid,
          scope: params.scope,
          config: effectiveConfig,
          activeRules: activeRulesForScope,
          customSources,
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
      }
    },
    [
      uid,
      config,
      liveProgress?.running,
      canRunForScope,
      permissions.hasAccess,
      rules,
      customSources,
      mcpConnectors,
      leads,
      navigateTo,
      refreshContacts,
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
          onProgress: (status) => setBulkEnrichProgress(status),
        });
        setDossierRefreshKey((k) => k + 1);
        await refreshContacts();
        showToast(
          `Qualified lead enrichment finished: ${summary.succeeded} enriched${summary.failed > 0 ? `, ${summary.failed} still pending` : ''}.`,
          summary.succeeded > 0 ? 'success' : 'error',
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Batch enrichment failed.';
        showToast(msg, 'error');
      } finally {
        setBulkEnrichProgress(null);
      }
    },
    [uid, bulkEnrichProgress, canRunForScope, scopes, rules, config, mcpConnectors, refreshContacts, showToast],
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
      if (leadsToProcess.length === 0) return;
      const scopeId = leadsToProcess[0].scopeId;
      const targetScope = scopes.find((s) => s.scopeId === scopeId) || scopes[0] || null;
      if (!targetScope) {
        showToast('No active scope found for the selected leads.', 'error');
        return;
      }
      const sameScopeIds = leadsToProcess
        .filter((l) => l.scopeId === targetScope.scopeId)
        .map((l) => l.leadId);
      if (sameScopeIds.length === 0) return;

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
    [scopes, executePipeline, showToast],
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
        (plan.customSourceUrlsToRemove || []).map((r) =>
          r.endpointUrl.trim().toLowerCase().replace(/\/+$/, ''),
        ),
      );
      for (const cs of scopedCustom) {
        const key = (cs.endpointUrl || '').trim().toLowerCase().replace(/\/+$/, '');
        if (key && removeKeys.has(key)) {
          await deleteCustomSource(cs.sourceId);
        }
      }

      const existingUrlKeys = new Set(
        scopedCustom
          .filter(
            (cs) =>
              !removeKeys.has((cs.endpointUrl || '').trim().toLowerCase().replace(/\/+$/, '')),
          )
          .map((cs) => (cs.endpointUrl || '').trim().toLowerCase().replace(/\/+$/, '')),
      );
      for (const s of plan.customSourcesToAdd || []) {
        const key = s.endpointUrl.trim().toLowerCase().replace(/\/+$/, '');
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
          cssLinkSelector: 'a[href^="http"]',
          manualListText: '',
        });
      }

      const scopedRules = rules.filter((r) => r.scopeId === scopeId && !r.isDeleted);
      const ruleUpdateByCode = new Map(
        (plan.rulesToUpdate || []).map((ru) => [ru.code.trim().toUpperCase(), ru]),
      );
      for (const existingRule of scopedRules) {
        const upd = ruleUpdateByCode.get(existingRule.code.trim().toUpperCase());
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

      const existingCodes = new Set(scopedRules.map((r) => r.code.trim().toUpperCase()));
      let nextSortOrder =
        scopedRules.reduce((max, r) => Math.max(max, r.sortOrder || 0), 0) + 10;
      for (const nr of plan.rulesToAdd || []) {
        const codeKey = nr.code.trim().toUpperCase();
        if (existingCodes.has(codeKey)) continue;
        existingCodes.add(codeKey);
        await saveGateRule(uid, {
          scopeId,
          category: nr.category,
          code: nr.code,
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
      }

      showToast(`Scope "${targetScope.name}" updated from your business remarks.`, 'success');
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
      scopes.find((s) => s.scopeId === filters.scopeId) ||
      scopes.find((s) => s.scopeId === config?.activeScopeId) ||
      scopes[0] ||
      null,
    [scopes, filters.scopeId, config?.activeScopeId],
  );
  const activeScopeId = activeScope?.scopeId || '';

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
      if (patch.scopeId && patch.scopeId !== activeScopeId) {
        if (uid) {
          updateDailyConfig(uid, { activeScopeId: patch.scopeId }).catch(() => {});
        }
        setSelectedLeadId(null);
      }
      updateFilters(patch, options);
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
      if (!basePermissions.availableUserTypes.includes(nextType)) {
        showToast('You do not have access to switch to that role.', 'error');
        return;
      }
      setActiveUserType(nextType);
      if (userEmailLower) {
        try {
          window.localStorage.setItem(`jv_active_user_type:${userEmailLower}`, nextType);
        } catch {
          // ignore storage restrictions
        }
      }
      if (
        nextType !== 'super_admin' &&
        (filters.tab === 'admin-access' || filters.tab === 'ai-settings')
      ) {
        handleNavigate('home');
      }
      const modeName =
        nextType === 'super_admin'
          ? 'Super Admin (Full Control)'
          : nextType === 'tech'
            ? 'Tech User (Code + Scope Mode)'
            : 'Business User (Live App + Own Scopes)';
      showToast(`Now working as ${modeName}.`, 'info');
    },
    [basePermissions.availableUserTypes, userEmailLower, filters.tab, handleNavigate, showToast],
  );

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
              userType:
                g.role === 'admin' && g.allScopes
                  ? 'super_admin'
                  : g.userType === 'tech'
                    ? 'tech'
                    : 'business',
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
        if ((tab === 'admin-access' || tab === 'ai-settings') && !permissions.isAdmin) {
          return { ok: false, message: 'Global Admin rights are required to open this view.' };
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
        await apiDownloadXlsx({ leads: scopeLeads, contacts: scopeContacts });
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
        const role =
          p.role === 'admin' || p.role === 'operator' || p.role === 'viewer'
            ? p.role
            : 'viewer';
        const rawUserType = String(p.userType || '').toLowerCase();
        // Strict RBAC invariant: only Super Admin may hold allScopes === true
        const allScopes =
          rawUserType === 'super_admin' || (role === 'admin' && Boolean(p.allScopes));
        const userType: UserType = allScopes
          ? 'super_admin'
          : rawUserType === 'tech'
            ? 'tech'
            : 'business';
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
              (t): t is UserType => t === 'business' || t === 'tech' || t === 'super_admin',
            )
          : undefined;

        await saveAccessGrant({
          email,
          displayName: String(p.displayName || existingGrant?.displayName || ''),
          role: allScopes ? 'admin' : role,
          userType,
          allowedUserTypes: allScopes ? ['super_admin', 'tech', 'business'] : requestedAllowedUserTypes,
          isActive: true,
          allScopes,
          allowedScopeIds: mergedScopeIds,
          canView: p.canView !== undefined ? Boolean(p.canView) : true,
          canRun: role === 'admin' || allScopes ? true : Boolean(p.canRun),
          canDownload: role === 'admin' || allScopes ? true : Boolean(p.canDownload),
          notes: String(p.notes || existingGrant?.notes || 'Configured via Vantage'),
          grantedByEmail: user.email || 'admin',
          grantedByUid: uid,
        });
        const label = allScopes
          ? 'Super Admin (All Scopes + All 3 Roles)'
          : `${userType === 'tech' ? 'Tech User' : 'Business User'} (${
              role === 'admin' ? 'Scope Admin' : role === 'operator' ? 'Operator' : 'Viewer'
            }) on ${mergedScopeIds.length} scope(s)`;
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
            message:
              basePermissions.availableUserTypes.includes('tech') ||
              basePermissions.availableUserTypes.includes('super_admin')
                ? 'Currently working in Business User mode. Switch to Tech User or Super Admin mode to inspect code.'
                : 'Code inspection is available only for Tech Users and Super Admins.',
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
            message:
              basePermissions.availableUserTypes.includes('tech') ||
              basePermissions.availableUserTypes.includes('super_admin')
                ? 'Currently working in Business User mode. Switch to Tech User or Super Admin mode to edit code.'
                : 'Code changes are available only for Tech Users and Super Admins.',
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

  const isPipelineRunning = Boolean(liveProgress?.running);

  const currentTabLabel =
    NAV_GROUPS.flatMap((g) => g.items).find((i) => i.tab === filters.tab)?.label ||
    'Home';

  const handleMobileNavigate = (tab: NavTab) => {
    handleNavigate(tab);
    setMobileMenuOpen(false);
  };

  const renderNavSections = (isMobile = false) => (
    <nav className="p-3 space-y-5">
      {visibleNavGroups.map((group) => (
        <div key={group.title} className="space-y-1">
          <div className="px-2.5 text-[11px] font-semibold text-[#8A929E]">
            {group.title}
          </div>
          {group.items.map((item) => {
            const Icon = item.icon;
            const active = filters.tab === item.tab;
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
                  Lead Finder &amp; Outreach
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
                <span>Working Role</span>
                {permissions.userType !== basePermissions.baseUserType && (
                  <span className="text-amber-700 normal-case font-medium">Switched</span>
                )}
              </div>
              <div
                className={`grid ${
                  basePermissions.availableUserTypes.length === 2 ? 'grid-cols-2' : 'grid-cols-3'
                } gap-1 bg-[#F5F6F8] p-0.5 rounded-md border border-[#E5E7EB]`}
              >
                {basePermissions.availableUserTypes.map((roleOpt) => {
                  const active = permissions.userType === roleOpt;
                  const shortLabel =
                    roleOpt === 'super_admin'
                      ? 'Admin'
                      : roleOpt === 'tech'
                        ? 'Tech'
                        : 'Business';
                  return (
                    <button
                      key={roleOpt}
                      type="button"
                      onClick={() => handleSwitchActiveUserType(roleOpt)}
                      className={`px-1.5 py-1 text-[11px] font-semibold rounded transition-colors ${
                        active
                          ? roleOpt === 'super_admin'
                            ? 'bg-[#5A189A] text-white'
                            : roleOpt === 'tech'
                              ? 'bg-indigo-600 text-white'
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
                    Switch Working Role
                  </div>
                  <div
                    className={`grid ${
                      basePermissions.availableUserTypes.length === 2
                        ? 'grid-cols-2'
                        : 'grid-cols-3'
                    } gap-1 bg-[#F5F6F8] p-1 rounded-md border border-[#E5E7EB]`}
                  >
                    {basePermissions.availableUserTypes.map((roleOpt) => {
                      const active = permissions.userType === roleOpt;
                      const shortLabel =
                        roleOpt === 'super_admin'
                          ? 'Admin'
                          : roleOpt === 'tech'
                            ? 'Tech'
                            : 'Business';
                      return (
                        <button
                          key={roleOpt}
                          type="button"
                          onClick={() => handleSwitchActiveUserType(roleOpt)}
                          className={`min-h-[36px] px-2 py-1 text-xs font-semibold rounded transition-colors ${
                            active
                              ? roleOpt === 'super_admin'
                                ? 'bg-[#5A189A] text-white'
                                : roleOpt === 'tech'
                                  ? 'bg-indigo-600 text-white'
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
        <header className="bg-white/95 backdrop-blur-md border-b border-[#E5E7EB] px-3 sm:px-5 lg:px-6 h-14 lg:h-auto lg:py-3.5 flex items-center justify-between gap-2.5 lg:gap-6 sticky top-0 z-20">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden min-h-[44px] min-w-[44px] -ml-1.5 flex items-center justify-center text-[#1A1A1A] rounded-md hover:bg-[#F5F6F8] shrink-0"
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

            <div className="hidden lg:block text-sm text-[#5C6470] whitespace-nowrap truncate">
              <span>Jio Vantage</span>
              <span className="mx-2 text-[#D1D5DB]">/</span>
              <span className="font-semibold text-[#1A1A1A]">{currentTabLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-2 min-w-0 shrink">
            {/* Active Working Role Switcher (visible whenever user has 2+ permitted roles) */}
            {basePermissions.availableUserTypes.length > 1 && (
              <div className="hidden sm:flex items-center gap-1.5 shrink-0">
                <span className="hidden xl:inline text-[11px] font-medium text-[#5C6470] whitespace-nowrap">
                  Role:
                </span>
                <div className="relative">
                  <select
                    aria-label="Switch working role"
                    value={permissions.userType}
                    onChange={(e) => handleSwitchActiveUserType(e.target.value as UserType)}
                    className={`appearance-none pl-2.5 pr-7 py-2 lg:py-1.5 text-xs font-semibold border rounded-md focus:outline-none transition-colors cursor-pointer ${
                      permissions.userType === 'super_admin'
                        ? 'bg-[#5A189A]/[0.08] border-[#5A189A]/30 text-[#5A189A] focus:border-[#5A189A]'
                        : permissions.userType === 'tech'
                          ? 'bg-indigo-50 border-indigo-200 text-indigo-800 focus:border-indigo-500'
                          : 'bg-slate-100 border-slate-300 text-slate-800 focus:border-slate-500'
                    }`}
                  >
                    {basePermissions.availableUserTypes.map((roleOpt) => (
                      <option key={roleOpt} value={roleOpt}>
                        {roleOpt === 'super_admin'
                          ? 'Super Admin'
                          : roleOpt === 'tech'
                            ? 'Tech User'
                            : 'Business User'}
                      </option>
                    ))}
                  </select>
                  <ChevronDown
                    className={`w-3.5 h-3.5 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 ${
                      permissions.userType === 'super_admin'
                        ? 'text-[#5A189A]'
                        : permissions.userType === 'tech'
                          ? 'text-indigo-700'
                          : 'text-slate-600'
                    }`}
                  />
                </div>
              </div>
            )}

            {/* Interactive Active Scope Selector Button */}
            {scopes.length > 0 && (
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="hidden md:inline text-[11px] font-medium text-[#5C6470] whitespace-nowrap">
                  Scope:
                </span>
                <div className="relative min-w-0 max-w-[165px] sm:max-w-[240px]">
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
                    className="w-full appearance-none pl-2.5 pr-7 py-2 lg:py-1.5 text-xs font-semibold bg-[#5A189A]/[0.06] hover:bg-[#5A189A]/[0.1] border border-[#5A189A]/25 rounded-md text-[#1A1A1A] truncate focus:outline-none focus:border-[#5A189A] transition-colors cursor-pointer"
                  >
                    {scopes.map((s) => (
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
                className="px-2.5 sm:px-3.5 py-2 lg:py-1.5 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] whitespace-nowrap shrink-0"
              >
                <span className="sm:hidden">
                  {liveProgress?.processedCandidates}/{liveProgress?.totalCandidates}
                </span>
                <span className="hidden sm:inline">
                  Live Progress ({liveProgress?.processedCandidates}/{liveProgress?.totalCandidates})
                </span>
              </button>
            ) : (
              canRunForScope(activeScopeId) && (
                <button
                  type="button"
                  onClick={() => handleNavigate('console')}
                  className="hidden sm:inline-flex px-3.5 py-1.5 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] whitespace-nowrap shrink-0"
                >
                  Run
                </button>
              )
            )}

            <button
              type="button"
              onClick={() => setAssistantOpen((prev) => !prev)}
              aria-label="Toggle Vantage"
              className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-2 lg:py-1.5 text-xs font-semibold rounded-md border whitespace-nowrap shrink-0 transition-colors ${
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
              scopes={scopes}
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
              canCreateScope={permissions.canCreateScope}
              isAdmin={permissions.isAdmin}
              canManageActiveScope={canAdminForScope(activeScopeId)}
              onRefreshAiHealth={() => refreshAiHealth(true)}
              onNavigate={handleNavigate}
              onRunScope={(scope) =>
                executePipeline({ scope, triggerMode: 'daily_batch' })
              }
              onApplyScopeRemarksPlan={handleApplyScopeRemarksPlan}
            />
          )}

          {filters.tab === 'create-scope' &&
            (permissions.canCreateScope ? (
              <CreateScopeView
                config={config}
                existingCustomSources={customSources}
                existingScopes={scopes}
                onCancel={() => handleNavigate('scopes')}
                onCreateScope={async ({
                  scope,
                  rules: draftRules,
                  customSources: draftSources,
                  launchImmediately,
                }) => {
                  const newScopeId = await createHarvestScopeWithResources({
                    ownerId: uid,
                    scope,
                    rules: draftRules.map((r) => ({ ...r, isDeleted: false })),
                    customSources: draftSources,
                  });
                  await updateDailyConfig(uid, { activeScopeId: newScopeId });
                  if (launchImmediately) {
                    const createdScope: HarvestScopeRecord = {
                      ...scope,
                      scopeId: newScopeId,
                      ownerId: uid,
                    };
                    await executePipeline({
                      scope: createdScope,
                      triggerMode: 'daily_batch',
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
                try {
                  await saveCustomSource(uid, {
                    ...src,
                    jsonArrayPath: '',
                    jsonWebsiteField: 'website',
                    jsonNameField: 'name',
                    jsonCityField: 'city',
                    cssLinkSelector: 'a[href^="http"]',
                    manualListText: src.manualListText || '',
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

                  const existingRuleKeys = new Set(
                    rulesMode === 'merge'
                      ? existingScopeRules.map(
                          (r) => `${r.category}:${r.code.trim().toLowerCase()}`,
                        )
                      : [],
                  );
                  let addedRules = 0;
                  let sortCursor = rulesMode === 'merge' ? existingScopeRules.length * 10 + 10 : 10;
                  for (const rule of rulesToAdd) {
                    const key = `${rule.category}:${rule.code.trim().toLowerCase()}`;
                    if (existingRuleKeys.has(key)) continue;
                    existingRuleKeys.add(key);
                    await saveGateRule(uid, {
                      scopeId,
                      category: rule.category,
                      code: rule.code,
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
                      .map((c) => c.endpointUrl.trim().toLowerCase().replace(/\/+$/, '')),
                  );
                  let addedSources = 0;
                  for (const src of customSourcesToAdd) {
                    const normUrl = src.endpointUrl.trim().toLowerCase().replace(/\/+$/, '');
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
                      cssLinkSelector: 'a[href^="http"]',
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
              scopes={scopes}
              runs={runs}
              leads={leads}
              activeScopeId={activeScopeId}
              filters={filters}
              activeFilterCount={activeFilterCount}
              canRun={canRunForScope(activeScopeId)}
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
              canRun={canRunForScope(activeScopeId)}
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
              onDeleteLead={handleDeleteLead}
              onDeleteLeadsBulk={handleDeleteLeadsBulk}
              onReAuditAndEnrichLeads={handleReAuditAndEnrichLeads}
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
                  await apiDownloadXlsx({ leads: filteredLeads, contacts: matchingContacts });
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
              onUpdateFilters={handleUpdateFilters}
              onResetFilters={resetFilters}
              onCopyLink={copyShareableLink}
              onSelectLead={handleSelectLead}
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
                  await apiDownloadXlsx({ leads: leadsToExport, contacts: contactsToExport });
                  showToast(
                    `Downloaded ${contactsToExport.length} contact(s) to Excel.`,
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
                Administrator access is required to manage team permissions.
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
              { tab: 'home', label: 'Home', icon: Home },
              canRunAnyScope
                ? { tab: 'console', label: 'Find', icon: Terminal }
                : { tab: 'scopes', label: 'Scopes', icon: Layers },
              { tab: 'leads', label: 'Leads', icon: Database },
              { tab: 'contacts', label: 'Contacts', icon: FileSpreadsheet },
            ] as Array<{ tab: NavTab; label: string; icon: typeof Home }>
          ).map((item) => {
            const Icon = item.icon;
            const active = filters.tab === item.tab;
            return (
              <button
                key={item.tab}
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
              !['home', 'scopes', 'console', 'contacts', 'leads'].includes(filters.tab)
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
            return { ok: false, message: 'Tech User or Super Admin mode is required.' };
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
