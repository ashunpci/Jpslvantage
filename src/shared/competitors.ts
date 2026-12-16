export interface ParsedCompetitor {
  raw: string;
  label: string;
  name: string;
  domain: string;
  matchTokens: string[];
}

function cleanDomainToken(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .split('/')[0]
    .split('?')[0]
    .split('#')[0]
    .trim();
  if (!cleaned || !cleaned.includes('.') || /\s/.test(cleaned)) {
    return '';
  }
  return cleaned;
}

function toDisplayNameFromDomain(domain: string): string {
  const root = domain.split('.')[0] || domain;
  if (!root) return domain;
  return root
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function parseCompetitorEntry(rawInput: string): ParsedCompetitor | null {
  const raw = String(rawInput || '').trim().slice(0, 140);
  if (!raw) return null;

  let namePart = '';
  let domainPart = '';

  if (raw.includes('|')) {
    const [left, right] = raw.split('|', 2);
    namePart = (left || '').trim();
    domainPart = cleanDomainToken(right || '');
  } else if (/^https?:\/\//i.test(raw) || (/^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(raw) && !/\s/.test(raw))) {
    domainPart = cleanDomainToken(raw);
    namePart = toDisplayNameFromDomain(domainPart);
  } else {
    const parenMatch = raw.match(/^(.+?)\s*\(([^)]+\.[a-z]{2,})\)\s*$/i);
    if (parenMatch) {
      namePart = parenMatch[1].trim();
      domainPart = cleanDomainToken(parenMatch[2]);
    } else {
      namePart = raw;
    }
  }

  const name = (namePart || toDisplayNameFromDomain(domainPart) || raw).slice(0, 80);
  const label = domainPart && name.toLowerCase() !== domainPart ? `${name} | ${domainPart}` : domainPart || name;

  const tokenSet = new Set<string>();
  const lowerName = name.toLowerCase();
  if (lowerName.length >= 3) {
    tokenSet.add(lowerName);
  }
  const strippedLegal = lowerName
    .replace(/\b(pvt\.?|private|ltd\.?|limited|inc\.?|llc|corp\.?|co\.?|technologies|solutions|payments|pay)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (strippedLegal.length >= 4) {
    tokenSet.add(strippedLegal);
  }
  if (domainPart) {
    tokenSet.add(domainPart);
    const rootDomain = domainPart.split('.')[0] || '';
    if (rootDomain.length >= 4) {
      tokenSet.add(rootDomain);
    }
  }

  return {
    raw,
    label,
    name,
    domain: domainPart,
    matchTokens: Array.from(tokenSet),
  };
}

export function normalizeCompetitorsList(items: unknown, maxItems = 30): string[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const parsed = parseCompetitorEntry(String(item ?? ''));
    if (!parsed) continue;
    const dedupeKey = (parsed.domain || parsed.name).toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push(parsed.label.slice(0, 120));
    if (out.length >= maxItems) break;
  }
  return out;
}

export function mergeCompetitorTags(existing: unknown, incoming?: unknown, maxItems = 20): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const pushList = (arr: unknown) => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      const val = String(item ?? '').trim().slice(0, 120);
      if (!val) continue;
      const key = val.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(val);
      if (out.length >= maxItems) return;
    }
  };
  pushList(existing);
  if (out.length < maxItems) pushList(incoming);
  return out;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function detectCompetitorMentionsInEvidence(params: {
  competitors?: string[];
  pages?: Array<{ url?: string; pageTitle?: string; extractedTextClean?: string; techStack?: string[] }>;
  citations?: string[];
  rawCardPayload?: string;
  companyName?: string;
  domain?: string;
}): { matchedTags: string[]; evidence: string } {
  const parsedCompetitors = (params.competitors || [])
    .map((c) => parseCompetitorEntry(c))
    .filter((c): c is ParsedCompetitor => c !== null);

  if (parsedCompetitors.length === 0) {
    return { matchedTags: [], evidence: '' };
  }

  const corpusParts: string[] = [];
  if (params.rawCardPayload) corpusParts.push(params.rawCardPayload);
  if (Array.isArray(params.citations) && params.citations.length > 0) {
    corpusParts.push(params.citations.join(' '));
  }
  for (const page of params.pages || []) {
    if (page.url) corpusParts.push(page.url);
    if (page.pageTitle) corpusParts.push(page.pageTitle);
    if (Array.isArray(page.techStack) && page.techStack.length > 0) {
      corpusParts.push(page.techStack.join(' '));
    }
    if (page.extractedTextClean) {
      corpusParts.push(page.extractedTextClean.slice(0, 8000));
    }
  }

  const fullText = corpusParts.join('\n');
  if (!fullText.trim()) {
    return { matchedTags: [], evidence: '' };
  }

  const matchedTags: string[] = [];
  const snippets: string[] = [];
  const leadDomainLower = (params.domain || '').toLowerCase();
  const leadNameLower = (params.companyName || '').toLowerCase();

  for (const comp of parsedCompetitors) {
    // Avoid tagging a company as its own competitor if someone searches the competitor domain itself
    if (comp.domain && leadDomainLower === comp.domain) {
      continue;
    }
    if (!comp.domain && comp.name.toLowerCase() === leadNameLower) {
      continue;
    }

    let matchedSnippet = '';
    for (const token of comp.matchTokens) {
      if (token.length < 3) continue;
      const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(token)}(?:$|[^a-z0-9])`, 'i');
      const m = re.exec(fullText);
      if (m) {
        const idx = Math.max(0, m.index - 45);
        const end = Math.min(fullText.length, m.index + token.length + 75);
        matchedSnippet = fullText.slice(idx, end).replace(/\s+/g, ' ').trim();
        break;
      }
    }

    if (matchedSnippet) {
      matchedTags.push(comp.name);
      snippets.push(`${comp.name}: "...${matchedSnippet}..."`);
    }
  }

  return {
    matchedTags: matchedTags.slice(0, 20),
    evidence: snippets.join(' | ').slice(0, 1200),
  };
}
