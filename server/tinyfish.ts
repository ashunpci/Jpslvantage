import {
  CIN_STRICT_REGEX,
  extractEmails,
  extractGoogleBusinessUrls,
  extractLinkedInUrls,
  extractPhones,
  extractStatutoryIdentifiers,
  extractTurnoverMentions,
  GSTIN_STRICT_REGEX,
  LLPIN_STRICT_REGEX,
  normalizePhoneCandidate,
  PAN_STRICT_REGEX,
} from './crawler.ts';
import { normalizeDomain } from './domain.ts';
import { extractJsonFromModelText } from './gemini.ts';
import { safeFetch } from './ssrf.ts';
import { redactSecret } from '../src/shared/keyFormats.ts';
import { resolveServerEnrichmentKey } from './enrichmentContext.ts';
import { logTechEvent } from './techLogger.ts';

const TINYFISH_RUN_ASYNC_ENDPOINT = 'https://agent.tinyfish.ai/v1/automation/run-async';
const TINYFISH_RUNS_BASE_URL = 'https://agent.tinyfish.ai/v1/runs';
const DIN_STRICT_REGEX = /^\d{8}$/;

export interface TinyFishPerson {
  fullName: string;
  rawTitle: string;
  din: string;
  email: string;
  phone: string;
  linkedinUrl: string;
  sourceNote: string;
}

export interface TinyFishDirector {
  name: string;
  din: string;
  designation: string;
}

export interface TinyFishEnrichmentResult {
  used: boolean;
  legalName: string;
  legalNameSourceUrl: string;
  cin: string;
  cinSourceUrl: string;
  llpin: string;
  gstin: string;
  pan: string;
  companyStatus: string;
  incorporationDate: string;
  roc: string;
  registeredAddress: string;
  annualTurnover: string;
  turnoverMentions: string[];
  emails: string[];
  phones: string[];
  linkedinCompanyUrls: string[];
  linkedinProfileUrls: string[];
  googleBusinessUrls: string[];
  contactPageUrl: string;
  people: TinyFishPerson[];
  directors: TinyFishDirector[];
  sourceUrls: string[];
  rawSummary: string;
}

function sanitizeHttpUrl(raw: unknown): string {
  const value = String(raw || '').trim();
  if (!value) return '';
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

export function getTinyFishApiKey(explicitOverrideKey?: string): string {
  return resolveServerEnrichmentKey('tinyfish', explicitOverrideKey);
}

export function isTinyFishConfigured(): boolean {
  return Boolean(getTinyFishApiKey());
}

function unwrapTinyFishPayload(rawResponse: unknown): Record<string, unknown> | null {
  if (!rawResponse || typeof rawResponse !== 'object') return null;
  const obj = rawResponse as Record<string, unknown>;

  const status = String(obj.status || '').toUpperCase();
  if (status === 'FAILED' || status === 'CANCELLED' || status === 'ERROR') {
    return null;
  }

  const candidate = obj.resultJson ?? obj.result ?? obj.output ?? obj.data ?? obj;
  if (typeof candidate === 'string') {
    const trimmed = candidate.trim();
    if (!trimmed) return null;
    try {
      const parsed = extractJsonFromModelText<Record<string, unknown>>(trimmed);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return { raw_text: trimmed };
    }
  }
  if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
    return candidate as Record<string, unknown>;
  }
  return null;
}

/**
 * Pure parser for TinyFish Web Agent responses.
 * Validates CIN/LLPIN/GSTIN/PAN/DIN strictly and sanitizes all URLs and contact channels.
 */
