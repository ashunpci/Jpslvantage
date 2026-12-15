import * as cheerio from 'cheerio';
import {
  ALL_BUILTIN_SOURCE_IDS,
  BUILTIN_DISCOVERY_SOURCES,
} from '../src/shared/catalog.ts';
import {
  detectScopeTargetingMode,
  extractPrimaryNameSegment,
  looksLikeArticleOrGenericTitle,
  looksLikeBareInstitutionName,
  matchPersonRoleToCategories,
  scopeExplicitlyTargetsMediaPublishers,
} from '../src/shared/scopeMode.ts';
import type {
  AiEvaluationMode,
  CustomSourceRecord,
  DiscoveredCandidate,
  DiscoveryScopeContext,
  DiscoverySourceStat,
  ModelPolicyConfig,
} from '../src/shared/types.ts';
import {
  extractCompanyNameFromDomain,
  generateLeadId,
  isDirectoryOrSocialDomain,
  isNewsMediaOrEditorialDomain,
  looksLikeArticleOrEditorialUrl,
  normalizeDomain,
} from './domain.ts';
import { extractJsonFromModelText, generateWithModelPolicy } from './gemini.ts';
import { safeFetch } from './ssrf.ts';

const INDIAN_METRO_CLUSTERS = [
  'Bengaluru, Mumbai, Pune',
  'Delhi NCR, Gurugram, Noida',
  'Hyderabad, Chennai, Kochi',
  'Ahmedabad, Surat, Vadodara',
  'Kolkata, Jaipur, Chandigarh',
  'Indore, Coimbatore, Nagpur, Thiruvananthapuram',
  'Bengaluru, Hyderabad, Chennai',
  'Mumbai, Navi Mumbai, Thane, Pune',
];

const GOOGLE_PARTNER_SPECIALIZATIONS = [
  'Google Search Ads & Performance Max',
  'Google Premier Partner Full-Service Digital & Paid Media',
  'YouTube Video Ads, Display & Programmatic',
  'Google Shopping, E-Commerce & App Campaigns',
  'Google Analytics 4, Tag Manager & Conversion Optimization',
];

const SOURCE_SEARCH_HINTS: Record<string, string> = {
  google_partners_in_all:
    'certified Google Partners India agencies listed on partnersdirectory.withgoogle.com (Search, Performance Max, Display, YouTube, Shopping)',
  google_partners_in:
    'Google Premier Partner agencies in India listed on partnersdirectory.withgoogle.com with Premier badge and export B2B performance marketing clients',
  shopify_in_store_building:
    'Shopify Partners & Shopify Plus store setup, theme customization, and storefront build agencies in India',
  shopify_in_marketing:
    'Shopify Partners e-commerce growth, retention marketing, Klaviyo, and CRO agencies in India',
  shopify_in_custom_apps:
    'Shopify Partners custom app development, Hydrogen headless commerce, and Shopify API engineering studios in India',
  shopify_in_integrations:
    'Shopify Partners ERP, NetSuite, SAP, payment gateway, and middleware integration firms in India',
  shopify_in_migrations:
    'Shopify Plus migration agencies in India migrating Magento, WooCommerce, and Salesforce Commerce stores',
  shopify_in_channel_expansion:
    'Shopify Partners international expansion, multi-currency cross-border e-commerce, and omnichannel retail agencies in India',
  hubspot_partners_in:
    'HubSpot Solutions Partner agencies (Platinum, Diamond, Gold, Elite) in India offering CRM, RevOps, and inbound marketing',
  webflow_partners_in:
    'Webflow Certified & Enterprise Partner design and development studios in India serving US/UK/EU startups',
  goodfirms_seo_in:
    'top Indian SEO, technical search, link-building, and organic growth agencies listed on GoodFirms serving international clients',
  goodfirms_design_in:
    'top Indian UI/UX, SaaS product design, branding, and digital engineering studios listed on GoodFirms serving global clients',
  salesforce_appexchange_in:
    'Salesforce AppExchange Summit, Crest, and Ridge consulting and implementation partners headquartered in India',
  zoho_partners_in:
    'Zoho Authorized & Premium implementation partners in India delivering Zoho CRM, Books, Creator, and One deployments globally',
  clutch_agencies_in:
    'top-rated Indian B2B digital marketing, software engineering, and design agencies listed on Clutch.co with verified client reviews serving US/UK/EU clients',
  designrush_agencies_in:
    'top Indian digital marketing, UI/UX design, branding, and custom web development agencies listed on DesignRush serving overseas clients',
  thecompanycheck_in:
    'registered Indian Private Limited and LLP digital service export agencies, software consultancies, and marketing firms listed on TheCompanyCheck India registry',
  zaubacorp_mca_in:
    'registered Indian Private Limited and LLP digital marketing, IT services, and design agencies verified on ZaubaCorp India MCA registry',
};

const BROWSER_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

export async function parseExternalJsonResponse<T = unknown>(
  res: Response,
  label: string,
): Promise<T> {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const body = await res.text();
  const trimmed = body.trim();
  if (
    !res.ok ||
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<html') ||
    trimmed.startsWith('<')
  ) {
    throw new Error(
      `${label} returned HTTP ${res.status} (${contentType || 'non-JSON'}): ${trimmed.slice(0, 120)}`,
    );
  }
  try {
    return JSON.parse(trimmed) as T;
  } catch (err) {
    throw new Error(
      `${label} returned invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function readDotPath(obj: unknown, dotPath: string): unknown {
  if (!dotPath) return obj;
  return dotPath.split('.').reduce<unknown>((acc, key) => {
    if (acc && typeof acc === 'object' && key in (acc as Record<string, unknown>)) {
      return (acc as Record<string, unknown>)[key];
    }
    return undefined;
  }, obj);
}

function isCustomAudienceScope(scopeContext?: DiscoveryScopeContext): boolean {
  if (!scopeContext) return false;
  if (scopeContext.scopeId === 'scope_jpsl_crossborder') return false;
  if (scopeContext.templateKey === 'jpsl_crossborder') return false;
  return Boolean(
    (scopeContext.description && scopeContext.description.trim().length >= 8) ||
      (scopeContext.targetDomain && scopeContext.targetDomain.trim().length >= 3) ||
      (scopeContext.scopeName && scopeContext.scopeName.trim().length >= 3),
  );
}

function buildScopeAudienceBrief(scopeContext?: DiscoveryScopeContext): string {
  if (!scopeContext) return '';
  const parts: string[] = [];
  if (scopeContext.scopeName) parts.push(`Scope Name: ${scopeContext.scopeName}`);
  if (scopeContext.targetAudiences && scopeContext.targetAudiences.length > 0) {
    parts.push(`Target Audience Categories: ${scopeContext.targetAudiences.join(', ')}`);
  }
  if (scopeContext.targetDomain) parts.push(`Target Verticals: ${scopeContext.targetDomain}`);
  if (scopeContext.entityLabel) parts.push(`Target Record Type: ${scopeContext.entityLabel}`);
  if (scopeContext.description) parts.push(`Audience Brief: ${scopeContext.description}`);
  if (scopeContext.evaluatorPromptContext) {
    parts.push(`Qualification Focus: ${scopeContext.evaluatorPromptContext.slice(0, 600)}`);
  }
  if (scopeContext.icpSummaries && scopeContext.icpSummaries.length > 0) {
    parts.push(`Target ICP Segments:\n- ${scopeContext.icpSummaries.slice(0, 5).join('\n- ')}`);
  }
  if (scopeContext.exclusionSummaries && scopeContext.exclusionSummaries.length > 0) {
    parts.push(`Exclude:\n- ${scopeContext.exclusionSummaries.slice(0, 5).join('\n- ')}`);
  }
  return parts.join('\n');
}

function inferDefaultRegion(scopeContext?: DiscoveryScopeContext): {
  defaultCountry: string;
  regionClusters: string[];
} {
  const combined = `${scopeContext?.scopeName || ''} ${scopeContext?.description || ''} ${scopeContext?.targetDomain || ''} ${scopeContext?.evaluatorPromptContext || ''}`.toLowerCase();
  const mentionsIndia = /\b(india|indian|bengaluru|bangalore|mumbai|delhi|hyderabad|chennai|pune|ncr|inr|mca|cin)\b/.test(combined);
  const mentionsGlobal = /\b(global|worldwide|us|usa|united states|uk|united kingdom|europe|eu|apac|singapore|dubai|uae|north america)\b/.test(combined);

  if (mentionsGlobal && !mentionsIndia) {
    return {
      defaultCountry: 'Global',
      regionClusters: [
        'United States (New York, San Francisco, Chicago, Boston)',
        'United Kingdom & Western Europe (London, Amsterdam, Berlin, Paris)',
        'Singapore, Dubai, Hong Kong & APAC',
        'India (Mumbai, Bengaluru, Delhi NCR, Hyderabad)',
        'Canada & Australia (Toronto, Sydney, Melbourne)',
        'Nordics, Switzerland & DACH (Zurich, Munich, Stockholm)',
      ],
    };
  }
  if (mentionsGlobal && mentionsIndia) {
    return {
      defaultCountry: 'India',
      regionClusters: [
        'Mumbai, Bengaluru, Delhi NCR',
        'Hyderabad, Pune, Chennai',
        'Singapore, Dubai, London (with India operations)',
        'United States & Europe global buyers',
        'Ahmedabad, Kolkata, Gurugram, Noida',
        'Jaipur, Chandigarh, Kochi, Coimbatore',
      ],
    };
  }
  return {
    defaultCountry: 'India',
    regionClusters: INDIAN_METRO_CLUSTERS,
  };
}

const SCOPE_DISCOVERY_ANGLES = [
  'mid-market and enterprise brands with active marketing, strategy, or insights teams and public corporate contact pages',
  'fast-growing funded startups and Series A–D companies with leadership pages and business contact emails',
  'established private limited and listed corporations featured in industry associations, awards, and trade directories',
  'category leaders, B2B decision-makers, and institutional buyers regularly publishing case studies or press releases',
  'regional leaders and emerging challengers with active corporate websites and executive directories',
];

const PERSON_DISCOVERY_ANGLES = [
  'verified independent practitioners and named specialists with public personal websites, bios, or direct contact pages',
  'conference speakers, published authors, and named leaders featured on official team, faculty, or speaker profile pages',
  'active senior professionals and decision-makers listed on public leadership, advisory, or expert profile directories',
  'independent consultants, founders, and domain experts with personal domains or verified public professional pages',
  'regional specialists and category practitioners with publicly listed contact details and role titles',
];

export function buildCandidateDedupeKey(
  candidate: Pick<DiscoveredCandidate, 'domain' | 'companyName'>,
  personOnly: boolean,
): string {
  if (!personOnly) return candidate.domain;
  const personSlug = extractPrimaryNameSegment(candidate.companyName)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return personSlug ? `${candidate.domain}::${personSlug}` : candidate.domain;
}

function extractCandidateInspectableUrls(candidate: DiscoveredCandidate): string[] {
  const urls: string[] = [];
  if (candidate.sourceUrl && normalizeDomain(candidate.sourceUrl) === candidate.domain) {
    urls.push(candidate.sourceUrl);
  }
  if (candidate.rawCardPayload) {
    try {
      const parsed = JSON.parse(candidate.rawCardPayload) as Record<string, unknown>;
      for (const key of ['website', 'url', 'href', 'groundingUrl', 'rawUrl']) {
        const val = parsed[key];
        if (typeof val === 'string' && val.trim()) {
          urls.push(val.trim());
        }
      }
    } catch {
      // ignore non-JSON payload
    }
  }
  return urls;
}

export function filterCandidateForScope(
  candidate: DiscoveredCandidate,
  scopeContext?: DiscoveryScopeContext,
): boolean {
  const targeting = detectScopeTargetingMode(scopeContext);
  const allowMediaDomains = scopeExplicitlyTargetsMediaPublishers(scopeContext);

  // 1. Universal non-entity rejection across ALL scopes (Company, Person, Hybrid):
  //    Never allow news portals, editorial/blogging domains, article URLs, or article/listicle headlines.
  if (!allowMediaDomains && isNewsMediaOrEditorialDomain(candidate.domain)) {
    return false;
  }
  if (looksLikeArticleOrGenericTitle(candidate.companyName)) {
    return false;
  }
  const candidateUrls = extractCandidateInspectableUrls(candidate);
  for (const u of candidateUrls) {
    if (
      looksLikeArticleOrEditorialUrl(u, {
        personOnly: targeting.isPersonOnly,
        allowMediaDomains,
      })
    ) {
      return false;
    }
  }

  // 2. Person-only scopes: reject bare institution/company names & off-category roles
  if (!targeting.isPersonOnly) return true;
  if (looksLikeBareInstitutionName(candidate.companyName)) {
    return false;
  }
  // If candidate carries a role/category suffix ("Name — Category") or rawCardPayload.personCategory, enforce category match
  let roleHint = '';
  const dashSplit = candidate.companyName.split(/\s+[—–-]\s+/);
  if (dashSplit.length >= 2) {
    roleHint = dashSplit.slice(1).join(' ').trim();
  }
  if (!roleHint && candidate.rawCardPayload) {
    try {
      const parsed = JSON.parse(candidate.rawCardPayload) as Record<string, unknown>;
      if (typeof parsed.personCategory === 'string') roleHint = parsed.personCategory;
      else if (typeof parsed.role === 'string') roleHint = parsed.role;
      else if (typeof parsed.category === 'string') roleHint = parsed.category;
    } catch {
      // ignore non-JSON payload
    }
  }
  if (roleHint && targeting.personCategories.length > 0) {
    return Boolean(matchPersonRoleToCategories(roleHint, targeting.personCategories, true));
  }
  return true;
}

function makeCandidate(input: {
  rawUrl: string;
  companyName?: string;
  personCategory?: string;
  personOnly?: boolean;
  allowMediaDomains?: boolean;
  allowedPersonCategories?: string[];
  city?: string;
  country?: string;
  sourceId: string;
  sourceName: string;
  sourceCategory: string;
  sourceUrl: string;
  rawCardPayload?: unknown;
  scopeId?: string;
}): DiscoveredCandidate | null {
  const domain = normalizeDomain(input.rawUrl);
  if (!domain || isDirectoryOrSocialDomain(domain)) return null;
  if (!input.allowMediaDomains && isNewsMediaOrEditorialDomain(domain)) return null;
  if (
    domain.endsWith('google.com') ||
    domain.endsWith('withgoogle.com') ||
    domain.endsWith('googleusercontent.com') ||
    domain.endsWith('gstatic.com') ||
    domain.endsWith('googleapis.com')
  ) {
    return null;
  }

  // Reject article, news, blog, guide, glossary, FAQ, and editorial URLs BEFORE stripping paths
  if (
    looksLikeArticleOrEditorialUrl(input.rawUrl, {
      personOnly: input.personOnly,
      allowMediaDomains: input.allowMediaDomains,
    })
  ) {
    return null;
  }

  let displayName = (input.companyName || '').trim();
  let personKey = '';

  // Reject article headlines, listicles ("Top 10..."), how-to guides, and generic nav link text
  if (displayName && looksLikeArticleOrGenericTitle(displayName)) {
    return null;
  }

  if (input.personOnly) {
    if (!displayName || looksLikeBareInstitutionName(displayName)) {
      return null;
    }
    const cleanRole = (input.personCategory || '').trim();
    if (
      cleanRole &&
      input.allowedPersonCategories &&
      input.allowedPersonCategories.length > 0 &&
      !matchPersonRoleToCategories(cleanRole, input.allowedPersonCategories, true)
    ) {
      return null;
    }
    const primaryPerson = extractPrimaryNameSegment(displayName);
    personKey = primaryPerson;
    if (cleanRole && !displayName.toLowerCase().includes(cleanRole.toLowerCase())) {
      displayName = `${primaryPerson} — ${cleanRole}`;
    }
  } else {
    displayName = displayName || extractCompanyNameFromDomain(domain);
  }

  return {
    leadId: generateLeadId(domain, input.scopeId, personKey || undefined),
    domain,
    companyName: displayName.slice(0, 180),
    city: (input.city || '').trim(),
    country: (input.country || 'India').trim(),
    sourceId: input.sourceId,
    sourceName: input.sourceName,
    sourceCategory: input.sourceCategory,
    sourceUrl: input.sourceUrl.slice(0, 900),
    rawCardPayload: JSON.stringify(input.rawCardPayload ?? { domain }).slice(0, 3500),
  };
}

function isCleanRootHomepageUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
    const pathname = (parsed.pathname || '/').replace(/\/+$/, '') || '/';
    return pathname === '/' && !parsed.search;
  } catch {
    return false;
  }
}

export function buildExcludedDomainSet(domains?: string[]): Set<string> {
  const set = new Set<string>();
  if (!Array.isArray(domains)) return set;
  for (const raw of domains) {
    const normalized = normalizeDomain(raw);
    if (normalized) set.add(normalized);
  }
  return set;
}

export function parseManualDomainInput(
  manualInput: string,
  sourceId = 'manual_batch',
  sourceName = 'Manual Domain Batch',
): DiscoveredCandidate[] {
  if (!manualInput || !manualInput.trim()) return [];
  const results: DiscoveredCandidate[] = [];
  const seen = new Set<string>();

  const tokens = manualInput
    .split(/[\n,;]+/)
    .map((line) => line.trim())
    .filter(Boolean);

  for (const token of tokens) {
    let companyName = '';
    let rawUrl = token;
    if (token.includes('|')) {
      const [namePart, urlPart] = token.split('|').map((s) => s.trim());
      companyName = namePart || '';
      rawUrl = urlPart || '';
    } else if (token.includes('\t')) {
      const [namePart, urlPart] = token.split('\t').map((s) => s.trim());
      companyName = namePart || '';
      rawUrl = urlPart || '';
    }

    const candidate = makeCandidate({
      rawUrl,
      companyName,
      sourceId,
      sourceName,
      sourceCategory: 'MANUAL_LIST',
      sourceUrl: rawUrl.startsWith('http') ? rawUrl : `https://${normalizeDomain(rawUrl)}`,
      rawCardPayload: { line: token },
    });

    if (candidate && !seen.has(candidate.domain)) {
      seen.add(candidate.domain);
      results.push(candidate);
    }
  }

  return results;
}

