import {
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  Globe,
  Layers,
  Linkedin,
  Loader2,
  Mail,
  Phone,
  Swords,
} from 'lucide-react';
import { Fragment, useMemo, useState } from 'react';
import { toDateSafe } from '../lib/firestoreStore.ts';
import {
  buildCompanyContactRows,
  type CompanyContactRow,
} from '../shared/companyContacts.ts';
import type {
  HarvestScopeRecord,
  LeadContactRecord,
  LeadMasterRecord,
  PipelineRunRecord,
  UrlFilterState,
} from '../shared/types.ts';
import { SharedFilterBar } from './SharedFilterBar.tsx';

interface ContactsExportViewProps {
  contacts: LeadContactRecord[];
  leads: LeadMasterRecord[];
  scopes: HarvestScopeRecord[];
  runs: PipelineRunRecord[];
  activeScopeId?: string;
  filters: UrlFilterState;
  activeFilterCount: number;
  canDownload?: boolean;
  isAdmin?: boolean;
  onUpdateFilters: (patch: Partial<UrlFilterState>) => void;
  onResetFilters: () => void;
  onCopyLink: () => Promise<boolean>;
  onSelectLead: (lead: LeadMasterRecord) => void;
  onExportXlsx: (
    leadsToExport: LeadMasterRecord[],
    contactsToExport: LeadContactRecord[],
  ) => Promise<void>;
  onExportAllScopesXlsx?: () => Promise<void>;
}

