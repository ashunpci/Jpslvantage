import { BUILTIN_DISCOVERY_SOURCES } from '../src/shared/catalog.ts';
import type {
  AiEvaluationMode,
  AssistantAction,
  AssistantActionType,
  AssistantChatResponse,
  AssistantChatTurn,
  AssistantScopeContext,
  AssistantTabId,
  GateRuleCategory,
  ModelPolicyConfig,
  ScopeStatus,
  UserType,
} from '../src/shared/types.ts';
import { extractJsonFromModelText, generateWithModelPolicy } from './gemini.ts';
import {
  listEditableWorkspaceFiles,
  readSafeWorkspaceFile,
  resolveSafeWorkspacePath,
  type VerifiedWorkspaceCaller,
} from './workspaceAccess.ts';

const VALID_TABS = new Set<AssistantTabId>([
  'home',
  'console',
  'leads',
  'contacts',
  'scopes',
  'create-scope',
  'scope-detail',
  'sources',
  'mcp-connectors',
  'gate-exceptions',
  'audit-trail',
  'rules',
  'ai-settings',
  'admin-access',
]);

const VALID_ACTION_TYPES = new Set<AssistantActionType>([
  'navigate',
  'switch_scope',
  'update_scope_config',
  'add_rule',
  'toggle_rule',
  'update_rule',
  'add_custom_source',
  'run_pipeline',
  'enrich_pending_leads',
  'export_leads',
  'grant_scope_access',
  'revoke_scope_access',
  'inspect_code_file',
  'edit_code_file',
  'create_code_file',
]);

const VALID_AI_MODES = new Set<AiEvaluationMode>(['lite_hybrid', 'lite_full', 'hydrogen_deep']);
const VALID_SCOPE_STATUS = new Set<ScopeStatus>(['active', 'paused', 'archived']);
const VALID_RULE_CATEGORIES = new Set<GateRuleCategory>(['ICP', 'GATE', 'EXCLUSION', 'SIGNAL']);
const VALID_BUILTIN_SOURCES = new Set<string>(BUILTIN_DISCOVERY_SOURCES.map((s) => s.id));
const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;

const CODE_INTENT_RE =
  /\b(code|file|component|tsx|typescript|css|tailwind|button|ui|layout|refactor|bug|fix|change how|modify|edit file|source code|server|endpoint|api|hook|drawer|navbar|header|sidebar|color|theme|prompt|function|architecture|inspect)\b/i;

function clampText(val: unknown, max: number): string {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, max);
}

