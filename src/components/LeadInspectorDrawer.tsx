import {
  AlertTriangle,
  Building2,
  Check,
  Copy,
  ExternalLink,
  Globe,
  Linkedin,
  Loader2,
  Mail,
  Phone,
  Play,
  Plug,
  RotateCw,
  Sparkles,
  Swords,
  Trash2,
  TrendingUp,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchLeadDossier, formatShortDateTime } from '../lib/firestoreStore.ts';
import {
  inferDefaultLifecycleStage,
  LEAD_LIFECYCLE_STAGES,
  LIFECYCLE_STAGE_MAP,
} from '../shared/mcpCatalog.ts';
import { getApplicableMcpConnectorsForScope } from '../shared/mcpApplicability.ts';
import {
  detectScopeTargetingMode,
  isCrossBorderFxScope,
} from '../shared/scopeMode.ts';
import type {
  CrawlEvidenceRecord,
  GateAuditRecord,
  HarvestScopeRecord,
  LeadContactRecord,
  LeadDiscoverySourceRecord,
  LeadEnrichmentRecord,
  LeadLifecycleStage,
  LeadMasterRecord,
  LeadMcpExecutionRecord,
  McaStrictReport,
  McpConnectorRecord,
  McpExecuteResponse,
  McpToolDescriptor,
} from '../shared/types.ts';

interface LeadInspectorDrawerProps {
  lead: LeadMasterRecord | null;
  scope?: HarvestScopeRecord | null;
  refreshKey?: number;
  isPipelineRunning: boolean;
  isEnriching?: boolean;
  canRun?: boolean;
  canDelete?: boolean;
  mcpConnectors?: McpConnectorRecord[];
  onClose: () => void;
  onEnrichLeadDirect?: (lead: LeadMasterRecord) => Promise<void>;
  onReAuditAndEnrichLead?: (lead: LeadMasterRecord) => void;
  onReEnrichLead: (lead: LeadMasterRecord) => void;
  onDeleteLead: (lead: LeadMasterRecord) => Promise<void>;
  onUpdateLifecycle?: (
    leadId: string,
    updates: {
      lifecycleStage?: LeadLifecycleStage;
      lifecycleNotes?: string;
      crmExternalUrl?: string;
    },
  ) => Promise<void>;
  onRunMcpTool?: (params: {
    lead: LeadMasterRecord;
    connector: McpConnectorRecord;
    toolName: string;
    toolSchema?: Record<string, unknown>;
    customArgs?: Record<string, unknown>;
    applySuggestedStage?: boolean;
  }) => Promise<McpExecuteResponse>;
  onOpenMcpHub?: () => void;
}

function normalizeExternalHref(raw?: string): string | null {
  const trimmed = (raw || '').trim();
  if (!trimmed) return null;
  if (/^(javascript|data|vbscript):/i.test(trimmed)) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const cleaned = trimmed.replace(/^\/+/, '');
  if (!cleaned || !cleaned.includes('.')) return null;
  return `https://${cleaned}`;
}

function parseStoredMcaReport(
  enr: LeadEnrichmentRecord | undefined,
  lead: LeadMasterRecord,
): McaStrictReport | null {
  if (!enr) return null;
  if (enr.mcaReportJson) {
    try {
      const parsed = JSON.parse(enr.mcaReportJson) as McaStrictReport;
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      // Fallback to structured fields below
    }
  }
  const hasAnyMcaData = Boolean(
    enr.legalName ||
      enr.cin ||
      enr.llpin ||
      enr.gstin ||
      enr.pan ||
      enr.companyStatus ||
      enr.rocState ||
      enr.mcaConfidence,
  );
  if (!hasAnyMcaData) return null;
  const conf =
    enr.mcaConfidence === 'HIGH' || enr.mcaConfidence === 'MEDIUM' || enr.mcaConfidence === 'LOW'
      ? enr.mcaConfidence
      : 'LOW';
  const validEntityTypes = [
    'Pvt Ltd',
    'Ltd',
    'LLP',
    'OPC',
    'Proprietorship/Unregistered',
    'Unknown',
  ] as const;
  const entityType = validEntityTypes.includes(
    (enr.entityType || 'Unknown') as (typeof validEntityTypes)[number],
  )
    ? ((enr.entityType || 'Unknown') as McaStrictReport['entity_type'])
    : 'Unknown';

  return {
    lead_name: lead.companyName || '',
    website: lead.domain ? `https://${lead.domain}` : '',
    legal_name: enr.legalName || '',
    entity_type: entityType,
    cin: conf === 'LOW' ? '' : enr.cin || '',
    llpin: conf === 'LOW' ? '' : enr.llpin || '',
    gstin: enr.gstin || '',
    pan: enr.pan || '',
    company_status: enr.companyStatus || '',
    incorporation_date: enr.incorporationDate || '',
    roc: enr.rocState || '',
    company_class: enr.companyClass || '',
    authorised_capital_inr:
      typeof enr.authorisedCapitalInr === 'number' ? enr.authorisedCapitalInr : null,
    paid_up_capital_inr: typeof enr.paidUpCapitalInr === 'number' ? enr.paidUpCapitalInr : null,
    registered_address: enr.registeredAddress || '',
    state: enr.state || '',
    nic_code: enr.nicCode || '',
    industry: enr.industry || '',
    mca_email: enr.mcaEmail || '',
    directors: [],
    confidence: conf,
    candidates: [],
    sources: {
      legal_name: enr.legalNameSourceUrl || '',
      cin: enr.cinSourceUrl || '',
    },
    notes: enr.mcaNotes || '',
  };
}

function formatInrCapital(amount: number | null | undefined, fallbackText?: string): string {
  if (typeof amount === 'number' && Number.isFinite(amount)) {
    return `₹${amount.toLocaleString('en-IN')}`;
  }
  if (fallbackText && fallbackText.trim() && fallbackText.trim().toLowerCase() !== 'unverified') {
    return fallbackText.trim();
  }
  return '—';
}

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below for iframe clipboard restrictions
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

function parseConnectorTools(jsonStr?: string): McpToolDescriptor[] {
  if (!jsonStr) return [];
  try {
    const parsed = JSON.parse(jsonStr);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((t) => t && typeof t === 'object' && typeof t.name === 'string')
      .map((t) => ({
        name: String(t.name),
        description: typeof t.description === 'string' ? t.description : '',
        inputSchema:
          t.inputSchema && typeof t.inputSchema === 'object'
            ? (t.inputSchema as Record<string, unknown>)
            : undefined,
      }));
  } catch {
    return [];
  }
}

