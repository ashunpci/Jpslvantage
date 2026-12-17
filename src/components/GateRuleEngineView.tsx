import { Edit3, Plus, RefreshCw, RotateCcw, Sparkles, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import type {
  GateRuleCategory,
  GateRuleRecord,
  HarvestScopeRecord,
} from '../shared/types.ts';

interface GateRuleEngineViewProps {
  scopes: HarvestScopeRecord[];
  selectedScopeId: string;
  rules: GateRuleRecord[];
  scopeLeadsCount?: number;
  canRun?: boolean;
  isPipelineRunning?: boolean;
  onSelectScope: (scopeId: string) => void;
  onSaveRule: (
    rule: Partial<GateRuleRecord> & {
      scopeId: string;
      category: GateRuleCategory;
      code: string;
      name: string;
    },
  ) => Promise<void>;
  onDeleteRule: (rule: GateRuleRecord) => Promise<void>;
  onRestoreDefaults: (scope: HarvestScopeRecord) => Promise<void>;
  onReAuditAndEnrichScope?: (
    scope: HarvestScopeRecord,
    options: { skipAlreadyEnriched: boolean },
  ) => void;
}

export function GateRuleEngineView({
  scopes,
  selectedScopeId,
  rules,
  scopeLeadsCount = 0,
  canRun = true,
  isPipelineRunning = false,
  onSelectScope,
  onSaveRule,
  onDeleteRule,
  onRestoreDefaults,
  onReAuditAndEnrichScope,
}: GateRuleEngineViewProps) {
  const scope = scopes.find((s) => s.scopeId === selectedScopeId) || scopes[0] || null;
  const [categoryFilter, setCategoryFilter] = useState<GateRuleCategory | 'ALL'>('ALL');
  const [search, setSearch] = useState('');
  const [rulesChanged, setRulesChanged] = useState(false);

  // Add / Edit form state
  const [editingRuleId, setEditingRuleId] = useState<string>('');
  const [category, setCategory] = useState<GateRuleCategory>('SIGNAL');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [purposeCode, setPurposeCode] = useState('');
  const [billingModel, setBillingModel] = useState('');
  const [sortOrder, setSortOrder] = useState(100);
  const [showForm, setShowForm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [busyRuleId, setBusyRuleId] = useState<string | null>(null);

  useEffect(() => {
    setRulesChanged(false);
  }, [scope?.scopeId]);

  if (!scope) {
    return (
      <div className="bg-white border border-[#E5E7EB] rounded-lg p-8 text-sm text-[#5C6470]">
        No scope selected.
      </div>
    );
  }

  const scopedRules = rules
    .filter((r) => r.scopeId === scope.scopeId && !r.isDeleted)
    .sort((a, b) => a.sortOrder - b.sortOrder);

  const visibleRules = scopedRules.filter((r) => {
    if (categoryFilter !== 'ALL' && r.category !== categoryFilter) return false;
    if (search.trim()) {
      const q = search.toLowerCase();
      const hay = `${r.code} ${r.name} ${r.description} ${r.purposeCode} ${r.billingModel}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const openNewForm = () => {
    setEditingRuleId('');
    setCategory(categoryFilter === 'ALL' ? 'SIGNAL' : categoryFilter);
    setCode('');
    setName('');
    setDescription('');
    setPurposeCode('');
    setBillingModel('');
    setSortOrder(scopedRules.length * 10 + 10);
    setShowForm(true);
  };

  const openEditForm = (rule: GateRuleRecord) => {
    setEditingRuleId(rule.ruleId);
    setCategory(rule.category);
    setCode(rule.code);
    setName(rule.name);
    setDescription(rule.description);
    setPurposeCode(rule.purposeCode);
    setBillingModel(rule.billingModel);
    setSortOrder(rule.sortOrder);
    setShowForm(true);
  };

  const handleSave = async () => {
    if (!code.trim() || !name.trim()) return;
    setSaving(true);
    try {
      await onSaveRule({
        ruleId: editingRuleId || undefined,
        scopeId: scope.scopeId,
        category,
        code: code.trim().toUpperCase(),
        name: name.trim(),
        description: description.trim(),
        purposeCode: purposeCode.trim(),
        billingModel: billingModel.trim(),
        sortOrder,
        enabled: true,
      });
      setShowForm(false);
      setRulesChanged(true);
    } catch {
      // Error toast displayed by parent
    } finally {
      setSaving(false);
    }
  };

  const handleToggleRule = async (rule: GateRuleRecord) => {
    if (busyRuleId) return;
    setBusyRuleId(rule.ruleId);
    try {
      await onSaveRule({ ...rule, enabled: !rule.enabled });
      setRulesChanged(true);
    } catch {
      // Error toast displayed by parent
    } finally {
      setBusyRuleId(null);
    }
  };

  const handleDelete = async (rule: GateRuleRecord) => {
    if (busyRuleId) return;
    setBusyRuleId(rule.ruleId);
    try {
      await onDeleteRule(rule);
      setRulesChanged(true);
    } catch {
      // Error toast displayed by parent
    } finally {
      setBusyRuleId(null);
    }
  };

  const handleRestore = async () => {
    if (restoring) return;
    setRestoring(true);
    try {
      await onRestoreDefaults(scope);
      setRulesChanged(true);
    } catch {
      // Error toast displayed by parent
    } finally {
      setRestoring(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="text-xl sm:text-2xl font-bold text-[#1A1A1A]">Gate Rule Engine</h1>
          <p className="text-xs sm:text-sm text-[#5C6470]">
            Add, edit, toggle, or restore scope-bound ICP segments, Ordered Gates (G1–G7), Exclusions (E1–E15), and Proof Signals (S1–S7).
          </p>
        </div>

        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2 min-w-0 max-w-full lg:justify-end">
          <select
            value={scope.scopeId}
            onChange={(e) => onSelectScope(e.target.value)}
            className="w-full sm:w-56 h-9 px-3 text-xs font-medium bg-white border border-[#E5E7EB] rounded-md text-[#1A1A1A]"
          >
            {scopes.map((s) => (
              <option key={s.scopeId} value={s.scopeId}>
                Scope: {s.name}
              </option>
            ))}
          </select>

          <div className="flex flex-wrap items-center gap-2">
            {canRun && onReAuditAndEnrichScope && scopeLeadsCount > 0 && (
              <button
                type="button"
                onClick={() =>
                  onReAuditAndEnrichScope(scope, { skipAlreadyEnriched: false })
                }
                className={`inline-flex items-center justify-center gap-1.5 h-9 px-3 text-xs font-medium border border-[#5A189A]/30 bg-[#F7F2FC] text-[#5A189A] rounded-md hover:bg-[#EFE6FA] whitespace-nowrap transition-opacity ${
                  isPipelineRunning ? 'opacity-70' : ''
                }`}
                title={
                  isPipelineRunning
                    ? 'Another background job is active — click to view live progress'
                    : 'Re-audit existing leads under current gates and run additional enrichment'
                }
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Re-Audit &amp; Enrich ({scopeLeadsCount})
              </button>
            )}

            <button
              type="button"
              disabled={restoring}
              onClick={handleRestore}
              className="inline-flex items-center justify-center gap-1.5 h-9 px-3 text-xs font-medium border border-[#E5E7EB] bg-white rounded-md hover:bg-[#F5F6F8] disabled:opacity-50 whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              {restoring ? 'Restoring...' : 'Restore Defaults'}
            </button>

            <button
              type="button"
              onClick={openNewForm}
              className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Rule
            </button>
          </div>
        </div>
      </div>

      {/* Criteria-Change Re-Audit & Additional Enrichment Callout */}
      {rulesChanged && canRun && onReAuditAndEnrichScope && scopeLeadsCount > 0 && (
        <div className="bg-[#FAF8FD] border border-[#5A189A]/30 rounded-lg px-4 py-3.5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="space-y-0.5">
            <div className="text-sm font-semibold text-[#1A1A1A] flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#5A189A]" />
              Gates updated — re-evaluate existing leads &amp; run additional enrichment?
            </div>
            <p className="text-xs text-[#5C6470]">
              Apply the updated rules to <span className="font-mono font-semibold text-[#1A1A1A]">{scopeLeadsCount}</span> existing lead
              {scopeLeadsCount === 1 ? '' : 's'} in <strong>{scope.name}</strong> (Stages 3 → 4).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setRulesChanged(false);
                onReAuditAndEnrichScope(scope, { skipAlreadyEnriched: true });
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#5A189A] text-white rounded-md hover:bg-[#431074] transition-opacity ${
                isPipelineRunning ? 'opacity-70' : ''
              }`}
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Enrich Newly Qualified
            </button>
            <button
              type="button"
              onClick={() => {
                setRulesChanged(false);
                onReAuditAndEnrichScope(scope, { skipAlreadyEnriched: false });
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-[#5A189A]/30 bg-white text-[#5A189A] rounded-md hover:bg-[#F7F2FC] transition-opacity ${
                isPipelineRunning ? 'opacity-70' : ''
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              Re-Audit &amp; Re-Enrich All ({scopeLeadsCount})
            </button>
            <button
              type="button"
              onClick={() => setRulesChanged(false)}
              className="px-2 py-1.5 text-xs text-[#5C6470] hover:text-[#1A1A1A]"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Category Filter + Search */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-white border border-[#E5E7EB] rounded-lg overflow-x-auto no-scrollbar">
          {(['ALL', 'ICP', 'GATE', 'EXCLUSION', 'SIGNAL'] as const).map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategoryFilter(cat)}
              className={`px-3 py-2 sm:py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                categoryFilter === cat
                  ? 'bg-[#5A189A] text-white'
                  : 'text-[#5C6470] hover:text-[#1A1A1A]'
              }`}
            >
              {cat === 'ALL' ? `All (${scopedRules.length})` : cat}
            </button>
          ))}
        </div>

        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter rules by code, name, purpose code..."
          className="w-full sm:w-72 px-3 py-2.5 sm:py-1.5 text-sm bg-white border border-[#E5E7EB] rounded-md"
        />
      </div>

      {/* Inline Add / Edit Drawer Panel */}
      {showForm && (
        <div className="bg-white border border-[#5A189A] rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#1A1A1A]">
              {editingRuleId ? 'Edit Qualification Rule' : 'Add Custom Qualification Rule'}
            </h2>
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="text-xs text-[#5C6470] hover:text-[#1A1A1A]"
            >
              Cancel
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as GateRuleCategory)}
              className="px-3 py-2 text-sm border border-[#E5E7EB] rounded-md bg-white"
            >
              <option value="ICP">ICP Segment</option>
              <option value="GATE">Ordered Gate</option>
              <option value="EXCLUSION">Exclusion</option>
              <option value="SIGNAL">Proof Signal</option>
            </select>
            <input
              type="text"
              placeholder="Code (e.g., ICP-04f, E16, S8)"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className="px-3 py-2 text-sm font-mono border border-[#E5E7EB] rounded-md"
            />
            <input
              type="text"
              placeholder="Rule Name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="sm:col-span-2 px-3 py-2 text-sm border border-[#E5E7EB] rounded-md"
            />
          </div>
          <textarea
            rows={2}
            placeholder="Evaluation criteria and threshold description..."
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="w-full px-3 py-2 text-sm border border-[#E5E7EB] rounded-md"
          />
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input
              type="text"
              placeholder="Optional Purpose Code (e.g., P0802)"
              value={purposeCode}
              onChange={(e) => setPurposeCode(e.target.value)}
              className="px-3 py-2 text-sm font-mono border border-[#E5E7EB] rounded-md"
            />
            <input
              type="text"
              placeholder="Optional Billing Model"
              value={billingModel}
              onChange={(e) => setBillingModel(e.target.value)}
              className="px-3 py-2 text-sm border border-[#E5E7EB] rounded-md"
            />
            <input
              type="number"
              placeholder="Sort Order"
              value={sortOrder}
              onChange={(e) => setSortOrder(Number(e.target.value) || 100)}
              className="px-3 py-2 text-sm font-mono border border-[#E5E7EB] rounded-md"
            />
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              disabled={saving}
              onClick={handleSave}
              className="px-4 py-2 text-xs font-medium bg-[#5A189A] text-white rounded-md hover:bg-[#431074]"
            >
              {saving ? 'Saving...' : editingRuleId ? 'Update Rule' : 'Save Rule'}
            </button>
          </div>
        </div>
      )}

      {/* Rules Ledger */}
      <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-hidden">
        {/* Mobile Rule Cards */}
        <div className="md:hidden divide-y divide-[#F0F1F4]">
          {visibleRules.map((rule) => (
            <div key={rule.ruleId} className="p-4 space-y-2.5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs font-mono">
                    <span className="font-semibold text-[#5A189A]">{rule.code}</span>
                    <span className="text-[#8A929E]">·</span>
                    <span className="text-[#5C6470]">{rule.category}</span>
                  </div>
                  <div className="font-semibold text-sm text-[#1A1A1A] mt-0.5">{rule.name}</div>
                </div>
                <button
                  type="button"
                  disabled={busyRuleId === rule.ruleId}
                  onClick={() => handleToggleRule(rule)}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded border shrink-0 disabled:opacity-50 ${
                    rule.enabled
                      ? 'border-[#16A34A]/30 text-[#16A34A] bg-[#16A34A]/5'
                      : 'border-[#E5E7EB] text-[#5C6470] bg-[#F5F6F8]'
                  }`}
                >
                  {rule.enabled ? 'Enabled' : 'Disabled'}
                </button>
              </div>

              <p className="text-xs text-[#5C6470] leading-relaxed">{rule.description}</p>

              <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-[#F5F6F8]">
                <span className="text-[11px] font-mono text-[#5C6470] truncate">
                  {rule.purposeCode || '—'}
                  {rule.billingModel ? ` · ${rule.billingModel}` : ''}
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => openEditForm(rule)}
                    className="min-h-[36px] min-w-[36px] flex items-center justify-center text-[#5C6470] hover:text-[#1A1A1A] rounded"
                    title="Edit Rule"
                  >
                    <Edit3 className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    disabled={busyRuleId === rule.ruleId}
                    onClick={() => handleDelete(rule)}
                    className="min-h-[36px] min-w-[36px] flex items-center justify-center text-[#8A929E] hover:text-[#DC2626] rounded disabled:opacity-50"
                    title="Delete Rule"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>

        {/* Desktop Rules Table */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E5E7EB] bg-[#F9FAFB] text-xs font-medium text-[#5C6470]">
                <th className="py-2.5 px-4">Code</th>
                <th className="py-2.5 px-3">Category</th>
                <th className="py-2.5 px-3">Rule & Criteria</th>
                <th className="py-2.5 px-3">Purpose / Billing</th>
                <th className="py-2.5 px-3">State</th>
                <th className="py-2.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F0F1F4] text-sm">
              {visibleRules.map((rule) => (
                <tr key={rule.ruleId} className="hover:bg-[#F9FAFB]">
                  <td className="py-3 px-4 font-mono font-semibold text-[#5A189A] whitespace-nowrap">
                    {rule.code}
                  </td>
                  <td className="py-3 px-3 text-xs font-mono text-[#5C6470]">{rule.category}</td>
                  <td className="py-3 px-3">
                    <div className="font-medium text-[#1A1A1A]">{rule.name}</div>
                    <div className="text-xs text-[#5C6470]">{rule.description}</div>
                  </td>
                  <td className="py-3 px-3 text-xs font-mono text-[#5C6470]">
                    {rule.purposeCode || '—'}
                    {rule.billingModel ? ` · ${rule.billingModel}` : ''}
                  </td>
                  <td className="py-3 px-3">
                    <button
                      type="button"
                      disabled={busyRuleId === rule.ruleId}
                      onClick={() => handleToggleRule(rule)}
                      className={`px-2.5 py-1 text-xs font-medium rounded border disabled:opacity-50 ${
                        rule.enabled
                          ? 'border-[#16A34A]/30 text-[#16A34A] bg-[#16A34A]/5'
                          : 'border-[#E5E7EB] text-[#5C6470] bg-[#F5F6F8]'
                      }`}
                    >
                      {rule.enabled ? 'Enabled' : 'Disabled'}
                    </button>
                  </td>
                  <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                    <button
                      type="button"
                      onClick={() => openEditForm(rule)}
                      className="p-1 text-[#5C6470] hover:text-[#1A1A1A]"
                      title="Edit Rule"
                    >
                      <Edit3 className="w-4 h-4 inline" />
                    </button>
                    <button
                      type="button"
                      disabled={busyRuleId === rule.ruleId}
                      onClick={() => handleDelete(rule)}
                      className="p-1 text-[#8A929E] hover:text-[#DC2626] disabled:opacity-50"
                      title="Delete Rule"
                    >
                      <Trash2 className="w-4 h-4 inline" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
