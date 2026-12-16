import type { DiscoveryScopeContext, HarvestScopeRecord } from './types.ts';

export interface ScopeModeInput {
  scopeId?: string;
  templateKey?: string;
  name?: string;
  scopeName?: string;
  description?: string;
  targetDomain?: string;
  entityLabel?: string;
  defaultPurposeCode?: string;
  targetAudiences?: string[];
  evaluatorPromptContext?: string;
  icpSummaries?: string[];
}

export interface ScopeTargetingProfile {
  mode: 'person' | 'organization' | 'hybrid';
  isPersonTargeted: boolean;
  isPersonOnly: boolean;
  personCategories: string[];
  organizationCategories: string[];
  entitySingular: string;
  entityPlural: string;
}

const CROSS_BORDER_FX_RE =
  /\b(cross[- ]?border|pa[- ]?cb|forex|fx\s+savings|fx\s+roi|inbound\s+(?:fx|export|international)\s+payment|export\s+remittance|international\s+wire|rbi\s+purpose\s+code|e?firc|jpsl)\b/i;

const RBI_PURPOSE_CODE_RE = /^P\d{4}$/i;

const PERSON_AUDIENCE_RE =
  /\b(individuals?|people|persons?|b2c|founders?|cxos?|c-suite|ceos?|cfos?|ctos?|cmos?|coos?|directors?|leaders?|decision[- ]?makers?|buyers?|managers?|professionals?|consultants?|freelancers?|doctors?|physicians?|surgeons?|dentists?|clinicians?|nurses?|therapists?|lawyers?|attorneys?|advocates?|architects?|engineers?|developers?|designers?|researchers?|scientists?|professors?|faculty|academics?|teachers?|educators?|students?|creators?|influencers?|authors?|journalists?|analysts?|specialists?|practitioners?|coaches?|trainers?|investors?|angels?|advisors?|brokers?|agents?|homeowners?|consumers?|patients?|executives?|heads?\s+of|vice\s+presidents?|\bvps?\b|principals?|partners?)\b/i;

const ORG_AUDIENCE_RE =
  /\b(business(?:es)?|b2b\s+compan(?:y|ies)|enterprises?|corporates?|smbs?|mid[- ]?market|startups?|scaleups?|agenc(?:y|ies)|consultanc(?:y|ies)|d2c|e-?commerce\s+brands?|brands?|manufacturers?|exporters?|associations?|chambers?|institutions?|universit(?:y|ies)|colleges?|hospitals?|clinics?|healthcare\s+providers?|non-?profits?|ngos?|firms?|organizations?|organisations?|companies|vendors?|studios?|labs?|family\s+offices?)\b/i;

const PERSON_ENTITY_LABEL_RE =
  /\b(individual|person|people|contact|professional|consultant|freelancer|founder|executive|cxo|leader|decision[- ]?maker|buyer|manager|doctor|physician|researcher|scientist|professor|faculty|creator|influencer|analyst|specialist|practitioner|advisor|investor|author|engineer|designer|lawyer|architect)\b/i;

const ORG_ENTITY_LABEL_RE =
  /\b(company|organization|organisation|agency|firm|enterprise|business|startup|brand|exporter|vendor|institution|hospital|clinic|university|college|association|ngo)\b/i;

const PERSON_PROMPT_RE =
  /\b(find\s+(?:real\s+)?(?:people|individuals|persons|doctors|researchers|professors|consultants|freelancers|founders|creators|influencers|analysts|specialists|professionals|decision[- ]?makers|executives|leaders|buyers)|target\s+(?:people|individuals|persons|doctors|researchers|professors|consultants|freelancers|creators|influencers|professionals)|identify\s+(?:people|individuals|persons|experts|specialists|doctors|researchers|consultants|founders)|only\s+(?:people|individuals|persons)|person[- ]?level\s+leads|individual\s+(?:leads|prospects|buyers|professionals|consultants|creators|investors))\b/i;

const ORG_PROMPT_RE =
  /\b(find\s+(?:b2b\s+)?(?:companies|organizations|organisations|agencies|firms|enterprises|startups|businesses|brands|manufacturers|exporters|hospitals|institutions|clinics)|target\s+(?:companies|organizations|agencies|firms|businesses|enterprises|startups|institutions)|b2b\s+(?:companies|agencies|enterprises|organizations))\b/i;

