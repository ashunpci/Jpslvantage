import { Database, Download, Loader2, Pause, Play, Plus, Swords, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toDateSafe } from '../lib/firestoreStore.ts';
import type {
  GateRuleRecord,
  HarvestScopeRecord,
  LeadContactRecord,
  LeadMasterRecord,
  NavTab,
  PipelineRunRecord,
  UrlFilterState,
} from '../shared/types.ts';
import { SharedFilterBar } from './SharedFilterBar.tsx';

interface ScopesViewProps {
  scopes: HarvestScopeRecord[];
  activeScopeId?: string;
  leads: LeadMasterRecord[];
  contacts: LeadContactRecord[];
  runs: PipelineRunRecord[];
  rules: GateRuleRecord[];
  filters: UrlFilterState;
  activeFilterCount: number;
  isPipelineRunning: boolean;
  canRun?: boolean;
  canRunScope?: (scopeId: string) => boolean;
  canCreateScope?: boolean;
  canDownload?: boolean;
  isAdmin?: boolean;
  canManageScope?: (scopeId: string) => boolean;
  canDeleteScope?: (scopeId: string) => boolean;
  onSelectScope?: (scopeId: string) => void;
  onUpdateFilters: (patch: Partial<UrlFilterState>) => void;
  onResetFilters: () => void;
  onCopyLink: () => Promise<boolean>;
  onNavigate: (tab: NavTab, patch?: Partial<Omit<UrlFilterState, 'tab'>>) => void;
  onToggleStatus: (scope: HarvestScopeRecord) => Promise<void>;
  onDeleteScope: (scope: HarvestScopeRecord) => Promise<void>;
  onRunScope: (scope: HarvestScopeRecord) => void;
  onDownloadAllScopes?: () => Promise<void>;
  onSyncDatabases?: () => Promise<void>;
}