/**
 * Extracts partner agency candidates and profile URLs from Google Partner Registry HTML
 * (handles JSON-LD, embedded script state blobs, direct external links, and /details or /partner links).
 */
export function extractGooglePartnerCandidatesFromHtml(params: {
  html: string;
  pageUrl: string;
  sourceId: string;
  sourceName: string;
  excludedSet?: Set<string>;
}): { candidates: DiscoveredCandidate[]; profileUrls: string[] } {
  const $ = cheerio.load(params.html);
  const candidates: DiscoveredCandidate[] = [];
  const profileUrls: string[] = [];
  const seen = new Set<string>();
  const excluded = params.excludedSet || new Set<string>();

  const tryPush = (rawUrl: string, name?: string, city?: string, payload?: unknown) => {
    const candidate = makeCandidate({
      rawUrl,
      companyName: name,
      city,
      country: 'India',
      sourceId: params.sourceId,
      sourceName: params.sourceName,
      sourceCategory: 'GOOGLE_PARTNER_REGISTRY',
      sourceUrl: params.pageUrl,
      rawCardPayload: payload ?? { rawUrl, name, city },
    });
    if (candidate && !seen.has(candidate.domain) && !excluded.has(candidate.domain)) {
      seen.add(candidate.domain);
      candidates.push(candidate);
    }
  };

  // 1. Parse JSON-LD and embedded JSON objects inside <script> blocks
  $('script').each((_, el) => {
    const scriptText = $(el).text() || '';
    if (!scriptText || scriptText.length < 20) return;

    // Try JSON-LD directly
    const type = ($(el).attr('type') || '').toLowerCase();
    if (type.includes('json')) {
      try {
        const parsed = JSON.parse(scriptText) as unknown;
        const queue: unknown[] = [parsed];
        while (queue.length > 0) {
          const cur = queue.shift();
          if (Array.isArray(cur)) {
            queue.push(...cur);
          } else if (cur && typeof cur === 'object') {
            const obj = cur as Record<string, unknown>;
            const web = obj.website || obj.websiteUrl || obj.sameAs || obj.url;
            if (typeof web === 'string' && /^https?:\/\//i.test(web)) {
              tryPush(
                web,
                typeof obj.name === 'string'
                  ? obj.name
                  : typeof obj.companyName === 'string'
                    ? obj.companyName
                    : '',
                typeof obj.city === 'string' ? obj.city : '',
                obj,
              );
            }
            for (const val of Object.values(obj)) {
              if (val && typeof val === 'object') queue.push(val);
            }
          }
        }
      } catch {
        // Ignore malformed script JSON
      }
    }

    // Regex extract embedded partner website fields from Angular/JS state blobs
    const fieldRegex =
      /"(?:website|websiteUrl|partnerWebsite|homepageUrl)"\s*:\s*"(https?:\/\/[^"\\]+)"/gi;
    let m: RegExpExecArray | null;
    while ((m = fieldRegex.exec(scriptText)) !== null) {
      const url = m[1];
      const windowSlice = scriptText.slice(Math.max(0, m.index - 220), m.index + 220);
      const nameMatch = windowSlice.match(/"(?:name|companyName|partnerName)"\s*:\s*"([^"\\]{2,100})"/i);
      const cityMatch = windowSlice.match(/"(?:city|locality)"\s*:\s*"([^"\\]{2,60})"/i);
      tryPush(url, nameMatch?.[1] || '', cityMatch?.[1] || '', {
        extractedFrom: 'embedded_state',
        url,
      });
    }
  });

  // 2. Parse anchor links (external agency links + Google Partner detail pages)
  $('a[href]').each((_, el) => {
    const href = ($(el).attr('href') || '').trim();
    const text = $(el).text().trim();
    if (!href) return;

    if (
      href.includes('/details?id=') ||
      href.includes('/partner/') ||
      href.includes('partnersdirectory.withgoogle.com/partners/')
    ) {
      try {
        const abs = new URL(href, 'https://partnersdirectory.withgoogle.com').toString();
        if (!profileUrls.includes(abs)) profileUrls.push(abs);
      } catch {
        // ignore invalid relative URL
      }
      return;
    }

    if (/^https?:\/\//i.test(href)) {
      tryPush(href, text.slice(0, 120), '', { href, anchorText: text.slice(0, 120) });
    }
  });

  return { candidates, profileUrls };
}

