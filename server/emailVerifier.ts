import dns from 'node:dns/promises';
import net from 'node:net';
import type { EmailConfidence } from '../src/shared/types.ts';
import {
  DIRECTORY_DOMAINS,
  NEWS_MEDIA_AND_EDITORIAL_DOMAINS,
  normalizeDomain,
} from './domain.ts';
import { isBlockedIpAddress, safeFetch } from './ssrf.ts';
import { logTechEvent } from './techLogger.ts';

const DISPOSABLE_EMAIL_DOMAINS = new Set([
  'mailinator.com',
  'guerrillamail.com',
  'guerrillamail.net',
  'guerrillamail.org',
  '10minutemail.com',
  'tempmail.com',
  'temp-mail.org',
  'yopmail.com',
  'trashmail.com',
  'sharklasers.com',
  'getnada.com',
  'maildrop.cc',
  'dispostable.com',
  'throwawaymail.com',
  'mintemail.com',
  'fakeinbox.com',
  'burnermail.io',
]);

const THIRD_PARTY_SAAS_INFRA_DOMAINS = new Set([
  'sentry.io',
  'wixpress.com',
  'wix.com',
  'squarespace.com',
  'godaddy.com',
  'wpengine.com',
  'intercom.io',
  'intercom-mail.com',
  'zendesk.com',
  'freshdesk.com',
  'freshworks.com',
  'hsforms.com',
  'typeform.com',
  'calendly.com',
  'mailchimp.com',
  'sendgrid.net',
  'mailgun.org',
  'klaviyo.com',
  'postmarkapp.com',
  'sparkpostmail.com',
  'amazonses.com',
  'fontawesome.com',
  'netlify.com',
  'vercel.com',
  'herokuapp.com',
  'render.com',
  'weebly.com',
  'jimdo.com',
  'hostinger.com',
  'bluehost.com',
  'siteground.com',
  'namecheap.com',
  'bigrock.in',
  'privaterelay.appleid.com',
  'duckduckgo.com',
  'bing.com',
  'thecompanycheck.com',
  'tradeindia.com',
  'indiehackers.com',
  'myshopify.com',
  'email.com',
]);

const HIGH_BOUNCE_SYSTEM_LOCALPARTS = new Set([
  'noreply',
  'no-reply',
  'no_reply',
  'donotreply',
  'do-not-reply',
  'do_not_reply',
  'mailer-daemon',
  'postmaster',
  'hostmaster',
  'webmaster',
  'bounce',
  'bounces',
  'dmarc',
  'spf',
  'dkim',
  'abuse',
  'unsubscribe',
  'optout',
  'autoresponder',
  'autoreply',
  'root',
  'daemon',
  'null',
  'devnull',
  'void',
  'example',
  'test',
  'testing',
  'demo',
  'sample',
  'user',
  'username',
  'yourname',
  'your.name',
  'your-name',
  'first.last',
  'firstname.lastname',
  'john.doe',
  'jane.doe',
  'name',
  'email',
  'you',
  'abc',
  'xyz',
  '123',
  'placeholder',
  'fake',
  'dummy',
  'spam',
  'junk',
  'trash',
  'temp',
  'wordpress',
  'wix',
  'dummyuser',
]);

const LOW_PRIORITY_COMPLIANCE_LOCALPARTS = new Set([
  'privacy',
  'gdpr',
  'dpo',
  'dmca',
  'copyright',
  'security',
  'bugbounty',
  'vulnerability',
  'compliance',
  'notifications',
  'alerts',
  'billing-noreply',
]);

export const FREE_WEBMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'yahoo.co.in',
  'yahoo.in',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'icloud.com',
  'me.com',
  'proton.me',
  'protonmail.com',
  'rediffmail.com',
  'zohomail.in',
  'aol.com',
]);

