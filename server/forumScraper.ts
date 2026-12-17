import * as cheerio from 'cheerio';
import {
  extractPrimaryNameSegment,
  looksLikeBareInstitutionName,
} from '../src/shared/scopeMode.ts';
import {
  extractEmails,
  extractGoogleBusinessUrls,
  extractLegalMentions,
  extractLinkedInHandle,
  extractLinkedInUrls,
  extractPhones,
  extractStatutoryIdentifiers,
  extractTurnoverMentions,
  isPersonalLinkedInUrl,
  normalizeLinkedInUrl,
} from './crawler.ts';
import { normalizeDomain } from './domain.ts';
import {
  cleanEmailCandidate,
  FREE_WEBMAIL_DOMAINS,
  isLikelyBounceOrNoiseEmail,
} from './emailVerifier.ts';
import { safeFetch } from './ssrf.ts';

export interface PublicForumSnippet {
  forumName: string;
  url: string;
  title: string;
  snippet: string;
}

export interface PublicForumPersonProfile {
  fullName: string;
  rawTitle: string;
  email: string;
  phone: string;
  linkedinUrl: string;
  linkedinHandle: string;
  sourceNote: string;
}

export interface PublicForumScrapeResult {
  emails: string[];
  phones: string[];
  linkedinCompanyUrls: string[];
  linkedinProfileUrls: string[];
  linkedinPeople: PublicForumPersonProfile[];
  googleBusinessUrls: string[];
  turnoverMentions: string[];
  legalMentions: string[];
  observedCins: Array<{ cin: string; sourceUrl: string; title: string }>;
  observedLlpins: Array<{ llpin: string; sourceUrl: string; title: string }>;
  observedGstins: string[];
  observedLegalNames: Array<{ legalName: string; sourceUrl: string }>;
  forumSources: string[];
  sourceUrls: string[];
  snippets: PublicForumSnippet[];
}

const FORUM_DOMAIN_LABELS: Array<{ match: string; label: string }> = [
  { match: 'zaubacorp.com', label: 'ZaubaCorp (MCA)' },
  { match: 'thecompanycheck.com', label: 'TheCompanyCheck (India Registry)' },
  { match: 'tofler.in', label: 'Tofler Financials' },
  { match: 'indiamart.com', label: 'IndiaMART B2B' },
  { match: 'justdial.com', label: 'Justdial Directory' },
  { match: 'sulekha.com', label: 'Sulekha Business' },
  { match: 'ambitionbox.com', label: 'AmbitionBox' },
  { match: 'glassdoor.', label: 'Glassdoor' },
  { match: 'clutch.co', label: 'Clutch.co' },
  { match: 'goodfirms.co', label: 'GoodFirms' },
  { match: 'designrush.com', label: 'DesignRush' },
  { match: 'crunchbase.com', label: 'Crunchbase' },
  { match: 'tracxn.com', label: 'Tracxn' },
  { match: 'owler.com', label: 'Owler' },
  { match: 'reddit.com', label: 'Reddit Public Forum' },
  { match: 'quora.com', label: 'Quora Public Forum' },
  { match: 'news.ycombinator.com', label: 'Hacker News' },
  { match: 'indiehackers.com', label: 'IndieHackers' },
  { match: 'github.com', label: 'GitHub Public' },
  { match: 'linkedin.com/in/', label: 'LinkedIn People Profile' },
  { match: 'linkedin.com', label: 'LinkedIn Public' },
  { match: 'tradeindia.com', label: 'TradeIndia' },
  { match: 'google.com/maps', label: 'Google Business Profile' },
  { match: 'maps.google.', label: 'Google Business Profile' },
  { match: 'g.page', label: 'Google Business Profile' },
];

export function classifyForumSourceLabel(rawUrl: string): string | null {
  const lower = (rawUrl || '').toLowerCase();
  for (const entry of FORUM_DOMAIN_LABELS) {
    if (lower.includes(entry.match)) {
      return entry.label;
    }
  }
  return null;
}

function unwrapSearchRedirectUrl(href: string): string {
  const trimmed = (href || '').trim();
  if (!trimmed) return '';
  try {
    const full = trimmed.startsWith('//')
      ? `https:${trimmed}`
      : trimmed.startsWith('/')
        ? `https://html.duckduckgo.com${trimmed}`
        : trimmed;
    const parsed = new URL(full);
    const uddg = parsed.searchParams.get('uddg');
    if (uddg) {
      return decodeURIComponent(uddg);
    }
    return parsed.toString();
  } catch {
    return trimmed;
  }
}

/**
 * Extracts a real person's name, role/title, and canonical LinkedIn `/in/<handle>` ID
 * from a LinkedIn public profile search snippet.
 */
