import {
  detectScopeTargetingMode,
  extractPrimaryNameSegment,
  isCrossBorderFxScope,
  matchPersonRoleToCategories,
} from '../src/shared/scopeMode.ts';
import type {
  AiEvaluationMode,
  CrawledPageData,
  EmailConfidence,
  EnrichmentBundle,
  EnrichmentContactDraft,
  GateRuleRecord,
  McaCandidateRecord,
  McaConfidence,
  McaDirectorRecord,
  McaEntityType,
  McaStrictReport,
  ModelPolicyConfig,
} from '../src/shared/types.ts';
import {
  CIN_STRICT_REGEX,
  crawlContactPagesForDomain,
  extractEmails,
  extractGoogleBusinessUrls,
  extractLinkedInHandle,
  extractLinkedInUrls,
  extractPhones,
  extractTurnoverMentions,
  fetchWaybackArchivedContactPage,
  GSTIN_STRICT_REGEX,
  isPersonalLinkedInUrl,
  LLPIN_STRICT_REGEX,
  normalizeLinkedInUrl,
  normalizePhoneCandidate,
  PAN_STRICT_REGEX,
} from './crawler.ts';
import { normalizeDomain } from './domain.ts';
import {
  cleanEmailCandidate,
  isGenericDeskEmail,
  isLikelyBounceOrNoiseEmail,
  verifyAndRankLeadEmails,
  type VerifiedEmailRecord,
} from './emailVerifier.ts';
import {
  classifyForumSourceLabel,
  lookupLinkedInProfilesForPeople,
  matchPersonalLinkedInUrlForName,
  type PublicForumPersonProfile,
  scrapePublicForumsForLead,
} from './forumScraper.ts';
import { extractJsonFromModelText, generateWithModelPolicy, Type } from './gemini.ts';
import { safeFetch } from './ssrf.ts';
import { enrichLeadWithTinyFish } from './tinyfish.ts';
import { resolveServerEnrichmentKey } from './enrichmentContext.ts';
import { logTechEvent } from './techLogger.ts';
import { redactSecret } from '../src/shared/keyFormats.ts';

const DIN_STRICT_REGEX = /^\d{8}$/;
const VALID_ENTITY_TYPES: McaEntityType[] = [
  'Pvt Ltd',
  'Ltd',
  'LLP',
  'OPC',
  'Proprietorship/Unregistered',
  'Unknown',
];

function parseOptionalInrNumber(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number') {
    return Number.isFinite(val) && val >= 0 ? Math.round(val) : null;
  }
  const str = String(val).replace(/[,₹\s]/g, '').replace(/^rs\.?/i, '').replace(/^inr/i, '').trim();
  if (!str) return null;
  const num = Number(str);
  return Number.isFinite(num) && num >= 0 ? Math.round(num) : null;
}

function formatInrAmount(amount: number | null, fallbackRaw = ''): string {
  if (amount !== null && Number.isFinite(amount)) {
    return `₹${amount.toLocaleString('en-IN')}`;
  }
  return fallbackRaw.trim().slice(0, 75);
}

function inferEntityTypeFromLegalName(legalName: string, rawEntityType?: string): McaEntityType {
  const cleanRaw = (rawEntityType || '').trim();
  if (VALID_ENTITY_TYPES.includes(cleanRaw as McaEntityType) && cleanRaw !== 'Unknown') {
    return cleanRaw as McaEntityType;
  }
  const ln = (legalName || '').trim();
  if (/\bopc\b|one\s+person\s+company/i.test(ln)) return 'OPC';
  if (/\bllp\b|limited\s+liability\s+partnership/i.test(ln)) return 'LLP';
  if (/\b(?:private\s+limited|pvt\.?\s*ltd\.?)\b/i.test(ln)) return 'Pvt Ltd';
  if (/\b(?:limited|ltd\.?)\b/i.test(ln)) return 'Ltd';
  if (cleanRaw && VALID_ENTITY_TYPES.includes(cleanRaw as McaEntityType)) {
    return cleanRaw as McaEntityType;
  }
  return 'Unknown';
}

function hasLegalEntitySuffix(name: string): boolean {
  return /\b(?:private\s+limited|pvt\.?\s*ltd\.?|limited|ltd\.?|llp|opc|one\s+person\s+company)\b/i.test(
    name || '',
  );
}

export function isNonActiveCompanyStatus(status: string): boolean {
  const clean = (status || '').trim().toLowerCase();
  if (!clean || clean === 'active' || clean === 'unverified' || clean === 'unknown') {
    return false;
  }
  return true;
}

export interface RawMcaAiPayload {
  lead_name?: string;
  website?: string;
  legal_name?: string;
  legalName?: string;
  entity_type?: string;
  cin?: string;
  llpin?: string;
  gstin?: string;
  pan?: string;
  company_status?: string;
  companyStatus?: string;
  incorporation_date?: string;
  incorporationDate?: string;
  roc?: string;
  rocState?: string;
  company_class?: string;
  authorised_capital_inr?: unknown;
  paid_up_capital_inr?: unknown;
  paidUpCapital?: string;
  registered_address?: string;
  state?: string;
  nic_code?: string;
  industry?: string;
  mca_email?: string;
  directors?: Array<{ name?: string; din?: string; designation?: string }>;
  confidence?: string;
  candidates?: Array<{ legal_name?: string; cin?: string; reason?: string }>;
  sources?: { legal_name?: string; cin?: string };
  notes?: string;
}

/**
 * Deterministic Indian MCA normalizer enforcing every accuracy guardrail:
 * - Strict CIN (21-char), LLPIN, GSTIN, PAN (chars 3-12 of GSTIN), and 8-digit DIN validation
 * - Never assumes brand name === legal name
 * - If confidence === LOW, clears cin/llpin and keeps candidates list
 * - Flags any company_status other than Active
 */
export function normalizeStrictMcaReport(params: {
  leadName: string;
  website: string;
  ai: RawMcaAiPayload;
  websiteStatutory?: {
    legalName?: string;
    legalNameSourceUrl?: string;
    cin?: string;
    cinSourceUrl?: string;
    llpin?: string;
    llpinSourceUrl?: string;
    gstin?: string;
    pan?: string;
  };
  registryStatutory?: {
    observedCins?: Array<{ cin: string; sourceUrl: string; title: string }>;
    observedLlpins?: Array<{ llpin: string; sourceUrl: string; title: string }>;
    observedGstins?: string[];
    observedLegalNames?: Array<{ legalName: string; sourceUrl: string }>;
  };
}): { report: McaStrictReport; statusFlagged: boolean } {
  const ai = params.ai || {};
  const web = params.websiteStatutory || {};
  const reg = params.registryStatutory || {};

  // 1. Strict CIN & LLPIN validation (never keep guessed or malformed values)
  const rawCin = String(ai.cin || web.cin || '').trim().toUpperCase();
  let cin = CIN_STRICT_REGEX.test(rawCin) ? rawCin : '';
  if (!cin && web.cin && CIN_STRICT_REGEX.test(web.cin.toUpperCase())) {
    cin = web.cin.toUpperCase();
  }

  const rawLlpin = String(ai.llpin || web.llpin || '').trim().toUpperCase();
  let llpin = LLPIN_STRICT_REGEX.test(rawLlpin) ? rawLlpin : '';
  if (!llpin && web.llpin && LLPIN_STRICT_REGEX.test(web.llpin.toUpperCase())) {
    llpin = web.llpin.toUpperCase();
  }

  // 2. Strict GSTIN & PAN derivation (chars 3-12 of GSTIN = 0-indexed slice 2..12)
  const rawGstin = String(ai.gstin || web.gstin || reg.observedGstins?.[0] || '')
    .trim()
    .toUpperCase();
  const gstin = GSTIN_STRICT_REGEX.test(rawGstin) ? rawGstin : '';

  const derivedPanFromGstin = gstin ? gstin.slice(2, 12) : '';
  const rawPan = String(ai.pan || derivedPanFromGstin || web.pan || '')
    .trim()
    .toUpperCase();
  const pan = PAN_STRICT_REGEX.test(rawPan)
    ? rawPan
    : PAN_STRICT_REGEX.test(derivedPanFromGstin)
      ? derivedPanFromGstin
      : '';

  // 3. Legal name: Brand name !== legal name (never copy brand name blindly)
  const rawLegalName = String(ai.legal_name || ai.legalName || web.legalName || '').trim();
  const brandLower = params.leadName.trim().toLowerCase();
  const legalLower = rawLegalName.toLowerCase();
  const isUnverifiedBrandCopy =
    rawLegalName !== '' &&
    legalLower === brandLower &&
    !hasLegalEntitySuffix(rawLegalName) &&
    !cin &&
    !llpin;
  const legalName = isUnverifiedBrandCopy ? '' : rawLegalName.slice(0, 230);

  // 4. Sources tracking
  const cinMatchedOnWebsite = Boolean(
    (cin && web.cin && cin === web.cin.toUpperCase()) ||
      (llpin && web.llpin && llpin === web.llpin.toUpperCase()),
  );
  const regCinMatch = cin
    ? (reg.observedCins || []).find((c) => c.cin.toUpperCase() === cin)
    : undefined;
  const regLlpinMatch = llpin
    ? (reg.observedLlpins || []).find((l) => l.llpin.toUpperCase() === llpin)
    : undefined;

  let legalNameSource = String(ai.sources?.legal_name || '').trim();
  if (!legalNameSource && legalName) {
    if (web.legalName && web.legalNameSourceUrl) {
      legalNameSource = web.legalNameSourceUrl;
    } else {
      const regLn = (reg.observedLegalNames || []).find(
        (x) => x.legalName.toLowerCase() === legalName.toLowerCase(),
      );
      if (regLn?.sourceUrl) legalNameSource = regLn.sourceUrl;
    }
  }

  let cinSource = String(ai.sources?.cin || '').trim();
  if (!cinSource && (cin || llpin)) {
    if (cinMatchedOnWebsite) {
      cinSource = web.cinSourceUrl || web.llpinSourceUrl || params.website;
    } else if (regCinMatch?.sourceUrl) {
      cinSource = regCinMatch.sourceUrl;
    } else if (regLlpinMatch?.sourceUrl) {
      cinSource = regLlpinMatch.sourceUrl;
    }
  }

  // 5. Candidates normalization (also strict CIN validation on each candidate)
  const candidates: McaCandidateRecord[] = Array.isArray(ai.candidates)
    ? ai.candidates
        .map((c) => {
          const candCin = String(c?.cin || '').trim().toUpperCase();
          return {
            legal_name: String(c?.legal_name || '').trim().slice(0, 200),
            cin: CIN_STRICT_REGEX.test(candCin) || LLPIN_STRICT_REGEX.test(candCin) ? candCin : '',
            reason: String(c?.reason || '').trim().slice(0, 240),
          };
        })
        .filter((c) => c.legal_name || c.cin)
        .slice(0, 6)
    : [];

  // 6. Confidence scoring & LOW-confidence CIN clearing rule
  const rawConf = String(ai.confidence || '').trim().toUpperCase();
  let confidence: McaConfidence;
  if (cinMatchedOnWebsite) {
    confidence = 'HIGH';
  } else if (rawConf === 'HIGH' || rawConf === 'MEDIUM' || rawConf === 'LOW') {
    confidence = rawConf;
  } else if (cin || llpin) {
    confidence = legalName && cinSource ? 'MEDIUM' : 'LOW';
  } else {
    confidence = 'LOW';
  }

  // If confidence is LOW, leave cin & llpin empty and list any unverified match in candidates
  let finalLegalName = legalName;
  if (confidence === 'LOW') {
    if (cin && !candidates.some((c) => c.cin === cin)) {
      candidates.unshift({
        legal_name: finalLegalName || params.leadName,
        cin,
        reason: 'Low confidence match — requires manual MCA verification',
      });
    }
    cin = '';
    llpin = '';
    cinSource = '';
    if (
      finalLegalName &&
      finalLegalName.toLowerCase() === brandLower &&
      !hasLegalEntitySuffix(finalLegalName)
    ) {
      finalLegalName = '';
      legalNameSource = '';
    }
  }

  // 7. Strict 8-digit DIN validation on directors
  const directors: McaDirectorRecord[] = Array.isArray(ai.directors)
    ? ai.directors
        .map((d) => {
          const cleanDin = String(d?.din || '').replace(/\D/g, '');
          return {
            name: String(d?.name || '').trim().slice(0, 140),
            din: DIN_STRICT_REGEX.test(cleanDin) ? cleanDin : '',
            designation: String(d?.designation || 'Director').trim().slice(0, 100),
          };
        })
        .filter((d) => d.name.length >= 2)
        .slice(0, 10)
    : [];

  // 8. Master data fields & Active status flag
  const companyStatus = String(ai.company_status || ai.companyStatus || '').trim().slice(0, 55);
  const statusFlagged = isNonActiveCompanyStatus(companyStatus);

  const entityType = inferEntityTypeFromLegalName(finalLegalName, ai.entity_type);
  const authorisedCapitalInr = parseOptionalInrNumber(ai.authorised_capital_inr);
  const paidUpCapitalInr = parseOptionalInrNumber(ai.paid_up_capital_inr);

  const rawDate = String(ai.incorporation_date || ai.incorporationDate || '').trim();
  const incorporationDate = rawDate.slice(0, 55);

  const mcaEmailRaw = String(ai.mca_email || '').trim().toLowerCase();
  const mcaEmail = extractEmails(mcaEmailRaw)[0] || '';

  const noteParts: string[] = [];
  const rawNotes = String(ai.notes || '').trim();
  if (rawNotes) noteParts.push(rawNotes);
  if (statusFlagged && !/flag|not active|strike|liquidation|dormant/i.test(rawNotes)) {
    noteParts.push(`FLAGGED: Company status on MCA record is "${companyStatus}" (not Active).`);
  }
  if (confidence === 'LOW' && candidates.length > 0 && !/low confidence/i.test(rawNotes)) {
    noteParts.push('CIN cleared due to LOW match confidence; review candidate entities.');
  }

  const report: McaStrictReport = {
    lead_name: params.leadName,
    website: params.website,
    legal_name: finalLegalName,
    entity_type: entityType,
    cin,
    llpin,
    gstin,
    pan,
    company_status: companyStatus,
    incorporation_date: incorporationDate,
    roc: String(ai.roc || ai.rocState || '').trim().slice(0, 110),
    company_class: String(ai.company_class || '').trim().slice(0, 55),
    authorised_capital_inr: authorisedCapitalInr,
    paid_up_capital_inr: paidUpCapitalInr,
    registered_address: String(ai.registered_address || '').trim().slice(0, 480),
    state: String(ai.state || '').trim().slice(0, 75),
    nic_code: String(ai.nic_code || '').trim().slice(0, 35),
    industry: String(ai.industry || '').trim().slice(0, 150),
    mca_email: mcaEmail,
    directors,
    confidence,
    candidates: candidates.slice(0, 6),
    sources: {
      legal_name: legalNameSource.slice(0, 480),
      cin: cinSource.slice(0, 480),
    },
    notes: noteParts.join(' ').slice(0, 950),
  };

  return { report, statusFlagged };
}