const GENERIC_DESK_LOCALPARTS = new Set([
  'hello',
  'info',
  'contact',
  'sales',
  'support',
  'founders',
  'founder',
  'team',
  'hi',
  'office',
  'connect',
  'enquiries',
  'enquiry',
  'inquiries',
  'inquiry',
  'business',
  'partnerships',
  'partners',
  'marketing',
  'growth',
  'admin',
  'careers',
  'hr',
  'help',
  'desk',
]);

const ASSET_EXTENSION_RE =
  /\.(?:png|jpe?g|gif|svg|webp|ico|css|js|mjs|cjs|map|woff2?|ttf|eot|pdf|zip|mp4|mp3)$/i;

const MX_CACHE = new Map<string, { mxValid: boolean; mxHosts: string[]; expiresAt: number }>();
const MX_CACHE_TTL_MS = 10 * 60 * 1000;

let port25BlockedUntil = 0;
let consecutivePort25TransportFailures = 0;

export function cleanEmailCandidate(raw: string): string {
  let clean = String(raw || '')
    .trim()
    .replace(/^mailto:/i, '')
    .split('?')[0]
    .toLowerCase()
    .trim();
  try {
    clean = decodeURIComponent(clean);
  } catch {
    // keep raw string if percent-encoding is partial
  }
  clean = clean
    .replace(/^(?:u003[ce]|%20)+/i, '')
    .replace(/^[<("'`.,;:]+|[>)"'`.,;:]+$/g, '')
    .trim();
  return clean;
}

export function isLikelyBounceOrNoiseEmail(rawEmail: string): boolean {
  const email = cleanEmailCandidate(rawEmail);
  if (!email || email.length > 140) return true;
  if (ASSET_EXTENSION_RE.test(email)) return true;

  const atIdx = email.indexOf('@');
  if (atIdx <= 0 || atIdx !== email.lastIndexOf('@')) return true;

  const localPart = email.slice(0, atIdx);
  const hostPart = email.slice(atIdx + 1);

  if (!localPart || localPart.length > 64) return true;
  if (localPart.startsWith('.') || localPart.endsWith('.') || localPart.includes('..')) return true;
  if (!/^[a-z0-9._%+-]+$/i.test(localPart)) return true;

  if (!hostPart || hostPart.length > 253 || !hostPart.includes('.')) return true;
  if (hostPart.startsWith('.') || hostPart.endsWith('.') || hostPart.includes('..')) return true;
  if (net.isIP(hostPart)) return true;
  if (!/^[a-z0-9.-]+\.[a-z]{2,24}$/i.test(hostPart)) return true;

  if (
    HIGH_BOUNCE_SYSTEM_LOCALPARTS.has(localPart) ||
    localPart.startsWith('noreply') ||
    localPart.startsWith('no-reply') ||
    localPart.startsWith('donotreply') ||
    localPart.startsWith('do-not-reply') ||
    localPart.startsWith('bounce') ||
    localPart.endsWith('.noreply') ||
    localPart.endsWith('-noreply')
  ) {
    return true;
  }

  const rootDomain = normalizeDomain(hostPart);
  if (!rootDomain) return true;

  if (
    hostPart.endsWith('users.noreply.github.com') ||
    DISPOSABLE_EMAIL_DOMAINS.has(hostPart) ||
    DISPOSABLE_EMAIL_DOMAINS.has(rootDomain) ||
    THIRD_PARTY_SAAS_INFRA_DOMAINS.has(hostPart) ||
    THIRD_PARTY_SAAS_INFRA_DOMAINS.has(rootDomain) ||
    DIRECTORY_DOMAINS.has(rootDomain) ||
    NEWS_MEDIA_AND_EDITORIAL_DOMAINS.has(rootDomain)
  ) {
    return true;
  }

  return false;
}

export function isGenericDeskEmail(rawEmail: string): boolean {
  const email = cleanEmailCandidate(rawEmail);
  const local = email.split('@')[0] || '';
  return GENERIC_DESK_LOCALPARTS.has(local) || LOW_PRIORITY_COMPLIANCE_LOCALPARTS.has(local);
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
        return (parts[parts.length - 1] || '').replace(/\.$/, '').toLowerCase();
      })
      .filter((h) => h && h !== '.')
      .slice(0, 8);
    return { mxValid: hosts.length > 0, mxHosts: hosts };
  } catch {
    return { mxValid: false, mxHosts: [] };
  }
}