async function discoverGooglePartnersDirect(params: {
  sourceId: string;
  sourceName: string;
  limit: number;
  excludedSet: Set<string>;
  runSeed: number;
}): Promise<DiscoveredCandidate[]> {
  const boundedLimit = Math.min(Math.max(params.limit, 1), 100);
  const premierOnly = params.sourceId === 'google_partners_in';
  const candidates: DiscoveredCandidate[] = [];
  const seen = new Set<string>();

  const pushFresh = (cand: DiscoveredCandidate | null) => {
    if (!cand) return;
    if (seen.has(cand.domain) || params.excludedSet.has(cand.domain)) return;
    seen.add(cand.domain);
    candidates.push(cand);
  };

  // Stage 1: Google Partners Registry JSON API endpoints with run-rotated pagination offset
  const startOffset = ((params.runSeed + (premierOnly ? 3 : 0)) % 6) * 25;
  const pageSize = 50;
  const apiEndpoints = [
    (offset: number) =>
      `https://partnersdirectory.withgoogle.com/api/v1/partners/filter/?country=IN&limit=${pageSize}&offset=${offset}${
        premierOnly ? '&badge=PREMIER' : ''
      }`,
    (offset: number) =>
      `https://partnersdirectory.withgoogle.com/api/v1/partners?country=IN&limit=${pageSize}&offset=${offset}${
        premierOnly ? '&badge=PREMIER' : ''
      }`,
  ];

  for (const buildUrl of apiEndpoints) {
    if (candidates.length >= boundedLimit) break;
    try {
      for (let page = 0; page < 3 && candidates.length < boundedLimit; page++) {
        const offset = startOffset + page * pageSize;
        const url = buildUrl(offset);
        const res = await safeFetch(
          url,
          {
            headers: {
              ...BROWSER_HEADERS,
              Accept: 'application/json, text/plain, */*',
              Referer: 'https://partnersdirectory.withgoogle.com/?country=IN',
            },
          },
          7500,
        );
        const json = await parseExternalJsonResponse<Record<string, unknown>>(
          res,
          params.sourceName,
        );
        const items = (
          Array.isArray(json)
            ? json
            : Array.isArray(json.partners)
              ? json.partners
              : Array.isArray(json.results)
                ? json.results
                : Array.isArray(json.items)
                  ? json.items
                  : []
        ) as Record<string, unknown>[];

        if (items.length === 0) break;

        for (const item of items) {
          const website = String(item.website || item.websiteUrl || item.url || '');
          const name = String(item.name || item.companyName || '');
          const city = String(item.city || item.location || '');
          pushFresh(
            makeCandidate({
              rawUrl: website,
              companyName: name,
              city,
              country: 'India',
              sourceId: params.sourceId,
              sourceName: params.sourceName,
              sourceCategory: 'GOOGLE_PARTNER_REGISTRY',
              sourceUrl: String(item.profileUrl || url),
              rawCardPayload: item,
            }),
          );
          if (candidates.length >= boundedLimit) break;
        }

        if (items.length < pageSize) break;
      }
      if (candidates.length > 0) break;
    } catch {
      // Fall through to Stage 2 HTML registry crawl
    }
  }

  // Stage 2: Direct Google Partner Registry Page HTML + Embedded State + Profile Crawl
  if (candidates.length < boundedLimit) {
    const registryPages = premierOnly
      ? [
          'https://partnersdirectory.withgoogle.com/?country=IN&badge=PREMIER',
          'https://partnersdirectory.withgoogle.com/partners?country=IN&badge=PREMIER',
        ]
      : [
          'https://partnersdirectory.withgoogle.com/?country=IN',
          'https://partnersdirectory.withgoogle.com/partners?country=IN',
        ];

    const collectedProfiles: string[] = [];
    for (const pageUrl of registryPages) {
      if (candidates.length >= boundedLimit) break;
      try {
        const res = await safeFetch(pageUrl, { headers: BROWSER_HEADERS }, 7500);
        if (!res.ok) continue;
        const html = await res.text();
        const extracted = extractGooglePartnerCandidatesFromHtml({
          html,
          pageUrl,
          sourceId: params.sourceId,
          sourceName: params.sourceName,
          excludedSet: params.excludedSet,
        });
        for (const c of extracted.candidates) {
          pushFresh(c);
        }
        for (const p of extracted.profileUrls) {
          if (!collectedProfiles.includes(p)) collectedProfiles.push(p);
        }
      } catch {
        // Ignore single page fetch failure
      }
    }

    // Resolve discovered Google Partner profile pages concurrently if needed
    if (candidates.length < boundedLimit && collectedProfiles.length > 0) {
      const profileQueue = collectedProfiles.slice(0, 12);
      const workers = Math.min(4, profileQueue.length);
      await Promise.all(
        Array.from({ length: workers }, async () => {
          while (profileQueue.length > 0 && candidates.length < boundedLimit) {
            const pUrl = profileQueue.shift();
            if (!pUrl) break;
            try {
              const pRes = await safeFetch(pUrl, { headers: BROWSER_HEADERS }, 6500);
              if (!pRes.ok) continue;
              const pHtml = await pRes.text();
              const extracted = extractGooglePartnerCandidatesFromHtml({
                html: pHtml,
                pageUrl: pUrl,
                sourceId: params.sourceId,
                sourceName: params.sourceName,
                excludedSet: params.excludedSet,
              });
              for (const c of extracted.candidates) {
                pushFresh(c);
              }
            } catch {
              // Ignore individual profile failure
            }
          }
        }),
      );
    }
  }

  return candidates.slice(0, boundedLimit);
}

async function discoverShopifyDirectory(params: {
  sourceId: string;
  sourceName: string;
  endpointUrl: string;
  limit: number;
  excludedSet: Set<string>;
  runSeed: number;
}): Promise<DiscoveredCandidate[]> {
  const boundedLimit = Math.min(Math.max(params.limit, 1), 100);
  const pageNum = (params.runSeed % 3) + 1;
  const sep = params.endpointUrl.includes('?') ? '&' : '?';
  const pageUrl = pageNum === 1 ? params.endpointUrl : `${params.endpointUrl}${sep}page=${pageNum}`;
  const profileUrls: { name: string; profileUrl: string }[] = [];

  try {
    const res = await safeFetch(pageUrl, { headers: BROWSER_HEADERS }, 5500);
    if (res.ok) {
      const html = await res.text();
      const $ = cheerio.load(html);
      $('a[href*="/partners/directory/partner/"]').each((_, el) => {
        const href = ($(el).attr('href') || '').trim();
        const text = $(el).text().trim();
        if (!href) return;
        const abs = href.startsWith('http') ? href : `https://www.shopify.com${href}`;
        if (!profileUrls.some((p) => p.profileUrl === abs)) {
          profileUrls.push({ name: text.slice(0, 120), profileUrl: abs });
        }
      });
    }
  } catch {
    return [];
  }

  const candidates: DiscoveredCandidate[] = [];
  const seen = new Set<string>();
  const INDIA_CITY_REGEX =
    /\b(bengaluru|bangalore|mumbai|new delhi|gurugram|gurgaon|noida|hyderabad|chennai|pune|ahmedabad|kolkata|jaipur|kochi|indore|surat|chandigarh|coimbatore|vadodara|thiruvananthapuram|mohali|navi mumbai|thane)\b|\+91[\s-]?[6-9]\d{9}/i;

  const rotatedProfiles =
    profileUrls.length > 0
      ? [
          ...profileUrls.slice(params.runSeed % profileUrls.length),
          ...profileUrls.slice(0, params.runSeed % profileUrls.length),
        ]
      : [];
  const queue = rotatedProfiles.slice(0, Math.min(6, boundedLimit));
  const workerCount = Math.min(3, Math.max(1, queue.length));

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (queue.length > 0 && candidates.length < boundedLimit) {
        const next = queue.shift();
        if (!next) break;
        try {
          const pRes = await safeFetch(next.profileUrl, { headers: BROWSER_HEADERS }, 4500);
          if (!pRes.ok) continue;
          const pHtml = await pRes.text();
          const $$ = cheerio.load(pHtml);
          $$('header, footer, nav, select, script, style').remove();
          const mainText = $$('main').text() || $$('body').text();
          if (!INDIA_CITY_REGEX.test(mainText)) continue;

          let externalUrl = '';
          $$('a[href^="http"]').each((_, a) => {
            if (externalUrl) return;
            const link = ($$(a).attr('href') || '').trim();
            const dom = normalizeDomain(link);
            if (dom && !isDirectoryOrSocialDomain(dom) && !params.excludedSet.has(dom)) {
              externalUrl = link;
            }
          });
          if (externalUrl) {
            const title = $$('h1').first().text().trim() || next.name;
            const candidate = makeCandidate({
              rawUrl: externalUrl,
              companyName: title,
              country: 'India',
              sourceId: params.sourceId,
              sourceName: params.sourceName,
              sourceCategory: 'SSR_HTML',
              sourceUrl: next.profileUrl,
              rawCardPayload: { profileUrl: next.profileUrl, externalUrl, title },
            });
            if (
              candidate &&
              !seen.has(candidate.domain) &&
              !params.excludedSet.has(candidate.domain)
            ) {
              seen.add(candidate.domain);
              candidates.push(candidate);
            }
          }
        } catch {
          // Ignore individual profile timeouts
        }
      }
    }),
  );

  return candidates;
}

async function discoverGroundedSource(params: {
  sourceId: string;
  sourceName: string;
  category: string;
  endpointUrl: string;
  sourceCategory: string;
  limit: number;
  cityFocus: string;
  specializationHint?: string;
  excludedSample: string[];
  excludedSet: Set<string>;
  scopeContext?: DiscoveryScopeContext;
  aiMode: AiEvaluationMode;
  modelPolicy?: Partial<ModelPolicyConfig>;
  fallbackApiKey?: string;
}): Promise<{ candidates: DiscoveredCandidate[]; modelMeta: DiscoverySourceStat['modelMeta'] }> {
  const requestCount = Math.min(Math.max(params.limit + 4, 10), 28);
  const customScope = isCustomAudienceScope(params.scopeContext);
  const audienceBrief = buildScopeAudienceBrief(params.scopeContext);
  const { defaultCountry } = inferDefaultRegion(params.scopeContext);
  const sourceHint =
    SOURCE_SEARCH_HINTS[params.sourceId] ||
    `${params.sourceName} (${params.category}, reference: ${params.endpointUrl})`;

  const isGooglePartner =
    params.sourceId === 'google_partners_in_all' || params.sourceId === 'google_partners_in';

  const exclusionBlock =
    params.excludedSample.length > 0
      ? `\nDO NOT include any of these already-harvested domains (return ONLY new companies not on this list):\n${params.excludedSample.slice(0, 60).join(', ')}`
      : '';

  const googleRegistryInstruction =
    isGooglePartner && !customScope
      ? `\nSpecifically search Google Partners directory listings (site:partnersdirectory.withgoogle.com and official Indian Google ${
          params.sourceId === 'google_partners_in' ? 'Premier ' : ''
        }Partner agency websites) focused on ${params.specializationHint || 'Search & Performance Marketing'}. Include each agency's real official root website URL.`
      : '';

  const prompt = customScope
    ? `Find ${requestCount} real, distinct, currently operating companies/organizations matching this target audience, using "${params.sourceName}" (${params.endpointUrl}) and public web listings as discovery references:

${audienceBrief}

Geographic focus for this batch: ${params.cityFocus}.${exclusionBlock}

Return ONLY a valid JSON array of objects with exact keys:
[{"companyName": "string", "website": "https://...", "city": "string", "country": "${defaultCountry}"}]

Strict Rules:
- Every website MUST be the company's own official corporate root domain (e.g., https://company.com — NEVER blog posts, news articles, guides, listicles, /blog/, /news/, /article/, Economic Times, Livemint, Moneycontrol, Inc42, YourStory, Forbes, ClearTax guides, RBI/NPCI/PIB portals, linkedin.com, clutch.co, goodfirms.co, g2.com, crunchbase.com, zaubacorp.com, tofler.in, wikipedia.org, google.com, facebook.com, or directory URLs).
- ONLY return real operating companies/organizations matching the scope — NEVER return news publications, media blogs, comparison articles, or regulatory circulars.
- Prioritize real operating organizations with active corporate websites and reachable business contact/leadership pages.
- Return at least ${Math.min(requestCount, 20)} unique domains.`
    : `Find ${requestCount} real, distinct, active Indian B2B agencies or partner firms matching: ${sourceHint}.
Prioritize agencies based in: ${params.cityFocus} (and other Indian tech/agency hubs if needed).${googleRegistryInstruction}${exclusionBlock}

Return ONLY a valid JSON array of objects with exact keys:
[{"companyName": "string", "website": "https://...", "city": "string", "country": "India"}]

Strict Rules:
- Every website MUST be the company's own official root domain (NEVER news/media sites, blog/article URLs, google.com, withgoogle.com, linkedin.com, shopify.com, clutch.co, goodfirms.co, hubspot.com, webflow.com, salesforce.com, zoho.com, facebook.com, or directory URLs).
- Only return real, existing Indian agencies/firms found via Google Search. Do not invent fake domains or return articles.
- Return at least ${Math.min(requestCount, 20)} unique domains.`;

  const result = await generateWithModelPolicy({
    prompt,
    systemInstruction:
      'You are a factual B2B company researcher using Google Search. Return strictly a valid JSON array of real operating companies with verified official root websites. Never return news websites, editorial blogs, articles, or regulatory portals.',
    expectJson: true,
    useSearchGrounding: true,
    aiMode: params.aiMode,
    modelPolicy: params.modelPolicy,
    fallbackApiKey: params.fallbackApiKey,
    timeoutMs: 28_000,
  });

  let items: Array<{ companyName?: string; website?: string; city?: string; country?: string }> = [];
  try {
    const parsed = extractJsonFromModelText<
      Array<{ companyName?: string; website?: string; city?: string; country?: string }>
    >(result.text);
    if (Array.isArray(parsed)) items = parsed;
  } catch {
    items = [];
  }

  const allowMediaDomains = scopeExplicitlyTargetsMediaPublishers(params.scopeContext);
  const seen = new Set<string>();
  const candidates: DiscoveredCandidate[] = [];

  for (const item of items) {
    const candidate = makeCandidate({
      rawUrl: item.website || '',
      companyName: item.companyName || '',
      allowMediaDomains,
      city: item.city || '',
      country: item.country || defaultCountry,
      sourceId: params.sourceId,
      sourceName: params.sourceName,
      sourceCategory: params.sourceCategory,
      sourceUrl: params.endpointUrl,
      rawCardPayload: { ...item, cityFocus: params.cityFocus },
      scopeId: params.scopeContext?.scopeId,
    });
    if (
      candidate &&
      !seen.has(candidate.domain) &&
      !params.excludedSet.has(candidate.domain)
    ) {
      seen.add(candidate.domain);
      candidates.push(candidate);
    }
  }

  // Only fall back to grounding URLs if structured JSON returned zero valid companies,
  // and strictly require clean root corporate homepages (never article/news citation URLs).
  if (candidates.length === 0) {
    for (const groundingUrl of result.groundingUrls || []) {
      if (candidates.length >= requestCount) break;
      if (!isCleanRootHomepageUrl(groundingUrl)) continue;
      const candidate = makeCandidate({
        rawUrl: groundingUrl,
        allowMediaDomains,
        city: params.cityFocus.split(',')[0]?.trim() || defaultCountry,
        country: defaultCountry,
        sourceId: params.sourceId,
        sourceName: params.sourceName,
        sourceCategory: params.sourceCategory,
        sourceUrl: groundingUrl,
        rawCardPayload: { groundingUrl, cityFocus: params.cityFocus },
        scopeId: params.scopeContext?.scopeId,
      });
      if (
        candidate &&
        !seen.has(candidate.domain) &&
        !params.excludedSet.has(candidate.domain)
      ) {
        seen.add(candidate.domain);
        candidates.push(candidate);
      }
    }
  }

  return { candidates, modelMeta: result.modelMeta };
}

