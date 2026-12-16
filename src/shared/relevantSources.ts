import { detectScopeTargetingMode, isCrossBorderFxScope } from './scopeMode.ts';
import { normalizeSourceUrlKey } from './scopeQuality.ts';
import type { CustomSourceRecord, HarvestScopeRecord } from './types.ts';

export interface RelevantCrossScopeMatch {
  source: CustomSourceRecord;
  originScopeId: string;
  originScopeName: string;
  score: number;
  matchedKeywords: string[];
}

export interface SelectRelevantCrossScopeResult {
  sources: CustomSourceRecord[];
  matches: RelevantCrossScopeMatch[];
}

const GENERIC_SOURCE_STOPWORDS = new Set<string>([
  'india',
  'indian',
  'global',
  'international',
  'world',
  'worldwide',
  'company',
  'companies',
  'business',
  'businesses',
  'enterprise',
  'enterprises',
  'firm',
  'firms',
  'agency',
  'agencies',
  'organization',
  'organizations',
  'organisation',
  'organisations',
  'list',
  'lists',
  'directory',
  'directories',
  'member',
  'members',
  'source',
  'sources',
  'website',
  'websites',
  'portal',
  'portals',
  'online',
  'digital',
  'service',
  'services',
  'solution',
  'solutions',
  'industry',
  'industries',
  'sector',
  'sectors',
  'market',
  'markets',
  'target',
  'targeting',
  'scope',
  'find',
  'discover',
  'discovery',
  'lead',
  'leads',
  'prospect',
  'prospects',
  'client',
  'clients',
  'customer',
  'customers',
  'brand',
  'brands',
  'public',
  'association',
  'associations',
  'chamber',
  'chambers',
  'institute',
  'institutes',
  'verified',
  'active',
  'working',
  'using',
  'with',
  'from',
  'that',
  'this',
  'their',
  'your',
  'more',
  'best',
  'top',
  'good',
  'high',
  'mid',
  'large',
  'small',
  'new',
  'other',
  'general',
  'based',
  'across',
  'serving',
  'focus',
  'exclude',
  'excluding',
  'prioritize',
  'require',
  'page',
  'pages',
  'contact',
  'contacts',
  'email',
  'emails',
  'http',
  'https',
  'www',
  'com',
  'org',
  'net',
  'edu',
  'gov',
  'html',
  'php',
  'aspx',
  'index',
  'home',
  'about',
  'partner',
  'partners',
  'network',
  'group',
  'council',
  'board',
  'center',
  'centre',
  'search',
  'profile',
  'profiles',
  'catalogue',
  'catalog',
  'outreach',
  'b2b',
  'b2c',
  'only',
  'and',
  'for',
  'the',
]);

const SHORT_DOMAIN_TOKENS = new Set<string>([
  'fx',
  'ai',
  'hr',
  'it',
  'ev',
  'd2c',
  'seo',
  'bpo',
  'kpo',
  'rbi',
  'erp',
  'crm',
  'bfsi',
  'saas',
  'fmcg',
  'nbfc',
  'sme',
  'smb',
  'api',
]);

function normalizeToken(raw: string): string {
  const lower = raw.toLowerCase().trim();
  if (!lower) return '';
  if (SHORT_DOMAIN_TOKENS.has(lower)) return lower;
  if (lower.length < 3) return '';
  if (lower.endsWith('ies') && lower.length > 5) {
    return `${lower.slice(0, -3)}y`;
  }
  if (lower.endsWith('s') && !lower.endsWith('ss') && lower.length > 4) {
    return lower.slice(0, -1);
  }
  return lower;
}

function extractDomainKeywords(text: string): Set<string> {
  const out = new Set<string>();
  const rawTokens = String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  for (const raw of rawTokens) {
    const norm = normalizeToken(raw);
    if (!norm) continue;
    if (/^\d+$/.test(norm)) continue;
    if (GENERIC_SOURCE_STOPWORDS.has(norm) || GENERIC_SOURCE_STOPWORDS.has(raw)) continue;
    out.add(norm);
  }
  return out;
}

function extractUrlTokens(endpointUrl?: string): Set<string> {
  const raw = (endpointUrl || '').trim();
  if (!raw) return new Set<string>();
  try {
    const parsed = new URL(raw.startsWith('http') ? raw : `https://${raw}`);
    const hostParts = parsed.hostname.replace(/^www\./i, '').split('.');
    // Drop TLD suffix (last element) and 'co' in .co.in/.co.uk
    const meaningfulHost = hostParts.filter(
      (part, idx) =>
        idx < hostParts.length - 1 && !['co', 'com', 'org', 'net', 'gov', 'edu'].includes(part),
    );
    return extractDomainKeywords(`${meaningfulHost.join(' ')} ${parsed.pathname}`);
  } catch {
    return extractDomainKeywords(raw);
  }
}

/**
 * Silently resolves relevant enabled custom sources saved in other scopes so backend discovery
 * can benefit from verified vertical directories without exposing cross-scope reuse controls in UI.
 *
 * Strictly enforces:
 * - Never includes sources already configured (enabled or disabled) in `targetScope`
 * - Never leaks B2B company directories into person-only scopes (or vice versa)
 * - Never leaks FX / PA-CB sources into non-FX scopes unless vertical keywords genuinely overlap
 * - Requires clear keyword alignment on source name/URL or origin scope domain
 */
