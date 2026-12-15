import { Download, ExternalLink, Globe, Linkedin, Loader2, Mail, Phone } from 'lucide-react';
import { useState } from 'react';
import { toDateSafe } from '../lib/firestoreStore.ts';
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
  onUpdateFilters: (patch: Partial<UrlFilterState>) => void;
  onResetFilters: () => void;
  onCopyLink: () => Promise<boolean>;
  onSelectLead: (lead: LeadMasterRecord) => void;
  onExportXlsx: (leadsToExport: LeadMasterRecord[], contactsToExport: LeadContactRecord[]) => Promise<void>;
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
    default:
      return { label: 'Use Phone / Link', color: 'text-[#8A929E]' };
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
  onUpdateFilters,
  onResetFilters,
  onCopyLink,
  onSelectLead,
  onExportXlsx,
}: ContactsExportViewProps) {
  const [exporting, setExporting] = useState(false);

  const effectiveScopeId = activeScopeId || filters.scopeId || scopes[0]?.scopeId || '';
  const activeScope = scopes.find((s) => s.scopeId === effectiveScopeId) || null;
  const scopedContacts = effectiveScopeId
    ? contacts.filter((c) => c.scopeId === effectiveScopeId)
    : contacts;
  const scopedLeads = effectiveScopeId
    ? leads.filter((l) => l.scopeId === effectiveScopeId)
    : leads;
  const scopedRuns = effectiveScopeId
    ? runs.filter((r) => r.scopeId === effectiveScopeId)
    : runs;

  const filtered = scopedContacts.filter((c) => {
    if (filters.runId && filters.runId !== 'latest' && c.runId !== filters.runId) return false;
    if (filters.runId === 'latest' && scopedRuns[0] && c.runId !== scopedRuns[0].runId) {
      return false;
    }
    if (filters.status && c.emailConfidence !== filters.status) return false;
    if (filters.q) {
      const q = filters.q.toLowerCase();
      const hay = `${c.fullName} ${c.normalizedRole} ${c.rawTitle} ${c.email} ${c.phone || ''} ${c.linkedinUrl || ''} ${c.companyName} ${c.domain}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (filters.dateFrom || filters.dateTo) {
      const d = toDateSafe(c.createdAt);
      if (d) {
        const iso = d.toISOString().slice(0, 10);
        if (filters.dateFrom && iso < filters.dateFrom) return false;
        if (filters.dateTo && iso > filters.dateTo) return false;
      }
    }
    return true;
  });

  const leadMap = new Map(scopedLeads.map((l) => [l.leadId, l]));
  const matchingLeadIds = new Set(filtered.map((c) => c.leadId));
  const matchingLeads =
    matchingLeadIds.size > 0
      ? scopedLeads.filter((l) => matchingLeadIds.has(l.leadId))
      : scopedLeads;

  const handleDownload = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      await onExportXlsx(matchingLeads, filtered);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 sm:gap-4">
        <div>
          {activeScope && (
            <p className="text-xs font-medium text-[#5A189A] mb-0.5">
              Scope · {activeScope.name}
            </p>
          )}
          <h1 className="text-xl sm:text-2xl font-bold text-[#1A1A1A]">Contacts &amp; Export</h1>
          <p className="text-xs sm:text-sm text-[#5C6470]">
            Ready-to-reach contact names, phone numbers, email IDs, LinkedIn pages, and Google Business / Contact Us links.
          </p>
        </div>
        {canDownload && (
          <button
            type="button"
            disabled={exporting}
            onClick={handleDownload}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 sm:py-2 text-sm font-semibold bg-[#5A189A] text-white rounded-md hover:bg-[#431074] disabled:opacity-60 whitespace-nowrap"
          >
            {exporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
            {exporting ? 'Downloading...' : `Download (${filtered.length})`}
          </button>
        )}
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
        searchPlaceholder="Search name, role, email, phone, company, or website..."
      />

      <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-hidden">
        {/* Mobile Contact Cards */}
        <div className="md:hidden divide-y divide-[#F0F1F4]">
          {filtered.map((c) => {
            const lead = leadMap.get(c.leadId);
            const linkMeta = channelLinkMeta(c.linkedinUrl);
            const status = friendlyEmailStatus(c.emailConfidence);
            return (
              <div key={c.contactId} className="p-4 space-y-2.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-semibold text-sm text-[#1A1A1A] truncate">
                      {c.fullName}
                    </div>
                    <div className="text-xs text-[#5A189A] font-medium truncate">
                      {c.normalizedRole}
                      {c.rawTitle && c.rawTitle !== c.normalizedRole ? ` · ${c.rawTitle}` : ''}
                    </div>
                  </div>
                  {lead && (
                    <button
                      type="button"
                      onClick={() => onSelectLead(lead)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium border border-[#E5E7EB] text-[#5A189A] rounded-md shrink-0"
                    >
                      Details
                      <ExternalLink className="w-3 h-3" />
                    </button>
                  )}
                </div>

                <div className="text-xs text-[#1A1A1A] font-medium">
                  {c.companyName}{' '}
                  <span className="font-mono text-[#5C6470] font-normal">({c.domain})</span>
                </div>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs pt-2 border-t border-[#F5F6F8]">
                  {c.email && (
                    <a
                      href={`mailto:${c.email}`}
                      className="inline-flex items-center gap-1 font-mono text-[#1A1A1A] hover:text-[#5A189A] break-all"
                    >
                      <Mail className="w-3.5 h-3.5 text-[#5C6470] shrink-0" />
                      {c.email}
                    </a>
                  )}
                  {c.phone && (
                    <a
                      href={`tel:${c.phone.replace(/\s+/g, '')}`}
                      className="inline-flex items-center gap-1 font-mono text-[#5A189A] hover:underline"
                    >
                      <Phone className="w-3.5 h-3.5 shrink-0" />
                      {c.phone}
                    </a>
                  )}
                  {linkMeta && (
                    <a
                      href={linkMeta.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-medium text-[#5A189A] hover:underline"
                    >
                      {linkMeta.isLinkedIn ? (
                        <Linkedin className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <Globe className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span className={linkMeta.isPersonalLinkedIn ? 'font-mono' : ''}>
                        {linkMeta.label}
                      </span>
                    </a>
                  )}
                  <span className={`font-medium ${status.color}`}>· {status.label}</span>
                </div>
              </div>
            );
          })}

          {filtered.length === 0 && (
            <div className="py-10 px-4 text-center text-sm text-[#5C6470]">
              No contacts found yet. Click <strong>Run</strong> to find leads or click <strong>Enrich</strong> on your qualified leads.
            </div>
          )}
        </div>

        {/* Desktop Table */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E5E7EB] bg-[#F9FAFB] text-xs font-medium text-[#5C6470]">
                <th className="py-2.5 px-4">Contact Name &amp; Role</th>
                <th className="py-2.5 px-3">Company</th>
                <th className="py-2.5 px-3">Email ID</th>
                <th className="py-2.5 px-3">Phone / Mobile</th>
                <th className="py-2.5 px-3">LinkedIn ID / Contact Page</th>
                <th className="py-2.5 px-4 text-right">Company</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F0F1F4] text-sm">
              {filtered.map((c) => {
                const lead = leadMap.get(c.leadId);
                const linkMeta = channelLinkMeta(c.linkedinUrl);
                const status = friendlyEmailStatus(c.emailConfidence);
                return (
                  <tr key={c.contactId} className="hover:bg-[#F9FAFB] transition-colors">
                    <td className="py-3 px-4">
                      <div className="font-semibold text-[#1A1A1A]">{c.fullName}</div>
                      <div className="text-xs text-[#5A189A] font-medium">
                        {c.normalizedRole}
                        {c.rawTitle && c.rawTitle !== c.normalizedRole ? ` · ${c.rawTitle}` : ''}
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <div className="text-sm font-medium text-[#1A1A1A]">{c.companyName}</div>
                      <div className="text-xs font-mono text-[#5C6470]">{c.domain}</div>
                    </td>
                    <td className="py-3 px-3 text-xs font-mono">
                      {c.email ? (
                        <a href={`mailto:${c.email}`} className="text-[#1A1A1A] hover:text-[#5A189A] hover:underline">
                          {c.email}
                        </a>
                      ) : (
                        <span className="text-[#8A929E]">—</span>
                      )}
                      <div className={`font-sans text-[11px] font-medium mt-0.5 ${status.color}`}>
                        {status.label}
                      </div>
                    </td>
                    <td className="py-3 px-3 text-xs font-mono">
                      {c.phone ? (
                        <a
                          href={`tel:${c.phone.replace(/\s+/g, '')}`}
                          className="text-[#5A189A] font-medium hover:underline"
                        >
                          {c.phone}
                        </a>
                      ) : (
                        <span className="text-[#8A929E]">—</span>
                      )}
                    </td>
                    <td className="py-3 px-3 text-xs">
                      {linkMeta ? (
                        <a
                          href={linkMeta.href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 font-medium text-[#5A189A] hover:underline"
                        >
                          {linkMeta.isLinkedIn ? (
                            <Linkedin className="w-3.5 h-3.5 shrink-0" />
                          ) : (
                            <Globe className="w-3.5 h-3.5 shrink-0" />
                          )}
                          <span className={linkMeta.isPersonalLinkedIn ? 'font-mono' : ''}>
                            {linkMeta.label}
                          </span>
                          <ExternalLink className="w-3 h-3 shrink-0" />
                        </a>
                      ) : (
                        <span className="text-[#8A929E]">—</span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      {lead && (
                        <button
                          type="button"
                          onClick={() => onSelectLead(lead)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-[#5A189A] hover:underline"
                        >
                          View Lead
                          <ExternalLink className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}

              {filtered.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-sm text-[#5C6470]">
                    No contacts found yet. Click <strong>Run</strong> to find leads or click <strong>Enrich</strong> on your qualified leads.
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