const ENRICHMENT_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    lead_name: { type: Type.STRING },
    website: { type: Type.STRING },
    legal_name: { type: Type.STRING, description: 'Exact registered Indian legal entity name or empty string if unverified.' },
    entity_type: { type: Type.STRING, description: 'Pvt Ltd | Ltd | LLP | OPC | Proprietorship/Unregistered | Unknown' },
    cin: { type: Type.STRING, description: 'Verified 21-char CIN matching ^[LU]\\d{5}[A-Z]{2}\\d{4}[A-Z]{3}\\d{6}$ only; empty string if LOW confidence or unverified.' },
    llpin: { type: Type.STRING, description: 'Verified LLPIN matching ^[A-Z]{3}-\\d{4}$ or empty string.' },
    gstin: { type: Type.STRING, description: 'Observed 15-char Indian GSTIN or empty string.' },
    pan: { type: Type.STRING, description: '10-char company PAN (characters 3-12 of GSTIN) or empty string.' },
    company_status: { type: Type.STRING, description: 'MCA status: Active, Strike Off, Under Liquidation, Dormant, etc., or empty.' },
    incorporation_date: { type: Type.STRING, description: 'YYYY-MM-DD incorporation date or empty.' },
    roc: { type: Type.STRING, description: 'Registrar of Companies (e.g., RoC-Mumbai, RoC-Bangalore) or empty.' },
    company_class: { type: Type.STRING, description: 'Private, Public, One Person Company, or empty.' },
    authorised_capital_inr: { type: Type.NUMBER, nullable: true },
    paid_up_capital_inr: { type: Type.NUMBER, nullable: true },
    registered_address: { type: Type.STRING },
    state: { type: Type.STRING },
    nic_code: { type: Type.STRING },
    industry: { type: Type.STRING },
    mca_email: { type: Type.STRING },
    directors: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          name: { type: Type.STRING },
          din: { type: Type.STRING },
          designation: { type: Type.STRING },
        },
      },
    },
    confidence: { type: Type.STRING, description: 'HIGH | MEDIUM | LOW' },
    candidates: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          legal_name: { type: Type.STRING },
          cin: { type: Type.STRING },
          reason: { type: Type.STRING },
        },
      },
    },
    sources: {
      type: Type.OBJECT,
      properties: {
        legal_name: { type: Type.STRING },
        cin: { type: Type.STRING },
      },
    },
    notes: { type: Type.STRING },
    annualTurnover: {
      type: Type.STRING,
      description: 'Observed or publicly reported annual turnover / revenue band or "Unverified".',
    },
    turnoverSource: { type: Type.STRING },
    companyEmails: { type: Type.ARRAY, items: { type: Type.STRING } },
    companyPhones: { type: Type.ARRAY, items: { type: Type.STRING } },
    companyLinkedinUrl: { type: Type.STRING },
    googleBusinessInfo: { type: Type.STRING },
    pitchSummary: { type: Type.STRING, description: '2-3 sentence tailored outreach summary.' },
    directorsAndLeaders: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          fullName: { type: Type.STRING },
          rawTitle: { type: Type.STRING },
          din: { type: Type.STRING },
          email: { type: Type.STRING },
          phone: { type: Type.STRING },
          linkedinUrl: { type: Type.STRING },
          sourceNote: { type: Type.STRING },
        },
        required: ['fullName', 'rawTitle'],
      },
    },
  },
  required: ['legal_name', 'entity_type', 'cin', 'company_status', 'confidence', 'annualTurnover', 'pitchSummary'],
};

const EXCLUDED_ROLE_PATTERN =
  /\b(marketing|brand|growth|seo|content|social media|hr|human resources|recruiting|recruiter|talent|crm|sales|bde|business development|account executive|customer success|it manager|cto|chief technology|tech lead|engineering manager|creative director|art director|design director)\b/i;

const TOP_EXEC_OVERRIDE_PATTERN =
  /\b(founder|co-founder|cofounder|ceo|chief executive|cfo|chief financial|coo|chief operating|managing director|owner|president|cro|chief revenue)\b/i;

export function filterTargetRole(rawTitle: string): string | null {
  const title = (rawTitle || '').trim();
  if (!title) return null;

  const hasTopExec = TOP_EXEC_OVERRIDE_PATTERN.test(title);
  if (EXCLUDED_ROLE_PATTERN.test(title) && !hasTopExec) {
    return null;
  }

  if (/\b(co-?founder|founder)\b/i.test(title)) return 'Founder / Co-Founder';
  if (/\b(ceo|chief executive)\b/i.test(title)) return 'CEO';
  if (/\b(cfo|chief financial)\b/i.test(title)) return 'CFO';
  if (/\b(coo|chief operating)\b/i.test(title)) return 'COO';
  if (/\b(managing director|\bmd\b)\b/i.test(title)) return 'Managing Director';
  if (/\b(cro|chief revenue)\b/i.test(title)) return 'CRO';
  if (/\b(cxo|chief\s+\w+\s+officer)\b/i.test(title)) return 'CXO';
  if (/\b(president)\b/i.test(title)) return 'President';
  if (/\b(owner|proprietor|partner)\b/i.test(title)) return 'Owner';
  if (/\b(chartered accountant|\bca\b)\b/i.test(title)) return 'CA';
  if (/\b(finance head|head of finance|vp finance|financial controller|finance manager)\b/i.test(title)) {
    return 'Finance Head';
  }
  if (/\b(accounts|accounting|treasury|billing)\b/i.test(title)) return 'Accounts';
  if (/\b(vp|vice president).*(payment|revenue)\b/i.test(title)) return 'VP (Payments / Revenue)';
  if (/\b(product manager).*(payment)\b/i.test(title)) return 'Product Manager (Payments)';
  if (/\b(payments?\s+manager|head of payments)\b/i.test(title)) return 'Payments Manager';
  if (/\b(director)\b/i.test(title)) return 'Director';

  return null;
}

export function resolveTargetRoleForScope(params: {
  rawTitle: string;
  isPersonOnly: boolean;
  personCategories: string[];
}): string | null {
  if (params.isPersonOnly || params.personCategories.length > 0) {
    const matched = matchPersonRoleToCategories(
      params.rawTitle,
      params.personCategories,
      params.isPersonOnly,
    );
    if (matched) return matched;
    if (params.isPersonOnly) return null;
  }
  return filterTargetRole(params.rawTitle);
}

export function computeScopeValueMath(params: {
  isCrossBorderFx: boolean;
  estimatedHeadcount?: number;
  estimatedTicketUsd?: number;
  icpSegment?: string;
  activeRules?: GateRuleRecord[];
  defaultPurposeCode?: string;
}): {
  invoiceCountPerMonth: number;
  avgInvoiceUsd: number;
  monthlyVolumeUsd: number;
  legacyBankMonthlyCostUsd: number;
  jpslMonthlyCostUsd: number;
  annualSavingsUsd: number;
  annualSavingsInr: number;
  purposeCode: string;
} {
  if (!params.isCrossBorderFx) {
    return {
      invoiceCountPerMonth: 0,
      avgInvoiceUsd: 0,
      monthlyVolumeUsd: 0,
      legacyBankMonthlyCostUsd: 0,
      jpslMonthlyCostUsd: 0,
      annualSavingsUsd: 0,
      annualSavingsInr: 0,
      purposeCode: (params.defaultPurposeCode || '').trim(),
    };
  }
  return computeJpslValueMath(params);
}

