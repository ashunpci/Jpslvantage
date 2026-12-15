import React, { useMemo, useState } from 'react';
import {
  Briefcase,
  Check,
  Code2,
  Crown,
  Download,
  Eye,
  Layers,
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
  resolveAvailableUserTypes,
  updateAccessGrant,
} from '../lib/firestoreStore.ts';
import {
  diffAccessRights,
  reconcileAccessGrant,
} from '../shared/accessControl.ts';
import type {
  AccessGrantRecord,
  AccessGrantRole,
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

type RolePresetKey = 'viewer' | 'operator' | 'scope_admin' | 'global_admin';

const ROLE_PRESETS: Array<{
  key: RolePresetKey;
  role: AccessGrantRole;
  label: string;
  desc: string;
  canView: boolean;
  canRun: boolean;
  canDownload: boolean;
  allScopes: boolean;
}> = [
  {
    key: 'viewer',
    role: 'viewer',
    label: 'Scope Viewer',
    desc: 'View assigned scope(s), harvested leads, dossiers & audit runs',
    canView: true,
    canRun: false,
    canDownload: false,
    allScopes: false,
  },
  {
    key: 'operator',
    role: 'operator',
    label: 'Scope Operator (View + Run + Download)',
    desc: 'View leads, run harvesting batches & download exports for assigned scope(s)',
    canView: true,
    canRun: true,
    canDownload: true,
    allScopes: false,
  },
  {
    key: 'scope_admin',
    role: 'admin',
    label: 'Scope Admin (1 or Multiple Scopes)',
    desc: 'Administer selected scope(s): edit config, pause/resume, manage gate rules, custom sources & delete leads',
    canView: true,
    canRun: true,
    canDownload: true,
    allScopes: false,
  },
  {
    key: 'global_admin',
    role: 'admin',
    label: 'Super Admin (All Scopes + Full Chat & Code)',
    desc: 'Full control across all scopes, creating Tech & Business users, AI policy, and code/config changes from chat',
    canView: true,
    canRun: true,
    canDownload: true,
    allScopes: true,
  },
];

function getGrantPresetKey(grant: AccessGrantRecord): RolePresetKey {
  if (grant.role === 'admin') {
    return grant.allScopes ? 'global_admin' : 'scope_admin';
  }
  return grant.role === 'operator' ? 'operator' : 'viewer';
}

type PersonaAccessKey = 'business_only' | 'tech_only' | 'tech_business' | 'super_admin';

function getGrantPersonaAccessKey(grant: AccessGrantRecord): PersonaAccessKey {
  if (grant.role === 'admin' && grant.allScopes) return 'super_admin';
  const types = resolveAvailableUserTypes(grant, false);
  const hasTech = types.includes('tech');
  const hasBusiness = types.includes('business');
  if (hasTech && hasBusiness) return 'tech_business';
  if (hasTech) return 'tech_only';
  return 'business_only';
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
  const [allowSwitchToBusiness, setAllowSwitchToBusiness] = useState(true);
  const [role, setRole] = useState<AccessGrantRole>('operator');
  const [allScopes, setAllScopes] = useState(false);
  const [selectedScopeIds, setSelectedScopeIds] = useState<string[]>(() =>
    scopes.map((s) => s.scopeId),
  );
  const [canView, setCanView] = useState(true);
  const [canRun, setCanRun] = useState(true);
  const [canDownload, setCanDownload] = useState(true);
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

  const supersedePreview = useMemo(() => {
    if (!singleExistingGrant) return null;
    const effectiveAllScopes = userType === 'super_admin' || (role === 'admin' && allScopes);
    const effectiveUserType: UserType = effectiveAllScopes
      ? 'super_admin'
      : userType === 'tech'
        ? 'tech'
        : 'business';
    const allowedUserTypes: UserType[] = effectiveAllScopes
      ? ['super_admin', 'tech', 'business']
      : effectiveUserType === 'tech'
        ? allowSwitchToBusiness
          ? ['tech', 'business']
          : ['tech']
        : ['business'];

    const reconciled = reconcileAccessGrant(singleExistingGrant, {
      email: singleExistingGrant.email,
      mode: 'supersede',
      displayName,
      notes,
      role: effectiveAllScopes ? 'admin' : role,
      userType: effectiveUserType,
      allowedUserTypes,
      isActive: true,
      allScopes: effectiveAllScopes,
      allowedScopeIds: effectiveAllScopes ? [] : selectedScopeIds,
      canView: role === 'admin' || effectiveAllScopes ? true : canView || canRun || canDownload,
      canRun: role === 'admin' || effectiveAllScopes ? true : canRun,
      canDownload: role === 'admin' || effectiveAllScopes ? true : canDownload,
    });

    return diffAccessRights(singleExistingGrant, reconciled, scopeNameById);
  }, [
    singleExistingGrant,
    userType,
    allowSwitchToBusiness,
    role,
    allScopes,
    selectedScopeIds,
    canView,
    canRun,
    canDownload,
    displayName,
    notes,
    scopeNameById,
  ]);

  const loadExistingGrantIntoForm = (grant: AccessGrantRecord) => {
    const isSuper = grant.role === 'admin' && grant.allScopes;
    const availableTypes = resolveAvailableUserTypes(grant, false);
    setDisplayName(grant.displayName || '');
    setNotes(grant.notes || '');
    setRole(grant.role);
    setAllScopes(isSuper);
    setUserType(isSuper ? 'super_admin' : availableTypes.includes('tech') ? 'tech' : 'business');
    setAllowSwitchToBusiness(availableTypes.includes('business'));
    setCanView(grant.role === 'admin' ? true : grant.canView);
    setCanRun(grant.role === 'admin' ? true : grant.canRun);
    setCanDownload(grant.role === 'admin' ? true : grant.canDownload);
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
          const isGlobalAdminGrant = g.role === 'admin' && g.allScopes;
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
      canRun: active.filter((g) => g.role === 'admin' || g.canRun).length,
      canDownload: active.filter((g) => g.role === 'admin' || g.canDownload).length,
      admins: active.filter((g) => g.role === 'admin').length + BOOTSTRAP_ADMIN_EMAILS.length,
    };
  }, [grants]);

  const activeFormPresetKey: RolePresetKey =
    role === 'admin'
      ? allScopes
        ? 'global_admin'
        : 'scope_admin'
      : role === 'operator'
        ? 'operator'
        : 'viewer';

  const applyUserType = (nextType: UserType) => {
    setUserType(nextType);
    if (nextType === 'super_admin') {
      setRole('admin');
      setAllScopes(true);
      setCanView(true);
      setCanRun(true);
      setCanDownload(true);
    } else {
      setAllScopes(false);
      if (selectedScopeIds.length === 0 && scopes.length > 0) {
        setSelectedScopeIds(scopes.map((s) => s.scopeId));
      }
    }
  };

  const applyPreset = (presetKey: RolePresetKey) => {
    const preset = ROLE_PRESETS.find((p) => p.key === presetKey);
    if (!preset) return;
    setRole(preset.role);
    setCanView(preset.canView);
    setCanRun(preset.canRun);
    setCanDownload(preset.canDownload);
    setAllScopes(preset.allScopes);
    if (presetKey === 'global_admin') {
      setUserType('super_admin');
    } else if (userType === 'super_admin') {
      setUserType('business');
    }
    if (!preset.allScopes && selectedScopeIds.length === 0 && scopes.length > 0) {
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
    const effectiveAllScopes = userType === 'super_admin' || (role === 'admin' && allScopes);
    if (!effectiveAllScopes && selectedScopeIds.length === 0) {
      onToast(
        role === 'admin'
          ? 'Select at least one harvest scope or choose Super Admin (All Scopes).'
          : 'Select at least one harvest scope for this user.',
        'error',
      );
      return;
    }

    setSubmitting(true);
    try {
      const effectiveUserType: UserType = effectiveAllScopes
        ? 'super_admin'
        : userType === 'tech'
          ? 'tech'
          : 'business';
      const allowedUserTypes: UserType[] = effectiveAllScopes
        ? ['super_admin', 'tech', 'business']
        : effectiveUserType === 'tech'
          ? allowSwitchToBusiness
            ? ['tech', 'business']
            : ['tech']
          : ['business'];
      const result = await bulkSaveAccessGrants({
        emails: parsedInput.valid,
        displayName,
        role: effectiveAllScopes ? 'admin' : role,
        userType: effectiveUserType,
        allowedUserTypes,
        isActive: true,
        allScopes: effectiveAllScopes,
        allowedScopeIds: effectiveAllScopes ? [] : selectedScopeIds,
        canView: role === 'admin' || effectiveAllScopes ? true : canView || canRun || canDownload,
        canRun: role === 'admin' || effectiveAllScopes ? true : canRun,
        canDownload: role === 'admin' || effectiveAllScopes ? true : canDownload,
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

  const handleToggleFlag = async (
    grant: AccessGrantRecord,
    field: 'canView' | 'canRun' | 'canDownload' | 'isActive',
  ) => {
    if (grant.role === 'admin' && field !== 'isActive') {
      onToast('Admin role always includes View, Run, and Download rights.', 'info');
      return;
    }
    setBusyEmail(grant.email);
    try {
      const nextVal = !grant[field];
      const patch: Partial<AccessGrantRecord> = { [field]: nextVal };
      if ((field === 'canRun' || field === 'canDownload') && nextVal) {
        patch.canView = true;
      }
      if (field === 'canView' && !nextVal) {
        patch.canRun = false;
        patch.canDownload = false;
      }
      if (field === 'canRun' && grant.role !== 'admin') {
        patch.role = nextVal ? 'operator' : 'viewer';
      }
      await updateAccessGrant(grant.email, patch, {
        email: currentUserEmail,
        uid: currentUserUid,
      });
      onToast(`Updated rights for ${grant.email}.`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update access.', 'error');
    } finally {
      setBusyEmail(null);
    }
  };

  const handleRoleChange = async (grant: AccessGrantRecord, nextPresetKey: RolePresetKey) => {
    setBusyEmail(grant.email);
    try {
      const preset = ROLE_PRESETS.find((p) => p.key === nextPresetKey);
      if (!preset) return;

      if (nextPresetKey === 'global_admin') {
        await updateAccessGrant(
          grant.email,
          {
            role: 'admin',
            userType: 'super_admin',
            allScopes: true,
            allowedScopeIds: [],
            canView: true,
            canRun: true,
            canDownload: true,
          },
          { email: currentUserEmail, uid: currentUserUid },
        );
        onToast(`${grant.email} updated to Super Admin (All Scopes + Code & Chat).`, 'success');
      } else if (nextPresetKey === 'scope_admin') {
        const nextAllowed =
          grant.allowedScopeIds.length > 0
            ? grant.allowedScopeIds
            : scopes.map((s) => s.scopeId);
        const preservedType: UserType = grant.userType === 'tech' ? 'tech' : 'business';
        await updateAccessGrant(
          grant.email,
          {
            role: 'admin',
            userType: preservedType,
            allScopes: false,
            allowedScopeIds: nextAllowed,
            canView: true,
            canRun: true,
            canDownload: true,
          },
          { email: currentUserEmail, uid: currentUserUid },
        );
        onToast(`${grant.email} updated to Scope Admin. Choose specific scopes anytime via Edit scopes.`, 'success');
        if (grant.allScopes && scopes.length > 1) {
          setEditingScopesFor({
            ...grant,
            role: 'admin',
            userType: preservedType,
            allScopes: false,
            allowedScopeIds: nextAllowed,
          });
          setEditAllScopes(false);
          setEditScopeIds(nextAllowed);
        }
      } else {
        const nextAllowed =
          grant.allowedScopeIds.length > 0
            ? grant.allowedScopeIds
            : scopes.slice(0, 1).map((s) => s.scopeId);
        const preservedType: UserType = grant.userType === 'tech' ? 'tech' : 'business';
        await updateAccessGrant(
          grant.email,
          {
            role: preset.role,
            userType: preservedType,
            allScopes: false,
            allowedScopeIds: nextAllowed,
            canView: true,
            canRun: preset.canRun,
            canDownload: preset.canDownload,
          },
          { email: currentUserEmail, uid: currentUserUid },
        );
        onToast(`${grant.email} updated to ${preset.label} (scope-assigned).`, 'success');
        if (grant.allScopes && scopes.length > 1) {
          setEditingScopesFor({
            ...grant,
            role: preset.role,
            userType: preservedType,
            allScopes: false,
            allowedScopeIds: nextAllowed,
          });
          setEditAllScopes(false);
          setEditScopeIds(nextAllowed);
        }
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to change role.', 'error');
    } finally {
      setBusyEmail(null);
    }
  };

  const handlePersonaAccessChange = async (
    grant: AccessGrantRecord,
    nextKey: PersonaAccessKey,
  ) => {
    setBusyEmail(grant.email);
    try {
      if (nextKey === 'super_admin') {
        await updateAccessGrant(
          grant.email,
          {
            role: 'admin',
            userType: 'super_admin',
            allowedUserTypes: ['super_admin', 'tech', 'business'],
            allScopes: true,
            allowedScopeIds: [],
            canView: true,
            canRun: true,
            canDownload: true,
          },
          { email: currentUserEmail, uid: currentUserUid },
        );
        onToast(`${grant.email} set to Super Admin (can switch across all 3 roles).`, 'success');
      } else {
        const nextAllowed =
          grant.allowedScopeIds.length > 0
            ? grant.allowedScopeIds
            : scopes.slice(0, 1).map((s) => s.scopeId);
        const allowedUserTypes: UserType[] =
          nextKey === 'tech_business'
            ? ['tech', 'business']
            : nextKey === 'tech_only'
              ? ['tech']
              : ['business'];
        const nextUserType: UserType = allowedUserTypes.includes('tech') ? 'tech' : 'business';
        await updateAccessGrant(
          grant.email,
          {
            userType: nextUserType,
            allowedUserTypes,
            allScopes: false,
            allowedScopeIds: nextAllowed,
          },
          { email: currentUserEmail, uid: currentUserUid },
        );
        const label =
          nextKey === 'tech_business'
            ? 'Tech + Business (Switchable)'
            : nextKey === 'tech_only'
              ? 'Tech User only (Code + Chat)'
              : 'Business User only (Live App)';
        onToast(`${grant.email} set to ${label}.`, 'success');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update role access.', 'error');
    } finally {
      setBusyEmail(null);
    }
  };

  const openScopeEditor = (grant: AccessGrantRecord) => {
    setEditingScopesFor(grant);
    setEditAllScopes(grant.role === 'admin' && grant.allScopes);
    setEditScopeIds(
      grant.allowedScopeIds.length > 0
        ? grant.allowedScopeIds
        : scopes.slice(0, 1).map((s) => s.scopeId),
    );
  };

  const handleSaveScopeEditor = async () => {
    if (!editingScopesFor) return;
    const effectiveAllScopes = editingScopesFor.role === 'admin' && editAllScopes;
    if (!effectiveAllScopes && editScopeIds.length === 0) {
      onToast(
        editingScopesFor.role === 'admin'
          ? 'Select at least one scope or enable All Scopes.'
          : 'Select at least one scope for this user.',
        'error',
      );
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
      const adminNote =
        editingScopesFor.role === 'admin'
          ? effectiveAllScopes
            ? ' (Global Admin)'
            : ` (Scope Admin for ${editScopeIds.length} scope${editScopeIds.length === 1 ? '' : 's'})`
          : '';
      onToast(`Scope access updated for ${editingScopesFor.email}${adminNote}.`, 'success');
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
      <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-xs font-medium text-[#5A189A]">
              <ShieldCheck className="w-4 h-4" />
              <span>Team Access &amp; Permissions</span>
            </div>
            <h2 className="mt-1 text-lg sm:text-xl font-semibold text-slate-900">
              Admin Access Control
            </h2>
            <p className="mt-0.5 text-sm text-slate-500">
              Authorize teammates by Google email ID so they immediately see existing harvested leads, run batches, and download reports for assigned scopes.
            </p>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-3 shrink-0">
            <div className="border border-slate-200 rounded-lg px-3 py-2 bg-slate-50">
              <div className="text-[11px] text-slate-500">Active Grants</div>
              <div className="text-lg font-semibold tabular-nums text-slate-900">{stats.active}</div>
            </div>
            <div className="border border-slate-200 rounded-lg px-3 py-2 bg-slate-50">
              <div className="text-[11px] text-slate-500">Can Run</div>
              <div className="text-lg font-semibold tabular-nums text-slate-900">{stats.canRun}</div>
            </div>
            <div className="border border-slate-200 rounded-lg px-3 py-2 bg-slate-50">
              <div className="text-[11px] text-slate-500">Can Download</div>
              <div className="text-lg font-semibold tabular-nums text-slate-900">{stats.canDownload}</div>
            </div>
            <div className="border border-slate-200 rounded-lg px-3 py-2 bg-slate-50">
              <div className="text-[11px] text-slate-500">Admins</div>
              <div className="text-lg font-semibold tabular-nums text-[#5A189A]">{stats.admins}</div>
            </div>
          </div>
        </div>
      </div>

      {/* Main Grid: Left Grant Form + Right Active Directory */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Grant / Invite Form */}
        <form
          onSubmit={handleGrantSubmit}
          className="xl:col-span-5 bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4"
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
                  Current: <strong>{singleExistingGrant.role === 'admin' && singleExistingGrant.allScopes ? 'Super Admin' : singleExistingGrant.role === 'admin' ? 'Scope Admin' : singleExistingGrant.role === 'operator' ? 'Operator' : 'Viewer'}</strong>
                  {' · '}
                  {singleExistingGrant.allScopes && singleExistingGrant.role === 'admin'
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

          {/* User Type Selector (Business User / Tech User / Super Admin) */}
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              User Type <span className="text-rose-600">*</span>
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {(
                [
                  {
                    key: 'business' as UserType,
                    label: 'Business User',
                    desc: 'Live app on assigned scopes, plus add & run own new scopes',
                    icon: Briefcase,
                  },
                  {
                    key: 'tech' as UserType,
                    label: 'Tech User',
                    desc: 'Edit code/files & app behavior via Vantage',
                    icon: Code2,
                  },
                  {
                    key: 'super_admin' as UserType,
                    label: 'Super Admin',
                    desc: 'All scopes, team access & code via Vantage',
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
                    className={`rounded-lg border p-2.5 text-left transition ${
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
            {userType === 'tech' && (
              <label className="mt-2 flex items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50/60 px-2.5 py-2 text-xs text-indigo-900 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowSwitchToBusiness}
                  onChange={(e) => setAllowSwitchToBusiness(e.target.checked)}
                  className="accent-[#5A189A]"
                />
                <span>
                  Allow switching between <strong>Tech User</strong> and <strong>Business User</strong> modes
                </span>
              </label>
            )}
            {userType === 'super_admin' && (
              <p className="mt-2 text-[11px] text-[#5A189A] bg-[#5A189A]/5 border border-[#5A189A]/20 rounded-lg px-2.5 py-1.5">
                Super Admin holds access to all 3 working roles and can switch freely between Super Admin, Tech User, and Business User.
              </p>
            )}
          </div>

          {/* Role Preset Selector */}
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Scope Permission Level
            </label>
            <div className="grid grid-cols-1 gap-2">
              {ROLE_PRESETS.filter((preset) =>
                userType === 'super_admin' ? preset.key === 'global_admin' : preset.key !== 'global_admin',
              ).map((preset) => {
                const active = activeFormPresetKey === preset.key;
                return (
                  <button
                    key={preset.key}
                    type="button"
                    onClick={() => applyPreset(preset.key)}
                    className={`text-left rounded-lg border p-2.5 transition ${
                      active
                        ? 'border-[#5A189A] bg-[#5A189A]/5'
                        : 'border-slate-200 hover:border-slate-300 bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-900">{preset.label}</span>
                      {active && <Check className="w-4 h-4 text-[#5A189A] shrink-0" />}
                    </div>
                    <p className="mt-0.5 text-[11px] text-slate-500">{preset.desc}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Granular Rights Checkboxes */}
          <div className="border-t border-slate-100 pt-3">
            <label className="block text-xs font-medium text-slate-700 mb-2">
              Granular Permissions
            </label>
            <div className="grid grid-cols-3 gap-2">
              <label
                className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-xs font-medium cursor-pointer ${
                  canView || role === 'admin'
                    ? 'border-emerald-300 bg-emerald-50/70 text-emerald-900'
                    : 'border-slate-200 text-slate-600'
                }`}
              >
                <input
                  type="checkbox"
                  checked={role === 'admin' ? true : canView}
                  disabled={role === 'admin'}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setCanView(checked);
                    if (!checked) {
                      setCanRun(false);
                      setCanDownload(false);
                    }
                  }}
                  className="accent-[#5A189A]"
                />
                <Eye className="w-3.5 h-3.5 shrink-0" />
                <span>View</span>
              </label>

              <label
                className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-xs font-medium cursor-pointer ${
                  canRun || role === 'admin'
                    ? 'border-[#5A189A]/40 bg-[#5A189A]/5 text-[#5A189A]'
                    : 'border-slate-200 text-slate-600'
                }`}
              >
                <input
                  type="checkbox"
                  checked={role === 'admin' ? true : canRun}
                  disabled={role === 'admin'}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setCanRun(checked);
                    if (checked) {
                      setCanView(true);
                      if (role === 'viewer') setRole('operator');
                    } else if (role === 'operator') {
                      setRole('viewer');
                    }
                  }}
                  className="accent-[#5A189A]"
                />
                <Play className="w-3.5 h-3.5 shrink-0" />
                <span>Run</span>
              </label>

              <label
                className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-xs font-medium cursor-pointer ${
                  canDownload || role === 'admin'
                    ? 'border-sky-300 bg-sky-50/70 text-sky-900'
                    : 'border-slate-200 text-slate-600'
                }`}
              >
                <input
                  type="checkbox"
                  checked={role === 'admin' ? true : canDownload}
                  disabled={role === 'admin'}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setCanDownload(checked);
                    if (checked) setCanView(true);
                  }}
                  className="accent-[#5A189A]"
                />
                <Download className="w-3.5 h-3.5 shrink-0" />
                <span>Download</span>
              </label>
            </div>
          </div>

          {/* Scope Assignment (All Scopes reserved for Global Admin; all other roles are scope-assigned) */}
          <div className="border-t border-slate-100 pt-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-medium text-slate-700">
                Harvest Scope Access
              </label>
              <span className="text-[11px] text-slate-500">
                {role === 'admin' && allScopes
                  ? `All scopes (${scopes.length})`
                  : `${selectedScopeIds.length} of ${scopes.length} selected`}
              </span>
            </div>

            {role === 'admin' ? (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setAllScopes(false);
                    if (userType === 'super_admin') setUserType('business');
                    if (selectedScopeIds.length === 0 && scopes.length > 0) {
                      setSelectedScopeIds(scopes.map((s) => s.scopeId));
                    }
                  }}
                  className={`rounded-lg border px-2.5 py-2 text-xs font-medium text-left transition ${
                    !allScopes
                      ? 'border-[#5A189A] bg-[#5A189A]/5 text-[#5A189A]'
                      : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
                  }`}
                >
                  Specific Scopes (Scope Admin)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAllScopes(true);
                    setUserType('super_admin');
                  }}
                  className={`rounded-lg border px-2.5 py-2 text-xs font-medium text-left transition ${
                    allScopes
                      ? 'border-[#5A189A] bg-[#5A189A]/5 text-[#5A189A]'
                      : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
                  }`}
                >
                  All Scopes (Global Admin)
                </button>
              </div>
            ) : (
              <p className="text-[11px] text-slate-500 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2">
                Only <strong className="text-slate-700">Global Admin</strong> has All Scopes rights. Choose the exact harvest scope(s) this user can access below.
              </p>
            )}

            {role === 'admin' && (
              <p className="text-[11px] text-slate-500">
                {allScopes
                  ? 'Global Admin can manage every scope, AI model settings, and enable scope-level access for teammates.'
                  : 'Scope Admin can configure, pause, manage rules & sources, and delete leads only within the selected scope(s).'}
              </p>
            )}

            {!(role === 'admin' && allScopes) && (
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
                        <th className="py-2.5 px-3">Role</th>
                        <th className="py-2.5 px-3">Scopes</th>
                        <th className="py-2.5 px-2 text-center">View</th>
                        <th className="py-2.5 px-2 text-center">Run</th>
                        <th className="py-2.5 px-2 text-center">Download</th>
                        <th className="py-2.5 px-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-sm">
                      {sortedGrants.map((grant) => {
                        const isBusy = busyEmail === grant.email;
                        const isSelf = normalizeEmailId(currentUserEmail) === grant.email;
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
                            <td className="py-3 px-3 align-top space-y-1.5">
                              <select
                                value={getGrantPresetKey(grant)}
                                disabled={isBusy || isSelf}
                                onChange={(e) =>
                                  handleRoleChange(grant, e.target.value as RolePresetKey)
                                }
                                className="w-full rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-800 focus:border-[#5A189A] focus:outline-none disabled:opacity-50"
                              >
                                <option value="viewer">Viewer</option>
                                <option value="operator">Operator</option>
                                <option value="scope_admin">Scope Admin</option>
                                <option value="global_admin">Super Admin</option>
                              </select>
                              <select
                                value={getGrantPersonaAccessKey(grant)}
                                disabled={isBusy || isSelf}
                                aria-label={`Switchable role access for ${grant.email}`}
                                onChange={(e) =>
                                  handlePersonaAccessChange(
                                    grant,
                                    e.target.value as PersonaAccessKey,
                                  )
                                }
                                className={`w-full rounded-md border px-2 py-1 text-[11px] font-semibold focus:border-[#5A189A] focus:outline-none disabled:opacity-50 ${
                                  getGrantPersonaAccessKey(grant) === 'super_admin'
                                    ? 'border-[#5A189A]/30 bg-[#5A189A]/10 text-[#5A189A]'
                                    : getGrantPersonaAccessKey(grant) === 'tech_only' ||
                                        getGrantPersonaAccessKey(grant) === 'tech_business'
                                      ? 'border-indigo-200 bg-indigo-50 text-indigo-800'
                                      : 'border-slate-200 bg-slate-50 text-slate-700'
                                }`}
                              >
                                <option value="business_only">Business Only (Live App)</option>
                                <option value="tech_only">Tech Only (Code + Chat)</option>
                                <option value="tech_business">Tech + Business (Switchable)</option>
                                <option value="super_admin">Super Admin (All 3 Roles)</option>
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
                            <td className="py-3 px-2 text-center align-top">
                              <button
                                type="button"
                                disabled={isBusy || grant.role === 'admin'}
                                onClick={() => handleToggleFlag(grant, 'canView')}
                                title="Toggle Scope View right"
                                className={`inline-flex items-center justify-center w-7 h-7 rounded-md border transition ${
                                  grant.role === 'admin' || grant.canView
                                    ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
                                    : 'border-slate-200 bg-white text-slate-300 hover:text-slate-500'
                                } disabled:opacity-60`}
                              >
                                <Eye className="w-3.5 h-3.5" />
                              </button>
                            </td>
                            <td className="py-3 px-2 text-center align-top">
                              <button
                                type="button"
                                disabled={isBusy || grant.role === 'admin'}
                                onClick={() => handleToggleFlag(grant, 'canRun')}
                                title="Toggle Pipeline Run right"
                                className={`inline-flex items-center justify-center w-7 h-7 rounded-md border transition ${
                                  grant.role === 'admin' || grant.canRun
                                    ? 'border-[#5A189A]/40 bg-[#5A189A]/10 text-[#5A189A]'
                                    : 'border-slate-200 bg-white text-slate-300 hover:text-slate-500'
                                } disabled:opacity-60`}
                              >
                                <Play className="w-3.5 h-3.5" />
                              </button>
                            </td>
                            <td className="py-3 px-2 text-center align-top">
                              <button
                                type="button"
                                disabled={isBusy || grant.role === 'admin'}
                                onClick={() => handleToggleFlag(grant, 'canDownload')}
                                title="Toggle Export / Download right"
                                className={`inline-flex items-center justify-center w-7 h-7 rounded-md border transition ${
                                  grant.role === 'admin' || grant.canDownload
                                    ? 'border-sky-300 bg-sky-50 text-sky-700'
                                    : 'border-slate-200 bg-white text-slate-300 hover:text-slate-500'
                                } disabled:opacity-60`}
                              >
                                <Download className="w-3.5 h-3.5" />
                              </button>
                            </td>
                            <td className="py-3 px-3 text-right align-top whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={isBusy || isSelf}
                                  onClick={() => handleToggleFlag(grant, 'isActive')}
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
                              value={getGrantPresetKey(grant)}
                              disabled={isBusy || isSelf}
                              onChange={(e) =>
                                handleRoleChange(grant, e.target.value as RolePresetKey)
                              }
                              className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-800"
                            >
                              <option value="viewer">Viewer</option>
                              <option value="operator">Operator</option>
                              <option value="scope_admin">Scope Admin</option>
                              <option value="global_admin">Super Admin</option>
                            </select>
                            <select
                              value={getGrantPersonaAccessKey(grant)}
                              disabled={isBusy || isSelf}
                              onChange={(e) =>
                                handlePersonaAccessChange(grant, e.target.value as PersonaAccessKey)
                              }
                              className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-semibold text-slate-700"
                            >
                              <option value="business_only">Business Only</option>
                              <option value="tech_only">Tech Only</option>
                              <option value="tech_business">Tech + Business</option>
                              <option value="super_admin">Super Admin (All 3)</option>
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

                        <div className="grid grid-cols-3 gap-2">
                          <button
                            type="button"
                            disabled={isBusy || grant.role === 'admin'}
                            onClick={() => handleToggleFlag(grant, 'canView')}
                            className={`flex items-center justify-center gap-1.5 rounded-lg border py-2 text-xs font-medium ${
                              grant.role === 'admin' || grant.canView
                                ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                                : 'border-slate-200 text-slate-500'
                            }`}
                          >
                            <Eye className="w-3.5 h-3.5" />
                            View
                          </button>
                          <button
                            type="button"
                            disabled={isBusy || grant.role === 'admin'}
                            onClick={() => handleToggleFlag(grant, 'canRun')}
                            className={`flex items-center justify-center gap-1.5 rounded-lg border py-2 text-xs font-medium ${
                              grant.role === 'admin' || grant.canRun
                                ? 'border-[#5A189A]/40 bg-[#5A189A]/10 text-[#5A189A]'
                                : 'border-slate-200 text-slate-500'
                            }`}
                          >
                            <Play className="w-3.5 h-3.5" />
                            Run
                          </button>
                          <button
                            type="button"
                            disabled={isBusy || grant.role === 'admin'}
                            onClick={() => handleToggleFlag(grant, 'canDownload')}
                            className={`flex items-center justify-center gap-1.5 rounded-lg border py-2 text-xs font-medium ${
                              grant.role === 'admin' || grant.canDownload
                                ? 'border-sky-300 bg-sky-50 text-sky-800'
                                : 'border-slate-200 text-slate-500'
                            }`}
                          >
                            <Download className="w-3.5 h-3.5" />
                            Download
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
                              onClick={() => handleToggleFlag(grant, 'isActive')}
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
