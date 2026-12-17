import {
  collection,
  collectionGroup,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  ALL_BUILTIN_SOURCE_IDS,
  SCOPE_TEMPLATES,
} from '../shared/catalog.ts';
import {
  type GranularRightKey,
  reconcileAccessGrant,
} from '../shared/accessControl.ts';
import {
  mergeCompetitorTags,
  normalizeCompetitorsList,
} from '../shared/competitors.ts';
import {
  buildSanitizedRunAuditEntryPayload,
  clampUnicodeStr,
} from '../shared/firestoreSanitizers.ts';
import type {
  AccessGrantRecord,
  AccessGrantRole,
  AppVersionChangeAction,
  AppVersionChangeCategory,
  AppVersionChangeRecord,
  CrawledPageData,
  CrawlEvidenceRecord,
  CustomSourceRecord,
  DailyConfigRecord,
  DatabaseSyncReport,
  DiscoveredCandidate,
  EffectivePermissions,
  EnrichmentBundle,
  EvaluatedGateAudit,
  GateAuditRecord,
  GateRuleRecord,
  HarvestScopeRecord,
  LeadContactRecord,
  LeadDiscoverySourceRecord,
  LeadEnrichmentRecord,
  LeadLifecycleStage,
  LeadMasterRecord,
  LeadMcpExecutionRecord,
  McpConnectorRecord,
  McpExecuteResponse,
  PipelineRunRecord,
  RunAuditEntryRecord,
  ScopeTemplateKey,
  TechLogEntry,
  UserType,
} from '../shared/types.ts';
import { auth, db, handleFirestoreError, OperationType } from './firebase.ts';

export const APP_VERSION = '2.1.0';

export const BOOTSTRAP_ADMIN_EMAILS = [
  'adashutosh@gmail.com',
  'ashutosh.dubey@jfs.in',
] as const;

const EMAIL_ID_REGEX = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;

export function normalizeEmailId(raw: string): string {
  return String(raw || '').trim().toLowerCase();
}

export function isValidEmailAddress(raw: string): boolean {
  const norm = normalizeEmailId(raw);
  return norm.length >= 5 && norm.length <= 200 && EMAIL_ID_REGEX.test(norm);
}

export function parseEmailInputList(raw: string): { valid: string[]; invalid: string[] } {
  const tokens = String(raw || '')
    .split(/[\s,;]+/)
    .map((t) => normalizeEmailId(t))
    .filter(Boolean);
  const seen = new Set<string>();
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const token of tokens) {
    if (seen.has(token)) continue;
    seen.add(token);
    if (isValidEmailAddress(token)) {
      valid.push(token);
    } else {
      invalid.push(token);
    }
  }
  return { valid, invalid };
}

const USER_TYPE_ORDER: readonly UserType[] = ['super_admin', 'business'];

export function sanitizeAllowedUserTypes(
  raw: unknown,
  isSuperAdmin: boolean,
  _fallbackPrimary?: UserType,
): UserType[] {
  if (isSuperAdmin) {
    return ['super_admin', 'business'];
  }
  return ['business'];
}

export function resolveAvailableUserTypes(
  grant: AccessGrantRecord | null | undefined,
  isBootstrapAdmin = false,
): UserType[] {
  if (isBootstrapAdmin) {
    return ['super_admin', 'business'];
  }
  if (!grant || !grant.isActive) {
    return ['business'];
  }
  const isSuperAdmin = grant.role === 'admin' && Boolean(grant.allScopes);
  return isSuperAdmin ? ['super_admin', 'business'] : ['business'];
}

export function computeEffectivePermissions(
  email: string | null | undefined,
  grant: AccessGrantRecord | null,
  loading: boolean,
): EffectivePermissions {
  const norm = normalizeEmailId(email || '');
  const isBootstrapAdmin = Boolean(
    norm && (BOOTSTRAP_ADMIN_EMAILS as readonly string[]).includes(norm),
  );

  if (loading && !isBootstrapAdmin) {
    return {
      loading: true,
      hasAccess: false,
      isAdmin: false,
      isSuperAdmin: false,
      isScopeAdmin: false,
      adminScopeIds: [],
      isBootstrapAdmin: false,
      userType: 'business',
      baseUserType: 'business',
      availableUserTypes: ['business'],
      canEditCode: false,
      allScopes: false,
      allowedScopeIds: [],
      canView: false,
      canRun: false,
      canDownload: false,
      canCreateScope: false,
      roleLabel: 'Checking Access',
      grant: null,
    };
  }

  if (isBootstrapAdmin) {
    return {
      loading: false,
      hasAccess: true,
      isAdmin: true,
      isSuperAdmin: true,
      isScopeAdmin: true,
      adminScopeIds: [],
      isBootstrapAdmin: true,
      userType: 'super_admin',
      baseUserType: 'super_admin',
      availableUserTypes: ['super_admin', 'business'],
      canEditCode: true,
      allScopes: true,
      allowedScopeIds: [],
      canView: true,
      canRun: true,
      canDownload: true,
      canCreateScope: true,
      roleLabel: 'Super Admin · Full Access',
      grant,
    };
  }

  if (grant && grant.isActive) {
    // Only Super Admin (role === 'admin' && allScopes) holds All Scopes & Admin/Tech-Logs rights.
    // Non-super-admin users hold Business View with either Full Access or Read-Only Access.
    const allScopes = grant.role === 'admin' && Boolean(grant.allScopes);
    const allowedScopeIds = Array.isArray(grant.allowedScopeIds)
      ? grant.allowedScopeIds.filter(Boolean)
      : [];
    const isSuperAdmin = grant.role === 'admin' && allScopes;
    const availableUserTypes = resolveAvailableUserTypes(grant, false);
    const userType: UserType = isSuperAdmin ? 'super_admin' : 'business';
    const isFullAccess =
      isSuperAdmin ||
      grant.role === 'admin' ||
      grant.role === 'operator' ||
      Boolean(grant.canRun);
    const isScopeAdmin = isSuperAdmin || isFullAccess;
    const adminScopeIds = isSuperAdmin ? [] : isFullAccess ? allowedScopeIds : [];
    const canEditCode = isSuperAdmin;
    const canView = isFullAccess || Boolean(grant.canView);
    const canRun = isFullAccess;
    const canDownload = isSuperAdmin || (isFullAccess && grant.canDownload !== false);
    const hasAccess =
      isSuperAdmin || (canView && (allScopes || allowedScopeIds.length > 0 || isFullAccess));
    const roleLabel = isSuperAdmin
      ? 'Super Admin · Full Access'
      : isFullAccess
        ? 'Business View · Full Access'
        : 'Business View · Read-Only';

    return {
      loading: false,
      hasAccess,
      isAdmin: isSuperAdmin,
      isSuperAdmin,
      isScopeAdmin,
      adminScopeIds,
      isBootstrapAdmin: false,
      userType,
      baseUserType: userType,
      availableUserTypes,
      canEditCode,
      allScopes,
      allowedScopeIds,
      canView,
      canRun,
      canDownload,
      canCreateScope: isSuperAdmin || isFullAccess,
      roleLabel,
      grant,
    };
  }

  return {
    loading: false,
    hasAccess: false,
    isAdmin: false,
    isSuperAdmin: false,
    isScopeAdmin: false,
    adminScopeIds: [],
    isBootstrapAdmin: false,
    userType: 'business',
    baseUserType: 'business',
    availableUserTypes: ['business'],
    canEditCode: false,
    allScopes: false,
    allowedScopeIds: [],
    canView: false,
    canRun: false,
    canDownload: false,
    canCreateScope: false,
    roleLabel: 'No Access',
    grant,
  };
}

/**
 * Applies a Super Admin's selected working view strictly within their permitted
 * `availableUserTypes` ('super_admin' | 'business'). Legacy 'tech' normalizes to 'business'.
 * Stepping down to 'business' hides Super Admin / Technical Logs / Code Edit panels.
 */
export function applyActiveUserTypeOverride(
  base: EffectivePermissions,
  requested: UserType | null | undefined,
): EffectivePermissions {
  const normalizedReq: UserType | undefined =
    requested === 'tech' ? 'business' : requested || undefined;
  if (!base.hasAccess || !normalizedReq || !base.availableUserTypes.includes(normalizedReq)) {
    return base;
  }
  if (normalizedReq === base.baseUserType) {
    return base;
  }
  if (normalizedReq === 'super_admin') {
    return base;
  }

  // requested === 'business': retain operational full-access scope capabilities while stepping down global admin & technical logs
  return {
    ...base,
    userType: 'business',
    isAdmin: false,
    isSuperAdmin: false,
    canEditCode: false,
    isScopeAdmin: true,
    adminScopeIds: base.allScopes ? [] : base.allowedScopeIds,
    canView: true,
    canRun: true,
    canDownload: true,
    canCreateScope: true,
    roleLabel: base.isSuperAdmin ? 'Business View (Switched)' : 'Business View · Full Access',
  };
}

export function canAdminScope(
  perms: EffectivePermissions,
  scopeId: string | undefined | null,
  ownedScopeIds?: ReadonlySet<string>,
): boolean {
  if (perms.isAdmin) return true;
  if (!perms.canRun) return false;
  if (perms.isScopeAdmin && perms.allScopes) return true;
  if (scopeId && perms.isScopeAdmin && perms.adminScopeIds.includes(scopeId)) return true;
  return Boolean(perms.hasAccess && perms.canRun && scopeId && ownedScopeIds?.has(scopeId));
}

export function canRunScopeForUser(
  perms: EffectivePermissions,
  scopeId: string | undefined | null,
  ownedScopeIds?: ReadonlySet<string>,
): boolean {
  if (perms.isAdmin) return true;
  if (!perms.canRun) return false;
  if (perms.allScopes) return true;
  if (scopeId && perms.allowedScopeIds.includes(scopeId)) return true;
  return Boolean(perms.hasAccess && perms.canRun && scopeId && ownedScopeIds?.has(scopeId));
}

export function sanitizeId(raw: string, prefix = 'id'): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 110);
  return cleaned || `${prefix}_${Date.now()}`;
}

export function randomId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return sanitizeId(`${prefix}_${Date.now().toString(36)}_${rand}`, prefix);
}

