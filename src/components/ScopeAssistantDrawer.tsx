import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Bot,
  Briefcase,
  Check,
  CheckCircle2,
  Code2,
  Compass,
  Crown,
  Download,
  FileCode2,
  FilePlus2,
  Layers,
  Loader2,
  MessageSquare,
  Play,
  RotateCcw,
  Send,
  Settings2,
  Sparkles,
  Undo2,
  UserPlus,
  X,
} from 'lucide-react';
import type {
  AssistantAction,
  AssistantChatResponse,
  AssistantChatTurn,
  AssistantScopeContext,
  ModelPolicyConfig,
  UserType,
} from '../shared/types';
import { apiFetchJson } from '../lib/safeJson';

export interface ActionExecutionResult {
  ok: boolean;
  message: string;
  codePreview?: string;
  filePath?: string;
  previousContent?: string;
}

interface ActionState {
  status: 'pending' | 'running' | 'applied' | 'reverted' | 'error';
  message?: string;
  codePreview?: string;
  filePath?: string;
  previousContent?: string;
}

interface ChatMessageItem {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  actions?: AssistantAction[];
  suggestedFollowUps?: string[];
  inspectedFiles?: string[];
  createdAt: number;
  error?: boolean;
}

interface ScopeAssistantDrawerProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  context: AssistantScopeContext;
  availableUserTypes?: UserType[];
  onSwitchUserType?: (nextType: UserType) => void;
  modelPolicy?: Partial<ModelPolicyConfig>;
  onGetAuthToken: () => Promise<string | null>;
  onExecuteAction: (action: AssistantAction) => Promise<ActionExecutionResult>;
  onRevertCodeFile?: (filePath: string, previousContent: string) => Promise<ActionExecutionResult>;
}

const HIGH_IMPACT_ACTIONS = new Set<AssistantAction['type']>([
  'run_pipeline',
  'enrich_pending_leads',
  'grant_scope_access',
  'revoke_scope_access',
  'edit_code_file',
  'create_code_file',
]);

function getActionIcon(type: AssistantAction['type']) {
  switch (type) {
    case 'navigate':
      return <Compass className="w-3.5 h-3.5 text-[#5A189A] shrink-0" />;
    case 'switch_scope':
      return <Layers className="w-3.5 h-3.5 text-[#5A189A] shrink-0" />;
    case 'update_scope_config':
    case 'add_rule':
    case 'toggle_rule':
    case 'update_rule':
    case 'add_custom_source':
      return <Settings2 className="w-3.5 h-3.5 text-[#5A189A] shrink-0" />;
    case 'run_pipeline':
    case 'enrich_pending_leads':
      return <Play className="w-3.5 h-3.5 text-emerald-700 shrink-0" />;
    case 'export_leads':
      return <Download className="w-3.5 h-3.5 text-sky-700 shrink-0" />;
    case 'grant_scope_access':
    case 'revoke_scope_access':
      return <UserPlus className="w-3.5 h-3.5 text-amber-700 shrink-0" />;
    case 'inspect_code_file':
      return <FileCode2 className="w-3.5 h-3.5 text-indigo-700 shrink-0" />;
    case 'edit_code_file':
      return <Code2 className="w-3.5 h-3.5 text-indigo-700 shrink-0" />;
    case 'create_code_file':
      return <FilePlus2 className="w-3.5 h-3.5 text-indigo-700 shrink-0" />;
  }
}