export function computeJpslValueMath(params: {
  estimatedHeadcount?: number;
  estimatedTicketUsd?: number;
  icpSegment?: string;
  activeRules?: GateRuleRecord[];
  defaultPurposeCode?: string;
}): {
  invoiceCountPerMonth: number;
  avgInvoiceUsd: number;
  monthlyVolumeUsd: number;
  legacyBankMonthlyCostUsd: number;
  jpslMonthlyCostUsd: number;
  annualSavingsUsd: number;
  annualSavingsInr: number;
  purposeCode: string;
} {
  const rawStaff = Number(params.estimatedHeadcount) || 15;
  const clampedStaff = Math.min(50, Math.max(5, Math.round(rawStaff)));
  const invoiceCountPerMonth = Math.min(12, Math.max(3, Math.round(clampedStaff / 3.5)));

  const ticket = Number(params.estimatedTicketUsd) || 0;
  const seg = (params.icpSegment || '').trim().toUpperCase();
  const avgInvoiceUsd =
    ticket >= 500 && ticket <= 45_000
      ? Math.round(ticket)
      : seg === 'ICP-04B' || seg === 'ICP-04E'
        ? 4200
        : 2800;

  const monthlyVolumeUsd = avgInvoiceUsd * invoiceCountPerMonth;
  const legacyBankMonthlyCostUsd = Math.round(monthlyVolumeUsd * 0.0275 + invoiceCountPerMonth * 35);
  const jpslMonthlyCostUsd = Math.round(monthlyVolumeUsd * 0.0075);
  const annualSavingsUsd = Math.max(0, legacyBankMonthlyCostUsd - jpslMonthlyCostUsd) * 12;
  const annualSavingsInr = Math.round(annualSavingsUsd * 84.5);

  const matchingIcpRule = (params.activeRules || []).find(
    (r) => r.enabled && !r.isDeleted && r.category === 'ICP' && r.code.toUpperCase() === seg && r.purposeCode,
  );

  const purposeCode =
    matchingIcpRule?.purposeCode ||
    (seg === 'ICP-04A' ? 'P1007' : params.defaultPurposeCode || 'P0802');

  return {
    invoiceCountPerMonth,
    avgInvoiceUsd,
    monthlyVolumeUsd,
    legacyBankMonthlyCostUsd,
    jpslMonthlyCostUsd,
    annualSavingsUsd,
    annualSavingsInr,
    purposeCode,
  };
}

/**
 * Stage 5 Hard Rule: strict confidence hierarchy — never overwrite stronger evidence with weaker,
 * never treat catch-all (accept_all) or inferred patterns as verified.
 */
export const EMAIL_CONFIDENCE_RANK: Record<EmailConfidence, number> = {
  verified: 4,
  accept_all: 3,
  unverified: 2,
  no_match: 1,
  no_mx: 0,
};

export function pickStrongerEmailEvidence(
  current: { email: string; confidence: EmailConfidence },
  candidate: { email: string; confidence: EmailConfidence },
): { email: string; confidence: EmailConfidence } {
  if (!current.email) return candidate;
  if (!candidate.email) return current;
  return EMAIL_CONFIDENCE_RANK[candidate.confidence] > EMAIL_CONFIDENCE_RANK[current.confidence]
    ? candidate
    : current;
}

/**
 * Stage 4 offline corporate email pattern inference (first.last, firstlast, f.last, first).
 * Hard rule: inferred patterns are ALWAYS tagged 'unverified' (or 'no_mx'), never 'verified'.
 */
export function generateEmailPatterns(fullName: string, rawDomain: string): string[] {
  const domain = normalizeDomain(rawDomain);
  if (!domain) return [];
  const parts = (fullName || '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((p) => p.length >= 1);

  if (parts.length === 0) return [];
  const first = parts[0];
  const last = parts.length > 1 ? parts[parts.length - 1] : '';
  const patterns: string[] = [];

  if (first && last) {
    patterns.push(`${first}.${last}@${domain}`);
    patterns.push(`${first}${last}@${domain}`);
    patterns.push(`${first[0]}.${last}@${domain}`);
    patterns.push(`${first[0]}${last}@${domain}`);
  }
  patterns.push(`${first}@${domain}`);

  return Array.from(new Set(patterns));
}

function classifyContactEmail(params: {
  fullName: string;
  observedEmail?: string;
  observedStatus?: EmailConfidence;
  domain: string;
  scrapedEmails: string[];
  mxValid: boolean;
  verifiedEmailMap?: Map<string, VerifiedEmailRecord>;
}): { email: string; confidence: EmailConfidence } {
  const domain = normalizeDomain(params.domain);
  const scrapedSet = new Set(
    params.scrapedEmails.map((e) => cleanEmailCandidate(e)).filter(Boolean),
  );
  const observed = cleanEmailCandidate(params.observedEmail || '');

  let best: { email: string; confidence: EmailConfidence } = {
    email: '',
    confidence: params.mxValid ? 'no_match' : 'no_mx',
  };

  if (observed && observed.includes('@') && !isLikelyBounceOrNoiseEmail(observed)) {
    const verifiedEntry = params.verifiedEmailMap?.get(observed);
    // When full email verification ran, reject addresses dropped for no_mx / SMTP 550 / ungrounded AI
    if (!params.verifiedEmailMap || verifiedEntry) {
      let obsConf: EmailConfidence;
      if (verifiedEntry) {
        obsConf =
          params.observedStatus === 'accept_all'
            ? 'accept_all'
            : verifiedEntry.confidence;
      } else if (!params.mxValid && observed.endsWith(`@${domain}`)) {
        obsConf = 'no_mx';
      } else if (params.observedStatus === 'accept_all') {
        obsConf = 'accept_all';
      } else if (
        (scrapedSet.has(observed) || params.observedStatus === 'verified') &&
        params.mxValid
      ) {
        obsConf = 'verified';
      } else {
        obsConf = 'unverified';
      }
      best = pickStrongerEmailEvidence(best, { email: observed, confidence: obsConf });
    }
  }

  const patterns = generateEmailPatterns(params.fullName, domain);
  // Match person name patterns ONLY against genuinely observed/verified emails (never invent guessed emails!)
  const matchedScraped = patterns.find((p) => scrapedSet.has(p));
  if (matchedScraped) {
    const verifiedMatch = params.verifiedEmailMap?.get(matchedScraped);
    best = pickStrongerEmailEvidence(best, {
      email: matchedScraped,
      confidence: verifiedMatch
        ? verifiedMatch.confidence
        : params.mxValid
          ? 'verified'
          : 'no_mx',
    });
    return best;
  }

  // Also check prefix match on genuinely observed emails (e.g. rohan@domain)
  const firstName = params.fullName
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .trim()
    .split(/\s+/)[0];
  if (firstName && domain) {
    const prefixMatched = params.scrapedEmails
      .map((e) => cleanEmailCandidate(e))
      .find(
        (e) =>
          e.endsWith(`@${domain}`) &&
          (e.startsWith(`${firstName}@`) || e.startsWith(`${firstName}.`)),
      );
    if (prefixMatched) {
      const verifiedMatch = params.verifiedEmailMap?.get(prefixMatched);
      best = pickStrongerEmailEvidence(best, {
        email: prefixMatched,
        confidence: verifiedMatch
          ? verifiedMatch.confidence
          : params.mxValid
            ? 'verified'
            : 'no_mx',
      });
      return best;
    }
  }

  return best;
}

interface ExternalApiPerson {
  fullName: string;
  rawTitle: string;
  email?: string;
  emailStatus?: EmailConfidence;
  phone?: string;
  linkedinUrl?: string;
  sourceNote: string;
}

/**
 * Optional Stage 3 connector: GetLeads decision-maker API (runs when configured via UI or GETLEADS_API_KEY).
 */
async function fetchGetLeadsContacts(domain: string, explicitApiKey?: string): Promise<ExternalApiPerson[]> {
  const apiKey = resolveServerEnrichmentKey('getleads', explicitApiKey);
  if (!apiKey || !domain) return [];
  const startedAt = Date.now();
  try {
    const res = await safeFetch(
      'https://app.getleads.io/api/v1/contacts/search',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          'x-api-key': apiKey,
        },
        body: JSON.stringify({ domain, limit: 5 }),
      },
      5500,
    );
    logTechEvent({
      subsystem: 'api',
      level: res.ok ? 'info' : 'warn',
      provider: 'getleads',
      domain,
      status: res.status,
      durationMs: Date.now() - startedAt,
      message: `GetLeads lookup for ${domain} -> HTTP ${res.status}`,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      contacts?: Array<{
        full_name?: string;
        name?: string;
        title?: string;
        work_email?: string;
        email?: string;
        email_status?: string;
        phone?: string;
        linkedin_url?: string;
      }>;
      data?: Array<{
        full_name?: string;
        name?: string;
        title?: string;
        work_email?: string;
        email?: string;
        email_status?: string;
        phone?: string;
        linkedin_url?: string;
      }>;
    };
    const rows = Array.isArray(data.contacts)
      ? data.contacts
      : Array.isArray(data.data)
        ? data.data
        : [];
    return rows
      .map((r) => {
        const rawStatus = String(r.email_status || '').toLowerCase();
        const mappedStatus: EmailConfidence =
          rawStatus === 'verified' || rawStatus === 'valid'
            ? 'verified'
            : rawStatus.includes('catch') || rawStatus === 'accept_all'
              ? 'accept_all'
              : 'unverified';
        return {
          fullName: String(r.full_name || r.name || '').trim(),
          rawTitle: String(r.title || '').trim(),
          email: String(r.work_email || r.email || '').trim().toLowerCase(),
          emailStatus: mappedStatus,
          phone: String(r.phone || '').trim(),
          linkedinUrl: String(r.linkedin_url || '').trim(),
          sourceNote: 'GetLeads API (Stage 3)',
        };
      })
      .filter((p) => p.fullName && p.rawTitle);
  } catch (err) {
    logTechEvent({
      subsystem: 'api',
      level: 'warn',
      provider: 'getleads',
      domain,
      durationMs: Date.now() - startedAt,
      message: `GetLeads lookup failed for ${domain}: ${redactSecret(err instanceof Error ? err.message : String(err), [apiKey])}`,
    });
    return [];
  }
}

