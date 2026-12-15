import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import * as cheerio from 'cheerio';
import type {
  CrawledPageData,
  CrawlResultPayload,
  ModelExecutionMeta,
  ModelPolicyConfig,
} from '../src/shared/types.ts';
import { normalizeDomain } from './domain.ts';
import { generateWithModelPolicy } from './gemini.ts';
import { readResponseTextBounded, safeFetch } from './ssrf.ts';

const SUBPATH_GROUPS: string[][] = [
  ['/'],
  ['/about', '/about-us', '/company', '/team'],
  ['/contact', '/contact-us'],
  ['/services', '/what-we-do', '/solutions'],
  ['/pricing', '/plans'],
  ['/terms', '/terms-of-service', '/privacy', '/privacy-policy', '/refund-policy'],
  ['/case-studies', '/portfolio', '/work'],
];

const TECH_SIGNATURES: Array<{ name: string; pattern: RegExp }> = [
  { name: 'Shopify', pattern: /cdn\.shopify\.com|myshopify\.com|\bshopify\b/i },
  { name: 'Webflow', pattern: /website-files\.com|\bwebflow\b/i },
  { name: 'HubSpot', pattern: /hs-scripts\.com|hubspot\.net|\bhubspot\b/i },
  { name: 'WordPress', pattern: /wp-content|wp-includes|\bwordpress\b/i },
  { name: 'React/Next.js', pattern: /__NEXT_DATA__|\/_next\/static|data-reactroot/i },
  { name: 'WooCommerce', pattern: /woocommerce/i },
  { name: 'Stripe', pattern: /js\.stripe\.com|\bstripe\b/i },
  { name: 'PayPal', pattern: /paypal\.com|\bpaypal\b/i },
  { name: 'Wise', pattern: /\bwise\.com\b|\btransferwise\b/i },
  { name: 'Razorpay', pattern: /checkout\.razorpay\.com|\brazorpay\b/i },
  { name: 'Google Tag Manager', pattern: /googletagmanager\.com|GTM-[A-Z0-9]+/i },
];

function extractCurrencies(text: string): string[] {
  const found = new Set<string>();
  if (/\$\s?\d|\bUSD\b/i.test(text)) found.add('USD ($)');
  if (/£\s?\d|\bGBP\b/i.test(text)) found.add('GBP (£)');
  if (/€\s?\d|\bEUR\b/i.test(text)) found.add('EUR (€)');
  if (/₹\s?\d|\bINR\b|\bRs\.?\s?\d/i.test(text)) found.add('INR (₹)');
  if (/\bAUD\b|A\$\s?\d/i.test(text)) found.add('AUD');
  if (/\bAED\b|\bDHS\b/i.test(text)) found.add('AED');
  return Array.from(found);
}