export function parseTinyFishEnrichmentResult(
  rawResponse: unknown,
  fallbackWebsiteUrl: string,
): TinyFishEnrichmentResult | null {
  const payload = unwrapTinyFishPayload(rawResponse);
  if (!payload) return null;

  const flatText = JSON.stringify(payload);
  const statutoryFromText = extractStatutoryIdentifiers(flatText);

  const rawCin = String(payload.cin || '').trim().toUpperCase();
  const cin = CIN_STRICT_REGEX.test(rawCin) ? rawCin : statutoryFromText.cins[0] || '';

  const rawLlpin = String(payload.llpin || '').trim().toUpperCase();
  const llpin = LLPIN_STRICT_REGEX.test(rawLlpin) ? rawLlpin : statutoryFromText.llpins[0] || '';

  const rawGstin = String(payload.gstin || '').trim().toUpperCase();
  const gstin = GSTIN_STRICT_REGEX.test(rawGstin) ? rawGstin : statutoryFromText.gstins[0] || '';

  const panFromGstin = gstin ? gstin.slice(2, 12) : '';
  const rawPan = String(payload.pan || panFromGstin || '').trim().toUpperCase();
  const pan = PAN_STRICT_REGEX.test(rawPan)
    ? rawPan
    : PAN_STRICT_REGEX.test(panFromGstin)
      ? panFromGstin
      : statutoryFromText.pans[0] || '';

  const legalName = String(payload.legal_name || payload.legalName || statutoryFromText.legalNames[0] || '')
    .trim()
    .slice(0, 230);

  const safeFallbackUrl = sanitizeHttpUrl(fallbackWebsiteUrl);
  const legalNameSourceUrl =
    sanitizeHttpUrl(payload.legal_name_source_url || payload.legalNameSourceUrl) ||
    (legalName ? safeFallbackUrl : '');
  const cinSourceUrl =
    sanitizeHttpUrl(payload.cin_source_url || payload.cinSourceUrl) ||
    (cin || llpin ? safeFallbackUrl : '');

  const contactPageUrl = sanitizeHttpUrl(payload.contact_page_url || payload.contactPageUrl);

  const rawEmails: string[] = [];
  if (Array.isArray(payload.emails)) rawEmails.push(...payload.emails.map(String));
  if (Array.isArray(payload.companyEmails)) rawEmails.push(...payload.companyEmails.map(String));
  if (typeof payload.email === 'string') rawEmails.push(payload.email);
  if (typeof payload.mca_email === 'string') rawEmails.push(payload.mca_email);

  const rawPhones: string[] = [];
  if (Array.isArray(payload.phones)) rawPhones.push(...payload.phones.map(String));
  if (Array.isArray(payload.companyPhones)) rawPhones.push(...payload.companyPhones.map(String));
  if (typeof payload.phone === 'string') rawPhones.push(payload.phone);

  const people: TinyFishPerson[] = [];
  const rawPeopleList = Array.isArray(payload.people)
    ? payload.people
    : Array.isArray(payload.contacts)
      ? payload.contacts
      : Array.isArray(payload.leadership)
        ? payload.leadership
        : [];

  for (const item of rawPeopleList) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const fullName = String(rec.fullName || rec.full_name || rec.name || '').trim();
    if (fullName.length < 3) continue;
    const rawTitle = String(rec.rawTitle || rec.title || rec.designation || rec.role || 'Leadership').trim();
    const cleanDin = String(rec.din || '').replace(/\D/g, '');
    const din = DIN_STRICT_REGEX.test(cleanDin) ? cleanDin : '';
    const email = extractEmails(String(rec.email || ''))[0] || '';
    const phone = normalizePhoneCandidate(String(rec.phone || '')) || '';
    const linkedinUrl = sanitizeHttpUrl(rec.linkedinUrl || rec.linkedin_url || rec.linkedin);

    if (email) rawEmails.push(email);
    if (phone) rawPhones.push(phone);

    people.push({
      fullName: fullName.slice(0, 150),
      rawTitle: rawTitle.slice(0, 150),
      din,
      email,
      phone,
      linkedinUrl,
      sourceNote: `TinyFish Web Agent (${contactPageUrl || safeFallbackUrl || 'website'})`,
    });
  }

  const directors: TinyFishDirector[] = [];
  if (Array.isArray(payload.directors)) {
    for (const item of payload.directors) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const name = String(rec.name || rec.fullName || '').trim();
      if (name.length < 3) continue;
      const cleanDin = String(rec.din || '').replace(/\D/g, '');
      directors.push({
        name: name.slice(0, 140),
        din: DIN_STRICT_REGEX.test(cleanDin) ? cleanDin : '',
        designation: String(rec.designation || rec.title || 'Director').trim().slice(0, 100),
      });
    }
  }

  const emails = Array.from(
    new Set([...extractEmails(rawEmails.join(' ')), ...extractEmails(flatText)]),
  ).slice(0, 15);
  const phones = Array.from(
    new Set(
      [
        ...rawPhones.map((p) => normalizePhoneCandidate(p) || ''),
        ...extractPhones(flatText),
      ].filter(Boolean),
    ),
  ).slice(0, 12);

  const linkedinSignals = extractLinkedInUrls(
    `${String(payload.linkedin_company_url || payload.linkedinCompanyUrl || '')} ${flatText}`,
  );
  const googleBusinessUrls = extractGoogleBusinessUrls(
    `${String(payload.google_business_url || payload.googleBusinessUrl || '')} ${flatText}`,
  );

  const explicitTurnover = String(payload.annual_turnover || payload.annualTurnover || '').trim();
  const turnoverMentions = Array.from(
    new Set([
      ...(explicitTurnover && !/^(unknown|unverified|n\/a|none)$/i.test(explicitTurnover)
        ? [explicitTurnover.slice(0, 110)]
        : []),
      ...extractTurnoverMentions(flatText),
    ]),
  ).slice(0, 6);

  const sourceUrls = Array.from(
    new Set(
      [
        safeFallbackUrl,
        legalNameSourceUrl,
        cinSourceUrl,
        contactPageUrl,
        ...linkedinSignals.companyUrls,
        ...googleBusinessUrls,
      ].filter(Boolean),
    ),
  ).slice(0, 10);

  const hasUsefulSignal = Boolean(
    legalName ||
      cin ||
      llpin ||
      gstin ||
      emails.length > 0 ||
      phones.length > 0 ||
      people.length > 0 ||
      directors.length > 0 ||
      linkedinSignals.companyUrls.length > 0 ||
      googleBusinessUrls.length > 0 ||
      turnoverMentions.length > 0,
  );

  if (!hasUsefulSignal) return null;

  const summaryParts = [
    legalName ? `Legal Entity: ${legalName}` : '',
    cin ? `CIN: ${cin}` : '',
    llpin ? `LLPIN: ${llpin}` : '',
    gstin ? `GSTIN: ${gstin}` : '',
    pan ? `PAN: ${pan}` : '',
    emails.length > 0 ? `Emails: ${emails.slice(0, 5).join(', ')}` : '',
    phones.length > 0 ? `Phones: ${phones.slice(0, 5).join(', ')}` : '',
    people.length > 0
      ? `People: ${people
          .slice(0, 5)
          .map((p) => `${p.fullName} (${p.rawTitle})`)
          .join('; ')}`
      : '',
    turnoverMentions[0] ? `Turnover: ${turnoverMentions[0]}` : '',
  ].filter(Boolean);

  return {
    used: true,
    legalName,
    legalNameSourceUrl,
    cin,
    cinSourceUrl,
    llpin,
    gstin,
    pan,
    companyStatus: String(payload.company_status || payload.companyStatus || '').trim().slice(0, 55),
    incorporationDate: String(payload.incorporation_date || payload.incorporationDate || '')
      .trim()
      .slice(0, 40),
    roc: String(payload.roc || '').trim().slice(0, 100),
    registeredAddress: String(payload.registered_address || payload.registeredAddress || '')
      .trim()
      .slice(0, 400),
    annualTurnover: turnoverMentions[0] || '',
    turnoverMentions,
    emails,
    phones,
    linkedinCompanyUrls: linkedinSignals.companyUrls.slice(0, 4),
    linkedinProfileUrls: linkedinSignals.profileUrls.slice(0, 8),
    googleBusinessUrls: googleBusinessUrls.slice(0, 4),
    contactPageUrl,
    people: people.slice(0, 8),
    directors: directors.slice(0, 8),
    sourceUrls,
    rawSummary: summaryParts.join(' | ').slice(0, 1500),
  };
}

