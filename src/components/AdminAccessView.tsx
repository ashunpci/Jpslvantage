import React, { useMemo, useState } from 'react';
import {
  Briefcase,
  Check,
  Crown,
  Download,
  Eye,
  Layers,
  Lock,
  Play,
  Plus,
  Search,
  Shield,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserPlus,
  X,
} from 'lucide-react';
import {
  BOOTSTRAP_ADMIN_EMAILS,
  bulkSaveAccessGrants,
  deleteAccessGrant,
  formatShortDateTime,
  normalizeEmailId,
  parseEmailInputList,
  updateAccessGrant,
} from '../lib/firestoreStore.ts';
import {
  diffAccessRights,
  reconcileAccessGrant,
  resolveAccessRightLevel,
} from '../shared/accessControl.ts';
import type {
  AccessGrantRecord,
  AccessRightLevel,
  HarvestScopeRecord,
  UserType,
} from '../shared/types.ts';

interface AdminAccessViewProps {
  grants: AccessGrantRecord[];
  scopes: HarvestScopeRecord[];
  currentUserEmail: string;
  currentUserUid: string;
  onToast: (message: string, tone?: 'success' | 'info' | 'error') => void;
}

const RIGHT_LEVEL_OPTIONS: Array<{
  key: AccessRightLevel;
  label: string;
  shortLabel: string;
  desc: string;
}> = [
  {
    key: 'full',
    label: 'Full Access (View + Configure + Run + Export)',
    shortLabel: 'Full Access',
    desc: 'View assigned scopes, create/run new scopes end-to-end, enrich leads, and download exports.',
  },
  {
    key: 'read_only',
    label: 'Read-Only Access (View Only)',
    shortLabel: 'Read-Only Access',
    desc: 'View assigned scopes, harvested leads, contacts, and audit runs without editing or running pipelines.',
  },
];

function isGrantSuperAdmin(grant: Pick<AccessGrantRecord, 'role' | 'allScopes'>): boolean {
  return grant.role === 'admin' && Boolean(grant.allScopes);
}