export function ScopesView({
  scopes,
  activeScopeId = '',
  leads,
  contacts,
  runs,
  rules,
  filters,
  activeFilterCount,
  isPipelineRunning,
  canRun = true,
  canRunScope,
  canCreateScope,
  canDownload = true,
  isAdmin = true,
  canManageScope,
  canDeleteScope,
  onSelectScope,
  onUpdateFilters,
  onResetFilters,
  onCopyLink,
  onNavigate,
  onToggleStatus,
  onDeleteScope,
  onRunScope,
  onDownloadAllScopes,
  onSyncDatabases,
}: ScopesViewProps) {
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyScopeId, setBusyScopeId] = useState<string | null>(null);
  const [exportingAll, setExportingAll] = useState(false);
  const [syncingDb, setSyncingDb] = useState(false);

  const filtered = scopes.filter((s) => {
    if (filters.status && s.status !== filters.status) return false;
    if (filters.q) {
      const q = filters.q.toLowerCase();
      const hay = `${s.name} ${s.targetDomain} ${s.entityLabel} ${s.templateKey}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (filters.dateFrom || filters.dateTo) {
      const d = toDateSafe(s.createdAt);
      if (d) {
        const iso = d.toISOString().slice(0, 10);
        if (filters.dateFrom && iso < filters.dateFrom) return false;
        if (filters.dateTo && iso > filters.dateTo) return false;
      }
    }
    return true;
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-3 sm:gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="text-xl sm:text-2xl font-bold text-[#1A1A1A]">Harvest Scopes</h1>
          <p className="text-xs sm:text-sm text-[#5C6470]">
            Manage isolated vertical workspaces, toggle active execution status, or launch scoped harvesting batches.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {isAdmin && onSyncDatabases && (
            <button
              type="button"
              disabled={syncingDb}
              onClick={async () => {
                if (syncingDb) return;
                setSyncingDb(true);
                try {
                  await onSyncDatabases();
                } finally {
                  setSyncingDb(false);
                }
              }}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 h-9 px-3.5 text-xs font-medium border border-[#E5E7EB] bg-white text-[#1A1A1A] rounded-md hover:bg-[#F5F6F8] disabled:opacity-60 whitespace-nowrap"
            >
              {syncingDb ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#5A189A]" />
              ) : (
                <Database className="w-3.5 h-3.5 text-[#5A189A]" />
              )}
              {syncingDb ? 'Syncing...' : 'Sync Databases'}
            </button>
          )}
          {isAdmin && canDownload && onDownloadAllScopes && leads.length > 0 && (
            <button
              type="button"
              disabled={exportingAll}
              onClick={async () => {
                if (exportingAll) return;
                setExportingAll(true);
                try {
                  await onDownloadAllScopes();
                } finally {
                  setExportingAll(false);
                }
              }}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 h-9 px-3.5 text-xs font-semibold bg-[#1A1A1A] text-white rounded-md hover:bg-[#333333] disabled:opacity-60 whitespace-nowrap"
            >
              {exportingAll ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              {exportingAll ? 'Exporting...' : `Download All Scopes (${leads.length})`}
            </button>
          )}
          {(canCreateScope ?? isAdmin) && (
            <button
              type="button"
              onClick={() => onNavigate('create-scope')}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 h-9 px-3.5 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              Create New Scope
            </button>
          )}
        </div>
      </div>

      <SharedFilterBar
        filters={filters}
        scopes={scopes}
        runs={runs}
        activeFilterCount={activeFilterCount}
        onUpdate={onUpdateFilters}
        onReset={onResetFilters}
        onCopyLink={onCopyLink}
        showScope={false}
        showStatus
        statusOptions={[
          { value: 'active', label: 'Active' },
          { value: 'paused', label: 'Paused' },
          { value: 'archived', label: 'Archived' },
        ]}
        showModelState={false}
        searchPlaceholder="Search scopes by name, target domain, template..."
      />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {filtered.map((scope) => {
          const sLeads = leads.filter((l) => l.scopeId === scope.scopeId);
          const sQual = sLeads.filter(
            (l) =>
              l.qualificationTier === 'TIER_1_CLEAN' ||
              l.qualificationTier === 'TIER_2_OVERCAP',
          ).length;
          const sRules = rules.filter(
            (r) => r.scopeId === scope.scopeId && r.enabled && !r.isDeleted,
          ).length;
          const sContacts = contacts.filter((c) => c.scopeId === scope.scopeId).length;
          const isSelectedScope = scope.scopeId === activeScopeId;

          return (
            <div
              key={scope.scopeId}
              className={`bg-white border rounded-lg p-5 flex flex-col justify-between gap-4 transition-colors ${
                isSelectedScope ? 'border-[#5A189A] ring-1 ring-[#5A189A]/15' : 'border-[#E5E7EB]'
              }`}
            >
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => onNavigate('scope-detail', { scopeId: scope.scopeId })}
                    className="text-left group min-w-0 flex-1"
                  >
                    <h2 className="text-base font-semibold text-[#1A1A1A] group-hover:text-[#5A189A] transition-colors flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
                      <span className="truncate">{scope.name}</span>
                      {isSelectedScope && (
                        <span className="text-[11px] font-semibold text-[#5A189A] shrink-0">
                          · Active View
                        </span>
                      )}
                    </h2>
                    <p className="text-xs text-[#5C6470] mt-0.5 truncate">
                      {scope.targetDomain} · {scope.templateKey}
                    </p>
                  </button>
                  <span
                    className={`text-xs font-medium shrink-0 ${
                      scope.status === 'active'
                        ? 'text-[#16A34A]'
                        : scope.status === 'paused'
                          ? 'text-[#D97706]'
                          : 'text-[#5C6470]'
                    }`}
                  >
                    {scope.status.charAt(0).toUpperCase() + scope.status.slice(1)}
                  </span>
                </div>
                <p className="text-xs text-[#5C6470] line-clamp-2">{scope.description}</p>
                {scope.competitors && scope.competitors.length > 0 && (
                  <div className="inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] font-medium bg-[#F7F2FC] text-[#5A189A] border border-[#5A189A]/20 rounded">
                    <Swords className="w-3 h-3 shrink-0" />
                    {scope.competitors.length} competitor{scope.competitors.length === 1 ? '' : 's'} tracked for clientele overlap
                  </div>
                )}
              </div>

              <div className="grid grid-cols-4 divide-x divide-[#F0F1F4] py-3 border-y border-[#F0F1F4] text-center">
                <button
                  type="button"
                  onClick={() => onNavigate('leads', { scopeId: scope.scopeId })}
                  className="hover:text-[#5A189A]"
                >
                  <div className="text-lg font-bold font-mono tabular-nums text-[#1A1A1A]">
                    {sLeads.length}
                  </div>
                  <div className="text-[11px] text-[#5C6470]">Records</div>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('leads', { scopeId: scope.scopeId, tier: 'QUALIFIED' })}
                  className="hover:text-[#5A189A]"
                >
                  <div className="text-lg font-bold font-mono tabular-nums text-[#16A34A]">
                    {sQual}
                  </div>
                  <div className="text-[11px] text-[#5C6470]">Qualified</div>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onNavigate(
                      isAdmin || canManageScope?.(scope.scopeId) ? 'rules' : 'scope-detail',
                      { scopeId: scope.scopeId },
                    )
                  }
                  className="hover:text-[#5A189A]"
                >
                  <div className="text-lg font-bold font-mono tabular-nums text-[#1A1A1A]">
                    {sRules}
                  </div>
                  <div className="text-[11px] text-[#5C6470]">Active Rules</div>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('contacts', { scopeId: scope.scopeId })}
                  className="hover:text-[#5A189A]"
                >
                  <div className="text-lg font-bold font-mono tabular-nums text-[#1A1A1A]">
                    {sContacts}
                  </div>
                  <div className="text-[11px] text-[#5C6470]">Contacts</div>
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-3">
                  {onSelectScope && !isSelectedScope && (
                    <button
                      type="button"
                      onClick={() => onSelectScope(scope.scopeId)}
                      className="font-semibold text-[#5A189A] hover:underline"
                    >
                      Select Scope
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onNavigate('scope-detail', { scopeId: scope.scopeId })}
                    className="font-medium text-[#5A189A] hover:underline"
                  >
                    Open Workspace
                  </button>
                  {(isAdmin || canManageScope?.(scope.scopeId)) && (
                    <button
                      type="button"
                      disabled={busyScopeId === scope.scopeId}
                      onClick={async () => {
                        setBusyScopeId(scope.scopeId);
                        try {
                          await onToggleStatus(scope);
                        } finally {
                          setBusyScopeId(null);
                        }
                      }}
                      className="inline-flex items-center gap-1 text-[#5C6470] hover:text-[#1A1A1A] disabled:opacity-50"
                    >
                      <Pause className="w-3.5 h-3.5" />
                      {scope.status === 'active' ? 'Pause' : 'Activate'}
                    </button>
                  )}
                  {(canDeleteScope ? canDeleteScope(scope.scopeId) : isAdmin) && scopes.length > 1 && (
                    confirmDeleteId === scope.scopeId ? (
                      <span className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={busyScopeId === scope.scopeId}
                          onClick={async () => {
                            setBusyScopeId(scope.scopeId);
                            try {
                              await onDeleteScope(scope);
                              setConfirmDeleteId(null);
                            } finally {
                              setBusyScopeId(null);
                            }
                          }}
                          className="px-2 py-0.5 bg-[#DC2626] text-white rounded text-[11px] font-medium hover:bg-[#B91C1C] disabled:opacity-50"
                        >
                          Confirm Delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="text-[#5C6470] hover:text-[#1A1A1A]"
                        >
                          Cancel
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={busyScopeId === scope.scopeId}
                        onClick={() => setConfirmDeleteId(scope.scopeId)}
                        className="inline-flex items-center gap-1 text-[#8A929E] hover:text-[#DC2626] disabled:opacity-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Delete
                      </button>
                    )
                  )}
                </div>

                {(canRunScope ? canRunScope(scope.scopeId) : canRun) && (
                  <button
                    type="button"
                    disabled={isPipelineRunning}
                    onClick={() => onRunScope(scope)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 font-medium bg-[#5A189A] text-white rounded hover:bg-[#431074] disabled:opacity-50"
                  >
                    <Play className="w-3.5 h-3.5" />
                    Run
                  </button>
                )}
              </div>
            </div>
          );
        })}

        {filtered.length === 0 && (
          <div className="col-span-full bg-white border border-[#E5E7EB] rounded-lg p-10 text-center text-sm text-[#5C6470]">
            No scopes match the current filters.
          </div>
        )}
      </div>
    </div>
  );
}
