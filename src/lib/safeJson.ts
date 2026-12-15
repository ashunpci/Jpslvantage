import { getStoredPersonalKey } from '../shared/keyFormats.ts';
import type { FallbackProvider, ModelPolicyConfig } from '../shared/types.ts';

export class HtmlResponseError extends Error {
  readonly status: number;
  readonly htmlTitle: string;
  readonly finalUrl: string;

  constructor(message: string, details: { status: number; htmlTitle: string; finalUrl: string }) {
    super(message);
    this.name = 'HtmlResponseError';
    this.status = details.status;
    this.htmlTitle = details.htmlTitle;
    this.finalUrl = details.finalUrl;
  }
}

function extractHtmlTitle(rawHtml: string): string {
  const match = rawHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!match) return '';
  return match[1].replace(/\s+/g, ' ').trim().slice(0, 80);
}

function isHtmlPayload(trimmed: string, contentType: string): boolean {
  const lower = trimmed.toLowerCase();
  return (
    lower.startsWith('<!doctype') ||
    lower.startsWith('<html') ||
    lower.startsWith('<head') ||
    lower.startsWith('<body') ||
    trimmed.startsWith('<') ||
    (contentType.includes('text/html') && !trimmed.startsWith('{') && !trimmed.startsWith('['))
  );
}

export async function parseSafeJsonResponse<T>(res: Response, contextLabel: string): Promise<T> {
  const raw = await res.text();
  const trimmed = raw.trim();
  const contentType = (res.headers.get('content-type') || '').toLowerCase();

  if (isHtmlPayload(trimmed, contentType)) {
    const htmlTitle = extractHtmlTitle(trimmed);
    const titleHint = htmlTitle ? ` — page "${htmlTitle}"` : '';
    throw new HtmlResponseError(
      `${contextLabel} received HTML instead of JSON (HTTP ${res.status}${titleHint}). Check that the backend API server is running.`,
      {
        status: res.status,
        htmlTitle,
        finalUrl: res.url || '',
      },
    );
  }

  let parsed: unknown;
  try {
    parsed = trimmed ? JSON.parse(trimmed) : {};
  } catch {
    throw new Error(`${contextLabel} returned malformed JSON (HTTP ${res.status}).`);
  }

  if (!res.ok) {
    const errObj = parsed as { error?: string; message?: string };
    throw new Error(
      errObj?.error || errObj?.message || `${contextLabel} failed with HTTP ${res.status}.`,
    );
  }

  return parsed as T;
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Probes /api/health to verify the Express backend is returning JSON again
 * after an upstream proxy warmup/restart HTML page (HTTP 200).
 */
async function waitForBackendJsonReady(signal?: AbortSignal): Promise<boolean> {
  try {
    const healthRes = await fetch('/api/health', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal,
    });
    const ct = (healthRes.headers.get('content-type') || '').toLowerCase();
    if (!healthRes.ok || ct.includes('text/html')) return false;
    const text = (await healthRes.text()).trim();
    if (!text.startsWith('{')) return false;
    const data = JSON.parse(text) as { ok?: boolean };
    return Boolean(data?.ok);
  } catch {
    return false;
  }
}

export async function apiFetchJson<T>(
  url: string,
  options: {
    method?: 'GET' | 'POST';
    body?: Record<string, unknown>;
    modelPolicy?: Partial<ModelPolicyConfig>;
    explicitFallbackKey?: string;
    extraHeaders?: Record<string, string>;
    signal?: AbortSignal;
    retryBaseDelayMs?: number;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(options.extraHeaders || {}),
  };

  if (options.body) {
    headers['Content-Type'] = 'application/json';
  }

  if (options.explicitFallbackKey) {
    headers['x-fallback-api-key'] = options.explicitFallbackKey;
  } else if (options.modelPolicy?.fallbackEnabled) {
    const provider: FallbackProvider =
      options.modelPolicy.fallbackProvider === 'claude' ? 'claude' : 'gemini';
    const key = getStoredPersonalKey(provider);
    if (key) {
      headers['x-fallback-api-key'] = key;
    }
  }

  const method = options.method || (options.body ? 'POST' : 'GET');
  const bodyStr = options.body ? JSON.stringify(options.body) : undefined;
  const maxAttempts = 4;
  const baseDelay = options.retryBaseDelayMs ?? 1200;

  let lastError: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (options.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    try {
      const res = await fetch(url, {
        method,
        headers,
        body: bodyStr,
        credentials: 'same-origin',
        cache: 'no-store',
        signal: options.signal,
      });

      const isRetryableStatus =
        res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504;
      if (isRetryableStatus && attempt < maxAttempts - 1) {
        await sleepWithAbort(baseDelay * (attempt + 1), options.signal);
        continue;
      }

      return await parseSafeJsonResponse<T>(res, url);
    } catch (err) {
      if (options.signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        throw err;
      }
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isHtmlWarmup = err instanceof HtmlResponseError || /received HTML instead of JSON/i.test(msg);
      const isTransientNetwork =
        isHtmlWarmup ||
        err instanceof TypeError ||
        /failed to fetch|networkerror|load failed|502|503|504|429/i.test(msg);

      if (isTransientNetwork && attempt < maxAttempts - 1) {
        await sleepWithAbort(baseDelay * (attempt + 1), options.signal);
        if (isHtmlWarmup && url !== '/api/health') {
          const ready = await waitForBackendJsonReady(options.signal);
          if (!ready && !options.signal?.aborted) {
            await sleepWithAbort(Math.min(baseDelay, 1200), options.signal);
          }
        }
        continue;
      }
      throw err;
    }
  }

  throw lastError instanceof Error ? lastError : new Error(`${url} failed after retries.`);
}

export async function apiDownloadXlsx(payload: {
  leads: unknown[];
  contacts: unknown[];
}): Promise<void> {
  const fetchXlsx = () =>
    fetch('/api/export/xlsx', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

  let res = await fetchXlsx();
  let contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/html') || res.status === 502 || res.status === 503 || res.status === 504) {
    await sleepWithAbort(1500);
    await waitForBackendJsonReady();
    res = await fetchXlsx();
    contentType = (res.headers.get('content-type') || '').toLowerCase();
  }

  if (!res.ok || contentType.includes('text/html')) {
    await parseSafeJsonResponse(res, '/api/export/xlsx');
    return;
  }

  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = `jpsl-harvest-export-${new Date().toISOString().slice(0, 10)}.xlsx`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
}

export async function apiDownloadProductDoc(): Promise<void> {
  const fetchDoc = () =>
    fetch('/api/docs/product-feature-doc', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    });

  let res = await fetchDoc();
  let contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/html') || res.status === 502 || res.status === 503 || res.status === 504) {
    await sleepWithAbort(1500);
    await waitForBackendJsonReady();
    res = await fetchDoc();
    contentType = (res.headers.get('content-type') || '').toLowerCase();
  }

  if (!res.ok || contentType.includes('text/html')) {
    await parseSafeJsonResponse(res, '/api/docs/product-feature-doc');
    return;
  }

  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = 'Jio_Vantage_Product_Feature_Document.docx';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
}