const INSTITUTION_KEYWORD_RE =
  /\b(pvt\.?\s*ltd\.?|private\s+limited|public\s+limited|limited|ltd\.?|llp|inc\.?|incorporated|corp\.?|corporation|llc|gmbh|plc|university|universities|institute|institution|college|school|academy|hospital|hospitals|clinic|clinics|medical\s+cent(?:er|re)|health\s*care|foundation|trust|association|chamber|federation|council|society|board|ministry|department|dept\.?|cent(?:er|re)\s+for|laboratory|laboratories|research\s+cent(?:er|re)|research\s+institute|bank|group|holdings|ventures|agency|agencies|studios?|solutions|technologies|systems|services|consultancy|consulting|enterprises|industries|global|international|network|portal|directory|ngo|organization|organisation|company|companies|firm|firms|corporation|enterprises|associates|partners\s+llp|holdings|pharma|diagnostics|biotech|infotech|softech|digital\s+media)\b/i;

const PERSON_HONORIFIC_RE = /^(?:dr|prof|professor|mr|ms|mrs|mx|ca|adv|er|shri|smt)\.?\s+/i;

const GENERIC_NON_PERSON_TITLES_RE =
  /^(?:home|about|about\s+us|contact|contact\s+us|team|our\s+team|leadership|management|faculty|staff|doctors|directory|official\s+website|welcome|index|portal|info|support|sales|admin|hello|careers|blog|news|press|services|products)$/i;

const MEDIA_PUBLISHER_SCOPE_RE =
  /\b(news\s+publishers?|media\s+compan(?:y|ies)|newspapers?|publishing\s+houses?|magazines?|journalism|press\s+outlets?|editorial\s+publications?|broadcast\s+media)\b/i;

const GENERIC_ANCHOR_OR_NAV_TITLE_RE =
  /^(?:home|home\s+page|homepage|about|about\s+us|contact|contact\s+us|contact\s+sales|read\s+more|learn\s+more|click\s+here|view\s+all|see\s+all|see\s+more|show\s+more|know\s+more|explore\s+more|get\s+started|sign\s+up|sign\s+in|log\s*in|login|register|subscribe|download|downloads|download\s+app|download\s+pdf|download\s+brochure|view\s+brochure|privacy|privacy\s+policy|terms|terms\s+of\s+(?:use|service)|cookie\s+policy|disclaimer|sitemap|careers|jobs|blog|news|press|articles?|faq|faqs|help|support|documentation|docs|pricing|features|solutions|products|services|next|previous|back|share|tweet|facebook|linkedin|twitter|instagram|youtube|whatsapp|visit\s+website|official\s+website|official\s+site|company\s+website|visit\s+site|visit\s+page|view\s+website|view\s+site|view\s+profile|company\s+profile|open\s+link|external\s+link|website|web\s+site|web\s+page|webpage|link|url|more\s+info|more\s+information|view\s+details|see\s+details|details|view\s+more|read\s+article|read\s+full|read\s+post|full\s+story|apply\s+now|book\s+a\s+demo|book\s+demo|request\s+demo|schedule\s+demo|get\s+a\s+quote|get\s+quote|free\s+trial|start\s+free\s+trial|google\s+play|app\s+store|get\s+it\s+on\s+google\s+play|download\s+on\s+the\s+app\s+store|ios\s+app|android\s+app|follow\s+us|connect\s+with\s+us|join\s+us|watch\s+video|watch\s+now|listen\s+now|play\s+video|here|this\s+link|source|reference|citation|skip\s+to\s+content|menu|search|close|events?|reports?|publications?|resources?|gallery|videos?|media|awards?|summit|conference|webinars?|newsletter|members?|partners?|sponsors?|overview|initiatives?|committees?|circulars?|notifications?|announcements?|archive|archives)$/i;

const CTA_PREFIX_LINK_LABEL_RE =
  /^(?:visit\s+(?:our|the|company|official)?\s*(?:website|site|page)|go\s+to\s+|click\s+(?:here|to)\s+|powered\s+by\s+|built\s+with\s+|made\s+with\s+|designed\s+by\s+|hosted\s+by\s+|check\s+out\s+|open\s+in\s+new\s+tab)/i;