/**
 * Grounded web fallback for custom directory/association URLs that return 403/Cloudflare
 * or client-side JS HTML without static outbound links.
 */
async function discoverCustomSourceGrounded(params: {
  source: CustomSourceRecord;
  scopeContext?: DiscoveryScopeContext;
  limit: number;
  cityFocus: string;
  excludedSample: string[];
  excludedSet: Set<string>;
  aiMode: AiEvaluationMode;
  modelPolicy?: Partial<ModelPolicyConfig>;
  fallbackApiKey?: string;
}): Promise<{
  candidates: DiscoveredCandidate[];
  modelMeta: DiscoverySourceStat['modelMeta'];
}> {
  const requestCount = Math.min(45, Math.max(18, params.limit));
  const audienceBrief = buildScopeAudienceBrief(params.scopeContext);
  const targeting = detectScopeTargetingMode(params.scopeContext);
  const { defaultCountry } = inferDefaultRegion(params.scopeContext);
  const exclusionBlock =
    params.excludedSample.length > 0
      ? `\nDO NOT include any of these already-harvested entries:\n${params.excludedSample.slice(0, 80).join(', ')}`
      : '';

  const prompt = targeting.isPersonOnly
    ? `Find ${requestCount} real, distinct, identifiable INDIVIDUAL PEOPLE who appear in or closely match "${params.source.name}" (${params.source.endpointUrl}) AND belong strictly to these target person categories: ${targeting.personCategories.join(', ')}.

${audienceBrief || `Target Source: ${params.source.name} (${params.source.endpointUrl})`}

Geographic / segment focus: ${params.cityFocus}.${exclusionBlock}

Return ONLY a valid JSON array of objects with exact keys:
[{"personName": "Full Name of Person", "personCategory": "Exact Role or Category", "website": "https://...", "city": "string", "country": "${defaultCountry}"}]

Strict Rules:
- EVERY entry MUST be a real named INDIVIDUAL PERSON (e.g., "Dr. Ananya Rao", "Rohan Mehta") — NEVER return a university, hospital, company, clinic, agency, foundation, or institution name as personName!
- ONLY include people whose role/profession strictly matches one of these allowed categories: ${targeting.personCategories.join(', ')}. Exclude all other roles or organizations.
- website MUST be the person's personal website, portfolio, or official public bio/faculty/doctor/team page URL (NEVER linkedin.com, wikipedia.org, facebook.com, google.com, or login-walled directories).
- Return at least ${Math.min(requestCount, 20)} unique named individuals.`
    : `Find ${requestCount} real, distinct, active B2B companies/organizations that are listed in or closely match the directory "${params.source.name}" (${params.source.endpointUrl}) AND match this target scope:

${audienceBrief || `Target Source: ${params.source.name} (${params.source.endpointUrl})`}

Geographic / segment focus: ${params.cityFocus}.${exclusionBlock}

Return ONLY a valid JSON array of objects with exact keys:
[{"companyName": "string", "website": "https://...", "city": "string", "country": "${defaultCountry}"}]

Strict Rules:
- Every website MUST be the company's own official corporate root domain (e.g., https://company.com — NEVER blog posts, news articles, /blog/, /news/, /article/, Economic Times, Livemint, Moneycontrol, Inc42, YourStory, Forbes, ClearTax guides, RBI/NPCI/PIB portals, Wikipedia, LinkedIn, Clutch, G2, GoodFirms, ZaubaCorp, or the source URL's own domain).
- Only include real, active commercial organizations (NEVER news publications, editorial blogs, listicles, or how-to articles) with live websites and business contact/leadership pages so outreach emails can be verified.
- Return at least ${Math.min(requestCount, 25)} unique official company domains.`;

  const result = await generateWithModelPolicy({
    prompt,
    systemInstruction: targeting.isPersonOnly
      ? 'You are a factual people and specialist researcher using Google Search. Return strictly a valid JSON array of real named individuals matching the requested person categories with their public personal/bio website URLs. Never return bare institution or company names, and never return news articles or blog posts.'
      : 'You are a factual B2B market research and company discovery analyst using Google Search. Return strictly a valid JSON array of real operating companies with verified official corporate root domains. Never return news portals, editorial blogs, articles, or regulatory circulars.',
    expectJson: true,
    useSearchGrounding: true,
    aiMode: params.aiMode,
    modelPolicy: params.modelPolicy,
    fallbackApiKey: params.fallbackApiKey,
    timeoutMs: 30_000,
  });

  let items: Array<{
    personName?: string;
    personCategory?: string;
    role?: string;
    companyName?: string;
    website?: string;
    city?: string;
    country?: string;
  }> = [];
  try {
    const parsed = extractJsonFromModelText<
      Array<{
        personName?: string;
        personCategory?: string;
        role?: string;
        companyName?: string;
        website?: string;
        city?: string;
        country?: string;
      }>
    >(result.text);
    if (Array.isArray(parsed)) items = parsed;
  } catch {
    items = [];
  }

  const allowMediaDomains = scopeExplicitlyTargetsMediaPublishers(params.scopeContext);
  const sourceHostDomain = normalizeDomain(params.source.endpointUrl || '');
  const seen = new Set<string>();
  const candidates: DiscoveredCandidate[] = [];

  for (const item of items) {
    const candidate = makeCandidate({
      rawUrl: item.website || '',
      companyName: targeting.isPersonOnly ? item.personName || item.companyName || '' : item.companyName || '',
      personCategory: item.personCategory || item.role || '',
      personOnly: targeting.isPersonOnly,
      allowMediaDomains,
      allowedPersonCategories: targeting.personCategories,
      city: item.city || '',
      country: item.country || defaultCountry,
      sourceId: params.source.sourceId,
      sourceName: params.source.name,
      sourceCategory: 'CUSTOM_GROUNDED_WEB',
      sourceUrl: item.website || params.source.endpointUrl || '',
      rawCardPayload: {
        ...item,
        discoveryMode: targeting.isPersonOnly ? 'grounded_custom_source_person' : 'grounded_custom_source',
        cityFocus: params.cityFocus,
      },
      scopeId: params.scopeContext?.scopeId,
    });
    if (!candidate) continue;
    const dedupeKey = buildCandidateDedupeKey(candidate, targeting.isPersonOnly);
    if (
      (targeting.isPersonOnly || candidate.domain !== sourceHostDomain) &&
      !seen.has(dedupeKey) &&
      !params.excludedSet.has(dedupeKey) &&
      (targeting.isPersonOnly || !params.excludedSet.has(candidate.domain))
    ) {
      seen.add(dedupeKey);
      candidates.push(candidate);
    }
  }

  if (!targeting.isPersonOnly && candidates.length === 0) {
    for (const groundingUrl of result.groundingUrls || []) {
      if (candidates.length >= requestCount) break;
      if (!isCleanRootHomepageUrl(groundingUrl)) continue;
      const candidate = makeCandidate({
        rawUrl: groundingUrl,
        allowMediaDomains,
        city: params.cityFocus.split(',')[0]?.trim() || defaultCountry,
        country: defaultCountry,
        sourceId: params.source.sourceId,
        sourceName: params.source.name,
        sourceCategory: 'CUSTOM_GROUNDED_WEB',
        sourceUrl: groundingUrl,
        rawCardPayload: { groundingUrl, discoveryMode: 'grounded_custom_source' },
        scopeId: params.scopeContext?.scopeId,
      });
      if (
        candidate &&
        candidate.domain !== sourceHostDomain &&
        !seen.has(candidate.domain) &&
        !params.excludedSet.has(candidate.domain)
      ) {
        seen.add(candidate.domain);
        candidates.push(candidate);
      }
    }
  }

  return { candidates, modelMeta: result.modelMeta };
}

/**
 * Multi-angle Scope-Aware Grounded Web Discovery:
 * Drives daily discovery directly from the scope's target audience prompt, verticals,
 * ICP segments, and exclusions — harvesting either named PEOPLE (for person-only scopes)
 * or operating COMPANIES (for organization scopes).
 */