export const ScopeAssistantDrawer: React.FC<ScopeAssistantDrawerProps> = ({
  isOpen,
  onOpenChange,
  context,
  availableUserTypes,
  onSwitchUserType,
  modelPolicy,
  onGetAuthToken,
  onExecuteAction,
  onRevertCodeFile,
}) => {
  const scopeKey = context.activeScope?.scopeId || '__workspace__';
  const [threadsByScope, setThreadsByScope] = useState<Record<string, ChatMessageItem[]>>({});
  const [actionStates, setActionStates] = useState<Record<string, ActionState>>({});
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [autoApplyConfig, setAutoApplyConfig] = useState(true);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const messages = threadsByScope[scopeKey] || [];
  const perms = context.permissions;
  const activeScope = context.activeScope;
  const isSuperAdmin = Boolean(perms.isSuperAdmin || perms.isGlobalAdmin);
  const isTechUser = !isSuperAdmin && perms.userType === 'tech';

  const quickPrompts = useMemo(() => {
    const prompts: string[] = [];
    if (isSuperAdmin) {
      if (activeScope) {
        prompts.push(`Summarize "${activeScope.name}" config, rules, and lead pipeline`);
        prompts.push(
          `Create a Tech User dev@company.com with Operator access on "${activeScope.name}"`,
        );
      }
      prompts.push('Inspect src/components/HomeView.tsx and suggest UI or code improvements');
      prompts.push('Update daily email target to 100 and max leads per run to 150');
    } else if (isTechUser) {
      prompts.push('Inspect src/components/HomeView.tsx and explain how this screen works');
      prompts.push('Suggest code improvements to make lead filtering faster in LeadMasterView.tsx');
      if (activeScope) {
        prompts.push(`Summarize "${activeScope.name}" config and current lead metrics`);
      }
      if (perms.canRun && activeScope) {
        prompts.push('Run a daily lead discovery batch for this scope');
      }
    } else {
      // Business User — live app features + own created scopes
      if (activeScope) {
        prompts.push(`Summarize "${activeScope.name}" lead status, gates, and sources`);
      }
      if (perms.canCreateScope !== false) {
        prompts.push('Open Create Scope to add a new target scope');
      }
      if (perms.canAdminActiveScope && activeScope) {
        prompts.push('Update daily email target to 100 on this scope');
      }
      if (perms.canRun && activeScope) {
        prompts.push('Run a daily lead discovery batch for this scope');
      }
      if (perms.canDownload && activeScope) {
        prompts.push('Export this scope leads report to Excel');
      }
      if (context.availableScopes.length > 1) {
        prompts.push('Which scopes are assigned to me?');
      }
    }
    return prompts.slice(0, 4);
  }, [activeScope, perms, isSuperAdmin, isTechUser, context.availableScopes.length]);

  useEffect(() => {
    if (isOpen) {
      setTimeout(() => {
        scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
        inputRef.current?.focus();
      }, 60);
    }
  }, [isOpen, messages.length, scopeKey]);

  const executeSingleAction = async (action: AssistantAction) => {
    setActionStates((prev) => ({
      ...prev,
      [action.id]: { status: 'running' },
    }));
    try {
      const res = await onExecuteAction(action);
      setActionStates((prev) => ({
        ...prev,
        [action.id]: {
          status: res.ok ? 'applied' : 'error',
          message: res.message,
          codePreview: res.codePreview,
          filePath: res.filePath,
          previousContent: res.previousContent,
        },
      }));
    } catch (err) {
      setActionStates((prev) => ({
        ...prev,
        [action.id]: {
          status: 'error',
          message: err instanceof Error ? err.message : 'Action failed.',
        },
      }));
    }
  };

  const handleRevertAction = async (actionId: string) => {
    const st = actionStates[actionId];
    if (!st || !st.filePath || st.previousContent === undefined || !onRevertCodeFile) return;
    setActionStates((prev) => ({
      ...prev,
      [actionId]: { ...prev[actionId], status: 'running' },
    }));
    try {
      const res = await onRevertCodeFile(st.filePath, st.previousContent);
      setActionStates((prev) => ({
        ...prev,
        [actionId]: {
          status: res.ok ? 'reverted' : 'error',
          message: res.message,
          filePath: st.filePath,
        },
      }));
    } catch (err) {
      setActionStates((prev) => ({
        ...prev,
        [actionId]: {
          ...prev[actionId],
          status: 'error',
          message: err instanceof Error ? err.message : 'Could not revert file.',
        },
      }));
    }
  };

  const handleSend = async (rawPrompt?: string) => {
    const text = (rawPrompt ?? input).trim();
    if (!text || sending) return;

    const userMsg: ChatMessageItem = {
      id: `u_${Date.now().toString(36)}`,
      role: 'user',
      content: text,
      createdAt: Date.now(),
    };

    const currentThread = threadsByScope[scopeKey] || [];
    const history: AssistantChatTurn[] = currentThread.slice(-8).map((m) => ({
      role: m.role,
      content: m.content,
    }));

    setThreadsByScope((prev) => ({
      ...prev,
      [scopeKey]: [...(prev[scopeKey] || []), userMsg],
    }));
    if (!rawPrompt) setInput('');
    setSending(true);

    try {
      const idToken = await onGetAuthToken();
      const extraHeaders: Record<string, string> = {
        'X-Active-Persona': context.permissions.userType,
      };
      if (idToken) {
        extraHeaders.Authorization = `Bearer ${idToken}`;
      }

      const data = await apiFetchJson<AssistantChatResponse>('/api/assistant/chat', {
        method: 'POST',
        modelPolicy,
        extraHeaders,
        body: {
          message: text,
          history,
          context,
          activeUserType: context.permissions.userType,
          modelPolicy,
        },
      });

      const assistantMsg: ChatMessageItem = {
        id: `a_${Date.now().toString(36)}`,
        role: 'assistant',
        content: data.reply,
        actions: data.actions || [],
        suggestedFollowUps: data.suggestedFollowUps || [],
        inspectedFiles: data.inspectedFiles,
        createdAt: Date.now(),
      };

      setThreadsByScope((prev) => ({
        ...prev,
        [scopeKey]: [...(prev[scopeKey] || []), assistantMsg],
      }));

      const incomingActions = data.actions || [];
      if (incomingActions.length > 0) {
        setActionStates((prev) => {
          const next = { ...prev };
          for (const a of incomingActions) {
            next[a.id] = { status: 'pending' };
          }
          return next;
        });

        for (const action of incomingActions) {
          const isAlwaysSafeRead =
            action.type === 'navigate' ||
            action.type === 'switch_scope' ||
            action.type === 'inspect_code_file';
          const isHighImpact = HIGH_IMPACT_ACTIONS.has(action.type) || action.requiresConfirmation;
          const shouldAutoRun = isAlwaysSafeRead || (autoApplyConfig && !isHighImpact);
          if (shouldAutoRun) {
            await executeSingleAction(action);
          }
        }
      }
    } catch (err) {
      const errMsg: ChatMessageItem = {
        id: `e_${Date.now().toString(36)}`,
        role: 'assistant',
        content:
          err instanceof Error
            ? `I hit an issue processing that request: ${err.message}`
            : 'Unable to reach Vantage right now.',
        createdAt: Date.now(),
        error: true,
      };
      setThreadsByScope((prev) => ({
        ...prev,
        [scopeKey]: [...(prev[scopeKey] || []), errMsg],
      }));
    } finally {
      setSending(false);
    }
  };

  const handleClearThread = () => {
    setThreadsByScope((prev) => ({ ...prev, [scopeKey]: [] }));
  };

  const renderMessageContent = (content: string) => {
    const lines = content.split('\n');
    return (
      <div className="space-y-1.5 text-[13px] leading-relaxed">
        {lines.map((line, i) => {
          const trimmed = line.trim();
          if (!trimmed) return <div key={i} className="h-1" />;
          if (trimmed.startsWith('- ') || trimmed.startsWith('• ')) {
            return (
              <div key={i} className="flex items-start gap-2 pl-1">
                <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-[#5A189A]/70 shrink-0" />
                <span>{trimmed.slice(2)}</span>
              </div>
            );
          }
          return <p key={i}>{line}</p>;
        })}
      </div>
    );
  };

  const personaBadge = isSuperAdmin
    ? {
        label: 'Super Admin',
        icon: Crown,
        cls: 'bg-[#5A189A]/10 border-[#5A189A]/30 text-[#5A189A]',
        subtitle: 'All Scopes · Access Control · Code & Config',
      }
    : isTechUser
      ? {
          label: 'Tech User',
          icon: Code2,
          cls: 'bg-indigo-50 border-indigo-200 text-indigo-800',
          subtitle: 'Code & File Edits · Assigned Scopes',
        }
      : {
          label: 'Business User',
          icon: Briefcase,
          cls: 'bg-slate-100 border-slate-200 text-slate-700',
          subtitle: 'Live App · Assigned & Own Scopes',
        };

  const PersonaIcon = personaBadge.icon;

  return (
    <>
      {!isOpen && (
        <button
          type="button"
          onClick={() => onOpenChange(true)}
          aria-label="Open Vantage"
          className="fixed bottom-5 right-5 z-40 inline-flex items-center gap-2.5 rounded-full bg-[#5A189A] text-white pl-3.5 pr-4 py-2.5 shadow-lg shadow-[#5A189A]/25 hover:bg-[#49127e] active:scale-[0.98] transition"
        >
          <Sparkles className="w-4 h-4" />
          <span className="text-xs font-semibold tracking-tight">Vantage</span>
        </button>
      )}

      {isOpen && (
        <div className="fixed inset-0 z-50 flex justify-end pointer-events-none">
          <div
            onClick={() => onOpenChange(false)}
            className="fixed inset-0 bg-slate-900/25 lg:bg-transparent pointer-events-auto"
          />

          <aside
            aria-label="Vantage"
            className="relative z-10 pointer-events-auto w-full max-w-[460px] h-full bg-white border-l border-slate-200 shadow-2xl flex flex-col"
          >
            {/* Header */}
            <div className="px-4 py-3.5 border-b border-slate-200 bg-white flex items-start justify-between gap-3">
              <div className="min-w-0 flex items-start gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-[#5A189A] text-white flex items-center justify-center shrink-0 mt-0.5">
                  <Bot className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="text-sm font-semibold text-slate-900 truncate">Vantage</h2>
                    <span
                      className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${personaBadge.cls}`}
                    >
                      <PersonaIcon className="w-2.5 h-2.5" />
                      {personaBadge.label}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 truncate mt-0.5">
                    {activeScope ? `${activeScope.name} · ` : ''}
                    {personaBadge.subtitle}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                {messages.length > 0 && (
                  <button
                    type="button"
                    onClick={handleClearThread}
                    title="Clear conversation for this scope"
                    className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onOpenChange(false)}
                  aria-label="Close Vantage"
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Role Mode Switcher (when user has 2+ permitted roles) */}
            {availableUserTypes && availableUserTypes.length > 1 && onSwitchUserType && (
              <div className="px-4 py-2 bg-white border-b border-slate-200 flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-slate-500 shrink-0">
                  Working as
                </span>
                <div className="inline-flex items-center gap-1 bg-slate-100 p-0.5 rounded-lg border border-slate-200">
                  {availableUserTypes.map((roleOpt) => {
                    const active = perms.userType === roleOpt;
                    const label =
                      roleOpt === 'super_admin'
                        ? 'Super Admin'
                        : roleOpt === 'tech'
                          ? 'Tech User'
                          : 'Business User';
                    return (
                      <button
                        key={roleOpt}
                        type="button"
                        onClick={() => onSwitchUserType(roleOpt)}
                        className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition ${
                          active
                            ? roleOpt === 'super_admin'
                              ? 'bg-[#5A189A] text-white shadow-xs'
                              : roleOpt === 'tech'
                                ? 'bg-indigo-600 text-white shadow-xs'
                                : 'bg-slate-800 text-white shadow-xs'
                            : 'text-slate-600 hover:text-slate-900 hover:bg-white/70'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Scope & Persona Context Strip */}
            <div className="px-4 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2 text-[11px] text-slate-600">
              <div className="flex items-center gap-3 min-w-0 truncate">
                <span>
                  Leads: <strong className="text-slate-900">{context.metrics.totalLeads}</strong>
                </span>
                <span>
                  Qualified:{' '}
                  <strong className="text-emerald-700">{context.metrics.qualifiedLeads}</strong>
                </span>
                <span>
                  Contacts:{' '}
                  <strong className="text-slate-900">{context.metrics.totalContacts}</strong>
                </span>
              </div>
              <span className="text-[10px] font-medium text-slate-500 shrink-0">
                {perms.canEditCode ? 'Code Edit Enabled' : 'Live App Only'}
              </span>
            </div>

            {/* Messages */}
            <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
              {messages.length === 0 ? (
                <div className="space-y-4 pt-2">
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-2">
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                      <MessageSquare className="w-4 h-4 text-[#5A189A]" />
                      <span>
                        {isSuperAdmin
                          ? 'Vantage — Full Control (Super Admin)'
                          : isTechUser
                            ? 'Vantage — Code & Scope Builder (Tech User)'
                            : 'Vantage — Live Scope Assistant (Business User)'}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      {isSuperAdmin
                        ? 'Operate everything directly with Vantage: configure any scope, manage rules & sources, launch lead batches, manage email-keyed user access, and inspect or edit application source files safely.'
                        : isTechUser
                          ? 'Inspect project files, get architecture and code suggestions, propose & apply safe changes to how the app works (with diff preview and 1-click revert), and create or operate scopes.'
                          : 'Interact with live features in your assigned scopes and add or run your own new scopes: summarize scope health, filter or export leads, launch discovery batches, and adjust owned scope settings.'}
                    </p>
                  </div>

                  <div className="space-y-2">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      Try asking
                    </div>
                    <div className="space-y-1.5">
                      {quickPrompts.map((prompt) => (
                        <button
                          key={prompt}
                          type="button"
                          onClick={() => handleSend(prompt)}
                          disabled={sending}
                          className="w-full text-left rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-xs text-slate-700 hover:border-[#5A189A]/50 hover:bg-[#5A189A]/[0.03] transition flex items-center justify-between gap-2 group"
                        >
                          <span className="leading-snug">{prompt}</span>
                          <ArrowRight className="w-3.5 h-3.5 text-slate-300 group-hover:text-[#5A189A] shrink-0 transition" />
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                messages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${
                      msg.role === 'user' ? 'items-end' : 'items-start'
                    }`}
                  >
                    <div
                      className={`max-w-[94%] rounded-xl px-3.5 py-2.5 ${
                        msg.role === 'user'
                          ? 'bg-[#5A189A] text-white'
                          : msg.error
                            ? 'bg-rose-50 border border-rose-200 text-rose-900'
                            : 'bg-slate-50 border border-slate-200 text-slate-800'
                      }`}
                    >
                      {msg.inspectedFiles && msg.inspectedFiles.length > 0 && (
                        <div className="mb-2 flex flex-wrap gap-1">
                          {msg.inspectedFiles.map((fp) => (
                            <span
                              key={fp}
                              className="inline-flex items-center gap-1 rounded bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 text-[10px] font-mono text-indigo-800"
                            >
                              <FileCode2 className="w-2.5 h-2.5" />
                              {fp}
                            </span>
                          ))}
                        </div>
                      )}
                      {renderMessageContent(msg.content)}
                    </div>

                    {/* Structured Action Cards */}
                    {msg.actions && msg.actions.length > 0 && (
                      <div className="mt-2 w-full space-y-2">
                        {msg.actions.map((action) => {
                          const st = actionStates[action.id] || { status: 'pending' };
                          const isHighImpact =
                            HIGH_IMPACT_ACTIONS.has(action.type) || action.requiresConfirmation;
                          const isCodeEdit = action.type === 'edit_code_file';
                          const isCodeCreate = action.type === 'create_code_file';
                          const filePath =
                            typeof action.payload.filePath === 'string'
                              ? action.payload.filePath
                              : '';
                          const findText =
                            typeof action.payload.findText === 'string'
                              ? action.payload.findText
                              : '';
                          const replaceText =
                            typeof action.payload.replaceText === 'string'
                              ? action.payload.replaceText
                              : '';
                          const fullContent =
                            typeof action.payload.fullContent === 'string'
                              ? action.payload.fullContent
                              : '';

                          return (
                            <div
                              key={action.id}
                              className={`rounded-xl border p-3 bg-white transition ${
                                st.status === 'applied'
                                  ? 'border-emerald-200 bg-emerald-50/40'
                                  : st.status === 'reverted'
                                    ? 'border-amber-200 bg-amber-50/40'
                                    : st.status === 'error'
                                      ? 'border-rose-200 bg-rose-50/40'
                                      : 'border-slate-200'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="flex items-start gap-2 min-w-0">
                                  <div className="mt-0.5">{getActionIcon(action.type)}</div>
                                  <div className="min-w-0">
                                    <div className="text-xs font-semibold text-slate-900">
                                      {action.label}
                                    </div>
                                    <p className="text-[11px] text-slate-600 mt-0.5 leading-snug">
                                      {action.summary}
                                    </p>
                                    {filePath && (
                                      <div className="mt-1 text-[10px] font-mono text-indigo-700 bg-indigo-50 inline-block px-1.5 py-0.5 rounded">
                                        {filePath}
                                      </div>
                                    )}
                                  </div>
                                </div>

                                <div className="flex items-center gap-1.5 shrink-0">
                                  {st.status === 'applied' ? (
                                    <>
                                      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 px-2 py-1 text-[11px] font-semibold text-emerald-800">
                                        <CheckCircle2 className="w-3 h-3" />
                                        Done
                                      </span>
                                      {(isCodeEdit || isCodeCreate) &&
                                        st.previousContent !== undefined &&
                                        onRevertCodeFile && (
                                          <button
                                            type="button"
                                            onClick={() => handleRevertAction(action.id)}
                                            className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                                            title="Revert this file change"
                                          >
                                            <Undo2 className="w-3 h-3" />
                                            Revert
                                          </button>
                                        )}
                                    </>
                                  ) : st.status === 'reverted' ? (
                                    <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2 py-1 text-[11px] font-semibold text-amber-800">
                                      <Undo2 className="w-3 h-3" />
                                      Reverted
                                    </span>
                                  ) : st.status === 'running' ? (
                                    <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-1 text-[11px] font-medium text-slate-600">
                                      <Loader2 className="w-3 h-3 animate-spin" />
                                      Running
                                    </span>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => executeSingleAction(action)}
                                      className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition ${
                                        isHighImpact
                                          ? 'bg-[#5A189A] text-white hover:bg-[#49127e]'
                                          : 'border border-[#5A189A]/40 bg-[#5A189A]/5 text-[#5A189A] hover:bg-[#5A189A]/10'
                                      }`}
                                    >
                                      <Check className="w-3 h-3" />
                                      {action.type === 'run_pipeline'
                                        ? 'Run Now'
                                        : action.type === 'grant_scope_access'
                                          ? 'Confirm Grant'
                                          : action.type === 'revoke_scope_access'
                                            ? 'Confirm Revoke'
                                            : isCodeEdit
                                              ? 'Apply Edit'
                                              : isCodeCreate
                                                ? 'Create File'
                                                : 'Apply'}
                                    </button>
                                  )}
                                </div>
                              </div>

                              {/* Code diff preview for edit_code_file */}
                              {isCodeEdit && findText && (
                                <div className="mt-2.5 space-y-1.5 text-[11px] font-mono">
                                  <div className="rounded-md bg-rose-50 border border-rose-200/80 p-2 overflow-x-auto max-h-28 text-rose-900 whitespace-pre">
                                    {`- ${findText.slice(0, 600)}`}
                                  </div>
                                  <div className="rounded-md bg-emerald-50 border border-emerald-200/80 p-2 overflow-x-auto max-h-28 text-emerald-900 whitespace-pre">
                                    {`+ ${replaceText.slice(0, 600)}`}
                                  </div>
                                </div>
                              )}

                              {/* New file preview for create_code_file */}
                              {isCodeCreate && fullContent && (
                                <pre className="mt-2.5 rounded-md bg-slate-900 text-slate-100 p-2.5 text-[11px] font-mono overflow-x-auto max-h-36">
                                  {fullContent.slice(0, 800)}
                                  {fullContent.length > 800 ? '\n/* ... */' : ''}
                                </pre>
                              )}

                              {/* Inspected file snippet */}
                              {st.codePreview && (
                                <pre className="mt-2.5 rounded-md bg-slate-900 text-slate-100 p-2.5 text-[11px] font-mono overflow-x-auto max-h-44">
                                  {st.codePreview.slice(0, 1400)}
                                  {st.codePreview.length > 1400 ? '\n/* ... truncated ... */' : ''}
                                </pre>
                              )}

                              {st.message && (
                                <div
                                  className={`mt-2 pt-2 border-t text-[11px] flex items-center gap-1.5 ${
                                    st.status === 'error'
                                      ? 'border-rose-200 text-rose-700'
                                      : st.status === 'reverted'
                                        ? 'border-amber-200 text-amber-800'
                                        : 'border-emerald-200/80 text-emerald-800'
                                  }`}
                                >
                                  {st.status === 'error' ? (
                                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                                  ) : (
                                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                  )}
                                  <span>{st.message}</span>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Follow-up chips */}
                    {msg.role === 'assistant' &&
                      msg.suggestedFollowUps &&
                      msg.suggestedFollowUps.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {msg.suggestedFollowUps.map((f) => (
                            <button
                              key={f}
                              type="button"
                              disabled={sending}
                              onClick={() => handleSend(f)}
                              className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:border-[#5A189A]/40 hover:text-[#5A189A] transition text-left"
                            >
                              {f}
                            </button>
                          ))}
                        </div>
                      )}
                  </div>
                ))
              )}

              {sending && (
                <div className="flex items-center gap-2 text-xs text-slate-500 px-1">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#5A189A]" />
                  <span>
                    {perms.canEditCode
                      ? 'Analyzing scope & workspace code...'
                      : 'Thinking with scope context...'}
                  </span>
                </div>
              )}

              <div ref={scrollEndRef} />
            </div>

            {/* Footer Input */}
            <div className="p-3 border-t border-slate-200 bg-white space-y-2">
              {perms.canAdminActiveScope && (
                <label className="flex items-center justify-between text-[11px] text-slate-500 cursor-pointer px-0.5">
                  <span>
                    Auto-apply scope config edits (code, access &amp; runs always confirm)
                  </span>
                  <input
                    type="checkbox"
                    checked={autoApplyConfig}
                    onChange={(e) => setAutoApplyConfig(e.target.checked)}
                    className="accent-[#5A189A] ml-2"
                  />
                </label>
              )}

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleSend();
                }}
                className="flex items-end gap-2"
              >
                <textarea
                  ref={inputRef}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      handleSend();
                    }
                  }}
                  rows={2}
                  placeholder={
                    isSuperAdmin
                      ? 'Ask Vantage to configure scopes, manage users, or edit code...'
                      : isTechUser
                        ? 'Ask Vantage about code, files, or scope changes...'
                        : activeScope
                          ? `Ask Vantage about "${activeScope.name}" or create a new scope...`
                          : 'Ask Vantage...'
                  }
                  disabled={sending}
                  className="flex-1 resize-none rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#5A189A] focus:outline-none disabled:bg-slate-50"
                />
                <button
                  type="submit"
                  disabled={sending || !input.trim()}
                  aria-label="Send message"
                  className="h-[52px] w-11 rounded-xl bg-[#5A189A] text-white flex items-center justify-center hover:bg-[#49127e] disabled:opacity-40 transition shrink-0"
                >
                  {sending ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Send className="w-4 h-4" />
                  )}
                </button>
              </form>
            </div>
          </aside>
        </div>
      )}
    </>
  );
};