export async function resolveMxSafe(
  rawDomain: string,
): Promise<{ mxValid: boolean; mxHosts: string[] }> {
  const cleanDomain = normalizeDomain(rawDomain);
  if (!cleanDomain) return { mxValid: false, mxHosts: [] };

  const cached = MX_CACHE.get(cleanDomain);
  if (cached && cached.expiresAt > Date.now()) {
    return { mxValid: cached.mxValid, mxHosts: cached.mxHosts };
  }

  let result: { mxValid: boolean; mxHosts: string[] } = { mxValid: false, mxHosts: [] };
  try {
    const records = await dns.resolveMx(cleanDomain);
    const hosts = (records || [])
      .sort((a, b) => a.priority - b.priority)
      .map((r) => String(r.exchange || '').replace(/\.$/, '').toLowerCase())
      .filter((h) => h && h !== '.')
      .slice(0, 8);
    if (hosts.length > 0) {
      result = { mxValid: true, mxHosts: hosts };
    }
  } catch {
    // Fallback to Google DNS-over-HTTPS MX lookup
  }

  if (!result.mxValid) {
    result = await resolveMxWithGoogleDoh(cleanDomain);
  }

  if (MX_CACHE.size > 500) {
    const firstKey = MX_CACHE.keys().next().value;
    if (firstKey) MX_CACHE.delete(firstKey);
  }
  MX_CACHE.set(cleanDomain, { ...result, expiresAt: Date.now() + MX_CACHE_TTL_MS });
  return result;
}

export type SmtpProbeStatus = 'valid' | 'invalid' | 'catch_all' | 'unknown';

const RECIPIENT_INVALID_RE =
  /user unknown|no such user|does not exist|doesn't exist|mailbox (?:not found|unavailable|disabled|does not exist)|unknown user|invalid (?:user|recipient|mailbox|address)|recipient (?:address )?rejected|no mailbox|account (?:disabled|inactive|not found)|5\.1\.1|5\.1\.2|5\.1\.3|5\.1\.10/i;

const TRANSPORT_BLOCK_RE =
  /spamhaus|blocklist|blacklist|rbl|sorbs|barracuda|client host .* blocked|access denied|service unavailable|relaying denied|relay access denied|try again later|greylist|rate limit|too many/i;