export function extractEmails(text: string): string[] {
  const matches = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [];
  const unique = new Set<string>();
  for (const m of matches) {
    const clean = m.toLowerCase().trim().replace(/^[.,;:'"]+|[.,;:'"]+$/g, '');
    if (
      !clean ||
      clean.length > 140 ||
      clean.endsWith('.png') ||
      clean.endsWith('.jpg') ||
      clean.endsWith('.jpeg') ||
      clean.endsWith('.gif') ||
      clean.endsWith('.svg') ||
      clean.endsWith('.webp') ||
      clean.endsWith('.css') ||
      clean.endsWith('.js') ||
      clean.includes('example.com') ||
      clean.includes('yourdomain.com') ||
      clean.includes('sentry.io') ||
      clean.includes('wixpress.com') ||
      clean.includes('cloudflare.com') ||
      clean.startsWith('noreply@') ||
      clean.startsWith('no-reply@')
    ) {
      continue;
    }
    unique.add(clean);
    if (unique.size >= 25) break;
  }
  return Array.from(unique);
}

export function normalizePhoneCandidate(raw: string): string | null {
  const trimmed = raw.replace(/^tel:/i, '').trim();
  if (!trimmed) return null;
  // Reject obvious dates or CSS/version strings
  if (/^\d{4}[-/.]\d{2}[-/.]\d{2}$/.test(trimmed)) return null;
  if (/^\d{2}[-/.]\d{2}[-/.]\d{4}$/.test(trimmed)) return null;

  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) return null;
  // Reject repeating sequences like 0000000000 or 1234567890
  if (/^(\d)\1{7,}$/.test(digits) || digits === '1234567890') return null;

  // Format Indian 10-digit mobile numbers starting with 6-9 consistently
  if (digits.length === 10 && /^[6-9]\d{9}$/.test(digits)) {
    return `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`;
  }
  if (digits.length === 12 && digits.startsWith('91') && /^[6-9]/.test(digits.slice(2))) {
    const local = digits.slice(2);
    return `+91 ${local.slice(0, 5)} ${local.slice(5)}`;
  }
  if (digits.length === 11 && digits.startsWith('0') && /^[6-9]/.test(digits.slice(1))) {
    const local = digits.slice(1);
    return `+91 ${local.slice(0, 5)} ${local.slice(5)}`;
  }

  return trimmed.replace(/\s+/g, ' ').slice(0, 32);
}

export function extractPhones(text: string): string[] {
  const pattern =
    /(?:\+91[\s.-]?[6-9]\d{4}[\s.-]?\d{5}|\+91[\s.-]?[6-9]\d{9}|(?:\+|00)[1-9]\d{0,2}[\s.-]?\(?\d{2,5}\)?[\s.-]?\d{3,4}[\s.-]?\d{3,5}|\b0?[6-9]\d{4}[\s.-]?\d{5}\b)/g;
  const matches = text.match(pattern) || [];
  const byDigits = new Map<string, string>();
  for (const m of matches) {
    const normalized = normalizePhoneCandidate(m);
    if (!normalized) continue;
    const key = normalized.replace(/\D/g, '').slice(-10);
    if (!byDigits.has(key)) {
      byDigits.set(key, normalized);
    }
    if (byDigits.size >= 15) break;
  }
  return Array.from(byDigits.values());
}

export function extractTurnoverMentions(text: string): string[] {
  const found = new Set<string>();
  const patterns = [
    /(?:annual\s+)?(?:turnover|revenue|arr|gmv)\s*(?:is|of|:|-|–|approx\.?|estimated|range)?\s*(?:rs\.?|inr|₹|usd|\$|us\$)?\s*\d+(?:\.\d+)?(?:\s*(?:-|to|–)\s*(?:rs\.?|inr|₹|usd|\$|us\$)?\s*\d+(?:\.\d+)?)?\s*(?:cr(?:ore)?s?|lakh(?:s)?|lac(?:s)?|million|billion|mn|bn|m|k)\b/gi,
    /(?:₹|rs\.?|inr)\s*\d+(?:\.\d+)?(?:\s*(?:-|to|–)\s*\d+(?:\.\d+)?)?\s*(?:cr(?:ore)?s?|lakh(?:s)?|lac(?:s)?)\s*(?:annual\s+)?(?:turnover|revenue)?/gi,
    /(?:usd|\$|us\$)\s*\d+(?:\.\d+)?(?:\s*(?:-|to|–)\s*\$?\d+(?:\.\d+)?)?\s*(?:million|billion|mn|m)\s*(?:annual\s+)?(?:revenue|turnover|arr)/gi,
  ];
  for (const regex of patterns) {
    const matches = text.match(regex) || [];
    for (const m of matches) {
      const clean = m.replace(/\s+/g, ' ').trim();
      if (clean.length >= 4 && clean.length <= 100) {
        found.add(clean);
      }
      if (found.size >= 12) break;
    }
  }
  return Array.from(found);
}

export const CIN_STRICT_REGEX = /^[LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}$/;
export const LLPIN_STRICT_REGEX = /^[A-Z]{3}-\d{4}$/;
export const GSTIN_STRICT_REGEX = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const PAN_STRICT_REGEX = /^[A-Z]{5}\d{4}[A-Z]$/;

export interface StatutoryIdentifierMatch {
  legalNames: string[];
  cins: string[];
  llpins: string[];
  gstins: string[];
  pans: string[];
}

export function extractStatutoryIdentifiers(text: string): StatutoryIdentifierMatch {
  const legalNames = new Set<string>();
  const cins = new Set<string>();
  const llpins = new Set<string>();
  const gstins = new Set<string>();
  const pans = new Set<string>();

  const safeText = text || '';

  // Legal entity names ending in Private Limited, Pvt. Ltd., Limited, LLP, or OPC
  const legalPatterns = [
    /\b[A-Z][A-Za-z0-9&.,'()\-/\s]{1,70}?(?:\(OPC\)\s*)?(?:Private\s+Limited|Pvt\.?\s*Ltd\.?|Limited|LLP|OPC)\b/g,
  ];
  for (const regex of legalPatterns) {
    const matches = safeText.match(regex) || [];
    for (const raw of matches) {
      const clean = raw
        .replace(/^[\s.,;:|©\-–—]+/, '')
        .replace(/\b(?:copyright|all\s+rights\s+reserved|powered\s+by|operated\s+by|owned\s+by|registered\s+as|by|of|for|the)\s+/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (
        clean.length >= 6 &&
        clean.length <= 120 &&
        !/^(?:Private|Pvt|Limited|LLP|OPC)\b/i.test(clean) &&
        !/\b(?:identification\s+number|corporate\s+identification|\bcin\b|\bllpin\b|\bgstin\b|\bpan\b|registration\s+number|registered\s+entity|legal\s+name|company\s+name|or\s+(?:llp|opc|pvt|private|limited))\b/i.test(clean)
      ) {
        legalNames.add(clean);
      }
      if (legalNames.size >= 12) break;
    }
  }

  // 21-char Indian CIN
  const cinMatches = safeText.toUpperCase().match(/\b[LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}\b/g) || [];
  for (const m of cinMatches) {
    if (CIN_STRICT_REGEX.test(m)) cins.add(m);
  }

  // 8-char Indian LLPIN (AAA-1234) — only accept when near LLP/LLPIN context or valid pattern excluding common codes
  const llpinContextRegex = /(?:LLPIN|LLP\s*(?:ID|No\.?|Number|Registration)?|CIN)\s*[:#\-–]?\s*([A-Z]{3}-\d{4})\b/gi;
  let llpinMatch: RegExpExecArray | null;
  while ((llpinMatch = llpinContextRegex.exec(safeText)) !== null) {
    const candidate = (llpinMatch[1] || '').toUpperCase();
    if (LLPIN_STRICT_REGEX.test(candidate)) llpins.add(candidate);
  }

  // 15-char Indian GSTIN -> chars 3-12 (0-indexed 2..12) are company PAN
  const gstinMatches =
    safeText.toUpperCase().match(/\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/g) || [];
  for (const g of gstinMatches) {
    if (GSTIN_STRICT_REGEX.test(g)) {
      gstins.add(g);
      const derivedPan = g.slice(2, 12);
      if (PAN_STRICT_REGEX.test(derivedPan)) {
        pans.add(derivedPan);
      }
    }
  }

  return {
    legalNames: Array.from(legalNames).slice(0, 12),
    cins: Array.from(cins).slice(0, 6),
    llpins: Array.from(llpins).slice(0, 6),
    gstins: Array.from(gstins).slice(0, 6),
    pans: Array.from(pans).slice(0, 6),
  };
}

export function extractLegalMentions(text: string): string[] {
  const ids = extractStatutoryIdentifiers(text);
  return Array.from(
    new Set([
      ...ids.legalNames,
      ...ids.cins,
      ...ids.llpins,
      ...ids.gstins.map((g) => `GSTIN:${g}`),
    ]),
  ).slice(0, 20);
}

function extractTechStack(rawHtml: string): string[] {
  const found: string[] = [];
  for (const sig of TECH_SIGNATURES) {
    if (sig.pattern.test(rawHtml)) {
      found.push(sig.name);
    }
  }
  return found;
}

export function normalizeLinkedInUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  let candidate = trimmed;
  if (!/^https?:\/\//i.test(candidate)) {
    if (/^(?:www\.|[a-z]{2,3}\.)?linkedin\.com\//i.test(candidate)) {
      candidate = `https://${candidate}`;
    } else if (/^in\/[a-zA-Z0-9._%-]+/i.test(candidate)) {
      candidate = `https://www.linkedin.com/${candidate}`;
    } else {
      return '';
    }
  }
  try {
    const parsed = new URL(candidate);
    if (!/(^|\.)linkedin\.com$/i.test(parsed.hostname)) return '';
    const match = parsed.pathname.match(/^\/(in|company)\/([^/?#]+)/i);
    if (!match) return '';
    const kind = match[1].toLowerCase();
    const rawSlug = decodeURIComponent(match[2]).replace(/[),.;'"<>]+$/g, '').trim();
    if (!rawSlug || rawSlug.length < 2) return '';
    if (/^(?:dir|pub|search|feed|jobs|learning|login|signup|authwall)$/i.test(rawSlug)) {
      return '';
    }
    return `https://www.linkedin.com/${kind}/${rawSlug}`;
  } catch {
    return '';
  }
}

export function isPersonalLinkedInUrl(rawUrl: string): boolean {
  const norm = normalizeLinkedInUrl(rawUrl);
  return /^https:\/\/www\.linkedin\.com\/in\/[^/?#]+$/i.test(norm);
}

export function extractLinkedInHandle(rawUrl: string): string {
  const norm = normalizeLinkedInUrl(rawUrl);
  const match = norm.match(/^https:\/\/www\.linkedin\.com\/in\/([^/?#]+)$/i);
  return match ? match[1] : '';
}

export function extractLinkedInUrls(textOrHtml: string): {
  companyUrls: string[];
  profileUrls: string[];
} {
  const companySet = new Set<string>();
  const profileSet = new Set<string>();
  const matches =
    textOrHtml.match(
      /https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/(?:company|in)\/[a-zA-Z0-9._%-]+/gi,
    ) || [];

  for (const raw of matches) {
    const clean = normalizeLinkedInUrl(raw);
    if (!clean) continue;
    if (/linkedin\.com\/company\//i.test(clean)) {
      companySet.add(clean);
    } else if (/linkedin\.com\/in\//i.test(clean)) {
      profileSet.add(clean);
    }
    if (companySet.size >= 8 && profileSet.size >= 14) break;
  }

  return {
    companyUrls: Array.from(companySet),
    profileUrls: Array.from(profileSet),
  };
}

export function extractGoogleBusinessUrls(textOrHtml: string): string[] {
  const found = new Set<string>();
  const matches =
    textOrHtml.match(
      /https?:\/\/(?:(?:www\.)?google\.[a-z.]+\/maps[^\s"'<>)]*|maps\.google\.[a-z.]+[^\s"'<>)]*|maps\.app\.goo\.gl\/[a-zA-Z0-9_-]+|goo\.gl\/maps\/[a-zA-Z0-9_-]+|g\.page\/[a-zA-Z0-9._/-]+)/gi,
    ) || [];

  for (const raw of matches) {
    const clean = raw.replace(/[),.;'"<>]+$/g, '').trim();
    if (clean.length >= 14 && clean.length <= 450) {
      found.add(clean);
    }
    if (found.size >= 6) break;
  }

  return Array.from(found);
}

export function extractWhatsAppPhones(rawHtml: string): string[] {
  const found = new Set<string>();
  const patterns = [
    /https?:\/\/(?:api\.)?whatsapp\.com\/send\?[^"'<>\s]*phone=([+\d%20-]{10,20})/gi,
    /https?:\/\/wa\.me\/([+\d]{10,16})/gi,
  ];
  for (const regex of patterns) {
    let match: RegExpExecArray | null;
    while ((match = regex.exec(rawHtml)) !== null) {
      const decoded = decodeURIComponent(match[1] || '');
      const norm = normalizePhoneCandidate(decoded);
      if (norm) found.add(norm);
      if (found.size >= 8) break;
    }
  }
  return Array.from(found);
}

export function discoverContactSubpathsFromHtml(rawHtml: string, baseOrigin: string): string[] {
  const $ = cheerio.load(rawHtml);
  const subpaths = new Set<string>();
  let baseHost = '';
  try {
    baseHost = new URL(baseOrigin).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return [];
  }

  const CONTACT_LINK_PATTERN =
    /\b(contact|reach[\s-]?us|get[\s-]?in[\s-]?touch|connect|team|leadership|founders?|about[\s-]?us|about|people|office|locations?|terms|privacy|refund|cancellation|legal)\b/i;

  $('a[href]').each((_, el) => {
    if (subpaths.size >= 12) return;
    const href = ($(el).attr('href') || '').trim();
    const label = $(el).text().replace(/\s+/g, ' ').trim();
    if (!href || href.startsWith('#') || /^(mailto:|tel:|javascript:)/i.test(href)) return;
    if (!CONTACT_LINK_PATTERN.test(href) && !CONTACT_LINK_PATTERN.test(label)) return;

    try {
      const parsed = new URL(href, baseOrigin);
      const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
      if (host !== baseHost) return;
      const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
      if (pathname === '/' || /\.(pdf|png|jpg|jpeg|svg|zip|mp4)$/i.test(pathname)) return;
      subpaths.add(pathname);
    } catch {
      // ignore invalid href
    }
  });

  // Prioritize legal/terms/privacy/refund + contact paths before general about/team paths
  return Array.from(subpaths).sort((a, b) => {
    const score = (p: string) =>
      /terms|privacy|refund|legal/i.test(p)
        ? 0
        : /contact|reach|touch|connect/i.test(p)
          ? 1
          : /about|team|leader|founder/i.test(p)
            ? 2
            : 3;
    return score(a) - score(b);
  });
}

export interface ContactPageSignals {
  pageUrl: string;
  emails: string[];
  phones: string[];
  linkedinCompanyUrls: string[];
  linkedinProfileUrls: string[];
  googleBusinessUrls: string[];
  contactPeople: Array<{
    fullName: string;
    rawTitle: string;
    email?: string;
    phone?: string;
    linkedinUrl?: string;
  }>;
}

export function extractContactUsSignalsFromHtml(
  rawHtml: string,
  pageUrl: string,
): ContactPageSignals {
  const $ = cheerio.load(rawHtml);

  const mailtoEmails: string[] = [];
  $('a[href^="mailto:"]').each((_, el) => {
    const href = ($(el).attr('href') || '').replace(/^mailto:/i, '').split('?')[0].trim();
    if (href) mailtoEmails.push(href);
  });

  const telPhones: string[] = [];
  $('a[href^="tel:"]').each((_, el) => {
    const href = ($(el).attr('href') || '').replace(/^tel:/i, '').split('?')[0].trim();
    const norm = normalizePhoneCandidate(href);
    if (norm) telPhones.push(norm);
  });

  const waPhones = extractWhatsAppPhones(rawHtml);

  const hrefsJoined: string[] = [];
  $('a[href]').each((_, el) => {
    const href = ($(el).attr('href') || '').trim();
    if (href) hrefsJoined.push(href);
  });

  const socialScanText = `${hrefsJoined.join(' ')}\n${rawHtml}`;
  const { companyUrls: linkedinCompanyUrls, profileUrls: linkedinProfileUrls } =
    extractLinkedInUrls(socialScanText);
  const googleBusinessUrls = extractGoogleBusinessUrls(socialScanText);

  // Best-effort extraction of named team/contact cards (e.g., Founder / CEO / Contact Person)
  // Bounded to prevent CPU/event-loop stalls on very large DOM trees
  const contactPeople: ContactPageSignals['contactPeople'] = [];
  const seenPeople = new Set<string>();
  const TITLE_HINT =
    /\b(co-?founder|founder|ceo|chief executive|cfo|coo|cto|managing director|director|president|owner|partner|head of|vp|vice president|sales|business development|partnerships?|contact|manager)\b/i;

  let inspectedCards = 0;
  const MAX_INSPECTED_CARDS = 400;
  $('section, article, li, div').each((_, el) => {
    if (contactPeople.length >= 6 || inspectedCards >= MAX_INSPECTED_CARDS) return false;
    inspectedCards += 1;
    const node = $(el);
    if (node.children().length > 8) return;
    const heading = node.find('h2, h3, h4, h5, strong').first().text().replace(/\s+/g, ' ').trim();
    if (!heading || heading.length < 4 || heading.length > 48) return;
    // Looks like a 2-3 word human name (Title Case)
    if (!/^[A-Z][a-z]+(?:\s+[A-Z][a-z.'-]+){1,2}$/.test(heading)) return;
    const blockText = node.text().replace(/\s+/g, ' ').trim();
    if (blockText.length > 320 || !TITLE_HINT.test(blockText)) return;

    const key = heading.toLowerCase();
    if (seenPeople.has(key)) return;
    seenPeople.add(key);

    const roleCandidate =
      node
        .find('p, span, small, div')
        .toArray()
        .map((child) => $(child).text().replace(/\s+/g, ' ').trim())
        .find((txt) => txt !== heading && txt.length >= 3 && txt.length <= 80 && TITLE_HINT.test(txt)) ||
      'Team Contact';

    const cardHtml = node.html() || '';
    const cardEmails = extractEmails(cardHtml);
    const cardPhones = extractPhones(blockText);
    const cardLi = extractLinkedInUrls(cardHtml).profileUrls[0] || '';

    contactPeople.push({
      fullName: heading,
      rawTitle: roleCandidate,
      email: cardEmails[0] || undefined,
      phone: cardPhones[0] || undefined,
      linkedinUrl: cardLi || undefined,
    });
  });

  $('script, style, noscript, svg, iframe').remove();
  const cleanText = $('body').text().replace(/\s+/g, ' ').trim().slice(0, 22_000);

  const emails = Array.from(
    new Set([...extractEmails(mailtoEmails.join(' ')), ...extractEmails(cleanText)]),
  ).slice(0, 25);

  const phones = Array.from(
    new Set([...telPhones, ...waPhones, ...extractPhones(cleanText)]),
  ).slice(0, 15);

  return {
    pageUrl,
    emails,
    phones,
    linkedinCompanyUrls,
    linkedinProfileUrls,
    googleBusinessUrls,
    contactPeople,
  };
}

export interface WebsiteStatutoryEvidence {
  footerText: string;
  legalName: string;
  legalNameSourceUrl: string;
  cin: string;
  cinSourceUrl: string;
  llpin: string;
  llpinSourceUrl: string;
  gstin: string;
  pan: string;
  allLegalNames: string[];
  allCins: string[];
  allLlpins: string[];
  allGstins: string[];
}

export interface ContactUsHarvestBundle {
  contactPageUrl: string;
  emails: string[];
  phones: string[];
  linkedinCompanyUrls: string[];
  linkedinProfileUrls: string[];
  googleBusinessUrls: string[];
  contactPeople: ContactPageSignals['contactPeople'];
  crawledPages: CrawledPageData[];
  statutoryEvidence: WebsiteStatutoryEvidence;
}

async function fetchSubpathWithRaw(
  baseOrigin: string,
  subpath: string,
  timeoutMs = 5500,
): Promise<{
  page: CrawledPageData;
  rawHtml: string;
  footerText: string;
  signals: ContactPageSignals;
} | null> {
  const url = `${baseOrigin}${subpath}`;
  try {
    const res = await safeFetch(url, {}, timeoutMs);
    if (!res.ok) {
      res.body?.cancel().catch(() => {});
      return null;
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (!contentType.includes('text/html') && !contentType.includes('application/xhtml')) {
      res.body?.cancel().catch(() => {});
      return null;
    }

    const rawHtml = await readResponseTextBounded(res, 1_000_000, timeoutMs);
    if (!rawHtml || rawHtml.length < 40) return null;

    const sha256Hash = crypto.createHash('sha256').update(rawHtml).digest('hex');
    const $ = cheerio.load(rawHtml);
    const pageTitle = $('title').first().text().replace(/\s+/g, ' ').trim().slice(0, 280);
    const finalUrl = res.url || url;
    const signals = extractContactUsSignalsFromHtml(rawHtml, finalUrl);

    // Detect explicit editorial metadata (og:type=article or JSON-LD NewsArticle/BlogPosting)
    const ogType = ($('meta[property="og:type"]').attr('content') || '').trim().toLowerCase();
    let hasArticleSchema = ogType === 'article';
    let hasEntitySchema = false;
    $('script[type="application/ld+json"]').each((_, el) => {
      const txt = ($(el).text() || '').toLowerCase();
      if (/"@type"\s*:\s*"(?:newsarticle|blogposting|article|reportagenewsarticle|opinionnewsarticle)"/.test(txt)) {
        hasArticleSchema = true;
      }
      if (/"@type"\s*:\s*"(?:organization|corporation|localbusiness|financialservice|softwareapplication|person|physician|professionalservice)"/.test(txt)) {
        hasEntitySchema = true;
      }
    });

    $('script, style, noscript, svg, iframe').remove();
    const footerText = $('footer, [role="contentinfo"], .footer, #footer')
      .text()
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 2500);
    const baseCleanText = $('body').text().replace(/\s+/g, ' ').trim().slice(0, 19_500);
    const linkNotes: string[] = [];
    if (hasArticleSchema && !hasEntitySchema) {
      linkNotes.push('PageType: EditorialArticle');
    }
    if (footerText) {
      linkNotes.push(`FOOTER: ${footerText.slice(0, 1400)}`);
    }
    if (signals.linkedinCompanyUrls.length > 0) {
      linkNotes.push(`LinkedIn: ${signals.linkedinCompanyUrls.slice(0, 2).join(', ')}`);
    }
    if (signals.linkedinProfileUrls.length > 0) {
      linkNotes.push(`LinkedIn Profiles: ${signals.linkedinProfileUrls.slice(0, 3).join(', ')}`);
    }
    if (signals.googleBusinessUrls.length > 0) {
      linkNotes.push(`Google Business/Maps: ${signals.googleBusinessUrls.slice(0, 2).join(', ')}`);
    }
    const cleanText = (
      linkNotes.length > 0 ? `${baseCleanText}\n[${linkNotes.join(' | ')}]` : baseCleanText
    ).slice(0, 22_000);

    return {
      rawHtml,
      footerText,
      signals,
      page: {
        url: finalUrl,
        subpath,
        httpStatus: res.status,
        sha256Hash,
        pageTitle: pageTitle || subpath,
        extractedTextClean: cleanText,
        emails: signals.emails,
        phones: signals.phones,
        currencies: extractCurrencies(cleanText),
        techStack: extractTechStack(rawHtml),
        legalMentions: extractLegalMentions(cleanText),
      },
    };
  } catch {
    return null;
  }
}

async function fetchSubpath(
  baseOrigin: string,
  subpath: string,
  timeoutMs = 5000,
): Promise<CrawledPageData | null> {
  const result = await fetchSubpathWithRaw(baseOrigin, subpath, timeoutMs);
  return result ? result.page : null;
}

/**
 * Dedicated Contact Us / Team / About crawler used during qualified-lead enrichment.
 * Discovers contact links from the homepage and actively fetches Contact Us & Team pages
 * to extract Name, Phone/WhatsApp, Email, LinkedIn, and Google Business/Contacts links.
 */
export async function crawlContactPagesForDomain(
  rawDomain: string,
  existingPages: CrawledPageData[] = [],
): Promise<ContactUsHarvestBundle> {
  const domain = normalizeDomain(rawDomain);
  const emptyStatutory: WebsiteStatutoryEvidence = {
    footerText: '',
    legalName: '',
    legalNameSourceUrl: '',
    cin: '',
    cinSourceUrl: '',
    llpin: '',
    llpinSourceUrl: '',
    gstin: '',
    pan: '',
    allLegalNames: [],
    allCins: [],
    allLlpins: [],
    allGstins: [],
  };

  if (!domain) {
    return {
      contactPageUrl: '',
      emails: [],
      phones: [],
      linkedinCompanyUrls: [],
      linkedinProfileUrls: [],
      googleBusinessUrls: [],
      contactPeople: [],
      crawledPages: [],
      statutoryEvidence: emptyStatutory,
    };
  }

  const emailsSet = new Set<string>();
  const phonesSet = new Set<string>();
  const liCompanySet = new Set<string>();
  const liProfileSet = new Set<string>();
  const gBizSet = new Set<string>();
  const peopleList: ContactPageSignals['contactPeople'] = [];
  const seenPeople = new Set<string>();
  const crawledPages: CrawledPageData[] = [];

  const allLegalNamesSet = new Set<string>();
  const allCinsSet = new Set<string>();
  const allLlpinsSet = new Set<string>();
  const allGstinsSet = new Set<string>();
  const statutoryEvidence: WebsiteStatutoryEvidence = { ...emptyStatutory };

  const captureStatutoryFromText = (text: string, sourceUrl: string) => {
    if (!text) return;
    const ids = extractStatutoryIdentifiers(text);
    for (const ln of ids.legalNames) {
      allLegalNamesSet.add(ln);
      if (!statutoryEvidence.legalName) {
        statutoryEvidence.legalName = ln;
        statutoryEvidence.legalNameSourceUrl = sourceUrl;
      }
    }
    for (const c of ids.cins) {
      allCinsSet.add(c);
      if (!statutoryEvidence.cin) {
        statutoryEvidence.cin = c;
        statutoryEvidence.cinSourceUrl = sourceUrl;
      }
    }
    for (const l of ids.llpins) {
      allLlpinsSet.add(l);
      if (!statutoryEvidence.llpin) {
        statutoryEvidence.llpin = l;
        statutoryEvidence.llpinSourceUrl = sourceUrl;
      }
    }
    for (const g of ids.gstins) {
      allGstinsSet.add(g);
      if (!statutoryEvidence.gstin) {
        statutoryEvidence.gstin = g;
        statutoryEvidence.pan = g.slice(2, 12);
      }
    }
  };

  // Seed from already crawled pages
  for (const p of existingPages) {
    for (const e of p.emails || []) emailsSet.add(e.toLowerCase().trim());
    for (const ph of p.phones || []) {
      const norm = normalizePhoneCandidate(ph) || ph.trim();
      if (norm) phonesSet.add(norm);
    }
    const li = extractLinkedInUrls(p.extractedTextClean || '');
    for (const u of li.companyUrls) liCompanySet.add(u);
    for (const u of li.profileUrls) liProfileSet.add(u);
    for (const u of extractGoogleBusinessUrls(p.extractedTextClean || '')) gBizSet.add(u);
    captureStatutoryFromText(p.extractedTextClean || '', p.url);
  }

  // Resolve origin and fetch homepage (footer first!) to discover exact legal & Contact Us links
  const candidates = [`https://${domain}`, `https://www.${domain}`, `http://${domain}`];
  let baseOrigin = `https://${domain}`;
  let homeRes: {
    page: CrawledPageData;
    rawHtml: string;
    footerText: string;
    signals: ContactPageSignals;
  } | null = null;
  for (const origin of candidates) {
    homeRes = await fetchSubpathWithRaw(origin, '/');
    if (homeRes) {
      try {
        baseOrigin = new URL(homeRes.page.url).origin;
      } catch {
        baseOrigin = origin;
      }
      break;
    }
  }

  const recordSignals = (res: {
    page: CrawledPageData;
    footerText: string;
    signals: ContactPageSignals;
  }) => {
    crawledPages.push(res.page);
    if (res.footerText) {
      if (!statutoryEvidence.footerText) {
        statutoryEvidence.footerText = res.footerText;
      }
      captureStatutoryFromText(res.footerText, res.page.url);
    }
    captureStatutoryFromText(res.page.extractedTextClean, res.page.url);
    for (const e of res.signals.emails) emailsSet.add(e);
    for (const ph of res.signals.phones) phonesSet.add(ph);
    for (const u of res.signals.linkedinCompanyUrls) liCompanySet.add(u);
    for (const u of res.signals.linkedinProfileUrls) liProfileSet.add(u);
    for (const u of res.signals.googleBusinessUrls) gBizSet.add(u);
    for (const person of res.signals.contactPeople) {
      const key = person.fullName.toLowerCase();
      if (!seenPeople.has(key)) {
        seenPeople.add(key);
        peopleList.push(person);
      }
    }
  };

  let contactPageUrl = '';
  if (homeRes) {
    recordSignals(homeRes);
  }

  const discoveredSubpaths = homeRes
    ? discoverContactSubpathsFromHtml(homeRes.rawHtml, baseOrigin)
    : [];

  // Step 1 exact required statutory + contact paths: /terms, /privacy, /contact, /about, /refund-policy
  const mandatoryStatutoryAndContactSubpaths = [
    '/terms',
    '/terms-of-service',
    '/privacy',
    '/privacy-policy',
    '/refund-policy',
    '/contact',
    '/contact-us',
    '/about',
    '/about-us',
    '/team',
  ];

  const targetSubpaths = Array.from(
    new Set([...discoveredSubpaths, ...mandatoryStatutoryAndContactSubpaths]),
  ).slice(0, 11);

  // Fetch legal, contact & about pages concurrently in bounded batch
  const fetched = await Promise.all(
    targetSubpaths.map((subpath) => fetchSubpathWithRaw(baseOrigin, subpath)),
  );

  for (const res of fetched) {
    if (!res) continue;
    recordSignals(res);
    if (
      !contactPageUrl &&
      /contact|reach|touch|connect/i.test(res.page.subpath || res.page.url)
    ) {
      contactPageUrl = res.page.url;
    }
  }

  if (!contactPageUrl) {
    const existingContact = existingPages.find((p) => /contact/i.test(p.subpath || p.url));
    contactPageUrl = existingContact?.url || homeRes?.page.url || `https://${domain}/contact`;
  }

  statutoryEvidence.allLegalNames = Array.from(allLegalNamesSet).slice(0, 12);
  statutoryEvidence.allCins = Array.from(allCinsSet).slice(0, 6);
  statutoryEvidence.allLlpins = Array.from(allLlpinsSet).slice(0, 6);
  statutoryEvidence.allGstins = Array.from(allGstinsSet).slice(0, 6);

  return {
    contactPageUrl,
    emails: Array.from(emailsSet).slice(0, 25),
    phones: Array.from(phonesSet).slice(0, 20),
    linkedinCompanyUrls: Array.from(liCompanySet).slice(0, 6),
    linkedinProfileUrls: Array.from(liProfileSet).slice(0, 10),
    googleBusinessUrls: Array.from(gBizSet).slice(0, 6),
    contactPeople: peopleList.slice(0, 8),
    crawledPages,
    statutoryEvidence,
  };
}

async function resolveWorkingOrigin(
  domain: string,
): Promise<{ origin: string; homePage: CrawledPageData | null }> {
  const candidates = [`https://${domain}`, `https://www.${domain}`, `http://${domain}`];
  for (const origin of candidates) {
    const page = await fetchSubpath(origin, '/');
    if (page) {
      let resolvedOrigin = origin;
      try {
        resolvedOrigin = new URL(page.url).origin;
      } catch {
        resolvedOrigin = origin;
      }
      return { origin: resolvedOrigin, homePage: page };
    }
  }
  return { origin: `https://${domain}`, homePage: null };
}

export async function resolveMxWithGoogleDoh(
  domain: string,
): Promise<{ mxValid: boolean; mxHosts: string[] }> {
  const cleanDomain = normalizeDomain(domain);
  if (!cleanDomain) return { mxValid: false, mxHosts: [] };
  try {
    const res = await safeFetch(
      `https://dns.google/resolve?name=${encodeURIComponent(cleanDomain)}&type=MX`,
      { headers: { Accept: 'application/dns-json, application/json' } },
      4500,
    );
    if (!res.ok) return { mxValid: false, mxHosts: [] };
    const data = (await res.json()) as {
      Status?: number;
      Answer?: Array<{ type?: number; data?: string }>;
    };
    if (data.Status !== 0 || !Array.isArray(data.Answer)) {
      return { mxValid: false, mxHosts: [] };
    }
    const hosts = data.Answer.filter((a) => a.type === 15 && typeof a.data === 'string')
      .map((a) => {
        const parts = String(a.data).trim().split(/\s+/);
        return (parts[parts.length - 1] || '').replace(/\.$/, '');
      })
      .filter((h) => h && h !== '.')
      .slice(0, 8);
    return { mxValid: hosts.length > 0, mxHosts: hosts };
  } catch {
    return { mxValid: false, mxHosts: [] };
  }
}

export async function resolveMxSafe(
  domain: string,
): Promise<{ mxValid: boolean; mxHosts: string[] }> {
  try {
    const records = await dns.resolveMx(domain);
    const hosts = (records || [])
      .sort((a, b) => a.priority - b.priority)
      .map((r) => r.exchange)
      .filter(Boolean)
      .slice(0, 8);
    if (hosts.length > 0) {
      return { mxValid: true, mxHosts: hosts };
    }
  } catch {
    // Fallback to Google DNS-over-HTTPS MX lookup
  }
  return resolveMxWithGoogleDoh(domain);
}

/**
 * Stage 3 fallback: queries Wayback Machine CDX API for archived /team, /about, or /contact pages
 * when the live website lacks reachable team or contact information.
 */
export async function fetchWaybackArchivedContactPage(
  rawDomain: string,
): Promise<ContactPageSignals | null> {
  const domain = normalizeDomain(rawDomain);
  if (!domain) return null;
  try {
    const cdxUrl =
      `https://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(`${domain}/*`)}` +
      `&output=json&fl=timestamp,original&filter=statuscode:200&filter=mimetype:text/html` +
      `&collapse=urlkey&limit=18`;
    const res = await safeFetch(cdxUrl, { headers: { Accept: 'application/json' } }, 5000);
    if (!res.ok) return null;
    const rows = (await res.json()) as unknown;
    if (!Array.isArray(rows) || rows.length < 2) return null;

    const candidates = (rows.slice(1) as Array<[string, string]>)
      .filter((r) => Array.isArray(r) && typeof r[0] === 'string' && typeof r[1] === 'string')
      .filter(([, orig]) => /\/(contact|team|about|leadership|founders?|people)/i.test(orig));

    candidates.sort((a, b) => {
      const score = (u: string) =>
        /contact/i.test(u) ? 0 : /team|leader|founder/i.test(u) ? 1 : 2;
      return score(a[1]) - score(b[1]);
    });

    const chosen = candidates[0];
    if (!chosen) return null;
    const archiveUrl = `https://web.archive.org/web/${chosen[0]}id_/${chosen[1]}`;
    const pageRes = await safeFetch(archiveUrl, { headers: { Accept: 'text/html' } }, 5500);
    if (!pageRes.ok) {
      pageRes.body?.cancel().catch(() => {});
      return null;
    }
    const html = await readResponseTextBounded(pageRes, 1_000_000, 5500);
    if (!html || html.length < 100) return null;
    return extractContactUsSignalsFromHtml(html, archiveUrl);
  } catch {
    return null;
  }
}

async function groundedWebsiteSupplement(
  domain: string,
  modelPolicy?: Partial<ModelPolicyConfig>,
  fallbackApiKey?: string,
): Promise<{ page: CrawledPageData; modelMeta: ModelExecutionMeta } | null> {
  try {
    const prompt = `Gather factual public web evidence for the website domain "${domain}".
Summarize:
1. Core business model, services, and target clients (B2B vs B2C).
2. Geographic footprint (headquarters, India offices, international offices/clients).
3. Team size estimate, legal entity mentions (Pvt Ltd / LLP / CIN if publicly listed), public contact emails/phone numbers, annual revenue/turnover band if listed on ZaubaCorp/Tofler/IndiaMART/Clutch/Crunchbase, pricing currencies, and partner certifications.
Be concise, factual, and cite only observable public details.`;

    const result = await generateWithModelPolicy({
      prompt,
      systemInstruction:
        'You are a forensic corporate researcher summarizing verifiable public web information about a domain.',
      useSearchGrounding: true,
      modelPolicy,
      fallbackApiKey,
      timeoutMs: 18_000,
    });

    const text = result.text.slice(0, 18_000);
    const sha256Hash = crypto.createHash('sha256').update(text).digest('hex');

    return {
      page: {
        url: `https://${domain}/`,
        subpath: '/grounded-web-summary',
        httpStatus: 200,
        sha256Hash,
        pageTitle: `${domain} (Grounded Public Web Supplement)`,
        extractedTextClean: text,
        emails: extractEmails(text),
        phones: extractPhones(text),
        currencies: extractCurrencies(text),
        techStack: [],
        legalMentions: extractLegalMentions(text),
      },
      modelMeta: result.modelMeta,
    };
  } catch {
    return null;
  }
}

export async function crawlDomainForensic(
  rawDomain: string,
  modelPolicy?: Partial<ModelPolicyConfig>,
  fallbackApiKey?: string,
): Promise<CrawlResultPayload> {
  const domain = normalizeDomain(rawDomain);
  if (!domain) {
    throw new Error(`Invalid domain provided for crawling: "${rawDomain}"`);
  }

  const mxPromise = resolveMxSafe(domain);
  const { origin: baseOrigin, homePage } = await resolveWorkingOrigin(domain);

  let groupResults: Array<CrawledPageData | null> = [];
  if (homePage) {
    const secondaryGroups = SUBPATH_GROUPS.slice(1);
    groupResults = await Promise.all(
      secondaryGroups.map(async (candidates) => {
        for (const subpath of candidates) {
          const page = await fetchSubpath(baseOrigin, subpath, 4500);
          if (page) return page;
        }
        return null;
      }),
    );
  }

  const pages: CrawledPageData[] = [
    ...(homePage ? [homePage] : []),
    ...groupResults.filter((p): p is CrawledPageData => p !== null),
  ];
  const { mxValid, mxHosts } = await mxPromise;

  const totalChars = pages.reduce((acc, p) => acc + p.extractedTextClean.length, 0);
  let supplementUsed = false;
  let modelMeta: ModelExecutionMeta | undefined;

  if (pages.length === 0 || totalChars < 300) {
    const supplement = await groundedWebsiteSupplement(domain, modelPolicy, fallbackApiKey);
    if (supplement) {
      pages.push(supplement.page);
      supplementUsed = true;
      modelMeta = supplement.modelMeta;
    }
  }

  return {
    domain,
    mxValid,
    mxHosts,
    pages,
    supplementUsed,
    modelMeta,
  };
}