async function discoverScopeTargetCompanies(params: {
  scopeContext: DiscoveryScopeContext;
  limit: number;
  roundIndex: number;
  runSeed: number;
  excludedSample: string[];
  excludedSet: Set<string>;
  aiMode: AiEvaluationMode;
  modelPolicy?: Partial<ModelPolicyConfig>;
  fallbackApiKey?: string;
}): Promise<{
  candidates: DiscoveredCandidate[];
  modelMeta: DiscoverySourceStat['modelMeta'];
}> {
  const requestCount = Math.min(50, Math.max(20, params.limit));
  const audienceBrief = buildScopeAudienceBrief(params.scopeContext);
  const targeting = detectScopeTargetingMode(params.scopeContext);
  const { defaultCountry, regionClusters } = inferDefaultRegion(params.scopeContext);
  const regionFocus =
    regionClusters[(params.runSeed + params.roundIndex * 2) % regionClusters.length];
  const angleList = targeting.isPersonOnly ? PERSON_DISCOVERY_ANGLES : SCOPE_DISCOVERY_ANGLES;
  const angleFocus = angleList[(params.runSeed + params.roundIndex) % angleList.length];

  const exclusionBlock =
    params.excludedSample.length > 0
      ? `\nDO NOT include any of these already-harvested entries (return ONLY brand-new ${targeting.isPersonOnly ? 'people' : 'companies'}):\n${params.excludedSample.slice(0, 100).join(', ')}`
      : '';

  const prompt = targeting.isPersonOnly
    ? `Find ${requestCount} real, distinct, identifiable INDIVIDUAL PEOPLE who strictly belong to these target person categories: ${targeting.personCategories.join(', ')}.

${audienceBrief}

Search Round ${params.roundIndex + 1} Focus:
- Geography cluster: ${regionFocus}
- Profile discovery angle: ${angleFocus}${exclusionBlock}

Return ONLY a valid JSON array of objects with exact keys:
[{"personName": "Full Name of Person", "personCategory": "Exact Role or Category", "website": "https://...", "city": "string", "country": "${defaultCountry}"}]

Strict Rules:
- EVERY item MUST be a real named INDIVIDUAL PERSON (e.g., "Dr. Kavita Iyer", "Siddharth Verma") — NEVER return a company, hospital, university, institute, clinic, agency, or organization name as personName!
- ONLY harvest individuals matching these requested categories: ${targeting.personCategories.join(', ')}. Do NOT include people outside these categories.
- website MUST be their personal website, portfolio, or official public bio/profile/team/faculty page URL (NEVER linkedin.com, wikipedia.org, facebook.com, google.com, clutch.co, or login-walled sites).
- Return zero duplicates and aim for the full ${requestCount} unique named individuals.`
    : `Find ${requestCount} real, distinct, currently operating companies/organizations that are ideal B2B prospects for this harvesting scope:

${audienceBrief}

Search Round ${params.roundIndex + 1} Focus:
- Geography cluster: ${regionFocus}
- Company profile angle: ${angleFocus}${exclusionBlock}

Return ONLY a valid JSON array of objects with exact keys:
[{"companyName": "string", "website": "https://...", "city": "string", "country": "${defaultCountry}"}]

Strict Rules:
- Every website MUST be the company's own official root domain (e.g., https://company.com — NEVER blog posts, news articles, guides, listicles, /blog/, /news/, /article/, Economic Times, Livemint, Moneycontrol, Inc42, YourStory, Forbes, ClearTax guides, RBI/NPCI/PIB circulars, linkedin.com, wikipedia.org, crunchbase.com, g2.com, clutch.co, goodfirms.co, zaubacorp.com, tofler.in, google.com, facebook.com, news portals, or directory URLs).
- Every entry MUST be a real, currently active operating organization (NEVER a news article, editorial blog, comparison page, or regulatory circular) that genuinely matches the target audience above and has a live corporate website with public contact/team pages.
- Return zero duplicates and aim for the full ${requestCount} unique companies.`;

  const result = await generateWithModelPolicy({
    prompt,
    systemInstruction: targeting.isPersonOnly
      ? 'You are an expert people and specialist lead researcher using Google Search. Return strictly a valid JSON array of real named individual people matching the requested person categories with accurate public personal/bio website URLs. Never return bare institution, university, hospital, or company names, and never return news articles or blog posts.'
      : 'You are an expert B2B lead researcher using Google Search to discover real target companies for outbound campaigns. Return strictly a valid JSON array of real organizations with accurate official root domains. Never return news portals, articles, editorial blogs, listicles, or regulatory websites.',
    expectJson: true,
    useSearchGrounding: true,
    aiMode: params.aiMode,
    modelPolicy: params.modelPolicy,
    fallbackApiKey: params.fallbackApiKey,
    timeoutMs: 32_000,
  });

  let items: Array<{
    personName?: string;
    personCategory?: string;
    role?: string;
    companyName?: string;
    website?: string;
    city?: string;
    country?: string;
  }> = [];
  try {
    const parsed = extractJsonFromModelText<
      Array<{
        personName?: string;
        personCategory?: string;
        role?: string;
        companyName?: string;
        website?: string;
        city?: string;
        country?: string;
      }>
    >(result.text);
    if (Array.isArray(parsed)) items = parsed;
  } catch {
    items = [];
  }

  const allowMediaDomains = scopeExplicitlyTargetsMediaPublishers(params.scopeContext);
  const seen = new Set<string>();
  const candidates: DiscoveredCandidate[] = [];

  for (const item of items) {
    const candidate = makeCandidate({
      rawUrl: item.website || '',
      companyName: targeting.isPersonOnly ? item.personName || item.companyName || '' : item.companyName || '',
      personCategory: item.personCategory || item.role || '',
      personOnly: targeting.isPersonOnly,
      allowMediaDomains,
      allowedPersonCategories: targeting.personCategories,
      city: item.city || '',
      country: item.country || defaultCountry,
      sourceId: 'scope_grounded_discovery',
      sourceName: `AI Target Audience Discovery (${params.scopeContext.scopeName || 'Custom Scope'})`,
      sourceCategory: 'SCOPE_GROUNDED_WEB',
      sourceUrl: item.website || 'https://www.google.com/search',
      rawCardPayload: {
        ...item,
        regionFocus,
        angleFocus,
        round: params.roundIndex + 1,
        targetingMode: targeting.mode,
      },
      scopeId: params.scopeContext.scopeId,
    });
    if (!candidate) continue;
    const dedupeKey = buildCandidateDedupeKey(candidate, targeting.isPersonOnly);
    if (
      !seen.has(dedupeKey) &&
      !params.excludedSet.has(dedupeKey) &&
      (targeting.isPersonOnly || !params.excludedSet.has(candidate.domain))
    ) {
      seen.add(dedupeKey);
      candidates.push(candidate);
    }
  }

  // Never turn Google Search citation articles into leads; only fall back to clean root homepages if JSON returned 0 items.
  if (!targeting.isPersonOnly && candidates.length === 0) {
    for (const groundingUrl of result.groundingUrls || []) {
      if (candidates.length >= requestCount) break;
      if (!isCleanRootHomepageUrl(groundingUrl)) continue;
      const candidate = makeCandidate({
        rawUrl: groundingUrl,
        allowMediaDomains,
        city: regionFocus.split(',')[0]?.trim() || defaultCountry,
        country: defaultCountry,
        sourceId: 'scope_grounded_discovery',
        sourceName: `AI Target Audience Discovery (${params.scopeContext.scopeName || 'Custom Scope'})`,
        sourceCategory: 'SCOPE_GROUNDED_WEB',
        sourceUrl: groundingUrl,
        rawCardPayload: { groundingUrl, regionFocus, round: params.roundIndex + 1 },
        scopeId: params.scopeContext.scopeId,
      });
      if (
        candidate &&
        !seen.has(candidate.domain) &&
        !params.excludedSet.has(candidate.domain)
      ) {
        seen.add(candidate.domain);
        candidates.push(candidate);
      }
    }
  }

  return { candidates, modelMeta: result.modelMeta };
}

interface MultiSourceBatchEntry {
  def: (typeof BUILTIN_DISCOVERY_SOURCES)[number];
  targetCount: number;
  cityFocus: string;
  specializationHint?: string;
}

/**
 * Discovers real B2B companies across a group of 4-6 sources in a SINGLE
 * structured Gemini API call, preventing free-tier RPM 429 bursts while preserving
 * exact per-source attribution.
 */
async function discoverMultiSourceBatch(params: {
  entries: MultiSourceBatchEntry[];
  excludedSample: string[];
  excludedSet: Set<string>;
  scopeContext?: DiscoveryScopeContext;
  aiMode: AiEvaluationMode;
  modelPolicy?: Partial<ModelPolicyConfig>;
  fallbackApiKey?: string;
  batchLabel: string;
}): Promise<{
  bySource: Map<string, DiscoveredCandidate[]>;
  modelMeta: DiscoverySourceStat['modelMeta'];
}> {
  const bySource = new Map<string, DiscoveredCandidate[]>();
  for (const entry of params.entries) {
    bySource.set(entry.def.id, []);
  }
  if (params.entries.length === 0) {
    return { bySource, modelMeta: undefined };
  }

  const customScope = isCustomAudienceScope(params.scopeContext);
  const audienceBrief = buildScopeAudienceBrief(params.scopeContext);
  const { defaultCountry } = inferDefaultRegion(params.scopeContext);
  const totalRequested = params.entries.reduce((sum, e) => sum + e.targetCount, 0);
  const sourceSpecs = params.entries
    .map((entry) => {
      const hint = customScope
        ? `${entry.def.name} (${entry.def.category}, ref: ${entry.def.endpointUrl}) — prioritize companies matching the Target Scope Brief`
        : SOURCE_SEARCH_HINTS[entry.def.id] ||
          `${entry.def.name} (${entry.def.category}, ref: ${entry.def.endpointUrl})`;
      const extraSpec =
        !customScope &&
        (entry.def.id === 'google_partners_in_all' || entry.def.id === 'google_partners_in')
          ? ` — focus on ${entry.specializationHint || 'Search & Performance Marketing'} listed in Google Partners Registry India`
          : '';
      return `- sourceId "${entry.def.id}" (return ${entry.targetCount} unique organizations): ${hint}${extraSpec}. Prioritize ${entry.cityFocus}.`;
    })
    .join('\n');

  const exclusionBlock =
    params.excludedSample.length > 0
      ? `\nDO NOT include any of these already-harvested domains:\n${params.excludedSample.slice(0, 90).join(', ')}`
      : '';

  const prompt = customScope
    ? `Find ${totalRequested} REAL, distinct, currently operating companies/organizations matching this Target Scope Brief, attributed across the directory sources below (${params.batchLabel}):

${audienceBrief}

Directory Attribution Specs:
${sourceSpecs}${exclusionBlock}

Return ONLY a valid JSON array of objects with exact keys:
[{"sourceId": "exact_sourceId_from_above", "companyName": "string", "website": "https://...", "city": "string", "country": "${defaultCountry}"}]

Strict Rules:
- Every website MUST be the company's own official corporate root domain (NEVER news/media portals, blog/article URLs, Economic Times, Livemint, Moneycontrol, Inc42, YourStory, RBI/NPCI/PIB portals, linkedin.com, clutch.co, goodfirms.co, g2.com, crunchbase.com, zaubacorp.com, tofler.in, google.com, facebook.com, or directory URLs).
- Every company MUST genuinely match the Target Scope Brief above and be a real operating commercial organization (never an article, guide, or publisher) with an active corporate website. Zero duplicate domains.
- Use the exact sourceId values listed above and hit every source's requested count (total ~${totalRequested} unique companies).`
    : `Find ${totalRequested} REAL, distinct, active Indian B2B agencies/partner firms across these partner directories (${params.batchLabel}):
${sourceSpecs}${exclusionBlock}

Return ONLY a valid JSON array of objects with exact keys:
[{"sourceId": "exact_sourceId_from_above", "companyName": "string", "website": "https://...", "city": "string", "country": "India"}]

Strict Rules:
- Every website MUST be the company's own official root domain (NEVER news/media portals, blog/article URLs, google.com, withgoogle.com, about.google, linkedin.com, shopify.com, shopify.dev, clutch.co, goodfirms.co, hubspot.com, webflow.com, salesforce.com, zoho.com, facebook.com, or directory URLs).
- Every company MUST be a real, currently operating agency/consultancy headquartered in India, with zero duplicate domains across the entire array.
- Use the exact sourceId values listed above and hit every source's requested count (total ~${totalRequested} unique Indian agencies).`;

  const result = await generateWithModelPolicy({
    prompt,
    systemInstruction: customScope
      ? 'You are a factual B2B market and company researcher. Return strictly a valid JSON array of real operating organizations matching the target scope brief with accurate official root domains and exact sourceId tags. Never return news portals, editorial blogs, or articles.'
      : 'You are a factual Indian B2B agency & partner ecosystem researcher. Return strictly a valid JSON array of real Indian partner firms with accurate official root domains and exact sourceId tags. Never return news portals or articles.',
    expectJson: true,
    useSearchGrounding: true,
    aiMode: params.aiMode,
    modelPolicy: params.modelPolicy,
    fallbackApiKey: params.fallbackApiKey,
    timeoutMs: 32_000,
  });

  let items: Array<{
    sourceId?: string;
    companyName?: string;
    website?: string;
    city?: string;
    country?: string;
  }> = [];
  try {
    const parsed = extractJsonFromModelText<
      Array<{
        sourceId?: string;
        companyName?: string;
        website?: string;
        city?: string;
        country?: string;
      }>
    >(result.text);
    if (Array.isArray(parsed)) items = parsed;
  } catch {
    items = [];
  }

  const allowMediaDomains = scopeExplicitlyTargetsMediaPublishers(params.scopeContext);
  const entryMap = new Map(params.entries.map((e) => [e.def.id, e]));
  const seenLocal = new Set<string>();

  const pickFallbackEntry = () => {
    let best = params.entries[0];
    let minCount = Infinity;
    for (const e of params.entries) {
      const count = bySource.get(e.def.id)?.length || 0;
      if (count < minCount) {
        minCount = count;
        best = e;
      }
    }
    return best;
  };

  for (const item of items) {
    const rawId = String(item.sourceId || '').trim();
    const matchedEntry = entryMap.get(rawId) || pickFallbackEntry();
    const def = matchedEntry.def;
    const sourceCategory =
      def.accessPattern === 'JSON_API'
        ? 'GOOGLE_PARTNER_REGISTRY'
        : def.accessPattern === 'SSR_HTML'
          ? 'SSR_HTML'
          : 'BROWSER_SPA_GROUNDED';

    const candidate = makeCandidate({
      rawUrl: item.website || '',
      companyName: item.companyName || '',
      allowMediaDomains,
      city: item.city || '',
      country: item.country || 'India',
      sourceId: def.id,
      sourceName: def.name,
      sourceCategory,
      sourceUrl: def.endpointUrl,
      rawCardPayload: { ...item, cityFocus: matchedEntry.cityFocus },
    });

    if (
      candidate &&
      !seenLocal.has(candidate.domain) &&
      !params.excludedSet.has(candidate.domain)
    ) {
      seenLocal.add(candidate.domain);
      bySource.get(def.id)?.push(candidate);
    }
  }

  return { bySource, modelMeta: result.modelMeta };
}