async function sendSmtpDialog(params: {
  ip: string;
  email: string;
  probeEmail: string;
  timeoutMs: number;
}): Promise<SmtpProbeStatus> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: params.ip, port: 25 });
    let finished = false;
    let stage: 'greeting' | 'ehlo' | 'mail' | 'rcpt' | 'probe_rcpt' | 'quit' = 'greeting';
    let buffer = '';
    let targetRcptAccepted = false;

    const done = (status: SmtpProbeStatus) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try {
        socket.write('QUIT\r\n');
      } catch {
        // ignore write errors during close
      }
      socket.destroy();
      resolve(status);
    };

    const timer = setTimeout(() => {
      consecutivePort25TransportFailures += 1;
      if (consecutivePort25TransportFailures >= 2) {
        port25BlockedUntil = Date.now() + 10 * 60 * 1000;
      }
      done('unknown');
    }, params.timeoutMs);

    socket.on('error', (err: NodeJS.ErrnoException) => {
      if (
        err?.code === 'ECONNREFUSED' ||
        err?.code === 'EACCES' ||
        err?.code === 'ETIMEDOUT' ||
        err?.code === 'EHOSTUNREACH' ||
        err?.code === 'ENETUNREACH'
      ) {
        consecutivePort25TransportFailures += 1;
        if (consecutivePort25TransportFailures >= 2) {
          port25BlockedUntil = Date.now() + 10 * 60 * 1000;
        }
      }
      done('unknown');
    });

    socket.on('close', () => done('unknown'));

    const handleSmtpLine = (fullResponse: string) => {
      const code = Number.parseInt(fullResponse.slice(0, 3), 10);
      if (Number.isNaN(code)) return;

      // Successful TCP/SMTP banner proves outbound port 25 works
      if (stage === 'greeting') {
        consecutivePort25TransportFailures = 0;
        if (code >= 200 && code < 400) {
          stage = 'ehlo';
          socket.write('EHLO jiovantage.local\r\n');
        } else {
          done('unknown');
        }
        return;
      }

      if (stage === 'ehlo') {
        if (code >= 200 && code < 400) {
          stage = 'mail';
          socket.write('MAIL FROM:<verify@jiovantage.local>\r\n');
        } else {
          done('unknown');
        }
        return;
      }

      if (stage === 'mail') {
        if (code >= 200 && code < 400) {
          stage = 'rcpt';
          socket.write(`RCPT TO:<${params.email}>\r\n`);
        } else {
          done('unknown');
        }
        return;
      }

      if (stage === 'rcpt') {
        if (code === 250 || code === 251) {
          targetRcptAccepted = true;
          stage = 'probe_rcpt';
          socket.write(`RCPT TO:<${params.probeEmail}>\r\n`);
          return;
        }
        if (
          (code === 550 || code === 551 || code === 553 || code === 554) &&
          RECIPIENT_INVALID_RE.test(fullResponse) &&
          !TRANSPORT_BLOCK_RE.test(fullResponse)
        ) {
          done('invalid');
          return;
        }
        done('unknown');
        return;
      }

      if (stage === 'probe_rcpt') {
        if (code === 250 || code === 251) {
          done('catch_all');
          return;
        }
        if (
          (code === 550 || code === 551 || code === 553 || code === 554) &&
          !TRANSPORT_BLOCK_RE.test(fullResponse)
        ) {
          done(targetRcptAccepted ? 'valid' : 'unknown');
          return;
        }
        done('unknown');
      }
    };

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      const completedBlock: string[] = [];
      for (const line of lines) {
        if (!line) continue;
        completedBlock.push(line);
        // SMTP multi-line responses use `-` after 3-digit code; final line uses space
        if (/^\d{3}(?:\s|$)/.test(line)) {
          const text = completedBlock.join(' ');
          completedBlock.length = 0;
          handleSmtpLine(text);
          if (finished) break;
        }
      }
    });
  });
}

export async function probeSmtpMailbox(
  rawEmail: string,
  mxHosts: string[],
  timeoutMs = 2200,
): Promise<SmtpProbeStatus> {
  if (Date.now() < port25BlockedUntil) return 'unknown';
  const email = cleanEmailCandidate(rawEmail);
  if (!email || !mxHosts || mxHosts.length === 0) return 'unknown';
  const emailDomain = email.split('@')[1];
  if (!emailDomain) return 'unknown';

  const primaryMx = mxHosts[0];
  let safeIp = '';
  try {
    const resolved = await dns.lookup(primaryMx, { family: 4 });
    if (!resolved?.address || isBlockedIpAddress(resolved.address)) {
      return 'unknown';
    }
    safeIp = resolved.address;
  } catch {
    return 'unknown';
  }

  const probeEmail = `jv_bounce_probe_${Math.random().toString(36).slice(2, 10)}@${emailDomain}`;
  return sendSmtpDialog({ ip: safeIp, email, probeEmail, timeoutMs });
}

export type EmailSourceTier =
  | 'api_verified'
  | 'site_mailto'
  | 'site_text'
  | 'forum_directory'
  | 'wayback_archive'
  | 'ai_grounded'
  | 'mca_record';

export interface EmailVerificationInput {
  leadDomain: string;
  siteMailtoEmails?: string[];
  siteTextEmails?: string[];
  tinyFishEmails?: string[];
  waybackEmails?: string[];
  forumEmails?: string[];
  aiEmails?: string[];
  hasSearchGrounding?: boolean;
  hunterEmails?: Array<{ email: string; status: EmailConfidence }>;
  getLeadsEmails?: Array<{ email: string; status: EmailConfidence }>;
  mcaEmail?: string;
  skipSmtpProbe?: boolean;
  mxLookup?: (domain: string) => Promise<{ mxValid: boolean; mxHosts: string[] }>;
}