// Strict single-instance lock: guarantees at most ONE TinyFish browser agent runs at a time server-wide.
let tinyFishQueueTail: Promise<void> = Promise.resolve();
let tinyFishActiveCount = 0;

export function getTinyFishActiveCount(): number {
  return tinyFishActiveCount;
}

export async function runWithTinyFishSingleInstance<T>(task: () => Promise<T>): Promise<T> {
  const prev = tinyFishQueueTail;
  let release!: () => void;
  tinyFishQueueTail = new Promise<void>((resolve) => {
    release = resolve;
  });

  await prev;
  tinyFishActiveCount += 1;
  try {
    return await task();
  } finally {
    tinyFishActiveCount -= 1;
    release();
  }
}

function buildTinyFishGoal(targetUrl: string, companyName: string, locationHint: string): string {
  return `You are on ${targetUrl} for Indian company "${companyName}"${locationHint ? ` (${locationHint})` : ''}. Stay fast: read this page and its footer first, and visit at most ONE linked Contact or Terms page if legal name or contact details are missing. Do NOT browse more than 2 pages total. Never guess or fabricate a CIN, DIN, email, or phone. Return ONLY a strict JSON object:
{
  "legal_name": "registered legal entity name ending in Private Limited, Pvt. Ltd., Limited, LLP, or OPC if explicitly shown, else empty string",
  "legal_name_source_url": "exact page URL where legal_name appeared",
  "cin": "exact 21-character Indian CIN if explicitly printed, else empty string",
  "cin_source_url": "exact page URL where CIN appeared",
  "llpin": "exact LLPIN (AAA-1234) if explicitly printed, else empty string",
  "gstin": "exact 15-character GSTIN if explicitly printed, else empty string",
  "company_status": "",
  "registered_address": "registered or office address if shown",
  "annual_turnover": "annual turnover if stated else empty string",
  "contact_page_url": "exact Contact Us page URL if found",
  "emails": ["verified emails on page"],
  "phones": ["verified phone or WhatsApp numbers on page"],
  "linkedin_company_url": "official LinkedIn company page URL if linked",
  "google_business_url": "Google Maps or Google Business URL if linked",
  "directors": [{"name": "", "din": "", "designation": ""}],
  "people": [{"fullName": "", "title": "", "email": "", "phone": "", "linkedinUrl": ""}]
}`;
}