export function LeadInspectorDrawer({
  lead,
  scope = null,
  refreshKey = 0,
  isPipelineRunning,
  isEnriching = false,
  canRun = true,
  canDelete = true,
  mcpConnectors = [],
  onClose,
  onEnrichLeadDirect,
  onReAuditAndEnrichLead,
  onReEnrichLead,
  onDeleteLead,
  onUpdateLifecycle,
  onRunMcpTool,
  onOpenMcpHub,
}: LeadInspectorDrawerProps) {
  const [tab, setTab] = useState<'overview' | 'provenance' | 'crawl' | 'gates' | 'registry' | 'mcp'>(
    'overview',
  );
  const [loading, setLoading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [copiedMcaJson, setCopiedMcaJson] = useState(false);
  const lastLeadIdRef = useRef<string | null>(null);
  const [dossier, setDossier] = useState<{
    discoverySources: LeadDiscoverySourceRecord[];
    crawlEvidence: CrawlEvidenceRecord[];
    gateAudits: GateAuditRecord[];
    enrichments: LeadEnrichmentRecord[];
    contacts: LeadContactRecord[];
    mcpExecutions: LeadMcpExecutionRecord[];
  }>({
    discoverySources: [],
    crawlEvidence: [],
    gateAudits: [],
    enrichments: [],
    contacts: [],
    mcpExecutions: [],
  });

  // Live ROI simulator sliders
  const [simMonthlyVol, setSimMonthlyVol] = useState(25000);
  const [simInvoices, setSimInvoices] = useState(6);

  // Lifecycle & MCP runner state
  const [lifecycleStageDraft, setLifecycleStageDraft] = useState<LeadLifecycleStage>('NEW');
  const [lifecycleNotesDraft, setLifecycleNotesDraft] = useState('');
  const [crmUrlDraft, setCrmUrlDraft] = useState('');
  const [savingLifecycle, setSavingLifecycle] = useState(false);
  const [selectedConnectorId, setSelectedConnectorId] = useState('');
  const [selectedToolName, setSelectedToolName] = useState('');
  const [customArgsText, setCustomArgsText] = useState('');
  const [applySuggestedStage, setApplySuggestedStage] = useState(true);
  const [runningMcp, setRunningMcp] = useState(false);
  const [lastMcpResult, setLastMcpResult] = useState<McpExecuteResponse | null>(null);
  const [mcpArgsError, setMcpArgsError] = useState('');

  const availableMcpConnectors = useMemo(() => {
    if (!lead) return [];
    if (scope) {
      return getApplicableMcpConnectorsForScope(mcpConnectors, scope, {
        allowCrossScopeAll: true,
      }).map((m) => m.connector);
    }
    return mcpConnectors.filter(
      (c) => c.enabled && (c.scopeId === 'ALL' || c.scopeId === lead.scopeId),
    );
  }, [mcpConnectors, lead, scope]);

  const activeConnector = useMemo(
    () =>
      availableMcpConnectors.find((c) => c.connectorId === selectedConnectorId) ||
      availableMcpConnectors[0] ||
      null,
    [availableMcpConnectors, selectedConnectorId],
  );

  const activeConnectorTools = useMemo(
    () => parseConnectorTools(activeConnector?.discoveredToolsJson),
    [activeConnector?.discoveredToolsJson],
  );

  useEffect(() => {
    if (!lead) {
      lastLeadIdRef.current = null;
      return;
    }
    let cancelled = false;
    if (lastLeadIdRef.current !== lead.leadId) {
      setTab('overview');
      setLastMcpResult(null);
      setCustomArgsText('');
      setMcpArgsError('');
      lastLeadIdRef.current = lead.leadId;
    }
    setLifecycleStageDraft(inferDefaultLifecycleStage(lead));
    setLifecycleNotesDraft(lead.lifecycleNotes || '');
    setCrmUrlDraft(lead.crmExternalUrl || '');

    setLoading(true);
    fetchLeadDossier(lead.leadId)
      .then((res) => {
        if (cancelled) return;
        setDossier({
          ...res,
          mcpExecutions: res.mcpExecutions || [],
        });
        const latestEnr = res.enrichments[0];
        if (latestEnr) {
          setSimMonthlyVol(latestEnr.monthlyVolumeUsd || 25000);
          setSimInvoices(latestEnr.invoiceCountPerMonth || 6);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setDossier({
            discoverySources: [],
            crawlEvidence: [],
            gateAudits: [],
            enrichments: [],
            contacts: [],
            mcpExecutions: [],
          });
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [lead?.leadId, lead?.lifecycleStage, lead?.lifecycleNotes, lead?.crmExternalUrl, refreshKey]);

  useEffect(() => {
    setConfirmDelete(false);
  }, [lead?.leadId]);

  useEffect(() => {
    if (!activeConnector) {
      setSelectedToolName('');
      return;
    }
    if (selectedConnectorId !== activeConnector.connectorId) {
      setSelectedConnectorId(activeConnector.connectorId);
    }
    const tools = parseConnectorTools(activeConnector.discoveredToolsJson);
    const defaultTool = activeConnector.defaultToolName || tools[0]?.name || '';
    setSelectedToolName(defaultTool);
  }, [activeConnector?.connectorId, activeConnector?.defaultToolName, activeConnector?.discoveredToolsJson]);

  if (!lead) return null;

  const websiteHref = normalizeExternalHref(lead.domain);

  const latestAudit = dossier.gateAudits[0];
  const latestEnrich = dossier.enrichments[0];
  const mcaReport = parseStoredMcaReport(latestEnrich, lead);
  const isMcaStatusFlagged = Boolean(latestEnrich?.statusFlagged || lead.statusFlagged);
  const effectiveCompanyStatus =
    mcaReport?.company_status || latestEnrich?.companyStatus || lead.companyStatus || '';
  const isQualified =
    lead.qualificationTier === 'TIER_1_CLEAN' ||
    lead.qualificationTier === 'TIER_2_OVERCAP';
  const isEnrichPending = isQualified && lead.pipelineStatus !== 'ENRICHED';

  const companyEmails =
    latestEnrich?.companyEmails && latestEnrich.companyEmails.length > 0
      ? latestEnrich.companyEmails
      : lead.primaryEmail
        ? [lead.primaryEmail]
        : [];
  const companyPhones =
    latestEnrich?.companyPhones && latestEnrich.companyPhones.length > 0
      ? latestEnrich.companyPhones
      : lead.primaryPhone
        ? [lead.primaryPhone]
        : [];
  const annualTurnover = latestEnrich?.annualTurnover || lead.annualTurnover || 'Unverified';
  const turnoverSource = latestEnrich?.turnoverSource || '';
  const forumSources = latestEnrich?.forumSources || [];

  const extractPersonalLinkedInHandle = (rawUrl?: string): string => {
    const trimmed = (rawUrl || '').trim();
    const match = trimmed.match(/linkedin\.com\/in\/([^/?#]+)/i);
    if (!match?.[1]) return '';
    try {
      return decodeURIComponent(match[1]).replace(/\/+$/, '');
    } catch {
      return match[1];
    }
  };

  const peopleLinkedInProfiles = dossier.contacts
    .map((c) => {
      const href = normalizeExternalHref(c.linkedinUrl);
      const handle = extractPersonalLinkedInHandle(href || '');
      return handle && href
        ? { contactId: c.contactId, fullName: c.fullName, handle, href }
        : null;
    })
    .filter((item): item is { contactId: string; fullName: string; handle: string; href: string } =>
      Boolean(item),
    );

  const showCrossBorderFx = isCrossBorderFxScope(
    scope || (lead.scopeId === 'scope_jpsl_crossborder' ? { scopeId: lead.scopeId } : null),
  );
  const targeting = detectScopeTargetingMode(scope);

  const legacyMonthly = Math.round(simMonthlyVol * 0.0275 + simInvoices * 35);
  const jpslMonthly = Math.round(simMonthlyVol * 0.0075);
  const simAnnualUsd = Math.max(0, legacyMonthly - jpslMonthly) * 12;
  const simAnnualInr = Math.round(simAnnualUsd * 84.5);

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[1px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-3xl bg-white h-full border-l border-[#E5E7EB] flex flex-col">
        {/* Drawer Header */}
        <div className="px-4 py-3.5 sm:px-6 sm:py-4 border-b border-[#E5E7EB] flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
          <div className="flex items-start justify-between gap-3 min-w-0">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] sm:text-xs font-mono text-[#5C6470]">
                <span className="truncate max-w-[140px] sm:max-w-none">{lead.leadId}</span>
                <span>·</span>
                <span>{lead.qualificationTier}</span>
                <span>·</span>
                <span>{lead.icpSegment || 'UNCLASSIFIED'}</span>
              </div>
              <h2 className="text-lg sm:text-xl font-bold text-[#1A1A1A] truncate mt-0.5">
                {lead.companyName}
              </h2>
              {websiteHref ? (
                <a
                  href={websiteHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-mono text-[#5A189A] hover:underline break-all"
                >
                  {websiteHref}
                  <ExternalLink className="w-3 h-3 shrink-0" />
                </a>
              ) : (
                <span className="text-xs font-mono text-[#5C6470]">{lead.domain || '—'}</span>
              )}
              {lead.competitorTags && lead.competitorTags.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                  {lead.competitorTags.map((tag) => (
                    <span
                      key={tag}
                      className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold bg-[#FFFBEB] text-[#B45309] border border-[#F59E0B]/40 rounded"
                    >
                      <Swords className="w-3 h-3 shrink-0" />
                      Works with {tag}
                    </span>
                  ))}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close inspector"
              className="sm:hidden min-h-[44px] min-w-[44px] -mr-2 -mt-1 flex items-center justify-center text-[#5C6470] hover:text-[#1A1A1A] rounded-md shrink-0"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full sm:justify-end">
            {canRun && isQualified && onEnrichLeadDirect && (
              <button
                type="button"
                disabled={isEnriching}
                onClick={() => onEnrichLeadDirect(lead)}
                className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-3 py-2 sm:py-1.5 text-xs font-medium bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-50 whitespace-nowrap"
              >
                {isEnriching ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" />
                )}
                {isEnriching
                  ? 'Enriching...'
                  : isEnrichPending
                    ? 'Enrich'
                    : 'Re-Enrich'}
              </button>
            )}
            {canRun && onReAuditAndEnrichLead && (
              <button
                type="button"
                disabled={isEnriching}
                onClick={() => onReAuditAndEnrichLead(lead)}
                className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 sm:py-1.5 text-xs font-medium border border-[#5A189A]/30 bg-[#F7F2FC] text-[#5A189A] rounded-md hover:bg-[#EFE6FA] disabled:opacity-50 whitespace-nowrap transition-opacity ${
                  isPipelineRunning ? 'opacity-70' : ''
                }`}
                title={
                  isPipelineRunning
                    ? 'Another background job is active — click to view live progress'
                    : 'Re-evaluate this lead against the latest gates & criteria and run additional enrichment if qualified'
                }
              >
                <Sparkles className="w-3.5 h-3.5" />
                Re-Audit &amp; Enrich
              </button>
            )}
            {canRun && (
              <button
                type="button"
                disabled={isEnriching}
                onClick={() => onReEnrichLead(lead)}
                className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 sm:py-1.5 text-xs font-medium border border-[#E5E7EB] text-[#1A1A1A] rounded-md hover:bg-[#F5F6F8] disabled:opacity-50 whitespace-nowrap transition-opacity ${
                  isPipelineRunning ? 'opacity-70' : ''
                }`}
              >
                <RotateCw className="w-3.5 h-3.5" />
                Re-Check Website
              </button>
            )}
            {canDelete && (
              confirmDelete ? (
                <div className="inline-flex items-center gap-1.5 px-2 py-1 bg-red-50 border border-red-200 rounded-md">
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={async () => {
                      setDeleting(true);
                      try {
                        await onDeleteLead(lead);
                        setConfirmDelete(false);
                        onClose();
                      } catch {
                        // Error toast displayed by parent
                      } finally {
                        setDeleting(false);
                      }
                    }}
                    className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold bg-[#DC2626] text-white rounded hover:bg-[#B91C1C] disabled:opacity-50"
                  >
                    {deleting ? <Loader2 className="w-3 h-3 animate-spin" /> : null}
                    Confirm Delete
                  </button>
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={() => setConfirmDelete(false)}
                    className="px-1.5 py-1 text-xs text-[#5C6470] hover:text-[#1A1A1A]"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => setConfirmDelete(true)}
                  className="min-h-[38px] min-w-[38px] sm:min-h-0 sm:min-w-0 p-2 sm:p-1.5 flex items-center justify-center text-[#8A929E] hover:text-[#DC2626] rounded-md border border-[#E5E7EB] disabled:opacity-40"
                  title="Delete Record"
                >
                  {deleting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                </button>
              )
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close inspector"
              className="hidden sm:flex p-1.5 text-[#5C6470] hover:text-[#1A1A1A] rounded"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* 6 Dossier Tabs */}
        <div className="px-4 sm:px-6 py-2 border-b border-[#E5E7EB] flex items-center gap-1.5 overflow-x-auto no-scrollbar bg-[#F9FAFB]">
          {(
            [
              ['overview', 'Summary'],
              ['mcp', `Lifecycle & MCP (${dossier.mcpExecutions.length})`],
              ['registry', `Contacts & Info (${dossier.contacts.length})`],
              ['gates', `Fit Check (${dossier.gateAudits.length})`],
              ['crawl', `Website Pages (${dossier.crawlEvidence.length})`],
              ['provenance', `Where Found (${dossier.discoverySources.length})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`px-3 py-2 sm:py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 transition-colors ${
                tab === key
                  ? 'bg-white text-[#5A189A] border border-[#E5E7EB]'
                  : 'text-[#5C6470] hover:text-[#1A1A1A]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Drawer Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 pb-8 pb-safe space-y-4 sm:space-y-5">
          {loading ? (
            <div className="py-12 text-center text-sm text-[#5C6470]">
              Loading forensic dossier...
            </div>
          ) : (
            <>
              {tab === 'overview' && (
                <div className="space-y-4 sm:space-y-5">
                  {isEnrichPending && canRun && onEnrichLeadDirect && (
                    <div className="p-4 rounded-lg border border-amber-200 bg-amber-50/70 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                      <div className="space-y-0.5">
                        <div className="text-xs font-semibold text-amber-900">
                          Enrichment Pending ({lead.pipelineStatus})
                        </div>
                        <p className="text-xs text-amber-800">
                          {targeting.isPersonOnly
                            ? 'Scrape public directories, forums (Justdial, Reddit, GitHub), and LinkedIn to fetch direct email, mobile numbers, and this person’s personal LinkedIn ID.'
                            : 'Scrape public registries & forums (ZaubaCorp, Tofler, IndiaMART, Justdial, Clutch, AmbitionBox, Reddit, GitHub) & LinkedIn to fetch email, mobile numbers, annual turnover, and personal LinkedIn IDs of actual people.'}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={isEnriching || isPipelineRunning}
                        onClick={() => onEnrichLeadDirect(lead)}
                        className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        {isEnriching ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="w-3.5 h-3.5" />
                        )}
                        {isEnriching ? 'Enriching...' : 'Enrich'}
                      </button>
                    </div>
                  )}

                  {!targeting.isPersonOnly && isMcaStatusFlagged && (
                    <div className="p-3.5 rounded-lg border border-red-200 bg-red-50 flex items-start gap-2.5 text-xs text-red-900">
                      <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                      <div>
                        <div className="font-semibold">
                          MCA Compliance Warning: {effectiveCompanyStatus || 'Non-Active Entity'}
                        </div>
                        <p className="text-red-800 mt-0.5">
                          This registered entity&apos;s MCA status is not Active. Verify standing before outreach or onboarding.
                        </p>
                      </div>
                    </div>
                  )}

                  <div className="p-4 border border-[#E5E7EB] rounded-lg space-y-2">
                    <h3 className="text-sm font-semibold text-[#1A1A1A]">
                      {targeting.isPersonOnly ? 'Person Profile Summary' : 'Executive Summary'}
                    </h3>
                    <p className="text-sm text-[#5C6470] leading-relaxed">
                      {latestEnrich?.pitchSummary ||
                        lead.summary ||
                        'Run Phase 3–4 audit & enrichment to generate lead summary.'}
                    </p>
                    <div className="text-xs font-mono text-[#5C6470] pt-2 border-t border-[#F0F1F4] break-words">
                      Lifecycle:{' '}
                      <span
                        className={`font-semibold ${LIFECYCLE_STAGE_MAP[inferDefaultLifecycleStage(lead)]?.colorClass || 'text-[#1A1A1A]'}`}
                      >
                        {LIFECYCLE_STAGE_MAP[inferDefaultLifecycleStage(lead)]?.label || 'New Lead'}
                      </span>
                      {showCrossBorderFx && (
                        <>
                          {' · '}
                          Purpose Code: {lead.purposeCode || '—'}
                        </>
                      )}
                      {targeting.isPersonOnly ? (
                        <>
                          {' · '}
                          Category: {lead.icpSegment || 'UNCLASSIFIED'}
                          {lead.city || lead.country
                            ? ` · Location: ${[lead.city, lead.country].filter(Boolean).join(', ')}`
                            : ''}
                        </>
                      ) : (
                        <>
                          {' · '}
                          Legal Entity: {mcaReport?.legal_name || lead.legalName || '—'} · CIN:{' '}
                          {mcaReport?.cin || lead.cin || 'Unverified'}
                          {mcaReport?.gstin || lead.gstin
                            ? ` · GSTIN: ${mcaReport?.gstin || lead.gstin}`
                            : ''}
                          {mcaReport?.confidence ? ` · MCA Confidence: ${mcaReport.confidence}` : ''}
                        </>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#F0F1F4]">
                      <div className="text-[11px] font-mono text-[#5C6470]">
                        {lead.mcpEnrichedCount && lead.mcpEnrichedCount > 0
                          ? `MCP Synced ${lead.mcpEnrichedCount}×${lead.lastMcpSyncAt ? ` · Last: ${lead.lastMcpSyncAt.slice(0, 10)}` : ''}`
                          : `${availableMcpConnectors.length} MCP connector(s) ready for this lead`}
                      </div>
                      <button
                        type="button"
                        onClick={() => setTab('mcp')}
                        className="text-xs font-medium text-[#5A189A] hover:underline"
                      >
                        Manage Lifecycle &amp; Run MCP →
                      </button>
                    </div>
                  </div>

                  {((lead.competitorTags && lead.competitorTags.length > 0) ||
                    Boolean(lead.competitorEvidence)) && (
                    <div className="p-4 border border-[#F59E0B]/40 bg-[#FFFBEB]/60 rounded-lg space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-xs font-semibold text-[#92400E] inline-flex items-center gap-1.5">
                          <Swords className="w-3.5 h-3.5 text-[#D97706]" />
                          Competitor Relationship &amp; Clientele Signal
                        </h3>
                        {lead.competitorTags && lead.competitorTags.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {lead.competitorTags.map((tag) => (
                              <span
                                key={tag}
                                className="px-2 py-0.5 text-[11px] font-semibold bg-white text-[#B45309] border border-[#F59E0B]/40 rounded"
                              >
                                {tag}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                      {lead.competitorEvidence && (
                        <p className="text-xs text-[#78350F] leading-relaxed">
                          {lead.competitorEvidence}
                        </p>
                      )}
                    </div>
                  )}

                  {/* Public Forum / Contact Intelligence Snapshot */}
                  <div className="p-4 border border-[#E5E7EB] rounded-lg space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-[#1A1A1A]">
                        {targeting.isPersonOnly
                          ? 'Public Contact Intelligence (Category, Email, Phone & LinkedIn ID)'
                          : 'Public Forum Intelligence (Email, Mobile, Turnover & People LinkedIn IDs)'}
                      </h3>
                      <span className="text-[11px] font-mono text-[#5C6470]">
                        {forumSources.length} source(s)
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                      <div className="p-3 rounded-md bg-[#F9FAFB] border border-[#F0F1F4] space-y-1">
                        <div className="flex items-center gap-1.5 text-[#5C6470]">
                          <TrendingUp className="w-3.5 h-3.5 text-[#5A189A]" />
                          <span>{targeting.isPersonOnly ? 'Person Category' : 'Annual Turnover'}</span>
                        </div>
                        <div className="font-mono font-semibold text-[#1A1A1A]">
                          {targeting.isPersonOnly
                            ? lead.icpSegment || targeting.personCategories[0] || 'Individual'
                            : annualTurnover}
                        </div>
                        {!targeting.isPersonOnly && turnoverSource && (
                          <div className="text-[11px] text-[#5C6470] truncate" title={turnoverSource}>
                            Source: {turnoverSource}
                          </div>
                        )}
                      </div>

                      <div className="p-3 rounded-md bg-[#F9FAFB] border border-[#F0F1F4] space-y-1">
                        <div className="flex items-center gap-1.5 text-[#5C6470]">
                          <Mail className="w-3.5 h-3.5 text-[#5A189A]" />
                          <span>Public Emails ({companyEmails.length})</span>
                        </div>
                        <div className="font-mono text-[#1A1A1A] break-all">
                          {companyEmails.slice(0, 2).join(', ') || 'Not found yet'}
                        </div>
                      </div>

                      <div className="p-3 rounded-md bg-[#F9FAFB] border border-[#F0F1F4] space-y-1">
                        <div className="flex items-center gap-1.5 text-[#5C6470]">
                          <Phone className="w-3.5 h-3.5 text-[#5A189A]" />
                          <span>Mobile / Phone ({companyPhones.length})</span>
                        </div>
                        <div className="font-mono text-[#1A1A1A] break-words">
                          {companyPhones.slice(0, 2).join(', ') || 'Not found yet'}
                        </div>
                      </div>

                      <div className="p-3 rounded-md bg-[#F9FAFB] border border-[#F0F1F4] space-y-1">
                        <div className="flex items-center gap-1.5 text-[#5C6470]">
                          <Linkedin className="w-3.5 h-3.5 text-[#5A189A]" />
                          <span>People LinkedIn IDs ({peopleLinkedInProfiles.length})</span>
                        </div>
                        {peopleLinkedInProfiles.length > 0 ? (
                          <div className="space-y-1">
                            {peopleLinkedInProfiles.slice(0, 2).map((p) => (
                              <a
                                key={p.contactId}
                                href={p.href}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="flex items-center gap-1 font-mono text-[#5A189A] hover:underline truncate"
                                title={`${p.fullName} — ${p.href}`}
                              >
                                <span className="font-sans font-medium text-[#1A1A1A] truncate">
                                  {p.fullName}:
                                </span>
                                <span className="truncate">in/{p.handle}</span>
                                <ExternalLink className="w-3 h-3 shrink-0" />
                              </a>
                            ))}
                          </div>
                        ) : (
                          <div className="font-mono text-[#1A1A1A]">Not found yet</div>
                        )}
                      </div>
                    </div>

                    {forumSources.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[#F0F1F4]">
                        <Globe className="w-3.5 h-3.5 text-[#8A929E] shrink-0" />
                        {forumSources.map((src) => (
                          <span
                            key={src}
                            className="px-2 py-0.5 text-[11px] font-mono bg-[#F5F6F8] border border-[#E5E7EB] text-[#374151] rounded"
                          >
                            {src}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Interactive Cross-Border FX ROI Simulator — shown ONLY for Cross-Border FX scopes */}
                  {showCrossBorderFx && (
                    <div className="p-4 sm:p-5 border border-[#E5E7EB] rounded-lg space-y-4">
                      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1">
                        <h3 className="text-sm font-semibold text-[#1A1A1A]">
                          Interactive Cross-Border FX ROI Simulator
                        </h3>
                        <span className="text-xs font-mono text-[#9A6F18]">
                          0.75% Rail vs 2.75% + $35 Wire
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <label className="space-y-1 text-xs">
                          <div className="flex justify-between">
                            <span className="text-[#5C6470]">Monthly Export Volume (USD)</span>
                            <span className="font-mono font-semibold text-[#1A1A1A]">
                              ${simMonthlyVol.toLocaleString()}
                            </span>
                          </div>
                          <input
                            type="range"
                            min={2000}
                            max={250000}
                            step={1000}
                            value={simMonthlyVol}
                            onChange={(e) => setSimMonthlyVol(Number(e.target.value))}
                            className="w-full accent-[#5A189A]"
                          />
                        </label>
                        <label className="space-y-1 text-xs">
                          <div className="flex justify-between">
                            <span className="text-[#5C6470]">Invoices / Month</span>
                            <span className="font-mono font-semibold text-[#1A1A1A]">
                              {simInvoices}
                            </span>
                          </div>
                          <input
                            type="range"
                            min={1}
                            max={40}
                            step={1}
                            value={simInvoices}
                            onChange={(e) => setSimInvoices(Number(e.target.value))}
                            className="w-full accent-[#5A189A]"
                          />
                        </label>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3 border-t border-[#F0F1F4] text-xs">
                        <div>
                          <div className="text-[#5C6470]">Legacy Bank / Mo</div>
                          <div className="text-base font-bold font-mono tabular-nums text-[#DC2626]">
                            ${legacyMonthly.toLocaleString()}
                          </div>
                        </div>
                        <div>
                          <div className="text-[#5C6470]">Optimized Rail / Mo</div>
                          <div className="text-base font-bold font-mono tabular-nums text-[#16A34A]">
                            ${jpslMonthly.toLocaleString()}
                          </div>
                        </div>
                        <div>
                          <div className="text-[#5C6470]">Annual Savings (USD)</div>
                          <div className="text-base font-bold font-mono tabular-nums text-[#9A6F18]">
                            ${simAnnualUsd.toLocaleString()}
                          </div>
                        </div>
                        <div>
                          <div className="text-[#5C6470]">Annual Savings (INR)</div>
                          <div className="text-base font-bold font-mono tabular-nums text-[#1A1A1A]">
                            ₹{simAnnualInr.toLocaleString()}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {tab === 'provenance' && (
                <div className="space-y-3">
                  {dossier.discoverySources.map((src) => (
                    <div
                      key={src.sourceRecordId}
                      className="p-4 border border-[#E5E7EB] rounded-lg space-y-1.5 text-xs"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-sm text-[#1A1A1A]">{src.sourceName}</span>
                        <span className="font-mono text-[#5C6470]">{src.sourceCategory}</span>
                      </div>
                      <div className="font-mono text-[#5A189A] break-all">{src.sourceUrl}</div>
                      <pre className="p-2.5 bg-[#F9FAFB] border border-[#E5E7EB] rounded font-mono text-[11px] overflow-x-auto max-h-36">
                        {src.rawCardPayload}
                      </pre>
                    </div>
                  ))}
                  {dossier.discoverySources.length === 0 && (
                    <p className="text-sm text-[#5C6470]">No discovery provenance records stored.</p>
                  )}
                </div>
              )}

              {tab === 'crawl' && (
                <div className="space-y-3">
                  {dossier.crawlEvidence.map((ev) => (
                    <details
                      key={ev.evidenceId}
                      className="border border-[#E5E7EB] rounded-lg overflow-hidden"
                    >
                      <summary className="px-4 py-3 bg-[#F9FAFB] cursor-pointer flex items-center justify-between text-xs">
                        <div>
                          <span className="font-mono font-semibold text-[#5A189A]">{ev.subpath}</span>
                          <span className="text-[#5C6470] ml-2">{ev.pageTitle}</span>
                        </div>
                        <span className="font-mono text-[#5C6470]">
                          HTTP {ev.httpStatus} · {ev.extractedTextClean.length.toLocaleString()} chars
                        </span>
                      </summary>
                      <div className="p-4 space-y-2 text-xs">
                        <div className="font-mono text-[#5C6470] break-all">
                          SHA-256: {ev.sha256Hash}
                        </div>
                        <div className="flex flex-wrap gap-4 text-[#1A1A1A]">
                          <span>Currencies: {ev.currencies.join(', ') || 'None'}</span>
                          <span>Emails: {ev.emails.join(', ') || 'None'}</span>
                          <span>Phones: {(ev.phones || []).join(', ') || 'None'}</span>
                          <span>Tech: {ev.techStack.join(', ') || 'None'}</span>
                        </div>
                        {ev.legalMentions.length > 0 && (
                          <div className="text-[#1A1A1A]">
                            Legal mentions: {ev.legalMentions.join(' · ')}
                          </div>
                        )}
                        <div className="p-3 bg-[#F9FAFB] border border-[#E5E7EB] rounded max-h-56 overflow-y-auto whitespace-pre-wrap text-[11px] font-mono text-[#374151]">
                          {ev.extractedTextClean}
                        </div>
                      </div>
                    </details>
                  ))}
                  {dossier.crawlEvidence.length === 0 && (
                    <p className="text-sm text-[#5C6470]">No crawled pages stored yet.</p>
                  )}
                </div>
              )}

              {tab === 'gates' && (
                <div className="space-y-4">
                  {latestAudit ? (
                    <>
                      <div className="grid grid-cols-4 sm:grid-cols-7 gap-2 text-center">
                        {(
                          [
                            ['G1', latestAudit.g1Pass],
                            ['G2', latestAudit.g2Pass],
                            ['G3', latestAudit.g3Pass],
                            ['G4', latestAudit.g4Pass],
                            ['G5', latestAudit.g5Pass],
                            ['G6', latestAudit.g6Pass],
                            ['G7', latestAudit.g7Pass],
                          ] as const
                        ).map(([code, pass]) => (
                          <div
                            key={code}
                            className={`p-2.5 rounded border text-xs font-mono ${
                              pass
                                ? 'border-[#16A34A]/30 bg-[#16A34A]/5 text-[#16A34A]'
                                : 'border-[#DC2626]/30 bg-[#DC2626]/5 text-[#DC2626]'
                            }`}
                          >
                            <div className="font-bold">{code}</div>
                            <div>{pass ? 'PASS' : 'FAIL'}</div>
                          </div>
                        ))}
                      </div>

                      <div className="p-4 border border-[#E5E7EB] rounded-lg space-y-2 text-xs">
                        <div className="font-semibold text-sm text-[#1A1A1A]">
                          Rationale ({latestAudit.evaluationLayer})
                        </div>
                        <p className="text-sm text-[#5C6470]">{latestAudit.rationale}</p>
                        <div className="font-mono text-[#5C6470]">
                          Matched Signals: {latestAudit.matchedSignals.join(', ') || 'None'} ·
                          Triggered Exclusions:{' '}
                          <span className="text-[#DC2626]">
                            {latestAudit.triggeredExclusions.join(', ') || 'None'}
                          </span>
                        </div>
                        <div className="font-mono text-[#5C6470] pt-1 border-t border-[#F0F1F4]">
                          Model Provenance:{' '}
                          {latestAudit.usedFallback
                            ? `Fallback (${latestAudit.activeProvider}:${latestAudit.activeModel})`
                            : `Primary (${latestAudit.activeModel})`}{' '}
                          · {formatShortDateTime(latestAudit.createdAt)}
                        </div>
                      </div>

                      {latestAudit.citations.length > 0 && (
                        <div className="p-4 border border-[#E5E7EB] rounded-lg space-y-2">
                          <div className="text-xs font-semibold text-[#1A1A1A]">
                            Verbatim Web Citations
                          </div>
                          <ul className="list-disc pl-5 space-y-1 text-xs text-[#5C6470]">
                            {latestAudit.citations.map((c, idx) => (
                              <li key={idx}>{c}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </>
                  ) : (
                    <p className="text-sm text-[#5C6470]">No Phase 3 gate audits recorded yet.</p>
                  )}
                </div>
              )}

              {tab === 'registry' && (
                <div className="space-y-4">
                  {latestEnrich ? (
                    targeting.isPersonOnly && !mcaReport?.cin && !mcaReport?.llpin && !mcaReport?.gstin ? (
                      <div className="p-4 border border-[#E5E7EB] rounded-lg space-y-3 text-xs">
                        <h3 className="text-sm font-semibold text-[#1A1A1A]">
                          Direct Outreach Details
                        </h3>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <span className="text-[#5C6470]">Public Emails</span>
                            <div className="font-mono text-[#1A1A1A] mt-1 break-all">
                              {companyEmails.length > 0 ? companyEmails.join(', ') : 'None found'}
                            </div>
                          </div>
                          <div>
                            <span className="text-[#5C6470]">Mobile &amp; Phone Numbers</span>
                            <div className="font-mono text-[#1A1A1A] mt-1 break-words">
                              {companyPhones.length > 0 ? companyPhones.join(', ') : 'None found'}
                            </div>
                          </div>
                        </div>
                        {forumSources.length > 0 && (
                          <div className="pt-3 border-t border-[#F0F1F4]">
                            <span className="text-[#5C6470]">Sources Checked</span>
                            <div className="flex flex-wrap gap-1.5 mt-1.5">
                              {forumSources.map((src) => (
                                <span
                                  key={src}
                                  className="px-2 py-0.5 font-mono bg-[#F5F6F8] border border-[#E5E7EB] text-[#374151] rounded"
                                >
                                  {src}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    ) : (
                    <div className="p-4 border border-[#E5E7EB] rounded-lg space-y-4 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#F0F1F4]">
                        <div className="flex items-center gap-2">
                          <Building2 className="w-4 h-4 text-[#5A189A]" />
                          <h3 className="text-sm font-semibold text-[#1A1A1A]">
                            MCA &amp; Legal Entity Master Data
                          </h3>
                          {mcaReport?.confidence && (
                            <span
                              className={`px-2 py-0.5 text-[11px] font-mono font-semibold rounded border ${
                                mcaReport.confidence === 'HIGH'
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  : mcaReport.confidence === 'MEDIUM'
                                    ? 'bg-amber-50 text-amber-800 border-amber-200'
                                    : 'bg-red-50 text-red-700 border-red-200'
                              }`}
                            >
                              {mcaReport.confidence} CONFIDENCE
                            </span>
                          )}
                        </div>
                        {mcaReport && (
                          <button
                            type="button"
                            onClick={async () => {
                              const ok = await copyTextSafe(JSON.stringify(mcaReport, null, 2));
                              if (ok) {
                                setCopiedMcaJson(true);
                                window.setTimeout(() => setCopiedMcaJson(false), 2000);
                              }
                            }}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium border border-[#E5E7EB] rounded-md text-[#1A1A1A] hover:bg-[#F5F6F8]"
                          >
                            {copiedMcaJson ? (
                              <>
                                <Check className="w-3.5 h-3.5 text-[#16A34A]" />
                                Copied JSON
                              </>
                            ) : (
                              <>
                                <Copy className="w-3.5 h-3.5 text-[#5C6470]" />
                                Copy MCA JSON
                              </>
                            )}
                          </button>
                        )}
                      </div>

                      {isMcaStatusFlagged && (
                        <div className="p-3 rounded-md border border-red-200 bg-red-50 flex items-start gap-2 text-red-900">
                          <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                          <div>
                            <span className="font-semibold">
                              Flagged Entity Status: {effectiveCompanyStatus || 'Non-Active'}
                            </span>
                            <span className="block text-[11px] text-red-800 mt-0.5">
                              Company status is not Active on MCA records. Review before proceeding.
                            </span>
                          </div>
                        </div>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <span className="text-[#5C6470]">Registered Legal Entity</span>
                          <div className="font-semibold text-[#1A1A1A] mt-0.5">
                            {mcaReport?.legal_name || latestEnrich.legalName || 'Not verified'}
                          </div>
                          {(() => {
                            const href = normalizeExternalHref(
                              mcaReport?.sources?.legal_name || latestEnrich.legalNameSourceUrl,
                            );
                            if (!href) return null;
                            return (
                              <a
                                href={href}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-[11px] text-[#5A189A] hover:underline mt-0.5 break-all"
                              >
                                Legal Name Source
                                <ExternalLink className="w-3 h-3 shrink-0" />
                              </a>
                            );
                          })()}
                        </div>
                        <div>
                          <span className="text-[#5C6470]">Entity Type</span>
                          <div className="font-medium text-[#1A1A1A] mt-0.5">
                            {mcaReport?.entity_type || latestEnrich.entityType || 'Unknown'}
                          </div>
                        </div>

                        <div>
                          <span className="text-[#5C6470]">CIN (21-Char)</span>
                          <div className="font-mono font-semibold text-[#1A1A1A] mt-0.5">
                            {mcaReport?.cin ||
                              (mcaReport?.confidence === 'LOW'
                                ? 'Left empty (Low Confidence)'
                                : latestEnrich.cin || 'Not publicly verified')}
                          </div>
                          {(() => {
                            const href = normalizeExternalHref(
                              mcaReport?.sources?.cin || latestEnrich.cinSourceUrl,
                            );
                            if (!href) return null;
                            return (
                              <a
                                href={href}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-[11px] text-[#5A189A] hover:underline mt-0.5 break-all"
                              >
                                CIN Source
                                <ExternalLink className="w-3 h-3 shrink-0" />
                              </a>
                            );
                          })()}
                        </div>
                        <div>
                          <span className="text-[#5C6470]">LLPIN</span>
                          <div className="font-mono text-[#1A1A1A] mt-0.5">
                            {mcaReport?.llpin || latestEnrich.llpin || '—'}
                          </div>
                        </div>

                        <div>
                          <span className="text-[#5C6470]">GSTIN</span>
                          <div className="font-mono text-[#1A1A1A] mt-0.5">
                            {mcaReport?.gstin || latestEnrich.gstin || '—'}
                          </div>
                        </div>
                        <div>
                          <span className="text-[#5C6470]">Company PAN</span>
                          <div className="font-mono text-[#1A1A1A] mt-0.5">
                            {mcaReport?.pan || latestEnrich.pan || '—'}
                          </div>
                        </div>

                        <div>
                          <span className="text-[#5C6470]">Company Status</span>
                          <div
                            className={`font-semibold mt-0.5 ${
                              isMcaStatusFlagged
                                ? 'text-[#DC2626]'
                                : effectiveCompanyStatus.toLowerCase() === 'active'
                                  ? 'text-[#16A34A]'
                                  : 'text-[#1A1A1A]'
                            }`}
                          >
                            {effectiveCompanyStatus || 'Unverified'}
                          </div>
                        </div>
                        <div>
                          <span className="text-[#5C6470]">Incorporation Date</span>
                          <div className="font-mono text-[#1A1A1A] mt-0.5">
                            {mcaReport?.incorporation_date || latestEnrich.incorporationDate || '—'}
                          </div>
                        </div>

                        <div>
                          <span className="text-[#5C6470]">RoC / State</span>
                          <div className="text-[#1A1A1A] mt-0.5">
                            {[mcaReport?.roc || latestEnrich.rocState, mcaReport?.state || latestEnrich.state]
                              .filter(Boolean)
                              .join(' · ') || '—'}
                          </div>
                        </div>
                        <div>
                          <span className="text-[#5C6470]">Company Class</span>
                          <div className="text-[#1A1A1A] mt-0.5">
                            {mcaReport?.company_class || latestEnrich.companyClass || '—'}
                          </div>
                        </div>

                        <div>
                          <span className="text-[#5C6470]">Authorised Capital (INR)</span>
                          <div className="font-mono text-[#1A1A1A] mt-0.5">
                            {formatInrCapital(
                              mcaReport?.authorised_capital_inr ?? latestEnrich.authorisedCapitalInr,
                            )}
                          </div>
                        </div>
                        <div>
                          <span className="text-[#5C6470]">Paid-Up Capital (INR)</span>
                          <div className="font-mono text-[#1A1A1A] mt-0.5">
                            {formatInrCapital(
                              mcaReport?.paid_up_capital_inr ?? latestEnrich.paidUpCapitalInr,
                              latestEnrich.paidUpCapital,
                            )}
                          </div>
                        </div>

                        <div>
                          <span className="text-[#5C6470]">NIC Code / Industry</span>
                          <div className="text-[#1A1A1A] mt-0.5">
                            {[
                              mcaReport?.nic_code || latestEnrich.nicCode,
                              mcaReport?.industry || latestEnrich.industry,
                            ]
                              .filter(Boolean)
                              .join(' · ') || '—'}
                          </div>
                        </div>
                        <div>
                          <span className="text-[#5C6470]">MCA Email on Record</span>
                          <div className="font-mono text-[#1A1A1A] mt-0.5 break-all">
                            {mcaReport?.mca_email || latestEnrich.mcaEmail || '—'}
                          </div>
                        </div>

                        {(mcaReport?.registered_address || latestEnrich.registeredAddress) && (
                          <div className="sm:col-span-2">
                            <span className="text-[#5C6470]">Registered Address</span>
                            <div className="text-[#1A1A1A] mt-0.5 leading-relaxed">
                              {mcaReport?.registered_address || latestEnrich.registeredAddress}
                            </div>
                          </div>
                        )}

                        <div>
                          <span className="text-[#5C6470]">Annual Turnover</span>
                          <div className="font-mono font-semibold text-[#5A189A] mt-0.5">
                            {annualTurnover}
                          </div>
                        </div>
                        <div>
                          <span className="text-[#5C6470]">Turnover Source</span>
                          <div className="text-[#1A1A1A] mt-0.5">
                            {turnoverSource || 'Not publicly reported'}
                          </div>
                        </div>
                      </div>

                      {mcaReport && mcaReport.directors.length > 0 && (
                        <div className="pt-3 border-t border-[#F0F1F4] space-y-2">
                          <div className="font-semibold text-[#1A1A1A]">
                            MCA Directors ({mcaReport.directors.length})
                          </div>
                          <div className="divide-y divide-[#F0F1F4] border border-[#E5E7EB] rounded-md">
                            {mcaReport.directors.map((d, idx) => (
                              <div
                                key={`${d.name}-${d.din}-${idx}`}
                                className="px-3 py-2 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 bg-[#F9FAFB]"
                              >
                                <div>
                                  <span className="font-medium text-[#1A1A1A]">{d.name}</span>
                                  {d.designation && (
                                    <span className="text-[#5C6470] ml-2">· {d.designation}</span>
                                  )}
                                </div>
                                <span className="font-mono text-[#5C6470]">
                                  DIN: {d.din || 'Not listed'}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {mcaReport && mcaReport.candidates.length > 0 && (
                        <div className="pt-3 border-t border-[#F0F1F4] space-y-2">
                          <div className="font-semibold text-amber-900">
                            Possible Entity Candidates ({mcaReport.candidates.length})
                          </div>
                          <div className="overflow-x-auto border border-amber-200 rounded-md">
                            <table className="w-full text-left border-collapse text-[11px]">
                              <thead>
                                <tr className="bg-amber-50 text-amber-900 border-b border-amber-200">
                                  <th className="py-1.5 px-2.5 font-semibold">Legal Name</th>
                                  <th className="py-1.5 px-2.5 font-semibold">CIN</th>
                                  <th className="py-1.5 px-2.5 font-semibold">Reason</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-amber-100 bg-white">
                                {mcaReport.candidates.map((cand, idx) => (
                                  <tr key={`${cand.legal_name}-${cand.cin}-${idx}`}>
                                    <td className="py-1.5 px-2.5 font-medium text-[#1A1A1A]">
                                      {cand.legal_name || '—'}
                                    </td>
                                    <td className="py-1.5 px-2.5 font-mono text-[#5C6470]">
                                      {cand.cin || '—'}
                                    </td>
                                    <td className="py-1.5 px-2.5 text-[#5C6470]">
                                      {cand.reason || '—'}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      )}

                      {(mcaReport?.notes || latestEnrich.mcaNotes) && (
                        <div className="pt-3 border-t border-[#F0F1F4]">
                          <span className="text-[#5C6470]">MCA Verification Notes</span>
                          <p className="text-[#374151] mt-1 leading-relaxed">
                            {mcaReport?.notes || latestEnrich.mcaNotes}
                          </p>
                        </div>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t border-[#F0F1F4]">
                        <div>
                          <span className="text-[#5C6470]">Company Emails (Website &amp; Forums)</span>
                          <div className="font-mono text-[#1A1A1A] mt-1 break-all">
                            {companyEmails.length > 0 ? companyEmails.join(', ') : 'None found'}
                          </div>
                        </div>
                        <div>
                          <span className="text-[#5C6470]">Mobile &amp; Phone Numbers</span>
                          <div className="font-mono text-[#1A1A1A] mt-1 break-words">
                            {companyPhones.length > 0 ? companyPhones.join(', ') : 'None found'}
                          </div>
                        </div>
                      </div>

                      {forumSources.length > 0 && (
                        <div className="pt-3 border-t border-[#F0F1F4]">
                          <span className="text-[#5C6470]">Public Forums &amp; Registries Scraped</span>
                          <div className="flex flex-wrap gap-1.5 mt-1.5">
                            {forumSources.map((src) => (
                              <span
                                key={src}
                                className="px-2 py-0.5 font-mono bg-[#F5F6F8] border border-[#E5E7EB] text-[#374151] rounded"
                              >
                                {src}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                    )
                  ) : isQualified ? (
                    <div className="p-4 border border-amber-200 bg-amber-50/60 rounded-lg flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                      <p className="text-xs text-amber-900">
                        {targeting.isPersonOnly
                          ? 'Not yet enriched. Click Enrich to verify this person’s email, mobile number, personal LinkedIn ID, and category details.'
                          : 'Not yet enriched. Click Enrich to scrape public registries & forums (ZaubaCorp, Tofler, IndiaMART, Justdial, Clutch, AmbitionBox, Reddit, GitHub) for email, mobile numbers, annual turnover, and personal LinkedIn IDs of actual people.'}
                      </p>
                      {canRun && onEnrichLeadDirect && (
                        <button
                          type="button"
                          disabled={isEnriching || isPipelineRunning}
                          onClick={() => onEnrichLeadDirect(lead)}
                          className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-50 whitespace-nowrap shrink-0"
                        >
                          {isEnriching ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Sparkles className="w-3.5 h-3.5" />
                          )}
                          {isEnriching ? 'Enriching...' : 'Enrich'}
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="p-4 border border-[#E5E7EB] bg-[#F9FAFB] rounded-lg text-xs text-[#5C6470]">
                      Enrichment is only available for qualified leads (Top Match / Good Match). Use <strong>Re-Check Website</strong> if this company has updated its website.
                    </div>
                  )}

                  <div className="space-y-2">
                    <h3 className="text-sm font-semibold text-[#1A1A1A]">
                      Contact Details ({dossier.contacts.length})
                    </h3>
                    {dossier.contacts.map((c) => (
                      <div
                        key={c.contactId}
                        className="p-3.5 border border-[#E5E7EB] rounded-lg flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="font-semibold text-sm text-[#1A1A1A]">{c.fullName}</div>
                          <div className="text-[#5C6470]">
                            <span className="text-[#5A189A] font-medium">{c.normalizedRole}</span>
                            {c.rawTitle && c.rawTitle !== c.normalizedRole ? ` · ${c.rawTitle}` : ''}
                          </div>
                          {(() => {
                            const contactHref = normalizeExternalHref(c.linkedinUrl);
                            if (!contactHref) return null;
                            const personalHandle = extractPersonalLinkedInHandle(contactHref);
                            return (
                              <a
                                href={contactHref}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1.5 text-[#5A189A] font-medium hover:underline break-all"
                              >
                                {/linkedin\.com/i.test(contactHref) && (
                                  <Linkedin className="w-3.5 h-3.5 shrink-0" />
                                )}
                                {personalHandle ? (
                                  <span className="font-mono">in/{personalHandle}</span>
                                ) : /linkedin\.com\/company/i.test(contactHref) ? (
                                  'Open Company LinkedIn Page'
                                ) : /linkedin\.com/i.test(contactHref) ? (
                                  'Open LinkedIn Page'
                                ) : /google\.[^/]+\/maps|g\.page|maps\.app\.goo\.gl/i.test(contactHref) ? (
                                  'Open Google Business Profile'
                                ) : (
                                  'Open Contact Us Page'
                                )}
                                <ExternalLink className="w-3 h-3 shrink-0" />
                              </a>
                            );
                          })()}
                          {c.sourceNote && (
                            <div className="text-[11px] text-[#8A929E] break-words">
                              {c.sourceNote}
                            </div>
                          )}
                        </div>
                        <div className="sm:text-right font-mono shrink-0 space-y-0.5">
                          <div className="text-[#1A1A1A] break-all">{c.email || '—'}</div>
                          {c.phone && <div className="text-[#5A189A] font-medium">{c.phone}</div>}
                          <div className="text-[#5C6470]">
                            {c.emailConfidence === 'verified'
                              ? 'Verified Email'
                              : c.emailConfidence === 'accept_all'
                                ? 'Catch-All Inbox'
                                : c.emailConfidence === 'unverified'
                                  ? 'Unverified Email'
                                  : c.emailConfidence === 'no_mx'
                                    ? 'No MX Record'
                                    : 'No Email (Use Link/Phone)'}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {tab === 'mcp' && (
                <div className="space-y-5">
                  {/* Lead Lifecycle Stage & CRM Tracking */}
                  <div className="p-4 border border-[#E5E7EB] rounded-lg space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold text-[#1A1A1A]">
                          Lead Lifecycle Stage
                        </h3>
                        <p className="text-xs text-[#5C6470]">
                          Track progression from harvested prospect through active outreach, commercial proposal, and closed-won conversion.
                        </p>
                      </div>
                      <span
                        className={`text-xs font-mono font-semibold ${
                          LIFECYCLE_STAGE_MAP[lifecycleStageDraft]?.colorClass || 'text-[#1A1A1A]'
                        }`}
                      >
                        {LIFECYCLE_STAGE_MAP[lifecycleStageDraft]?.label || lifecycleStageDraft}
                      </span>
                    </div>

                    <div className="grid grid-cols-3 sm:grid-cols-5 gap-1.5">
                      {LEAD_LIFECYCLE_STAGES.map((st) => {
                        const active = lifecycleStageDraft === st.stage;
                        return (
                          <button
                            key={st.stage}
                            type="button"
                            disabled={!canRun}
                            onClick={() => setLifecycleStageDraft(st.stage)}
                            className={`px-2 py-2 text-xs rounded-md border text-left transition-colors disabled:opacity-60 ${
                              active
                                ? 'border-[#5A189A] bg-[#5A189A]/[0.07] text-[#5A189A] font-semibold'
                                : 'border-[#E5E7EB] bg-white text-[#5C6470] hover:text-[#1A1A1A] hover:bg-[#F9FAFB]'
                            }`}
                          >
                            <div className="text-[10px] font-mono opacity-75">
                              {String(st.order).padStart(2, '0')}
                            </div>
                            <div className="truncate">{st.shortLabel}</div>
                          </button>
                        );
                      })}
                    </div>

                    <div className="grid grid-cols-1 gap-3 text-xs">
                      <label className="space-y-1">
                        <span className="font-medium text-[#1A1A1A]">CRM Deal / Record URL</span>
                        <div className="flex items-center gap-2">
                          <input
                            type="url"
                            disabled={!canRun}
                            value={crmUrlDraft}
                            onChange={(e) => setCrmUrlDraft(e.target.value)}
                            placeholder="https://app.hubspot.com/contacts/... or Zoho / Salesforce URL"
                            className="flex-1 px-3 py-2 font-mono border border-[#E5E7EB] rounded-md text-[#1A1A1A] focus:outline-none focus:border-[#5A189A] disabled:bg-[#F9FAFB]"
                          />
                          {normalizeExternalHref(crmUrlDraft) && (
                            <a
                              href={normalizeExternalHref(crmUrlDraft) || undefined}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-2.5 py-2 border border-[#E5E7EB] rounded-md text-[#5A189A] hover:bg-[#F5F6F8] whitespace-nowrap shrink-0"
                            >
                              Open
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                      </label>

                      <label className="space-y-1">
                        <span className="font-medium text-[#1A1A1A]">Lifecycle &amp; Account Notes</span>
                        <textarea
                          rows={2}
                          disabled={!canRun}
                          value={lifecycleNotesDraft}
                          onChange={(e) => setLifecycleNotesDraft(e.target.value)}
                          placeholder="Outreach response summary, next follow-up date, or stakeholder context..."
                          className="w-full px-3 py-2 border border-[#E5E7EB] rounded-md text-[#1A1A1A] focus:outline-none focus:border-[#5A189A] disabled:bg-[#F9FAFB]"
                        />
                      </label>
                    </div>

                    {canRun && onUpdateLifecycle && (
                      <div className="flex justify-end">
                        <button
                          type="button"
                          disabled={savingLifecycle}
                          onClick={async () => {
                            setSavingLifecycle(true);
                            try {
                              await onUpdateLifecycle(lead.leadId, {
                                lifecycleStage: lifecycleStageDraft,
                                lifecycleNotes: lifecycleNotesDraft.trim(),
                                crmExternalUrl: crmUrlDraft.trim(),
                              });
                            } finally {
                              setSavingLifecycle(false);
                            }
                          }}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-60"
                        >
                          {savingLifecycle ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Check className="w-3.5 h-3.5" />
                          )}
                          {savingLifecycle ? 'Saving...' : 'Save Lifecycle Update'}
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Run MCP Connector Tool on This Lead */}
                  <div className="p-4 border border-[#E5E7EB] rounded-lg space-y-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Plug className="w-4 h-4 text-[#5A189A]" />
                        <h3 className="text-sm font-semibold text-[#1A1A1A]">
                          Run MCP Connector on This Lead
                        </h3>
                      </div>
                      {onOpenMcpHub && (
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onOpenMcpHub();
                          }}
                          className="text-xs font-medium text-[#5A189A] hover:underline whitespace-nowrap"
                        >
                          Configure MCP Connectors →
                        </button>
                      )}
                    </div>

                    {availableMcpConnectors.length === 0 ? (
                      <div className="p-4 rounded-md bg-[#F9FAFB] border border-[#F0F1F4] text-xs text-[#5C6470] space-y-2">
                        <p>
                          No enabled MCP connectors are connected to this scope yet. Add HubSpot, Apollo, Firecrawl, Zoho CRM, Stripe, or a custom MCP server to enrich this lead or push it into your CRM.
                        </p>
                        {onOpenMcpHub && (
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onOpenMcpHub();
                            }}
                            className="px-3 py-1.5 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074]"
                          >
                            Open MCP Connectors Hub
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="space-y-3 text-xs">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <label className="space-y-1">
                            <span className="font-medium text-[#1A1A1A]">MCP Server</span>
                            <select
                              value={activeConnector?.connectorId || ''}
                              onChange={(e) => setSelectedConnectorId(e.target.value)}
                              className="w-full px-3 py-2 bg-white border border-[#E5E7EB] rounded-md text-[#1A1A1A]"
                            >
                              {availableMcpConnectors.map((c) => (
                                <option key={c.connectorId} value={c.connectorId}>
                                  {c.name} ({c.scopeId === 'ALL' ? 'All Scopes' : 'Scope'})
                                </option>
                              ))}
                            </select>
                          </label>

                          <label className="space-y-1">
                            <span className="font-medium text-[#1A1A1A]">Tool Name</span>
                            {activeConnectorTools.length > 0 ? (
                              <select
                                value={selectedToolName}
                                onChange={(e) => setSelectedToolName(e.target.value)}
                                className="w-full px-3 py-2 font-mono bg-white border border-[#E5E7EB] rounded-md text-[#1A1A1A]"
                              >
                                {activeConnectorTools.map((t) => (
                                  <option key={t.name} value={t.name}>
                                    {t.name}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <input
                                type="text"
                                value={selectedToolName}
                                onChange={(e) => setSelectedToolName(e.target.value)}
                                placeholder="e.g., enrich_organization, create_contact"
                                className="w-full px-3 py-2 font-mono border border-[#E5E7EB] rounded-md text-[#1A1A1A]"
                              />
                            )}
                          </label>
                        </div>

                        <label className="space-y-1 block">
                          <span className="font-medium text-[#1A1A1A]">
                            Optional Custom JSON Arguments (leave blank to auto-map lead fields)
                          </span>
                          <textarea
                            rows={2}
                            value={customArgsText}
                            onChange={(e) => {
                              setCustomArgsText(e.target.value);
                              setMcpArgsError('');
                            }}
                            placeholder='{"include_phones": true}'
                            className="w-full px-3 py-2 font-mono border border-[#E5E7EB] rounded-md text-[#1A1A1A]"
                          />
                          {mcpArgsError && (
                            <span className="text-[#DC2626] block">{mcpArgsError}</span>
                          )}
                        </label>

                        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                          <label className="inline-flex items-center gap-2 text-[#374151] cursor-pointer">
                            <input
                              type="checkbox"
                              checked={applySuggestedStage}
                              onChange={(e) => setApplySuggestedStage(e.target.checked)}
                              className="accent-[#5A189A]"
                            />
                            Apply suggested lifecycle stage if returned
                          </label>

                          {canRun && onRunMcpTool && activeConnector && (
                            <button
                              type="button"
                              disabled={runningMcp || !selectedToolName.trim()}
                              onClick={async () => {
                                let parsedArgs: Record<string, unknown> | undefined;
                                if (customArgsText.trim()) {
                                  try {
                                    const obj = JSON.parse(customArgsText.trim());
                                    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
                                      setMcpArgsError('Custom arguments must be a JSON object.');
                                      return;
                                    }
                                    parsedArgs = obj as Record<string, unknown>;
                                  } catch {
                                    setMcpArgsError('Invalid JSON syntax in custom arguments.');
                                    return;
                                  }
                                }
                                setRunningMcp(true);
                                setLastMcpResult(null);
                                try {
                                  const selectedToolMeta = activeConnectorTools.find(
                                    (t) => t.name === selectedToolName.trim(),
                                  );
                                  const res = await onRunMcpTool({
                                    lead,
                                    connector: activeConnector,
                                    toolName: selectedToolName.trim(),
                                    toolSchema: selectedToolMeta?.inputSchema,
                                    customArgs: parsedArgs,
                                    applySuggestedStage,
                                  });
                                  setLastMcpResult(res);
                                } finally {
                                  setRunningMcp(false);
                                }
                              }}
                              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-50 whitespace-nowrap"
                            >
                              {runningMcp ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Play className="w-3.5 h-3.5" />
                              )}
                              {runningMcp ? 'Running MCP Tool...' : 'Run MCP Tool'}
                            </button>
                          )}
                        </div>

                        {lastMcpResult && (
                          <div
                            className={`p-3 rounded-md border space-y-2 ${
                              lastMcpResult.ok
                                ? 'bg-emerald-50/70 border-emerald-200 text-emerald-950'
                                : 'bg-red-50 border-red-200 text-red-900'
                            }`}
                          >
                            <div className="flex items-center justify-between font-mono text-[11px]">
                              <span className="font-semibold">
                                {lastMcpResult.ok ? 'WORKED' : 'FAILED'} · {lastMcpResult.toolName}
                              </span>
                              <span>{lastMcpResult.durationMs}ms</span>
                            </div>
                            <p className="text-xs leading-relaxed">{lastMcpResult.summary}</p>
                            {lastMcpResult.extracted &&
                              (lastMcpResult.extracted.emails.length > 0 ||
                                lastMcpResult.extracted.phones.length > 0 ||
                                lastMcpResult.extracted.contacts.length > 0 ||
                                lastMcpResult.extracted.crmExternalUrl) && (
                                <div className="text-[11px] font-mono pt-1.5 border-t border-current/15 space-y-0.5">
                                  {lastMcpResult.extracted.emails.length > 0 && (
                                    <div>Emails: {lastMcpResult.extracted.emails.join(', ')}</div>
                                  )}
                                  {lastMcpResult.extracted.phones.length > 0 && (
                                    <div>Phones: {lastMcpResult.extracted.phones.join(', ')}</div>
                                  )}
                                  {lastMcpResult.extracted.contacts.length > 0 && (
                                    <div>
                                      Contacts added: {lastMcpResult.extracted.contacts.length}
                                    </div>
                                  )}
                                  {lastMcpResult.extracted.crmExternalUrl && (
                                    <div className="break-all">
                                      CRM URL: {lastMcpResult.extracted.crmExternalUrl}
                                    </div>
                                  )}
                                </div>
                              )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* MCP Execution History */}
                  <div className="space-y-2">
                    <h3 className="text-sm font-semibold text-[#1A1A1A]">
                      MCP Execution History ({dossier.mcpExecutions.length})
                    </h3>
                    {dossier.mcpExecutions.length === 0 ? (
                      <p className="text-xs text-[#5C6470]">
                        No MCP tool executions recorded for this lead yet.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {dossier.mcpExecutions.map((ex) => (
                          <div
                            key={ex.executionId}
                            className="p-3 border border-[#E5E7EB] rounded-lg space-y-1 text-xs"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 font-mono">
                              <div>
                                <span
                                  className={
                                    ex.status === 'WORKED'
                                      ? 'text-[#16A34A] font-semibold'
                                      : 'text-[#DC2626] font-semibold'
                                  }
                                >
                                  {ex.status}
                                </span>
                                <span className="text-[#1A1A1A] font-semibold ml-2">
                                  {ex.connectorName}
                                </span>
                                <span className="text-[#5C6470] ml-1.5">· {ex.toolName}</span>
                              </div>
                              <span className="text-[11px] text-[#5C6470]">
                                {ex.durationMs}ms · {formatShortDateTime(ex.createdAt)}
                              </span>
                            </div>
                            <p className="text-[#374151] leading-relaxed">{ex.summary}</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