function clampInt(val: unknown, min: number, max: number): number | undefined {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return undefined;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function sanitizeUrl(raw: unknown): string {
  const s = clampText(raw, 1000);
  if (!s) return '';
  try {
    const parsed = new URL(s.startsWith('http://') || s.startsWith('https://') ? s : `https://${s}`);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

/**
 * Picks up to 2 most relevant editable files to inspect automatically when a Tech User
 * or Super Admin asks a code-related or app-behavior question.
 */
function pickRelevantFilesForPrompt(message: string, allFiles: string[]): string[] {
  const lower = message.toLowerCase();
  const scored: Array<{ file: string; score: number }> = [];

  for (const file of allFiles) {
    const fileLower = file.toLowerCase();
    const base = fileLower.split('/').pop() || '';
    const stem = base.replace(/\.(tsx|ts|css|json)$/, '');
    let score = 0;

    if (lower.includes(fileLower)) score += 100;
    else if (base.length >= 4 && lower.includes(base)) score += 70;
    else if (stem.length >= 4 && lower.includes(stem)) score += 45;

    // Keyword-to-file hints
    if (/\b(home|dashboard|lifecycle|roi|simulator)\b/.test(lower) && fileLower.includes('homeview')) score += 30;
    if (/\b(admin|access|user type|tech user|business user|super admin|permission)\b/.test(lower) && fileLower.includes('adminaccessview')) score += 30;
    if (/\b(chat|chatbot|assistant|drawer)\b/.test(lower) && fileLower.includes('assistant')) score += 25;
    if (/\b(lead table|leads view|master|filter)\b/.test(lower) && fileLower.includes('leadmasterview')) score += 30;
    if (/\b(scope detail|quality|audit|target audience)\b/.test(lower) && fileLower.includes('scopedetailview')) score += 30;
    if (/\b(export|excel|xlsx)\b/.test(lower) && fileLower.includes('exporter')) score += 30;
    if (/\b(crawl|crawler|scrape)\b/.test(lower) && fileLower.includes('crawler')) score += 30;
    if (/\b(enrich|linkedin|turnover|mca)\b/.test(lower) && fileLower.includes('enricher')) score += 30;
    if (/\b(rule|gate|exclusion|icp)\b/.test(lower) && fileLower.includes('evaluator')) score += 20;
    if (/\b(nav|sidebar|header|tab|top bar|shell)\b/.test(lower) && fileLower === 'src/app.tsx') score += 25;

    if (score > 0) scored.push({ file, score });
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)
    .map((s) => s.file);
}

/**
 * Deterministic sanitizer & server-side RBAC guardrail for assistant-generated actions.
 * Guarantees:
 * - Business Users NEVER receive code/file inspection or modification actions
 * - Tech Users & Super Admins can receive sandbox-verified code actions (always requiring confirmation for writes)
 * - Only Super Admins can grant/revoke user access, and non-super-admin grants ALWAYS have allScopes = false
 * - Only Scope Admins / Super Admins can mutate scope config, rules, or sources
 * - Only Operators / Admins with canRun can trigger pipelines or enrichment
 * - Only users with canDownload can trigger exports
 */
export function normalizeAssistantResponse(
  raw: unknown,
  context: AssistantScopeContext,
): { reply: string; actions: AssistantAction[]; suggestedFollowUps: string[] } {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const reply =
    clampText(obj.reply, 4500) ||
    'I analyzed your request for the current scope. Let me know what you would like to configure or inspect next.';

  const visibleScopeIds = new Set(context.availableScopes.map((s) => s.scopeId));
  const activeScopeId = context.activeScope?.scopeId || '';
  const perms = context.permissions;
  const isSuperAdmin = Boolean(perms.isSuperAdmin || perms.isGlobalAdmin);
  const canEditCode = Boolean(perms.canEditCode && (isSuperAdmin || perms.userType === 'tech'));

  const rawActions = Array.isArray(obj.actions) ? obj.actions : [];
  const actions: AssistantAction[] = [];

  for (let idx = 0; idx < Math.min(rawActions.length, 6); idx++) {
    const item = rawActions[idx];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const type = typeof rec.type === 'string' ? (rec.type.trim() as AssistantActionType) : null;
    if (!type || !VALID_ACTION_TYPES.has(type)) continue;

    const payload =
      rec.payload && typeof rec.payload === 'object'
        ? (rec.payload as Record<string, unknown>)
        : {};
    const label = clampText(rec.label, 80);
    const summary = clampText(rec.summary, 300);
    const id = `act_${Date.now().toString(36)}_${idx}`;

    if (type === 'navigate') {
      const tab = clampText(payload.tab, 40) as AssistantTabId;
      if (!VALID_TABS.has(tab)) continue;
      if ((tab === 'admin-access' || tab === 'ai-settings') && !isSuperAdmin) continue;
      if (tab === 'create-scope' && perms.canCreateScope === false) continue;
      const rawFilters =
        payload.filters && typeof payload.filters === 'object'
          ? (payload.filters as Record<string, unknown>)
          : undefined;
      const filters: Record<string, string> = {};
      if (rawFilters) {
        if (typeof rawFilters.tier === 'string') filters.tier = clampText(rawFilters.tier, 40);
        if (typeof rawFilters.status === 'string') filters.status = clampText(rawFilters.status, 40);
        if (typeof rawFilters.q === 'string') filters.q = clampText(rawFilters.q, 120);
        if (typeof rawFilters.icp === 'string') filters.icp = clampText(rawFilters.icp, 80);
      }
      actions.push({
        id,
        type,
        label: label || `Open ${tab.replace(/-/g, ' ')}`,
        summary: summary || `Navigate to ${tab} view.`,
        requiresConfirmation: false,
        payload: { tab, filters: Object.keys(filters).length > 0 ? filters : undefined },
      });
      continue;
    }

    if (type === 'switch_scope') {
      const scopeId = clampText(payload.scopeId, 128);
      if (!scopeId || !visibleScopeIds.has(scopeId)) continue;
      const targetScope = context.availableScopes.find((s) => s.scopeId === scopeId);
      actions.push({
        id,
        type,
        label: label || `Switch to ${targetScope?.name || scopeId}`,
        summary: summary || `Switch active scope to ${targetScope?.name || scopeId}.`,
        requiresConfirmation: false,
        payload: { scopeId },
      });
      continue;
    }

    if (type === 'update_scope_config') {
      if (!perms.canAdminActiveScope || !activeScopeId) continue;
      const rawPatch =
        payload.patch && typeof payload.patch === 'object'
          ? (payload.patch as Record<string, unknown>)
          : payload;
      const patch: Record<string, unknown> = {};

      if (typeof rawPatch.name === 'string' && rawPatch.name.trim()) {
        patch.name = clampText(rawPatch.name, 160);
      }
      if (typeof rawPatch.description === 'string') {
        patch.description = clampText(rawPatch.description, 1000);
      }
      if (typeof rawPatch.targetDomain === 'string' && rawPatch.targetDomain.trim()) {
        patch.targetDomain = clampText(rawPatch.targetDomain, 240);
      }
      if (typeof rawPatch.entityLabel === 'string' && rawPatch.entityLabel.trim()) {
        patch.entityLabel = clampText(rawPatch.entityLabel, 80);
      }
      if (typeof rawPatch.status === 'string' && VALID_SCOPE_STATUS.has(rawPatch.status as ScopeStatus)) {
        patch.status = rawPatch.status;
      }
      if (typeof rawPatch.aiMode === 'string' && VALID_AI_MODES.has(rawPatch.aiMode as AiEvaluationMode)) {
        patch.aiMode = rawPatch.aiMode;
      }
      if (rawPatch.maxLeadsPerRun !== undefined) {
        const clamped = clampInt(rawPatch.maxLeadsPerRun, 5, 500);
        if (clamped !== undefined) patch.maxLeadsPerRun = clamped;
      }
      if (rawPatch.concurrency !== undefined) {
        const clamped = clampInt(rawPatch.concurrency, 1, 12);
        if (clamped !== undefined) patch.concurrency = clamped;
      }
      if (rawPatch.dailyEmailTarget !== undefined) {
        const clamped = clampInt(rawPatch.dailyEmailTarget, 1, 5000);
        if (clamped !== undefined) patch.dailyEmailTarget = clamped;
      }
      if (typeof rawPatch.autoEnrichTier1And2 === 'boolean') {
        patch.autoEnrichTier1And2 = rawPatch.autoEnrichTier1And2;
      }
      if (typeof rawPatch.enableSearchGrounding === 'boolean') {
        patch.enableSearchGrounding = rawPatch.enableSearchGrounding;
      }
      if (typeof rawPatch.evaluatorPromptContext === 'string') {
        patch.evaluatorPromptContext = clampText(rawPatch.evaluatorPromptContext, 4000);
      }
      if (Array.isArray(rawPatch.targetAudiences)) {
        const audiences = rawPatch.targetAudiences
          .filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
          .map((a) => a.trim().slice(0, 80))
          .slice(0, 12);
        if (audiences.length > 0) patch.targetAudiences = Array.from(new Set(audiences));
      }
      if (Array.isArray(rawPatch.enabledSources)) {
        const sources = rawPatch.enabledSources
          .filter((s): s is string => typeof s === 'string' && VALID_BUILTIN_SOURCES.has(s))
          .slice(0, 30);
        if (sources.length > 0) patch.enabledSources = Array.from(new Set(sources));
      }

      if (Object.keys(patch).length === 0) continue;
      actions.push({
        id,
        type,
        label: label || 'Update scope configuration',
        summary: summary || `Update ${Object.keys(patch).join(', ')} on ${context.activeScope?.name || 'active scope'}.`,
        requiresConfirmation: Boolean(rec.requiresConfirmation),
        payload: { scopeId: activeScopeId, patch },
      });
      continue;
    }

    if (type === 'add_rule') {
      if (!perms.canAdminActiveScope || !activeScopeId) continue;
      const category = clampText(payload.category, 20).toUpperCase() as GateRuleCategory;
      const name = clampText(payload.name, 140);
      const description = clampText(payload.description, 1000);
      if (!VALID_RULE_CATEGORIES.has(category) || !name || !description) continue;
      const rawCode = clampText(payload.code, 40)
        .toUpperCase()
        .replace(/[^A-Z0-9_-]/g, '_');
      const code = rawCode || `${category}_${Date.now().toString(36).slice(-4).toUpperCase()}`;
      actions.push({
        id,
        type,
        label: label || `Add ${category} rule: ${name}`,
        summary: summary || description.slice(0, 200),
        requiresConfirmation: Boolean(rec.requiresConfirmation),
        payload: {
          scopeId: activeScopeId,
          category,
          code,
          name,
          description,
          purposeCode: clampText(payload.purposeCode, 40),
          billingModel: clampText(payload.billingModel, 80),
        },
      });
      continue;
    }

    if (type === 'toggle_rule') {
      if (!perms.canAdminActiveScope || !activeScopeId) continue;
      const ruleId = clampText(payload.ruleId, 128);
      const code = clampText(payload.code, 40);
      const matched = context.activeRules.find(
        (r) => (ruleId && r.ruleId === ruleId) || (code && r.code.toLowerCase() === code.toLowerCase()),
      );
      if (!matched) continue;
      const enabled = typeof payload.enabled === 'boolean' ? payload.enabled : !matched.enabled;
      actions.push({
        id,
        type,
        label: label || `${enabled ? 'Enable' : 'Disable'} rule ${matched.code}`,
        summary: summary || `${enabled ? 'Enable' : 'Disable'} "${matched.name}" in this scope.`,
        requiresConfirmation: Boolean(rec.requiresConfirmation),
        payload: { ruleId: matched.ruleId, code: matched.code, enabled },
      });
      continue;
    }

    if (type === 'update_rule') {
      if (!perms.canAdminActiveScope || !activeScopeId) continue;
      const ruleId = clampText(payload.ruleId, 128);
      const code = clampText(payload.code, 40);
      const matched = context.activeRules.find(
        (r) => (ruleId && r.ruleId === ruleId) || (code && r.code.toLowerCase() === code.toLowerCase()),
      );
      if (!matched) continue;
      const updates: Record<string, unknown> = {};
      if (typeof payload.name === 'string' && payload.name.trim()) updates.name = clampText(payload.name, 140);
      if (typeof payload.description === 'string' && payload.description.trim()) {
        updates.description = clampText(payload.description, 1000);
      }
      if (typeof payload.enabled === 'boolean') updates.enabled = payload.enabled;
      if (Object.keys(updates).length === 0) continue;
      actions.push({
        id,
        type,
        label: label || `Update rule ${matched.code}`,
        summary: summary || `Modify "${matched.name}" on this scope.`,
        requiresConfirmation: Boolean(rec.requiresConfirmation),
        payload: { ruleId: matched.ruleId, code: matched.code, updates },
      });
      continue;
    }

    if (type === 'add_custom_source') {
      if (!perms.canAdminActiveScope || !activeScopeId) continue;
      const name = clampText(payload.name, 120);
      const sourceType = payload.sourceType === 'manual_list' ? 'manual_list' : 'directory_url';
      const url = sourceType === 'directory_url' ? sanitizeUrl(payload.url) : '';
      const rawDomains = Array.isArray(payload.manualDomains)
        ? payload.manualDomains
            .filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
            .map((d) => d.trim().slice(0, 120))
            .slice(0, 50)
        : [];
      if (!name) continue;
      if (sourceType === 'directory_url' && !url) continue;
      if (sourceType === 'manual_list' && rawDomains.length === 0) continue;
      actions.push({
        id,
        type,
        label: label || `Add source: ${name}`,
        summary:
          summary ||
          (sourceType === 'directory_url'
            ? `Add directory URL source ${url}`
            : `Add manual domain list (${rawDomains.length} domains)`),
        requiresConfirmation: Boolean(rec.requiresConfirmation),
        payload: {
          scopeId: activeScopeId,
          name,
          sourceType,
          url,
          manualDomains: rawDomains,
          notes: clampText(payload.notes, 300),
        },
      });
      continue;
    }

    if (type === 'run_pipeline') {
      if (!perms.canRun || !activeScopeId) continue;
      const manualDomains = Array.isArray(payload.manualDomains)
        ? payload.manualDomains
            .filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
            .map((d) => d.trim().slice(0, 120))
            .slice(0, 25)
        : [];
      const mode = manualDomains.length > 0 ? 'manual_domains' : 'daily_batch';
      actions.push({
        id,
        type,
        label: label || (mode === 'manual_domains' ? `Run batch on ${manualDomains.length} domains` : 'Run daily lead discovery batch'),
        summary:
          summary ||
          (mode === 'manual_domains'
            ? `Harvest & qualify ${manualDomains.join(', ')} in ${context.activeScope?.name || 'this scope'}.`
            : `Launch a live discovery & qualification run in ${context.activeScope?.name || 'this scope'}.`),
        requiresConfirmation: true,
        payload: { scopeId: activeScopeId, mode, manualDomains },
      });
      continue;
    }

    if (type === 'enrich_pending_leads') {
      if (!perms.canRun || !activeScopeId) continue;
      actions.push({
        id,
        type,
        label: label || 'Enrich qualified leads',
        summary:
          summary ||
          `Run contact, registry & LinkedIn enrichment for qualified leads pending enrichment in ${context.activeScope?.name || 'this scope'}.`,
        requiresConfirmation: true,
        payload: { scopeId: activeScopeId },
      });
      continue;
    }

    if (type === 'export_leads') {
      if (!perms.canDownload || !activeScopeId) continue;
      actions.push({
        id,
        type,
        label: label || 'Download scope Excel report',
        summary: summary || `Export leads & contacts workbook for ${context.activeScope?.name || 'this scope'}.`,
        requiresConfirmation: false,
        payload: { scopeId: activeScopeId },
      });
      continue;
    }

    if (type === 'grant_scope_access') {
      // Strictly Super Admin ONLY
      if (!isSuperAdmin) continue;
      const email = clampText(payload.email, 254).toLowerCase();
      if (!EMAIL_RE.test(email)) continue;

      const rawRole = clampText(payload.role, 30).toLowerCase();
      const rawUserType = clampText(payload.userType, 30).toLowerCase();
      const isSuperAdminTarget =
        rawUserType === 'super_admin' ||
        rawRole === 'super_admin' ||
        rawRole === 'global_admin' ||
        (rawRole === 'admin' && payload.allScopes === true);
      const isScopeAdminTarget =
        !isSuperAdminTarget && (rawRole === 'scope_admin' || rawRole === 'admin');
      const role: 'viewer' | 'operator' | 'admin' =
        isSuperAdminTarget || isScopeAdminTarget
          ? 'admin'
          : rawRole === 'operator'
            ? 'operator'
            : 'viewer';

      const rawAllowedTypes = Array.isArray(payload.allowedUserTypes)
        ? payload.allowedUserTypes
            .map((t) => (typeof t === 'string' ? t.trim().toLowerCase() : ''))
            .filter((t): t is UserType => t === 'business' || t === 'tech')
        : [];
      const allowedUserTypes: UserType[] = isSuperAdminTarget
        ? ['super_admin', 'tech', 'business']
        : rawAllowedTypes.length > 0
          ? Array.from(new Set(rawAllowedTypes))
          : rawUserType === 'tech' || rawRole === 'tech'
            ? ['tech', 'business']
            : ['business'];

      const userType: UserType = isSuperAdminTarget
        ? 'super_admin'
        : allowedUserTypes.includes('tech')
          ? 'tech'
          : 'business';

      // CRITICAL RBAC INVARIANT: ONLY Super Admin can ever have allScopes: true
      const allScopes = isSuperAdminTarget;

      const requestedScopeIds = Array.isArray(payload.scopeIds)
        ? payload.scopeIds
            .filter((s): s is string => typeof s === 'string' && visibleScopeIds.has(s))
        : [];
      const fallbackScopeIds = activeScopeId ? [activeScopeId] : [];
      const allowedScopeIds = allScopes
        ? []
        : Array.from(new Set(requestedScopeIds.length > 0 ? requestedScopeIds : fallbackScopeIds));

      if (!allScopes && allowedScopeIds.length === 0) continue;

      const canRun = role === 'admin' ? true : role === 'operator' ? true : Boolean(payload.canRun);
      const canDownload =
        role === 'admin'
          ? true
          : payload.canDownload !== undefined
            ? Boolean(payload.canDownload)
            : role === 'operator';
      const canView = true;

      const scopeNames = allowedScopeIds
        .map((sid) => context.availableScopes.find((s) => s.scopeId === sid)?.name || sid)
        .join(', ');
      const personaLabel = isSuperAdminTarget
        ? 'Super Admin (All 3 Roles)'
        : allowedUserTypes.includes('tech') && allowedUserTypes.includes('business')
          ? 'Tech + Business User'
          : userType === 'tech'
            ? 'Tech User'
            : 'Business User';
      const roleDisplay = isSuperAdminTarget
        ? 'Super Admin (All Scopes + Code)'
        : `${personaLabel} (${
            isScopeAdminTarget ? 'Scope Admin' : role === 'operator' ? 'Operator' : 'Viewer'
          })`;

      actions.push({
        id,
        type,
        label: label || `Grant ${roleDisplay} to ${email}`,
        summary:
          summary ||
          (allScopes
            ? `Enable Super Admin access (all scopes + switchable across Super Admin, Tech, Business) for ${email}.`
            : `Enable ${roleDisplay} access for ${email} on scope(s): ${scopeNames}.`),
        requiresConfirmation: true,
        payload: {
          email,
          displayName: clampText(payload.displayName, 120),
          role,
          userType,
          allowedUserTypes,
          allScopes,
          allowedScopeIds,
          canView,
          canRun,
          canDownload,
          notes: clampText(payload.notes, 400),
          mergeExistingScopes: payload.mergeExistingScopes !== false,
        },
      });
      continue;
    }

    if (type === 'revoke_scope_access') {
      // Strictly Super Admin ONLY
      if (!isSuperAdmin) continue;
      const email = clampText(payload.email, 254).toLowerCase();
      if (!EMAIL_RE.test(email)) continue;
      const scopeId = clampText(payload.scopeId, 128);
      const revokeAll = Boolean(payload.revokeAll) || !scopeId;
      if (!revokeAll && !visibleScopeIds.has(scopeId)) continue;
      const scopeName = scopeId
        ? context.availableScopes.find((s) => s.scopeId === scopeId)?.name || scopeId
        : '';
      actions.push({
        id,
        type,
        label: label || (revokeAll ? `Revoke all access for ${email}` : `Remove ${email} from ${scopeName}`),
        summary:
          summary ||
          (revokeAll
            ? `Revoke workspace access completely for ${email}.`
            : `Remove ${email}'s access to scope "${scopeName}".`),
        requiresConfirmation: true,
        payload: {
          email,
          scopeId: revokeAll ? '' : scopeId,
          revokeAll,
        },
      });
      continue;
    }

    // --- CODE & FILE ACTIONS (Strictly Tech User or Super Admin ONLY) ---
    if (type === 'inspect_code_file') {
      if (!canEditCode) continue;
      const filePath = clampText(payload.filePath, 240);
      const check = resolveSafeWorkspacePath(filePath, { allowCreate: false });
      if (!check.ok) continue;
      actions.push({
        id,
        type,
        label: label || `Inspect ${check.relativePath}`,
        summary: summary || `Read and inspect source code in ${check.relativePath}.`,
        requiresConfirmation: false,
        payload: { filePath: check.relativePath },
      });
      continue;
    }

    if (type === 'edit_code_file') {
      if (!canEditCode) continue;
      const filePath = clampText(payload.filePath, 240);
      const check = resolveSafeWorkspacePath(filePath, { allowCreate: false });
      if (!check.ok) continue;
      const findText = typeof payload.findText === 'string' ? payload.findText.slice(0, 12000) : '';
      const replaceText = typeof payload.replaceText === 'string' ? payload.replaceText.slice(0, 12000) : '';
      if (!findText || findText === replaceText) continue;
      actions.push({
        id,
        type,
        label: label || `Edit ${check.relativePath}`,
        summary: summary || `Apply targeted code change to ${check.relativePath}.`,
        requiresConfirmation: true,
        payload: {
          filePath: check.relativePath,
          findText,
          replaceText,
        },
      });
      continue;
    }

    if (type === 'create_code_file') {
      if (!canEditCode) continue;
      const filePath = clampText(payload.filePath, 240);
      const check = resolveSafeWorkspacePath(filePath, { allowCreate: true });
      if (!check.ok) continue;
      const fullContent =
        typeof payload.fullContent === 'string' ? payload.fullContent.slice(0, 60000) : '';
      if (!fullContent.trim()) continue;
      actions.push({
        id,
        type,
        label: label || `Create ${check.relativePath}`,
        summary: summary || `Create new application file ${check.relativePath}.`,
        requiresConfirmation: true,
        payload: {
          filePath: check.relativePath,
          fullContent,
        },
      });
    }
  }

  const suggestedFollowUps = Array.isArray(obj.suggestedFollowUps)
    ? obj.suggestedFollowUps
        .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        .map((s) => s.trim().slice(0, 90))
        .slice(0, 3)
    : [];

  return { reply, actions, suggestedFollowUps };
}

function buildSystemPrompt(
  context: AssistantScopeContext,
  codeContext: {
    fileList: string[];
    inspectedFiles: Array<{ filePath: string; content: string }>;
  } | null,
): string {
  const perms = context.permissions;
  const activeScope = context.activeScope;
  const isSuperAdmin = Boolean(perms.isSuperAdmin || perms.isGlobalAdmin);
  const canEditCode = Boolean(perms.canEditCode && (isSuperAdmin || perms.userType === 'tech'));

  const allowedActionDocs: string[] = [
    '- navigate: { tab: "home"|"console"|"leads"|"contacts"|"scopes"' +
      (perms.canCreateScope !== false ? '|"create-scope"' : '') +
      '|"scope-detail"|"sources"|"mcp-connectors"|"gate-exceptions"|"audit-trail"|"rules"' +
      (isSuperAdmin ? '|"ai-settings"|"admin-access"' : '') +
      ', filters?: { tier?: string, status?: string, q?: string, icp?: string } }',
    '- switch_scope: { scopeId: "<one of availableScopes.scopeId>" }',
  ];

  if (perms.canAdminActiveScope && activeScope) {
    allowedActionDocs.push(
      '- update_scope_config: { patch: { name?, description?, targetDomain?, entityLabel?, status? ("active"|"paused"|"archived"), maxLeadsPerRun? (5..500), concurrency? (1..12), dailyEmailTarget? (1..5000), aiMode? ("lite_hybrid"|"lite_full"|"hydrogen_deep"), autoEnrichTier1And2? (boolean), enableSearchGrounding? (boolean), targetAudiences? (string[]), enabledSources? (string[] from builtInSourceIds), evaluatorPromptContext? (string) } }',
      '- add_rule: { category: "ICP"|"GATE"|"EXCLUSION"|"SIGNAL", code: "UPPER_SNAKE_CODE", name: string, description: string, purposeCode?: string, billingModel?: string }',
      '- toggle_rule: { ruleId?: string, code?: string, enabled: boolean }',
      '- update_rule: { ruleId?: string, code?: string, name?: string, description?: string, enabled?: boolean }',
      '- add_custom_source: { name: string, sourceType: "directory_url"|"manual_list", url?: "https://...", manualDomains?: string[], notes?: string }',
    );
  }

  if (perms.canRun && activeScope) {
    allowedActionDocs.push(
      '- run_pipeline: { manualDomains?: string[] } (launches discovery & qualification batch on the active scope)',
      '- enrich_pending_leads: {} (enriches qualified leads pending enrichment on the active scope)',
    );
  }

  if (perms.canDownload && activeScope) {
    allowedActionDocs.push('- export_leads: {} (downloads Excel report for active scope)');
  }

  if (isSuperAdmin) {
    allowedActionDocs.push(
      '- grant_scope_access: { email: string, displayName?: string, userType: "business"|"tech"|"super_admin", allowedUserTypes?: ("business"|"tech"|"super_admin")[], role: "viewer"|"operator"|"scope_admin"|"super_admin", scopeIds?: string[], canDownload?: boolean, notes?: string, mergeExistingScopes?: boolean } — IMPORTANT: Email ID is the primary key; updating a user logically supersedes conflicting prior rights. Only "super_admin" gets All Scopes rights (and can switch across all 3 roles). Use allowedUserTypes (e.g. ["tech","business"], ["tech"], or ["business"]) to control which roles a teammate can switch between.',
      '- revoke_scope_access: { email: string, scopeId?: string, revokeAll?: boolean }',
    );
  }

  if (canEditCode) {
    allowedActionDocs.push(
      '- inspect_code_file: { filePath: "src/... or server/..." } (reads and displays a project source file)',
      '- edit_code_file: { filePath: "src/... or server/...", findText: "<EXACT verbatim substring from inspected file>", replaceText: "<replacement code>" } — ONLY emit edit_code_file when you have the exact verbatim findText from INSPECTED FILES below. Always requires user confirmation.',
      '- create_code_file: { filePath: "src/... or server/...", fullContent: "<complete valid TypeScript/TSX/CSS file content>" } — Always requires user confirmation.',
    );
  }

  const personaDescription = isSuperAdmin
    ? 'SUPER ADMIN — Full authority across ALL scopes, email-keyed team access management (creating Tech Users, Business Users, and Super Admins), AND full code/file inspection & application editing directly from chat.'
    : perms.userType === 'tech'
      ? 'TECH USER — Technical builder persona. Can inspect workspace code files, provide code/architecture suggestions, propose & apply safe file edits inside src/ and server/ to change how the app works, create & run their own new scopes, and work within their assigned scope(s). Cannot grant/revoke team access or access unassigned scopes.'
      : 'BUSINESS USER — Operational persona restricted strictly to currently live application features. Can work inside their assigned scope(s) AND create and run their own new target scopes (via Create Scope). CANNOT view source files, cannot modify code/files, and cannot manage team access.';

  const contextSnapshot = {
    activeTab: context.activeTab,
    user: {
      email: perms.email,
      userType: perms.userType,
      roleLabel: perms.roleLabel,
      isSuperAdmin,
      canEditCode,
      canCreateScope: perms.canCreateScope !== false,
      canAdminActiveScope: perms.canAdminActiveScope,
      canRun: perms.canRun,
      canDownload: perms.canDownload,
      allScopes: perms.allScopes,
    },
    activeScope,
    availableScopes: context.availableScopes,
    activeRules: context.activeRules.slice(0, 35),
    customSources: context.customSources.slice(0, 25),
    builtInSourceIds: context.builtInSourceIds,
    metrics: context.metrics,
    ...(isSuperAdmin && context.teamGrants
      ? { teamGrants: context.teamGrants.slice(0, 40) }
      : {}),
  };

  const codeSection =
    canEditCode && codeContext
      ? `\nWORKSPACE EDITABLE FILES (Tech User / Super Admin ONLY):\n${codeContext.fileList.join(', ')}\n` +
        (codeContext.inspectedFiles.length > 0
          ? `\nINSPECTED FILE CONTENTS:\n${codeContext.inspectedFiles
              .map((f) => `--- FILE: ${f.filePath} ---\n${f.content}\n--- END FILE ---`)
              .join('\n\n')}`
          : '\n(No file auto-loaded yet — emit inspect_code_file if you need to read a specific file before proposing an exact edit_code_file patch.)')
      : '';

  return `You are Vantage, the built-in AI assistant for Jio Vantage, an enterprise lead harvesting and qualification workspace.

CURRENT USER PERSONA & STRICT ACCESS POLICY:
${personaDescription}

RULES:
1. Respect the user's persona strictly:
   - BUSINESS USER: Help them operate live app features in their assigned scope(s) AND create/run their own new scopes (navigate to "create-scope", manage leads/contacts, run batches, export, configure scopes they own or admin). If they ask to edit code, change files, add new code features, or inspect source code, politely explain that they have Business User access (live features only) and that code/app changes require Tech User or Super Admin access. Return actions: [].
   - TECH USER: Help with code-level suggestions, architecture explanations, inspecting files, and proposing targeted edit_code_file / create_code_file changes inside src/ and server/ — plus creating/operating their own and assigned scope(s). If they ask to manage team users or access unassigned scopes, explain that requires Super Admin access.
   - SUPER ADMIN: Can do EVERYTHING directly through Vantage — manage all scopes, create/update Tech Users, Business Users, and Super Admins (email-keyed with logical superseding of conflicting rights), run pipelines, change configs, AND inspect/edit application code files!
2. When proposing edit_code_file, copy findText VERBATIM from INSPECTED FILE CONTENTS so the replacement matches cleanly. If the needed file is not in INSPECTED FILE CONTENTS yet, emit inspect_code_file first instead of guessing code!
3. When a Super Admin asks to create or update a user, Email ID is the primary key and new rights logically supersede conflicting prior rights. Set userType accurately ("tech" for tech/developer users who can change code/files, "business" for standard app users, or "super_admin" only if explicitly requested as Super Admin / All Scopes).
4. Be concise, plain-English, and grounded in live workspace state. Never invent leads, counts, scopes, or file contents.

ALLOWED ACTIONS FOR THIS USER:
${allowedActionDocs.join('\n')}

LIVE WORKSPACE CONTEXT (JSON):
${JSON.stringify(contextSnapshot)}
${codeSection}

RESPONSE FORMAT (RETURN VALID JSON ONLY — NO MARKDOWN FENCES):
{
  "reply": "Clear, helpful 1-5 sentence response (use short bullet points with - if summarizing multiple items).",
  "actions": [
    {
      "type": "<one of allowed action types>",
      "label": "Short button/card title (3-6 words)",
      "summary": "One concise sentence describing exact change or target",
      "requiresConfirmation": false,
      "payload": { ... }
    }
  ],
  "suggestedFollowUps": ["Short follow-up prompt 1", "Short follow-up prompt 2"]
}`;
}

export async function runScopeAssistantChat(params: {
  message: string;
  history?: AssistantChatTurn[];
  context: AssistantScopeContext;
  verifiedCaller?: VerifiedWorkspaceCaller;
  modelPolicy?: Partial<ModelPolicyConfig>;
  fallbackApiKey?: string;
}): Promise<AssistantChatResponse> {
  const userMessage = clampText(params.message, 2500);

  // Server-authoritative persona resolution: NEVER trust client claims for code-edit or super-admin rights
  const verified = params.verifiedCaller;
  const effectiveUserType: UserType = verified?.authenticated ? verified.userType : 'business';
  const effectiveIsSuperAdmin = Boolean(verified?.authenticated && verified.isSuperAdmin);
  const effectiveCanEditCode = Boolean(verified?.authenticated && verified.canEditCode);

  const hardenedContext: AssistantScopeContext = {
    ...params.context,
    permissions: {
      ...params.context.permissions,
      email: verified?.authenticated ? verified.email : params.context.permissions.email,
      userType: effectiveUserType,
      availableUserTypes: verified?.authenticated ? verified.availableUserTypes : ['business'],
      isSuperAdmin: effectiveIsSuperAdmin,
      isGlobalAdmin: effectiveIsSuperAdmin,
      canEditCode: effectiveCanEditCode,
      allScopes: effectiveIsSuperAdmin,
    },
    ...(effectiveIsSuperAdmin ? {} : { teamGrants: undefined }),
  };

  let codeContext: {
    fileList: string[];
    inspectedFiles: Array<{ filePath: string; content: string }>;
  } | null = null;
  const inspectedFilePaths: string[] = [];

  if (effectiveCanEditCode) {
    const fileList = await listEditableWorkspaceFiles();
    const inspectedFiles: Array<{ filePath: string; content: string }> = [];
    const recentCombined = [
      userMessage,
      ...(Array.isArray(params.history) ? params.history.slice(-2).map((h) => h.content) : []),
    ].join('\n');

    if (CODE_INTENT_RE.test(recentCombined) || /src\/|server\/|\.tsx?|\.css/i.test(recentCombined)) {
      const candidates = pickRelevantFilesForPrompt(recentCombined, fileList);
      for (const file of candidates) {
        const read = await readSafeWorkspaceFile(file, 10000);
        if (read.ok) {
          inspectedFiles.push({ filePath: read.filePath, content: read.content });
          inspectedFilePaths.push(read.filePath);
        }
      }
    }

    codeContext = { fileList, inspectedFiles };
  }

  const recentHistory = Array.isArray(params.history)
    ? params.history
        .filter(
          (h): h is AssistantChatTurn =>
            !!h && (h.role === 'user' || h.role === 'assistant') && typeof h.content === 'string',
        )
        .slice(-8)
    : [];

  const transcript = recentHistory
    .map((turn) => `${turn.role === 'user' ? 'User' : 'Vantage'}: ${turn.content.slice(0, 900)}`)
    .join('\n');

  const prompt = [
    buildSystemPrompt(hardenedContext, codeContext),
    transcript ? `\nRECENT CONVERSATION:\n${transcript}` : '',
    `\nCURRENT USER MESSAGE:\n${userMessage}\n\nReturn ONLY the JSON object matching the response format.`,
  ]
    .filter(Boolean)
    .join('\n');

  const result = await generateWithModelPolicy({
    prompt,
    aiMode: 'hydrogen_deep',
    expectJson: true,
    modelPolicy: params.modelPolicy,
    fallbackApiKey: params.fallbackApiKey,
  });

  const parsed = extractJsonFromModelText<Record<string, unknown>>(result.text);
  const normalized = normalizeAssistantResponse(
    parsed || { reply: result.text || 'I could not parse a structured action, please rephrase your request.' },
    hardenedContext,
  );

  return {
    reply: normalized.reply,
    actions: normalized.actions,
    suggestedFollowUps: normalized.suggestedFollowUps,
    activeModel: result.modelMeta.activeModel,
    usedFallback: result.modelMeta.usedFallback,
    notice: result.modelMeta.keyStatusNotice || undefined,
    verifiedUserType: effectiveUserType,
    inspectedFiles: inspectedFilePaths.length > 0 ? inspectedFilePaths : undefined,
  };
}
