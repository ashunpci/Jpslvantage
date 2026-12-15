import type {
  AccessGrantRecord,
  AccessGrantRole,
  UserType,
} from './types.ts';

const EMAIL_ID_REGEX = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;
const USER_TYPE_ORDER: readonly UserType[] = ['super_admin', 'tech', 'business'];

export type GranularRightKey =
  | 'view'
  | 'run'
  | 'download'
  | 'tech'
  | 'scope_admin'
  | 'super_admin';

export interface ReconcileAccessGrantInput {
  email: string;
  /**
   * 'supersede' (default): Incoming form/spec replaces existing role, persona, flags, and scopes
   * while logically enforcing invariants and preserving non-empty displayName/notes if omitted.
   * 'merge': Partial delta update (inline toggles, adding/removing individual scopes or rights)
   * starting from `existing` and logically superseding any conflicting given vs taken rights.
   */
  mode?: 'supersede' | 'merge';
  displayName?: string;
  notes?: string;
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
}

export interface ReconciledAccessGrant {
  grantId: string;
  email: string;
  displayName: string;
  role: AccessGrantRole;
  userType: UserType;
  allowedUserTypes: UserType[];
  isActive: boolean;
  allScopes: boolean;
  allowedScopeIds: string[];
  canView: boolean;
  canRun: boolean;
  canDownload: boolean;
  notes: string;
}

export interface AccessRightsDiff {
  isUpdate: boolean;
  hasChanges: boolean;
  given: string[];
  taken: string[];
  kept: string[];
}

export function normalizeEmailKey(raw: string): string {
  return String(raw || '').trim().toLowerCase();
}

export function isValidEmailKey(raw: string): boolean {
  const norm = normalizeEmailKey(raw);
  return norm.length >= 5 && norm.length <= 200 && EMAIL_ID_REGEX.test(norm);
}

function clampString(val: unknown, max: number): string {
  return String(val ?? '').trim().slice(0, max);
}

function sanitizeScopeIdList(list: unknown, maxItems = 50): string[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const id = String(item ?? '').trim().slice(0, 128);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function sanitizeUserTypeList(
  raw: unknown,
  isSuperAdmin: boolean,
  fallbackPrimary?: UserType,
): UserType[] {
  if (isSuperAdmin) {
    return ['super_admin', 'tech', 'business'];
  }
  const picked = new Set<UserType>();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (item === 'tech' || item === 'business') {
        picked.add(item);
      }
    }
  }
  if (picked.size === 0) {
    if (fallbackPrimary === 'tech') {
      picked.add('tech');
      picked.add('business');
    } else {
      picked.add('business');
    }
  }
  return USER_TYPE_ORDER.filter((t) => t !== 'super_admin' && picked.has(t));
}

/**
 * Deterministic, email-keyed access grant reconciler.
 *
 * Guarantees that when a user already has rights under `email` and new rights are
 * given or taken away, conflicting rights are logically superseded with zero stale
 * privilege leakage (e.g., demoting Super Admin removes `allScopes` and `super_admin`
 * from `allowedUserTypes`; taking `canRun` demotes Operator/Scope Admin appropriately;
 * taking `canView` revokes dependent `canRun`/`canDownload`; removing a scope or right
 * supersedes prior possession).
 */
