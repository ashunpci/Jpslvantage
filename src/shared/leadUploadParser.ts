import type { DiscoveredCandidate } from './types.ts';

const MULTI_PART_TLDS = new Set([
  'co.in',
  'org.in',
  'net.in',
  'ac.in',
  'gov.in',
  'firm.in',
  'gen.in',
  'ind.in',
  'co.uk',
  'org.uk',
  'ac.uk',
  'com.au',
  'net.au',
  'org.au',
  'co.nz',
  'com.sg',
  'com.my',
  'com.hk',
  'com.br',
  'co.jp',
  'co.za',
  'com.mx',
  'com.tw',
  'co.il',
  'com.tr',
  'com.ua',
  'com.vn',
  'com.ph',
  'com.ng',
  'co.ke',
  'ae.org',
]);

const FREE_WEBMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'yahoo.co.in',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'icloud.com',
  'me.com',
  'protonmail.com',
  'proton.me',
  'rediffmail.com',
  'aol.com',
  'zoho.com',
  'yandex.com',
]);

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

/**
 * Synchronous pure-TypeScript SHA-256 hex digest so client & server produce
 * identical deterministic lead IDs matching server/domain.ts.
 */
function sha256HexSync(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const view = new DataView(padded.buffer);
  const hiBits = Math.floor(bitLen / 0x100000000);
  const loBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, hiBits, false);
  view.setUint32(paddedLen - 4, loBits, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => v.toString(16).padStart(8, '0'))
    .join('');
}

