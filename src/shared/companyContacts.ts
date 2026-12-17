import type { EmailConfidence, LeadContactRecord, LeadMasterRecord } from './types.ts';

export interface CompanyContactRow {
  companyKey: string;
  leadId: string;
  scopeId: string;
  companyName: string;
  domain: string;
  city: string;
  country: string;
  lead?: LeadMasterRecord;
  contacts: LeadContactRecord[];
  contactsCount: number;
  primaryContactName: string;
  primaryContactRole: string;
  allContactsSummary: string;
  primaryEmail: string;
  allEmails: string[];
  bestEmailConfidence: EmailConfidence;
  mxValid: boolean;
  primaryPhone: string;
  allPhones: string[];
  linkedinIds: string[];
  linkedinUrls: string[];
  dins: string[];
  sourceNotes: string[];
}

const CONFIDENCE_RANK: Record<EmailConfidence, number> = {
  verified: 4,
  accept_all: 3,
  unverified: 2,
  no_match: 1,
  no_mx: 0,
};

export function normalizeCompanyKey(domain?: string, companyName?: string, leadId?: string): string {
  const cleanDomain = (domain || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split('/')[0]
    .trim();
  if (cleanDomain) return cleanDomain;

  const cleanName = (companyName || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  if (cleanName) return `company:${cleanName}`;

  return (leadId || 'unknown').trim().toLowerCase();
}

export function extractLinkedInPersonalId(rawUrl?: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  const match = trimmed.match(/linkedin\.com\/in\/([^/?#]+)/i);
  if (!match?.[1]) return '';
  const handle = match[1].replace(/\/+$/, '');
  try {
    return `in/${decodeURIComponent(handle)}`;
  } catch {
    return `in/${handle}`;
  }
}

function dedupeStrings(values: Array<string | undefined | null>, caseInsensitive = false): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const clean = (raw || '').trim();
    if (!clean) continue;
    const key = caseInsensitive ? clean.toLowerCase() : clean;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

function dedupePhones(values: Array<string | undefined | null>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const clean = (raw || '').trim();
    if (!clean) continue;
    const digits = clean.replace(/[^0-9+]/g, '');
    const key = digits || clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

function sortContactsByQuality(list: LeadContactRecord[]): LeadContactRecord[] {
  return [...list].sort((a, b) => {
    const confDiff =
      (CONFIDENCE_RANK[b.emailConfidence] || 0) - (CONFIDENCE_RANK[a.emailConfidence] || 0);
    if (confDiff !== 0) return confDiff;
    const emailDiff = Number(Boolean(b.email)) - Number(Boolean(a.email));
    if (emailDiff !== 0) return emailDiff;
    const phoneDiff = Number(Boolean(b.phone)) - Number(Boolean(a.phone));
    if (phoneDiff !== 0) return phoneDiff;
    const liDiff = Number(Boolean(b.linkedinUrl)) - Number(Boolean(a.linkedinUrl));
    if (liDiff !== 0) return liDiff;
    return (a.fullName || '').localeCompare(b.fullName || '');
  });
}

function dedupeContactsForCompany(list: LeadContactRecord[]): LeadContactRecord[] {
  const sorted = sortContactsByQuality(list);
  const seen = new Set<string>();
  const out: LeadContactRecord[] = [];
  for (const c of sorted) {
    const emailKey = (c.email || '').trim().toLowerCase();
    const nameKey = (c.fullName || '').trim().toLowerCase();
    const phoneKey = (c.phone || '').replace(/[^0-9+]/g, '');
    const liKey = (c.linkedinUrl || '').trim().toLowerCase();
    const dedupeKey = emailKey
      ? `e:${emailKey}`
      : nameKey && (phoneKey || liKey)
        ? `np:${nameKey}:${phoneKey}:${liKey}`
        : nameKey
          ? `n:${nameKey}:${(c.normalizedRole || '').trim().toLowerCase()}`
          : c.contactId;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push(c);
  }
  return out;
}

/**
 * Aggregates leads and contacts strictly at the Company level (1 unique row per company),
 * using normalized domain (falling back to company name / leadId) as the primary key.
 */
export function buildCompanyContactRows(
  leads: LeadMasterRecord[],
  contacts: LeadContactRecord[],
  options: { includeLeadsWithoutContacts?: boolean; includeLeadsWithDirectChannels?: boolean } = {},
): CompanyContactRow[] {
  const includeLeadsWithoutContacts = options.includeLeadsWithoutContacts ?? true;
  const includeLeadsWithDirectChannels = options.includeLeadsWithDirectChannels ?? true;

  const groups = new Map<
    string,
    {
      companyKey: string;
      lead?: LeadMasterRecord;
      contacts: LeadContactRecord[];
    }
  >();

  // First register leads so lead metadata anchors each company key
  const leadIdToCompanyKey = new Map<string, string>();
  for (const lead of leads || []) {
    const key = normalizeCompanyKey(lead.domain, lead.companyName, lead.leadId);
    if (lead.leadId) leadIdToCompanyKey.set(lead.leadId, key);

    const hasDirectChannel = Boolean((lead.primaryEmail || '').trim() || (lead.primaryPhone || '').trim());
    if (!includeLeadsWithoutContacts && !(includeLeadsWithDirectChannels && hasDirectChannel)) {
      continue;
    }

    const existing = groups.get(key);
    if (!existing) {
      groups.set(key, { companyKey: key, lead, contacts: [] });
    } else if (!existing.lead) {
      existing.lead = lead;
    }
  }

  // Attach contacts to their matching company key (creating the group if not yet registered)
  const leadById = new Map((leads || []).map((l) => [l.leadId, l]));
  for (const contact of contacts || []) {
    const linkedLead = contact.leadId ? leadById.get(contact.leadId) : undefined;
    const key =
      (contact.leadId && leadIdToCompanyKey.get(contact.leadId)) ||
      normalizeCompanyKey(
        contact.domain || linkedLead?.domain,
        contact.companyName || linkedLead?.companyName,
        contact.leadId,
      );

    let group = groups.get(key);
    if (!group) {
      group = { companyKey: key, lead: linkedLead, contacts: [] };
      groups.set(key, group);
    } else if (!group.lead && linkedLead) {
      group.lead = linkedLead;
    }
    group.contacts.push(contact);
  }

  const rows: CompanyContactRow[] = [];
  for (const group of groups.values()) {
    const dedupedContacts = dedupeContactsForCompany(group.contacts);
    const lead = group.lead;
    const primaryContact = dedupedContacts[0];

    const allEmails = dedupeStrings(
      [
        ...dedupedContacts
          .filter((c) => c.email && c.emailConfidence !== 'no_mx')
          .map((c) => c.email),
        lead?.mxValid !== false ? lead?.primaryEmail : '',
      ],
      true,
    );
    const allPhones = dedupePhones([...dedupedContacts.map((c) => c.phone), lead?.primaryPhone]);
    const linkedinUrls = dedupeStrings(
      dedupedContacts.map((c) => c.linkedinUrl),
      true,
    );
    const linkedinIds = dedupeStrings(
      dedupedContacts.map((c) => extractLinkedInPersonalId(c.linkedinUrl)),
      true,
    );
    const dins = dedupeStrings(dedupedContacts.map((c) => c.din));
    const sourceNotes = dedupeStrings(dedupedContacts.map((c) => c.sourceNote));

    const bestEmailConfidence: EmailConfidence = (() => {
      if (dedupedContacts.length > 0) {
        return dedupedContacts[0].emailConfidence || 'no_match';
      }
      if (allEmails.length > 0) {
        return lead?.mxValid ? 'accept_all' : 'unverified';
      }
      return 'no_match';
    })();

    const allContactsSummary = dedupeStrings(
      dedupedContacts.map((c) => {
        const name = (c.fullName || '').trim();
        const role = (c.normalizedRole || c.rawTitle || '').trim();
        if (!name) return '';
        return role && role.toLowerCase() !== name.toLowerCase() ? `${name} (${role})` : name;
      }),
    ).join('; ');

    rows.push({
      companyKey: group.companyKey,
      leadId: lead?.leadId || primaryContact?.leadId || '',
      scopeId: lead?.scopeId || primaryContact?.scopeId || '',
      companyName:
        (lead?.companyName || primaryContact?.companyName || lead?.domain || primaryContact?.domain || group.companyKey).trim(),
      domain: (lead?.domain || primaryContact?.domain || '').trim(),
      city: (lead?.city || '').trim(),
      country: (lead?.country || '').trim(),
      lead,
      contacts: dedupedContacts,
      contactsCount: dedupedContacts.length,
      primaryContactName: (primaryContact?.fullName || '').trim(),
      primaryContactRole: (primaryContact?.normalizedRole || primaryContact?.rawTitle || '').trim(),
      allContactsSummary,
      primaryEmail: allEmails[0] || '',
      allEmails,
      bestEmailConfidence,
      mxValid: Boolean(lead?.mxValid || dedupedContacts.some((c) => c.mxValid)),
      primaryPhone: allPhones[0] || '',
      allPhones,
      linkedinIds,
      linkedinUrls,
      dins,
      sourceNotes,
    });
  }

  return rows.sort((a, b) => {
    const confDiff =
      (CONFIDENCE_RANK[b.bestEmailConfidence] || 0) -
      (CONFIDENCE_RANK[a.bestEmailConfidence] || 0);
    if (confDiff !== 0) return confDiff;
    const countDiff = b.contactsCount - a.contactsCount;
    if (countDiff !== 0) return countDiff;
    return a.companyName.localeCompare(b.companyName);
  });
}