export function reconcileAccessGrant(
  existing: Partial<AccessGrantRecord> | null | undefined,
  incoming: ReconcileAccessGrantInput,
): ReconciledAccessGrant {
  const emailId = normalizeEmailKey(incoming.email || existing?.email || '');
  if (!isValidEmailKey(emailId)) {
    throw new Error(`Invalid email address: ${incoming.email || existing?.email || ''}`);
  }

  const mode = incoming.mode || 'supersede';
  const prev = existing || null;
  const prevIsSuperAdmin = Boolean(prev && prev.role === 'admin' && prev.allScopes);

  const grantSet = new Set<GranularRightKey>(incoming.grantRights || []);
  const revokeSet = new Set<GranularRightKey>(incoming.revokeRights || []);

  // Preserve displayName / notes if left blank on an update unless explicitly provided
  const incomingName =
    incoming.displayName !== undefined ? clampString(incoming.displayName, 120) : undefined;
  const displayName =
    incomingName !== undefined && (incomingName.length > 0 || !prev)
      ? incomingName
      : clampString(prev?.displayName || '', 120);

  const incomingNotes =
    incoming.notes !== undefined ? clampString(incoming.notes, 500) : undefined;
  const notes =
    incomingNotes !== undefined && (incomingNotes.length > 0 || !prev)
      ? incomingNotes
      : clampString(prev?.notes || '', 500);

  const isActive =
    incoming.isActive !== undefined ? Boolean(incoming.isActive) : prev ? Boolean(prev.isActive) : true;

  // 1. Resolve role & allScopes intent
  let role: AccessGrantRole =
    incoming.role ?? (mode === 'merge' && prev?.role ? prev.role : 'viewer');
  let allScopes: boolean =
    incoming.allScopes !== undefined
      ? Boolean(incoming.allScopes)
      : mode === 'merge' && prev
        ? Boolean(prev.allScopes)
        : false;

  // Explicit demotion signals logically supersede prior Super Admin / All Scopes
  const explicitDemoteFromSuperAdmin =
    revokeSet.has('super_admin') ||
    incoming.allScopes === false ||
    (incoming.userType !== undefined && incoming.userType !== 'super_admin') ||
    (incoming.role !== undefined && incoming.role !== 'admin') ||
    (incoming.allowedUserTypes !== undefined && !incoming.allowedUserTypes.includes('super_admin'));

  const explicitPromoteToSuperAdmin =
    !revokeSet.has('super_admin') &&
    (grantSet.has('super_admin') ||
      incoming.userType === 'super_admin' ||
      (incoming.role === 'admin' && incoming.allScopes === true) ||
      (incoming.allScopes === true && role === 'admin'));

  let isSuperAdmin = false;
  if (explicitPromoteToSuperAdmin) {
    isSuperAdmin = true;
  } else if (explicitDemoteFromSuperAdmin) {
    isSuperAdmin = false;
  } else if (mode === 'merge' && prevIsSuperAdmin) {
    isSuperAdmin = true;
  }

  // Apply granular role rights (revoke supersedes grant if both given)
  if (!isSuperAdmin) {
    allScopes = false;
    if (grantSet.has('scope_admin') && !revokeSet.has('scope_admin')) {
      role = 'admin';
    }
    if (revokeSet.has('scope_admin') && role === 'admin') {
      role = incoming.canRun === false || revokeSet.has('run') ? 'viewer' : 'operator';
    }
  }

  // 2. Resolve granular View / Run / Download flags
  let canView =
    incoming.canView !== undefined
      ? Boolean(incoming.canView)
      : mode === 'merge' && prev
        ? Boolean(prev.canView)
        : role === 'admin' || role === 'operator';
  let canRun =
    incoming.canRun !== undefined
      ? Boolean(incoming.canRun)
      : mode === 'merge' && prev
        ? Boolean(prev.canRun)
        : role === 'admin' || role === 'operator';
  let canDownload =
    incoming.canDownload !== undefined
      ? Boolean(incoming.canDownload)
      : mode === 'merge' && prev
        ? Boolean(prev.canDownload)
        : role === 'admin' || role === 'operator';

  // When role is explicitly downgraded (e.g. admin -> viewer) without explicit flag overrides,
  // logically supersede stale admin flags with the target role's baseline.
  if (
    mode === 'merge' &&
    prev &&
    incoming.role !== undefined &&
    incoming.role !== prev.role
  ) {
    if (incoming.role === 'viewer') {
      if (incoming.canRun === undefined) canRun = false;
      if (incoming.canDownload === undefined) canDownload = false;
      if (incoming.canView === undefined) canView = true;
    } else if (incoming.role === 'operator') {
      if (incoming.canView === undefined) canView = true;
      if (incoming.canRun === undefined) canRun = true;
    }
  }

  // Apply explicit granular grantRights then revokeRights (take supersedes give on conflict)
  if (grantSet.has('view')) canView = true;
  if (grantSet.has('run')) {
    canRun = true;
    canView = true;
  }
  if (grantSet.has('download')) {
    canDownload = true;
    canView = true;
  }

  if (revokeSet.has('download')) canDownload = false;
  if (revokeSet.has('run')) canRun = false;
  if (revokeSet.has('view')) {
    canView = false;
    canRun = false;
    canDownload = false;
  }

  // If a Scope Admin explicitly has View or Run taken away, logically demote out of admin
  if (!isSuperAdmin && role === 'admin') {
    if (incoming.canView === false || revokeSet.has('view')) {
      role = 'viewer';
      canView = false;
      canRun = false;
      canDownload = false;
    } else if (incoming.canRun === false || revokeSet.has('run')) {
      role = 'viewer';
      canRun = false;
    } else {
      // Active Scope Admin always includes View, Run, Download
      canView = true;
      canRun = true;
      canDownload = true;
    }
  }

  // Enforce non-admin logical dependency invariants
  if (!isSuperAdmin && role !== 'admin') {
    if (!canView) {
      canRun = false;
      canDownload = false;
      role = 'viewer';
    } else {
      if (canRun) {
        role = 'operator';
      } else if (role === 'operator') {
        role = 'viewer';
      }
    }
  }

  // 3. Resolve User Type & Switchable Roles
  let allowedUserTypes: UserType[];
  let userType: UserType;

  if (isSuperAdmin) {
    role = 'admin';
    allScopes = true;
    canView = true;
    canRun = true;
    canDownload = true;
    userType = 'super_admin';
    allowedUserTypes = ['super_admin', 'tech', 'business'];
  } else {
    const baseTypes: UserType[] =
      incoming.allowedUserTypes !== undefined
        ? sanitizeUserTypeList(incoming.allowedUserTypes, false, incoming.userType)
        : mode === 'merge' && prev
          ? sanitizeUserTypeList(
              prev.allowedUserTypes,
              false,
              incoming.userType ?? (prev.userType === 'tech' ? 'tech' : 'business'),
            )
          : sanitizeUserTypeList(undefined, false, incoming.userType);

    const typeSet = new Set<UserType>(baseTypes.filter((t) => t !== 'super_admin'));

    if (incoming.userType === 'tech') {
      typeSet.add('tech');
    } else if (incoming.userType === 'business' && incoming.allowedUserTypes === undefined) {
      // Explicitly switching userType to 'business' without specifying allowedUserTypes supersedes 'tech'
      typeSet.delete('tech');
      typeSet.add('business');
    }

    if (grantSet.has('tech')) {
      typeSet.add('tech');
    }
    if (revokeSet.has('tech')) {
      typeSet.delete('tech');
      typeSet.add('business');
    }

    if (typeSet.size === 0) {
      typeSet.add('business');
    }

    allowedUserTypes = USER_TYPE_ORDER.filter((t) => t !== 'super_admin' && typeSet.has(t));
    userType = allowedUserTypes.includes('tech') ? 'tech' : 'business';
  }

  // 4. Resolve Scope Assignments (with logical add/remove superseding)
  let allowedScopeIds: string[];
  if (allScopes) {
    allowedScopeIds = [];
  } else {
    const baseScopes =
      incoming.allowedScopeIds !== undefined
        ? sanitizeScopeIdList(incoming.allowedScopeIds)
        : mode === 'merge' && prev
          ? sanitizeScopeIdList(prev.allowedScopeIds)
          : [];
    const scopeSet = new Set<string>(baseScopes);
    for (const addId of sanitizeScopeIdList(incoming.addScopeIds)) {
      scopeSet.add(addId);
    }
    // Removals supersede additions/existing possession
    for (const remId of sanitizeScopeIdList(incoming.removeScopeIds)) {
      scopeSet.delete(remId);
    }
    allowedScopeIds = Array.from(scopeSet).slice(0, 50);
  }

  return {
    grantId: emailId,
    email: emailId,
    displayName,
    role,
    userType,
    allowedUserTypes,
    isActive,
    allScopes,
    allowedScopeIds,
    canView,
    canRun,
    canDownload,
    notes,
  };
}