export const AdminAccessView: React.FC<AdminAccessViewProps> = ({
  grants,
  scopes,
  currentUserEmail,
  currentUserUid,
  onToast,
}) => {
  const [emailsInput, setEmailsInput] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [notes, setNotes] = useState('');
  const [userType, setUserType] = useState<UserType>('business');
  const [accessLevel, setAccessLevel] = useState<AccessRightLevel>('full');
  const [selectedScopeIds, setSelectedScopeIds] = useState<string[]>(() =>
    scopes.map((s) => s.scopeId),
  );
  const [submitting, setSubmitting] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [scopeFilterId, setScopeFilterId] = useState<string>('ALL');
  const [busyEmail, setBusyEmail] = useState<string | null>(null);
  const [editingScopesFor, setEditingScopesFor] = useState<AccessGrantRecord | null>(null);
  const [editAllScopes, setEditAllScopes] = useState(false);
  const [editScopeIds, setEditScopeIds] = useState<string[]>([]);
  const [confirmRevokeEmail, setConfirmRevokeEmail] = useState<string | null>(null);

  const scopeNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of scopes) map.set(s.scopeId, s.name);
    return map;
  }, [scopes]);

  const grantByEmail = useMemo(() => {
    const map = new Map<string, AccessGrantRecord>();
    for (const g of grants) map.set(normalizeEmailId(g.email), g);
    return map;
  }, [grants]);

  const parsedInput = useMemo(() => parseEmailInputList(emailsInput), [emailsInput]);

  const matchedExistingGrants = useMemo(
    () =>
      parsedInput.valid
        .map((email) => grantByEmail.get(normalizeEmailId(email)))
        .filter((g): g is AccessGrantRecord => Boolean(g)),
    [parsedInput.valid, grantByEmail],
  );

  const singleExistingGrant =
    parsedInput.valid.length === 1 ? matchedExistingGrants[0] || null : null;

  const isFormSuperAdmin = userType === 'super_admin';
  const effectiveFormRightLevel: AccessRightLevel = isFormSuperAdmin ? 'full' : accessLevel;

  const supersedePreview = useMemo(() => {
    if (!singleExistingGrant) return null;
    const isSuper = userType === 'super_admin';
    const isFull = isSuper || accessLevel === 'full';
    const reconciled = reconcileAccessGrant(singleExistingGrant, {
      email: singleExistingGrant.email,
      mode: 'supersede',
      displayName,
      notes,
      role: isSuper ? 'admin' : isFull ? 'operator' : 'viewer',
      userType: isSuper ? 'super_admin' : 'business',
      allowedUserTypes: isSuper ? ['super_admin', 'business'] : ['business'],
      isActive: true,
      allScopes: isSuper,
      allowedScopeIds: isSuper ? [] : selectedScopeIds,
      accessLevel: isFull ? 'full' : 'read_only',
      canView: true,
      canRun: isFull,
      canDownload: isFull,
    });

    return diffAccessRights(singleExistingGrant, reconciled, scopeNameById);
  }, [
    singleExistingGrant,
    userType,
    accessLevel,
    selectedScopeIds,
    displayName,
    notes,
    scopeNameById,
  ]);

  const loadExistingGrantIntoForm = (grant: AccessGrantRecord) => {
    const isSuper = isGrantSuperAdmin(grant);
    const level = resolveAccessRightLevel(grant);
    setDisplayName(grant.displayName || '');
    setNotes(grant.notes || '');
    setUserType(isSuper ? 'super_admin' : 'business');
    setAccessLevel(isSuper ? 'full' : level);
    setSelectedScopeIds(
      isSuper
        ? scopes.map((s) => s.scopeId)
        : Array.isArray(grant.allowedScopeIds)
          ? grant.allowedScopeIds
          : [],
    );
    onToast(`Loaded existing rights for ${grant.email}. Adjust any right to supersede.`, 'info');
  };

  const sortedGrants = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return [...grants]
      .filter((g) => {
        if (scopeFilterId !== 'ALL') {
          const isGlobalAdminGrant = isGrantSuperAdmin(g);
          const hasSelectedScope =
            isGlobalAdminGrant ||
            (Array.isArray(g.allowedScopeIds) && g.allowedScopeIds.includes(scopeFilterId));
          if (!hasSelectedScope) return false;
        }
        if (!q) return true;
        return (
          g.email.toLowerCase().includes(q) ||
          g.displayName.toLowerCase().includes(q) ||
          g.role.toLowerCase().includes(q) ||
          g.notes.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => a.email.localeCompare(b.email));
  }, [grants, searchQuery, scopeFilterId]);

  const stats = useMemo(() => {
    const active = grants.filter((g) => g.isActive);
    return {
      total: grants.length,
      active: active.length,
      fullAccess: active.filter((g) => resolveAccessRightLevel(g) === 'full').length,
      readOnly: active.filter((g) => resolveAccessRightLevel(g) === 'read_only').length,
      superAdmins:
        active.filter((g) => isGrantSuperAdmin(g)).length + BOOTSTRAP_ADMIN_EMAILS.length,
    };
  }, [grants]);

  const applyUserType = (nextType: UserType) => {
    setUserType(nextType);
    if (nextType === 'super_admin') {
      setAccessLevel('full');
    } else if (selectedScopeIds.length === 0 && scopes.length > 0) {
      setSelectedScopeIds(scopes.map((s) => s.scopeId));
    }
  };

  const toggleFormScope = (scopeId: string) => {
    setSelectedScopeIds((prev) =>
      prev.includes(scopeId) ? prev.filter((id) => id !== scopeId) : [...prev, scopeId],
    );
  };

  const handleGrantSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (parsedInput.valid.length === 0) {
      onToast('Enter at least one valid Google email address.', 'error');
      return;
    }
    if (parsedInput.invalid.length > 0) {
      onToast(`Invalid email format: ${parsedInput.invalid.join(', ')}`, 'error');
      return;
    }
    const isSuper = userType === 'super_admin';
    if (!isSuper && selectedScopeIds.length === 0) {
      onToast('Select at least one harvest scope for Business View users.', 'error');
      return;
    }

    setSubmitting(true);
    try {
      const isFull = isSuper || accessLevel === 'full';
      const result = await bulkSaveAccessGrants({
        emails: parsedInput.valid,
        displayName,
        role: isSuper ? 'admin' : isFull ? 'operator' : 'viewer',
        userType: isSuper ? 'super_admin' : 'business',
        allowedUserTypes: isSuper ? ['super_admin', 'business'] : ['business'],
        isActive: true,
        allScopes: isSuper,
        allowedScopeIds: isSuper ? [] : selectedScopeIds,
        canView: true,
        canRun: isFull,
        canDownload: isFull,
        notes,
        grantedByEmail: currentUserEmail,
        grantedByUid: currentUserUid,
      });

      const parts: string[] = [];
      if (result.created.length > 0) parts.push(`${result.created.length} granted`);
      if (result.updated.length > 0) parts.push(`${result.updated.length} superseded`);
      onToast(`Access saved by email key (${parts.join(', ')}). Active immediately.`, 'success');

      setEmailsInput('');
      setDisplayName('');
      setNotes('');
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'Failed to save access grant.',
        'error',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleActive = async (grant: AccessGrantRecord) => {
    setBusyEmail(grant.email);
    try {
      const nextVal = !grant.isActive;
      await updateAccessGrant(
        grant.email,
        { isActive: nextVal },
        { email: currentUserEmail, uid: currentUserUid },
      );
      onToast(`${nextVal ? 'Restored' : 'Paused'} access for ${grant.email}.`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update access.', 'error');
    } finally {
      setBusyEmail(null);
    }
  };

  const handleRightLevelChange = async (
    grant: AccessGrantRecord,
    nextLevel: AccessRightLevel,
  ) => {
    if (isGrantSuperAdmin(grant)) {
      onToast('Super Admin View always carries Full Access across all scopes.', 'info');
      return;
    }
    setBusyEmail(grant.email);
    try {
      const isFull = nextLevel === 'full';
      await updateAccessGrant(
        grant.email,
        {
          role: isFull ? 'operator' : 'viewer',
          userType: 'business',
          allowedUserTypes: ['business'],
          allScopes: false,
          canView: true,
          canRun: isFull,
          canDownload: isFull,
        },
        { email: currentUserEmail, uid: currentUserUid },
      );
      onToast(
        `${grant.email} updated to ${isFull ? 'Full Access' : 'Read-Only Access'}.`,
        'success',
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update access level.', 'error');
    } finally {
      setBusyEmail(null);
    }
  };

  const handlePersonaChange = async (
    grant: AccessGrantRecord,
    nextPersona: 'business' | 'super_admin',
  ) => {
    setBusyEmail(grant.email);
    try {
      if (nextPersona === 'super_admin') {
        await updateAccessGrant(
          grant.email,
          {
            role: 'admin',
            userType: 'super_admin',
            allowedUserTypes: ['super_admin', 'business'],
            allScopes: true,
            allowedScopeIds: [],
            canView: true,
            canRun: true,
            canDownload: true,
          },
          { email: currentUserEmail, uid: currentUserUid },
        );
        onToast(`${grant.email} set to Super Admin View (Full Access · All Scopes).`, 'success');
      } else {
        const nextAllowed =
          grant.allowedScopeIds.length > 0
            ? grant.allowedScopeIds
            : scopes.slice(0, 1).map((s) => s.scopeId);
        await updateAccessGrant(
          grant.email,
          {
            role: 'operator',
            userType: 'business',
            allowedUserTypes: ['business'],
            allScopes: false,
            allowedScopeIds: nextAllowed,
            canView: true,
            canRun: true,
            canDownload: true,
          },
          { email: currentUserEmail, uid: currentUserUid },
        );
        onToast(`${grant.email} set to Business View (Full Access).`, 'success');
        if (grant.allScopes && scopes.length > 1) {
          setEditingScopesFor({
            ...grant,
            role: 'operator',
            userType: 'business',
            allowedUserTypes: ['business'],
            allScopes: false,
            allowedScopeIds: nextAllowed,
          });
          setEditAllScopes(false);
          setEditScopeIds(nextAllowed);
        }
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update persona view.', 'error');
    } finally {
      setBusyEmail(null);
    }
  };

  const openScopeEditor = (grant: AccessGrantRecord) => {
    setEditingScopesFor(grant);
    setEditAllScopes(isGrantSuperAdmin(grant));
    setEditScopeIds(
      grant.allowedScopeIds.length > 0
        ? grant.allowedScopeIds
        : scopes.slice(0, 1).map((s) => s.scopeId),
    );
  };

  const handleSaveScopeEditor = async () => {
    if (!editingScopesFor) return;
    const effectiveAllScopes = isGrantSuperAdmin(editingScopesFor) && editAllScopes;
    if (!effectiveAllScopes && editScopeIds.length === 0) {
      onToast('Select at least one scope for this user.', 'error');
      return;
    }
    setBusyEmail(editingScopesFor.email);
    try {
      await updateAccessGrant(
        editingScopesFor.email,
        {
          allScopes: effectiveAllScopes,
          allowedScopeIds: effectiveAllScopes ? [] : editScopeIds,
        },
        { email: currentUserEmail, uid: currentUserUid },
      );
      onToast(`Scope access updated for ${editingScopesFor.email}.`, 'success');
      setEditingScopesFor(null);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update scopes.', 'error');
    } finally {
      setBusyEmail(null);
    }
  };

  const handleQuickToggleScopeForUser = async (grant: AccessGrantRecord, scopeId: string) => {
    if (grant.role === 'admin' && grant.allScopes) {
      onToast('Global Admin already has access to all scopes.', 'info');
      return;
    }
    setBusyEmail(grant.email);
    try {
      const current = Array.isArray(grant.allowedScopeIds) ? grant.allowedScopeIds : [];
      const hasScope = current.includes(scopeId);
      const next = hasScope
        ? current.filter((id) => id !== scopeId)
        : Array.from(new Set([...current, scopeId]));
      if (next.length === 0) {
        onToast('A user must remain assigned to at least one scope (or Pause/Revoke them).', 'error');
        return;
      }
      await updateAccessGrant(
        grant.email,
        { allScopes: false, allowedScopeIds: next },
        { email: currentUserEmail, uid: currentUserUid },
      );
      const scopeName = scopeNameById.get(scopeId) || scopeId;
      onToast(
        `${hasScope ? 'Removed' : 'Enabled'} ${grant.email} ${hasScope ? 'from' : 'on'} ${scopeName}.`,
        'success',
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update scope access.', 'error');
    } finally {
      setBusyEmail(null);
    }
  };

  const handleRevoke = async (email: string) => {
    setBusyEmail(email);
    try {
      await deleteAccessGrant(email);
      setConfirmRevokeEmail(null);
      onToast(`Access revoked for ${email}.`, 'info');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to revoke access.', 'error');
    } finally {
      setBusyEmail(null);
    }
  };

  const renderScopeSummary = (grant: AccessGrantRecord) => {
    if (grant.role === 'admin' && grant.allScopes) {
      return (
        <span className="inline-flex items-center gap-1 text-xs font-medium text-[#5A189A]">
          <Layers className="w-3.5 h-3.5" />
          All Scopes ({scopes.length})
        </span>
      );
    }
    const validNames = grant.allowedScopeIds
      .map((id) => scopeNameById.get(id))
      .filter(Boolean) as string[];
    if (validNames.length === 0) {
      return <span className="text-xs text-rose-600 font-medium">No scopes assigned</span>;
    }
    return (
      <div className="text-xs text-slate-700 leading-snug">
        <span className="font-semibold text-slate-900">
          {validNames.length} scope{validNames.length === 1 ? '' : 's'}:{' '}
        </span>
        {validNames.slice(0, 2).join(', ')}
        {validNames.length > 2 ? ` +${validNames.length - 2} more` : ''}
      </div>
    );
  };

  return (
    <div className="space-y-5">
      {/* Header Summary Strip */}
      <div className="bg-white border border-[#E5E7EB] rounded-lg p-4 sm:p-5">
        <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-xs font-medium text-[#5A189A]">
              <ShieldCheck className="w-4 h-4" />
              <span>Team Access &amp; Permissions</span>
            </div>
            <h1 className="mt-1 text-xl sm:text-2xl font-bold text-[#1A1A1A]">
              Admin Access Control
            </h1>
            <p className="mt-0.5 text-xs sm:text-sm text-[#5C6470] max-w-2xl">
              Authorize teammates by Google email ID so they immediately see existing harvested leads, run batches, and download reports for assigned scopes.
            </p>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 shrink-0">
            <div className="border border-[#E5E7EB] rounded-md px-3 py-2 bg-[#F9FAFB]">
              <div className="text-[11px] text-[#5C6470]">Active Grants</div>
              <div className="text-lg font-bold font-mono tabular-nums text-[#1A1A1A]">{stats.active}</div>
            </div>
            <div className="border border-[#E5E7EB] rounded-md px-3 py-2 bg-[#F9FAFB]">
              <div className="text-[11px] text-[#5C6470]">Full Access</div>
              <div className="text-lg font-bold font-mono tabular-nums text-[#5A189A]">{stats.fullAccess}</div>
            </div>
            <div className="border border-[#E5E7EB] rounded-md px-3 py-2 bg-[#F9FAFB]">
              <div className="text-[11px] text-[#5C6470]">Read-Only</div>
              <div className="text-lg font-bold font-mono tabular-nums text-[#374151]">{stats.readOnly}</div>
            </div>
            <div className="border border-[#E5E7EB] rounded-md px-3 py-2 bg-[#F9FAFB]">
              <div className="text-[11px] text-[#5C6470]">Super Admins</div>
              <div className="text-lg font-bold font-mono tabular-nums text-[#5A189A]">{stats.superAdmins}</div>
            </div>
          </div>
        </div>
      </div>

      {/* Main Grid: Left Grant Form + Right Active Directory */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Grant / Invite Form */}
        <form
          onSubmit={handleGrantSubmit}
          className="xl:col-span-5 bg-white border border-[#E5E7EB] rounded-lg p-4 sm:p-5 space-y-4"
        >
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2">
              <UserPlus className="w-4 h-4 text-[#5A189A]" />
              <h3 className="text-sm font-semibold text-slate-900">
                Grant or Supersede User Access
              </h3>
            </div>
            <span className="text-[11px] font-medium text-slate-500">
              Email ID = Primary Key
            </span>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Google Email ID(s) <span className="text-rose-600">*</span>
            </label>
            <textarea
              rows={3}
              value={emailsInput}
              onChange={(e) => setEmailsInput(e.target.value)}
              placeholder="colleague@jfs.in, analyst@gmail.com&#10;Enter one or multiple emails separated by comma or new line"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#5A189A] focus:outline-none focus:ring-2 focus:ring-[#5A189A]/15"
            />
            {emailsInput.trim().length > 0 && (
              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
                {parsedInput.valid.length > 0 && (
                  <span className="text-emerald-700 font-medium">
                    {parsedInput.valid.length} valid email{parsedInput.valid.length > 1 ? 's' : ''} ready
                  </span>
                )}
                {parsedInput.invalid.length > 0 && (
                  <span className="text-rose-600 font-medium">
                    Invalid: {parsedInput.invalid.join(', ')}
                  </span>
                )}
              </div>
            )}

            {singleExistingGrant && (
              <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50/70 p-2.5 text-xs text-amber-950 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold">
                    Existing access found for {singleExistingGrant.email}
                  </span>
                  <button
                    type="button"
                    onClick={() => loadExistingGrantIntoForm(singleExistingGrant)}
                    className="rounded-md border border-amber-300 bg-white px-2 py-0.5 text-[11px] font-medium text-amber-900 hover:bg-amber-100 transition"
                  >
                    Load Current Rights
                  </button>
                </div>
                <p className="text-[11px] text-amber-800 leading-snug">
                  Current:{' '}
                  <strong>
                    {isGrantSuperAdmin(singleExistingGrant)
                      ? 'Super Admin View (Full Access)'
                      : `Business View (${resolveAccessRightLevel(singleExistingGrant) === 'full' ? 'Full Access' : 'Read-Only Access'})`}
                  </strong>
                  {' · '}
                  {isGrantSuperAdmin(singleExistingGrant)
                    ? 'All Scopes'
                    : `${singleExistingGrant.allowedScopeIds.length} scope(s)`}
                  {' · '}
                  {singleExistingGrant.isActive ? 'Active' : 'Paused'}. Saving below will logically supersede conflicting rights.
                </p>
              </div>
            )}

            {parsedInput.valid.length > 1 && matchedExistingGrants.length > 0 && (
              <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50/70 px-2.5 py-1.5 text-[11px] text-amber-900">
                <strong>{matchedExistingGrants.length}</strong> of {parsedInput.valid.length} email(s) already have access grants — saving will logically supersede their prior rights.
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Name / Label (optional)
              </label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                disabled={parsedInput.valid.length > 1}
                placeholder={parsedInput.valid.length > 1 ? 'Bulk mode' : 'e.g. Priya Sharma'}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 disabled:bg-slate-50 disabled:text-slate-400 focus:border-[#5A189A] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Note / Team (optional)
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="e.g. Sales Ops, West Region"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-[#5A189A] focus:outline-none"
              />
            </div>
          </div>

          {/* Persona View Selector (2 Views Only: Business View & Super Admin View) */}
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Persona View <span className="text-rose-600">*</span>
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {(
                [
                  {
                    key: 'business' as UserType,
                    label: 'Business View',
                    desc: 'Operate assigned scopes plus create & run own new scopes end-to-end.',
                    icon: Briefcase,
                  },
                  {
                    key: 'super_admin' as UserType,
                    label: 'Super Admin View',
                    desc: 'Full control across all scopes, team access, AI settings, & technical logs.',
                    icon: Crown,
                  },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = userType === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => applyUserType(item.key)}
                    className={`rounded-lg border p-3 text-left transition ${
                      active
                        ? 'border-[#5A189A] bg-[#5A189A]/5 ring-1 ring-[#5A189A]/20'
                        : 'border-slate-200 bg-white hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                      <Icon className={`w-3.5 h-3.5 ${active ? 'text-[#5A189A]' : 'text-slate-400'}`} />
                      <span>{item.label}</span>
                    </div>
                    <p className="mt-1 text-[11px] leading-snug text-slate-500">{item.desc}</p>
                  </button>
                );
              })}
            </div>
            {isFormSuperAdmin && (
              <p className="mt-2 text-[11px] text-[#5A189A] bg-[#5A189A]/5 border border-[#5A189A]/20 rounded-lg px-2.5 py-1.5">
                Super Admin View holds Full Access across all scopes and can toggle between Super Admin View and Business View.
              </p>
            )}
          </div>

          {/* Access Right Type Selector (2 Types Only: Full Access & Read-Only Access) */}
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Access Right Type <span className="text-rose-600">*</span>
            </label>
            <div className="grid grid-cols-1 gap-2">
              {RIGHT_LEVEL_OPTIONS.map((opt) => {
                const disabledOpt = isFormSuperAdmin && opt.key === 'read_only';
                const active = effectiveFormRightLevel === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    disabled={disabledOpt}
                    onClick={() => setAccessLevel(opt.key)}
                    className={`text-left rounded-lg border p-2.5 transition disabled:opacity-45 disabled:cursor-not-allowed ${
                      active
                        ? 'border-[#5A189A] bg-[#5A189A]/5'
                        : 'border-slate-200 hover:border-slate-300 bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                        {opt.key === 'full' ? (
                          <Check className="w-3.5 h-3.5 text-[#5A189A]" />
                        ) : (
                          <Lock className="w-3.5 h-3.5 text-slate-500" />
                        )}
                        {opt.label}
                      </span>
                      {active && <Check className="w-4 h-4 text-[#5A189A] shrink-0" />}
                    </div>
                    <p className="mt-0.5 text-[11px] text-slate-500">{opt.desc}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Included Capabilities Summary */}
          <div className="border-t border-slate-100 pt-3">
            <div className="grid grid-cols-3 gap-2 text-xs font-medium">
              <div className="flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50/70 text-emerald-900 px-2.5 py-2">
                <Eye className="w-3.5 h-3.5 shrink-0" />
                <span>View</span>
              </div>
              <div
                className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-2 ${
                  effectiveFormRightLevel === 'full'
                    ? 'border-[#5A189A]/40 bg-[#5A189A]/5 text-[#5A189A]'
                    : 'border-slate-200 bg-slate-50 text-slate-400'
                }`}
              >
                <Play className="w-3.5 h-3.5 shrink-0" />
                <span>Run &amp; Edit</span>
              </div>
              <div
                className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-2 ${
                  effectiveFormRightLevel === 'full'
                    ? 'border-sky-300 bg-sky-50/70 text-sky-900'
                    : 'border-slate-200 bg-slate-50 text-slate-400'
                }`}
              >
                <Download className="w-3.5 h-3.5 shrink-0" />
                <span>Download</span>
              </div>
            </div>
          </div>

          {/* Scope Assignment */}
          <div className="border-t border-slate-100 pt-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-medium text-slate-700">
                Harvest Scope Access
              </label>
              <span className="text-[11px] text-slate-500">
                {isFormSuperAdmin
                  ? `All scopes (${scopes.length})`
                  : `${selectedScopeIds.length} of ${scopes.length} selected`}
              </span>
            </div>

            {isFormSuperAdmin && (
              <p className="text-[11px] text-slate-500 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2">
                <strong className="text-slate-700">Super Admin View</strong> grants access to all current and future scopes.
              </p>
            )}

            {!isFormSuperAdmin && (
              <div className="space-y-1.5">
                {scopes.length > 0 && (
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-slate-500">Select one or multiple scopes:</span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedScopeIds(scopes.map((s) => s.scopeId))}
                        className="font-medium text-[#5A189A] hover:underline"
                      >
                        Select all
                      </button>
                      <span className="text-slate-300">·</span>
                      <button
                        type="button"
                        onClick={() => setSelectedScopeIds([])}
                        className="font-medium text-slate-500 hover:text-slate-700 hover:underline"
                      >
                        Clear
                      </button>
                    </div>
                  </div>
                )}
                <div className="max-h-44 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
                  {scopes.length === 0 ? (
                    <div className="p-3 text-xs text-slate-500">
                      No harvest scopes configured yet.
                    </div>
                  ) : (
                    scopes.map((scope) => {
                      const checked = selectedScopeIds.includes(scope.scopeId);
                      return (
                        <label
                          key={scope.scopeId}
                          className="flex items-center gap-2.5 px-3 py-2 text-xs text-slate-800 hover:bg-slate-50 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleFormScope(scope.scopeId)}
                            className="accent-[#5A189A]"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="font-medium truncate">{scope.name}</div>
                            <div className="text-[11px] text-slate-500 truncate">
                              {scope.targetDomain}
                            </div>
                          </div>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>

          {singleExistingGrant && supersedePreview && (
            <div className="rounded-lg border border-slate-200 bg-slate-50/80 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                  Logical Supersede Preview
                </span>
                <span className="text-[11px] text-slate-500">
                  {supersedePreview.hasChanges
                    ? `${supersedePreview.given.length} given · ${supersedePreview.taken.length} taken`
                    : 'No net change'}
                </span>
              </div>
              {supersedePreview.hasChanges ? (
                <div className="space-y-1.5">
                  {supersedePreview.given.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {supersedePreview.given.map((item) => (
                        <span
                          key={`give-${item}`}
                          className="inline-flex items-center rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-800"
                        >
                          + {item}
                        </span>
                      ))}
                    </div>
                  )}
                  {supersedePreview.taken.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {supersedePreview.taken.map((item) => (
                        <span
                          key={`take-${item}`}
                          className="inline-flex items-center rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[11px] font-medium text-rose-800"
                        >
                          − {item}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-[11px] text-slate-500">
                  Selected settings match {singleExistingGrant.email}&apos;s current rights.
                </p>
              )}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || parsedInput.valid.length === 0}
            className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#5A189A] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#49127e] disabled:opacity-50 transition"
          >
            <Plus className="w-4 h-4" />
            {submitting
              ? 'Saving Access...'
              : parsedInput.valid.length > 1
                ? `Save Access for ${parsedInput.valid.length} Users`
                : singleExistingGrant
                  ? 'Supersede & Update Access'
                  : 'Grant Access'}
          </button>
        </form>

        {/* Right: Active Team & Permissions Directory */}
        <div className="xl:col-span-7 space-y-4">
          {/* Bootstrap Admins Card */}
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <div className="flex items-center justify-between gap-2 mb-2.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                <Shield className="w-4 h-4 text-[#5A189A]" />
                <span>Primary Workspace Administrators</span>
              </div>
              <span className="text-[11px] text-slate-500">Permanent full access</span>
            </div>
            <div className="flex flex-wrap gap-2">
              {BOOTSTRAP_ADMIN_EMAILS.map((adminEmail) => (
                <div
                  key={adminEmail}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-800"
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-[#5A189A]" />
                  <span className="font-medium">{adminEmail}</span>
                  {normalizeEmailId(currentUserEmail) === adminEmail && (
                    <span className="text-[10px] font-semibold uppercase tracking-wide text-[#5A189A]">
                      You
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Managed Access Grants List */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="p-4 border-b border-slate-200 flex flex-col gap-3">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Authorized Teammates ({sortedGrants.length})
                  </h3>
                  <p className="text-xs text-slate-500">
                    Filter by scope or toggle View, Run, Download, and scope assignments in real time.
                  </p>
                </div>
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                  <select
                    value={scopeFilterId}
                    onChange={(e) => setScopeFilterId(e.target.value)}
                    aria-label="Filter teammates by scope"
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 focus:border-[#5A189A] focus:outline-none"
                  >
                    <option value="ALL">All Scopes ({grants.length})</option>
                    {scopes.map((s) => (
                      <option key={s.scopeId} value={s.scopeId}>
                        Scope: {s.name}
                      </option>
                    ))}
                  </select>
                  <div className="relative w-full sm:w-56">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search email or note..."
                      className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-1.5 text-sm text-slate-900 focus:border-[#5A189A] focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              {scopeFilterId !== 'ALL' && grants.length > 0 && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 space-y-2">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-semibold text-slate-700">
                      Quick Scope Access for {scopeNameById.get(scopeFilterId) || scopeFilterId}
                    </span>
                    <span className="text-slate-500">Click any user to enable/disable this scope</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {grants.map((g) => {
                      const isGlobal = g.role === 'admin' && g.allScopes;
                      const enabled = isGlobal || g.allowedScopeIds.includes(scopeFilterId);
                      return (
                        <button
                          key={g.email}
                          type="button"
                          disabled={isGlobal || busyEmail === g.email}
                          onClick={() => handleQuickToggleScopeForUser(g, scopeFilterId)}
                          className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-medium transition ${
                            isGlobal
                              ? 'border-[#5A189A]/30 bg-[#5A189A]/10 text-[#5A189A] cursor-default'
                              : enabled
                                ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                                : 'border-slate-200 bg-white text-slate-500 hover:border-slate-300 hover:text-slate-700'
                          }`}
                          title={
                            isGlobal
                              ? 'Global Admin has access to all scopes'
                              : enabled
                                ? 'Click to remove access to this scope'
                                : 'Click to enable access to this scope'
                          }
                        >
                          <span>{g.displayName || g.email}</span>
                          <span className="text-[10px] opacity-75">
                            {isGlobal ? 'Global Admin' : enabled ? 'Enabled' : '+ Enable'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {sortedGrants.length === 0 ? (
              <div className="p-8 text-center">
                <UserCheck className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                <div className="text-sm font-medium text-slate-700">
                  {grants.length === 0
                    ? 'No team members added yet'
                    : 'No matching team members found'}
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  Add Google email IDs on the left to share existing scopes and harvested leads with your team.
                </p>
              </div>
            ) : (
              <>
                {/* Desktop Table */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="py-2.5 px-4">User</th>
                        <th className="py-2.5 px-3">Persona View &amp; Rights</th>
                        <th className="py-2.5 px-3">Scopes</th>
                        <th className="py-2.5 px-3 text-center">Capabilities</th>
                        <th className="py-2.5 px-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-sm">
                      {sortedGrants.map((grant) => {
                        const isBusy = busyEmail === grant.email;
                        const isSelf = normalizeEmailId(currentUserEmail) === grant.email;
                        const isSuper = isGrantSuperAdmin(grant);
                        const level = isSuper ? 'full' : resolveAccessRightLevel(grant);
                        return (
                          <tr
                            key={grant.email}
                            className={`hover:bg-slate-50/70 ${!grant.isActive ? 'opacity-60 bg-slate-50/40' : ''}`}
                          >
                            <td className="py-3 px-4 align-top">
                              <div className="font-medium text-slate-900 break-all">
                                {grant.email}
                              </div>
                              {(grant.displayName || grant.notes) && (
                                <div className="text-xs text-slate-500 mt-0.5">
                                  {[grant.displayName, grant.notes].filter(Boolean).join(' · ')}
                                </div>
                              )}
                              <div className="text-[11px] text-slate-400 mt-0.5">
                                {!grant.isActive ? 'Suspended · ' : ''}
                                Updated {formatShortDateTime(grant.updatedAt)}
                              </div>
                            </td>
                            <td className="py-3 px-3 align-top space-y-1.5 min-w-[180px]">
                              <select
                                value={isSuper ? 'super_admin' : 'business'}
                                disabled={isBusy || isSelf}
                                aria-label={`Persona view for ${grant.email}`}
                                onChange={(e) =>
                                  handlePersonaChange(
                                    grant,
                                    e.target.value as 'business' | 'super_admin',
                                  )
                                }
                                className={`w-full rounded-md border px-2 py-1 text-xs font-semibold focus:border-[#5A189A] focus:outline-none disabled:opacity-50 ${
                                  isSuper
                                    ? 'border-[#5A189A]/30 bg-[#5A189A]/10 text-[#5A189A]'
                                    : 'border-slate-300 bg-white text-slate-800'
                                }`}
                              >
                                <option value="business">Business View</option>
                                <option value="super_admin">Super Admin View</option>
                              </select>
                              <select
                                value={level}
                                disabled={isBusy || isSelf || isSuper}
                                aria-label={`Access right type for ${grant.email}`}
                                onChange={(e) =>
                                  handleRightLevelChange(
                                    grant,
                                    e.target.value as AccessRightLevel,
                                  )
                                }
                                className={`w-full rounded-md border px-2 py-1 text-[11px] font-semibold focus:border-[#5A189A] focus:outline-none disabled:opacity-50 ${
                                  level === 'full'
                                    ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                                    : 'border-slate-200 bg-slate-50 text-slate-700'
                                }`}
                              >
                                <option value="full">Full Access</option>
                                <option value="read_only">Read-Only Access</option>
                              </select>
                            </td>
                            <td className="py-3 px-3 align-top max-w-[190px]">
                              {renderScopeSummary(grant)}
                              <button
                                type="button"
                                disabled={isBusy || isSelf}
                                onClick={() => openScopeEditor(grant)}
                                className="mt-1 text-[11px] font-medium text-[#5A189A] hover:underline disabled:opacity-40"
                              >
                                Edit scopes
                              </button>
                            </td>
                            <td className="py-3 px-3 text-center align-top">
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-semibold ${
                                  level === 'full'
                                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                    : 'border-slate-200 bg-slate-50 text-slate-600'
                                }`}
                              >
                                {level === 'full' ? (
                                  <>
                                    <Check className="w-3 h-3" />
                                    View · Run · Export
                                  </>
                                ) : (
                                  <>
                                    <Eye className="w-3 h-3" />
                                    View Only
                                  </>
                                )}
                              </span>
                            </td>
                            <td className="py-3 px-3 text-right align-top whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={isBusy || isSelf}
                                  onClick={() => handleToggleActive(grant)}
                                  className={`rounded-md border px-2 py-1 text-xs font-medium transition disabled:opacity-40 ${
                                    grant.isActive
                                      ? 'border-slate-200 text-slate-700 hover:bg-slate-100'
                                      : 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                                  }`}
                                >
                                  {grant.isActive ? 'Pause' : 'Restore'}
                                </button>
                                {confirmRevokeEmail === grant.email ? (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => handleRevoke(grant.email)}
                                    className="rounded-md bg-rose-600 px-2 py-1 text-xs font-medium text-white hover:bg-rose-700"
                                  >
                                    Confirm
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={isBusy || isSelf}
                                    onClick={() => setConfirmRevokeEmail(grant.email)}
                                    title="Revoke access"
                                    className="inline-flex items-center justify-center w-7 h-7 rounded-md border border-slate-200 text-slate-500 hover:border-rose-300 hover:text-rose-600 hover:bg-rose-50 disabled:opacity-40"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Cards */}
                <div className="md:hidden divide-y divide-slate-100">
                  {sortedGrants.map((grant) => {
                    const isBusy = busyEmail === grant.email;
                    const isSelf = normalizeEmailId(currentUserEmail) === grant.email;
                    const isSuper = isGrantSuperAdmin(grant);
                    const level = isSuper ? 'full' : resolveAccessRightLevel(grant);
                    return (
                      <div
                        key={grant.email}
                        className={`p-4 space-y-3 ${!grant.isActive ? 'opacity-65 bg-slate-50/50' : ''}`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-sm font-semibold text-slate-900 break-all">
                              {grant.email}
                            </div>
                            {(grant.displayName || grant.notes) && (
                              <div className="text-xs text-slate-500 mt-0.5">
                                {[grant.displayName, grant.notes].filter(Boolean).join(' · ')}
                              </div>
                            )}
                          </div>
                          <div className="flex flex-col gap-1.5 shrink-0">
                            <select
                              value={isSuper ? 'super_admin' : 'business'}
                              disabled={isBusy || isSelf}
                              onChange={(e) =>
                                handlePersonaChange(
                                  grant,
                                  e.target.value as 'business' | 'super_admin',
                                )
                              }
                              className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-800"
                            >
                              <option value="business">Business View</option>
                              <option value="super_admin">Super Admin View</option>
                            </select>
                            <select
                              value={level}
                              disabled={isBusy || isSelf || isSuper}
                              onChange={(e) =>
                                handleRightLevelChange(
                                  grant,
                                  e.target.value as AccessRightLevel,
                                )
                              }
                              className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-semibold text-slate-700"
                            >
                              <option value="full">Full Access</option>
                              <option value="read_only">Read-Only Access</option>
                            </select>
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2 text-xs">
                          <div className="min-w-0">{renderScopeSummary(grant)}</div>
                          <button
                            type="button"
                            disabled={isBusy || isSelf}
                            onClick={() => openScopeEditor(grant)}
                            className="text-xs font-medium text-[#5A189A] shrink-0 disabled:opacity-40"
                          >
                            Edit scopes
                          </button>
                        </div>

                        <div className="flex items-center justify-between pt-1">
                          <span className="text-[11px] text-slate-400">
                            {grant.isActive ? 'Active' : 'Suspended'} ·{' '}
                            {formatShortDateTime(grant.updatedAt)}
                          </span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={isBusy || isSelf}
                              onClick={() => handleToggleActive(grant)}
                              className="rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 disabled:opacity-40"
                            >
                              {grant.isActive ? 'Pause' : 'Restore'}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy || isSelf}
                              onClick={() =>
                                confirmRevokeEmail === grant.email
                                  ? handleRevoke(grant.email)
                                  : setConfirmRevokeEmail(grant.email)
                              }
                              className={`rounded-md px-2.5 py-1 text-xs font-medium disabled:opacity-40 ${
                                confirmRevokeEmail === grant.email
                                  ? 'bg-rose-600 text-white'
                                  : 'border border-rose-200 text-rose-600'
                              }`}
                            >
                              {confirmRevokeEmail === grant.email ? 'Confirm Revoke' : 'Revoke'}
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Scope Assignment Modal */}
      {editingScopesFor && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h4 className="text-sm font-semibold text-slate-900">Assign Harvest Scopes</h4>
                <p className="text-xs text-slate-500 break-all">{editingScopesFor.email}</p>
              </div>
              <button
                type="button"
                onClick={() => setEditingScopesFor(null)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              {editingScopesFor.role === 'admin' ? (
                <>
                  <label className="flex items-center gap-2.5 text-sm font-medium text-slate-900 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editAllScopes}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setEditAllScopes(checked);
                        if (!checked && editScopeIds.length === 0 && scopes.length > 0) {
                          setEditScopeIds(scopes.map((s) => s.scopeId));
                        }
                      }}
                      className="accent-[#5A189A]"
                    />
                    <span>Allow All Scopes (Global Admin)</span>
                  </label>
                  <p className="text-[11px] text-slate-500">
                    {editAllScopes
                      ? 'Enabling All Scopes grants Global Workspace Admin access across all current and future scopes.'
                      : 'Selecting specific scopes grants Scope Admin access strictly for those scope(s).'}
                  </p>
                </>
              ) : (
                <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                  Only <strong className="text-slate-900">Global Admin</strong> has All Scopes rights. Enable the exact scope(s) below for this user.
                </p>
              )}

              {!(editingScopesFor.role === 'admin' && editAllScopes) && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-500">
                      {editScopeIds.length} of {scopes.length} selected
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setEditScopeIds(scopes.map((s) => s.scopeId))}
                        className="font-medium text-[#5A189A] hover:underline"
                      >
                        Select all
                      </button>
                      <span className="text-slate-300">·</span>
                      <button
                        type="button"
                        onClick={() => setEditScopeIds([])}
                        className="font-medium text-slate-500 hover:text-slate-700 hover:underline"
                      >
                        Clear
                      </button>
                    </div>
                  </div>
                  <div className="max-h-56 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
                    {scopes.map((scope) => {
                      const checked = editScopeIds.includes(scope.scopeId);
                      return (
                        <label
                          key={scope.scopeId}
                          className="flex items-center gap-2.5 px-3 py-2.5 text-xs text-slate-800 hover:bg-slate-50 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setEditScopeIds((prev) =>
                                prev.includes(scope.scopeId)
                                  ? prev.filter((id) => id !== scope.scopeId)
                                  : [...prev, scope.scopeId],
                              )
                            }
                            className="accent-[#5A189A]"
                          />
                          <div className="min-w-0">
                            <div className="font-medium truncate">{scope.name}</div>
                            <div className="text-[11px] text-slate-500 truncate">
                              {scope.targetDomain}
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
            <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingScopesFor(null)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveScopeEditor}
                disabled={busyEmail === editingScopesFor.email}
                className="rounded-lg bg-[#5A189A] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#49127e] disabled:opacity-50"
              >
                Save Scope Access
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