export interface VerifiedEmailRecord {
  email: string;
  domain: string;
  matchesLeadDomain: boolean;
  mxValid: boolean;
  confidence: EmailConfidence;
  sourceTier: EmailSourceTier;
  smtpStatus: SmtpProbeStatus;
  reason: string;
}

export interface EmailVerificationBundle {
  companyEmails: string[];
  byEmail: Map<string, VerifiedEmailRecord>;
  rejected: Array<{ email: string; reason: string }>;
}

const SOURCE_TIER_SCORE: Record<EmailSourceTier, number> = {
  api_verified: 60,
  site_mailto: 55,
  site_text: 45,
  forum_directory: 30,
  ai_grounded: 25,
  wayback_archive: 18,
  mca_record: 12,
};

/**
 * Validates, domain-scopes, MX-checks (per email domain), optional-SMTP-probes,
 * and ranks candidate emails so stale/guessed/off-domain/nonexistent addresses do not bounce.
 */
export async function verifyAndRankLeadEmails(
  input: EmailVerificationInput,
): Promise<EmailVerificationBundle> {
  const leadRoot = normalizeDomain(input.leadDomain);
  const mxResolver = input.mxLookup || resolveMxSafe;

  const candidateMap = new Map<
    string,
    {
      email: string;
      sourceTier: EmailSourceTier;
      apiStatus?: EmailConfidence;
      observedOnSite: boolean;
    }
  >();

  const rejected: Array<{ email: string; reason: string }> = [];

  const register = (
    raw: string,
    sourceTier: EmailSourceTier,
    opts: { apiStatus?: EmailConfidence; observedOnSite?: boolean } = {},
  ) => {
    const email = cleanEmailCandidate(raw);
    if (!email) return;
    if (isLikelyBounceOrNoiseEmail(email)) {
      rejected.push({ email, reason: 'Blocked placeholder/system/platform domain' });
      return;
    }
    const emailHost = email.split('@')[1] || '';
    const emailRoot = normalizeDomain(emailHost);
    const sameDomain = Boolean(leadRoot && emailRoot === leadRoot);
    const isFreeWebmail = FREE_WEBMAIL_DOMAINS.has(emailHost) || FREE_WEBMAIL_DOMAINS.has(emailRoot);

    // Filter out off-domain corporate emails from noisy sources (forum snippets, unverified AI, MCA CA firms)
    if (!sameDomain && !isFreeWebmail) {
      const trustedExternalSource =
        sourceTier === 'api_verified' ||
        sourceTier === 'site_mailto';
      if (!trustedExternalSource) {
        rejected.push({ email, reason: `Off-domain address (${emailRoot || emailHost}) excluded` });
        return;
      }
    }

    // Never accept free webmail guesses from AI/Wayback if not observed on site/forums/API
    if (!sameDomain && sourceTier === 'ai_grounded') {
      rejected.push({ email, reason: 'Unverified off-domain AI email rejected' });
      return;
    }

    const existing = candidateMap.get(email);
    if (!existing) {
      candidateMap.set(email, {
        email,
        sourceTier,
        apiStatus: opts.apiStatus,
        observedOnSite: Boolean(opts.observedOnSite),
      });
      return;
    }

    if (SOURCE_TIER_SCORE[sourceTier] > SOURCE_TIER_SCORE[existing.sourceTier]) {
      existing.sourceTier = sourceTier;
    }
    if (opts.observedOnSite) existing.observedOnSite = true;
    if (
      opts.apiStatus === 'verified' ||
      (opts.apiStatus === 'accept_all' && existing.apiStatus !== 'verified')
    ) {
      existing.apiStatus = opts.apiStatus;
    }
  };

  for (const h of input.hunterEmails || []) {
    register(h.email, h.status === 'verified' ? 'api_verified' : 'site_text', {
      apiStatus: h.status,
    });
  }
  for (const g of input.getLeadsEmails || []) {
    register(g.email, g.status === 'verified' ? 'api_verified' : 'site_text', {
      apiStatus: g.status,
    });
  }
  for (const e of input.siteMailtoEmails || []) {
    register(e, 'site_mailto', { observedOnSite: true });
  }
  for (const e of input.tinyFishEmails || []) {
    register(e, 'site_mailto', { observedOnSite: true });
  }
  for (const e of input.siteTextEmails || []) {
    register(e, 'site_text', { observedOnSite: true });
  }
  for (const e of input.forumEmails || []) {
    register(e, 'forum_directory');
  }
  for (const e of input.waybackEmails || []) {
    register(e, 'wayback_archive');
  }

  // Only allow AI-returned emails if they ALSO appeared in directly scraped sources OR grounded same-domain search
  for (const rawAi of input.aiEmails || []) {
    const clean = cleanEmailCandidate(rawAi);
    if (!clean) continue;
    const alreadyObserved = candidateMap.has(clean);
    if (alreadyObserved) continue;
    if (input.hasSearchGrounding) {
      register(clean, 'ai_grounded');
    } else {
      rejected.push({ email: clean, reason: 'Ungrounded AI email discarded' });
    }
  }

  if (input.mcaEmail) {
    register(input.mcaEmail, 'mca_record');
  }

  // Resolve MX per unique email domain
  const uniqueEmailDomains = Array.from(
    new Set(
      Array.from(candidateMap.values())
        .map((c) => normalizeDomain(c.email.split('@')[1] || '') || c.email.split('@')[1] || '')
        .filter(Boolean),
    ),
  );

  const mxMap = new Map<string, { mxValid: boolean; mxHosts: string[] }>();
  await Promise.all(
    uniqueEmailDomains.map(async (dom) => {
      mxMap.set(dom, await mxResolver(dom));
    }),
  );

  const provisional: Array<{
    email: string;
    domain: string;
    matchesLeadDomain: boolean;
    mxValid: boolean;
    mxHosts: string[];
    sourceTier: EmailSourceTier;
    apiStatus?: EmailConfidence;
    observedOnSite: boolean;
    isGenericDesk: boolean;
    isCompliance: boolean;
  }> = [];

  for (const cand of candidateMap.values()) {
    const host = cand.email.split('@')[1] || '';
    const dom = normalizeDomain(host) || host;
    const mx = mxMap.get(dom) || { mxValid: false, mxHosts: [] };
    if (!mx.mxValid) {
      rejected.push({ email: cand.email, reason: `Domain ${dom} has no valid MX record` });
      continue;
    }
    const local = cand.email.split('@')[0] || '';
    provisional.push({
      email: cand.email,
      domain: dom,
      matchesLeadDomain: Boolean(leadRoot && dom === leadRoot),
      mxValid: true,
      mxHosts: mx.mxHosts,
      sourceTier: cand.sourceTier,
      apiStatus: cand.apiStatus,
      observedOnSite: cand.observedOnSite,
      isGenericDesk: GENERIC_DESK_LOCALPARTS.has(local),
      isCompliance: LOW_PRIORITY_COMPLIANCE_LOCALPARTS.has(local),
    });
  }

  // Sort before SMTP probing so we only spend sockets on the top candidates
  provisional.sort((a, b) => {
    const domDiff = Number(b.matchesLeadDomain) - Number(a.matchesLeadDomain);
    if (domDiff !== 0) return domDiff;
    const tierDiff = SOURCE_TIER_SCORE[b.sourceTier] - SOURCE_TIER_SCORE[a.sourceTier];
    if (tierDiff !== 0) return tierDiff;
    const compDiff = Number(a.isCompliance) - Number(b.isCompliance);
    if (compDiff !== 0) return compDiff;
    const personDiff = Number(a.isGenericDesk) - Number(b.isGenericDesk);
    if (personDiff !== 0) return personDiff;
    return a.email.localeCompare(b.email);
  });

  const smtpResults = new Map<string, SmtpProbeStatus>();
  if (!input.skipSmtpProbe && provisional.length > 0 && Date.now() >= port25BlockedUntil) {
    const toProbe = provisional.slice(0, 5);
    await Promise.all(
      toProbe.map(async (item) => {
        const status = await probeSmtpMailbox(item.email, item.mxHosts, 2000);
        smtpResults.set(item.email, status);
      }),
    );
  }

  const byEmail = new Map<string, VerifiedEmailRecord>();
  const validRanked: VerifiedEmailRecord[] = [];

  for (const item of provisional) {
    const smtpStatus = smtpResults.get(item.email) || 'unknown';
    if (smtpStatus === 'invalid') {
      rejected.push({ email: item.email, reason: 'SMTP RCPT rejected mailbox (550 user unknown)' });
      continue;
    }

    let confidence: EmailConfidence = 'unverified';
    let reason = 'Observed in public records';

    if (item.apiStatus === 'accept_all' || smtpStatus === 'catch_all') {
      confidence = 'accept_all';
      reason =
        smtpStatus === 'catch_all'
          ? 'Domain accepts all mail (catch-all SMTP)'
          : 'Catch-all domain (API)';
    } else if (smtpStatus === 'valid') {
      confidence = 'verified';
      reason = 'SMTP RCPT & MX verified';
    } else if (item.apiStatus === 'verified') {
      confidence = 'verified';
      reason = 'Verified via enrichment API';
    } else if (
      (item.sourceTier === 'site_mailto' || item.sourceTier === 'site_text') &&
      item.matchesLeadDomain &&
      !item.isCompliance
    ) {
      confidence = 'verified';
      reason =
        item.sourceTier === 'site_mailto'
          ? 'Direct mailto: on official domain (MX valid)'
          : 'Published on official website (MX valid)';
    } else {
      confidence = 'unverified';
      reason =
        item.sourceTier === 'wayback_archive'
          ? 'Archived website copy (unverified current delivery)'
          : item.sourceTier === 'mca_record'
            ? 'MCA filing email (unverified)'
            : 'Public directory / snippet (unverified)';
    }

    const rec: VerifiedEmailRecord = {
      email: item.email,
      domain: item.domain,
      matchesLeadDomain: item.matchesLeadDomain,
      mxValid: item.mxValid,
      confidence,
      sourceTier: item.sourceTier,
      smtpStatus,
      reason,
    };
    byEmail.set(item.email, rec);
    validRanked.push(rec);
  }

  // Final ranking: verified > accept_all > unverified, domain-matched first, non-compliance first
  const confScore: Record<EmailConfidence, number> = {
    verified: 4,
    accept_all: 3,
    unverified: 2,
    no_match: 1,
    no_mx: 0,
  };

  validRanked.sort((a, b) => {
    const cDiff = confScore[b.confidence] - confScore[a.confidence];
    if (cDiff !== 0) return cDiff;
    const dDiff = Number(b.matchesLeadDomain) - Number(a.matchesLeadDomain);
    if (dDiff !== 0) return dDiff;
    const tDiff = SOURCE_TIER_SCORE[b.sourceTier] - SOURCE_TIER_SCORE[a.sourceTier];
    if (tDiff !== 0) return tDiff;
    return a.email.localeCompare(b.email);
  });

  if (rejected.length > 0 && leadRoot) {
    logTechEvent({
      subsystem: 'bot',
      level: 'info',
      domain: leadRoot,
      message: `Filtered ${rejected.length} high-bounce/ungrounded email(s) for ${leadRoot}`,
      details: rejected
        .slice(0, 8)
        .map((r) => `${r.email} (${r.reason})`)
        .join('; '),
    });
  }

  return {
    companyEmails: validRanked.map((r) => r.email).slice(0, 25),
    byEmail,
    rejected,
  };
}