export function selectRelevantCrossScopeSources(params: {
  targetScope: HarvestScopeRecord;
  allScopes: HarvestScopeRecord[];
  allCustomSources: CustomSourceRecord[];
  maxExtraSources?: number;
}): SelectRelevantCrossScopeResult {
  const { targetScope, allScopes, allCustomSources, maxExtraSources = 5 } = params;
  if (!targetScope || maxExtraSources <= 0) {
    return { sources: [], matches: [] };
  }

  const scopeById = new Map<string, HarvestScopeRecord>();
  for (const s of allScopes) {
    if (s?.scopeId) scopeById.set(s.scopeId, s);
  }

  // Own custom sources (both enabled and disabled) act as an explicit exclusion list
  const ownUrlKeys = new Set<string>();
  const ownNames = new Set<string>();
  for (const cs of allCustomSources) {
    if (cs.scopeId !== targetScope.scopeId) continue;
    const urlKey = normalizeSourceUrlKey(cs.endpointUrl || '');
    if (urlKey) ownUrlKeys.add(urlKey);
    const nameKey = cs.name.trim().toLowerCase();
    if (nameKey) ownNames.add(nameKey);
  }

  const targetMode = detectScopeTargetingMode(targetScope);
  const targetIsFx = isCrossBorderFxScope(targetScope);

  const targetFocusTokens = extractDomainKeywords(
    `${targetScope.name} ${targetScope.targetDomain} ${targetScope.entityLabel || ''} ${(targetScope.targetAudiences || []).join(' ')}`,
  );
  const targetContextTokens = extractDomainKeywords(
    `${targetScope.description} ${targetScope.evaluatorPromptContext || ''}`,
  );
  const targetAllTokens = new Set<string>([...targetFocusTokens, ...targetContextTokens]);

  if (targetAllTokens.size === 0 && !targetIsFx) {
    return { sources: [], matches: [] };
  }

  const seenExternalUrlKeys = new Set<string>();
  const seenExternalNames = new Set<string>();
  const scoredMatches: RelevantCrossScopeMatch[] = [];

  for (const cs of allCustomSources) {
    if (!cs.enabled || cs.scopeId === targetScope.scopeId) continue;
    if (cs.accessPattern === 'MANUAL_LIST' || !cs.endpointUrl?.trim()) continue;

    const urlKey = normalizeSourceUrlKey(cs.endpointUrl);
    const nameKey = cs.name.trim().toLowerCase();
    if (!urlKey || ownUrlKeys.has(urlKey) || (nameKey && ownNames.has(nameKey))) continue;
    if (seenExternalUrlKeys.has(urlKey) || (nameKey && seenExternalNames.has(nameKey))) continue;

    const originScope = scopeById.get(cs.scopeId);
    if (originScope) {
      const originMode = detectScopeTargetingMode(originScope);
      if (targetMode.isPersonOnly && !originMode.isPersonTargeted) {
        continue;
      }
      if (!targetMode.isPersonTargeted && originMode.isPersonOnly) {
        continue;
      }
    }

    const originIsFx = originScope ? isCrossBorderFxScope(originScope) : false;
    const sourceText = `${cs.name} ${cs.endpointUrl}`;
    const sourceTokens = new Set<string>([
      ...extractDomainKeywords(cs.name),
      ...extractUrlTokens(cs.endpointUrl),
    ]);
    const originFocusTokens = originScope
      ? extractDomainKeywords(`${originScope.name} ${originScope.targetDomain}`)
      : new Set<string>();
    const originAllTokens = originScope
      ? extractDomainKeywords(`${originScope.name} ${originScope.targetDomain} ${originScope.description}`)
      : new Set<string>();

    // Reject dedicated PA-CB / FX regulatory directories on non-FX scopes
    if (!targetIsFx && /\b(pa[- ]?cb|rbi|forex|fx|remittance)\b/i.test(sourceText)) {
      continue;
    }

    let score = 0;
    const matchedKeywords = new Set<string>();
    let directSourceMatches = 0;

    for (const tok of sourceTokens) {
      if (targetFocusTokens.has(tok)) {
        score += 3;
        directSourceMatches += 1;
        matchedKeywords.add(tok);
      } else if (targetAllTokens.has(tok)) {
        score += 2;
        directSourceMatches += 1;
        matchedKeywords.add(tok);
      }
    }

    for (const tok of originFocusTokens) {
      if (targetFocusTokens.has(tok)) {
        score += 2;
        matchedKeywords.add(tok);
      } else if (targetAllTokens.has(tok)) {
        score += 1;
        matchedKeywords.add(tok);
      }
    }

    // Secondary description overlap only adds minor tie-breaker if source or origin focus already matched
    if (matchedKeywords.size > 0) {
      for (const tok of originAllTokens) {
        if (targetFocusTokens.has(tok) && !matchedKeywords.has(tok)) {
          score += 1;
          matchedKeywords.add(tok);
        }
      }
    }

    if (targetIsFx && (originIsFx || /\b(fx|forex|remittance|export|pacb|cross[- ]?border)\b/i.test(sourceText))) {
      score += 3;
      matchedKeywords.add('cross-border-fx');
      directSourceMatches += 1;
    }

    // Require clear relevance threshold: either direct match in source name/URL with score >= 4,
    // or >= 2 meaningful matched keywords with score >= 4.
    const isRelevant = score >= 4 && (directSourceMatches >= 1 || matchedKeywords.size >= 2);
    if (!isRelevant) continue;

    seenExternalUrlKeys.add(urlKey);
    if (nameKey) seenExternalNames.add(nameKey);

    scoredMatches.push({
      source: {
        ...cs,
        scopeId: targetScope.scopeId,
      },
      originScopeId: cs.scopeId,
      originScopeName: originScope?.name || 'Other Scope',
      score,
      matchedKeywords: Array.from(matchedKeywords),
    });
  }

  scoredMatches.sort((a, b) => b.score - a.score);
  const top = scoredMatches.slice(0, maxExtraSources);

  return {
    sources: top.map((m) => m.source),
    matches: top,
  };
}