function channelLinkMeta(
  rawUrl?: string,
): { href: string; label: string; isLinkedIn: boolean; isPersonalLinkedIn: boolean } | null {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed || /^(javascript|data|vbscript):/i.test(trimmed)) return null;
  let url = trimmed;
  if (!/^https?:\/\//i.test(url)) {
    const cleaned = url.replace(/^\/+/, '');
    if (!cleaned || !cleaned.includes('.')) return null;
    url = `https://${cleaned}`;
  }
  const personalMatch = url.match(/linkedin\.com\/in\/([^/?#]+)/i);
  if (personalMatch?.[1]) {
    let handle = personalMatch[1].replace(/\/+$/, '');
    try {
      handle = decodeURIComponent(handle);
    } catch {
      // keep raw handle
    }
    return { href: url, label: `in/${handle}`, isLinkedIn: true, isPersonalLinkedIn: true };
  }
  if (/linkedin\.com\/company\//i.test(url)) {
    return { href: url, label: 'Company LinkedIn', isLinkedIn: true, isPersonalLinkedIn: false };
  }
  if (/linkedin\.com/i.test(url)) {
    return { href: url, label: 'LinkedIn', isLinkedIn: true, isPersonalLinkedIn: false };
  }
  if (/google\.[^/]+\/maps|maps\.google|g\.page|maps\.app\.goo\.gl/i.test(url)) {
    return { href: url, label: 'Google Business', isLinkedIn: false, isPersonalLinkedIn: false };
  }
  return { href: url, label: 'Contact Page', isLinkedIn: false, isPersonalLinkedIn: false };
}

function friendlyEmailStatus(confidence: string): { label: string; color: string } {
  switch (confidence) {
    case 'verified':
      return { label: 'Verified Email', color: 'text-[#16A34A]' };
    case 'unverified':
      return { label: 'Unverified Email', color: 'text-[#D97706]' };
    case 'accept_all':
      return { label: 'Company Inbox', color: 'text-[#5C6470]' };
    case 'no_mx':
      return { label: 'No MX Record', color: 'text-[#DC2626]' };
    default:
      return { label: 'Phone / Link Only', color: 'text-[#8A929E]' };
  }
}

export function ContactsExportView({
  contacts,
  leads,
  scopes,
  runs,
  activeScopeId,
  filters,
  activeFilterCount,
  canDownload = true,
  isAdmin = false,
  onUpdateFilters,
  onResetFilters,
  onCopyLink,
  onSelectLead,
  onExportXlsx,
  onExportAllScopesXlsx,
}: ContactsExportViewProps) {
  const [exporting, setExporting] = useState(false);
  const [exportingAll, setExportingAll] = useState(false);
  const [viewAllScopes, setViewAllScopes] = useState(false);
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});

  const effectiveScopeId =
    isAdmin && viewAllScopes ? '' : activeScopeId || filters.scopeId || scopes[0]?.scopeId || '';
  const activeScope = effectiveScopeId
    ? scopes.find((s) => s.scopeId === effectiveScopeId) || null
    : null;
  const scopedContacts = useMemo(
    () => (effectiveScopeId ? contacts.filter((c) => c.scopeId === effectiveScopeId) : contacts),
    [contacts, effectiveScopeId],
  );
  const scopedLeads = useMemo(
    () => (effectiveScopeId ? leads.filter((l) => l.scopeId === effectiveScopeId) : leads),
    [leads, effectiveScopeId],
  );
  const scopedRuns = useMemo(
    () => (effectiveScopeId ? runs.filter((r) => r.scopeId === effectiveScopeId) : runs),
    [runs, effectiveScopeId],
  );

  const companyRows = useMemo(
    () =>
      buildCompanyContactRows(scopedLeads, scopedContacts, {
        includeLeadsWithoutContacts: false,
        includeLeadsWithDirectChannels: true,
      }),
    [scopedLeads, scopedContacts],
  );

  const filteredCompanies = useMemo(() => {
    const latestRunId = scopedRuns[0]?.runId || '';
    return companyRows.filter((row: CompanyContactRow) => {
      if (filters.runId && filters.runId !== 'latest') {
        const matchesLeadRun = row.lead?.lastRunId === filters.runId;
        const matchesContactRun = row.contacts.some((c) => c.runId === filters.runId);
        if (!matchesLeadRun && !matchesContactRun) return false;
      }
      if (filters.runId === 'latest' && latestRunId) {
        const matchesLeadRun = row.lead?.lastRunId === latestRunId;
        const matchesContactRun = row.contacts.some((c) => c.runId === latestRunId);
        if (!matchesLeadRun && !matchesContactRun) return false;
      }
      if (filters.status && row.bestEmailConfidence !== filters.status) {
        const anyContactMatches = row.contacts.some((c) => c.emailConfidence === filters.status);
        if (!anyContactMatches) return false;
      }
      if (filters.q) {
        const q = filters.q.toLowerCase();
        const hay = [
          row.companyName,
          row.domain,
          row.city,
          row.lead?.legalName || '',
          row.lead?.cin || '',
          row.allContactsSummary,
          row.allEmails.join(' '),
          row.allPhones.join(' '),
          row.linkedinUrls.join(' '),
          (row.lead?.competitorTags || []).join(' '),
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (filters.dateFrom || filters.dateTo) {
        const dates = [
          toDateSafe(row.lead?.updatedAt),
          ...row.contacts.map((c) => toDateSafe(c.createdAt)),
        ].filter((d): d is Date => Boolean(d));
        if (dates.length > 0) {
          const matchesRange = dates.some((d) => {
            const iso = d.toISOString().slice(0, 10);
            if (filters.dateFrom && iso < filters.dateFrom) return false;
            if (filters.dateTo && iso > filters.dateTo) return false;
            return true;
          });
          if (!matchesRange) return false;
        }
      }
      return true;
    });
  }, [companyRows, scopedRuns, filters.runId, filters.status, filters.q, filters.dateFrom, filters.dateTo]);

  const totalFilteredContacts = useMemo(
    () => filteredCompanies.reduce((sum, row) => sum + row.contactsCount, 0),
    [filteredCompanies],
  );

  const toggleExpand = (companyKey: string) => {
    setExpandedKeys((prev) => ({ ...prev, [companyKey]: !prev[companyKey] }));
  };

  const handleDownload = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const leadsToExport: LeadMasterRecord[] = filteredCompanies
        .map((row) => row.lead)
        .filter((l): l is LeadMasterRecord => Boolean(l));
      const contactsToExport: LeadContactRecord[] = filteredCompanies.flatMap(
        (row) => row.contacts,
      );
      await onExportXlsx(leadsToExport, contactsToExport);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-3 sm:gap-4">
        <div className="min-w-0 flex-1">
          {activeScope && (
            <p className="text-xs font-medium text-[#5A189A] mb-0.5">
              Scope · {activeScope.name}
            </p>
          )}
          <h1 className="text-xl sm:text-2xl font-bold text-[#1A1A1A]">Contacts &amp; Export</h1>
          <p className="text-xs sm:text-sm text-[#5C6470]">
            Grouped by <strong className="text-[#1A1A1A]">Company</strong> (1 row per company) with all decision-makers, emails, phone numbers, and LinkedIn links rolled up for Excel export.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {isAdmin && (
            <button
              type="button"
              onClick={() => setViewAllScopes((v) => !v)}
              className={`w-full sm:w-auto inline-flex items-center justify-center gap-1.5 h-9 px-3.5 text-xs font-medium rounded-md border whitespace-nowrap ${
                viewAllScopes
                  ? 'bg-[#5A189A] text-white border-[#5A189A]'
                  : 'bg-white text-[#1A1A1A] border-[#E5E7EB] hover:bg-[#F5F6F8]'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              {viewAllScopes ? 'All Scopes Active' : 'View All Scopes'}
            </button>
          )}
          {isAdmin && canDownload && onExportAllScopesXlsx && (
            <button
              type="button"
              disabled={exportingAll || leads.length === 0}
              onClick={async () => {
                if (exportingAll) return;
                setExportingAll(true);
                try {
                  await onExportAllScopesXlsx();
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
              {exportingAll ? 'Exporting All...' : 'Download All Scopes (.xlsx)'}
            </button>
          )}
          {canDownload && (
            <button
              type="button"
              disabled={exporting || filteredCompanies.length === 0}
              onClick={handleDownload}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 h-9 px-3.5 text-xs font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-60 whitespace-nowrap"
            >
              {exporting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              {exporting
                ? 'Downloading...'
                : `Export ${filteredCompanies.length} ${filteredCompanies.length === 1 ? 'Company' : 'Companies'}`}
            </button>
          )}
        </div>
      </div>

      <SharedFilterBar
        filters={filters}
        scopes={scopes}
        runs={scopedRuns}
        activeScopeId={effectiveScopeId}
        activeFilterCount={activeFilterCount}
        onUpdate={onUpdateFilters}
        onReset={onResetFilters}
        onCopyLink={onCopyLink}
        showScope
        showRun
        showStatus
        statusOptions={[
          { value: 'verified', label: 'Verified Email' },
          { value: 'unverified', label: 'Unverified Email' },
          { value: 'accept_all', label: 'Company Inbox' },
          { value: 'no_match', label: 'Phone / Link Only' },
        ]}
        showModelState={false}
        searchPlaceholder="Search company, domain, contact name, email, phone..."
      />

      {filteredCompanies.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#5C6470]">
          <span className="font-mono tabular-nums">
            <strong className="text-[#1A1A1A]">{filteredCompanies.length}</strong> unique{' '}
            {filteredCompanies.length === 1 ? 'company' : 'companies'} ·{' '}
            <strong className="text-[#1A1A1A]">{totalFilteredContacts}</strong> individual{' '}
            {totalFilteredContacts === 1 ? 'contact' : 'contacts'}
          </span>
          <span>Excel Sheet 1 exports 1 row per company; Sheet 2 includes individual contacts.</span>
        </div>
      )}

      <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-hidden">
        {/* Mobile Company-Keyed Cards */}
        <div className="md:hidden divide-y divide-[#F0F1F4]">
          {filteredCompanies.map((row) => {
            const expanded = Boolean(expandedKeys[row.companyKey]);
            const status = friendlyEmailStatus(row.bestEmailConfidence);
            const primaryLink = channelLinkMeta(row.linkedinUrls[0]);
            return (
              <div key={row.companyKey} className="p-4 space-y-2.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-semibold text-sm text-[#1A1A1A] truncate">
                      {row.companyName}
                    </div>
                    <div className="text-xs font-mono text-[#5C6470] truncate">
                      {row.domain || row.companyKey}
                      {row.city ? ` · ${row.city}` : ''}
                    </div>
                    {row.lead?.competitorTags && row.lead.competitorTags.length > 0 && (
                      <div className="flex flex-wrap gap-1 mt-1">
                        {row.lead.competitorTags.map((tag) => (
                          <span
                            key={tag}
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-semibold bg-[#FFFBEB] text-[#B45309] border border-[#F59E0B]/40 rounded"
                          >
                            <Swords className="w-2.5 h-2.5 shrink-0" />
                            Works with: {tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  {row.lead && (
                    <button
                      type="button"
                      onClick={() => onSelectLead(row.lead!)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium border border-[#E5E7EB] text-[#5A189A] rounded-md shrink-0 whitespace-nowrap"
                    >
                      Details
                      <ExternalLink className="w-3 h-3" />
                    </button>
                  )}
                </div>

                {row.primaryContactName && (
                  <div className="text-xs text-[#1A1A1A]">
                    <span className="font-medium">{row.primaryContactName}</span>
                    {row.primaryContactRole && (
                      <span className="text-[#5A189A]"> · {row.primaryContactRole}</span>
                    )}
                    {row.contactsCount > 1 && (
                      <button
                        type="button"
                        onClick={() => toggleExpand(row.companyKey)}
                        className="ml-2 font-medium text-[#5A189A] hover:underline"
                      >
                        {expanded ? 'Hide contacts' : `+${row.contactsCount - 1} more`}
                      </button>
                    )}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs pt-2 border-t border-[#F5F6F8]">
                  {row.primaryEmail && (
                    <a
                      href={`mailto:${row.primaryEmail}`}
                      className="inline-flex items-center gap-1 font-mono text-[#1A1A1A] hover:text-[#5A189A] break-all"
                    >
                      <Mail className="w-3.5 h-3.5 text-[#5C6470] shrink-0" />
                      {row.primaryEmail}
                    </a>
                  )}
                  {row.allEmails.length > 1 && (
                    <span className="font-mono text-[11px] text-[#5C6470]">
                      +{row.allEmails.length - 1} email{row.allEmails.length - 1 === 1 ? '' : 's'}
                    </span>
                  )}
                  {row.primaryPhone && (
                    <a
                      href={`tel:${row.primaryPhone.replace(/\s+/g, '')}`}
                      className="inline-flex items-center gap-1 font-mono text-[#5A189A] hover:underline"
                    >
                      <Phone className="w-3.5 h-3.5 shrink-0" />
                      {row.primaryPhone}
                    </a>
                  )}
                  {primaryLink && (
                    <a
                      href={primaryLink.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-medium text-[#5A189A] hover:underline"
                    >
                      {primaryLink.isLinkedIn ? (
                        <Linkedin className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <Globe className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span className={primaryLink.isPersonalLinkedIn ? 'font-mono' : ''}>
                        {primaryLink.label}
                      </span>
                    </a>
                  )}
                  <span className={`font-medium ${status.color}`}>· {status.label}</span>
                </div>

                {expanded && row.contacts.length > 0 && (
                  <div className="mt-2 pt-2 border-t border-[#E5E7EB] space-y-2 bg-[#FAFAFB] -mx-4 px-4 py-2.5">
                    {row.contacts.map((c) => {
                      const cLink = channelLinkMeta(c.linkedinUrl);
                      return (
                        <div key={c.contactId} className="text-xs space-y-0.5">
                          <div className="font-semibold text-[#1A1A1A]">
                            {c.fullName}{' '}
                            <span className="font-normal text-[#5A189A]">· {c.normalizedRole}</span>
                          </div>
                          <div className="flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[11px] text-[#5C6470]">
                            {c.email && <span>{c.email}</span>}
                            {c.phone && <span>{c.phone}</span>}
                            {cLink && (
                              <a
                                href={cLink.href}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-[#5A189A] hover:underline"
                              >
                                {cLink.label}
                              </a>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}

          {filteredCompanies.length === 0 && (
            <div className="py-10 px-4 text-center text-sm text-[#5C6470]">
              No companies with contacts found yet. Click <strong>Run</strong> to find leads or click{' '}
              <strong>Enrich</strong> on your qualified leads.
            </div>
          )}
        </div>

        {/* Desktop Company-Keyed Table */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E5E7EB] bg-[#F9FAFB] text-xs font-medium text-[#5C6470]">
                <th className="py-2.5 px-4">Company (Key)</th>
                <th className="py-2.5 px-3">Contacts &amp; Roles</th>
                <th className="py-2.5 px-3">Emails</th>
                <th className="py-2.5 px-3">Phones / Mobile</th>
                <th className="py-2.5 px-3">LinkedIn / Contact Page</th>
                <th className="py-2.5 px-4 text-right">Lead</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F0F1F4] text-sm">
              {filteredCompanies.map((row) => {
                const expanded = Boolean(expandedKeys[row.companyKey]);
                const canExpand = row.contacts.length > 1;
                const status = friendlyEmailStatus(row.bestEmailConfidence);
                const primaryLink = channelLinkMeta(row.linkedinUrls[0]);

                return (
                  <Fragment key={row.companyKey}>
                    <tr className="hover:bg-[#F9FAFB] transition-colors align-top">
                      <td className="py-3 px-4 min-w-[200px] max-w-[260px]">
                        <div className="flex items-start gap-2">
                          {canExpand ? (
                            <button
                              type="button"
                              onClick={() => toggleExpand(row.companyKey)}
                              aria-label={expanded ? 'Collapse company contacts' : 'Expand company contacts'}
                              className="mt-0.5 p-0.5 text-[#5C6470] hover:text-[#1A1A1A] rounded shrink-0"
                            >
                              {expanded ? (
                                <ChevronDown className="w-4 h-4" />
                              ) : (
                                <ChevronRight className="w-4 h-4" />
                              )}
                            </button>
                          ) : (
                            <span className="w-5 shrink-0" />
                          )}
                          <div className="min-w-0">
                            <div className="font-semibold text-[#1A1A1A] break-words">{row.companyName}</div>
                            <div className="text-xs font-mono text-[#5C6470] break-all">
                              {row.domain || row.companyKey}
                              {row.city ? ` · ${row.city}` : ''}
                            </div>
                            {row.lead?.competitorTags && row.lead.competitorTags.length > 0 && (
                              <div className="flex flex-wrap gap-1 mt-1">
                                {row.lead.competitorTags.map((tag) => (
                                  <span
                                    key={tag}
                                    className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-semibold bg-[#FFFBEB] text-[#B45309] border border-[#F59E0B]/40 rounded"
                                  >
                                    <Swords className="w-2.5 h-2.5 shrink-0" />
                                    Works with: {tag}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>

                      <td className="py-3 px-3">
                        {row.primaryContactName ? (
                          <div>
                            <div className="font-medium text-[#1A1A1A]">
                              {row.primaryContactName}
                            </div>
                            <div className="text-xs text-[#5A189A] font-medium">
                              {row.primaryContactRole}
                            </div>
                            {canExpand && (
                              <button
                                type="button"
                                onClick={() => toggleExpand(row.companyKey)}
                                className="mt-1 text-[11px] font-medium text-[#5C6470] hover:text-[#5A189A] hover:underline font-mono tabular-nums"
                              >
                                {expanded
                                  ? `Hide all ${row.contactsCount} contacts`
                                  : `+${row.contactsCount - 1} more contact${row.contactsCount - 1 === 1 ? '' : 's'}`}
                              </button>
                            )}
                          </div>
                        ) : (
                          <span className="text-xs text-[#8A929E]">Company-level channel</span>
                        )}
                      </td>

                      <td className="py-3 px-3 text-xs font-mono">
                        {row.primaryEmail ? (
                          <a
                            href={`mailto:${row.primaryEmail}`}
                            className="text-[#1A1A1A] hover:text-[#5A189A] hover:underline break-all"
                          >
                            {row.primaryEmail}
                          </a>
                        ) : (
                          <span className="text-[#8A929E]">—</span>
                        )}
                        <div className={`font-sans text-[11px] font-medium mt-0.5 ${status.color}`}>
                          {status.label}
                          {row.allEmails.length > 1 && (
                            <span className="font-mono text-[#5C6470] ml-1.5">
                              (+{row.allEmails.length - 1} more)
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="py-3 px-3 text-xs font-mono">
                        {row.primaryPhone ? (
                          <div>
                            <a
                              href={`tel:${row.primaryPhone.replace(/\s+/g, '')}`}
                              className="text-[#5A189A] font-medium hover:underline whitespace-nowrap"
                            >
                              {row.primaryPhone}
                            </a>
                            {row.allPhones.length > 1 && (
                              <div className="text-[11px] text-[#5C6470] mt-0.5">
                                +{row.allPhones.length - 1} more
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-[#8A929E]">—</span>
                        )}
                      </td>

                      <td className="py-3 px-3 text-xs">
                        {primaryLink ? (
                          <div>
                            <a
                              href={primaryLink.href}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 font-medium text-[#5A189A] hover:underline"
                            >
                              {primaryLink.isLinkedIn ? (
                                <Linkedin className="w-3.5 h-3.5 shrink-0" />
                              ) : (
                                <Globe className="w-3.5 h-3.5 shrink-0" />
                              )}
                              <span className={primaryLink.isPersonalLinkedIn ? 'font-mono' : ''}>
                                {primaryLink.label}
                              </span>
                              <ExternalLink className="w-3 h-3 shrink-0" />
                            </a>
                            {row.linkedinUrls.length > 1 && (
                              <div className="text-[11px] font-mono text-[#5C6470] mt-0.5">
                                +{row.linkedinUrls.length - 1} more link
                                {row.linkedinUrls.length - 1 === 1 ? '' : 's'}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-[#8A929E]">—</span>
                        )}
                      </td>

                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        {row.lead && (
                          <button
                            type="button"
                            onClick={() => onSelectLead(row.lead!)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-[#5A189A] hover:underline"
                          >
                            View Lead
                            <ExternalLink className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </td>
                    </tr>

                    {expanded && canExpand && (
                      <tr className="bg-[#FAFAFB]">
                        <td colSpan={6} className="px-4 py-3 pl-11">
                          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#8A929E] mb-2">
                            All Contacts at {row.companyName} ({row.contactsCount})
                          </div>
                          <div className="border border-[#E5E7EB] rounded-md bg-white divide-y divide-[#F0F1F4]">
                            {row.contacts.map((c) => {
                              const cLink = channelLinkMeta(c.linkedinUrl);
                              const cStatus = friendlyEmailStatus(c.emailConfidence);
                              return (
                                <div
                                  key={c.contactId}
                                  className="px-3 py-2 grid grid-cols-12 gap-3 items-center text-xs"
                                >
                                  <div className="col-span-4 min-w-0">
                                    <div className="font-semibold text-[#1A1A1A] truncate">
                                      {c.fullName}
                                    </div>
                                    <div className="text-[11px] text-[#5A189A] truncate">
                                      {c.normalizedRole}
                                      {c.rawTitle && c.rawTitle !== c.normalizedRole
                                        ? ` · ${c.rawTitle}`
                                        : ''}
                                    </div>
                                  </div>
                                  <div className="col-span-3 font-mono min-w-0">
                                    {c.email ? (
                                      <a
                                        href={`mailto:${c.email}`}
                                        className="text-[#1A1A1A] hover:text-[#5A189A] hover:underline break-all"
                                      >
                                        {c.email}
                                      </a>
                                    ) : (
                                      <span className="text-[#8A929E]">—</span>
                                    )}
                                    <div className={`font-sans text-[10px] ${cStatus.color}`}>
                                      {cStatus.label}
                                    </div>
                                  </div>
                                  <div className="col-span-2 font-mono">
                                    {c.phone ? (
                                      <a
                                        href={`tel:${c.phone.replace(/\s+/g, '')}`}
                                        className="text-[#5A189A] hover:underline whitespace-nowrap"
                                      >
                                        {c.phone}
                                      </a>
                                    ) : (
                                      <span className="text-[#8A929E]">—</span>
                                    )}
                                  </div>
                                  <div className="col-span-3 min-w-0">
                                    {cLink ? (
                                      <a
                                        href={cLink.href}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="inline-flex items-center gap-1 text-[#5A189A] hover:underline truncate"
                                      >
                                        {cLink.isLinkedIn ? (
                                          <Linkedin className="w-3 h-3 shrink-0" />
                                        ) : (
                                          <Globe className="w-3 h-3 shrink-0" />
                                        )}
                                        <span className={cLink.isPersonalLinkedIn ? 'font-mono' : ''}>
                                          {cLink.label}
                                        </span>
                                      </a>
                                    ) : (
                                      <span className="text-[#8A929E]">—</span>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}

              {filteredCompanies.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-sm text-[#5C6470]">
                    No companies with contacts found yet. Click <strong>Run</strong> to find leads or
                    click <strong>Enrich</strong> on your qualified leads.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