function findBestJsonRecordArray(node: unknown, depth = 0): unknown[] {
  if (depth > 5 || !node) return [];
  if (Array.isArray(node)) {
    const objItems = node.filter((x) => x && typeof x === 'object' && !Array.isArray(x));
    if (objItems.length > 0) return objItems;
    // Also support string arrays of domains/URLs
    const strItems = node.filter((x) => typeof x === 'string' && x.includes('.'));
    if (strItems.length > 0) return strItems.map((s) => ({ website: s }));
    return [];
  }
  if (typeof node === 'object') {
    let best: unknown[] = [];
    for (const val of Object.values(node as Record<string, unknown>)) {
      const candidateArr = findBestJsonRecordArray(val, depth + 1);
      if (candidateArr.length > best.length) {
        best = candidateArr;
      }
    }
    return best;
  }
  return [];
}

function pickFirstStringField(item: unknown, preferredKeys: string[]): string {
  if (!item || typeof item !== 'object') return '';
  for (const key of preferredKeys) {
    if (!key) continue;
    const val = readDotPath(item, key);
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  return '';
}

export function detectSourceFormatLabel(pattern: CustomSourceRecord['accessPattern']): string {
  switch (pattern) {
    case 'JSON_API':
      return 'Live Data Feed (JSON)';
    case 'XML_SITEMAP':
      return 'Website Sitemap (XML)';
    case 'MANUAL_LIST':
      return 'Company List';
    case 'SSR_HTML':
    default:
      return 'Web Page / Directory';
  }
}

export function detectAndExtractFromResponseBody(params: {
  body: string;
  contentType: string;
  url: string;
  source: Partial<
    Pick<
      CustomSourceRecord,
      | 'jsonArrayPath'
      | 'jsonWebsiteField'
      | 'jsonNameField'
      | 'jsonCityField'
      | 'cssLinkSelector'
    >
  > & { sourceId: string; name: string };
  limit: number;
  seen: Set<string>;
}): { detectedPattern: CustomSourceRecord['accessPattern']; candidates: DiscoveredCandidate[] } {
  const { body, contentType, url, source, limit, seen } = params;
  const trimmed = (body || '').trim();
  const ct = (contentType || '').toLowerCase();
  const candidates: DiscoveredCandidate[] = [];

  // 1. Auto-detect JSON
  const looksLikeJson =
    ct.includes('application/json') ||
    ct.includes('+json') ||
    trimmed.startsWith('{') ||
    trimmed.startsWith('[');

  if (looksLikeJson) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      const explicitArr = source.jsonArrayPath ? readDotPath(parsed, source.jsonArrayPath) : null;
      const items = Array.isArray(explicitArr)
        ? explicitArr
        : findBestJsonRecordArray(parsed);

      for (const item of items) {
        if (candidates.length >= limit) break;
        const website =
          typeof item === 'string'
            ? item
            : pickFirstStringField(item, [
                source.jsonWebsiteField || '',
                'website',
                'websiteUrl',
                'website_url',
                'url',
                'domain',
                'homepage',
                'companyUrl',
                'company_url',
                'partnerWebsite',
                'link',
              ]);
        const name =
          typeof item === 'string'
            ? ''
            : pickFirstStringField(item, [
                source.jsonNameField || '',
                'name',
                'companyName',
                'company_name',
                'partnerName',
                'organization',
                'title',
              ]);
        const city =
          typeof item === 'string'
            ? ''
            : pickFirstStringField(item, [
                source.jsonCityField || '',
                'city',
                'locality',
                'location',
                'headquarters',
                'hq',
              ]);

        const candidate = makeCandidate({
          rawUrl: website,
          companyName: name,
          city,
          sourceId: source.sourceId,
          sourceName: source.name,
          sourceCategory: 'CUSTOM_JSON_API',
          sourceUrl: url,
          rawCardPayload: item,
        });
        if (candidate && !seen.has(candidate.domain)) {
          seen.add(candidate.domain);
          candidates.push(candidate);
        }
      }
      return { detectedPattern: 'JSON_API', candidates };
    } catch {
      // Not valid JSON; continue to XML/HTML checks
    }
  }

  // 2. Auto-detect XML Sitemap / RSS / Atom Feed
  const looksLikeXml =
    ct.includes('xml') ||
    /^<\?xml\b/i.test(trimmed) ||
    /<(?:urlset|sitemapindex|rss|feed)\b/i.test(trimmed.slice(0, 600));

  if (looksLikeXml) {
    const matches = trimmed.match(/<(?:loc|link)>([^<]+)<\/(?:loc|link)>/gi) || [];
    for (const tag of matches) {
      if (candidates.length >= limit) break;
      const locUrl = tag.replace(/<\/?(?:loc|link)>/gi, '').trim();
      const candidate = makeCandidate({
        rawUrl: locUrl,
        sourceId: source.sourceId,
        sourceName: source.name,
        sourceCategory: 'CUSTOM_XML_SITEMAP',
        sourceUrl: url,
        rawCardPayload: { url: locUrl },
      });
      if (candidate && !seen.has(candidate.domain)) {
        seen.add(candidate.domain);
        candidates.push(candidate);
      }
    }
    return { detectedPattern: 'XML_SITEMAP', candidates };
  }

  // 3. Auto-detect HTML Webpage / Directory (including embedded JSON-LD & outbound links)
  const $ = cheerio.load(trimmed);
  const baseHost = normalizeDomain(url);

  // 3a. Embedded JSON-LD company items (works for modern directories; skip Article/BlogPosting/NewsArticle nodes)
  const ARTICLE_LD_TYPES = new Set([
    'article',
    'newsarticle',
    'blogposting',
    'reportageNewsArticle'.toLowerCase(),
    'opinionnewsarticle',
    'analysisnewsarticle',
    'techarticle',
    'scholarlyarticle',
    'breadcrumblist',
    'faqpage',
    'qapage',
  ]);
  $('script[type="application/ld+json"]').each((_, el) => {
    if (candidates.length >= limit) return;
    const raw = $(el).text().trim();
    if (!raw) return;
    try {
      const ld = JSON.parse(raw);
      const items = findBestJsonRecordArray(Array.isArray(ld) ? ld : [ld]);
      for (const item of items) {
        if (candidates.length >= limit) break;
        if (item && typeof item === 'object') {
          const ldType = String((item as Record<string, unknown>)['@type'] || '').toLowerCase();
          if (ARTICLE_LD_TYPES.has(ldType)) continue;
        }
        const website = pickFirstStringField(item, ['url', 'website', 'websiteUrl', 'sameAs']);
        const name = pickFirstStringField(item, ['name', 'legalName', 'title']);
        if (!website) continue;
        const dom = normalizeDomain(website);
        if (!dom || dom === baseHost) continue;
        const candidate = makeCandidate({
          rawUrl: website,
          companyName: name,
          sourceId: source.sourceId,
          sourceName: source.name,
          sourceCategory: 'CUSTOM_SSR_HTML',
          sourceUrl: url,
          rawCardPayload: item,
        });
        if (candidate && !seen.has(candidate.domain)) {
          seen.add(candidate.domain);
          candidates.push(candidate);
        }
      }
    } catch {
      // ignore malformed ld+json
    }
  });

  // 3b. Outbound HTML links
  const rawSelector = (source.cssLinkSelector || 'a[href^="http"]').trim().slice(0, 120);
  const nestingChars = (rawSelector.match(/[()[\]>+~]/g) || []).length;
  const selector =
    rawSelector && nestingChars <= 8 && !/[{};]/.test(rawSelector)
      ? rawSelector
      : 'a[href^="http"]';

  let matched: ReturnType<typeof $>;
  try {
    matched = $(selector);
  } catch {
    matched = $('a[href^="http"]');
  }

  matched.each((_, el) => {
    if (candidates.length >= limit) return;
    const href = ($(el).attr('href') || '').trim();
    const text = $(el).text().replace(/\s+/g, ' ').trim();
    if (!href) return;
    let absUrl = href;
    try {
      absUrl = new URL(href, url).toString();
    } catch {
      return;
    }
    const dom = normalizeDomain(absUrl);
    if (!dom || dom === baseHost) return;
    const candidate = makeCandidate({
      rawUrl: absUrl,
      companyName: text.slice(0, 120),
      sourceId: source.sourceId,
      sourceName: source.name,
      sourceCategory: 'CUSTOM_SSR_HTML',
      sourceUrl: url,
      rawCardPayload: { href: absUrl, text: text.slice(0, 120) },
    });
    if (candidate && !seen.has(candidate.domain)) {
      seen.add(candidate.domain);
      candidates.push(candidate);
    }
  });

  return { detectedPattern: 'SSR_HTML', candidates };
}