export function normalizeUploadDomain(rawInput: string): string {
  if (!rawInput || typeof rawInput !== 'string') return '';
  let value = rawInput.trim().toLowerCase();
  if (!value) return '';

  value = value.replace(/^[<("'`]+|[>)"'`,;]+$/g, '');

  if (value.includes('@') && !value.includes('://')) {
    const atParts = value.split('@');
    value = atParts[atParts.length - 1] || '';
  }

  if (!/^https?:\/\//i.test(value)) {
    value = `https://${value}`;
  }

  let hostname = '';
  try {
    const parsed = new URL(value);
    hostname = parsed.hostname.toLowerCase();
  } catch {
    hostname = rawInput
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .split('/')[0]
      .split('?')[0]
      .split('#')[0]
      .split(':')[0];
  }

  hostname = hostname.replace(/^www\./, '').replace(/\.$/, '');
  if (!hostname || !hostname.includes('.') || /[^a-z0-9.-]/.test(hostname)) {
    return '';
  }

  const labels = hostname.split('.').filter(Boolean);
  if (labels.length < 2) return '';
  const tld = labels[labels.length - 1];
  if (tld.length < 2 || !/^[a-z]{2,24}$/.test(tld)) return '';

  const lastTwo = `${labels[labels.length - 2]}.${tld}`;
  if (MULTI_PART_TLDS.has(lastTwo) && labels.length >= 3) {
    return `${labels[labels.length - 3]}.${lastTwo}`;
  }
  return lastTwo;
}

export function generateUploadLeadId(domain: string, scopeId?: string): string {
  const clean = normalizeUploadDomain(domain) || domain.trim().toLowerCase();
  const normalizedScope = (scopeId || '').trim();
  const baseInput =
    normalizedScope && normalizedScope !== 'scope_jpsl_crossborder'
      ? `${normalizedScope}::${clean}`
      : clean;
  const sha = sha256HexSync(baseInput);
  const numeric = (parseInt(sha.slice(0, 8), 16) % 900000) + 100000;
  return `JPSL-IN-${numeric}-${sha.slice(0, 8)}`;
}

function titleFromDomain(domain: string): string {
  const base = domain.split('.')[0] || domain;
  return base
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function isEmailLike(val: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(val.trim());
}

function isPhoneLike(val: string): boolean {
  const digits = val.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15 && /^[+\d\s().-]+$/.test(val.trim());
}

function isLinkedInUrl(val: string): boolean {
  return /linkedin\.com\/(in|company)\//i.test(val);
}

function looksLikeDomainOrUrl(val: string): boolean {
  const t = val.trim();
  if (!t || t.includes(' ') || isEmailLike(t) || isLinkedInUrl(t)) return false;
  return Boolean(normalizeUploadDomain(t));
}

function detectDelimiter(sampleLine: string): string {
  const candidates = [',', '\t', '|', ';'];
  let best = ',';
  let bestCount = 0;
  for (const delim of candidates) {
    const count = sampleLine.split(delim).length - 1;
    if (count > bestCount) {
      bestCount = count;
      best = delim;
    }
  }
  return best;
}

/**
 * RFC-4180 aware delimited text parser supporting CSV, TSV, pipe, and semicolon.
 */
export function parseDelimitedRows(text: string): string[][] {
  const clean = (text || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const firstNonEmpty = clean
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!firstNonEmpty) return [];

  const delimiter = detectDelimiter(firstNonEmpty);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  row.push(field.trim());
  if (row.some((c) => c.length > 0)) rows.push(row);
  return rows;
}

type ColumnKey =
  | 'companyName'
  | 'domain'
  | 'city'
  | 'country'
  | 'email'
  | 'phone'
  | 'linkedinUrl'
  | 'contactName'
  | 'contactTitle';

function matchHeaderColumn(headerCell: string): ColumnKey | null {
  const norm = headerCell
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  if (!norm) return null;
  if (/^(domain|website|web site|site|url|homepage|home page|company url|company website|web)$/.test(norm)) {
    return 'domain';
  }
  if (/^(company|company name|organization|org|organisation|account|account name|business|business name|lead|lead name|firm|entity|brand|name)$/.test(norm)) {
    return 'companyName';
  }
  if (/^(city|location|hq|headquarters|town|metro|state)$/.test(norm)) {
    return 'city';
  }
  if (/^(country|region|nation)$/.test(norm)) {
    return 'country';
  }
  if (/^(email|work email|business email|contact email|email address|mail)$/.test(norm)) {
    return 'email';
  }
  if (/^(phone|mobile|telephone|tel|phone number|mobile number|contact number|whatsapp)$/.test(norm)) {
    return 'phone';
  }
  if (/^(linkedin|linkedin url|linkedin id|linkedin profile|li url)$/.test(norm)) {
    return 'linkedinUrl';
  }
  if (/^(contact|contact name|person|person name|full name|founder|decision maker|lead person)$/.test(norm)) {
    return 'contactName';
  }
  if (/^(title|role|designation|job title|position)$/.test(norm)) {
    return 'contactTitle';
  }
  return null;
}

export interface ParsedLeadUploadResult {
  candidates: DiscoveredCandidate[];
  totalInputRows: number;
  skippedRows: number;
  duplicateRows: number;
  detectedColumns: string[];
  usedHeaderRow: boolean;
}

export function parseUploadedLeadRows(
  rows: string[][],
  options: {
    scopeId?: string;
    sourceName?: string;
    maxLeads?: number;
  } = {},
): ParsedLeadUploadResult {
  const nonEmptyRows = rows
    .map((r) => r.map((c) => String(c ?? '').trim()))
    .filter((r) => r.some((c) => c.length > 0));

  if (nonEmptyRows.length === 0) {
    return {
      candidates: [],
      totalInputRows: 0,
      skippedRows: 0,
      duplicateRows: 0,
      detectedColumns: [],
      usedHeaderRow: false,
    };
  }

  const maxLeads = Math.min(500, Math.max(1, options.maxLeads || 500));
  const sourceName = options.sourceName || 'Uploaded Lead List (Direct Stage 2)';

  // Detect if Row 0 is a header row
  const headerMap = new Map<number, ColumnKey>();
  const firstRow = nonEmptyRows[0];
  let matchedHeaders = 0;
  let firstRowHasUrlOrEmail = false;
  for (let i = 0; i < firstRow.length; i++) {
    const cell = firstRow[i];
    if (looksLikeDomainOrUrl(cell) || isEmailLike(cell)) {
      firstRowHasUrlOrEmail = true;
    }
    const key = matchHeaderColumn(cell);
    if (key && !Array.from(headerMap.values()).includes(key)) {
      headerMap.set(i, key);
      matchedHeaders += 1;
    }
  }

  const usedHeaderRow = matchedHeaders >= 1 && !firstRowHasUrlOrEmail;
  const dataRows = usedHeaderRow ? nonEmptyRows.slice(1) : nonEmptyRows;
  const detectedColumns = usedHeaderRow
    ? Array.from(headerMap.values())
    : [];

  const seenDomains = new Set<string>();
  const candidates: DiscoveredCandidate[] = [];
  let skippedRows = 0;
  let duplicateRows = 0;

  for (const row of dataRows) {
    if (candidates.length >= maxLeads) break;

    let companyName = '';
    let rawDomain = '';
    let city = '';
    let country = '';
    let email = '';
    let phone = '';
    let linkedinUrl = '';
    let contactName = '';
    let contactTitle = '';

    if (usedHeaderRow) {
      for (const [colIdx, key] of headerMap.entries()) {
        const val = row[colIdx] || '';
        if (!val) continue;
        if (key === 'companyName') companyName = val;
        else if (key === 'domain') rawDomain = val;
        else if (key === 'city') city = val;
        else if (key === 'country') country = val;
        else if (key === 'email') email = val;
        else if (key === 'phone') phone = val;
        else if (key === 'linkedinUrl') linkedinUrl = val;
        else if (key === 'contactName') contactName = val;
        else if (key === 'contactTitle') contactTitle = val;
      }
      // Fallback scan for any unmapped cells containing URL/email/phone/LinkedIn
      for (let i = 0; i < row.length; i++) {
        if (headerMap.has(i)) continue;
        const val = row[i];
        if (!val) continue;
        if (!rawDomain && looksLikeDomainOrUrl(val)) rawDomain = val;
        else if (!email && isEmailLike(val)) email = val;
        else if (!linkedinUrl && isLinkedInUrl(val)) linkedinUrl = val;
        else if (!phone && isPhoneLike(val)) phone = val;
      }
    } else {
      // Smart headerless row parsing: supports single domain, "Company | domain.com", or multi-column CSV
      for (const cell of row) {
        if (!cell) continue;
        if (!email && isEmailLike(cell)) {
          email = cell;
        } else if (!linkedinUrl && isLinkedInUrl(cell)) {
          linkedinUrl = cell;
        } else if (!rawDomain && looksLikeDomainOrUrl(cell)) {
          rawDomain = cell;
        } else if (!phone && isPhoneLike(cell)) {
          phone = cell;
        } else if (!companyName) {
          companyName = cell;
        } else if (!city) {
          city = cell;
        } else if (!country) {
          country = cell;
        }
      }
    }

    // If no website column was provided, try deriving domain from corporate work email
    let domain = normalizeUploadDomain(rawDomain);
    if (!domain && email && isEmailLike(email)) {
      const emailDomain = normalizeUploadDomain(email);
      if (emailDomain && !FREE_WEBMAIL_DOMAINS.has(emailDomain)) {
        domain = emailDomain;
      }
    }

    if (!domain) {
      skippedRows += 1;
      continue;
    }

    if (seenDomains.has(domain)) {
      duplicateRows += 1;
      continue;
    }
    seenDomains.add(domain);

    const finalCompanyName = (companyName || contactName || titleFromDomain(domain)).slice(0, 240);
    const leadId = generateUploadLeadId(domain, options.scopeId);

    const rawCard: Record<string, string> = {
      companyName: finalCompanyName,
      domain,
    };
    if (city) rawCard.city = city;
    if (country) rawCard.country = country;
    if (email) rawCard.email = email;
    if (phone) rawCard.phone = phone;
    if (linkedinUrl) rawCard.linkedinUrl = linkedinUrl;
    if (contactName) rawCard.contactName = contactName;
    if (contactTitle) rawCard.contactTitle = contactTitle;

    candidates.push({
      leadId,
      domain,
      companyName: finalCompanyName,
      city: city.slice(0, 120),
      country: (country || 'India').slice(0, 80),
      sourceId: 'uploaded_stage2_leads',
      sourceName,
      sourceCategory: 'UPLOADED_STAGE2',
      sourceUrl: /^https?:\/\//i.test(rawDomain) ? rawDomain : `https://${domain}`,
      rawCardPayload: JSON.stringify(rawCard),
      email: email.slice(0, 200),
      phone: phone.slice(0, 60),
      linkedinUrl: linkedinUrl.slice(0, 500),
      contactName: contactName.slice(0, 160),
      contactTitle: contactTitle.slice(0, 160),
    });
  }

  return {
    candidates,
    totalInputRows: dataRows.length,
    skippedRows,
    duplicateRows,
    detectedColumns,
    usedHeaderRow,
  };
}

export function parseUploadedLeadsText(
  text: string,
  options: {
    scopeId?: string;
    sourceName?: string;
    maxLeads?: number;
  } = {},
): ParsedLeadUploadResult {
  const rows = parseDelimitedRows(text);
  return parseUploadedLeadRows(rows, options);
}

export const SAMPLE_LEAD_UPLOAD_CSV = [
  'companyName,domain,city,country,email,phone,linkedinUrl,contactName,contactTitle',
  'Acme Cloud Digital,acmecloud.in,Bengaluru,India,founders@acmecloud.in,+91 98450 11223,https://www.linkedin.com/in/rohan-mehta-acme,Rohan Mehta,Co-Founder & CEO',
  'Vertex Export Labs,vertexlabs.co.in,Mumbai,India,hello@vertexlabs.co.in,+91 98201 44556,https://www.linkedin.com/company/vertex-export-labs,Priya Nair,Managing Director',
  'Nova Design Studio,novadesign.in,Pune,India,contact@novadesign.in,+91 97654 22110,,Ankit Verma,Founder',
].join('\n');