function formatRoleTitle(g: Pick<ReconciledAccessGrant, 'role' | 'allScopes'>): string {
  if (g.role === 'admin') return g.allScopes ? 'Super Admin (All Scopes)' : 'Scope Admin';
  return g.role === 'operator' ? 'Scope Operator' : 'Scope Viewer';
}

/**
 * Produces a plain-language summary of what rights are being Given vs Taken
 * when updating an existing email-keyed access grant.
 */
export function diffAccessRights(
  existing: Partial<AccessGrantRecord> | null | undefined,
  next: ReconciledAccessGrant,
  scopeNameById?: Map<string, string>,
): AccessRightsDiff {
  const scopeLabel = (id: string) => scopeNameById?.get(id) || id;

  if (!existing) {
    const given: string[] = [formatRoleTitle(next)];
    if (next.userType === 'super_admin') {
      given.push('All 3 Roles (Super Admin / Tech / Business)');
    } else if (next.allowedUserTypes.includes('tech')) {
      given.push(
        next.allowedUserTypes.includes('business')
          ? 'Tech User + Business User (Code & Live App)'
          : 'Tech User (Code & Chat)',
      );
    } else {
      given.push('Business User (Live App + Add/Run New Scopes)');
    }
    if (next.canView) given.push('View');
    if (next.canRun) given.push('Run');
    if (next.canDownload) given.push('Download');
    if (next.allScopes) {
      given.push('All Scopes');
    } else if (next.allowedScopeIds.length > 0) {
      given.push(`${next.allowedScopeIds.length} scope(s)`);
    }
    return { isUpdate: false, hasChanges: true, given, taken: [], kept: [] };
  }

  const prev = reconcileAccessGrant(null, {
    email: existing.email || next.email,
    displayName: existing.displayName,
    notes: existing.notes,
    role: existing.role,
    userType: existing.userType,
    allowedUserTypes: existing.allowedUserTypes,
    isActive: existing.isActive,
    allScopes: existing.allScopes,
    allowedScopeIds: existing.allowedScopeIds,
    canView: existing.canView,
    canRun: existing.canRun,
    canDownload: existing.canDownload,
  });

  const given: string[] = [];
  const taken: string[] = [];
  const kept: string[] = [];

  // Active state
  if (!prev.isActive && next.isActive) given.push('Active Access (Resumed)');
  else if (prev.isActive && !next.isActive) taken.push('Active Access (Paused)');

  // Role change
  const prevRoleTitle = formatRoleTitle(prev);
  const nextRoleTitle = formatRoleTitle(next);
  if (prevRoleTitle !== nextRoleTitle) {
    const rank = (g: ReconciledAccessGrant) =>
      g.role === 'admin' ? (g.allScopes ? 4 : 3) : g.role === 'operator' ? 2 : 1;
    if (rank(next) > rank(prev)) {
      given.push(nextRoleTitle);
    } else {
      taken.push(`${prevRoleTitle} → ${nextRoleTitle}`);
    }
  } else {
    kept.push(nextRoleTitle);
  }

  // Persona / Code rights
  const prevHasTech = prev.allowedUserTypes.includes('tech');
  const nextHasTech = next.allowedUserTypes.includes('tech');
  if (!prevHasTech && nextHasTech) given.push('Tech / Code Edit Right');
  else if (prevHasTech && !nextHasTech) taken.push('Tech / Code Edit Right');

  const prevHasSuper = prev.allowedUserTypes.includes('super_admin');
  const nextHasSuper = next.allowedUserTypes.includes('super_admin');
  if (!prevHasSuper && nextHasSuper) given.push('Super Admin Persona');
  else if (prevHasSuper && !nextHasSuper) taken.push('Super Admin Persona');

  // Granular flags
  const flagChecks: Array<{ key: 'canView' | 'canRun' | 'canDownload'; label: string }> = [
    { key: 'canView', label: 'View' },
    { key: 'canRun', label: 'Run' },
    { key: 'canDownload', label: 'Download' },
  ];
  for (const fc of flagChecks) {
    if (!prev[fc.key] && next[fc.key]) given.push(fc.label);
    else if (prev[fc.key] && !next[fc.key]) taken.push(fc.label);
    else if (next[fc.key]) kept.push(fc.label);
  }

  // Scope changes
  if (!prev.allScopes && next.allScopes) {
    given.push('All Scopes');
  } else if (prev.allScopes && !next.allScopes) {
    taken.push('All Scopes');
    if (next.allowedScopeIds.length > 0) {
      given.push(`Scoped to ${next.allowedScopeIds.length} scope(s)`);
    }
  } else if (!next.allScopes) {
    const prevSet = new Set(prev.allowedScopeIds);
    const nextSet = new Set(next.allowedScopeIds);
    for (const id of next.allowedScopeIds) {
      if (!prevSet.has(id)) given.push(`Scope: ${scopeLabel(id)}`);
    }
    for (const id of prev.allowedScopeIds) {
      if (!nextSet.has(id)) taken.push(`Scope: ${scopeLabel(id)}`);
    }
  }

  return {
    isUpdate: true,
    hasChanges: given.length > 0 || taken.length > 0,
    given,
    taken,
    kept,
  };
}