export async function runCustomSourceWithMeta(
  source: Partial<
    Pick<
      CustomSourceRecord,
      | 'sourceId'
      | 'name'
      | 'accessPattern'
      | 'endpointUrl'
      | 'jsonArrayPath'
      | 'jsonWebsiteField'
      | 'jsonNameField'
      | 'jsonCityField'
      | 'cssLinkSelector'
      | 'manualListText'
    >
  > & { sourceId: string; name: string },
  limit = 25,
): Promise<{
  candidates: DiscoveredCandidate[];
  detectedPattern: CustomSourceRecord['accessPattern'];
  detectedFormatLabel: string;
}> {
  const boundedLimit = Math.min(Math.max(limit, 1), 500);
  const endpointUrl = (source.endpointUrl || '').trim();
  const manualListText = (source.manualListText || '').trim();

  // Auto-detect Manual List if manual text is provided without a URL (or explicitly MANUAL_LIST)
  if ((!endpointUrl && manualListText) || (source.accessPattern === 'MANUAL_LIST' && manualListText)) {
    const candidates = parseManualDomainInput(manualListText, source.sourceId, source.name).slice(
      0,
      boundedLimit,
    );
    return {
      candidates,
      detectedPattern: 'MANUAL_LIST',
      detectedFormatLabel: detectSourceFormatLabel('MANUAL_LIST'),
    };
  }

  // If user pasted multiple domains/companies directly into the URL field without http(s)
  if (
    endpointUrl &&
    !/^https?:\/\//i.test(endpointUrl) &&
    (endpointUrl.includes('\n') || endpointUrl.includes(',') || endpointUrl.includes('|'))
  ) {
    const candidates = parseManualDomainInput(endpointUrl, source.sourceId, source.name).slice(
      0,
      boundedLimit,
    );
    return {
      candidates,
      detectedPattern: 'MANUAL_LIST',
      detectedFormatLabel: detectSourceFormatLabel('MANUAL_LIST'),
    };
  }

  if (!endpointUrl) {
    throw new Error(`Please provide a website URL or paste a company list for "${source.name}".`);
  }

  const normalizedUrl = /^https?:\/\//i.test(endpointUrl) ? endpointUrl : `https://${endpointUrl}`;
  const hasPagination =
    normalizedUrl.includes('{page}') || normalizedUrl.includes('{offset}');
  const maxPages = hasPagination ? 3 : 1;

  const candidates: DiscoveredCandidate[] = [];
  const seen = new Set<string>();
  let detectedPattern: CustomSourceRecord['accessPattern'] = source.accessPattern || 'SSR_HTML';

  for (let page = 1; page <= maxPages && candidates.length < boundedLimit; page++) {
    const offset = (page - 1) * 25;
    const url = normalizedUrl
      .replace(/\{page\}/g, String(page))
      .replace(/\{offset\}/g, String(offset));

    const res = await safeFetch(
      url,
      {
        headers: {
          Accept: 'application/json, application/xml, text/xml, text/html;q=0.9, */*;q=0.8',
        },
      },
      9500,
    );
    if (!res.ok) {
      throw new Error(`Could not open ${source.name} (website returned HTTP ${res.status}).`);
    }

    const body = await res.text();
    const contentType = res.headers.get('content-type') || '';
    const extracted = detectAndExtractFromResponseBody({
      body,
      contentType,
      url: res.url || url,
      source: {
        sourceId: source.sourceId,
        name: source.name,
        jsonArrayPath: source.jsonArrayPath || '',
        jsonWebsiteField: source.jsonWebsiteField || '',
        jsonNameField: source.jsonNameField || '',
        jsonCityField: source.jsonCityField || '',
        cssLinkSelector: source.cssLinkSelector || '',
      },
      limit: boundedLimit - candidates.length,
      seen,
    });

    if (page === 1) {
      detectedPattern = extracted.detectedPattern;
    }
    if (extracted.candidates.length === 0) break;
    candidates.push(...extracted.candidates);
  }

  return {
    candidates,
    detectedPattern,
    detectedFormatLabel: detectSourceFormatLabel(detectedPattern),
  };
}

export async function runCustomSource(
  source: Pick<
    CustomSourceRecord,
    | 'sourceId'
    | 'name'
    | 'accessPattern'
    | 'endpointUrl'
    | 'jsonArrayPath'
    | 'jsonWebsiteField'
    | 'jsonNameField'
    | 'jsonCityField'
    | 'cssLinkSelector'
    | 'manualListText'
  >,
  limit = 25,
): Promise<DiscoveredCandidate[]> {
  const { candidates } = await runCustomSourceWithMeta(source, limit);
  return candidates;
}