const RAW_URL_OR_SCHEME_RE = /^(?:https?:\/\/|ftp:\/\/|mailto:|tel:|sms:|javascript:|data:|www\.)/i;
const CONTAINS_URL_SCHEME_RE = /(?:https?:\/\/|ftp:\/\/|mailto:|javascript:)/i;
const BARE_DOMAIN_OR_PATH_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.(?:com|in|co|org|net|io|ai|gov|edu|uk|us|au|sg|ae|de|fr|ca|dev|app|tech|info|biz|me|tv|xyz|site|online|store|agency|digital|cloud|finance|health|media|news|page|link|ly|gg|cc|vc|sh|so)(?:\/[^\s]*)?(?:\?[^\s]*)?(?:#[^\s]*)?$/i;
const ASSET_OR_DOC_FILENAME_RE =
  /\.(?:pdf|docx?|xlsx?|pptx?|zip|rar|tar|gz|jpe?g|png|gif|svg|webp|ico|css|js|xml|json|mp4|mp3|html?|php|aspx?|jsp)$/i;

const ARTICLE_HEADLINE_OPENER_RE =
  /^(?:how\s+to\b|what\s+is\b|what\s+are\b|why\s+(?:do|does|is|are|should|you|businesses|india|companies)\b|when\s+to\b|where\s+to\b|guide\s+to\b|a\s+guide\s+to\b|complete\s+guide\b|ultimate\s+guide\b|beginner'?s?\s+guide\b|step[- ]by[- ]step\b|everything\s+you\s+need\s+to\s+know\b|explained\s*:|understanding\s+|all\s+about\s+|top\s+\d+\b|\d+\s+(?:best|top|ways|tips|reasons|things|steps|apps|platforms|companies|bill\s+pay)\b|best\s+\d+\b|best\s+(?:apps?|ways?|platforms?|tools?|sites?)\s+(?:to|for)\b|list\s+of\b|benefits\s+of\b|advantages\s+of\b|features\s+of\b|types\s+of\b|steps\s+to\b|check\s+how\s+to\b|here'?s?\s+(?:how|why|what)\b)/i;

const ARTICLE_EDITORIAL_MARKER_RE =
  /\b(?:news\s+update|breaking\s+news|latest\s+news|live\s+updates|press\s+release|blog\s+post|editorial|opinion\s+piece|full\s+list\s+of|step[- ]by[- ]step\s+guide|complete\s+guide|how\s+to\s+pay|explained\s+in\s+detail|industry\s+report|annual\s+report|market\s+report|white\s*paper|case\s+study|fintech\s+festival|annual\s+summit|annual\s+conference|\d{1,2}(?:st|nd|rd|th)?\s+(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+20\d{2}|updated\s+(?:in\s+)?20\d{2}|in\s+20\d{2}\s*[-:|])\b/i;

const NEWS_VERB_SENTENCE_RE =
  /\b(?:announces|launches|introduces|expands|unveils|reports|raises|surges|crosses|allows|enables|mandates|directs|warns|says|explains|reveals|buys|acquires|debuts|invests|signs|wins|plans\s+to|set\s+to|expected\s+to|here\s+is\s+how|you\s+can\s+now)\b/i;

/**
 * Cleans stray arrows, bullets, quotes, and excessive whitespace from an extracted company or person name.
 */
export function sanitizeExtractedEntityName(rawName: string): string {
  return String(rawName || '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s•·\-–—*>»›"'`]+/, '')
    .replace(/[\s→↗»›>•·"'`]+$/, '')
    .trim();
}

/**
 * Returns true if the extracted name is actually a raw URL, bare domain/path string,
 * document filename, pure symbol/number token, or generic CTA/navigation link label
 * (e.g. "https://foo.com", "www.foo.in", "foo.com/about", "Visit Website", "Official Site").
 */
export function looksLikeUrlOrLinkLabel(rawName: string): boolean {
  const clean = sanitizeExtractedEntityName(rawName);
  if (!clean) return false;
  if (clean.length < 2) return true;

  // Must contain at least one alphabetic character (rejects "123", "→", "...", "4.9/5")
  if (!/[A-Za-z]/.test(clean)) return true;

  // Raw URLs, schemes, paths, or bare domain strings used as entity names
  if (RAW_URL_OR_SCHEME_RE.test(clean) || CONTAINS_URL_SCHEME_RE.test(clean)) return true;
  if (clean.startsWith('/') || clean.startsWith('#') || clean.startsWith('?')) return true;
  if (ASSET_OR_DOC_FILENAME_RE.test(clean)) return true;

  // A bare domain or domain/path string (e.g. "acme.in", "sub.acme.com/contact") with no spaces
  if (!clean.includes(' ') && BARE_DOMAIN_OR_PATH_RE.test(clean)) {
    return true;
  }
  // Even with trailing punctuation or path fragments like "acme.com / products"
  if (/\b[a-z0-9-]+\.[a-z]{2,}\/[^\s]+/i.test(clean)) {
    return true;
  }

  // Generic CTA / navigation link labels
  if (GENERIC_ANCHOR_OR_NAV_TITLE_RE.test(clean)) return true;
  if (CTA_PREFIX_LINK_LABEL_RE.test(clean)) return true;

  return false;
}

/**
 * Returns true ONLY if the scope explicitly targets news/media/publishing companies.
 * Used as an escape hatch so normal scopes strictly block news & editorial domains.
 */
export function scopeExplicitlyTargetsMediaPublishers(
  scope?: ScopeModeInput | HarvestScopeRecord | DiscoveryScopeContext | null,
): boolean {
  if (!scope) return false;
  const name =
    ('name' in scope ? scope.name : undefined) ||
    ('scopeName' in scope ? scope.scopeName : undefined) ||
    '';
  const text = `${name} ${scope.targetDomain || ''} ${scope.description || ''} ${scope.evaluatorPromptContext || ''} ${(scope.targetAudiences || []).join(' ')}`;
  return MEDIA_PUBLISHER_SCOPE_RE.test(text);
}

/**
 * Returns true if a candidate title/name is clearly a raw URL/link label, generic article headline,
 * how-to guide, listicle, news story, question, or UI navigation link rather than
 * a real company name or individual person's name.
 */
export function looksLikeArticleOrGenericTitle(rawName: string): boolean {
  const clean = sanitizeExtractedEntityName(rawName);
  if (!clean) return false;
  if (looksLikeUrlOrLinkLabel(clean)) return true;

  // Company names and individual names do not end with a question mark
  if (clean.endsWith('?')) return true;

  if (ARTICLE_HEADLINE_OPENER_RE.test(clean)) return true;
  if (ARTICLE_EDITORIAL_MARKER_RE.test(clean)) return true;

  // Strip optional " | SiteName" or " - SiteName" suffix to inspect headline body
  const head = clean.split(/\s+\|\s+|\s+[—–]\s+/)[0]?.trim() || clean;
  if (ARTICLE_HEADLINE_OPENER_RE.test(head)) return true;

  const words = head.split(/\s+/).filter(Boolean);
  // News/article sentences (e.g. "RBI announces new Bharat Bill Pay guidelines for utilities")
  if (words.length >= 5 && NEWS_VERB_SENTENCE_RE.test(head)) {
    return true;
  }

  // Long sentence-like strings (9+ words) with common prose glue words are headlines, not entity names
  if (words.length >= 9) {
    const proseGlueCount = words.filter((w) =>
      /^(?:how|what|why|when|where|your|you|can|will|with|for|that|this|from|into|about|online|using|easily|now|here|their|these|those)$/i.test(
        w.replace(/[^a-z]/gi, ''),
      ),
    ).length;
    if (proseGlueCount >= 2 || words.length >= 12) {
      return true;
    }
  }

  return false;
}

/**
 * Returns true ONLY when the scope is genuinely a Cross-Border FX / PA-CB / Export Payments scope.
 * Unrelated scopes (research firms, B2B/B2C outreach, individual leads, healthcare, SaaS, etc.)
 * return false so Cross-Border FX ROI Simulators and JPSL FX savings math never appear for them.
 */
export function isCrossBorderFxScope(
  scope?: ScopeModeInput | HarvestScopeRecord | DiscoveryScopeContext | null,
): boolean {
  if (!scope) return false;
  const scopeId = (scope.scopeId || '').trim().toLowerCase();
  const templateKey = (scope.templateKey || '').trim().toLowerCase();
  if (scopeId === 'scope_jpsl_crossborder' || templateKey === 'jpsl_crossborder') {
    return true;
  }

  const defaultPurpose = (
    'defaultPurposeCode' in scope ? scope.defaultPurposeCode || '' : ''
  ).trim();
  const name = (
    ('name' in scope ? scope.name : undefined) ||
    ('scopeName' in scope ? scope.scopeName : undefined) ||
    ''
  ).trim();
  const text = `${name} ${scope.targetDomain || ''} ${scope.description || ''} ${scope.evaluatorPromptContext || ''}`;

  if (CROSS_BORDER_FX_RE.test(text)) {
    return true;
  }
  if (RBI_PURPOSE_CODE_RE.test(defaultPurpose) && /\b(export|remittance|forex|fx|payment|usd|eur|gbp)\b/i.test(text)) {
    return true;
  }
  return false;
}

/**
 * Classifies an audience label as person-focused vs organization-focused.
 * Labels like "Founders & CXOs", "Marketing & Growth Leaders", "Individuals (General / B2C)",
 * "Independent Professionals & Consultants", "Doctors", "Researchers" are person-focused.
 */
export function classifyAudienceLabel(label: string): 'person' | 'organization' | 'ambiguous' {
  const clean = (label || '').trim();
  if (!clean) return 'ambiguous';

  // Explicit check for compound person categories that also contain org words (e.g. "Procurement & Vendor Managers", "Strategy, Insights & Research Buyers")
  if (
    /\b(individuals?|people|persons?|founders?|cxos?|leaders?|buyers?|managers?|professionals?|consultants?|freelancers?|decision[- ]?makers?|executives?|doctors?|researchers?|professors?|creators?|influencers?|specialists?|practitioners?|analysts?|advisors?|coaches?|engineers?|developers?|designers?|lawyers?|architects?|students?|teachers?|educators?|patients?|consumers?|homeowners?)\b/i.test(
      clean,
    )
  ) {
    // Unless it explicitly says "Businesses (B2B Companies)" or "Agencies & Consultancies" or "Healthcare Providers & Clinics"
    if (
      /\b(businesses|b2b\s+companies|enterprises|corporates|startups|agencies|consultancies|institutions|hospitals|clinics|associations|chambers|non-profits|ngos|manufacturers|exporters)\b/i.test(
        clean,
      ) &&
      !/\b(individuals?|founders?|cxos?|leaders?|buyers?|managers?|professionals?|consultants?|freelancers?|doctors?|researchers?|professors?)\b/i.test(
        clean,
      )
    ) {
      return 'organization';
    }
    return 'person';
  }

  if (ORG_AUDIENCE_RE.test(clean)) {
    return 'organization';
  }
  if (PERSON_AUDIENCE_RE.test(clean)) {
    return 'person';
  }
  return 'ambiguous';
}

function extractInlinePersonCategoriesFromText(text: string): string[] {
  const matches = new Set<string>();
  const catalogPatterns: Array<[RegExp, string]> = [
    [/\b(doctors?|physicians?|surgeons?|clinicians?|cardiologists?|dermatologists?|oncologists?|dentists?)\b/i, 'Doctors & Clinicians'],
    [/\b(researchers?|scientists?|principal\s+investigators?|r&d\s+leads?)\b/i, 'Researchers & Scientists'],
    [/\b(professors?|faculty|academics?|lecturers?|deans?)\b/i, 'Professors & Academic Faculty'],
    [/\b(founders?|co-?founders?|cxos?|ceos?|cfos?|ctos?|c-suite|executives?)\b/i, 'Founders & CXOs'],
    [/\b(marketing\s+(?:and|&)\s+growth\s+leaders?|cmos?|brand\s+managers?|growth\s+heads?)\b/i, 'Marketing & Growth Leaders'],
    [/\b(strategy|insights|market\s+research\s+buyers?|research\s+buyers?)\b/i, 'Strategy, Insights & Research Buyers'],
    [/\b(procurement|vendor\s+managers?|sourcing\s+heads?)\b/i, 'Procurement & Vendor Managers'],
    [/\b(consultants?|freelancers?|independent\s+professionals?|solopreneurs?|advisors?)\b/i, 'Independent Professionals & Consultants'],
    [/\b(creators?|influencers?|youtubers?|podcasters?|authors?|journalists?|writers?)\b/i, 'Creators & Influencers'],
    [/\b(lawyers?|advocates?|attorneys?|chartered\s+accountants?|architects?)\b/i, 'Licensed Independent Practitioners'],
    [/\b(investors?|angel\s+investors?|hnIs?|ultra[- ]?hni|wealth\s+clients?)\b/i, 'Individual Investors & HNIs'],
    [/\b(individuals?|b2c|consumers?|retail\s+buyers?|homeowners?)\b/i, 'Individuals (General / B2C)'],
  ];

  for (const [regex, label] of catalogPatterns) {
    if (regex.test(text)) {
      matches.add(label);
    }
  }
  return Array.from(matches);
}

/**
 * Determines whether a scope targets individual PEOPLE (only), ORGANIZATIONS, or HYBRID,
 * and returns the exact allowed person categories so harvesting & evaluation stay strictly on-target.
 */
export function detectScopeTargetingMode(
  scope?: ScopeModeInput | HarvestScopeRecord | DiscoveryScopeContext | null,
): ScopeTargetingProfile {
  if (!scope) {
    return {
      mode: 'organization',
      isPersonTargeted: false,
      isPersonOnly: false,
      personCategories: [],
      organizationCategories: [],
      entitySingular: 'Company',
      entityPlural: 'Companies',
    };
  }

  // Default cross-border FX scope is always organization-targeted
  if (
    scope.scopeId === 'scope_jpsl_crossborder' ||
    scope.templateKey === 'jpsl_crossborder'
  ) {
    return {
      mode: 'organization',
      isPersonTargeted: false,
      isPersonOnly: false,
      personCategories: [],
      organizationCategories: ['Agencies & Consultancies', 'Businesses (B2B Companies)'],
      entitySingular: scope.entityLabel?.trim() || 'Exporter Agency',
      entityPlural: 'Companies',
    };
  }

  const audiences = Array.isArray(scope.targetAudiences)
    ? scope.targetAudiences.map((a) => String(a || '').trim()).filter(Boolean)
    : [];

  const personCategories: string[] = [];
  const organizationCategories: string[] = [];

  for (const aud of audiences) {
    const cls = classifyAudienceLabel(aud);
    if (cls === 'person') {
      personCategories.push(aud);
    } else if (cls === 'organization') {
      organizationCategories.push(aud);
    }
  }

  const entityLabelRaw = (scope.entityLabel || '').trim();
  const entityIsPerson = Boolean(entityLabelRaw && PERSON_ENTITY_LABEL_RE.test(entityLabelRaw));
  const entityIsOrg = Boolean(
    entityLabelRaw && ORG_ENTITY_LABEL_RE.test(entityLabelRaw) && !entityIsPerson,
  );

  const scopeName =
    ('name' in scope ? scope.name : undefined) ||
    ('scopeName' in scope ? scope.scopeName : undefined) ||
    '';
  const combinedText = `${scopeName} ${scope.description || ''} ${scope.targetDomain || ''} ${scope.evaluatorPromptContext || ''}`;
  const promptTargetsPeople = PERSON_PROMPT_RE.test(combinedText);
  const promptTargetsOrgs = ORG_PROMPT_RE.test(combinedText);

  let mode: 'person' | 'organization' | 'hybrid' = 'organization';

  if (personCategories.length > 0 && organizationCategories.length === 0) {
    mode = 'person';
  } else if (personCategories.length > 0 && organizationCategories.length > 0) {
    // If entityLabel explicitly says Individual/Person and the user picked mostly people, treat as hybrid unless prompt explicitly says "only people"
    mode = /\bonly\s+(?:people|individuals|persons)\b/i.test(combinedText) ? 'person' : 'hybrid';
  } else if (organizationCategories.length === 0 && (entityIsPerson || (promptTargetsPeople && !promptTargetsOrgs))) {
    mode = 'person';
  } else if (organizationCategories.length > 0 && entityIsPerson) {
    mode = 'hybrid';
  } else {
    mode = 'organization';
  }

  // If person-mode was inferred from entityLabel or prompt without explicit person audience chips, extract categories from text/ICPs
  if ((mode === 'person' || mode === 'hybrid') && personCategories.length === 0) {
    const icpSummaryText =
      'icpSummaries' in scope && Array.isArray(scope.icpSummaries)
        ? scope.icpSummaries.join(' ')
        : '';
    const inferred = extractInlinePersonCategoriesFromText(
      `${entityLabelRaw} ${combinedText} ${icpSummaryText}`,
    );
    if (inferred.length > 0) {
      personCategories.push(...inferred);
    } else if (entityIsPerson && entityLabelRaw) {
      personCategories.push(entityLabelRaw);
    } else {
      personCategories.push('Individuals');
    }
  }

  const isPersonOnly = mode === 'person';
  const isPersonTargeted = mode === 'person' || mode === 'hybrid';
  const entitySingular = isPersonOnly
    ? entityIsPerson
      ? entityLabelRaw
      : 'Person'
    : entityLabelRaw || 'Company';
  const entityPlural = isPersonOnly ? 'People' : 'Companies';

  return {
    mode,
    isPersonTargeted,
    isPersonOnly,
    personCategories: Array.from(new Set(personCategories)),
    organizationCategories: Array.from(new Set(organizationCategories)),
    entitySingular,
    entityPlural,
  };
}

/**
 * Extracts the leading candidate name before role/affiliation separators like " — ", " - ", " | ", " (".
 */
export function extractPrimaryNameSegment(rawName: string): string {
  const clean = (rawName || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const split = clean.split(/\s+[—–-]\s+|\s*\|\s*|\s*\(/)[0]?.trim() || clean;
  // Also handle "Dr. Priya Nair, Cardiologist" -> "Dr. Priya Nair"
  const commaParts = split.split(',');
  return (commaParts[0] || split).trim();
}

/**
 * Returns true if the candidate display name looks like a bare institution / company / organization name
 * rather than an actual named individual person.
 * Used to strictly prevent institutions (e.g., "AIIMS Delhi", "IIT Bombay", "Apollo Hospitals",
 * "Acme Technologies Pvt Ltd") from leaking into person-only lead lists.
 */
export function looksLikeBareInstitutionName(rawName: string): boolean {
  const clean = (rawName || '').replace(/\s+/g, ' ').trim();
  if (!clean || clean.length < 3) return true;
  if (GENERIC_NON_PERSON_TITLES_RE.test(clean)) return true;

  const primary = extractPrimaryNameSegment(clean);
  if (!primary || primary.length < 3) return true;
  if (GENERIC_NON_PERSON_TITLES_RE.test(primary)) return true;

  // If the primary name segment itself contains institutional/company keywords, it's an institution, not a person
  if (INSTITUTION_KEYWORD_RE.test(primary)) {
    return true;
  }

  // Strip common personal honorifics ("Dr. ", "Prof. ", etc.)
  const hasHonorific = PERSON_HONORIFIC_RE.test(primary);
  const withoutHonorific = primary.replace(PERSON_HONORIFIC_RE, '').trim();
  const words = withoutHonorific.split(/\s+/).filter(Boolean);

  // A real person name should have 2 to 4 alphabetic name tokens (or 1+ after an explicit honorific like "Dr. Sharma")
  if (hasHonorific && words.length >= 1 && words.length <= 4) {
    const allNameLike = words.every((w) => /^[A-Za-z][A-Za-z'.-]{0,28}$/.test(w));
    return !allNameLike;
  }

  // Acronyms or domain-like tokens (e.g., "AIIMS", "IIT Delhi", "TCS", "WHO", "NASSCOM")
  if (words.some((w) => /^[A-Z]{3,}$/.test(w))) {
    return true;
  }

  // Single-word names without honorific are almost always brand/domain slugs (e.g. "Apollo", "Kantar", "Zoho")
  if (words.length < 2 || words.length > 5) {
    return true;
  }

  // Digits or symbols (&, /, @, .com) in primary name segment indicate an organization or URL
  if (/[0-9&/@]|(?:\.[a-z]{2,})$/i.test(withoutHonorific)) {
    return true;
  }

  // Every token in a human name should be clean alphabetic characters (allowing initials like "K." or hyphenated names)
  const validNameTokens = words.every((w) => /^[A-Za-z][A-Za-z'.-]{0,28}$/.test(w));
  if (!validNameTokens) {
    return true;
  }

  return false;
}

/**
 * Checks whether a person's role/category text aligns with the requested person categories
 * for a person-targeted scope. Returns the normalized matched category/title, or null if off-target.
 */
export function matchPersonRoleToCategories(
  rawRoleOrTitle: string,
  personCategories: string[],
  isPersonOnly: boolean,
): string | null {
  const title = (rawRoleOrTitle || '').replace(/\s+/g, ' ').trim();
  if (!title) return null;

  const lowerTitle = title.toLowerCase();

  // If the scope explicitly targets general B2C individuals, any legitimate non-junk person role/category is acceptable
  const allowsGeneralIndividuals = personCategories.some((c) =>
    /\b(individuals?\s*\(general|general\s*\/?\s*b2c|individuals?|people|consumers?)\b/i.test(c),
  );

  // Build synonym keywords from each configured person category
  const categorySynonyms: Array<[RegExp, RegExp]> = [
    [/founder|cxo|c-suite|executive/i, /\b(founder|co-?founder|ceo|cfo|coo|cto|cmo|cro|cxo|chief\s+\w+\s+officer|managing\s+director|president|owner|partner|director)\b/i],
    [/marketing|growth/i, /\b(marketing|growth|brand|demand|digital|performance|content|communications|cmo|seo|social\s+media|revenue)\b/i],
    [/strategy|insights|research\s+buyer|research/i, /\b(strategy|insights|research|analytics|intelligence|consumer\s+insights|market\s+research|planning|scientist|analyst|professor|faculty|investigator)\b/i],
    [/procurement|vendor/i, /\b(procurement|vendor|sourcing|purchasing|supply\s+chain|category\s+manager|operations|buyer)\b/i],
    [/consultant|freelancer|independent\s+professional/i, /\b(consultant|freelancer|independent|advisor|coach|mentor|specialist|practitioner|solopreneur|principal|trainer)\b/i],
    [/doctor|physician|clinician|healthcare/i, /\b(doctor|dr\.|physician|surgeon|cardiologist|dermatologist|oncologist|pediatrician|dentist|clinician|medical|psychiatrist|specialist|md|mbbs)\b/i],
    [/professor|faculty|academic|educator|teacher/i, /\b(professor|prof\.|faculty|lecturer|dean|academic|educator|teacher|fellow|scholar|chair)\b/i],
    [/creator|influencer|author|journalist/i, /\b(creator|influencer|youtuber|podcaster|author|journalist|writer|editor|blogger|speaker)\b/i],
    [/investor|angel|vc|pe/i, /\b(investor|angel|partner|principal|venture|equity|fund\s+manager|analyst|advisor)\b/i],
  ];

  for (const cat of personCategories) {
    const cleanCat = cat.trim();
    if (!cleanCat) continue;

    // 1. Direct token overlap (words >= 4 chars)
    const tokens = cleanCat
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 4 && !['with', 'from', 'general', 'other', 'category'].includes(t));
    if (tokens.some((tok) => lowerTitle.includes(tok))) {
      return title.slice(0, 90);
    }

    // 2. Domain synonym match
    for (const [catRe, titleRe] of categorySynonyms) {
      if (catRe.test(cleanCat) && titleRe.test(title)) {
        return title.slice(0, 90);
      }
    }
  }

  if (allowsGeneralIndividuals && isPersonOnly) {
    // Reject obvious non-person generic web labels
    if (/^(?:admin|support|helpdesk|info|sales|contact|team|website)$/i.test(lowerTitle)) {
      return null;
    }
    return title.slice(0, 90);
  }

  return null;
}
