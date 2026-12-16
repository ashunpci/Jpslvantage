import dns from 'node:dns/promises';
import net from 'node:net';
import { logTechEvent } from './techLogger.ts';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata',
  '169.254.169.254',
  '0.0.0.0',
  '::1',
]);

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && parts[2] === 2) return true; // TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function isPrivateOrReservedIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === '::1' || normalized === '::') return true;
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // ULA fc00::/7
  if (
    normalized.startsWith('fe8') ||
    normalized.startsWith('fe9') ||
    normalized.startsWith('fea') ||
    normalized.startsWith('feb')
  ) {
    return true; // link-local fe80::/10
  }
  if (normalized.startsWith('ff')) return true; // multicast ff00::/8
  if (normalized.startsWith('::ffff:')) {
    const v4 = normalized.slice('::ffff:'.length);
    if (net.isIPv4(v4)) return isPrivateOrReservedIpv4(v4);
  }
  return false;
}

export function isBlockedIpAddress(ip: string): boolean {
  if (net.isIPv4(ip)) return isPrivateOrReservedIpv4(ip);
  if (net.isIPv6(ip)) return isPrivateOrReservedIpv6(ip);
  return true;
}

export async function assertSafeOutboundUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid outbound URL: ${rawUrl}`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Blocked non-HTTP protocol: ${parsed.protocol}`);
  }

  if (parsed.username || parsed.password) {
    throw new Error('Blocked URL containing embedded credentials');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    throw new Error(`Blocked internal or restricted hostname: ${host}`);
  }

  if (net.isIP(host)) {
    if (isBlockedIpAddress(host)) {
      throw new Error(`Blocked private or reserved IP address: ${host}`);
    }
    return parsed;
  }

  let addresses: { address: string; family: number }[];
  try {
    addresses = await dns.lookup(host, { all: true });
  } catch (err) {
    throw new Error(
      `DNS resolution failed for ${host}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (!addresses || addresses.length === 0) {
    throw new Error(`No DNS records resolved for ${host}`);
  }

  for (const record of addresses) {
    if (isBlockedIpAddress(record.address)) {
      throw new Error(`Blocked private/reserved resolved IP (${record.address}) for ${host}`);
    }
  }

  return parsed;
}

export async function safeFetch(
  rawUrl: string,
  init: RequestInit = {},
  timeoutMs = 8000,
  maxRedirects = 5,
): Promise<Response> {
  let currentUrl = rawUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const safeUrl = await assertSafeOutboundUrl(currentUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const startedAt = Date.now();
    try {
      const response = await fetch(safeUrl.toString(), {
        ...init,
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          ...(init.headers || {}),
        },
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) return response;
        try {
          await response.body?.cancel();
        } catch {
          // ignore body cancel error
        }
        currentUrl = new URL(location, safeUrl).toString();
        continue;
      }

      const durationMs = Date.now() - startedAt;
      logTechEvent({
        level: response.ok ? 'info' : 'warn',
        subsystem: 'bot',
        method: (init.method || 'GET').toUpperCase(),
        targetUrl: `${safeUrl.origin}${safeUrl.pathname}`,
        domain: safeUrl.hostname,
        status: response.status,
        durationMs,
        message: `Bot HTTP ${(init.method || 'GET').toUpperCase()} ${safeUrl.hostname}${safeUrl.pathname} -> ${response.status}`,
      });

      return response;
    } catch (fetchErr) {
      const durationMs = Date.now() - startedAt;
      logTechEvent({
        level: 'warn',
        subsystem: 'bot',
        method: (init.method || 'GET').toUpperCase(),
        targetUrl: `${safeUrl.origin}${safeUrl.pathname}`,
        domain: safeUrl.hostname,
        durationMs,
        message: `Bot HTTP ${(init.method || 'GET').toUpperCase()} ${safeUrl.hostname}${safeUrl.pathname} failed`,
        details: fetchErr instanceof Error ? fetchErr.message : String(fetchErr),
      });
      throw fetchErr;
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error(`Too many redirects while fetching ${rawUrl}`);
}

/**
 * Reads a Response body as UTF-8 text with both a strict byte cap and read timeout,
 * preventing multi-megabyte HTML payloads or slow trickle streams from stalling
 * or crashing the Node.js crawler process.
 */
export async function readResponseTextBounded(
  response: Response,
  maxBytes = 1_500_000,
  timeoutMs = 6000,
): Promise<string> {
  if (!response.body) {
    const fallbackText = await response.text();
    return fallbackText.length > maxBytes ? fallbackText.slice(0, maxBytes) : fallbackText;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const chunks: string[] = [];
  let totalBytes = 0;
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    reader.cancel().catch(() => {});
  }, timeoutMs);

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done || timedOut) break;
      if (!value || value.byteLength === 0) continue;

      const remaining = maxBytes - totalBytes;
      if (remaining <= 0) {
        reader.cancel().catch(() => {});
        break;
      }

      if (value.byteLength > remaining) {
        chunks.push(decoder.decode(value.subarray(0, remaining), { stream: false }));
        totalBytes += remaining;
        reader.cancel().catch(() => {});
        break;
      }

      chunks.push(decoder.decode(value, { stream: true }));
      totalBytes += value.byteLength;
    }
    if (!timedOut && totalBytes < maxBytes) {
      chunks.push(decoder.decode());
    }
  } catch {
    // Return any partial text already decoded before abort/timeout
  } finally {
    clearTimeout(timer);
    try {
      reader.releaseLock();
    } catch {
      // ignore release errors
    }
  }

  return chunks.join('');
}