export async function discoverCandidates(params: {
  sourceIds?: string[];
  customSources?: CustomSourceRecord[];
  manualInput?: string;
  limitPerSource?: number;
  targetTotalLeads?: number;
  excludeDomains?: string[];
  runSeed?: number;
  enforceAllBuiltinSources?: boolean;
  scopeContext?: DiscoveryScopeContext;
  aiMode?: AiEvaluationMode;
  modelPolicy?: Partial<ModelPolicyConfig>;
  fallbackApiKey?: string;
}): Promise<{
  candidates: DiscoveredCandidate[];
  errors: string[];
  sourceStats: DiscoverySourceStat[];
  excludedSkippedCount: number;
  mandatorySourcesCount: number;
}> {
  const aiMode: AiEvaluationMode = params.aiMode || 'lite_hybrid';
  const hasManualInput = Boolean(params.manualInput && params.manualInput.trim());
  const scopeId = params.scopeContext?.scopeId;
  const customScope = isCustomAudienceScope(params.scopeContext);
  const targeting = detectScopeTargetingMode(params.scopeContext);
  const { regionClusters } = inferDefaultRegion(params.scopeContext);
  const runSeed =
    typeof params.runSeed === 'number' && Number.isFinite(params.runSeed)
      ? Math.abs(Math.floor(params.runSeed))
      : Math.floor(Date.now() / 1000);

  // For person-only scopes, never run B2B agency/company-only built-in directories (Google Partners, Shopify, Clutch, MCA)
  const effectiveBuiltinSourceIds: string[] =
    hasManualInput || targeting.isPersonOnly
      ? []
      : params.enforceAllBuiltinSources
        ? [...ALL_BUILTIN_SOURCE_IDS]
        : (params.sourceIds || []).filter((id) =>
            BUILTIN_DISCOVERY_SOURCES.some((s) => s.id === id),
          );

  const targetTotalLeads = hasManualInput
    ? 500
    : Math.min(
        500,
        Math.max(1, Number(params.targetTotalLeads || params.limitPerSource || 100)),
      );

  const excludedSet = hasManualInput
    ? new Set<string>()
    : buildExcludedDomainSet(params.excludeDomains);

  const allCandidates: DiscoveredCandidate[] = [];
  const seenKeys = new Set<string>();
  const errors: string[] = [];
  const sourceStats: DiscoverySourceStat[] = [];
  let excludedSkippedCount = 0;

  const pushUnique = (list: DiscoveredCandidate[], respectExclusion = true) => {
    let added = 0;
    for (const item of list) {
      // Strictly reject generic articles, news portals, editorial blogs, and off-mode entries
      // (bare institutions on person-only scopes; non-entities on all scopes)
      if (respectExclusion && !filterCandidateForScope(item, params.scopeContext)) {
        continue;
      }
      const dedupeKey = buildCandidateDedupeKey(item, targeting.isPersonOnly);
      if (
        respectExclusion &&
        (excludedSet.has(dedupeKey) || (!targeting.isPersonOnly && excludedSet.has(item.domain)))
      ) {
        excludedSkippedCount++;
        continue;
      }
      if (!seenKeys.has(dedupeKey)) {
        seenKeys.add(dedupeKey);
        const personKey = targeting.isPersonOnly
          ? extractPrimaryNameSegment(item.companyName)
          : undefined;
        allCandidates.push({
          ...item,
          leadId: generateLeadId(item.domain, scopeId, personKey),
        });
        added++;
      }
    }
    return added;
  };

  // 1. Manual batch input (bypass excludeDomains so operator can explicitly audit pasted domains)
  if (hasManualInput && params.manualInput) {
    const manualList = parseManualDomainInput(params.manualInput);
    pushUnique(manualList, false);
    sourceStats.push({
      sourceId: 'manual_batch',
      sourceName: 'Manual Domain Batch',
      accessPattern: 'MANUAL_LIST',
      outcome: manualList.length > 0 ? 'WORKED' : 'FAILED',
      discoveredCount: manualList.length,
      errorReason:
        manualList.length > 0 ? '' : 'No valid non-directory domains found in manual input.',
    });
  }

  // 2. Built-in sources (all 14 mandatory on batch runs)
  const activeBuiltinDefs = effectiveBuiltinSourceIds
    .map((id) => BUILTIN_DISCOVERY_SOURCES.find((s) => s.id === id))
    .filter((d): d is (typeof BUILTIN_DISCOVERY_SOURCES)[number] => Boolean(d));

  const perSourceQuota =
    activeBuiltinDefs.length > 1
      ? Math.max(8, Math.ceil((targetTotalLeads * 1.2) / activeBuiltinDefs.length))
      : Math.min(targetTotalLeads, 35);

  const excludedSampleBase = Array.from(excludedSet).slice(-80);
  const directFoundBySource = new Map<string, DiscoveredCandidate[]>();
  const modelMetaBySource = new Map<string, DiscoverySourceStat['modelMeta']>();
  const errorBySource = new Map<string, string>();

  if (activeBuiltinDefs.length > 0) {
    // 2a. Direct registry/SSR crawlers run concurrently (0 AI tokens):
    //     - Google Partners Registry (JSON API -> HTML/JSON-LD/state/profile crawl)
    //     - Shopify Partner Directories (SSR HTML with India location check)
    const directDefs = activeBuiltinDefs.filter(
      (def) => def.accessPattern === 'JSON_API' || def.accessPattern === 'SSR_HTML',
    );
    await Promise.all(
      directDefs.map(async (def, idx) => {
        try {
          if (def.accessPattern === 'JSON_API') {
            const direct = await discoverGooglePartnersDirect({
              sourceId: def.id,
              sourceName: def.name,
              limit: perSourceQuota,
              excludedSet,
              runSeed: runSeed + idx,
            });
            directFoundBySource.set(def.id, direct);
          } else if (def.accessPattern === 'SSR_HTML') {
            const direct = await discoverShopifyDirectory({
              sourceId: def.id,
              sourceName: def.name,
              endpointUrl: def.endpointUrl,
              limit: Math.ceil(perSourceQuota / 2),
              excludedSet,
              runSeed: runSeed + idx,
            });
            directFoundBySource.set(def.id, direct);
          }
        } catch {
          directFoundBySource.set(def.id, []);
        }
      }),
    );

    // Register direct-crawled domains first so AI batches avoid duplicating them
    const addedPerSource = new Map<string, number>();
    for (const def of activeBuiltinDefs) {
      const directList = directFoundBySource.get(def.id) || [];
      const added = pushUnique(directList, true);
      addedPerSource.set(def.id, added);
    }

    // 2b. Group built-in sources needing leads into 3 cohesive batches (only 3 Gemini API calls total!)
    const batchGroups: Array<{ label: string; ids: string[] }> = [
      {
        label: 'Google Partners Registry & GoodFirms India',
        ids: [
          'google_partners_in_all',
          'google_partners_in',
          'goodfirms_seo_in',
          'goodfirms_design_in',
        ],
      },
      {
        label: 'Shopify India Partner Ecosystem',
        ids: [
          'shopify_in_store_building',
          'shopify_in_marketing',
          'shopify_in_custom_apps',
          'shopify_in_integrations',
          'shopify_in_migrations',
          'shopify_in_channel_expansion',
        ],
      },
      {
        label: 'HubSpot, Webflow, Salesforce & Zoho Partners India',
        ids: [
          'hubspot_partners_in',
          'webflow_partners_in',
          'salesforce_appexchange_in',
          'zoho_partners_in',
        ],
      },
      {
        label: 'Clutch, DesignRush, TheCompanyCheck & ZaubaCorp India',
        ids: [
          'clutch_agencies_in',
          'designrush_agencies_in',
          'thecompanycheck_in',
          'zaubacorp_mca_in',
        ],
      },
    ];

    const groupedIds = new Set(batchGroups.flatMap((g) => g.ids));
    const remainingIds = activeBuiltinDefs
      .map((d) => d.id)
      .filter((id) => !groupedIds.has(id));
    if (remainingIds.length > 0) {
      batchGroups.push({ label: 'Additional Built-In Partner Sources', ids: remainingIds });
    }

    const activeBatches = batchGroups
      .map((group) => {
        const entries: MultiSourceBatchEntry[] = [];
        for (const id of group.ids) {
          const def = activeBuiltinDefs.find((d) => d.id === id);
          if (!def) continue;
          const alreadyAdded = addedPerSource.get(def.id) || 0;
          const need = Math.max(0, perSourceQuota - alreadyAdded);
          if (need <= 0) continue;
          const idx = BUILTIN_DISCOVERY_SOURCES.findIndex((s) => s.id === def.id);
          entries.push({
            def,
            targetCount: need,
            cityFocus:
              INDIAN_METRO_CLUSTERS[(runSeed + Math.max(0, idx)) % INDIAN_METRO_CLUSTERS.length],
            specializationHint:
              GOOGLE_PARTNER_SPECIALIZATIONS[
                (runSeed + Math.max(0, idx)) % GOOGLE_PARTNER_SPECIALIZATIONS.length
              ],
          });
        }
        return { label: group.label, entries };
      })
      .filter((b) => b.entries.length > 0);

    // Execute batches sequentially (3 fast calls -> ~3-5s total, zero RPM bursts, progressive dedupe!)
    for (const batch of activeBatches) {
      const localExcluded = new Set<string>([...excludedSet, ...seenKeys]);
      const sampleAvoid = Array.from(localExcluded).slice(-90);
      try {
        if (batch.entries.length === 1) {
          const only = batch.entries[0];
          const single = await discoverGroundedSource({
            sourceId: only.def.id,
            sourceName: only.def.name,
            category: only.def.category,
            endpointUrl: only.def.endpointUrl,
            sourceCategory:
              only.def.accessPattern === 'JSON_API'
                ? 'GOOGLE_PARTNER_REGISTRY'
                : only.def.accessPattern,
            limit: only.targetCount,
            cityFocus: only.cityFocus,
            specializationHint: only.specializationHint,
            excludedSample: sampleAvoid,
            excludedSet: localExcluded,
            scopeContext: params.scopeContext,
            aiMode,
            modelPolicy: params.modelPolicy,
            fallbackApiKey: params.fallbackApiKey,
          });
          const added = pushUnique(single.candidates, true);
          addedPerSource.set(only.def.id, (addedPerSource.get(only.def.id) || 0) + added);
          modelMetaBySource.set(only.def.id, single.modelMeta);
        } else {
          const batchRes = await discoverMultiSourceBatch({
            entries: batch.entries,
            excludedSample: sampleAvoid,
            excludedSet: localExcluded,
            scopeContext: params.scopeContext,
            aiMode,
            modelPolicy: params.modelPolicy,
            fallbackApiKey: params.fallbackApiKey,
            batchLabel: batch.label,
          });
          for (const entry of batch.entries) {
            const list = batchRes.bySource.get(entry.def.id) || [];
            const added = pushUnique(list, true);
            addedPerSource.set(entry.def.id, (addedPerSource.get(entry.def.id) || 0) + added);
            if (batchRes.modelMeta) {
              modelMetaBySource.set(entry.def.id, batchRes.modelMeta);
            }
          }
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        for (const entry of batch.entries) {
          if ((addedPerSource.get(entry.def.id) || 0) === 0) {
            errorBySource.set(entry.def.id, reason);
            errors.push(`${entry.def.name}: ${reason}`);
          }
        }
      }
    }

    // Build initial sourceStats for all active built-in sources
    for (const def of activeBuiltinDefs) {
      const count = addedPerSource.get(def.id) || 0;
      const errReason = errorBySource.get(def.id) || '';
      sourceStats.push({
        sourceId: def.id,
        sourceName: def.name,
        accessPattern: def.accessPattern,
        outcome: count > 0 ? 'WORKED' : 'FAILED',
        discoveredCount: count,
        errorReason:
          count > 0
            ? ''
            : errReason
              ? errReason.slice(0, 500)
              : 'Connector completed with 0 net-new domains.',
        modelMeta: modelMetaBySource.get(def.id),
      });
    }
  }

  // 3. Custom sources (direct crawl + automatic Gemini Search-Grounded fallback when blocked/JS-rendered)
  const enabledCustomSources = (params.customSources || []).filter((c) => c.enabled);
  const perCustomQuota =
    enabledCustomSources.length > 0
      ? Math.min(45, Math.max(18, Math.ceil((targetTotalLeads * 1.15) / enabledCustomSources.length)))
      : 25;

  for (let cIdx = 0; cIdx < enabledCustomSources.length; cIdx++) {
    const custom = enabledCustomSources[cIdx];
    let addedCount = 0;
    let directError = '';
    let customModelMeta: DiscoverySourceStat['modelMeta'];
    let usedGroundedFallback = false;

    try {
      const found = await runCustomSource(custom, targetTotalLeads);
      addedCount = pushUnique(found, true);
    } catch (err) {
      directError = err instanceof Error ? err.message : String(err);
    }

    // If a web directory URL returned 403/timeout/JS-only HTML (or only institution links on a person-only scope),
    // automatically run Google Search-grounded discovery targeting that directory + scope audience!
    const shouldUseGroundedFallback =
      !hasManualInput &&
      custom.accessPattern !== 'MANUAL_LIST' &&
      Boolean(custom.endpointUrl) &&
      (params.scopeContext?.enableSearchGrounding ?? true) &&
      addedCount < Math.min(14, perCustomQuota) &&
      allCandidates.length < targetTotalLeads;

    if (shouldUseGroundedFallback) {
      try {
        const localExcluded = new Set<string>([...excludedSet, ...seenKeys]);
        const sampleAvoid = Array.from(localExcluded).slice(-80);
        const cityFocus = regionClusters[(runSeed + cIdx) % regionClusters.length];
        const grounded = await discoverCustomSourceGrounded({
          source: custom,
          scopeContext: params.scopeContext,
          limit: Math.max(18, perCustomQuota - addedCount),
          cityFocus,
          excludedSample: sampleAvoid,
          excludedSet: localExcluded,
          aiMode,
          modelPolicy: params.modelPolicy,
          fallbackApiKey: params.fallbackApiKey,
        });
        const groundedAdded = pushUnique(grounded.candidates, true);
        addedCount += groundedAdded;
        customModelMeta = grounded.modelMeta;
        if (groundedAdded > 0) usedGroundedFallback = true;
      } catch (gErr) {
        if (!directError) {
          directError = gErr instanceof Error ? gErr.message : String(gErr);
        }
      }
    }

    if (addedCount === 0 && directError) {
      errors.push(`${custom.name}: ${directError}`);
    }

    sourceStats.push({
      sourceId: custom.sourceId,
      sourceName: custom.name,
      accessPattern: usedGroundedFallback ? 'BROWSER_SPA_GROUNDED' : custom.accessPattern,
      outcome: addedCount > 0 ? 'WORKED' : 'FAILED',
      discoveredCount: addedCount,
      errorReason:
        addedCount > 0
          ? ''
          : (directError || 'Custom connector returned 0 net-new leads.').slice(0, 500),
      modelMeta: customModelMeta,
    });
  }

  // 4. Gap-Fill Rounds to reliably hit targetTotalLeads
  if (!hasManualInput && allCandidates.length < targetTotalLeads) {
    if (customScope || activeBuiltinDefs.length === 0 || targeting.isPersonOnly) {
      // Scope-Aware Grounded Web Discovery rounds driven directly by the scope's target audience
      const effectiveScopeContext: DiscoveryScopeContext = params.scopeContext || {
        scopeName: 'Custom Target Scope',
        description: enabledCustomSources.map((s) => `${s.name} (${s.endpointUrl})`).join('; '),
      };
      const maxScopeRounds = 3;
      let totalScopeAdded = 0;
      let scopeMeta: DiscoverySourceStat['modelMeta'];
      let scopeError = '';

      for (let round = 0; round < maxScopeRounds && allCandidates.length < targetTotalLeads; round++) {
        const remaining = targetTotalLeads - allCandidates.length;
        const combinedExcluded = new Set<string>([...excludedSet, ...seenKeys]);
        const sampleAvoid = Array.from(combinedExcluded).slice(-100);
        try {
          const scopeRes = await discoverScopeTargetCompanies({
            scopeContext: effectiveScopeContext,
            limit: Math.min(50, Math.max(25, remaining + 12)),
            roundIndex: round,
            runSeed,
            excludedSample: sampleAvoid,
            excludedSet: combinedExcluded,
            aiMode,
            modelPolicy: params.modelPolicy,
            fallbackApiKey: params.fallbackApiKey,
          });
          const added = pushUnique(scopeRes.candidates, true);
          totalScopeAdded += added;
          if (scopeRes.modelMeta) scopeMeta = scopeRes.modelMeta;
          if (added === 0 && round >= 1) break;
        } catch (err) {
          scopeError = err instanceof Error ? err.message : String(err);
          break;
        }
      }

      sourceStats.push({
        sourceId: 'scope_grounded_discovery',
        sourceName: targeting.isPersonOnly
          ? `AI People Discovery (${effectiveScopeContext.scopeName || 'Scope'})`
          : `AI Target Audience Search (${effectiveScopeContext.scopeName || 'Scope'})`,
        accessPattern: 'BROWSER_SPA_GROUNDED',
        outcome: totalScopeAdded > 0 ? 'WORKED' : 'FAILED',
        discoveredCount: totalScopeAdded,
        errorReason:
          totalScopeAdded > 0
            ? ''
            : (scopeError || 'Audience search returned 0 net-new leads.').slice(0, 500),
        modelMeta: scopeMeta,
      });
    } else if (activeBuiltinDefs.length > 0) {
      const maxFillRounds = 2;
      for (let round = 0; round < maxFillRounds && allCandidates.length < targetTotalLeads; round++) {
        const remaining = targetTotalLeads - allCandidates.length;
        const combinedExcluded = new Set<string>([...excludedSet, ...seenKeys]);
        const sampleAvoid = Array.from(combinedExcluded).slice(-100);

        const sortedByLowest = [...activeBuiltinDefs].sort((a, b) => {
          const ca = sourceStats.find((s) => s.sourceId === a.id)?.discoveredCount || 0;
          const cb = sourceStats.find((s) => s.sourceId === b.id)?.discoveredCount || 0;
          return ca - cb;
        });
        const fillDefs = sortedByLowest.slice(0, Math.min(5, sortedByLowest.length));
        const perFillTarget = Math.min(14, Math.max(6, Math.ceil((remaining + 10) / fillDefs.length)));

        const fillEntries: MultiSourceBatchEntry[] = fillDefs.map((def, i) => ({
          def,
          targetCount: perFillTarget,
          cityFocus:
            INDIAN_METRO_CLUSTERS[(runSeed + round * 3 + i + 4) % INDIAN_METRO_CLUSTERS.length],
          specializationHint:
            GOOGLE_PARTNER_SPECIALIZATIONS[
              (runSeed + round + i + 2) % GOOGLE_PARTNER_SPECIALIZATIONS.length
            ],
        }));

        try {
          const fillRes = await discoverMultiSourceBatch({
            entries: fillEntries,
            excludedSample: sampleAvoid,
            excludedSet: combinedExcluded,
            scopeContext: params.scopeContext,
            aiMode,
            modelPolicy: params.modelPolicy,
            fallbackApiKey: params.fallbackApiKey,
            batchLabel: `Fresh Gap-Fill Round ${round + 1}`,
          });

          for (const entry of fillEntries) {
            const list = fillRes.bySource.get(entry.def.id) || [];
            const added = pushUnique(list, true);
            if (added > 0) {
              const stat = sourceStats.find((s) => s.sourceId === entry.def.id);
              if (stat) {
                stat.discoveredCount += added;
                stat.outcome = 'WORKED';
                stat.errorReason = '';
                if (!stat.modelMeta && fillRes.modelMeta) {
                  stat.modelMeta = fillRes.modelMeta;
                }
              }
            }
          }
        } catch {
          break;
        }
      }
    }
  }

  // Trim cleanly to targetTotalLeads (e.g. exact 100-150 net-new leads per batch)
  const finalCandidates = hasManualInput
    ? allCandidates
    : allCandidates.slice(0, targetTotalLeads);

  // Order sourceStats to match BUILTIN_DISCOVERY_SOURCES order for clean UI display
  const sourceOrder = new Map(BUILTIN_DISCOVERY_SOURCES.map((s, i) => [s.id, i]));
  sourceStats.sort((a, b) => {
    const ia = sourceOrder.has(a.sourceId) ? sourceOrder.get(a.sourceId)! : 999;
    const ib = sourceOrder.has(b.sourceId) ? sourceOrder.get(b.sourceId)! : 999;
    return ia - ib;
  });

  return {
    candidates: finalCandidates,
    errors,
    sourceStats,
    excludedSkippedCount,
    mandatorySourcesCount: activeBuiltinDefs.length,
  };
}