export async function testGetLeadsConnection(params: {
  domain?: string;
  apiKey?: string;
}): Promise<{ ok: boolean; configured: boolean; domain: string; count: number; message: string }> {
  const apiKey = resolveServerEnrichmentKey('getleads', params.apiKey);
  const domain = normalizeDomain(params.domain || 'razorpay.com') || 'razorpay.com';
  if (!apiKey) {
    return {
      ok: false,
      configured: false,
      domain,
      count: 0,
      message: 'GETLEADS_API_KEY is not configured. Paste a key first to enable GetLeads.',
    };
  }
  try {
    const res = await safeFetch(
      'https://app.getleads.io/api/v1/contacts/search',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          'x-api-key': apiKey,
        },
        body: JSON.stringify({ domain, limit: 3 }),
      },
      7500,
    );
    if (!res.ok) {
      const errText = redactSecret((await res.text().catch(() => '')).slice(0, 180), [apiKey]);
      return {
        ok: false,
        configured: true,
        domain,
        count: 0,
        message: `GetLeads returned HTTP ${res.status}${errText ? `: ${errText}` : ''}`,
      };
    }
    const data = (await res.json()) as { contacts?: unknown[]; data?: unknown[] };
    const rows = Array.isArray(data.contacts)
      ? data.contacts
      : Array.isArray(data.data)
        ? data.data
        : [];
    return {
      ok: true,
      configured: true,
      domain,
      count: rows.length,
      message: `GetLeads connected cleanly for ${domain} (${rows.length} contact record(s) returned).`,
    };
  } catch (err) {
    return {
      ok: false,
      configured: true,
      domain,
      count: 0,
      message: `GetLeads request failed: ${redactSecret(err instanceof Error ? err.message : String(err), [apiKey])}`,
    };
  }
}

/**
 * Optional Stage 3 connector: Hunter.io v2 Domain Search (runs when configured via UI or HUNTER_API_KEY).
 */
async function fetchHunterContacts(
  domain: string,
  explicitApiKey?: string,
): Promise<{
  people: ExternalApiPerson[];
  acceptAll: boolean;
}> {
  const apiKey = resolveServerEnrichmentKey('hunter', explicitApiKey);
  if (!apiKey || !domain) return { people: [], acceptAll: false };
  const startedAt = Date.now();
  try {
    const res = await safeFetch(
      `https://api.hunter.io/v2/domain-search?domain=${encodeURIComponent(domain)}&limit=5&api_key=${encodeURIComponent(apiKey)}`,
      { headers: { Accept: 'application/json' } },
      5500,
    );
    logTechEvent({
      subsystem: 'api',
      level: res.ok ? 'info' : 'warn',
      provider: 'hunter',
      domain,
      status: res.status,
      durationMs: Date.now() - startedAt,
      message: `Hunter.io lookup for ${domain} -> HTTP ${res.status}`,
    });
    if (!res.ok) return { people: [], acceptAll: false };
    const payload = (await res.json()) as {
      data?: {
        accept_all?: boolean;
        emails?: Array<{
          value?: string;
          first_name?: string;
          last_name?: string;
          position?: string;
          linkedin?: string;
          phone_number?: string;
          verification?: { status?: string };
        }>;
      };
    };
    const acceptAll = Boolean(payload.data?.accept_all);
    const items = Array.isArray(payload.data?.emails) ? payload.data.emails : [];
    const people: ExternalApiPerson[] = items
      .map((e) => {
        const name = `${e.first_name || ''} ${e.last_name || ''}`.trim();
        const verStatus = String(e.verification?.status || '').toLowerCase();
        const emailStatus: EmailConfidence = acceptAll
          ? 'accept_all'
          : verStatus === 'valid'
            ? 'verified'
            : 'unverified';
        return {
          fullName: name,
          rawTitle: String(e.position || 'Team Lead').trim(),
          email: String(e.value || '').trim().toLowerCase(),
          emailStatus,
          phone: String(e.phone_number || '').trim(),
          linkedinUrl: String(e.linkedin || '').trim(),
          sourceNote: 'Hunter.io v2 (Stage 3)',
        };
      })
      .filter((p) => p.fullName || p.email);
    return { people, acceptAll };
  } catch (err) {
    logTechEvent({
      subsystem: 'api',
      level: 'warn',
      provider: 'hunter',
      domain,
      durationMs: Date.now() - startedAt,
      message: `Hunter.io lookup failed for ${domain}: ${redactSecret(err instanceof Error ? err.message : String(err), [apiKey])}`,
    });
    return { people: [], acceptAll: false };
  }
}

export async function testHunterConnection(params: {
  domain?: string;
  apiKey?: string;
}): Promise<{ ok: boolean; configured: boolean; domain: string; count: number; message: string }> {
  const apiKey = resolveServerEnrichmentKey('hunter', params.apiKey);
  const domain = normalizeDomain(params.domain || 'razorpay.com') || 'razorpay.com';
  if (!apiKey) {
    return {
      ok: false,
      configured: false,
      domain,
      count: 0,
      message: 'HUNTER_API_KEY is not configured. Paste a key first to enable Hunter.io.',
    };
  }
  try {
    const res = await safeFetch(
      `https://api.hunter.io/v2/domain-search?domain=${encodeURIComponent(domain)}&limit=3&api_key=${encodeURIComponent(apiKey)}`,
      { headers: { Accept: 'application/json' } },
      7500,
    );
    if (!res.ok) {
      const errText = redactSecret((await res.text().catch(() => '')).slice(0, 180), [apiKey]);
      return {
        ok: false,
        configured: true,
        domain,
        count: 0,
        message: `Hunter.io returned HTTP ${res.status}${errText ? `: ${errText}` : ''}`,
      };
    }
    const payload = (await res.json()) as { data?: { emails?: unknown[] } };
    const count = Array.isArray(payload.data?.emails) ? payload.data.emails.length : 0;
    return {
      ok: true,
      configured: true,
      domain,
      count,
      message: `Hunter.io v2 connected cleanly for ${domain} (${count} email record(s) found).`,
    };
  } catch (err) {
    return {
      ok: false,
      configured: true,
      domain,
      count: 0,
      message: `Hunter.io request failed: ${redactSecret(err instanceof Error ? err.message : String(err), [apiKey])}`,
    };
  }
}

/**
 * Guarantees that every qualified lead gets all available outreach details (Name, Phone, Email,
 * LinkedIn, Google Business/Contacts) and NEVER finishes with 0 usable contacts.
 */
export function ensureMinimumQualifiedContacts(params: {
  companyName: string;
  domain: string;
  mxValid: boolean;
  existingContacts: EnrichmentContactDraft[];
  fallbackPeople?: Array<{
    fullName?: string;
    rawTitle?: string;
    din?: string;
    email?: string;
    phone?: string;
    linkedinUrl?: string;
    sourceNote?: string;
  }>;
  companyEmails: string[];
  companyPhones: string[];
  linkedinCompanyUrl?: string;
  linkedinProfileUrls?: string[];
  linkedinPeople?: PublicForumPersonProfile[];
  googleBusinessUrl?: string;
  googleBusinessInfo?: string;
  contactPageUrl?: string;
  verifiedEmailMap?: Map<string, VerifiedEmailRecord>;
}): EnrichmentContactDraft[] {
  const domain = normalizeDomain(params.domain);
  const cleanCompanyEmails = params.companyEmails
    .map((e) => cleanEmailCandidate(e))
    .filter((e) => e && !isLikelyBounceOrNoiseEmail(e));
  const bestEmail = cleanCompanyEmails[0] || '';
  const bestGenericEmail =
    cleanCompanyEmails.find((e) => isGenericDeskEmail(e)) ||
    (cleanCompanyEmails.length === 1 ? bestEmail : '');
  const bestPhone = params.companyPhones[0] || '';
  const bestCompanyLinkedin = (params.linkedinCompanyUrl || '').trim();
  const bestGoogleBiz = (params.googleBusinessUrl || '').trim();
  const contactPageUrl = (params.contactPageUrl || (domain ? `https://${domain}/contact` : '')).trim();
  const profilePool = params.linkedinProfileUrls || [];
  const linkedinPeoplePool = params.linkedinPeople || [];

  const resolveTruthfulConfidence = (
    email: string,
    fallback: EmailConfidence,
  ): EmailConfidence => {
    const clean = cleanEmailCandidate(email);
    if (!clean) return params.mxValid ? 'no_match' : 'no_mx';
    const verified = params.verifiedEmailMap?.get(clean);
    if (verified) return verified.confidence;
    return fallback;
  };

  const channelSummaryParts: string[] = [];
  if (contactPageUrl) channelSummaryParts.push(`Contact Us: ${contactPageUrl}`);
  if (bestCompanyLinkedin) channelSummaryParts.push(`LinkedIn: ${bestCompanyLinkedin}`);
  if (bestGoogleBiz) channelSummaryParts.push(`Google Contacts/Maps: ${bestGoogleBiz}`);
  else if (params.googleBusinessInfo) {
    channelSummaryParts.push(`Google Business: ${params.googleBusinessInfo.slice(0, 90)}`);
  }
  const channelSummary = channelSummaryParts.join(' · ');

  // Enrich existing contacts with name-matched personal LinkedIn /in/ ID, missing phone, or verified generic inbox fallback
  const contacts: EnrichmentContactDraft[] = params.existingContacts.map((c) => {
    const existingNormLi = normalizeLinkedInUrl(c.linkedinUrl);
    const matchedPersonalLi = isPersonalLinkedInUrl(existingNormLi)
      ? existingNormLi
      : matchPersonalLinkedInUrlForName(c.fullName, profilePool, linkedinPeoplePool);
    const li =
      matchedPersonalLi ||
      c.linkedinUrl ||
      bestCompanyLinkedin ||
      bestGoogleBiz ||
      contactPageUrl;

    const cleanOwnEmail = cleanEmailCandidate(c.email);
    const ownValid =
      cleanOwnEmail &&
      !isLikelyBounceOrNoiseEmail(cleanOwnEmail) &&
      (!params.verifiedEmailMap || params.verifiedEmailMap.has(cleanOwnEmail));

    const email = ownValid ? cleanOwnEmail : bestGenericEmail;
    const emailConfidence: EmailConfidence = ownValid
      ? resolveTruthfulConfidence(cleanOwnEmail, c.emailConfidence)
      : email
        ? resolveTruthfulConfidence(email, params.mxValid ? 'accept_all' : 'unverified')
        : params.mxValid
          ? 'no_match'
          : 'no_mx';

    const phone = c.phone || bestPhone;
    const handle = extractLinkedInHandle(li);
    const baseNote = c.sourceNote || 'Contact Us & public enrichment';
    const noteWithHandle =
      handle && !baseNote.toLowerCase().includes(handle.toLowerCase())
        ? `${baseNote} · LinkedIn ID: in/${handle}`
        : baseNote;
    const enrichedNote =
      channelSummary && !noteWithHandle.includes('http')
        ? `${noteWithHandle} · ${channelSummary}`
        : noteWithHandle;

    return {
      ...c,
      email: email.slice(0, 190),
      emailConfidence,
      phone: phone.slice(0, 55),
      linkedinUrl: li.slice(0, 480),
      sourceNote: enrichedNote.slice(0, 280),
    };
  });

  // If no strict C-suite/director matched, try any named contact found on Contact Us / Team pages, LinkedIn, or API
  if (contacts.length === 0 && params.fallbackPeople && params.fallbackPeople.length > 0) {
    const seen = new Set<string>();
    for (const person of params.fallbackPeople) {
      const fullName = String(person.fullName || '').trim();
      if (!fullName || fullName.length < 3) continue;
      const key = fullName.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);

      const rawTitle = String(person.rawTitle || 'Business Contact').trim();
      const classified = classifyContactEmail({
        fullName,
        observedEmail: person.email,
        domain,
        scrapedEmails: cleanCompanyEmails,
        mxValid: params.mxValid,
        verifiedEmailMap: params.verifiedEmailMap,
      });
      const assignedEmail = classified.email || bestGenericEmail || '';
      const assignedConfidence: EmailConfidence = classified.email
        ? classified.confidence
        : assignedEmail
          ? resolveTruthfulConfidence(assignedEmail, params.mxValid ? 'accept_all' : 'unverified')
          : params.mxValid
            ? 'no_match'
            : 'no_mx';

      const phone = normalizePhoneCandidate(String(person.phone || '')) || bestPhone || '';
      const existingNormLi = normalizeLinkedInUrl(String(person.linkedinUrl || ''));
      const matchedPersonalLi = isPersonalLinkedInUrl(existingNormLi)
        ? existingNormLi
        : matchPersonalLinkedInUrlForName(fullName, profilePool, linkedinPeoplePool);
      const linkedinUrl =
        matchedPersonalLi ||
        String(person.linkedinUrl || '').trim() ||
        bestCompanyLinkedin ||
        bestGoogleBiz ||
        contactPageUrl;
      const handle = extractLinkedInHandle(linkedinUrl);
      const baseNote =
        person.sourceNote ||
        (channelSummary ? `Contact Us / Team page · ${channelSummary}` : 'Contact Us page');
      const finalNote =
        handle && !baseNote.toLowerCase().includes(handle.toLowerCase())
          ? `${baseNote} · LinkedIn ID: in/${handle}`
          : baseNote;

      contacts.push({
        fullName: fullName.slice(0, 150),
        rawTitle: rawTitle.slice(0, 150),
        normalizedRole: filterTargetRole(rawTitle) || 'Business Contact',
        din: String(person.din || '').trim().slice(0, 32),
        email: assignedEmail.slice(0, 190),
        phone: phone.slice(0, 55),
        emailConfidence: assignedConfidence,
        mxValid: params.mxValid,
        linkedinUrl: linkedinUrl.slice(0, 480),
        sourceNote: finalNote.slice(0, 280),
      });

      if (contacts.length >= 3) break;
    }
  }

  // Final safety floor: ensure at least 1 contact entry using ONLY verified/published channels (NEVER fabricate contact@domain)
  if (contacts.length === 0) {
    const fallbackEmail = bestEmail || '';
    const emailConfidence: EmailConfidence = fallbackEmail
      ? resolveTruthfulConfidence(fallbackEmail, params.mxValid ? 'verified' : 'unverified')
      : params.mxValid
        ? 'no_match'
        : 'no_mx';

    const primaryChannelLink = bestCompanyLinkedin || bestGoogleBiz || contactPageUrl;
    const notes: string[] = [];
    if (fallbackEmail) {
      notes.push(
        params.verifiedEmailMap?.get(fallbackEmail)?.reason || 'Email from Contact Us / public directory',
      );
    } else {
      notes.push('No published email found — reach via Contact Us / LinkedIn / phone');
    }
    if (bestPhone) notes.push('Phone from Contact Us / Google Business');
    if (bestCompanyLinkedin) notes.push('LinkedIn page');
    if (bestGoogleBiz) notes.push('Google Business Profile');
    if (contactPageUrl) notes.push(`Contact page: ${contactPageUrl}`);

    contacts.push({
      fullName: `${params.companyName || domain} Contact Desk`.slice(0, 150),
      rawTitle: 'Contact Us / Business Inquiry',
      normalizedRole: 'Contact Desk',
      din: '',
      email: fallbackEmail.slice(0, 190),
      phone: bestPhone.slice(0, 55),
      emailConfidence,
      mxValid: params.mxValid,
      linkedinUrl: primaryChannelLink.slice(0, 480),
      sourceNote: (notes.join(' · ') || `Website Contact Us (${contactPageUrl})`).slice(0, 280),
    });
  }

  return contacts;
}