export function toDateSafe(value: unknown): Date | null {
  if (!value) return null;
  if (value instanceof Date) return value;
  if (value instanceof Timestamp) return value.toDate();
  if (typeof value === 'object' && value !== null && 'toDate' in value && typeof (value as { toDate: () => Date }).toDate === 'function') {
    return (value as { toDate: () => Date }).toDate();
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

export function formatShortDateTime(value: unknown): string {
  const d = toDateSafe(value);
  if (!d) return '—';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function clampStr(v: unknown, max: number): string {
  return clampUnicodeStr(v, max);
}

function clampStrList(arr: unknown, maxItems: number, maxItemLen = 280): string[] {
  if (!Array.isArray(arr)) return [];
  return arr
    .map((v) => clampStr(v, maxItemLen))
    .filter(Boolean)
    .slice(0, maxItems);
}

function safeNonNegNumber(val: unknown, fallback = 0): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return n;
}

function safeNonNegInt(val: unknown, fallback = 0, max = 1_000_000): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(max, Math.round(n));
}

export function buildScopeRuleDocs(
  ownerId: string,
  scopeId: string,
  templateKey: ScopeTemplateKey,
): Omit<GateRuleRecord, 'createdAt' | 'updatedAt'>[] {
  const template = SCOPE_TEMPLATES[templateKey] || SCOPE_TEMPLATES.custom;
  return template.rules.map((r) => ({
    ruleId: sanitizeId(`${scopeId}_${r.category}_${r.code}`),
    ownerId,
    scopeId,
    category: r.category,
    code: r.code,
    name: r.name,
    description: r.description,
    purposeCode: r.purposeCode,
    billingModel: r.billingModel,
    sortOrder: r.sortOrder,
    enabled: r.enabled,
    isBuiltIn: true,
    isDeleted: false,
  }));
}

export async function ensureInitialWorkspaceData(
  uid: string,
  options: { isAdmin: boolean; defaultScopeIdHint?: string } = { isAdmin: false },
): Promise<{
  config: DailyConfigRecord;
  defaultScopeId: string;
}> {
  const configPath = `dailyConfigs/${uid}`;
  let config: DailyConfigRecord | null = null;

  try {
    const snap = await getDoc(doc(db, 'dailyConfigs', uid));
    if (snap.exists()) {
      config = snap.data() as DailyConfigRecord;
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, configPath);
  }

  let defaultScopeId = options.defaultScopeIdHint || '';

  if (options.isAdmin) {
    // Check workspace-wide scopes so admins never spawn duplicate default scopes
    let existingScopes: HarvestScopeRecord[] = [];
    try {
      const q = query(collection(db, 'harvestScopes'), limit(20));
      const snap = await getDocs(q);
      existingScopes = snap.docs.map((d) => d.data() as HarvestScopeRecord);
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'harvestScopes');
    }

    defaultScopeId = existingScopes[0]?.scopeId || defaultScopeId;

    if (existingScopes.length === 0) {
      const tpl = SCOPE_TEMPLATES.jpsl_crossborder;
      const scopeId = sanitizeId(`scope_jpsl_${uid.slice(0, 8)}`);
      defaultScopeId = scopeId;
      const scopePayload = {
        scopeId,
        ownerId: uid,
        name: tpl.name,
        description: tpl.description,
        targetDomain: tpl.targetDomain,
        entityLabel: tpl.entityLabel,
        templateKey: tpl.key,
        status: 'active',
        defaultPurposeCode: tpl.defaultPurposeCode,
        evaluatorPromptContext: tpl.evaluatorPromptContext,
        enabledSources: [...ALL_BUILTIN_SOURCE_IDS],
        aiMode: 'lite_hybrid',
        maxLeadsPerRun: 100,
        concurrency: 5,
        autoEnrichTier1And2: true,
        enableSearchGrounding: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };

      try {
        await setDoc(doc(db, 'harvestScopes', scopeId), scopePayload);
        const rules = buildScopeRuleDocs(uid, scopeId, 'jpsl_crossborder');
        const batch = writeBatch(db);
        for (const rule of rules) {
          batch.set(doc(db, 'gateRules', rule.ruleId), {
            ...rule,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        await batch.commit();
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `harvestScopes/${scopeId}`);
      }
    } else {
      // Upgrade only legacy small batch defaults without overriding user-curated source selections
      for (const s of existingScopes) {
        const legacySmallDefault = !s.maxLeadsPerRun || s.maxLeadsPerRun === 15;
        if (legacySmallDefault) {
          try {
            await updateDoc(doc(db, 'harvestScopes', s.scopeId), {
              maxLeadsPerRun: 100,
              concurrency: !s.concurrency || s.concurrency === 3 ? 5 : s.concurrency,
              updatedAt: serverTimestamp(),
            });
          } catch {
            // Non-fatal
          }
        }
      }
    }
  }

  if (!config) {
    const newConfig = {
      configId: uid,
      ownerId: uid,
      activeScopeId: defaultScopeId,
      aiMode: 'lite_hybrid' as const,
      defaultSystemModel: 'gemini-3.5-flash-lite',
      fallbackEnabled: false,
      fallbackProvider: 'gemini' as const,
      fallbackModel: 'gemini-4-hydrogen',
      defaultMaxLeadsPerSource: 100,
      defaultConcurrency: 5,
      enableSearchGrounding: true,
      autoEnrichTier1And2: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    try {
      await setDoc(doc(db, 'dailyConfigs', uid), newConfig);
      config = {
        ...newConfig,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, configPath);
    }
  }

  return { config: config!, defaultScopeId: config!.activeScopeId || defaultScopeId };
}

export async function saveAccessGrant(params: {
  email: string;
  mode?: 'supersede' | 'merge';
  displayName?: string;
  role?: AccessGrantRole;
  userType?: UserType;
  allowedUserTypes?: UserType[];
  isActive?: boolean;
  allScopes?: boolean;
  allowedScopeIds?: string[];
  addScopeIds?: string[];
  removeScopeIds?: string[];
  canView?: boolean;
  canRun?: boolean;
  canDownload?: boolean;
  grantRights?: GranularRightKey[];
  revokeRights?: GranularRightKey[];
  notes?: string;
  grantedByEmail: string;
  grantedByUid: string;
}): Promise<{ emailId: string; mode: 'created' | 'updated' }> {
  const emailId = normalizeEmailId(params.email);
  if (!isValidEmailAddress(emailId)) {
    throw new Error(`Invalid email address: ${params.email}`);
  }

  const ref = doc(db, 'accessGrants', emailId);
  const path = `accessGrants/${emailId}`;

  let existingGrant: AccessGrantRecord | null = null;
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      existingGrant = snap.data() as AccessGrantRecord;
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }

  const reconciled = reconcileAccessGrant(existingGrant, {
    email: emailId,
    mode: params.mode || 'supersede',
    displayName: params.displayName,
    notes: params.notes,
    role: params.role,
    userType: params.userType,
    allowedUserTypes: params.allowedUserTypes,
    isActive: params.isActive,
    allScopes: params.allScopes,
    allowedScopeIds: params.allowedScopeIds,
    addScopeIds: params.addScopeIds,
    removeScopeIds: params.removeScopeIds,
    canView: params.canView,
    canRun: params.canRun,
    canDownload: params.canDownload,
    grantRights: params.grantRights,
    revokeRights: params.revokeRights,
  });

  const actorFields = {
    grantedByEmail: clampStr(normalizeEmailId(params.grantedByEmail), 200) || 'admin',
    grantedByUid: clampStr(params.grantedByUid, 128),
    updatedAt: serverTimestamp(),
  };

  try {
    if (existingGrant) {
      await updateDoc(ref, {
        displayName: reconciled.displayName,
        role: reconciled.role,
        userType: reconciled.userType,
        allowedUserTypes: reconciled.allowedUserTypes,
        isActive: reconciled.isActive,
        allScopes: reconciled.allScopes,
        allowedScopeIds: reconciled.allowedScopeIds,
        canView: reconciled.canView,
        canRun: reconciled.canRun,
        canDownload: reconciled.canDownload,
        notes: reconciled.notes,
        ...actorFields,
      });
      await recordAppVersionChange({
        category: 'access_control',
        action: 'update',
        targetId: emailId,
        targetName: reconciled.displayName || emailId,
        summary: `Updated access for ${emailId}: ${reconciled.userType} (${reconciled.role})`,
        beforeObj: existingGrant,
        afterObj: reconciled,
      });
      return { emailId, mode: 'updated' };
    } else {
      await setDoc(ref, {
        grantId: reconciled.grantId,
        email: reconciled.email,
        displayName: reconciled.displayName,
        role: reconciled.role,
        userType: reconciled.userType,
        allowedUserTypes: reconciled.allowedUserTypes,
        isActive: reconciled.isActive,
        allScopes: reconciled.allScopes,
        allowedScopeIds: reconciled.allowedScopeIds,
        canView: reconciled.canView,
        canRun: reconciled.canRun,
        canDownload: reconciled.canDownload,
        notes: reconciled.notes,
        ...actorFields,
        createdAt: serverTimestamp(),
      });
      await recordAppVersionChange({
        category: 'access_control',
        action: 'create',
        targetId: emailId,
        targetName: reconciled.displayName || emailId,
        summary: `Granted access to ${emailId}: ${reconciled.userType} (${reconciled.role})`,
        afterObj: reconciled,
      });
      return { emailId, mode: 'created' };
    }
  } catch (err) {
    handleFirestoreError(err, existingGrant ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function bulkSaveAccessGrants(params: {
  emails: string[];
  mode?: 'supersede' | 'merge';
  displayName: string;
  role: AccessGrantRole;
  userType?: UserType;
  allowedUserTypes?: UserType[];
  isActive: boolean;
  allScopes: boolean;
  allowedScopeIds: string[];
  addScopeIds?: string[];
  removeScopeIds?: string[];
  canView: boolean;
  canRun: boolean;
  canDownload: boolean;
  grantRights?: GranularRightKey[];
  revokeRights?: GranularRightKey[];
  notes: string;
  grantedByEmail: string;
  grantedByUid: string;
}): Promise<{ created: string[]; updated: string[] }> {
  const created: string[] = [];
  const updated: string[] = [];
  for (const rawEmail of params.emails) {
    const res = await saveAccessGrant({
      ...params,
      email: rawEmail,
      displayName: params.emails.length === 1 ? params.displayName : '',
    });
    if (res.mode === 'created') created.push(res.emailId);
    else updated.push(res.emailId);
  }
  return { created, updated };
}

export async function updateAccessGrant(
  emailId: string,
  updates: Partial<
    Omit<AccessGrantRecord, 'grantId' | 'email' | 'createdAt' | 'updatedAt'>
  > & {
    addScopeIds?: string[];
    removeScopeIds?: string[];
    grantRights?: GranularRightKey[];
    revokeRights?: GranularRightKey[];
  },
  actor: { email: string; uid: string },
): Promise<void> {
  const norm = normalizeEmailId(emailId);
  if (!isValidEmailAddress(norm)) {
    throw new Error(`Invalid email address: ${emailId}`);
  }
  const ref = doc(db, 'accessGrants', norm);
  const path = `accessGrants/${norm}`;

  let existingGrant: AccessGrantRecord | null = null;
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      throw new Error(`No access grant found for ${norm}.`);
    }
    existingGrant = snap.data() as AccessGrantRecord;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }

  const reconciled = reconcileAccessGrant(existingGrant, {
    email: norm,
    mode: 'merge',
    displayName: updates.displayName,
    notes: updates.notes,
    role: updates.role,
    userType: updates.userType,
    allowedUserTypes: updates.allowedUserTypes,
    isActive: updates.isActive,
    allScopes: updates.allScopes,
    allowedScopeIds: updates.allowedScopeIds,
    addScopeIds: updates.addScopeIds,
    removeScopeIds: updates.removeScopeIds,
    canView: updates.canView,
    canRun: updates.canRun,
    canDownload: updates.canDownload,
    grantRights: updates.grantRights,
    revokeRights: updates.revokeRights,
  });

  try {
    await updateDoc(ref, {
      displayName: reconciled.displayName,
      role: reconciled.role,
      userType: reconciled.userType,
      allowedUserTypes: reconciled.allowedUserTypes,
      isActive: reconciled.isActive,
      allScopes: reconciled.allScopes,
      allowedScopeIds: reconciled.allowedScopeIds,
      canView: reconciled.canView,
      canRun: reconciled.canRun,
      canDownload: reconciled.canDownload,
      notes: reconciled.notes,
      grantedByEmail: clampStr(normalizeEmailId(actor.email), 200) || 'admin',
      grantedByUid: clampStr(actor.uid, 128),
      updatedAt: serverTimestamp(),
    });
    await recordAppVersionChange({
      category: 'access_control',
      action: 'update',
      targetId: norm,
      targetName: reconciled.displayName || norm,
      summary: `Updated access for ${norm}: ${reconciled.userType} (${reconciled.role})`,
      beforeObj: existingGrant,
      afterObj: reconciled,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteAccessGrant(emailId: string): Promise<void> {
  const norm = normalizeEmailId(emailId);
  try {
    await deleteDoc(doc(db, 'accessGrants', norm));
    await recordAppVersionChange({
      category: 'access_control',
      action: 'delete',
      targetId: norm,
      targetName: norm,
      summary: `Revoked and deleted access grant for ${norm}`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `accessGrants/${norm}`);
  }
}

export async function updateDailyConfig(
  uid: string,
  updates: Partial<
    Omit<DailyConfigRecord, 'configId' | 'ownerId' | 'createdAt' | 'updatedAt'>
  >,
): Promise<void> {
  const path = `dailyConfigs/${uid}`;
  const clean: Record<string, unknown> = {
    configId: uid,
    ownerId: uid,
    updatedAt: serverTimestamp(),
  };
  if (updates.activeScopeId !== undefined) {
    clean.activeScopeId = clampStr(updates.activeScopeId, 128);
  }
  if (updates.aiMode !== undefined && VALID_AI_MODES.has(updates.aiMode)) {
    clean.aiMode = updates.aiMode;
  }
  if (updates.defaultSystemModel !== undefined) {
    const m = clampStr(updates.defaultSystemModel, 120);
    if (m) clean.defaultSystemModel = m;
  }
  if (updates.fallbackEnabled !== undefined) {
    clean.fallbackEnabled = Boolean(updates.fallbackEnabled);
  }
  if (
    updates.fallbackProvider !== undefined &&
    (updates.fallbackProvider === 'gemini' || updates.fallbackProvider === 'claude')
  ) {
    clean.fallbackProvider = updates.fallbackProvider;
  }
  if (updates.fallbackModel !== undefined) {
    const m = clampStr(updates.fallbackModel, 120);
    if (m) clean.fallbackModel = m;
  }
  if (updates.defaultMaxLeadsPerSource !== undefined) {
    clean.defaultMaxLeadsPerSource = Math.min(
      250,
      Math.max(1, Math.round(Number(updates.defaultMaxLeadsPerSource) || 100)),
    );
  }
  if (updates.defaultConcurrency !== undefined) {
    clean.defaultConcurrency = Math.min(
      5,
      Math.max(1, Math.round(Number(updates.defaultConcurrency) || 5)),
    );
  }
  if (updates.enableSearchGrounding !== undefined) {
    clean.enableSearchGrounding = Boolean(updates.enableSearchGrounding);
  }
  if (updates.autoEnrichTier1And2 !== undefined) {
    clean.autoEnrichTier1And2 = Boolean(updates.autoEnrichTier1And2);
  }

  try {
    await setDoc(doc(db, 'dailyConfigs', uid), clean, { merge: true });
    await recordAppVersionChange({
      category: 'ai_policy',
      action: 'update',
      targetId: uid,
      targetName: 'Workspace AI & Runtime Policy',
      summary: `Updated AI/runtime configuration (${Object.keys(updates).join(', ')})`,
      afterObj: updates,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function createHarvestScopeWithResources(params: {
  ownerId: string;
  scope: Omit<HarvestScopeRecord, 'scopeId' | 'ownerId' | 'createdAt' | 'updatedAt'>;
  rules: Array<Omit<GateRuleRecord, 'ruleId' | 'ownerId' | 'scopeId' | 'createdAt' | 'updatedAt'>>;
  customSources: Array<
    Omit<CustomSourceRecord, 'sourceId' | 'ownerId' | 'scopeId' | 'createdAt' | 'updatedAt'>
  >;
}): Promise<string> {
  const scopeId = randomId('scope');
  const competitorsList = normalizeCompetitorsList(params.scope.competitors);
  const scopeDoc = {
    scopeId,
    ownerId: params.ownerId,
    name: clampStr(params.scope.name, 160) || 'Untitled Scope',
    description: clampStr(params.scope.description, 1000),
    targetDomain: clampStr(params.scope.targetDomain, 240) || 'B2B Organizations',
    entityLabel: clampStr(params.scope.entityLabel, 80) || 'Organization',
    templateKey: params.scope.templateKey,
    status: params.scope.status,
    defaultPurposeCode: clampStr(params.scope.defaultPurposeCode, 40),
    evaluatorPromptContext: clampStr(params.scope.evaluatorPromptContext, 4000),
    enabledSources: clampStrList(params.scope.enabledSources, 50, 128),
    aiMode: params.scope.aiMode,
    maxLeadsPerRun: Math.min(500, Math.max(1, Math.round(params.scope.maxLeadsPerRun || 100))),
    concurrency: Math.min(5, Math.max(1, Math.round(params.scope.concurrency || 5))),
    autoEnrichTier1And2: Boolean(params.scope.autoEnrichTier1And2),
    enableSearchGrounding: Boolean(params.scope.enableSearchGrounding),
    dailyEmailTarget: Math.min(
      5000,
      Math.max(1, Math.round(params.scope.dailyEmailTarget || 50)),
    ),
    targetAudiences: clampStrList(params.scope.targetAudiences, 20, 80),
    competitors: competitorsList,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'harvestScopes', scopeId), scopeDoc);

    // Chunk rule and custom source writes in pairs so non-bootstrap Business Users stay well within Firestore's rules read budget
    const ruleChunkSize = 2;
    for (let i = 0; i < params.rules.length; i += ruleChunkSize) {
      const chunk = params.rules.slice(i, i + ruleChunkSize);
      const batch = writeBatch(db);
      for (const r of chunk) {
        const ruleId = randomId('rule');
        batch.set(doc(db, 'gateRules', ruleId), {
          ruleId,
          ownerId: params.ownerId,
          scopeId,
          category: r.category,
          code: clampStr(r.code, 40) || 'R1',
          name: clampStr(r.name, 160) || 'Rule',
          description: clampStr(r.description, 1000),
          purposeCode: clampStr(r.purposeCode, 40),
          billingModel: clampStr(r.billingModel, 120),
          sortOrder: Math.max(0, Math.min(9999, Math.round(r.sortOrder || 100))),
          enabled: Boolean(r.enabled),
          isBuiltIn: Boolean(r.isBuiltIn),
          isDeleted: false,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }

    for (let i = 0; i < params.customSources.length; i += ruleChunkSize) {
      const chunk = params.customSources.slice(i, i + ruleChunkSize);
      const batch = writeBatch(db);
      for (const cs of chunk) {
        const sourceId = randomId('csrc');
        batch.set(doc(db, 'customSources', sourceId), {
          sourceId,
          ownerId: params.ownerId,
          scopeId,
          name: clampStr(cs.name, 160) || 'Custom Source',
          accessPattern: cs.accessPattern,
          endpointUrl: clampStr(cs.endpointUrl, 1000),
          enabled: Boolean(cs.enabled),
          jsonArrayPath: clampStr(cs.jsonArrayPath, 200),
          jsonWebsiteField: clampStr(cs.jsonWebsiteField, 120),
          jsonNameField: clampStr(cs.jsonNameField, 120),
          jsonCityField: clampStr(cs.jsonCityField, 120),
          cssLinkSelector: clampStr(cs.cssLinkSelector, 200),
          manualListText: clampStr(cs.manualListText, 12000),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }

    await recordAppVersionChange({
      category: 'scope',
      action: 'create',
      targetId: scopeId,
      targetName: scopeDoc.name,
      scopeId,
      summary: `Created scope "${scopeDoc.name}" (${params.rules.length} rules, ${params.customSources.length} custom sources, ${competitorsList.length} competitors)`,
      afterObj: {
        name: scopeDoc.name,
        targetDomain: scopeDoc.targetDomain,
        competitors: competitorsList,
        rulesCount: params.rules.length,
        customSourcesCount: params.customSources.length,
      },
    });

    return scopeId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `harvestScopes/${scopeId}`);
  }
}

export async function updateHarvestScope(
  scopeId: string,
  updates: Partial<
    Omit<HarvestScopeRecord, 'scopeId' | 'ownerId' | 'templateKey' | 'createdAt' | 'updatedAt'>
  >,
): Promise<void> {
  const path = `harvestScopes/${scopeId}`;
  const clean: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (updates.name !== undefined) {
    clean.name = clampStr(updates.name, 160) || 'Untitled Scope';
  }
  if (updates.description !== undefined) clean.description = clampStr(updates.description, 1000);
  if (updates.targetDomain !== undefined) {
    clean.targetDomain = clampStr(updates.targetDomain, 240) || 'B2B Organizations';
  }
  if (updates.entityLabel !== undefined) {
    clean.entityLabel = clampStr(updates.entityLabel, 80) || 'Organization';
  }
  if (updates.status !== undefined) clean.status = updates.status;
  if (updates.defaultPurposeCode !== undefined)
    clean.defaultPurposeCode = clampStr(updates.defaultPurposeCode, 40);
  if (updates.evaluatorPromptContext !== undefined)
    clean.evaluatorPromptContext = clampStr(updates.evaluatorPromptContext, 4000);
  if (updates.enabledSources !== undefined)
    clean.enabledSources = clampStrList(updates.enabledSources, 50, 128);
  if (updates.aiMode !== undefined) clean.aiMode = updates.aiMode;
  if (updates.maxLeadsPerRun !== undefined)
    clean.maxLeadsPerRun = Math.min(500, Math.max(1, Math.round(updates.maxLeadsPerRun)));
  if (updates.concurrency !== undefined)
    clean.concurrency = Math.min(5, Math.max(1, Math.round(updates.concurrency)));
  if (updates.autoEnrichTier1And2 !== undefined)
    clean.autoEnrichTier1And2 = Boolean(updates.autoEnrichTier1And2);
  if (updates.enableSearchGrounding !== undefined)
    clean.enableSearchGrounding = Boolean(updates.enableSearchGrounding);
  if (updates.dailyEmailTarget !== undefined)
    clean.dailyEmailTarget = Math.min(
      5000,
      Math.max(1, Math.round(updates.dailyEmailTarget)),
    );
  if (updates.targetAudiences !== undefined)
    clean.targetAudiences = clampStrList(updates.targetAudiences, 20, 80);
  if (updates.competitors !== undefined)
    clean.competitors = normalizeCompetitorsList(updates.competitors);

  try {
    await updateDoc(doc(db, 'harvestScopes', scopeId), clean);
    await recordAppVersionChange({
      category: 'scope',
      action: 'update',
      targetId: scopeId,
      targetName: String(updates.name || scopeId),
      scopeId,
      summary: `Updated scope ${scopeId} fields: ${Object.keys(updates).join(', ')}`,
      afterObj: updates,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteHarvestScope(scopeId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'harvestScopes', scopeId));
    await recordAppVersionChange({
      category: 'scope',
      action: 'delete',
      targetId: scopeId,
      targetName: scopeId,
      scopeId,
      summary: `Deleted scope ${scopeId}`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `harvestScopes/${scopeId}`);
  }
}

export async function saveGateRule(
  ownerId: string,
  rule: Partial<GateRuleRecord> & { scopeId: string; category: GateRuleRecord['category']; code: string; name: string },
): Promise<string> {
  const isUpdate = Boolean(rule.ruleId);
  const ruleId = rule.ruleId || randomId('rule');
  const path = `gateRules/${ruleId}`;

  try {
    if (isUpdate) {
      await updateDoc(doc(db, 'gateRules', ruleId), {
        category: rule.category,
        code: clampStr(rule.code, 40),
        name: clampStr(rule.name, 160),
        description: clampStr(rule.description ?? '', 1000),
        purposeCode: clampStr(rule.purposeCode ?? '', 40),
        billingModel: clampStr(rule.billingModel ?? '', 120),
        sortOrder: Math.max(0, Math.min(9999, Math.round(rule.sortOrder ?? 100))),
        enabled: rule.enabled ?? true,
        isDeleted: rule.isDeleted ?? false,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(doc(db, 'gateRules', ruleId), {
        ruleId,
        ownerId,
        scopeId: rule.scopeId,
        category: rule.category,
        code: clampStr(rule.code, 40),
        name: clampStr(rule.name, 160),
        description: clampStr(rule.description ?? '', 1000),
        purposeCode: clampStr(rule.purposeCode ?? '', 40),
        billingModel: clampStr(rule.billingModel ?? '', 120),
        sortOrder: Math.max(0, Math.min(9999, Math.round(rule.sortOrder ?? 100))),
        enabled: rule.enabled ?? true,
        isBuiltIn: false,
        isDeleted: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    await recordAppVersionChange({
      category: 'gate_rule',
      action: isUpdate ? 'update' : 'create',
      targetId: ruleId,
      targetName: `${rule.code}: ${rule.name}`,
      scopeId: rule.scopeId,
      summary: `${isUpdate ? 'Updated' : 'Created'} ${rule.category} rule ${rule.code} (${rule.name})`,
      afterObj: rule,
    });
    return ruleId;
  } catch (err) {
    handleFirestoreError(err, isUpdate ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function deleteGateRule(rule: GateRuleRecord): Promise<void> {
  const path = `gateRules/${rule.ruleId}`;
  try {
    if (rule.isBuiltIn) {
      await updateDoc(doc(db, 'gateRules', rule.ruleId), {
        isDeleted: true,
        enabled: false,
        updatedAt: serverTimestamp(),
      });
    } else {
      await deleteDoc(doc(db, 'gateRules', rule.ruleId));
    }
    await recordAppVersionChange({
      category: 'gate_rule',
      action: 'delete',
      targetId: rule.ruleId,
      targetName: `${rule.code}: ${rule.name}`,
      scopeId: rule.scopeId,
      summary: `Removed ${rule.category} rule ${rule.code} (${rule.name})`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function restoreDefaultRulesForScope(
  ownerId: string,
  scopeId: string,
  templateKey: ScopeTemplateKey,
  existingRules: GateRuleRecord[],
): Promise<void> {
  const defaults = buildScopeRuleDocs(ownerId, scopeId, templateKey);
  const existingById = new Map(existingRules.map((r) => [r.ruleId, r]));

  try {
    // Chunk into batches of 5 so Scope Admins never hit Firestore's per-batch rules get() limit
    for (let i = 0; i < defaults.length; i += 5) {
      const chunk = defaults.slice(i, i + 5);
      const batch = writeBatch(db);
      for (const def of chunk) {
        const existing = existingById.get(def.ruleId);
        if (existing) {
          batch.update(doc(db, 'gateRules', def.ruleId), {
            name: def.name,
            description: def.description,
            purposeCode: def.purposeCode,
            billingModel: def.billingModel,
            sortOrder: def.sortOrder,
            enabled: def.enabled,
            isDeleted: false,
            updatedAt: serverTimestamp(),
          });
        } else {
          batch.set(doc(db, 'gateRules', def.ruleId), {
            ...def,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      }
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `gateRules (restore ${scopeId})`);
  }
}

export async function saveCustomSource(
  ownerId: string,
  source: Partial<CustomSourceRecord> & {
    scopeId: string;
    name: string;
    accessPattern: CustomSourceRecord['accessPattern'];
  },
): Promise<string> {
  const isUpdate = Boolean(source.sourceId);
  const sourceId = source.sourceId || randomId('csrc');
  const path = `customSources/${sourceId}`;

  try {
    if (isUpdate) {
      await updateDoc(doc(db, 'customSources', sourceId), {
        scopeId: source.scopeId,
        name: clampStr(source.name, 160),
        accessPattern: source.accessPattern,
        endpointUrl: clampStr(source.endpointUrl ?? '', 1000),
        enabled: source.enabled ?? true,
        jsonArrayPath: clampStr(source.jsonArrayPath ?? '', 200),
        jsonWebsiteField: clampStr(source.jsonWebsiteField ?? '', 120),
        jsonNameField: clampStr(source.jsonNameField ?? '', 120),
        jsonCityField: clampStr(source.jsonCityField ?? '', 120),
        cssLinkSelector: clampStr(source.cssLinkSelector ?? '', 200),
        manualListText: clampStr(source.manualListText ?? '', 12000),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(doc(db, 'customSources', sourceId), {
        sourceId,
        ownerId,
        scopeId: source.scopeId,
        name: clampStr(source.name, 160),
        accessPattern: source.accessPattern,
        endpointUrl: clampStr(source.endpointUrl ?? '', 1000),
        enabled: source.enabled ?? true,
        jsonArrayPath: clampStr(source.jsonArrayPath ?? '', 200),
        jsonWebsiteField: clampStr(source.jsonWebsiteField ?? '', 120),
        jsonNameField: clampStr(source.jsonNameField ?? '', 120),
        jsonCityField: clampStr(source.jsonCityField ?? '', 120),
        cssLinkSelector: clampStr(source.cssLinkSelector ?? '', 200),
        manualListText: clampStr(source.manualListText ?? '', 12000),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    await recordAppVersionChange({
      category: 'custom_source',
      action: isUpdate ? 'update' : 'create',
      targetId: sourceId,
      targetName: source.name,
      scopeId: source.scopeId,
      summary: `${isUpdate ? 'Updated' : 'Created'} custom source "${source.name}" (${source.accessPattern})`,
      afterObj: source,
    });
    return sourceId;
  } catch (err) {
    handleFirestoreError(err, isUpdate ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function deleteCustomSource(sourceId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'customSources', sourceId));
    await recordAppVersionChange({
      category: 'custom_source',
      action: 'delete',
      targetId: sourceId,
      targetName: sourceId,
      summary: `Deleted custom source ${sourceId}`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `customSources/${sourceId}`);
  }
}

const VALID_TRIGGER_MODES = new Set<PipelineRunRecord['triggerMode']>([
  'daily_batch',
  'source_harvest',
  'manual_domains',
  'single_reenrich',
  'stage_run',
  'uploaded_stage2',
]);
const VALID_AI_MODES = new Set<PipelineRunRecord['aiMode']>([
  'lite_hybrid',
  'lite_full',
  'hydrogen_deep',
]);
const VALID_RUN_STATUSES = new Set<PipelineRunRecord['status']>([
  'running',
  'completed',
  'failed',
  'aborted',
]);

const VALID_STAGE_MODES = new Set<string>([
  'full_pipeline',
  'stage_1_discover',
  'stage_2_crawl',
  'stage_3_audit',
  'stage_4_enrich',
  'from_stage_2_to_4',
  'from_stage_3_to_4',
]);

export async function createPipelineRunRecord(params: {
  runId: string;
  ownerId: string;
  scopeId: string;
  scopeName: string;
  triggerMode: PipelineRunRecord['triggerMode'];
  aiMode: PipelineRunRecord['aiMode'];
  primaryModel: string;
  stageMode?: PipelineRunRecord['stageMode'];
  currentPhase?: string;
  checkpointTotal?: number;
  checkpointCompleted?: number;
  pendingLeadIds?: string[];
}): Promise<void> {
  const path = `pipelineRuns/${params.runId}`;
  const safeTriggerMode: PipelineRunRecord['triggerMode'] = VALID_TRIGGER_MODES.has(
    params.triggerMode,
  )
    ? params.triggerMode
    : 'daily_batch';
  const safeAiMode: PipelineRunRecord['aiMode'] = VALID_AI_MODES.has(params.aiMode)
    ? params.aiMode
    : 'lite_hybrid';
  const payload: Record<string, unknown> = {
    runId: params.runId,
    ownerId: params.ownerId,
    scopeId: params.scopeId,
    scopeName: clampStr(params.scopeName, 160) || 'Harvest Scope',
    triggerMode: safeTriggerMode,
    status: 'running',
    aiMode: safeAiMode,
    discoveredCount: 0,
    dedupedCount: 0,
    crawledCount: 0,
    tier1Count: 0,
    tier2Count: 0,
    tier3Count: 0,
    tier4Count: 0,
    enrichedCount: 0,
    contactsFoundCount: 0,
    failedCount: 0,
    primaryModel: clampStr(params.primaryModel, 120),
    usedFallback: false,
    fallbackCount: 0,
    fallbackProvider: '',
    fallbackModel: '',
    modelNotice: 'Run initialized on system default model.',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (params.stageMode && VALID_STAGE_MODES.has(params.stageMode)) {
    payload.stageMode = params.stageMode;
  }
  if (params.currentPhase !== undefined) {
    payload.currentPhase = clampStr(params.currentPhase, 80);
  }
  if (params.checkpointTotal !== undefined) {
    payload.checkpointTotal = Math.min(5000, safeNonNegInt(params.checkpointTotal, 0));
  }
  if (params.checkpointCompleted !== undefined) {
    payload.checkpointCompleted = Math.min(5000, safeNonNegInt(params.checkpointCompleted, 0));
  }
  if (Array.isArray(params.pendingLeadIds)) {
    payload.pendingLeadIds = params.pendingLeadIds
      .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      .slice(0, 500)
      .map((id) => clampStr(id.trim(), 128));
  }
  try {
    await setDoc(doc(db, 'pipelineRuns', params.runId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updatePipelineRunRecord(
  runId: string,
  updates: Partial<
    Omit<PipelineRunRecord, 'runId' | 'ownerId' | 'scopeId' | 'scopeName' | 'triggerMode' | 'aiMode' | 'primaryModel' | 'createdAt' | 'updatedAt'>
  >,
): Promise<void> {
  const path = `pipelineRuns/${runId}`;
  const clean: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (updates.status !== undefined && VALID_RUN_STATUSES.has(updates.status)) {
    clean.status = updates.status;
  }
  if (updates.discoveredCount !== undefined) {
    clean.discoveredCount = safeNonNegInt(updates.discoveredCount, 0);
  }
  if (updates.dedupedCount !== undefined) {
    clean.dedupedCount = safeNonNegInt(updates.dedupedCount, 0);
  }
  if (updates.crawledCount !== undefined) {
    clean.crawledCount = safeNonNegInt(updates.crawledCount, 0);
  }
  if (updates.tier1Count !== undefined) {
    clean.tier1Count = safeNonNegInt(updates.tier1Count, 0);
  }
  if (updates.tier2Count !== undefined) {
    clean.tier2Count = safeNonNegInt(updates.tier2Count, 0);
  }
  if (updates.tier3Count !== undefined) {
    clean.tier3Count = safeNonNegInt(updates.tier3Count, 0);
  }
  if (updates.tier4Count !== undefined) {
    clean.tier4Count = safeNonNegInt(updates.tier4Count, 0);
  }
  if (updates.enrichedCount !== undefined) {
    clean.enrichedCount = safeNonNegInt(updates.enrichedCount, 0);
  }
  if (updates.contactsFoundCount !== undefined) {
    clean.contactsFoundCount = safeNonNegInt(updates.contactsFoundCount, 0);
  }
  if (updates.failedCount !== undefined) {
    clean.failedCount = safeNonNegInt(updates.failedCount, 0);
  }
  if (updates.usedFallback !== undefined) {
    clean.usedFallback = Boolean(updates.usedFallback);
  }
  if (updates.fallbackCount !== undefined) {
    clean.fallbackCount = safeNonNegInt(updates.fallbackCount, 0);
  }
  if (updates.fallbackProvider !== undefined) {
    clean.fallbackProvider = clampStr(updates.fallbackProvider, 40);
  }
  if (updates.fallbackModel !== undefined) {
    clean.fallbackModel = clampStr(updates.fallbackModel, 120);
  }
  if (updates.modelNotice !== undefined) {
    clean.modelNotice = clampStr(updates.modelNotice, 500);
  }
  if (updates.stageMode !== undefined && VALID_STAGE_MODES.has(updates.stageMode)) {
    clean.stageMode = updates.stageMode;
  }
  if (updates.currentPhase !== undefined) {
    clean.currentPhase = clampStr(updates.currentPhase, 80);
  }
  if (updates.checkpointTotal !== undefined) {
    clean.checkpointTotal = Math.min(5000, safeNonNegInt(updates.checkpointTotal, 0));
  }
  if (updates.checkpointCompleted !== undefined) {
    clean.checkpointCompleted = Math.min(5000, safeNonNegInt(updates.checkpointCompleted, 0));
  }
  if (updates.pendingLeadIds !== undefined && Array.isArray(updates.pendingLeadIds)) {
    clean.pendingLeadIds = updates.pendingLeadIds
      .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      .slice(0, 500)
      .map((id) => clampStr(id.trim(), 128));
  }

  try {
    await updateDoc(doc(db, 'pipelineRuns', runId), clean);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function fetchPipelineRunRecord(
  runId: string,
): Promise<PipelineRunRecord | null> {
  if (!runId) return null;
  try {
    const snap = await getDoc(doc(db, 'pipelineRuns', runId));
    return snap.exists() ? (snap.data() as PipelineRunRecord) : null;
  } catch {
    return null;
  }
}

const VALID_QUALIFICATION_TIERS = new Set<EvaluatedGateAudit['qualificationTier']>([
  'TIER_1_CLEAN',
  'TIER_2_OVERCAP',
  'TIER_3_REVIEW',
  'TIER_4_FAIL',
]);

const VALID_EVALUATION_LAYERS = new Set<EvaluatedGateAudit['evaluationLayer']>([
  'deterministic_prescreen',
  'ai_structured_audit',
]);

const VALID_EMAIL_CONFIDENCES = new Set<LeadContactRecord['emailConfidence']>([
  'verified',
  'unverified',
  'accept_all',
  'no_match',
  'no_mx',
]);

const VALID_LIFECYCLE_STAGES = new Set<LeadLifecycleStage>([
  'NEW',
  'ENRICHING',
  'QUALIFIED',
  'OUTREACH',
  'ENGAGED',
  'PROPOSAL',
  'WON',
  'NURTURE',
  'DISQUALIFIED',
]);

export { buildSanitizedRunAuditEntryPayload };

export async function logRunAuditEntry(
  entry: Omit<RunAuditEntryRecord, 'entryId' | 'createdAt'>,
): Promise<string> {
  const entryId = randomId('aud');
  const payload = buildSanitizedRunAuditEntryPayload(entry, entryId, auth.currentUser?.uid);
  if (!payload.ownerId || !payload.runId || !payload.scopeId) {
    return entryId;
  }
  const path = `pipelineRuns/${payload.runId}/auditEntries/${payload.entryId}`;
  try {
    await setDoc(doc(db, 'pipelineRuns', payload.runId, 'auditEntries', payload.entryId), {
      ...payload,
      createdAt: serverTimestamp(),
    });
    return payload.entryId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function upsertDiscoveredLead(params: {
  ownerId: string;
  scopeId: string;
  runId: string;
  candidate: DiscoveredCandidate;
}): Promise<{ isNew: boolean; leadId: string; skippedPermission?: boolean }> {
  const leadId = sanitizeId(params.candidate.leadId, 'lead');
  const leadRef = doc(db, 'leads', leadId);
  let existed = false;
  let prevSourceCount = 0;
  let prevCompetitorTags: string[] = [];
  let prevCompetitorEvidence = '';

  try {
    const snap = await getDoc(leadRef);
    if (snap.exists()) {
      existed = true;
      const existing = snap.data() as LeadMasterRecord;
      prevSourceCount = existing.discoverySourceCount || 0;
      prevCompetitorTags = Array.isArray(existing.competitorTags) ? existing.competitorTags : [];
      prevCompetitorEvidence = existing.competitorEvidence || '';
    }
  } catch (err) {
    // A non-admin user may hit permission-denied on getDoc if this domain already exists in another unpermitted scope.
    const msg = err instanceof Error ? err.message : String(err);
    if (/permission|insufficient/i.test(msg)) {
      return { isNew: false, leadId, skippedPermission: true };
    }
    handleFirestoreError(err, OperationType.GET, `leads/${leadId}`);
  }

  const uploadedEmail = clampStr(params.candidate.email || '', 200);
  const uploadedPhone = clampStr(params.candidate.phone || '', 60);
  const mergedCompTags = mergeCompetitorTags(prevCompetitorTags, params.candidate.competitorTags);
  const mergedCompEvidence = clampStr(
    params.candidate.competitorEvidence || prevCompetitorEvidence,
    500,
  );

  try {
    const safeDomain = clampStr(params.candidate.domain, 255);
    if (!safeDomain) {
      throw new Error('Discovered candidate is missing a valid domain.');
    }
    if (existed) {
      const updatePayload: Record<string, unknown> = {
        lastRunId: params.runId,
        discoverySourceCount: Math.min(100, safeNonNegInt(prevSourceCount + 1, 1, 100)),
        updatedAt: serverTimestamp(),
      };
      if (uploadedEmail) updatePayload.primaryEmail = uploadedEmail;
      if (uploadedPhone) updatePayload.primaryPhone = uploadedPhone;
      if (params.candidate.city) updatePayload.city = clampStr(params.candidate.city, 120);
      if (mergedCompTags.length > 0) updatePayload.competitorTags = mergedCompTags;
      if (mergedCompEvidence) updatePayload.competitorEvidence = mergedCompEvidence;
      await updateDoc(leadRef, updatePayload);
    } else {
      await setDoc(leadRef, {
        leadId,
        ownerId: params.ownerId,
        scopeId: params.scopeId,
        lastRunId: params.runId,
        domain: safeDomain,
        companyName: clampStr(params.candidate.companyName, 240) || safeDomain.slice(0, 240),
        city: clampStr(params.candidate.city, 120),
        country: clampStr(params.candidate.country || 'India', 80),
        pipelineStatus: 'DISCOVERED',
        qualificationTier: 'PENDING',
        icpSegment: '',
        isExcluded: false,
        isQualified: false,
        triggeredExclusions: [],
        matchedSignalsCount: 0,
        discoverySourceCount: 1,
        crawlPagesCount: 0,
        contactsCount: 0,
        mxValid: false,
        estimatedTicketUsd: 0,
        estimatedHeadcount: 0,
        annualSavingsUsd: 0,
        annualSavingsInr: 0,
        purposeCode: '',
        legalName: '',
        cin: '',
        primaryEmail: uploadedEmail,
        primaryPhone: uploadedPhone,
        annualTurnover: '',
        forumSourcesCount: 0,
        summary: '',
        ...(mergedCompTags.length > 0 ? { competitorTags: mergedCompTags } : {}),
        ...(mergedCompEvidence ? { competitorEvidence: mergedCompEvidence } : {}),
        usedFallback: false,
        activeProvider: '',
        activeModel: '',
        modelNotice: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    const sourceRecordId = randomId('dsrc');
    await setDoc(doc(db, 'leads', leadId, 'discoverySources', sourceRecordId), {
      sourceRecordId,
      ownerId: params.ownerId,
      leadId,
      sourceId: clampStr(params.candidate.sourceId, 128) || 'discovery_source',
      sourceName: clampStr(params.candidate.sourceName, 200) || 'Discovery Source',
      sourceCategory: clampStr(params.candidate.sourceCategory, 80),
      sourceUrl: clampStr(params.candidate.sourceUrl, 1000),
      rawCardPayload: clampStr(params.candidate.rawCardPayload, 4000),
      discoveredAt: serverTimestamp(),
      createdAt: serverTimestamp(),
    });

    return { isNew: !existed, leadId, skippedPermission: false };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `leads/${leadId}`);
  }
}

export async function persistCrawlEvidence(params: {
  ownerId: string;
  leadId: string;
  mxValid: boolean;
  pages: CrawledPageData[];
}): Promise<void> {
  const pagesToSave = params.pages.slice(0, 12);
  const firstSiteEmail = params.mxValid
    ? pagesToSave.flatMap((p) => p.emails || []).find(Boolean) || ''
    : '';
  const firstSitePhone = pagesToSave.flatMap((p) => p.phones || []).find(Boolean) || '';

  try {
    // Write crawl evidence in small chunks (max 3 per batch) so non-admin multi-user rules stay well within Firestore read budgets
    for (let i = 0; i < pagesToSave.length; i += 3) {
      const chunk = pagesToSave.slice(i, i + 3);
      const batch = writeBatch(db);
      for (const p of chunk) {
        const evidenceId = randomId('ev');
        batch.set(doc(db, 'leads', params.leadId, 'crawlEvidence', evidenceId), {
          evidenceId,
          ownerId: params.ownerId,
          leadId: params.leadId,
          url: clampStr(p.url, 1000),
          subpath: clampStr(p.subpath, 200),
          httpStatus: Math.max(0, Math.min(999, Math.round(p.httpStatus || 200))),
          sha256Hash: clampStr(p.sha256Hash, 128),
          pageTitle: clampStr(p.pageTitle, 300),
          extractedTextClean: clampStr(p.extractedTextClean, 24000),
          emails: clampStrList(p.emails, 40, 180),
          phones: clampStrList(p.phones, 40, 60),
          currencies: clampStrList(p.currencies, 20, 40),
          techStack: clampStrList(p.techStack, 40, 80),
          legalMentions: clampStrList(p.legalMentions, 40, 200),
          createdAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }

    const leadUpdate: Record<string, unknown> = {
      pipelineStatus: 'CRAWLED',
      crawlPagesCount: Math.min(50, params.pages.length),
      mxValid: Boolean(params.mxValid),
      updatedAt: serverTimestamp(),
    };
    if (firstSiteEmail) leadUpdate.primaryEmail = clampStr(firstSiteEmail, 200);
    else if (!params.mxValid) leadUpdate.primaryEmail = '';
    if (firstSitePhone) leadUpdate.primaryPhone = clampStr(firstSitePhone, 60);

    await updateDoc(doc(db, 'leads', params.leadId), leadUpdate);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `leads/${params.leadId}/crawlEvidence`);
  }
}

export async function persistGateAudit(params: {
  ownerId: string;
  leadId: string;
  scopeId: string;
  runId: string;
  audit: EvaluatedGateAudit;
}): Promise<string> {
  const auditId = randomId('ga');
  const batch = writeBatch(db);
  const a = params.audit;
  const safeTicket = safeNonNegNumber(a.estimatedTicketUsd, 0);
  const safeHeadcount = safeNonNegInt(a.estimatedHeadcount, 0, 500_000);
  const safeTier: EvaluatedGateAudit['qualificationTier'] = VALID_QUALIFICATION_TIERS.has(
    a.qualificationTier,
  )
    ? a.qualificationTier
    : 'TIER_3_REVIEW';
  const safeLayer: EvaluatedGateAudit['evaluationLayer'] = VALID_EVALUATION_LAYERS.has(
    a.evaluationLayer,
  )
    ? a.evaluationLayer
    : 'ai_structured_audit';
  const safeMatchedSignals = clampStrList(a.matchedSignals, 30, 40);

  batch.set(doc(db, 'leads', params.leadId, 'gateAudits', auditId), {
    auditId,
    ownerId: params.ownerId,
    leadId: params.leadId,
    scopeId: params.scopeId,
    runId: params.runId,
    qualificationTier: safeTier,
    icpSegment: clampStr(a.icpSegment, 80),
    isExcluded: Boolean(a.isExcluded),
    isQualified: Boolean(a.isQualified),
    g1Pass: Boolean(a.g1Pass),
    g2Pass: Boolean(a.g2Pass),
    g3Pass: Boolean(a.g3Pass),
    g4Pass: Boolean(a.g4Pass),
    g5Pass: Boolean(a.g5Pass),
    g6Pass: Boolean(a.g6Pass),
    g7Pass: Boolean(a.g7Pass),
    triggeredExclusions: clampStrList(a.triggeredExclusions, 30, 40),
    matchedSignals: safeMatchedSignals,
    citations: clampStrList(a.citations, 30, 320),
    rationale: clampStr(a.rationale, 2000),
    evaluationLayer: safeLayer,
    estimatedTicketUsd: safeTicket,
    estimatedHeadcount: safeHeadcount,
    usedFallback: Boolean(a.modelMeta?.usedFallback),
    primaryModel: clampStr(a.modelMeta?.primaryModel, 120),
    activeProvider: clampStr(a.modelMeta?.activeProvider, 40),
    activeModel: clampStr(a.modelMeta?.activeModel, 120),
    modelNotice: clampStr(a.modelMeta?.transparencySummary, 500),
    createdAt: serverTimestamp(),
  });

  const auditCompTags = mergeCompetitorTags(a.competitorTags);
  const auditCompEvidence = clampStr(a.competitorEvidence || '', 500);
  const leadUpdatePayload: Record<string, unknown> = {
    lastRunId: params.runId,
    pipelineStatus: 'AUDITED',
    qualificationTier: safeTier,
    icpSegment: clampStr(a.icpSegment, 80),
    isExcluded: Boolean(a.isExcluded),
    isQualified: Boolean(a.isQualified),
    triggeredExclusions: clampStrList(a.triggeredExclusions, 30, 40),
    matchedSignalsCount: Math.min(50, safeMatchedSignals.length),
    estimatedTicketUsd: safeTicket,
    estimatedHeadcount: safeHeadcount,
    summary: clampStr(a.rationale, 1500),
    usedFallback: Boolean(a.modelMeta?.usedFallback),
    activeProvider: clampStr(a.modelMeta?.activeProvider, 40),
    activeModel: clampStr(a.modelMeta?.activeModel, 120),
    modelNotice: clampStr(a.modelMeta?.transparencySummary, 500),
    updatedAt: serverTimestamp(),
  };
  if (auditCompTags.length > 0) leadUpdatePayload.competitorTags = auditCompTags;
  if (auditCompEvidence) leadUpdatePayload.competitorEvidence = auditCompEvidence;

  batch.update(doc(db, 'leads', params.leadId), leadUpdatePayload);

  try {
    await batch.commit();
    return auditId;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `leads/${params.leadId}/gateAudits`);
  }
}

export async function persistEnrichmentAndContacts(params: {
  ownerId: string;
  leadId: string;
  scopeId: string;
  runId: string;
  companyName: string;
  domain: string;
  enrichment: EnrichmentBundle;
}): Promise<void> {
  const enrichmentId = randomId('enr');
  const e = params.enrichment;

  const companyEmails = clampStrList(e.companyEmails, 30, 190);
  const companyPhones = clampStrList(e.companyPhones, 30, 60);
  const forumSources = clampStrList(e.forumSources, 25, 160);
  const annualTurnover = clampStr(e.annualTurnover || 'Unverified', 120);
  const turnoverSource = clampStr(e.turnoverSource || '', 160);

  const confidenceOrder: Record<LeadContactRecord['emailConfidence'], number> = {
    verified: 4,
    accept_all: 3,
    unverified: 2,
    no_match: 1,
    no_mx: 0,
  };
  const contactsToSave = [...e.contacts]
    .sort((a, b) => (confidenceOrder[b.emailConfidence] || 0) - (confidenceOrder[a.emailConfidence] || 0))
    .slice(0, 6);
  const bestContactEmail =
    contactsToSave.find((c) => c.email && c.emailConfidence !== 'no_mx')?.email || '';
  const primaryEmail = clampStr(bestContactEmail || companyEmails[0] || '', 200);
  const primaryPhone = clampStr(
    contactsToSave.find((c) => c.phone)?.phone || companyPhones[0] || '',
    60,
  );

  const mcaReportJson = e.mcaReport
    ? clampStr(JSON.stringify(e.mcaReport), 12000)
    : '';
  const safeAuthorisedInr =
    typeof e.authorisedCapitalInr === 'number' &&
    Number.isFinite(e.authorisedCapitalInr) &&
    e.authorisedCapitalInr >= 0
      ? Math.round(e.authorisedCapitalInr)
      : null;
  const safePaidUpInr =
    typeof e.paidUpCapitalInr === 'number' &&
    Number.isFinite(e.paidUpCapitalInr) &&
    e.paidUpCapitalInr >= 0
      ? Math.round(e.paidUpCapitalInr)
      : null;

  let currentPath = `leads/${params.leadId}/enrichments`;
  let currentOp = OperationType.CREATE;
  try {
    // 1. Write statutory MCA & outreach enrichment record
    currentPath = `leads/${params.leadId}/enrichments/${enrichmentId}`;
    currentOp = OperationType.CREATE;
    await setDoc(doc(db, 'leads', params.leadId, 'enrichments', enrichmentId), {
      enrichmentId,
      ownerId: params.ownerId,
      leadId: params.leadId,
      legalName: clampStr(e.legalName, 240),
      cin: clampStr(e.cin, 64),
      entityType: clampStr(e.entityType || 'Unknown', 40),
      llpin: clampStr(e.llpin || '', 32),
      gstin: clampStr(e.gstin || '', 32),
      pan: clampStr(e.pan || '', 20),
      rocState: clampStr(e.rocState, 120),
      incorporationDate: clampStr(e.incorporationDate, 60),
      paidUpCapital: clampStr(e.paidUpCapital, 80),
      companyStatus: clampStr(e.companyStatus, 60),
      companyClass: clampStr(e.companyClass || '', 60),
      authorisedCapitalInr: safeAuthorisedInr,
      paidUpCapitalInr: safePaidUpInr,
      registeredAddress: clampStr(e.registeredAddress || '', 500),
      state: clampStr(e.state || '', 80),
      nicCode: clampStr(e.nicCode || '', 40),
      industry: clampStr(e.industry || '', 160),
      mcaEmail: clampStr(e.mcaEmail || '', 200),
      mcaConfidence: clampStr(e.mcaConfidence || 'LOW', 16),
      statusFlagged: Boolean(e.statusFlagged),
      legalNameSourceUrl: clampStr(e.legalNameSourceUrl || '', 500),
      cinSourceUrl: clampStr(e.cinSourceUrl || '', 500),
      mcaNotes: clampStr(e.mcaNotes || '', 1000),
      mcaReportJson,
      annualTurnover,
      turnoverSource,
      companyEmails,
      companyPhones,
      forumSources,
      purposeCode: clampStr(e.purposeCode, 40),
      invoiceCountPerMonth: safeNonNegInt(e.invoiceCountPerMonth, 0, 10_000),
      avgInvoiceUsd: safeNonNegNumber(e.avgInvoiceUsd, 0),
      monthlyVolumeUsd: safeNonNegNumber(e.monthlyVolumeUsd, 0),
      legacyBankMonthlyCostUsd: safeNonNegNumber(e.legacyBankMonthlyCostUsd, 0),
      jpslMonthlyCostUsd: safeNonNegNumber(e.jpslMonthlyCostUsd, 0),
      annualSavingsUsd: safeNonNegNumber(e.annualSavingsUsd, 0),
      annualSavingsInr: safeNonNegNumber(e.annualSavingsInr, 0),
      pitchSummary: clampStr(e.pitchSummary, 2000),
      sourceUrls: clampStrList(e.sourceUrls, 20, 480),
      usedFallback: Boolean(e.modelMeta.usedFallback),
      activeModel: clampStr(e.modelMeta.activeModel, 120),
      createdAt: serverTimestamp(),
    });

    // 2. Clean prior contacts if user has delete rights so stale/guessed contacts don't linger after re-enrichment
    try {
      const existingContactsSnap = await getDocs(
        collection(db, 'leads', params.leadId, 'contacts'),
      );
      if (!existingContactsSnap.empty) {
        for (let i = 0; i < existingContactsSnap.docs.length; i += 3) {
          const delBatch = writeBatch(db);
          for (const oldDoc of existingContactsSnap.docs.slice(i, i + 3)) {
            delBatch.delete(oldDoc.ref);
          }
          await delBatch.commit();
        }
      }
    } catch {
      // Non-fatal: run-only users may not have delete permissions; append continues safely
    }

    // Write verified contacts in small chunks (max 3 per batch) to stay strictly within Firestore rules read budgets for all users
    currentPath = `leads/${params.leadId}/contacts`;
    currentOp = OperationType.CREATE;
    for (let i = 0; i < contactsToSave.length; i += 3) {
      const chunk = contactsToSave.slice(i, i + 3);
      const batch = writeBatch(db);
      for (const c of chunk) {
        const contactId = randomId('cnt');
        batch.set(doc(db, 'leads', params.leadId, 'contacts', contactId), {
          contactId,
          ownerId: params.ownerId,
          leadId: params.leadId,
          scopeId: params.scopeId,
          runId: params.runId,
          companyName: clampStr(params.companyName, 240),
          domain: clampStr(params.domain, 255),
          fullName: clampStr(c.fullName, 160) || `${clampStr(params.companyName, 100)} Contact Desk`,
          rawTitle: clampStr(c.rawTitle, 160),
          normalizedRole: clampStr(c.normalizedRole, 80),
          din: clampStr(c.din, 40),
          email: clampStr(c.email, 200),
          phone: clampStr(c.phone || '', 60),
          emailConfidence: VALID_EMAIL_CONFIDENCES.has(c.emailConfidence)
            ? c.emailConfidence
            : c.email
              ? 'unverified'
              : 'no_match',
          mxValid: Boolean(c.mxValid),
          linkedinUrl: clampStr(c.linkedinUrl, 500),
          sourceNote: clampStr(c.sourceNote, 300),
          createdAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }

    // 3. Update parent lead summary fields
    currentPath = `leads/${params.leadId}`;
    currentOp = OperationType.UPDATE;
    await updateDoc(doc(db, 'leads', params.leadId), {
      pipelineStatus: 'ENRICHED',
      contactsCount: Math.min(50, contactsToSave.length),
      annualSavingsUsd: safeNonNegNumber(e.annualSavingsUsd, 0),
      annualSavingsInr: safeNonNegNumber(e.annualSavingsInr, 0),
      purposeCode: clampStr(e.purposeCode, 40),
      legalName: clampStr(e.legalName, 240),
      cin: clampStr(e.cin, 64),
      entityType: clampStr(e.entityType || 'Unknown', 40),
      llpin: clampStr(e.llpin || '', 32),
      gstin: clampStr(e.gstin || '', 32),
      pan: clampStr(e.pan || '', 20),
      companyStatus: clampStr(e.companyStatus || 'Unverified', 60),
      mcaConfidence: clampStr(e.mcaConfidence || 'LOW', 16),
      statusFlagged: Boolean(e.statusFlagged),
      primaryEmail,
      primaryPhone,
      annualTurnover,
      forumSourcesCount: Math.min(50, forumSources.length),
      summary: clampStr(e.pitchSummary, 1500),
      usedFallback: Boolean(e.modelMeta.usedFallback),
      activeProvider: clampStr(e.modelMeta.activeProvider, 40),
      activeModel: clampStr(e.modelMeta.activeModel, 120),
      modelNotice: clampStr(e.modelMeta.transparencySummary, 500),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, currentOp, currentPath);
  }
}

export async function fetchLeadDossier(
  leadId: string,
): Promise<{
  discoverySources: LeadDiscoverySourceRecord[];
  crawlEvidence: CrawlEvidenceRecord[];
  gateAudits: GateAuditRecord[];
  enrichments: LeadEnrichmentRecord[];
  contacts: LeadContactRecord[];
  mcpExecutions: LeadMcpExecutionRecord[];
}> {
  const loadSub = async <T,>(sub: string): Promise<T[]> => {
    try {
      const q = query(collection(db, 'leads', leadId, sub), limit(40));
      const snap = await getDocs(q);
      return snap.docs
        .map((d) => d.data() as T)
        .sort((a, b) => {
          const da = toDateSafe((a as { createdAt?: unknown }).createdAt)?.getTime() || 0;
          const dbTime = toDateSafe((b as { createdAt?: unknown }).createdAt)?.getTime() || 0;
          return dbTime - da;
        });
    } catch {
      return [];
    }
  };

  const [discoverySources, crawlEvidence, gateAudits, enrichments, contacts, mcpExecutions] =
    await Promise.all([
      loadSub<LeadDiscoverySourceRecord>('discoverySources'),
      loadSub<CrawlEvidenceRecord>('crawlEvidence'),
      loadSub<GateAuditRecord>('gateAudits'),
      loadSub<LeadEnrichmentRecord>('enrichments'),
      loadSub<LeadContactRecord>('contacts'),
      loadSub<LeadMcpExecutionRecord>('mcpExecutions'),
    ]);

  return { discoverySources, crawlEvidence, gateAudits, enrichments, contacts, mcpExecutions };
}

export async function fetchLeadCrawlPagesOnly(
  leadId: string,
): Promise<CrawlEvidenceRecord[]> {
  try {
    const q = query(collection(db, 'leads', leadId, 'crawlEvidence'), limit(12));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => d.data() as CrawlEvidenceRecord)
      .sort((a, b) => {
        const da = toDateSafe(a.createdAt)?.getTime() || 0;
        const dbTime = toDateSafe(b.createdAt)?.getTime() || 0;
        return dbTime - da;
      });
  } catch {
    return [];
  }
}

export async function fetchRunAuditEntries(
  runId: string,
): Promise<RunAuditEntryRecord[]> {
  const path = `pipelineRuns/${runId}/auditEntries`;
  try {
    const q = query(collection(db, 'pipelineRuns', runId, 'auditEntries'), limit(600));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => d.data() as RunAuditEntryRecord)
      .sort((a, b) => {
        const ta = toDateSafe(a.createdAt)?.getTime() || 0;
        const tb = toDateSafe(b.createdAt)?.getTime() || 0;
        return tb - ta;
      });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function fetchAllContactsForWorkspace(params: {
  isAdmin: boolean;
  allScopes: boolean;
  visibleLeads: LeadMasterRecord[];
}): Promise<LeadContactRecord[]> {
  if (params.isAdmin) {
    try {
      const q = query(collectionGroup(db, 'contacts'), limit(5000));
      const snap = await getDocs(q);
      return snap.docs
        .map((d) => d.data() as LeadContactRecord)
        .sort((a, b) => {
          const ta = toDateSafe(a.createdAt)?.getTime() || 0;
          const tb = toDateSafe(b.createdAt)?.getTime() || 0;
          return tb - ta;
        });
    } catch {
      // Fall through to per-lead contact loading so non-admin or indexed environments never fail
    }
  }

  // Load contacts directly from permitted leads without truncation for admins
  const leadsWithContactsAll = params.visibleLeads.filter(
    (l) => l.contactsCount > 0 || l.pipelineStatus === 'ENRICHED',
  );
  const leadsWithContacts = params.isAdmin ? leadsWithContactsAll : leadsWithContactsAll.slice(0, 400);
  const allContacts: LeadContactRecord[] = [];
  const chunkSize = 15;

  for (let i = 0; i < leadsWithContacts.length; i += chunkSize) {
    const chunk = leadsWithContacts.slice(i, i + chunkSize);
    const results = await Promise.all(
      chunk.map(async (lead) => {
        try {
          const q = query(collection(db, 'leads', lead.leadId, 'contacts'), limit(25));
          const snap = await getDocs(q);
          return snap.docs.map((d) => d.data() as LeadContactRecord);
        } catch {
          return [];
        }
      }),
    );
    for (const list of results) {
      allContacts.push(...list);
    }
  }

  return allContacts.sort((a, b) => {
    const ta = toDateSafe(a.createdAt)?.getTime() || 0;
    const tb = toDateSafe(b.createdAt)?.getTime() || 0;
    return tb - ta;
  });
}

export async function deleteLeadRecord(leadId: string): Promise<void> {
  const subs = [
    'discoverySources',
    'crawlEvidence',
    'gateAudits',
    'enrichments',
    'contacts',
    'mcpExecutions',
  ];
  try {
    for (const sub of subs) {
      const q = query(collection(db, 'leads', leadId, sub), limit(100));
      const snap = await getDocs(q);
      // Chunk deletes to 3 docs per batch to stay well inside Firestore rules get() limits for Scope Admins
      for (let i = 0; i < snap.docs.length; i += 3) {
        const chunk = snap.docs.slice(i, i + 3);
        const batch = writeBatch(db);
        chunk.forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
    }
    await deleteDoc(doc(db, 'leads', leadId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `leads/${leadId}`);
  }
}

export interface BulkDeleteLeadsResult {
  deletedIds: string[];
  failedIds: string[];
  errors: string[];
}

export async function deleteLeadRecordsBulk(
  leadIds: string[],
  onProgress?: (progress: {
    completed: number;
    total: number;
    deleted: number;
    failed: number;
    currentLeadId: string;
  }) => void,
): Promise<BulkDeleteLeadsResult> {
  const uniqueIds = Array.from(new Set(leadIds.filter(Boolean)));
  const total = uniqueIds.length;
  if (total === 0) {
    return { deletedIds: [], failedIds: [], errors: [] };
  }

  const queue = [...uniqueIds];
  const deletedIds: string[] = [];
  const failedIds: string[] = [];
  const errors: string[] = [];
  let completed = 0;

  const workers = Math.min(2, Math.max(1, total));
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (queue.length > 0) {
        const nextId = queue.shift();
        if (!nextId) break;
        onProgress?.({
          completed,
          total,
          deleted: deletedIds.length,
          failed: failedIds.length,
          currentLeadId: nextId,
        });
        try {
          await deleteLeadRecord(nextId);
          deletedIds.push(nextId);
        } catch (err) {
          failedIds.push(nextId);
          errors.push(err instanceof Error ? err.message : String(err));
        } finally {
          completed += 1;
          onProgress?.({
            completed,
            total,
            deleted: deletedIds.length,
            failed: failedIds.length,
            currentLeadId: nextId,
          });
        }
      }
    }),
  );

  return { deletedIds, failedIds, errors };
}

export async function saveMcpConnector(
  ownerId: string,
  connector: Partial<McpConnectorRecord> & {
    scopeId: string;
    name: string;
    endpointUrl: string;
  },
): Promise<string> {
  const isUpdate = Boolean(connector.connectorId);
  const connectorId = connector.connectorId || randomId('mcp');
  const path = `mcpConnectors/${connectorId}`;

  const cleanUrl = clampStr(connector.endpointUrl, 1000);
  if (cleanUrl.length < 8) {
    throw new Error('Enter a valid HTTPS MCP server endpoint URL.');
  }

  const transport: McpConnectorRecord['transport'] =
    connector.transport === 'sse' ? 'sse' : 'streamable_http';
  const authType: McpConnectorRecord['authType'] =
    connector.authType === 'bearer' || connector.authType === 'api_key'
      ? connector.authType
      : 'none';
  const perspective: McpConnectorRecord['perspective'] =
    connector.perspective === 'lead_enrichment' ||
    connector.perspective === 'lead_lifecycle' ||
    connector.perspective === 'business_growth' ||
    connector.perspective === 'full_funnel'
      ? connector.perspective
      : 'lead_enrichment';
  const lastTestStatus: McpConnectorRecord['lastTestStatus'] =
    connector.lastTestStatus === 'connected' || connector.lastTestStatus === 'error'
      ? connector.lastTestStatus
      : 'untested';

  const sharedFields = {
    scopeId: connector.scopeId === 'ALL' ? 'ALL' : sanitizeId(connector.scopeId, 'scope'),
    catalogId: clampStr(connector.catalogId ?? '', 120),
    name: clampStr(connector.name, 160) || 'MCP Connector',
    provider: clampStr(connector.provider ?? '', 120),
    description: clampStr(connector.description ?? '', 1000),
    endpointUrl: cleanUrl,
    docsUrl: clampStr(connector.docsUrl ?? '', 600),
    transport,
    authType,
    authHeaderName: clampStr(connector.authHeaderName ?? '', 80),
    perspective,
    category: clampStr(connector.category ?? 'Lead & Contact Enrichment', 80),
    lifecycleStages: clampStrList(connector.lifecycleStages, 15, 40) as LeadLifecycleStage[],
    growthOutcomes: clampStrList(connector.growthOutcomes, 15, 100),
    enabled: connector.enabled ?? true,
    autoRunOnEnrich: Boolean(connector.autoRunOnEnrich),
    defaultToolName: clampStr(connector.defaultToolName ?? '', 160),
    discoveredToolsJson: clampStr(connector.discoveredToolsJson ?? '[]', 12000),
    lastTestStatus,
    lastTestMessage: clampStr(connector.lastTestMessage ?? '', 400),
    lastTestedAt: clampStr(connector.lastTestedAt ?? '', 60),
    updatedAt: serverTimestamp(),
  };

  try {
    if (isUpdate) {
      await updateDoc(doc(db, 'mcpConnectors', connectorId), sharedFields);
    } else {
      await setDoc(doc(db, 'mcpConnectors', connectorId), {
        connectorId,
        ownerId,
        ...sharedFields,
        createdAt: serverTimestamp(),
      });
    }
    await recordAppVersionChange({
      category: 'mcp_connector',
      action: isUpdate ? 'update' : 'create',
      targetId: connectorId,
      targetName: sharedFields.name,
      scopeId: sharedFields.scopeId,
      summary: `${isUpdate ? 'Updated' : 'Created'} MCP connector "${sharedFields.name}"`,
      afterObj: { name: sharedFields.name, endpointUrl: sharedFields.endpointUrl, scopeId: sharedFields.scopeId },
    });
    return connectorId;
  } catch (err) {
    handleFirestoreError(err, isUpdate ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function deleteMcpConnector(connectorId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'mcpConnectors', connectorId));
    await recordAppVersionChange({
      category: 'mcp_connector',
      action: 'delete',
      targetId: connectorId,
      targetName: connectorId,
      summary: `Deleted MCP connector ${connectorId}`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `mcpConnectors/${connectorId}`);
  }
}

export async function updateLeadLifecycle(
  leadId: string,
  updates: {
    lifecycleStage?: LeadLifecycleStage;
    lifecycleNotes?: string;
    crmExternalUrl?: string;
    lastMcpSyncAt?: string;
    mcpEnrichedCount?: number;
    primaryEmail?: string;
    primaryPhone?: string;
    summary?: string;
    contactsCount?: number;
  },
): Promise<void> {
  const path = `leads/${leadId}`;
  const clean: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (updates.lifecycleStage !== undefined && VALID_LIFECYCLE_STAGES.has(updates.lifecycleStage)) {
    clean.lifecycleStage = updates.lifecycleStage;
  }
  if (updates.lifecycleNotes !== undefined) {
    clean.lifecycleNotes = clampStr(updates.lifecycleNotes, 1500);
  }
  if (updates.crmExternalUrl !== undefined) {
    clean.crmExternalUrl = clampStr(updates.crmExternalUrl, 600);
  }
  if (updates.lastMcpSyncAt !== undefined) {
    clean.lastMcpSyncAt = clampStr(updates.lastMcpSyncAt, 60);
  }
  if (updates.mcpEnrichedCount !== undefined) {
    clean.mcpEnrichedCount = safeNonNegInt(updates.mcpEnrichedCount, 0, 10000);
  }
  if (updates.primaryEmail !== undefined) {
    clean.primaryEmail = clampStr(updates.primaryEmail, 200);
  }
  if (updates.primaryPhone !== undefined) {
    clean.primaryPhone = clampStr(updates.primaryPhone, 60);
  }
  if (updates.summary !== undefined) {
    clean.summary = clampStr(updates.summary, 1500);
  }
  if (updates.contactsCount !== undefined) {
    clean.contactsCount = safeNonNegInt(updates.contactsCount, 0, 500);
  }

  try {
    await updateDoc(doc(db, 'leads', leadId), clean);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function applyMcpExecutionToLead(params: {
  ownerId: string;
  lead: LeadMasterRecord;
  connector: Pick<McpConnectorRecord, 'connectorId' | 'name'>;
  result: McpExecuteResponse;
  applySuggestedStage?: boolean;
}): Promise<{ executionId: string; contactsAdded: number }> {
  const executionId = randomId('mcpx');
  const leadId = params.lead.leadId;
  const extracted = params.result.extracted || {
    emails: [],
    phones: [],
    contacts: [],
    summaryAppend: '',
    crmExternalUrl: '',
  };
  const currentStage = params.lead.lifecycleStage || 'NEW';
  const nextStage =
    params.applySuggestedStage && extracted.suggestedLifecycleStage
      ? extracted.suggestedLifecycleStage
      : currentStage;

  // 1. Log permanent execution audit trail under leads/{leadId}/mcpExecutions
  const execPath = `leads/${leadId}/mcpExecutions/${executionId}`;
  try {
    await setDoc(doc(db, 'leads', leadId, 'mcpExecutions', executionId), {
      executionId,
      ownerId: params.ownerId,
      leadId,
      scopeId: params.lead.scopeId,
      connectorId: clampStr(params.connector.connectorId, 128),
      connectorName: clampStr(params.connector.name, 160),
      toolName: clampStr(params.result.toolName || 'tool', 160),
      lifecycleStage: clampStr(nextStage, 40),
      status: params.result.ok ? 'WORKED' : 'FAILED',
      summary: clampStr(params.result.summary || '', 1500),
      extractedDataJson: clampStr(JSON.stringify(extracted), 10000),
      durationMs: safeNonNegInt(params.result.durationMs, 0, 600000),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, execPath);
  }

  let contactsAdded = 0;

  if (params.result.ok) {
    // 2. Append any newly discovered contacts (capped to 4 per execution)
    const draftContacts = (extracted.contacts || []).slice(0, 4);
    if (draftContacts.length > 0) {
      try {
        for (let i = 0; i < draftContacts.length; i += 3) {
          const chunk = draftContacts.slice(i, i + 3);
          const batch = writeBatch(db);
          for (const c of chunk) {
            const contactId = randomId('cnt');
            batch.set(doc(db, 'leads', leadId, 'contacts', contactId), {
              contactId,
              ownerId: params.ownerId,
              leadId,
              scopeId: params.lead.scopeId,
              runId: params.lead.lastRunId || executionId,
              companyName: clampStr(params.lead.companyName, 240),
              domain: clampStr(params.lead.domain, 255),
              fullName: clampStr(c.fullName || `${params.lead.companyName} Contact`, 160),
              rawTitle: clampStr(c.rawTitle || 'MCP Enriched Contact', 160),
              normalizedRole: clampStr(c.rawTitle || 'Decision Maker', 80),
              din: '',
              email: clampStr(c.email || '', 200),
              phone: clampStr(c.phone || '', 60),
              emailConfidence: c.email ? 'unverified' : 'no_match',
              mxValid: Boolean(params.lead.mxValid),
              linkedinUrl: clampStr(c.linkedinUrl || '', 500),
              sourceNote: clampStr(`MCP: ${params.connector.name} (${params.result.toolName})`, 300),
              createdAt: serverTimestamp(),
            });
            contactsAdded += 1;
          }
          await batch.commit();
        }
      } catch {
        // Non-fatal: keep execution record & lead sync update
      }
    }

    // 3. Merge newly discovered primary email / phone / CRM URL / lifecycle stage onto LeadMaster
    const leadPatch: Parameters<typeof updateLeadLifecycle>[1] = {
      lastMcpSyncAt: new Date().toISOString(),
      mcpEnrichedCount: (params.lead.mcpEnrichedCount || 0) + 1,
    };
    if (!params.lead.primaryEmail && extracted.emails && extracted.emails[0]) {
      leadPatch.primaryEmail = extracted.emails[0];
    }
    if (!params.lead.primaryPhone && extracted.phones && extracted.phones[0]) {
      leadPatch.primaryPhone = extracted.phones[0];
    }
    if (extracted.crmExternalUrl) {
      leadPatch.crmExternalUrl = extracted.crmExternalUrl;
    }
    if (contactsAdded > 0) {
      leadPatch.contactsCount = Math.min(500, (params.lead.contactsCount || 0) + contactsAdded);
    }
    if (params.applySuggestedStage && extracted.suggestedLifecycleStage) {
      leadPatch.lifecycleStage = extracted.suggestedLifecycleStage;
    }
    await updateLeadLifecycle(leadId, leadPatch);
  }

  return { executionId, contactsAdded };
}

/**
 * Records an immutable application version & configuration change audit log in `/appVersions/{changeId}`.
 * Non-fatal so auxiliary version audit never blocks the primary save operation.
 */
export async function recordAppVersionChange(params: {
  category: AppVersionChangeCategory;
  action: AppVersionChangeAction;
  targetId: string;
  targetName?: string;
  scopeId?: string;
  summary: string;
  beforeObj?: unknown;
  afterObj?: unknown;
  actorRole?: string;
}): Promise<string | null> {
  try {
    const currentUser = auth.currentUser;
    if (!currentUser?.uid) return null;
    const changeId = randomId('ver');
    const actorEmail = normalizeEmailId(currentUser.email || '') || currentUser.uid;
    const beforeJson = params.beforeObj ? clampStr(JSON.stringify(params.beforeObj), 8000) : '';
    const afterJson = params.afterObj ? clampStr(JSON.stringify(params.afterObj), 8000) : '';

    await setDoc(doc(db, 'appVersions', changeId), {
      changeId,
      appVersion: APP_VERSION,
      actorUid: currentUser.uid,
      actorEmail: clampStr(actorEmail, 200),
      actorRole: clampStr(params.actorRole || 'Operator', 80),
      category: params.category,
      action: params.action,
      targetId: clampStr(params.targetId, 160),
      targetName: clampStr(params.targetName || params.targetId, 200),
      scopeId: clampStr(params.scopeId || '', 128),
      summary: clampStr(params.summary, 600) || `${params.action} ${params.category}`,
      beforeJson,
      afterJson,
      createdAt: serverTimestamp(),
    });
    return changeId;
  } catch {
    return null;
  }
}

export async function fetchAppVersionChanges(maxLimit = 400): Promise<AppVersionChangeRecord[]> {
  try {
    const q = query(collection(db, 'appVersions'), limit(maxLimit));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => d.data() as AppVersionChangeRecord)
      .sort((a, b) => {
        const ta = toDateSafe(a.createdAt)?.getTime() || 0;
        const tb = toDateSafe(b.createdAt)?.getTime() || 0;
        return tb - ta;
      });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'appVersions');
  }
}

/**
 * Persists run-level captured technical call logs (AI, API, Bot/Crawler, MCP, Service)
 * into `/pipelineRuns/{runId}/techLogs/{logId}` for permanent per-run observability & export.
 */
export async function savePipelineRunTechLogs(params: {
  ownerId: string;
  runId: string;
  scopeId: string;
  logs: TechLogEntry[];
}): Promise<number> {
  if (!params.runId || !params.ownerId || !Array.isArray(params.logs) || params.logs.length === 0) {
    return 0;
  }
  const sliced = params.logs.slice(0, 300);
  let saved = 0;
  try {
    // Write in chunks of 5 so non-admin rule read budgets stay low
    for (let i = 0; i < sliced.length; i += 5) {
      const chunk = sliced.slice(i, i + 5);
      const batch = writeBatch(db);
      for (const entry of chunk) {
        const logId = sanitizeId(entry.id || randomId('tlog'), 'tlog');
        batch.set(doc(db, 'pipelineRuns', params.runId, 'techLogs', logId), {
          logId,
          ownerId: params.ownerId,
          runId: params.runId,
          scopeId: clampStr(entry.scopeId || params.scopeId, 128),
          timestamp: clampStr(entry.timestamp || new Date().toISOString(), 60),
          level: entry.level === 'error' || entry.level === 'warn' ? entry.level : 'info',
          subsystem: clampStr(entry.subsystem || 'service', 40),
          provider: clampStr(entry.provider || '', 80),
          model: clampStr(entry.model || '', 120),
          method: clampStr(entry.method || '', 16),
          path: clampStr(entry.path || '', 300),
          targetUrl: clampStr(entry.targetUrl || '', 500),
          actorEmail: clampStr(entry.actorEmail || '', 200),
          message: clampStr(entry.message || '', 800),
          status: typeof entry.status === 'number' ? entry.status : null,
          durationMs: typeof entry.durationMs === 'number' ? Math.max(0, Math.round(entry.durationMs)) : null,
          domain: clampStr(entry.domain || '', 255),
          leadId: clampStr(entry.leadId || '', 128),
          details: entry.details ? clampStr(entry.details, 4000) : '',
          stack: entry.stack ? clampStr(entry.stack, 2000) : '',
          createdAt: serverTimestamp(),
        });
        saved += 1;
      }
      await batch.commit();
    }
    return saved;
  } catch {
    return saved;
  }
}

export async function fetchPipelineRunTechLogs(runId: string): Promise<TechLogEntry[]> {
  if (!runId) return [];
  try {
    const q = query(collection(db, 'pipelineRuns', runId, 'techLogs'), limit(500));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const raw = d.data() as Record<string, unknown>;
        const detailsText =
          typeof raw.details === 'string' && raw.details.trim()
            ? raw.details
            : typeof raw.detailsJson === 'string' && raw.detailsJson.trim()
              ? raw.detailsJson
              : undefined;
        const statusNum =
          typeof raw.status === 'number'
            ? raw.status
            : typeof raw.httpStatus === 'number'
              ? raw.httpStatus
              : undefined;
        return {
          id: String(raw.logId || d.id),
          timestamp: String(raw.timestamp || ''),
          level: (raw.level === 'error' || raw.level === 'warn' ? raw.level : 'info') as TechLogEntry['level'],
          subsystem: String(raw.subsystem || 'service') as TechLogEntry['subsystem'],
          provider: raw.provider ? String(raw.provider) : undefined,
          model: raw.model ? String(raw.model) : undefined,
          method: raw.method ? String(raw.method) : undefined,
          path: raw.path ? String(raw.path) : undefined,
          targetUrl: raw.targetUrl ? String(raw.targetUrl) : undefined,
          actorEmail: raw.actorEmail ? String(raw.actorEmail) : undefined,
          message: String(raw.message || ''),
          runId: String(raw.runId || runId),
          scopeId: raw.scopeId ? String(raw.scopeId) : undefined,
          domain: raw.domain ? String(raw.domain) : undefined,
          leadId: raw.leadId ? String(raw.leadId) : undefined,
          status: statusNum,
          durationMs: typeof raw.durationMs === 'number' ? raw.durationMs : undefined,
          details: detailsText,
          stack: raw.stack ? String(raw.stack) : undefined,
        };
      })
      .sort((a, b) => (a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : 0));
  } catch {
    return [];
  }
}

/**
 * Synchronizes all workspace Firestore collections and reconciles cached lead summary
 * counters (contactsCount, primaryEmail, primaryPhone) across scopes.
 */
export async function syncWorkspaceDatabases(params: {
  isAdmin: boolean;
  visibleLeads: LeadMasterRecord[];
  actorEmail?: string;
}): Promise<DatabaseSyncReport> {
  const startedAt = Date.now();
  const [scopesSnap, rulesSnap, sourcesSnap, runsSnap, mcpSnap] = await Promise.all([
    getDocs(query(collection(db, 'harvestScopes'), limit(300))),
    getDocs(query(collection(db, 'gateRules'), limit(1500))),
    getDocs(query(collection(db, 'customSources'), limit(500))),
    getDocs(query(collection(db, 'pipelineRuns'), limit(500))),
    getDocs(query(collection(db, 'mcpConnectors'), limit(200))),
  ]);

  let accessGrantsCount = 0;
  if (params.isAdmin) {
    try {
      const grantsSnap = await getDocs(query(collection(db, 'accessGrants'), limit(500)));
      accessGrantsCount = grantsSnap.size;
    } catch {
      accessGrantsCount = 0;
    }
  }

  let contactsTotal = 0;
  let repairedLeadsCount = 0;
  const contacts = await fetchAllContactsForWorkspace({
    isAdmin: params.isAdmin,
    allScopes: params.isAdmin,
    visibleLeads: params.visibleLeads,
  });
  contactsTotal = contacts.length;

  const contactsByLead = new Map<string, LeadContactRecord[]>();
  for (const c of contacts) {
    if (!c.leadId) continue;
    const arr = contactsByLead.get(c.leadId) || [];
    arr.push(c);
    contactsByLead.set(c.leadId, arr);
  }

  for (const lead of params.visibleLeads) {
    const actualContacts = contactsByLead.get(lead.leadId) || [];
    const expectedCount = actualContacts.length;
    const firstEmail = actualContacts.find((c) => c.email)?.email || '';
    const firstPhone = actualContacts.find((c) => c.phone)?.phone || '';
    const needsCountFix = expectedCount > 0 && lead.contactsCount !== expectedCount;
    const needsEmailFix = !lead.primaryEmail && Boolean(firstEmail);
    const needsPhoneFix = !lead.primaryPhone && Boolean(firstPhone);
    if (needsCountFix || needsEmailFix || needsPhoneFix) {
      try {
        const patch: Record<string, unknown> = { updatedAt: serverTimestamp() };
        if (needsCountFix) patch.contactsCount = Math.min(500, expectedCount);
        if (needsEmailFix) patch.primaryEmail = clampStr(firstEmail, 200);
        if (needsPhoneFix) patch.primaryPhone = clampStr(firstPhone, 60);
        await updateDoc(doc(db, 'leads', lead.leadId), patch);
        repairedLeadsCount += 1;
      } catch {
        // Non-fatal per-lead reconciliation
      }
    }
  }

  const report: DatabaseSyncReport = {
    syncedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    scopesCount: scopesSnap.size,
    gateRulesCount: rulesSnap.size,
    customSourcesCount: sourcesSnap.size,
    leadsCount: params.visibleLeads.length,
    contactsCount: contactsTotal,
    pipelineRunsCount: runsSnap.size,
    mcpConnectorsCount: mcpSnap.size,
    accessGrantsCount,
    repairedLeadsCount,
  };

  await recordAppVersionChange({
    category: 'database_sync',
    action: 'sync',
    targetId: 'workspace_databases',
    targetName: 'All Workspace Firestore Databases',
    summary: `Synchronized databases (${report.scopesCount} scopes, ${report.leadsCount} leads, ${report.contactsCount} contacts, ${report.repairedLeadsCount} repaired) in ${report.durationMs}ms`,
    afterObj: report,
  });

  return report;
}