export interface TinyFishDiagnosticResult {
  ok: boolean;
  configured: boolean;
  domain: string;
  runId?: string;
  status?: string;
  stepsCount?: number;
  httpStatus: number;
  latencyMs: number;
  result: TinyFishEnrichmentResult | null;
  message: string;
}

/**
 * Executes exactly one TinyFish Web Agent run (serialized via the 1-instance lock)
 * using POST /v1/automation/run-async + GET /v1/runs/{run_id} polling,
 * returning structured diagnostics without ever leaking the API key.
 */
export async function runSingleTinyFishDiagnostic(params: {
  domain: string;
  companyName?: string;
  location?: string;
  timeoutMs?: number;
  apiKey?: string;
}): Promise<TinyFishDiagnosticResult> {
  const apiKey = getTinyFishApiKey(params.apiKey);
  const domain = normalizeDomain(params.domain);
  if (!apiKey) {
    return {
      ok: false,
      configured: false,
      domain,
      httpStatus: 0,
      latencyMs: 0,
      result: null,
      message: 'TINYFISH_API_KEY is not configured. Paste a key in AI & Enrichment Settings or configure server Secrets.',
    };
  }
  if (!domain) {
    return {
      ok: false,
      configured: true,
      domain: '',
      httpStatus: 400,
      latencyMs: 0,
      result: null,
      message: 'Please provide a valid public domain (for example, razorpay.com).',
    };
  }

  return runWithTinyFishSingleInstance(async () => {
    const start = Date.now();
    const maxWaitMs = params.timeoutMs ?? 90_000;
    const targetUrl = `https://${domain}`;
    const companyName = (params.companyName || domain).trim();
    const locationHint = (params.location || '').trim();
    const goal = buildTinyFishGoal(targetUrl, companyName, locationHint);

    try {
      // Step 1: Enqueue single TinyFish run via /v1/automation/run-async
      const submitRes = await safeFetch(
        TINYFISH_RUN_ASYNC_ENDPOINT,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-API-Key': apiKey,
          },
          body: JSON.stringify({
            url: targetUrl,
            goal,
          }),
        },
        15_000,
      );

      if (!submitRes.ok) {
        const latencyMs = Date.now() - start;
        const errBody = redactSecret((await submitRes.text().catch(() => '')).slice(0, 260), [apiKey]);
        return {
          ok: false,
          configured: true,
          domain,
          httpStatus: submitRes.status,
          latencyMs,
          result: null,
          message: `TinyFish submit failed (HTTP ${submitRes.status})${errBody ? `: ${errBody}` : ''}`,
        };
      }

      const submitJson = (await submitRes.json()) as {
        run_id?: string;
        id?: string;
        error?: unknown;
      };
      const runId = String(submitJson.run_id || submitJson.id || '').trim();
      if (!runId) {
        const latencyMs = Date.now() - start;
        return {
          ok: false,
          configured: true,
          domain,
          httpStatus: submitRes.status,
          latencyMs,
          result: null,
          message: 'TinyFish did not return a run_id.',
        };
      }

      // Step 2: Poll GET /v1/runs/{run_id} until terminal state or timeout
      let lastStatus = 'PENDING';
      let lastSteps: number | undefined;
      let lastHttpStatus = 200;

      while (Date.now() - start < maxWaitMs) {
        await new Promise((r) => setTimeout(r, 2500));

        const pollRes = await safeFetch(
          `${TINYFISH_RUNS_BASE_URL}/${encodeURIComponent(runId)}`,
          {
            method: 'GET',
            headers: {
              Accept: 'application/json',
              'X-API-Key': apiKey,
            },
          },
          12_000,
        );

        lastHttpStatus = pollRes.status;
        if (!pollRes.ok) {
          continue;
        }

        const runJson = (await pollRes.json()) as {
          status?: string;
          num_of_steps?: number | null;
          result?: unknown;
          resultJson?: unknown;
          error?: { message?: string; code?: string } | string | null;
        };

        lastStatus = String(runJson.status || '').toUpperCase() || 'RUNNING';
        if (typeof runJson.num_of_steps === 'number') {
          lastSteps = runJson.num_of_steps;
        }

        if (lastStatus === 'COMPLETED') {
          const latencyMs = Date.now() - start;
          const parsed = parseTinyFishEnrichmentResult(runJson, targetUrl);
          if (!parsed) {
            return {
              ok: false,
              configured: true,
              domain,
              runId,
              status: lastStatus,
              stepsCount: lastSteps,
              httpStatus: lastHttpStatus,
              latencyMs,
              result: null,
              message: `TinyFish run ${runId} completed in ${(latencyMs / 1000).toFixed(1)}s, but no structured entity or contact fields were extracted.`,
            };
          }
          logTechEvent({
            subsystem: 'bot',
            level: 'info',
            provider: 'tinyfish',
            domain,
            durationMs: latencyMs,
            status: lastHttpStatus,
            message: `TinyFish Web Agent completed for ${domain}${lastSteps ? ` (${lastSteps} steps)` : ''}`,
          });
          return {
            ok: true,
            configured: true,
            domain,
            runId,
            status: lastStatus,
            stepsCount: lastSteps,
            httpStatus: lastHttpStatus,
            latencyMs,
            result: parsed,
            message: `TinyFish completed in ${(latencyMs / 1000).toFixed(1)}s${lastSteps ? ` (${lastSteps} steps)` : ''} — ${parsed.rawSummary || 'data extracted'}.`,
          };
        }

        if (lastStatus === 'FAILED' || lastStatus === 'CANCELLED' || lastStatus === 'ERROR') {
          const latencyMs = Date.now() - start;
          const errDetail =
            typeof runJson.error === 'string'
              ? runJson.error
              : runJson.error && typeof runJson.error === 'object'
                ? `${runJson.error.code || ''} ${runJson.error.message || ''}`.trim()
                : '';
          return {
            ok: false,
            configured: true,
            domain,
            runId,
            status: lastStatus,
            stepsCount: lastSteps,
            httpStatus: lastHttpStatus,
            latencyMs,
            result: null,
            message: `TinyFish run ${lastStatus}${errDetail ? `: ${redactSecret(errDetail, [apiKey])}` : ''}`,
          };
        }
      }

      const latencyMs = Date.now() - start;
      // Auto-cancel timed-out run so the single TinyFish slot is never left clogged
      try {
        await safeFetch(
          `${TINYFISH_RUNS_BASE_URL}/${encodeURIComponent(runId)}/cancel`,
          {
            method: 'POST',
            headers: {
              Accept: 'application/json',
              'X-API-Key': apiKey,
            },
          },
          6_000,
        );
      } catch {
        // Non-fatal cleanup
      }
      return {
        ok: false,
        configured: true,
        domain,
        runId,
        status: lastStatus,
        stepsCount: lastSteps,
        httpStatus: lastHttpStatus,
        latencyMs,
        result: null,
        message: `TinyFish run ${runId} was still ${lastStatus} after ${Math.round(latencyMs / 1000)}s and was auto-cancelled to keep your single-instance slot free.`,
      };
    } catch (err) {
      const latencyMs = Date.now() - start;
      const safeErr = redactSecret(err instanceof Error ? err.message : String(err), [apiKey]);
      return {
        ok: false,
        configured: true,
        domain,
        httpStatus: 0,
        latencyMs,
        result: null,
        message: `TinyFish request failed: ${safeErr}`,
      };
    }
  });
}

/**
 * Optional Stage 3 browser-agent connector: TinyFish Web Agent API.
 * Enforces strictly 1 concurrent TinyFish instance server-wide and only runs when TINYFISH_API_KEY is set.
 */
export async function enrichLeadWithTinyFish(params: {
  domain: string;
  companyName: string;
  location?: string;
  timeoutMs?: number;
}): Promise<TinyFishEnrichmentResult | null> {
  const diag = await runSingleTinyFishDiagnostic({
    ...params,
    timeoutMs: params.timeoutMs ?? 45_000,
  });
  return diag.ok ? diag.result : null;
}

