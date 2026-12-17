import { getStoredPersonalKey, getStoredPrimaryApiKey } from '../shared/keyFormats.ts';
import {
  getDisabledEnrichmentProviders,
  getStoredEnrichmentKey,
  isEnrichmentProviderEnabled,
} from '../shared/enrichmentKeys.ts';
import type {
  BackgroundJobProgress,
  BackgroundJobSnapshot,
  BackgroundJobsListResponse,
  FallbackProvider,
  McpConnectorRecord,
  ModelPolicyConfig,
} from '../shared/types.ts';
import { getMcpConnectorToken } from './mcpSecrets.ts';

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
    method?: 'GET' | 'POST' | 'DELETE';
    body?: Record<string, unknown>;
    modelPolicy?: Partial<ModelPolicyConfig>;
    explicitFallbackKey?: string;
    extraHeaders?: Record<string, string>;
    signal?: AbortSignal;
    retryBaseDelayMs?: number;
    maxAttempts?: number;
    timeoutMs?: number;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(options.extraHeaders || {}),
  };

  if (options.body) {
    headers['Content-Type'] = 'application/json';
  }

  const primaryKey = getStoredPrimaryApiKey();
  if (primaryKey) {
    headers['x-primary-api-key'] = primaryKey;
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

  const tinyfishKey = isEnrichmentProviderEnabled('tinyfish') ? getStoredEnrichmentKey('tinyfish') : '';
  const getleadsKey = isEnrichmentProviderEnabled('getleads') ? getStoredEnrichmentKey('getleads') : '';
  const hunterKey = isEnrichmentProviderEnabled('hunter') ? getStoredEnrichmentKey('hunter') : '';
  if (tinyfishKey && !headers['x-tinyfish-api-key']) headers['x-tinyfish-api-key'] = tinyfishKey;
  if (getleadsKey && !headers['x-getleads-api-key']) headers['x-getleads-api-key'] = getleadsKey;
  if (hunterKey && !headers['x-hunter-api-key']) headers['x-hunter-api-key'] = hunterKey;
  const disabledEnrichers = getDisabledEnrichmentProviders();
  if (disabledEnrichers.length > 0 && !headers['x-enrichment-disabled']) {
    headers['x-enrichment-disabled'] = disabledEnrichers.join(',');
  }

  let finalBody = options.body;
  if (finalBody && typeof finalBody === 'object' && !('primaryApiKey' in finalBody) && primaryKey) {
    finalBody = { ...finalBody, primaryApiKey: primaryKey };
  }

  const method = options.method || (finalBody ? 'POST' : 'GET');
  const bodyStr = finalBody ? JSON.stringify(finalBody) : undefined;
  const maxAttempts = Math.max(1, Math.min(6, options.maxAttempts ?? 4));
  const baseDelay = options.retryBaseDelayMs ?? 1200;
  const perAttemptTimeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0 ? options.timeoutMs : 0;

  let lastError: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (options.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    let attemptController: AbortController | undefined;
    let attemptTimer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const onParentAbort = () => attemptController?.abort();

    if (perAttemptTimeoutMs > 0) {
      attemptController = new AbortController();
      if (options.signal) {
        options.signal.addEventListener('abort', onParentAbort, { once: true });
      }
      attemptTimer = setTimeout(() => {
        timedOut = true;
        attemptController?.abort();
      }, perAttemptTimeoutMs);
    }

    try {
      const res = await fetch(url, {
        method,
        headers,
        body: bodyStr,
        credentials: 'same-origin',
        cache: 'no-store',
        signal: attemptController ? attemptController.signal : options.signal,
      });

      const isRetryableStatus =
        res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504;
      if (isRetryableStatus && attempt < maxAttempts - 1) {
        await sleepWithAbort(baseDelay * (attempt + 1), options.signal);
        continue;
      }

      return await parseSafeJsonResponse<T>(res, url);
    } catch (err) {
      if (options.signal?.aborted || (!timedOut && err instanceof DOMException && err.name === 'AbortError')) {
        throw err;
      }
      const normalizedErr = timedOut
        ? new Error(`${url} timed out after ${Math.round(perAttemptTimeoutMs / 1000)}s.`)
        : err;
      lastError = normalizedErr;
      const msg = normalizedErr instanceof Error ? normalizedErr.message : String(normalizedErr);
      const isHtmlWarmup =
        normalizedErr instanceof HtmlResponseError || /received HTML instead of JSON/i.test(msg);
      const isTransientNetwork =
        timedOut ||
        isHtmlWarmup ||
        normalizedErr instanceof TypeError ||
        /failed to fetch|networkerror|load failed|timed out|502|503|504|429/i.test(msg);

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
      throw normalizedErr;
    } finally {
      if (attemptTimer) clearTimeout(attemptTimer);
      if (attemptController && options.signal) {
        options.signal.removeEventListener('abort', onParentAbort);
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error(`${url} failed after retries.`);
}

export async function apiDownloadXlsx(payload: {
  leads: unknown[];
  contacts: unknown[];
  scopes?: unknown[];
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

export async function apiFetchTechLogs(params: {
  idToken: string;
  activePersona?: string;
  level?: string;
  subsystem?: string;
  runId?: string;
  scopeId?: string;
  q?: string;
  limit?: number;
}) {
  const qs = new URLSearchParams();
  if (params.level && params.level !== 'all') qs.set('level', params.level);
  if (params.subsystem && params.subsystem !== 'ALL') qs.set('subsystem', params.subsystem);
  if (params.runId) qs.set('runId', params.runId);
  if (params.scopeId) qs.set('scopeId', params.scopeId);
  if (params.q) qs.set('q', params.q);
  if (params.limit) qs.set('limit', String(params.limit));

  return apiFetchJson<import('../shared/types.ts').TechLogsResponse>(
    `/api/admin/tech-logs?${qs.toString()}`,
    {
      method: 'GET',
      maxAttempts: 2,
      extraHeaders: {
        Authorization: `Bearer ${params.idToken}`,
        ...(params.activePersona ? { 'x-active-persona': params.activePersona } : {}),
      },
    },
  );
}

export async function apiFetchRunTechLogs(params: {
  runId: string;
  idToken: string;
  activePersona?: string;
}) {
  return apiFetchJson<{
    ok: boolean;
    runId: string;
    logs: import('../shared/types.ts').TechLogEntry[];
  }>(`/api/pipeline/run-logs/${encodeURIComponent(params.runId)}`, {
    method: 'GET',
    maxAttempts: 2,
    extraHeaders: {
      Authorization: `Bearer ${params.idToken}`,
      ...(params.activePersona ? { 'x-active-persona': params.activePersona } : {}),
    },
  });
}

export async function apiClearTechLogs(params: {
  idToken: string;
  activePersona?: string;
}) {
  return apiFetchJson<{ ok: boolean; clearedCount: number }>('/api/admin/tech-logs/clear', {
    method: 'POST',
    maxAttempts: 1,
    body: {},
    extraHeaders: {
      Authorization: `Bearer ${params.idToken}`,
      ...(params.activePersona ? { 'x-active-persona': params.activePersona } : {}),
    },
  });
}

export async function apiDownloadTechLogsXlsx(params: {
  idToken: string;
  activePersona?: string;
  runId?: string;
  techLogs?: unknown[];
  versionChanges?: unknown[];
  runs?: unknown[];
  scopes?: unknown[];
}): Promise<void> {
  const fetchObs = () =>
    fetch('/api/admin/tech-logs/export', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.idToken}`,
        ...(params.activePersona ? { 'x-active-persona': params.activePersona } : {}),
      },
      body: JSON.stringify({
        runId: params.runId || '',
        techLogs: params.techLogs || [],
        versionChanges: params.versionChanges || [],
        runs: params.runs || [],
        scopes: params.scopes || [],
      }),
    });

  let res = await fetchObs();
  let contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/html') || res.status === 502 || res.status === 503 || res.status === 504) {
    await sleepWithAbort(1500);
    await waitForBackendJsonReady();
    res = await fetchObs();
    contentType = (res.headers.get('content-type') || '').toLowerCase();
  }

  if (!res.ok || contentType.includes('text/html')) {
    await parseSafeJsonResponse(res, '/api/admin/tech-logs/export');
    return;
  }

  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = `jio-vantage-observability-${params.runId ? `${params.runId}-` : ''}${new Date().toISOString().slice(0, 10)}.xlsx`;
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

export function buildMcpTokensMap(
  mcpConnectors: McpConnectorRecord[] = [],
): Record<string, string> {
  const tokens: Record<string, string> = {};
  for (const conn of mcpConnectors) {
    if (!conn || conn.authType === 'none' || !conn.connectorId) continue;
    const tok = getMcpConnectorToken(conn.connectorId);
    if (tok) {
      tokens[conn.connectorId] = tok;
    }
  }
  return tokens;
}

function buildAuthHeaders(idToken: string, activePersona?: string): Record<string, string> {
  return {
    Authorization: `Bearer ${idToken}`,
    ...(activePersona ? { 'x-active-persona': activePersona } : {}),
  };
}

export async function apiStartBackgroundJob(params: {
  idToken: string;
  activePersona?: string;
  payload: Record<string, unknown>;
  modelPolicy?: Partial<ModelPolicyConfig>;
  signal?: AbortSignal;
}): Promise<{ ok: boolean; job: BackgroundJobProgress }> {
  return apiFetchJson<{ ok: boolean; job: BackgroundJobProgress }>('/api/jobs/start', {
    method: 'POST',
    modelPolicy: params.modelPolicy,
    signal: params.signal,
    extraHeaders: buildAuthHeaders(params.idToken, params.activePersona),
    body: params.payload,
  });
}

export async function apiResumeBackgroundJob(params: {
  runId: string;
  idToken: string;
  activePersona?: string;
  payload?: Record<string, unknown>;
  modelPolicy?: Partial<ModelPolicyConfig>;
  signal?: AbortSignal;
}): Promise<{ ok: boolean; job: BackgroundJobProgress }> {
  return apiFetchJson<{ ok: boolean; job: BackgroundJobProgress }>(
    `/api/jobs/${encodeURIComponent(params.runId)}/resume`,
    {
      method: 'POST',
      modelPolicy: params.modelPolicy,
      signal: params.signal,
      extraHeaders: buildAuthHeaders(params.idToken, params.activePersona),
      body: params.payload || {},
    },
  );
}

export async function apiStopBackgroundJob(params: {
  runId: string;
  idToken: string;
  activePersona?: string;
}): Promise<{ ok: boolean; job: BackgroundJobProgress | null }> {
  return apiFetchJson<{ ok: boolean; job: BackgroundJobProgress | null }>(
    `/api/jobs/${encodeURIComponent(params.runId)}/stop`,
    {
      method: 'POST',
      maxAttempts: 2,
      extraHeaders: buildAuthHeaders(params.idToken, params.activePersona),
      body: {},
    },
  );
}

export async function apiFetchBackgroundJob(params: {
  runId: string;
  idToken: string;
  activePersona?: string;
  sinceSeq?: number;
  signal?: AbortSignal;
}): Promise<BackgroundJobSnapshot> {
  const sinceSeq = Math.max(0, Math.floor(Number(params.sinceSeq) || 0));
  return apiFetchJson<BackgroundJobSnapshot>(
    `/api/jobs/${encodeURIComponent(params.runId)}?sinceSeq=${sinceSeq}`,
    {
      method: 'GET',
      maxAttempts: 3,
      signal: params.signal,
      extraHeaders: buildAuthHeaders(params.idToken, params.activePersona),
    },
  );
}

export async function apiListBackgroundJobs(params: {
  idToken: string;
  activePersona?: string;
  scopeId?: string;
}): Promise<BackgroundJobsListResponse> {
  const qs = params.scopeId ? `?scopeId=${encodeURIComponent(params.scopeId)}` : '';
  return apiFetchJson<BackgroundJobsListResponse>(`/api/jobs${qs}`, {
    method: 'GET',
    maxAttempts: 2,
    extraHeaders: buildAuthHeaders(params.idToken, params.activePersona),
  });
}

export async function apiAckBackgroundJobSync(params: {
  runId: string;
  idToken: string;
  activePersona?: string;
  syncedSeq: number;
}): Promise<{ ok: boolean; job: BackgroundJobProgress | null }> {
  return apiFetchJson<{ ok: boolean; job: BackgroundJobProgress | null }>(
    `/api/jobs/${encodeURIComponent(params.runId)}/ack-sync`,
    {
      method: 'POST',
      maxAttempts: 3,
      extraHeaders: buildAuthHeaders(params.idToken, params.activePersona),
      body: { syncedSeq: Math.max(0, Math.floor(Number(params.syncedSeq) || 0)) },
    },
  );
}

export async function apiDismissBackgroundJob(params: {
  runId: string;
  idToken: string;
  activePersona?: string;
}): Promise<{ ok: boolean }> {
  return apiFetchJson<{ ok: boolean }>(
    `/api/jobs/${encodeURIComponent(params.runId)}`,
    {
      method: 'DELETE',
      maxAttempts: 2,
      extraHeaders: buildAuthHeaders(params.idToken, params.activePersona),
    },
  );
}