export function parseLinkedInPersonFromSnippet(
  snippet: Pick<PublicForumSnippet, 'title' | 'snippet' | 'url'>,
): PublicForumPersonProfile | null {
  const normalizedUrl = normalizeLinkedInUrl(snippet.url);
  if (!isPersonalLinkedInUrl(normalizedUrl)) return null;
  const handle = extractLinkedInHandle(normalizedUrl);
  if (!handle) return null;

  // Strip trailing "| LinkedIn", "- LinkedIn", etc.
  const cleanTitle = (snippet.title || '')
    .replace(/\s*[|\-–—]\s*LinkedIn.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  // Typical LinkedIn titles: "Rohan Kulkarni - Co-Founder & CEO - Acme Digital" or "Dr. Priya Nair – Cardiologist"
  const segments = cleanTitle
    .split(/\s+[-–—|]\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  let fullName = segments[0] ? extractPrimaryNameSegment(segments[0]) : '';
  let rawTitle = segments.slice(1).join(' · ').trim();

  // If title didn't give a clean human name, try deriving from handle slug (e.g. rohan-kulkarni-1234 -> Rohan Kulkarni)
  if (!fullName || looksLikeBareInstitutionName(fullName)) {
    const slugTokens = handle
      .split(/[-_]+/)
      .filter((t) => /^[a-z]{2,20}$/i.test(t) && !/^(?:in|profile|official|linkedin)$/i.test(t));
    if (slugTokens.length >= 2 && slugTokens.length <= 3) {
      const derived = slugTokens
        .map((t) => t.charAt(0).toUpperCase() + t.slice(1).toLowerCase())
        .join(' ');
      if (!looksLikeBareInstitutionName(derived)) {
        fullName = derived;
      }
    }
  }

  if (!fullName || looksLikeBareInstitutionName(fullName)) {
    return null;
  }

  if (!rawTitle && snippet.snippet) {
    // Try extracting role line from snippet before "Experience:" / "Location:" / "View"
    const roleMatch = snippet.snippet.match(
      /(?:^|[·|]\s*)([A-Za-z][A-Za-z0-9 &/,.-]{3,90}?)(?:\s+(?:at|@)\s+|\s*[·|]\s*(?:Experience|Location|Connections|Education)|$)/i,
    );
    if (roleMatch && roleMatch[1] && !roleMatch[1].toLowerCase().startsWith('view ')) {
      rawTitle = roleMatch[1].trim();
    }
  }

  const emails = extractEmails(`${snippet.title} ${snippet.snippet}`);
  const phones = extractPhones(`${snippet.title} ${snippet.snippet}`);

  return {
    fullName: fullName.slice(0, 150),
    rawTitle: (rawTitle || 'LinkedIn Profile').slice(0, 150),
    email: emails[0] || '',
    phone: phones[0] || '',
    linkedinUrl: normalizedUrl,
    linkedinHandle: handle,
    sourceNote: `LinkedIn Profile (in/${handle})`,
  };
}

/**
 * Matches a person's full name against candidate personal LinkedIn `/in/<handle>` URLs
 * and structured LinkedIn people so each person gets THEIR OWN LinkedIn ID rather than another person's.
 */
export function matchPersonalLinkedInUrlForName(
  fullName: string,
  candidateProfileUrls: string[],
  linkedinPeople: PublicForumPersonProfile[] = [],
): string {
  const cleanName = extractPrimaryNameSegment(fullName)
    .replace(/^(?:dr|prof|professor|mr|ms|mrs|mx|ca|adv|shri|smt)\.?\s+/i, '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const nameTokens = cleanName.split(' ').filter((t) => t.length >= 2);
  if (nameTokens.length === 0) return '';

  // 1. Exact or strong name match against structured LinkedIn people first
  for (const person of linkedinPeople) {
    if (!isPersonalLinkedInUrl(person.linkedinUrl)) continue;
    const personClean = extractPrimaryNameSegment(person.fullName)
      .replace(/^(?:dr|prof|professor|mr|ms|mrs|mx|ca|adv|shri|smt)\.?\s+/i, '')
      .toLowerCase()
      .replace(/[^a-z\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!personClean) continue;
    if (personClean === cleanName) return normalizeLinkedInUrl(person.linkedinUrl);

    const pTokens = personClean.split(' ').filter((t) => t.length >= 2);
    const shared = nameTokens.filter((t) => pTokens.includes(t));
    if (shared.length >= 2 || (nameTokens.length === 1 && shared.length === 1)) {
      return normalizeLinkedInUrl(person.linkedinUrl);
    }
  }

  // 2. Score handle slug overlap against candidate `/in/<handle>` URLs
  let bestUrl = '';
  let bestScore = 0;

  for (const rawUrl of candidateProfileUrls) {
    const norm = normalizeLinkedInUrl(rawUrl);
    if (!isPersonalLinkedInUrl(norm)) continue;
    const handle = extractLinkedInHandle(norm).toLowerCase();
    const handleClean = handle.replace(/[^a-z0-9]+/g, ' ').trim();
    const handleCompact = handle.replace(/[^a-z]/g, '');

    let score = 0;
    let matchedTokens = 0;
    for (const tok of nameTokens) {
      if (handleClean.split(' ').includes(tok)) {
        score += 3;
        matchedTokens += 1;
      } else if (tok.length >= 3 && handleCompact.includes(tok)) {
        score += 2;
        matchedTokens += 1;
      }
    }

    // Require at least 2 name tokens matched (first + last) OR full compact match on 1-token name
    const qualifies =
      (nameTokens.length >= 2 && matchedTokens >= 2) ||
      (nameTokens.length === 1 && matchedTokens >= 1 && nameTokens[0].length >= 4) ||
      (nameTokens.length >= 2 &&
        matchedTokens >= 1 &&
        nameTokens[0].length >= 4 &&
        handleCompact.startsWith(`${nameTokens[0]}${nameTokens[nameTokens.length - 1][0]}`));

    if (qualifies && score > bestScore) {
      bestScore = score;
      bestUrl = norm;
    }
  }

  return bestUrl;
}

/**
 * Parses public search result HTML (DuckDuckGo HTML / Bing HTML) into structured forum snippets
 * and extracts emails, phone numbers, turnover mentions, legal entity mentions, and LinkedIn `/in/` profiles.
 */
export function parsePublicForumSearchHtml(
  html: string,
  fallbackForumLabel: string,
): PublicForumSnippet[] {
  const $ = cheerio.load(html);
  const snippets: PublicForumSnippet[] = [];
  const seenUrls = new Set<string>();

  // DuckDuckGo HTML result blocks
  $('.result, .results_links').each((_, el) => {
    const linkEl = $(el).find('a.result__a, a.result__url').first();
    const rawHref = (linkEl.attr('href') || '').trim();
    const url = unwrapSearchRedirectUrl(rawHref);
    const title = linkEl.text().replace(/\s+/g, ' ').trim();
    const snippet = $(el).find('.result__snippet').text().replace(/\s+/g, ' ').trim();

    if (!title && !snippet) return;
    if (url && seenUrls.has(url)) return;
    if (url) seenUrls.add(url);

    const forumName = classifyForumSourceLabel(url) || fallbackForumLabel;
    snippets.push({
      forumName,
      url: url.slice(0, 500),
      title: title.slice(0, 200),
      snippet: snippet.slice(0, 600),
    });
  });

  // Fallback generic parsing if Bing HTML layout returned
  if (snippets.length === 0) {
    $('li.b_algo').each((_, el) => {
      const linkEl = $(el).find('h2 a').first();
      const url = (linkEl.attr('href') || '').trim();
      const title = linkEl.text().replace(/\s+/g, ' ').trim();
      const snippet = $(el).find('.b_caption p, p').first().text().replace(/\s+/g, ' ').trim();
      if (!title && !snippet) return;
      if (url && seenUrls.has(url)) return;
      if (url) seenUrls.add(url);
      snippets.push({
        forumName: classifyForumSourceLabel(url) || fallbackForumLabel,
        url: url.slice(0, 500),
        title: title.slice(0, 200),
        snippet: snippet.slice(0, 600),
      });
    });
  }

  return snippets.slice(0, 12);
}

async function queryDuckDuckGoHtml(
  query: string,
  fallbackLabel: string,
): Promise<PublicForumSnippet[]> {
  const encoded = encodeURIComponent(query);
  const searchUrl = `https://html.duckduckgo.com/html/?q=${encoded}`;
  try {
    const res = await safeFetch(
      searchUrl,
      {
        headers: {
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
          Referer: 'https://html.duckduckgo.com/',
        },
      },
      4800,
    );
    if (!res.ok) return [];
    const html = await res.text();
    if (!html || html.length < 100) return [];
    return parsePublicForumSearchHtml(html, fallbackLabel);
  } catch {
    return [];
  }
}

async function queryBingHtml(
  query: string,
  fallbackLabel: string,
): Promise<PublicForumSnippet[]> {
  const encoded = encodeURIComponent(query);
  const searchUrl = `https://www.bing.com/search?q=${encoded}&count=10`;
  try {
    const res = await safeFetch(
      searchUrl,
      {
        headers: {
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-IN,en;q=0.9',
        },
      },
      4800,
    );
    if (!res.ok) return [];
    const html = await res.text();
    if (!html || html.length < 200) return [];
    return parsePublicForumSearchHtml(html, fallbackLabel);
  } catch {
    return [];
  }
}

async function queryPublicSearchHtml(
  query: string,
  fallbackLabel: string,
): Promise<PublicForumSnippet[]> {
  const ddg = await queryDuckDuckGoHtml(query, fallbackLabel);
  if (ddg.length > 0) return ddg;
  return queryBingHtml(query, fallbackLabel);
}

/**
 * Parses public Reddit search JSON (`reddit.com/search.json`) into structured forum snippets.
 */
export function parseRedditSearchJson(payload: unknown): PublicForumSnippet[] {
  const children = (
    payload as {
      data?: {
        children?: Array<{
          data?: {
            title?: string;
            selftext?: string;
            permalink?: string;
            url?: string;
            subreddit_name_prefixed?: string;
          };
        }>;
      };
    }
  )?.data?.children;

  if (!Array.isArray(children)) return [];

  const snippets: PublicForumSnippet[] = [];
  for (const item of children.slice(0, 6)) {
    const d = item?.data;
    if (!d) continue;
    const title = String(d.title || '').replace(/\s+/g, ' ').trim();
    const body = String(d.selftext || '').replace(/\s+/g, ' ').trim();
    const permalink = d.permalink ? `https://www.reddit.com${d.permalink}` : String(d.url || '');
    if (!title && !body) continue;
    const prefix = d.subreddit_name_prefixed ? `[${d.subreddit_name_prefixed}] ` : '';
    snippets.push({
      forumName: 'Reddit Public Forum',
      url: permalink.slice(0, 500),
      title: `${prefix}${title}`.slice(0, 200),
      snippet: `${body} ${d.url || ''}`.trim().slice(0, 600),
    });
  }
  return snippets;
}

async function queryRedditPublicSearch(
  entityName: string,
  domain?: string,
): Promise<PublicForumSnippet[]> {
  const q = domain && !domain.includes(' ')
    ? `"${entityName}" OR "${domain}"`
    : `"${entityName}"`;
  const url = `https://www.reddit.com/search.json?q=${encodeURIComponent(q)}&sort=relevance&limit=6`;
  try {
    const res = await safeFetch(
      url,
      {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'JioVantageLeadResearch/1.0 (public search reader)',
        },
      },
      4200,
    );
    if (!res.ok) return [];
    const json = await res.json();
    return parseRedditSearchJson(json);
  } catch {
    return [];
  }
}

async function queryGitHubPublicOrgAndPeople(params: {
  companyName: string;
  domain: string;
  isPersonOnly?: boolean;
}): Promise<{
  emails: string[];
  linkedinProfileUrls: string[];
  people: PublicForumPersonProfile[];
  snippets: PublicForumSnippet[];
}> {
  const emails: string[] = [];
  const linkedinProfileUrls: string[] = [];
  const people: PublicForumPersonProfile[] = [];
  const snippets: PublicForumSnippet[] = [];
  const ghHeaders = { Accept: 'application/vnd.github+json' };

  if (params.isPersonOnly) {
    const personName = extractPrimaryNameSegment(params.companyName);
    if (!personName || personName.length < 3) {
      return { emails, linkedinProfileUrls, people, snippets };
    }
    try {
      const searchRes = await safeFetch(
        `https://api.github.com/search/users?q=${encodeURIComponent(personName)}&per_page=3`,
        { headers: ghHeaders },
        3800,
      );
      if (!searchRes.ok) return { emails, linkedinProfileUrls, people, snippets };
      const searchData = (await searchRes.json()) as {
        items?: Array<{ login?: string }>;
      };
      const topLogins = (searchData.items || [])
        .map((i) => i.login || '')
        .filter(Boolean)
        .slice(0, 2);

      for (const login of topLogins) {
        try {
          const uRes = await safeFetch(
            `https://api.github.com/users/${encodeURIComponent(login)}`,
            { headers: ghHeaders },
            3200,
          );
          if (!uRes.ok) continue;
          const u = (await uRes.json()) as {
            login?: string;
            name?: string;
            blog?: string;
            email?: string;
            bio?: string;
            company?: string;
            location?: string;
            html_url?: string;
          };
          const uName = (u.name || '').trim();
          const blogDomain = u.blog ? normalizeDomain(u.blog) : '';
          const nameMatches =
            uName &&
            uName.toLowerCase().includes(personName.toLowerCase().split(' ')[0] || '');
          const domainMatches = Boolean(params.domain && blogDomain && blogDomain === params.domain);
          if (!nameMatches && !domainMatches) continue;

          const cleanGhEmail = cleanEmailCandidate(u.email || '');
          const validGhEmail = cleanGhEmail && !isLikelyBounceOrNoiseEmail(cleanGhEmail) ? cleanGhEmail : '';
          if (validGhEmail) {
            emails.push(validGhEmail);
          }
          const liExtracted = extractLinkedInUrls(`${u.blog || ''} ${u.bio || ''}`);
          const personalLi = liExtracted.profileUrls[0] || '';
          if (personalLi) linkedinProfileUrls.push(personalLi);

          people.push({
            fullName: (uName || personName).slice(0, 150),
            rawTitle: (u.bio || u.company || 'GitHub Profile').slice(0, 150),
            email: validGhEmail,
            phone: '',
            linkedinUrl: personalLi,
            linkedinHandle: extractLinkedInHandle(personalLi),
            sourceNote: `GitHub User (${u.html_url || `https://github.com/${login}`})`,
          });

          snippets.push({
            forumName: 'GitHub Public',
            url: u.html_url || `https://github.com/${login}`,
            title: `${uName || login} on GitHub`,
            snippet: [u.bio, u.company, u.location, u.email, u.blog].filter(Boolean).join(' | ').slice(0, 500),
          });
        } catch {
          // non-fatal
        }
      }
    } catch {
      // non-fatal
    }
    return { emails, linkedinProfileUrls, people, snippets };
  }

  const slug =
    params.domain.split('.')[0] || params.companyName.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!slug || slug.length < 2) {
    return { emails, linkedinProfileUrls, people, snippets };
  }

  try {
    let isOrg = true;
    let res = await safeFetch(
      `https://api.github.com/orgs/${encodeURIComponent(slug)}`,
      { headers: ghHeaders },
      3800,
    );
    if (!res.ok) {
      isOrg = false;
      res = await safeFetch(
        `https://api.github.com/users/${encodeURIComponent(slug)}`,
        { headers: ghHeaders },
        3800,
      );
    }
    if (!res.ok) return { emails, linkedinProfileUrls, people, snippets };
    const data = (await res.json()) as {
      login?: string;
      name?: string;
      blog?: string;
      email?: string;
      bio?: string;
      description?: string;
      location?: string;
      html_url?: string;
    };
    const blogDomain = data.blog ? normalizeDomain(data.blog) : '';
    if (blogDomain && params.domain && blogDomain !== params.domain) {
      return { emails, linkedinProfileUrls, people, snippets };
    }
    const cleanOrgEmail = cleanEmailCandidate(data.email || '');
    if (cleanOrgEmail && !isLikelyBounceOrNoiseEmail(cleanOrgEmail)) {
      emails.push(cleanOrgEmail);
    }
    const orgLi = extractLinkedInUrls(`${data.blog || ''} ${data.bio || ''} ${data.description || ''}`);
    for (const pUrl of orgLi.profileUrls) linkedinProfileUrls.push(pUrl);

    const summaryParts = [
      data.name ? `Org: ${data.name}` : '',
      data.location ? `Location: ${data.location}` : '',
      data.email ? `Email: ${data.email}` : '',
      data.bio || data.description ? `Bio: ${data.bio || data.description}` : '',
    ].filter(Boolean);
    if (summaryParts.length > 0) {
      snippets.push({
        forumName: 'GitHub Public',
        url: data.html_url || `https://github.com/${slug}`,
        title: `${data.name || slug} on GitHub`,
        snippet: summaryParts.join(' | ').slice(0, 500),
      });
    }

    // Also inspect up to 3 public org members to discover real people's emails and LinkedIn /in/ profiles
    if (isOrg && data.login) {
      try {
        const memRes = await safeFetch(
          `https://api.github.com/orgs/${encodeURIComponent(data.login)}/public_members?per_page=4`,
          { headers: ghHeaders },
          3200,
        );
        if (memRes.ok) {
          const members = (await memRes.json()) as Array<{ login?: string }>;
          const logins = (Array.isArray(members) ? members : [])
            .map((m) => m.login || '')
            .filter(Boolean)
            .slice(0, 3);

          const memberProfiles = await Promise.allSettled(
            logins.map(async (login) => {
              const uRes = await safeFetch(
                `https://api.github.com/users/${encodeURIComponent(login)}`,
                { headers: ghHeaders },
                2800,
              );
              if (!uRes.ok) return null;
              return (await uRes.json()) as {
                login?: string;
                name?: string;
                email?: string;
                bio?: string;
                blog?: string;
                html_url?: string;
              };
            }),
          );

          for (const settled of memberProfiles) {
            if (settled.status !== 'fulfilled' || !settled.value) continue;
            const u = settled.value;
            const memberName = (u.name || '').trim();
            if (!memberName || looksLikeBareInstitutionName(memberName)) continue;
            const cleanMemEmail = cleanEmailCandidate(u.email || '');
            const validMemEmail =
              cleanMemEmail && !isLikelyBounceOrNoiseEmail(cleanMemEmail) ? cleanMemEmail : '';
            if (validMemEmail) {
              emails.push(validMemEmail);
            }
            const liFound = extractLinkedInUrls(`${u.blog || ''} ${u.bio || ''}`);
            const personalLi = liFound.profileUrls[0] || '';
            if (personalLi) linkedinProfileUrls.push(personalLi);

            people.push({
              fullName: memberName.slice(0, 150),
              rawTitle: (u.bio || 'Engineering / Technical Leader').slice(0, 150),
              email: validMemEmail,
              phone: '',
              linkedinUrl: personalLi,
              linkedinHandle: extractLinkedInHandle(personalLi),
              sourceNote: `GitHub Org Member (${u.html_url || `https://github.com/${u.login}`})`,
            });
          }
        }
      } catch {
        // non-fatal
      }
    }
  } catch {
    // Non-fatal
  }

  return { emails, linkedinProfileUrls, people, snippets };
}

/**
 * Looks up personal LinkedIn `/in/<handle>` profiles for up to 4 real named people
 * (founders, directors, executives, or target-category individuals) who do not yet have a LinkedIn ID.
 */
export async function lookupLinkedInProfilesForPeople(params: {
  people: Array<{ fullName: string; rawTitle?: string }>;
  companyName: string;
  domain: string;
  location?: string;
  isPersonOnly?: boolean;
}): Promise<Map<string, PublicForumPersonProfile>> {
  const resolved = new Map<string, PublicForumPersonProfile>();
  const uniquePeople: Array<{ fullName: string; rawTitle?: string }> = [];
  const seen = new Set<string>();

  for (const p of params.people) {
    const clean = extractPrimaryNameSegment(p.fullName || '');
    if (!clean || clean.length < 3 || looksLikeBareInstitutionName(clean)) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    uniquePeople.push({ fullName: clean, rawTitle: p.rawTitle });
    if (uniquePeople.length >= 4) break;
  }

  if (uniquePeople.length === 0) return resolved;

  const cleanCompany = (params.companyName || '').replace(/["']/g, '').trim();
  const cleanLocation = (params.location || '').replace(/["']/g, '').trim();

  const lookups = await Promise.allSettled(
    uniquePeople.map(async (person) => {
      const contextHint = params.isPersonOnly
        ? [person.rawTitle, cleanLocation, params.domain].filter(Boolean).slice(0, 2).join(' ')
        : `"${cleanCompany || params.domain}"`;
      const q = `"${person.fullName}" ${contextHint} site:linkedin.com/in`.trim();
      const snippets = await queryPublicSearchHtml(q, 'LinkedIn People Profile');
      const parsedPeople = snippets
        .map((s) => parseLinkedInPersonFromSnippet(s))
        .filter((x): x is PublicForumPersonProfile => Boolean(x));
      const candidateUrls = Array.from(
        new Set([
          ...parsedPeople.map((p) => p.linkedinUrl),
          ...snippets.flatMap((s) => extractLinkedInUrls(`${s.url} ${s.snippet}`).profileUrls),
        ]),
      );

      const matchedUrl = matchPersonalLinkedInUrlForName(
        person.fullName,
        candidateUrls,
        parsedPeople,
      );
      if (!matchedUrl) return null;

      const matchedProfile = parsedPeople.find(
        (p) => normalizeLinkedInUrl(p.linkedinUrl) === matchedUrl,
      );
      const handle = extractLinkedInHandle(matchedUrl);
      return {
        key: person.fullName.toLowerCase(),
        profile: {
          fullName: person.fullName,
          rawTitle: matchedProfile?.rawTitle || person.rawTitle || 'LinkedIn Profile',
          email: matchedProfile?.email || '',
          phone: matchedProfile?.phone || '',
          linkedinUrl: matchedUrl,
          linkedinHandle: handle,
          sourceNote: `LinkedIn Profile (in/${handle})`,
        } satisfies PublicForumPersonProfile,
      };
    }),
  );

  for (const res of lookups) {
    if (res.status === 'fulfilled' && res.value) {
      resolved.set(res.value.key, res.value.profile);
    }
  }

  return resolved;
}

/**
 * Scrapes public business registries, directories, forums, and personal LinkedIn `/in/` profiles
 * (ZaubaCorp, Tofler, TheCompanyCheck, IndiaMART, Justdial, Clutch, AmbitionBox, Reddit, GitHub, LinkedIn)
 * to fetch verifiable emails, mobile/phone numbers, annual turnover bands, statutory clues,
 * and personal LinkedIn IDs of actual people.
 */
export async function scrapePublicForumsForLead(params: {
  domain: string;
  companyName: string;
  location?: string;
  knownLegalName?: string;
  mode?: 'organization' | 'person';
  personCategories?: string[];
}): Promise<PublicForumScrapeResult> {
  const domain = normalizeDomain(params.domain);
  const cleanName = (params.companyName || domain).replace(/["']/g, '').trim();
  const cleanLocation = (params.location || '').replace(/["']/g, '').trim();
  const cleanLegalName = (params.knownLegalName || '').replace(/["']/g, '').trim();
  const isPersonOnly = params.mode === 'person';

  if (!domain && !cleanName) {
    return {
      emails: [],
      phones: [],
      linkedinCompanyUrls: [],
      linkedinProfileUrls: [],
      linkedinPeople: [],
      googleBusinessUrls: [],
      turnoverMentions: [],
      legalMentions: [],
      observedCins: [],
      observedLlpins: [],
      observedGstins: [],
      observedLegalNames: [],
      forumSources: [],
      sourceUrls: [],
      snippets: [],
    };
  }

  const personPrimaryName = extractPrimaryNameSegment(cleanName);
  const categoryHint = (params.personCategories || []).slice(0, 2).join(' ');

  const queries: Array<{ query: string; label: string }> = isPersonOnly
    ? [
        {
          query: `"${personPrimaryName}" ${categoryHint} ${cleanLocation} site:linkedin.com/in`.trim(),
          label: 'LinkedIn People Profile',
        },
        {
          query: `"${personPrimaryName}" ${domain ? `"${domain}"` : cleanLocation} ("email" OR "mobile" OR "phone" OR "contact" OR site:justdial.com)`.trim(),
          label: 'Justdial / Public Contact',
        },
        {
          query: `"${personPrimaryName}" ${domain ? `OR "${domain}"` : ''} (site:reddit.com OR site:github.com)`.trim(),
          label: 'Reddit / GitHub Public',
        },
      ]
    : [
        {
          query: cleanLegalName
            ? `"${cleanLegalName}" CIN (site:zaubacorp.com OR site:tofler.in OR site:thecompanycheck.com)`
            : `"${cleanName}" ("private limited" OR "pvt ltd" OR "LLP") ${cleanLocation} (site:zaubacorp.com OR site:tofler.in OR site:thecompanycheck.com)`.trim(),
          label: 'ZaubaCorp / Tofler / TheCompanyCheck',
        },
        {
          query: `"${cleanLegalName || cleanName}" CIN director "paid up capital" "authorised capital" (site:zaubacorp.com OR site:tofler.in OR site:thecompanycheck.com)`,
          label: 'MCA Master Data (ZaubaCorp / Tofler)',
        },
        {
          query: `"${cleanName}" (site:indiamart.com OR site:justdial.com OR site:tradeindia.com) turnover OR phone OR mobile OR email`,
          label: 'IndiaMART / Justdial',
        },
        {
          query: `"${cleanName}" (site:clutch.co OR site:goodfirms.co OR site:designrush.com OR site:ambitionbox.com OR site:crunchbase.com) revenue OR turnover OR email OR phone`,
          label: 'Clutch / AmbitionBox / DesignRush',
        },
        {
          query: `"${cleanName}" OR "${domain}" (site:reddit.com OR site:news.ycombinator.com OR site:indiehackers.com)`,
          label: 'Reddit Public Forum',
        },
        {
          query: `"${cleanName}" site:linkedin.com/in (founder OR "co-founder" OR CEO OR CFO OR director OR "managing director" OR head)`,
          label: 'LinkedIn People Profile',
        },
        {
          query: `"${cleanName}" "${domain}" (site:linkedin.com/company OR site:google.com/maps OR site:g.page OR "contact us")`,
          label: 'LinkedIn / Google Business',
        },
      ];

  const [searchResults, ghResult, redditSnippets] = await Promise.all([
    Promise.allSettled(queries.map((q) => queryPublicSearchHtml(q.query, q.label))),
    queryGitHubPublicOrgAndPeople({
      companyName: cleanName,
      domain,
      isPersonOnly,
    }),
    queryRedditPublicSearch(isPersonOnly ? personPrimaryName : cleanName, domain),
  ]);

  const allSnippets: PublicForumSnippet[] = [...ghResult.snippets, ...redditSnippets];
  for (const res of searchResults) {
    if (res.status === 'fulfilled' && Array.isArray(res.value)) {
      allSnippets.push(...res.value);
    }
  }

  const combinedText = allSnippets
    .map((s) => `${s.title} ${s.snippet} ${s.url}`)
    .join('\n');

  const rawForumEmails = Array.from(
    new Set([...ghResult.emails, ...extractEmails(combinedText)]),
  );
  const emails = rawForumEmails
    .filter((em) => {
      if (isLikelyBounceOrNoiseEmail(em)) return false;
      const eRoot = normalizeDomain(em);
      if (!domain) return true;
      if (eRoot === domain) return true;
      if (isPersonOnly && FREE_WEBMAIL_DOMAINS.has(eRoot)) return true;
      return false;
    })
    .slice(0, 20);

  const phones = extractPhones(combinedText).slice(0, 15);
  const { companyUrls: linkedinCompanyUrls, profileUrls: extractedProfileUrls } =
    extractLinkedInUrls(combinedText);

  // Extract structured actual-person LinkedIn /in/ profiles from snippets + GitHub people
  const linkedinPeople: PublicForumPersonProfile[] = [];
  const seenPeopleKey = new Set<string>();

  for (const s of allSnippets) {
    const parsed = parseLinkedInPersonFromSnippet(s);
    if (!parsed) continue;
    const key = parsed.linkedinHandle.toLowerCase();
    if (seenPeopleKey.has(key)) continue;
    seenPeopleKey.add(key);
    linkedinPeople.push(parsed);
  }
  for (const ghPerson of ghResult.people) {
    const key = (ghPerson.linkedinHandle || ghPerson.fullName).toLowerCase();
    if (!key || seenPeopleKey.has(key)) continue;
    seenPeopleKey.add(key);
    linkedinPeople.push(ghPerson);
  }

  const linkedinProfileUrls = Array.from(
    new Set([
      ...linkedinPeople.map((p) => p.linkedinUrl).filter(Boolean),
      ...ghResult.linkedinProfileUrls,
      ...extractedProfileUrls,
    ]),
  ).slice(0, 14);

  const googleBusinessUrls = extractGoogleBusinessUrls(combinedText);
  const turnoverMentions = isPersonOnly ? [] : extractTurnoverMentions(combinedText).slice(0, 10);
  const legalMentions = isPersonOnly ? [] : extractLegalMentions(combinedText).slice(0, 12);

  // Extract statutory CIN / LLPIN / GSTIN / Legal Names with exact source URLs from registry snippets (org mode only)
  const observedCins: Array<{ cin: string; sourceUrl: string; title: string }> = [];
  const seenCins = new Set<string>();
  const observedLlpins: Array<{ llpin: string; sourceUrl: string; title: string }> = [];
  const seenLlpins = new Set<string>();
  const observedGstinsSet = new Set<string>();
  const observedLegalNames: Array<{ legalName: string; sourceUrl: string }> = [];
  const seenLegalNames = new Set<string>();

  if (!isPersonOnly) {
    for (const s of allSnippets) {
      const ids = extractStatutoryIdentifiers(`${s.title} ${s.snippet} ${s.url}`);
      for (const cin of ids.cins) {
        if (!seenCins.has(cin)) {
          seenCins.add(cin);
          observedCins.push({ cin, sourceUrl: s.url, title: s.title });
        }
      }
      for (const llpin of ids.llpins) {
        if (!seenLlpins.has(llpin)) {
          seenLlpins.add(llpin);
          observedLlpins.push({ llpin, sourceUrl: s.url, title: s.title });
        }
      }
      for (const g of ids.gstins) observedGstinsSet.add(g);
      for (const ln of ids.legalNames) {
        const k = ln.toLowerCase();
        if (!seenLegalNames.has(k)) {
          seenLegalNames.add(k);
          observedLegalNames.push({ legalName: ln, sourceUrl: s.url });
        }
      }
    }
  }

  const forumSources = Array.from(
    new Set(allSnippets.map((s) => s.forumName).filter(Boolean)),
  ).slice(0, 16);

  const sourceUrls = Array.from(
    new Set(allSnippets.map((s) => s.url).filter((u) => /^https?:\/\//i.test(u))),
  ).slice(0, 18);

  return {
    emails,
    phones,
    linkedinCompanyUrls,
    linkedinProfileUrls,
    linkedinPeople: linkedinPeople.slice(0, 10),
    googleBusinessUrls,
    turnoverMentions,
    legalMentions,
    observedCins: observedCins.slice(0, 8),
    observedLlpins: observedLlpins.slice(0, 6),
    observedGstins: Array.from(observedGstinsSet).slice(0, 6),
    observedLegalNames: observedLegalNames.slice(0, 10),
    forumSources,
    sourceUrls,
    snippets: allSnippets.slice(0, 28),
  };
}