export async function enrichQualifiedLead(params: {
  domain: string;
  companyName: string;
  location?: string;
  icpSegment: string;
  estimatedTicketUsd: number;
  estimatedHeadcount: number;
  mxValid: boolean;
  pages: CrawledPageData[];
  aiMode?: AiEvaluationMode;
  enableSearchGrounding?: boolean;
  activeRules?: GateRuleRecord[];
  scopeId?: string;
  templateKey?: string;
  scopeName?: string;
  scopeDescription?: string;
  targetDomain?: string;
  entityLabel?: string;
  targetAudiences?: string[];
  defaultPurposeCode?: string;
  modelPolicy?: Partial<ModelPolicyConfig>;
  fallbackApiKey?: string;
}): Promise<EnrichmentBundle> {
  const domain = normalizeDomain(params.domain);
  const websiteUrl = domain ? `https://${domain}` : params.domain;
  const location = (params.location || '').trim();

  const scopeDescriptor = {
    scopeId: params.scopeId,
    templateKey: params.templateKey,
    name: params.scopeName,
    description: params.scopeDescription,
    targetDomain: params.targetDomain,
    entityLabel: params.entityLabel,
    targetAudiences: params.targetAudiences,
    defaultPurposeCode: params.defaultPurposeCode,
  };
  const isCrossBorderFx = params.scopeId
    ? isCrossBorderFxScope(scopeDescriptor)
    : !params.scopeName || isCrossBorderFxScope(scopeDescriptor);
  const targeting = detectScopeTargetingMode(scopeDescriptor);

  // Step 1: Scrape homepage footer + /terms, /privacy, /contact, /about, /refund-policy FIRST
  // concurrently with optional TinyFish Web Agent (skipped for person-only scopes), GetLeads, and Hunter APIs
  const [contactUsData, tinyFishData, getLeadsPeople, hunterData] = await Promise.all([
    crawlContactPagesForDomain(domain, params.pages),
    targeting.isPersonOnly
      ? Promise.resolve(null)
      : enrichLeadWithTinyFish({
          domain,
          companyName: params.companyName,
          location,
        }),
    fetchGetLeadsContacts(domain),
    fetchHunterContacts(domain),
  ]);

  // Merge TinyFish browser-agent statutory findings (especially helpful on JS-rendered SPAs) into website statutory evidence
  const rawWebStat = contactUsData.statutoryEvidence;
  const webStat = {
    ...rawWebStat,
    legalName: rawWebStat.legalName || tinyFishData?.legalName || '',
    legalNameSourceUrl:
      rawWebStat.legalName
        ? rawWebStat.legalNameSourceUrl
        : tinyFishData?.legalNameSourceUrl || '',
    cin: rawWebStat.cin || tinyFishData?.cin || '',
    cinSourceUrl: rawWebStat.cin ? rawWebStat.cinSourceUrl : tinyFishData?.cinSourceUrl || '',
    llpin: rawWebStat.llpin || tinyFishData?.llpin || '',
    llpinSourceUrl:
      rawWebStat.llpin ? rawWebStat.llpinSourceUrl : tinyFishData?.cinSourceUrl || '',
    gstin: rawWebStat.gstin || tinyFishData?.gstin || '',
    pan: rawWebStat.pan || tinyFishData?.pan || '',
    allLegalNames: Array.from(
      new Set([
        ...rawWebStat.allLegalNames,
        ...(tinyFishData?.legalName ? [tinyFishData.legalName] : []),
      ]),
    ),
  };

  // Steps 2 & 3: Scrape public registries & forums (ZaubaCorp, Tofler, IndiaMART, Justdial,
  // Clutch, AmbitionBox, Reddit, GitHub) & personal LinkedIn /in/ profiles.
  // In person-only mode, skip corporate MCA registries while still scraping personal LinkedIn /in/, Reddit, GitHub & public contacts.
  const forumData = await scrapePublicForumsForLead({
    domain,
    companyName: params.companyName,
    location,
    knownLegalName: targeting.isPersonOnly ? undefined : webStat.legalName || undefined,
    mode: targeting.isPersonOnly ? 'person' : 'organization',
    personCategories: targeting.personCategories,
  });

  // Wayback Machine fallback when live site & TinyFish yield no people or no direct emails
  const waybackSignals =
    contactUsData.contactPeople.length === 0 &&
    contactUsData.emails.length === 0 &&
    !(tinyFishData && (tinyFishData.people.length > 0 || tinyFishData.emails.length > 0))
      ? await fetchWaybackArchivedContactPage(domain)
      : null;

  // Combine previously crawled pages with freshly fetched legal, Contact Us & Team pages
  const allPagesMap = new Map<string, CrawledPageData>();
  for (const p of [...params.pages, ...contactUsData.crawledPages]) {
    allPagesMap.set(p.subpath || p.url, p);
  }
  const combinedPages = Array.from(allPagesMap.values());

  const siteEmails = combinedPages.flatMap((p) => p.emails || []);
  const sitePhones = combinedPages.flatMap((p) => p.phones || []);
  const siteTurnover = combinedPages.flatMap((p) =>
    extractTurnoverMentions(p.extractedTextClean || ''),
  );
  const siteLegal = combinedPages.flatMap((p) => p.legalMentions || []);

  const externalApiEmails = [
    ...(tinyFishData?.emails || []),
    ...getLeadsPeople.map((p) => p.email || ''),
    ...hunterData.people.map((p) => p.email || ''),
  ].filter(Boolean);

  const scrapedEmails = Array.from(
    new Set(
      [
        ...contactUsData.emails,
        ...(tinyFishData?.emails || []),
        ...(waybackSignals?.emails || []),
        ...siteEmails,
        ...forumData.emails,
        ...externalApiEmails,
      ]
        .map((e) => e.toLowerCase().trim())
        .filter(Boolean),
    ),
  ).slice(0, 25);

  const scrapedPhones = Array.from(
    new Set(
      [
        ...contactUsData.phones,
        ...(tinyFishData?.phones || []),
        ...(waybackSignals?.phones || []),
        ...sitePhones,
        ...forumData.phones,
      ]
        .map((p) => normalizePhoneCandidate(p) || p.trim())
        .filter(Boolean),
    ),
  ).slice(0, 20);

  const discoveredLinkedinCompanyUrls = Array.from(
    new Set([
      ...contactUsData.linkedinCompanyUrls,
      ...(tinyFishData?.linkedinCompanyUrls || []),
      ...(waybackSignals?.linkedinCompanyUrls || []),
      ...forumData.linkedinCompanyUrls,
    ]),
  ).slice(0, 6);

  const discoveredLinkedinProfileUrls = Array.from(
    new Set([
      ...contactUsData.linkedinProfileUrls,
      ...(tinyFishData?.linkedinProfileUrls || []),
      ...(waybackSignals?.linkedinProfileUrls || []),
      ...forumData.linkedinProfileUrls,
    ]),
  ).slice(0, 10);

  const discoveredGoogleBusinessUrls = Array.from(
    new Set([
      ...contactUsData.googleBusinessUrls,
      ...(tinyFishData?.googleBusinessUrls || []),
      ...(waybackSignals?.googleBusinessUrls || []),
      ...forumData.googleBusinessUrls,
    ]),
  ).slice(0, 6);

  const turnoverClues = Array.from(
    new Set([...(tinyFishData?.turnoverMentions || []), ...forumData.turnoverMentions, ...siteTurnover]),
  ).slice(0, 10);
  const legalMentions = Array.from(
    new Set([...webStat.allLegalNames, ...siteLegal, ...forumData.legalMentions]),
  ).slice(0, 15);

  // Prioritize legal (/terms, /privacy, /refund-policy), homepage footer, and Contact Us pages FIRST
  const prioritizedPages = [...combinedPages].sort((a, b) => {
    const score = (p: CrawledPageData) => {
      const target = `${p.subpath} ${p.url}`;
      if (/terms|privacy|refund|legal/i.test(target)) return 0;
      if (p.subpath === '/' || p.subpath === '') return 1;
      if (/contact|reach|touch|team|about/i.test(target)) return 2;
      return 3;
    };
    return score(a) - score(b);
  });

  const evidenceSnippet = prioritizedPages
    .map((p) => `[${p.subpath} (${p.url})] ${p.extractedTextClean.slice(0, 2200)}`)
    .join('\n')
    .slice(0, 12_000);

  const forumSnippetText = forumData.snippets
    .map((s) => `[${s.forumName}] ${s.title} — ${s.snippet} (${s.url})`)
    .join('\n')
    .slice(0, 7000);

  const math = computeScopeValueMath({
    isCrossBorderFx,
    estimatedHeadcount: params.estimatedHeadcount,
    estimatedTicketUsd: params.estimatedTicketUsd,
    icpSegment: params.icpSegment,
    activeRules: params.activeRules,
    defaultPurposeCode: params.defaultPurposeCode,
  });

  const observedRegistrySummary = [
    webStat.footerText ? `Homepage Footer Text: ${webStat.footerText.slice(0, 900)}` : '',
    webStat.legalName
      ? `Website Legal Name Hit: ${webStat.legalName} (source: ${webStat.legalNameSourceUrl})`
      : 'Website Legal Name Hit: None',
    webStat.cin
      ? `Website CIN Hit: ${webStat.cin} (source: ${webStat.cinSourceUrl})`
      : 'Website CIN Hit: None',
    webStat.llpin
      ? `Website LLPIN Hit: ${webStat.llpin} (source: ${webStat.llpinSourceUrl})`
      : '',
    webStat.gstin ? `Website GSTIN Hit: ${webStat.gstin} -> Derived PAN: ${webStat.pan}` : '',
    forumData.observedCins.length > 0
      ? `Registry CIN Hits: ${forumData.observedCins.map((c) => `${c.cin} (${c.sourceUrl})`).join('; ')}`
      : '',
    forumData.observedLlpins.length > 0
      ? `Registry LLPIN Hits: ${forumData.observedLlpins.map((l) => `${l.llpin} (${l.sourceUrl})`).join('; ')}`
      : '',
    forumData.observedGstins.length > 0
      ? `Registry GSTIN Hits: ${forumData.observedGstins.join(', ')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  const personNameClean = extractPrimaryNameSegment(params.companyName);
  const prompt = targeting.isPersonOnly
    ? `INPUT (one individual person lead)
- person_lead: ${params.companyName}
- primary_name: ${personNameClean}
- profile_or_site: ${websiteUrl}
- city/state (optional): ${location || 'Not provided'}
- scope: ${params.scopeName || 'Individual Lead Scope'}
- allowed_person_categories: ${targeting.personCategories.join(', ') || params.icpSegment}

OBSERVED PUBLIC EVIDENCE
Contact / Profile Page URL: ${contactUsData.contactPageUrl || websiteUrl}
Observed emails: ${scrapedEmails.slice(0, 12).join(', ') || 'None'}
Observed phones/mobiles/WhatsApp: ${scrapedPhones.slice(0, 10).join(', ') || 'None'}
Observed LinkedIn personal profiles: ${discoveredLinkedinProfileUrls.slice(0, 8).join(', ') || 'None'}
Observed LinkedIn / GitHub people: ${forumData.linkedinPeople.map((p) => `${p.fullName} (${p.rawTitle} · ${p.linkedinUrl || p.sourceNote})`).join('; ') || 'None'}
Observed people on page: ${contactUsData.contactPeople.map((p) => `${p.fullName} (${p.rawTitle})`).join('; ') || 'None'}

Public forum & directory excerpts (LinkedIn, Justdial, Reddit, GitHub):
${forumSnippetText || 'No direct public forum excerpts scraped.'}

Website / Profile excerpts:
${evidenceSnippet || 'No crawled pages available.'}

STEPS (PERSON-TARGETED ENRICHMENT — DO NOT INVENT CORPORATE MCA DATA)
1. Verify this specific individual ("${personNameClean}") and their exact role/category matching: ${targeting.personCategories.join(', ') || params.icpSegment}.
2. Find their publicly listed direct email(s), phone/mobile number(s), and personal LinkedIn profile URL (https://www.linkedin.com/in/<handle>). NEVER guess or fabricate an email, mobile number, or LinkedIn handle.
3. Put this person (and only verified matching contacts for this person) into directorsAndLeaders with their exact fullName, rawTitle (their role/category), email, phone, personal linkedinUrl (https://www.linkedin.com/in/...), and sourceNote.
4. Write a concise 2-sentence pitchSummary tailored to this person and scope "${params.scopeName || 'Active Scope'}" (DO NOT mention cross-border FX savings or MCA filings).
5. Leave corporate MCA fields (cin, llpin, gstin, pan, company_status, roc, company_class, authorised_capital_inr, paid_up_capital_inr, directors) empty/null unless explicitly relevant.

OUTPUT (strict JSON only, no prose):
{
  "lead_name": "${params.companyName}",
  "website": "${websiteUrl}",
  "legal_name": "",
  "entity_type": "Unknown",
  "cin": "",
  "llpin": "",
  "gstin": "",
  "pan": "",
  "company_status": "",
  "incorporation_date": "",
  "roc": "",
  "company_class": "",
  "authorised_capital_inr": null,
  "paid_up_capital_inr": null,
  "registered_address": "",
  "state": "",
  "nic_code": "",
  "industry": "",
  "mca_email": "",
  "directors": [],
  "confidence": "LOW",
  "candidates": [],
  "sources": {"legal_name": "", "cin": ""},
  "notes": "",
  "annualTurnover": "Unverified",
  "turnoverSource": "",
  "companyEmails": [],
  "companyPhones": [],
  "companyLinkedinUrl": "",
  "googleBusinessInfo": "",
  "pitchSummary": "",
  "directorsAndLeaders": [{"fullName": "${personNameClean}", "rawTitle": "", "din": "", "email": "", "phone": "", "linkedinUrl": "", "sourceNote": ""}]
}`
    : `INPUT (one lead)
- lead_name: ${params.companyName}
- website: ${websiteUrl}
- city/state (optional): ${location || 'Not provided'}
- scope: ${params.scopeName || 'Cross-Border Digital Exporters'}

OBSERVED WEBSITE & REGISTRY EVIDENCE (Step 1–3 Pre-Crawl)
${observedRegistrySummary}
Contact Us Page URL: ${contactUsData.contactPageUrl || `https://${domain}/contact`}
Observed legal mentions: ${legalMentions.join('; ') || 'None'}
Observed emails (Contact Us + website + forums): ${scrapedEmails.slice(0, 12).join(', ') || 'None'}
Observed phones/mobiles/WhatsApp: ${scrapedPhones.slice(0, 10).join(', ') || 'None'}
Observed LinkedIn company pages: ${discoveredLinkedinCompanyUrls.join(', ') || 'None'}
Observed LinkedIn personal profiles (/in/): ${discoveredLinkedinProfileUrls.slice(0, 8).join(', ') || 'None'}
Observed actual people from LinkedIn / GitHub: ${forumData.linkedinPeople.map((p) => `${p.fullName} (${p.rawTitle}${p.linkedinHandle ? ` · in/${p.linkedinHandle}` : ''})`).join('; ') || 'None'}
Observed Google Business / Maps links: ${discoveredGoogleBusinessUrls.join(', ') || 'None'}
Observed Contact Us / Team people: ${contactUsData.contactPeople.map((p) => `${p.fullName} (${p.rawTitle})`).join('; ') || 'None'}
Observed turnover/revenue clues: ${turnoverClues.join('; ') || 'None'}
${tinyFishData?.rawSummary ? `TinyFish Live Browser Agent Extraction: ${tinyFishData.rawSummary}\n` : ''}
Public registry & forum excerpts (ZaubaCorp, Tofler, IndiaMART, Justdial, Clutch, AmbitionBox, Reddit, GitHub, LinkedIn):
${forumSnippetText || 'No direct public forum excerpts scraped.'}

Website Footer, /terms, /privacy, /refund-policy, /contact, /about excerpts:
${evidenceSnippet || 'No crawled pages available.'}

STEPS
1. Find the legal name from the website (homepage footer, /terms, /privacy, /contact, /about, /refund-policy).
   - Look for text ending in "Private Limited", "Pvt. Ltd.", "Limited", "LLP", or "OPC".
   - Capture any 21-character CIN (pattern: ^[LU]\\d{5}[A-Z]{2}\\d{4}[A-Z]{3}\\d{6}$) or any LLPIN (pattern: ^[A-Z]{3}-\\d{4}$).
   - Also note the GSTIN (15 characters) if it appears. Characters 3–12 of a GSTIN are the company's PAN.
2. If the site shows no legal name, search the web for:
   "${params.companyName}" "private limited" OR "pvt ltd" ${location}
   Prefer sources such as ZaubaCorp, Tofler, TheCompanyCheck, IndiaMART, Justdial, Clutch, AmbitionBox, Reddit, GitHub, or LinkedIn.
3. Look up the CIN.
   - If you found a CIN, validate its format and confirm that the company name matches.
   - If you only have a name, search "<legal name> CIN" and pick the record whose name AND registered state/city match the lead.
4. Collect MCA master data for the matched CIN:
   company status (Active / Strike Off / Under Liquidation), incorporation date (YYYY-MM-DD), ROC, company class (Private/Public), authorised capital (INR numeric), paid-up capital (INR numeric), registered address, state, NIC/industry code, industry, email on record (mca_email), and current directors with 8-digit DIN and designation.
5. Identify ACTUAL PEOPLE (Founders, Co-Founders, CEO, CFO, Directors, Finance/Ops Heads) and find each person's real personal LinkedIn profile URL (https://www.linkedin.com/in/<handle>), direct email, and mobile/phone number from public web / LinkedIn / forums.
6. Score your confidence:
   - HIGH = the CIN is printed on the company's own website, or the name, city and domain all match.
   - MEDIUM = the name matches exactly but the location is unverified.
   - LOW = multiple possible entities, or only a fuzzy match.
   If confidence is LOW, leave cin empty ("") and list the candidates instead.

RULES
- Accuracy matters more than coverage: NEVER guess, invent, or "complete" a CIN, DIN, phone number, email, LinkedIn handle, or capital figure. If a numeric field is missing, set it to null; if a string field is missing, set it to "".
- Brand name ≠ legal name. Never assume they are the same.
- Record the source URL for the CIN and for the legal name in sources.legal_name and sources.cin.
- Flag leads in notes whose company_status is anything other than Active.
- In directorsAndLeaders, always prefer each person's personal LinkedIn URL (https://www.linkedin.com/in/<handle>) rather than the company LinkedIn page when verified in search results.
- Also populate outreach fields from ZaubaCorp, Tofler, IndiaMART, Justdial, Clutch, AmbitionBox, Reddit, GitHub, Contact Us, LinkedIn, and Google Business: annualTurnover, turnoverSource, companyEmails, companyPhones, companyLinkedinUrl, googleBusinessInfo, pitchSummary, and directorsAndLeaders.${!isCrossBorderFx ? `\n- IMPORTANT: This scope ("${params.scopeName || 'Custom Scope'}") is NOT a cross-border FX payments scope. Write pitchSummary strictly for "${params.scopeName || 'this scope'}" and DO NOT mention FX savings, cross-border wires, or RBI purpose codes.` : ''}

OUTPUT (strict JSON only, no prose):
{
  "lead_name": "${params.companyName}",
  "website": "${websiteUrl}",
  "legal_name": "",
  "entity_type": "Pvt Ltd | Ltd | LLP | OPC | Proprietorship/Unregistered | Unknown",
  "cin": "",
  "llpin": "",
  "gstin": "",
  "pan": "",
  "company_status": "",
  "incorporation_date": "YYYY-MM-DD",
  "roc": "",
  "company_class": "",
  "authorised_capital_inr": null,
  "paid_up_capital_inr": null,
  "registered_address": "",
  "state": "",
  "nic_code": "",
  "industry": "",
  "mca_email": "",
  "directors": [{"name": "", "din": "", "designation": ""}],
  "confidence": "HIGH | MEDIUM | LOW",
  "candidates": [{"legal_name": "", "cin": "", "reason": ""}],
  "sources": {"legal_name": "", "cin": ""},
  "notes": "",
  "annualTurnover": "Unverified",
  "turnoverSource": "",
  "companyEmails": [],
  "companyPhones": [],
  "companyLinkedinUrl": "",
  "googleBusinessInfo": "",
  "pitchSummary": "",
  "directorsAndLeaders": [{"fullName": "", "rawTitle": "", "din": "", "email": "", "phone": "", "linkedinUrl": "", "sourceNote": ""}]
}`;

  const result = await generateWithModelPolicy({
    prompt,
    systemInstruction: targeting.isPersonOnly
      ? 'You are a factual individual-lead contact enrichment researcher. Verify the specific named person’s public contact details (direct email, phone, LinkedIn profile, and role category). Never guess or invent emails, phones, or corporate CINs. Return strictly valid JSON only, no prose.'
      : 'You are a B2B data enrichment agent for Indian companies. For each lead, find the company\'s registered legal entity and its MCA (Ministry of Corporate Affairs) details, plus verified Contact Us outreach details. Accuracy matters more than coverage: never guess or invent a CIN, DIN, phone number, email, or capital figure. Brand name is not legal name. Return strictly valid JSON only, no prose.',
    responseSchema: params.enableSearchGrounding ? undefined : ENRICHMENT_SCHEMA,
    expectJson: true,
    useSearchGrounding: Boolean(params.enableSearchGrounding),
    aiMode: params.aiMode || 'lite_hybrid',
    modelPolicy: params.modelPolicy,
    fallbackApiKey: params.fallbackApiKey,
  });

  let parsed: RawMcaAiPayload & {
    annualTurnover?: string;
    turnoverSource?: string;
    companyEmails?: string[];
    companyPhones?: string[];
    companyLinkedinUrl?: string;
    googleBusinessInfo?: string;
    pitchSummary?: string;
    directorsAndLeaders?: Array<{
      fullName?: string;
      rawTitle?: string;
      din?: string;
      email?: string;
      phone?: string;
      linkedinUrl?: string;
      sourceNote?: string;
    }>;
  } = {};

  try {
    parsed = extractJsonFromModelText(result.text);
  } catch {
    parsed = {
      lead_name: params.companyName,
      website: websiteUrl,
      legal_name: webStat.legalName || '',
      cin: webStat.cin || '',
      llpin: webStat.llpin || '',
      gstin: webStat.gstin || '',
      pan: webStat.pan || '',
      company_status: '',
      confidence: webStat.cin || webStat.llpin ? 'HIGH' : 'LOW',
      sources: {
        legal_name: webStat.legalNameSourceUrl || '',
        cin: webStat.cinSourceUrl || webStat.llpinSourceUrl || '',
      },
      annualTurnover: turnoverClues[0] || 'Unverified',
      turnoverSource: forumData.forumSources[0] || '',
      companyEmails: scrapedEmails,
      companyPhones: scrapedPhones,
      companyLinkedinUrl: discoveredLinkedinCompanyUrls[0] || '',
      googleBusinessInfo: discoveredGoogleBusinessUrls[0] || '',
      pitchSummary: isCrossBorderFx
        ? `${params.companyName} (${domain}) qualified under ${params.icpSegment} with modeled annual FX savings of $${math.annualSavingsUsd.toLocaleString()}.`
        : targeting.isPersonOnly
          ? `${params.companyName} (${domain}) matched target person category ${params.icpSegment} for ${params.scopeName || 'active scope'}.`
          : `${params.companyName} (${domain}) qualified under ${params.icpSegment} for ${params.scopeName || 'active scope'}.`,
      directorsAndLeaders: [],
    };
  }

  // Run deterministic MCA validator & guardrails (strict CIN/LLPIN/GSTIN/PAN/DIN, LOW-confidence CIN clear, status flag)
  const { report: mcaReport, statusFlagged } = normalizeStrictMcaReport({
    leadName: params.companyName,
    website: websiteUrl,
    ai: parsed,
    websiteStatutory: webStat,
    registryStatutory: forumData,
  });

  // Merge, verify (MX per domain + SMTP probe + catch-all), filter & rank all candidate emails
  const aiCompanyEmails = Array.isArray(parsed.companyEmails)
    ? extractEmails(parsed.companyEmails.join(' '))
    : [];
  const aiLeaderEmails = Array.isArray(parsed.directorsAndLeaders)
    ? extractEmails(
        parsed.directorsAndLeaders
          .map((d) => String(d?.email || ''))
          .filter(Boolean)
          .join(' '),
      )
    : [];
  const aiPhones = Array.isArray(parsed.companyPhones)
    ? extractPhones(parsed.companyPhones.join(' '))
    : [];
  const aiLinkedin = extractLinkedInUrls(
    `${parsed.companyLinkedinUrl || ''} ${(result.groundingUrls || []).join(' ')}`,
  );
  const aiGoogleBiz = extractGoogleBusinessUrls(
    `${parsed.googleBusinessInfo || ''} ${(result.groundingUrls || []).join(' ')}`,
  );

  const emailVerification = await verifyAndRankLeadEmails({
    leadDomain: domain,
    siteMailtoEmails: contactUsData.mailtoEmails || [],
    siteTextEmails: [...contactUsData.emails, ...siteEmails],
    tinyFishEmails: tinyFishData?.emails || [],
    waybackEmails: waybackSignals?.emails || [],
    forumEmails: forumData.emails,
    aiEmails: [...aiCompanyEmails, ...aiLeaderEmails],
    hasSearchGrounding:
      Boolean(params.enableSearchGrounding) &&
      Array.isArray(result.groundingUrls) &&
      result.groundingUrls.length > 0,
    hunterEmails: hunterData.people
      .filter((p) => p.email)
      .map((p) => ({
        email: p.email!,
        status: (hunterData.acceptAll ? 'accept_all' : p.emailStatus || 'unverified') as EmailConfidence,
      })),
    getLeadsEmails: getLeadsPeople
      .filter((p) => p.email)
      .map((p) => ({
        email: p.email!,
        status: (p.emailStatus || 'unverified') as EmailConfidence,
      })),
    mcaEmail: mcaReport.mca_email,
  });

  const companyEmails = emailVerification.companyEmails;
  const companyPhones = Array.from(new Set([...scrapedPhones, ...aiPhones])).slice(0, 20);
  const companyLinkedinUrl =
    discoveredLinkedinCompanyUrls[0] || aiLinkedin.companyUrls[0] || '';
  const allProfileLinkedins = Array.from(
    new Set([...discoveredLinkedinProfileUrls, ...aiLinkedin.profileUrls]),
  );
  const googleBusinessUrl = discoveredGoogleBusinessUrls[0] || aiGoogleBiz[0] || '';

  // Determine best annual turnover string
  const rawTurnover = String(parsed.annualTurnover || '').trim();
  const annualTurnover =
    rawTurnover && rawTurnover.toLowerCase() !== 'unknown' && rawTurnover.toLowerCase() !== 'n/a'
      ? rawTurnover.slice(0, 115)
      : (turnoverClues[0] || 'Unverified').slice(0, 115);

  const groundingForumLabels = (result.groundingUrls || [])
    .map((u) => classifyForumSourceLabel(u))
    .filter((x): x is string => Boolean(x));

  const contactChannelLabels: string[] = [];
  if (contactUsData.crawledPages.length > 0) contactChannelLabels.push('Website Legal & Contact Us');
  if (tinyFishData?.used) contactChannelLabels.push('TinyFish Web Agent');
  if (mcaReport.cin || mcaReport.llpin) contactChannelLabels.push('MCA Registry');
  if (waybackSignals) contactChannelLabels.push('Wayback Archive');
  if (getLeadsPeople.length > 0) contactChannelLabels.push('GetLeads API');
  if (hunterData.people.length > 0) contactChannelLabels.push('Hunter.io v2');
  if (companyLinkedinUrl || allProfileLinkedins.length > 0) contactChannelLabels.push('LinkedIn');
  if (googleBusinessUrl || parsed.googleBusinessInfo) {
    contactChannelLabels.push('Google Business / Contacts');
  }

  const forumSources = Array.from(
    new Set([
      ...contactChannelLabels,
      ...forumData.forumSources,
      ...groundingForumLabels,
      ...(parsed.turnoverSource ? [String(parsed.turnoverSource).trim()] : []),
    ]),
  )
    .filter(Boolean)
    .slice(0, 20);

  const turnoverSource = String(
    parsed.turnoverSource ||
      (annualTurnover !== 'Unverified' ? forumSources[0] || 'Public Web / Directory' : ''),
  )
    .trim()
    .slice(0, 150);

  const sourceUrls = Array.from(
    new Set([
      ...(mcaReport.sources.cin ? [mcaReport.sources.cin] : []),
      ...(mcaReport.sources.legal_name ? [mcaReport.sources.legal_name] : []),
      ...(contactUsData.contactPageUrl ? [contactUsData.contactPageUrl] : []),
      ...(tinyFishData?.sourceUrls || []),
      ...(waybackSignals?.pageUrl ? [waybackSignals.pageUrl] : []),
      ...(companyLinkedinUrl ? [companyLinkedinUrl] : []),
      ...(googleBusinessUrl ? [googleBusinessUrl] : []),
      ...(result.groundingUrls || []),
      ...forumData.sourceUrls,
    ]),
  ).slice(0, 18);

  // Convert MCA directors into leader candidates so verified directors + DINs flow into contacts too
  const mcaDirectorCandidates = mcaReport.directors.map((d) => ({
    fullName: d.name,
    rawTitle: d.designation || 'Director',
    din: d.din,
    email: '',
    phone: '',
    linkedinUrl: '',
    sourceNote: mcaReport.sources.cin
      ? `MCA Director (${mcaReport.sources.cin})`
      : 'MCA Director Record',
  }));

  const tinyFishDirectorCandidates = (tinyFishData?.directors || []).map((d) => ({
    fullName: d.name,
    rawTitle: d.designation || 'Director',
    din: d.din,
    email: '',
    phone: '',
    linkedinUrl: '',
    sourceNote: 'TinyFish Web Agent (Director)',
  }));

  // Strict role filtering first, then merge TinyFish, MCA directors, LinkedIn/GitHub people, Contact Us / Wayback / GetLeads / Hunter people & guaranteed minimum 1 contact
  const forumPeopleCandidates = (forumData.linkedinPeople || []).map((p) => ({
    fullName: p.fullName,
    rawTitle: p.rawTitle,
    din: '',
    email: p.email || '',
    phone: p.phone || '',
    linkedinUrl: p.linkedinUrl || '',
    sourceNote: p.sourceNote || 'LinkedIn / Public Forum',
  }));

  const rawLeaderCandidates: Array<{
    fullName?: string;
    rawTitle?: string;
    din?: string;
    email?: string;
    emailStatus?: EmailConfidence;
    phone?: string;
    linkedinUrl?: string;
    sourceNote?: string;
  }> = [
    ...(tinyFishData?.people || []),
    ...tinyFishDirectorCandidates,
    ...getLeadsPeople,
    ...hunterData.people,
    ...(parsed.directorsAndLeaders || []),
    ...forumPeopleCandidates,
    ...mcaDirectorCandidates,
    ...contactUsData.contactPeople.map((p) => ({
      fullName: p.fullName,
      rawTitle: p.rawTitle,
      din: '',
      email: p.email || '',
      phone: p.phone || '',
      linkedinUrl: p.linkedinUrl || '',
      sourceNote: `Contact Us / Team page (${contactUsData.contactPageUrl})`,
    })),
    ...(waybackSignals?.contactPeople || []).map((p) => ({
      fullName: p.fullName,
      rawTitle: p.rawTitle,
      din: '',
      email: p.email || '',
      phone: p.phone || '',
      linkedinUrl: p.linkedinUrl || '',
      sourceNote: `Wayback Machine Archive (${waybackSignals?.pageUrl || ''})`,
    })),
  ];

  // Collect all personal /in/ LinkedIn URLs found across AI output, forums, website, TinyFish, and grounding
  const aiPersonalLinkedins = rawLeaderCandidates
    .map((p) => normalizeLinkedInUrl(String(p.linkedinUrl || '')))
    .filter((u) => isPersonalLinkedInUrl(u));
  const combinedProfileLinkedins = Array.from(
    new Set([...allProfileLinkedins, ...aiPersonalLinkedins]),
  ).slice(0, 18);

  const strictContacts: EnrichmentContactDraft[] = [];
  const seenNames = new Set<string>();

  for (const person of rawLeaderCandidates) {
    const fullName = String(person.fullName || '').trim();
    const rawTitle = String(person.rawTitle || '').trim();
    if (!fullName || fullName.length < 3) continue;

    const normalizedRole = resolveTargetRoleForScope({
      rawTitle,
      isPersonOnly: targeting.isPersonOnly,
      personCategories: targeting.personCategories,
    });
    if (!normalizedRole) continue;

    const nameKey = fullName.toLowerCase();
    if (seenNames.has(nameKey)) continue;
    seenNames.add(nameKey);

    const { email, confidence } = classifyContactEmail({
      fullName,
      observedEmail: person.email,
      observedStatus: hunterData.acceptAll ? 'accept_all' : person.emailStatus,
      domain,
      scrapedEmails: companyEmails,
      mxValid: params.mxValid,
      verifiedEmailMap: emailVerification.byEmail,
    });

    const directPhone = normalizePhoneCandidate(String(person.phone || '')) || '';
    const assignedPhone = directPhone || companyPhones[0] || '';
    const cleanDin = String(person.din || '').replace(/\D/g, '');
    const validDin = DIN_STRICT_REGEX.test(cleanDin) ? cleanDin : '';

    const rawNormalizedLi = normalizeLinkedInUrl(String(person.linkedinUrl || ''));
    const personalLi = isPersonalLinkedInUrl(rawNormalizedLi)
      ? rawNormalizedLi
      : matchPersonalLinkedInUrlForName(fullName, combinedProfileLinkedins, forumData.linkedinPeople);

    strictContacts.push({
      fullName: fullName.slice(0, 150),
      rawTitle: rawTitle.slice(0, 150),
      normalizedRole,
      din: validDin,
      email: email.slice(0, 190),
      phone: assignedPhone.slice(0, 55),
      emailConfidence: confidence,
      mxValid: params.mxValid,
      linkedinUrl: (personalLi || String(person.linkedinUrl || '').trim()).slice(0, 480),
      sourceNote: String(person.sourceNote || 'Contact Us, LinkedIn & MCA enrichment')
        .trim()
        .slice(0, 280),
    });

    if (strictContacts.length >= 6) break;
  }

  // Targeted per-person LinkedIn /in/ lookup for actual named contacts still missing a personal LinkedIn ID
  const peopleNeedingLinkedin = (
    strictContacts.length > 0
      ? strictContacts
      : rawLeaderCandidates
          .filter((p) => p.fullName && String(p.fullName).trim().length >= 3)
          .slice(0, 3)
          .map((p) => ({
            fullName: String(p.fullName || '').trim(),
            rawTitle: String(p.rawTitle || '').trim(),
            linkedinUrl: String(p.linkedinUrl || '').trim(),
          }))
  )
    .filter((p) => !isPersonalLinkedInUrl(p.linkedinUrl))
    .slice(0, 4);

  const enrichedLinkedinPeople: PublicForumPersonProfile[] = [...(forumData.linkedinPeople || [])];
  if (peopleNeedingLinkedin.length > 0) {
    const lookedUpMap = await lookupLinkedInProfilesForPeople({
      people: peopleNeedingLinkedin,
      companyName: params.companyName,
      domain,
      location,
      isPersonOnly: targeting.isPersonOnly,
    });
    if (lookedUpMap.size > 0) {
      if (!forumSources.includes('LinkedIn People Profile')) {
        forumSources.push('LinkedIn People Profile');
      }
      for (const profile of lookedUpMap.values()) {
        enrichedLinkedinPeople.push(profile);
        if (profile.linkedinUrl && !combinedProfileLinkedins.includes(profile.linkedinUrl)) {
          combinedProfileLinkedins.push(profile.linkedinUrl);
        }
      }
      for (const contact of strictContacts) {
        if (isPersonalLinkedInUrl(contact.linkedinUrl)) continue;
        const primaryKey = extractPrimaryNameSegment(contact.fullName).toLowerCase();
        const found = lookedUpMap.get(primaryKey) || lookedUpMap.get(contact.fullName.toLowerCase());
        if (found?.linkedinUrl) {
          contact.linkedinUrl = found.linkedinUrl.slice(0, 480);
          if (!contact.email && found.email) {
            const cleanFoundEmail = cleanEmailCandidate(found.email);
            if (cleanFoundEmail && emailVerification.byEmail.has(cleanFoundEmail)) {
              contact.email = cleanFoundEmail.slice(0, 190);
              contact.emailConfidence = emailVerification.byEmail.get(cleanFoundEmail)!.confidence;
            }
          }
          if (!contact.phone && found.phone) {
            contact.phone = found.phone.slice(0, 55);
          }
        }
      }
    }
  }

  const contacts = ensureMinimumQualifiedContacts({
    companyName: params.companyName,
    domain,
    mxValid: params.mxValid,
    existingContacts: strictContacts,
    fallbackPeople: rawLeaderCandidates,
    companyEmails,
    companyPhones,
    linkedinCompanyUrl: companyLinkedinUrl,
    linkedinProfileUrls: combinedProfileLinkedins,
    linkedinPeople: enrichedLinkedinPeople,
    googleBusinessUrl,
    googleBusinessInfo: parsed.googleBusinessInfo,
    contactPageUrl: contactUsData.contactPageUrl || tinyFishData?.contactPageUrl,
    verifiedEmailMap: emailVerification.byEmail,
  });

  const formattedPaidUp = formatInrAmount(
    mcaReport.paid_up_capital_inr,
    String(parsed.paidUpCapital || ''),
  );
  const rocStateDisplay =
    mcaReport.roc && mcaReport.state && !mcaReport.roc.toLowerCase().includes(mcaReport.state.toLowerCase())
      ? `${mcaReport.roc} (${mcaReport.state})`
      : mcaReport.roc || mcaReport.state || '';

  return {
    legalName: mcaReport.legal_name,
    cin: mcaReport.cin,
    entityType: mcaReport.entity_type,
    llpin: mcaReport.llpin,
    gstin: mcaReport.gstin,
    pan: mcaReport.pan,
    rocState: rocStateDisplay.slice(0, 110),
    incorporationDate: mcaReport.incorporation_date,
    paidUpCapital: formattedPaidUp,
    companyStatus: mcaReport.company_status || 'Unverified',
    companyClass: mcaReport.company_class,
    authorisedCapitalInr: mcaReport.authorised_capital_inr,
    paidUpCapitalInr: mcaReport.paid_up_capital_inr,
    registeredAddress: mcaReport.registered_address,
    state: mcaReport.state,
    nicCode: mcaReport.nic_code,
    industry: mcaReport.industry,
    mcaEmail: mcaReport.mca_email,
    mcaConfidence: mcaReport.confidence,
    statusFlagged,
    legalNameSourceUrl: mcaReport.sources.legal_name,
    cinSourceUrl: mcaReport.sources.cin,
    mcaNotes: mcaReport.notes,
    mcaReport,
    annualTurnover,
    turnoverSource,
    companyEmails,
    companyPhones,
    forumSources,
    ...math,
    pitchSummary: String(
      parsed.pitchSummary ||
        (isCrossBorderFx
          ? `${params.companyName} matches ${params.icpSegment} with projected savings of $${math.annualSavingsUsd.toLocaleString()}/yr (${math.purposeCode}).`
          : targeting.isPersonOnly
            ? `${params.companyName} matches target person category ${params.icpSegment} under ${params.scopeName || 'this scope'}.`
            : `${params.companyName} qualified under ${params.icpSegment} for ${params.scopeName || 'this scope'}.`),
    ).slice(0, 1900),
    sourceUrls,
    contacts,
    modelMeta: result.modelMeta,
  };
}
