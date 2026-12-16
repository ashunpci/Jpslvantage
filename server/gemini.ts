import { AsyncLocalStorage } from 'node:async_hooks';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type {
  AiEvaluationMode,
  AiHealthStatus,
  FallbackProvider,
  ModelExecutionMeta,
  ModelPolicyConfig,
} from '../src/shared/types.ts';
import {
  DEFAULT_PRIMARY_GEMINI_KEY,
  detectKeyFormat,
  normalizePersonalApiKey,
  redactSecret,
  validatePersonalKeyForProvider,
} from '../src/shared/keyFormats.ts';
import { logTechEvent } from './techLogger.ts';
import {
  getServerEnrichmentIntegrationFlags,
  getServerEnvEnrichmentFlags,
} from './enrichmentContext.ts';

export { Type };

const DEFAULT_SYSTEM_MODEL = 'gemini-3.5-flash-lite';
const HYDROGEN_MODEL = 'gemini-4-hydrogen';
const HEALTH_CACHE_TTL_MS = 60_000;
const SEARCH_GROUNDING_COOLDOWN_MS = 3 * 60_000;
const MAX_CONCURRENT_GEMINI = 3;

const requestPrimaryKeyStorage = new AsyncLocalStorage<string>();

export function runWithRequestPrimaryKey<T>(primaryApiKey: string, fn: () => T): T {
  const normalized = normalizePersonalApiKey(primaryApiKey || '');
  return requestPrimaryKeyStorage.run(normalized, fn);
}

export function resolvePrimaryApiKey(explicitPrimaryKey?: string): {
  apiKey: string;
  source: 'custom_request' | 'default_primary' | 'env';
} {
  const explicit = normalizePersonalApiKey(explicitPrimaryKey || '');
  if (explicit) {
    return {
      apiKey: explicit,
      source: explicit === DEFAULT_PRIMARY_GEMINI_KEY ? 'default_primary' : 'custom_request',
    };
  }
  const requestScoped = normalizePersonalApiKey(requestPrimaryKeyStorage.getStore() || '');
  if (requestScoped) {
    return {
      apiKey: requestScoped,
      source: requestScoped === DEFAULT_PRIMARY_GEMINI_KEY ? 'default_primary' : 'custom_request',
    };
  }
  if (DEFAULT_PRIMARY_GEMINI_KEY) {
    return { apiKey: DEFAULT_PRIMARY_GEMINI_KEY, source: 'default_primary' };
  }
  const envKey = normalizePersonalApiKey(process.env.GEMINI_API_KEY || '');
  return { apiKey: envKey, source: 'env' };
}

const cachedHealthByKey = new Map<string, { status: AiHealthStatus; expiresAt: number }>();
const searchGroundingCooldownByKey = new Map<string, number>();

// In-process semaphore to prevent parallel worker bursts from triggering 429 RPM errors
let activeGeminiCalls = 0;
const geminiWaitQueue: Array<() => void> = [];

async function acquireGeminiSlot(): Promise<void> {
  if (activeGeminiCalls < MAX_CONCURRENT_GEMINI) {
    activeGeminiCalls += 1;
    return;
  }
  await new Promise<void>((resolve) => {
    geminiWaitQueue.push(() => {
      activeGeminiCalls += 1;
      resolve();
    });
  });
}

function releaseGeminiSlot(): void {
  activeGeminiCalls = Math.max(0, activeGeminiCalls - 1);
  const next = geminiWaitQueue.shift();
  if (next) next();
}

function createGeminiClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function normalizeGeminiModelId(model?: string): string {
  const clean = (model || '').trim();
  if (!clean || clean === 'gemini-3.1-flash-lite') return DEFAULT_SYSTEM_MODEL;
  return clean;
}

function isGemini4Model(model: string): boolean {
  return model.startsWith('gemini-4-');
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

async function probeGeminiModel(
  ai: GoogleGenAI,
  model: string,
  useSearchGrounding = false,
): Promise<boolean> {
  try {
    const config: Record<string, unknown> = {};
    if (isGemini4Model(model)) {
      // Never set a tiny maxOutputTokens on Gemini 4 thinking models; thinking tokens share output budget.
      config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
    } else {
      config.maxOutputTokens = 64;
    }
    if (useSearchGrounding) {
      config.tools = [{ googleSearch: {} }];
    }
    const resp = await withTimeout(
      ai.models.generateContent({
        model,
        contents: useSearchGrounding ? 'Reply with the single word OK.' : 'Reply OK.',
        config,
      }),
      12_000,
      `Health probe (${model})`,
    );
    return Boolean(resp.text && resp.text.trim().length > 0);
  } catch {
    return false;
  }
}

function getEnrichmentIntegrationFlags() {
  return getServerEnrichmentIntegrationFlags();
}

export async function checkAiModelHealth(forceRefresh = false, explicitPrimaryKey = ''): Promise<AiHealthStatus> {
  const now = Date.now();
  const enrichmentIntegrations = getEnrichmentIntegrationFlags();
  const enrichmentServerSecrets = getServerEnvEnrichmentFlags();
  const resolved = resolvePrimaryApiKey(explicitPrimaryKey);
  const systemKey = resolved.apiKey;
  const cacheKey = systemKey || '__missing__';
  const existing = cachedHealthByKey.get(cacheKey);
  if (!forceRefresh && existing && existing.expiresAt > now) {
    return { ...existing.status, cached: true, enrichmentIntegrations, enrichmentServerSecrets };
  }

  if (!systemKey) {
    const status: AiHealthStatus = {
      keyConfigured: false,
      defaultSystemModel: DEFAULT_SYSTEM_MODEL,
      liteModelAvailable: false,
      hydrogenAvailable: false,
      searchGroundingAvailable: false,
      recommendedMode: 'lite_hybrid',
      latencyMs: 0,
      checkedAt: new Date().toISOString(),
      cached: false,
      enrichmentIntegrations,
      enrichmentServerSecrets,
      message:
        'Primary Gemini API key is not configured. Configure a primary key in AI Settings or enable personal fallback.',
    };
    cachedHealthByKey.set(cacheKey, { status, expiresAt: now + HEALTH_CACHE_TTL_MS });
    return status;
  }

  const start = Date.now();
  const ai = createGeminiClient(systemKey);
  const [liteOk, hydrogenOk, searchOk] = await Promise.all([
    probeGeminiModel(ai, DEFAULT_SYSTEM_MODEL, false),
    probeGeminiModel(ai, HYDROGEN_MODEL, false),
    probeGeminiModel(ai, HYDROGEN_MODEL, true),
  ]);
  const latencyMs = Date.now() - start;

  if (searchOk) {
    searchGroundingCooldownByKey.delete(cacheKey);
  } else {
    searchGroundingCooldownByKey.set(cacheKey, Date.now() + SEARCH_GROUNDING_COOLDOWN_MS);
  }

  const recommendedMode: AiEvaluationMode = liteOk
    ? 'lite_hybrid'
    : hydrogenOk
      ? 'hydrogen_deep'
      : 'lite_hybrid';

  const status: AiHealthStatus = {
    keyConfigured: true,
    defaultSystemModel: liteOk ? DEFAULT_SYSTEM_MODEL : HYDROGEN_MODEL,
    liteModelAvailable: liteOk,
    hydrogenAvailable: hydrogenOk,
    searchGroundingAvailable: searchOk,
    recommendedMode,
    latencyMs,
    checkedAt: new Date().toISOString(),
    cached: false,
    enrichmentIntegrations,
    enrichmentServerSecrets,
    message:
      liteOk || hydrogenOk
        ? `Primary Gemini key (${resolved.source === 'custom_request' ? 'custom' : 'default'}) responsive (${latencyMs}ms).`
        : 'Primary Gemini key did not respond to health probe; check quota or update key in AI Settings.',
  };

  cachedHealthByKey.set(cacheKey, { status, expiresAt: now + HEALTH_CACHE_TTL_MS });
  logTechEvent({
    level: liteOk || hydrogenOk ? 'info' : 'warn',
    subsystem: 'ai',
    provider: 'gemini',
    model: status.defaultSystemModel,
    durationMs: latencyMs,
    message: `AI Health Check: lite=${liteOk}, hydrogen=${hydrogenOk}, search=${searchOk}`,
    details: status.message,
  });
  return status;
}

export interface PolicyGenerateOptions {
  prompt: string;
  systemInstruction?: string;
  responseSchema?: Record<string, unknown>;
  expectJson?: boolean;
  useSearchGrounding?: boolean;
  aiMode?: AiEvaluationMode;
  modelPolicy?: Partial<ModelPolicyConfig>;
  fallbackApiKey?: string;
  primaryApiKey?: string;
  timeoutMs?: number;
}

export interface PolicyGenerateResult {
  text: string;
  groundingUrls: string[];
  modelMeta: ModelExecutionMeta;
}

async function invokeGemini(params: {
  apiKey: string;
  model: string;
  prompt: string;
  systemInstruction?: string;
  responseSchema?: Record<string, unknown>;
  expectJson?: boolean;
  useSearchGrounding?: boolean;
  timeoutMs: number;
}): Promise<{ text: string; groundingUrls: string[] }> {
  await acquireGeminiSlot();
  try {
    const ai = createGeminiClient(params.apiKey);
    const config: Record<string, unknown> = {};

    if (params.systemInstruction) {
      config.systemInstruction = params.systemInstruction;
    }

    if (isGemini4Model(params.model)) {
      config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
    }

    if (params.useSearchGrounding) {
      config.tools = [{ googleSearch: {} }];
    } else if (params.expectJson || params.responseSchema) {
      config.responseMimeType = 'application/json';
      if (params.responseSchema) {
        config.responseSchema = params.responseSchema;
      }
    }

    const response = await withTimeout(
      ai.models.generateContent({
        model: params.model,
        contents: params.prompt,
        config,
      }),
      params.timeoutMs,
      `Gemini (${params.model})`,
    );

    const text = (response.text || '').trim();
    if (!text) {
      throw new Error(`Empty response received from Gemini model ${params.model}`);
    }

    const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
    const groundingUrls: string[] = [];
    for (const chunk of chunks) {
      const uri = (chunk as { web?: { uri?: string } })?.web?.uri;
      if (uri && !groundingUrls.includes(uri)) {
        groundingUrls.push(uri);
      }
    }

    return { text, groundingUrls };
  } finally {
    releaseGeminiSlot();
  }
}

async function invokeAnthropicClaude(params: {
  apiKey: string;
  model: string;
  prompt: string;
  systemInstruction?: string;
  expectJson?: boolean;
  timeoutMs: number;
  maxTokens?: number;
}): Promise<{ text: string; groundingUrls: string[] }> {
  const normalizedKey = normalizePersonalApiKey(params.apiKey);
  const detected = detectKeyFormat(normalizedKey);
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'anthropic-version': '2023-06-01',
  };

  if (detected.isOAuth) {
    headers.authorization = `Bearer ${normalizedKey}`;
    headers['anthropic-beta'] = 'oauth-2025-04-20';
  } else {
    headers['x-api-key'] = normalizedKey;
  }

  const finalSystem = [
    params.systemInstruction || '',
    params.expectJson
      ? 'Return ONLY a single valid JSON object with no markdown code fences or extra commentary.'
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs);

  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model: params.model,
        max_tokens: params.maxTokens || 2048,
        system: finalSystem || undefined,
        messages: [{ role: 'user', content: params.prompt }],
      }),
    });

    const rawText = await response.text();
    if (!response.ok) {
      throw new Error(
        `Anthropic HTTP ${response.status}: ${redactSecret(rawText.slice(0, 260), [normalizedKey])}`,
      );
    }

    const parsed = JSON.parse(rawText) as {
      content?: Array<{ type?: string; text?: string }>;
    };
    const text = (parsed.content || [])
      .filter((item) => item.type === 'text' && item.text)
      .map((item) => item.text)
      .join('\n')
      .trim();

    if (!text) {
      throw new Error(`Empty response from Claude model ${params.model}`);
    }

    return { text, groundingUrls: [] };
  } finally {
    clearTimeout(timer);
  }
}

export async function generateWithModelPolicy(
  options: PolicyGenerateOptions,
): Promise<PolicyGenerateResult> {
  const timeoutMs = options.timeoutMs ?? 25_000;
  const resolvedPrimary = resolvePrimaryApiKey(options.primaryApiKey);
  const systemKey = resolvedPrimary.apiKey;
  const preferredBaseModel = normalizeGeminiModelId(
    options.aiMode === 'hydrogen_deep'
      ? HYDROGEN_MODEL
      : options.modelPolicy?.defaultSystemModel || DEFAULT_SYSTEM_MODEL,
  );
  const requestedSystemModel = normalizeGeminiModelId(
    options.aiMode === 'hydrogen_deep' || options.useSearchGrounding
      ? HYDROGEN_MODEL
      : preferredBaseModel,
  );

  let primaryErrorMessage = '';
  let lastAttemptedModel = requestedSystemModel;

  const parseRetryBackoffMs = (errText: string, attemptIndex: number): number => {
    const match = errText.match(/retry(?:Delay| in)\s*[:"]?\s*(\d+(?:\.\d+)?)\s*s/i);
    if (match) {
      const secs = Number(match[1]);
      if (Number.isFinite(secs) && secs > 0) {
        return Math.min(12_000, Math.max(1200, Math.ceil(secs * 1000)));
      }
    }
    return attemptIndex === 0 ? 1800 : 4000;
  };

  if (systemKey) {
    const now = Date.now();
    const keyCooldownUntil = searchGroundingCooldownByKey.get(systemKey) || 0;
    const searchAllowed = Boolean(options.useSearchGrounding) && now >= keyCooldownUntil;

    const systemAttempts: Array<{ model: string; useSearch: boolean; note: string }> = [];
    const addAttempt = (model: string, useSearch: boolean, note: string) => {
      if (!systemAttempts.some((a) => a.model === model && a.useSearch === useSearch)) {
        systemAttempts.push({ model, useSearch, note });
      }
    };

    if (searchAllowed) {
      addAttempt(requestedSystemModel, true, `Primary (${requestedSystemModel} + Search)`);
      if (requestedSystemModel !== DEFAULT_SYSTEM_MODEL) {
        addAttempt(DEFAULT_SYSTEM_MODEL, true, `Primary (${DEFAULT_SYSTEM_MODEL} + Search)`);
      }
      addAttempt(
        DEFAULT_SYSTEM_MODEL,
        false,
        `Primary (${DEFAULT_SYSTEM_MODEL}, standard mode — search grounding quota limited)`,
      );
      addAttempt(
        HYDROGEN_MODEL,
        false,
        `Primary (${HYDROGEN_MODEL}, standard cross-model fallback)`,
      );
    } else {
      addAttempt(
        preferredBaseModel,
        false,
        options.useSearchGrounding
          ? `Primary (${preferredBaseModel}, standard mode — search grounding cooldown)`
          : `Primary (${preferredBaseModel})`,
      );
      if (preferredBaseModel !== DEFAULT_SYSTEM_MODEL) {
        addAttempt(
          DEFAULT_SYSTEM_MODEL,
          false,
          `Primary (${DEFAULT_SYSTEM_MODEL} after ${preferredBaseModel} unavailable)`,
        );
      }
      if (preferredBaseModel !== HYDROGEN_MODEL) {
        addAttempt(
          HYDROGEN_MODEL,
          false,
          `Primary (${HYDROGEN_MODEL} after ${preferredBaseModel} rate-limited/unavailable)`,
        );
      }
    }

    let abortPrimaryKey = false;
    for (const attempt of systemAttempts) {
      if (abortPrimaryKey) break;
      const currentCooldown = searchGroundingCooldownByKey.get(systemKey) || 0;
      if (attempt.useSearch && Date.now() < currentCooldown) {
        continue;
      }
      lastAttemptedModel = attempt.model;
      const maxTries = attempt.useSearch ? 1 : 3;
      for (let tryIdx = 0; tryIdx < maxTries; tryIdx++) {
        const attemptStart = Date.now();
        try {
          const result = await invokeGemini({
            apiKey: systemKey,
            model: attempt.model,
            prompt: options.prompt,
            systemInstruction: options.systemInstruction,
            responseSchema: attempt.useSearch ? undefined : options.responseSchema,
            expectJson: options.expectJson,
            useSearchGrounding: attempt.useSearch,
            timeoutMs,
          });

          logTechEvent({
            level: 'info',
            subsystem: 'ai',
            provider: 'gemini',
            model: attempt.model,
            durationMs: Date.now() - attemptStart,
            message: `AI generateContent succeeded (${attempt.model}${attempt.useSearch ? ' + Google Search' : ''})`,
            details: `promptChars=${options.prompt.length}, outputChars=${result.text.length}, groundingUrls=${result.groundingUrls.length}`,
          });

          return {
            text: result.text,
            groundingUrls: result.groundingUrls,
            modelMeta: {
              usedFallback: false,
              primaryModel: attempt.model,
              activeProvider: 'gemini',
              activeModel: attempt.model,
              triggerReason: primaryErrorMessage ? primaryErrorMessage.slice(0, 180) : '',
              keyStatusNotice:
                resolvedPrimary.source === 'custom_request'
                  ? 'Configured custom primary Gemini key executed successfully.'
                  : 'Primary Gemini key executed successfully.',
              transparencySummary: attempt.note,
            },
          };
        } catch (err) {
          const rawErr = err instanceof Error ? err.message : String(err);
          primaryErrorMessage = redactSecret(rawErr, [systemKey]);
          logTechEvent({
            level: 'warn',
            subsystem: 'ai',
            provider: 'gemini',
            model: attempt.model,
            durationMs: Date.now() - attemptStart,
            message: `AI call failed (${attempt.model}${attempt.useSearch ? ' + Google Search' : ''}, try ${tryIdx + 1}/${maxTries})`,
            details: primaryErrorMessage,
          });

          const isKeyExhaustedOrInvalid =
            /\b402\b|prepayment credits|billing|API_KEY_INVALID|API key not valid|PERMISSION_DENIED/i.test(
              primaryErrorMessage,
            );
          if (isKeyExhaustedOrInvalid) {
            abortPrimaryKey = true;
            break;
          }

          const isRateLimit = /429|RESOURCE_EXHAUSTED|quota/i.test(primaryErrorMessage);
          const isTransient =
            /500|502|503|504|INTERNAL|unavailable|overloaded|timeout|timed out|ECONNRESET|ETIMEDOUT|fetch failed|Empty response|socket|aborted|network/i.test(
              primaryErrorMessage,
            );

          if (attempt.useSearch && isRateLimit) {
            searchGroundingCooldownByKey.set(systemKey, Date.now() + SEARCH_GROUNDING_COOLDOWN_MS);
          }

          if (!attempt.useSearch && tryIdx < maxTries - 1 && (isTransient || isRateLimit)) {
            const waitMs = isRateLimit
              ? parseRetryBackoffMs(primaryErrorMessage, tryIdx)
              : 1000 * (tryIdx + 1);
            await new Promise((r) => setTimeout(r, waitMs));
            continue;
          }
          break;
        }
      }
    }
  } else {
    primaryErrorMessage = 'Primary Gemini API key is not configured.';
  }

  // Automatic failover path
  const fallbackEnabled = Boolean(options.modelPolicy?.fallbackEnabled);
  const fallbackProvider: FallbackProvider =
    options.modelPolicy?.fallbackProvider === 'claude' ? 'claude' : 'gemini';
  const fallbackModel =
    (options.modelPolicy?.fallbackModel || '').trim() ||
    (fallbackProvider === 'claude' ? 'claude-haiku-4-5-20251001' : HYDROGEN_MODEL);
  const personalKey = normalizePersonalApiKey(options.fallbackApiKey || '');

  if (!fallbackEnabled || !personalKey) {
    const hint = !fallbackEnabled
      ? 'Update your Primary Gemini Key or enable Automatic Fallback with a backup key in AI Settings.'
      : `Automatic Fallback is enabled for ${fallbackProvider}, but no personal key was supplied in this browser session.`;
    throw new Error(
      `Primary model (${lastAttemptedModel}) failed: ${primaryErrorMessage}. ${hint}`,
    );
  }

  const validation = validatePersonalKeyForProvider(personalKey, fallbackProvider);
  if (!validation.valid) {
    throw new Error(
      `Primary model (${requestedSystemModel}) failed and personal fallback key is invalid: ${validation.error}`,
    );
  }

    const fbStart = Date.now();
    try {
      let fallbackResult: { text: string; groundingUrls: string[] };
      if (fallbackProvider === 'claude') {
        fallbackResult = await invokeAnthropicClaude({
          apiKey: validation.normalizedKey,
          model: fallbackModel,
          prompt: options.prompt,
          systemInstruction: options.systemInstruction,
          expectJson: options.expectJson,
          timeoutMs,
        });
      } else {
        const targetFallbackModel = normalizeGeminiModelId(fallbackModel);
        try {
          fallbackResult = await invokeGemini({
            apiKey: validation.normalizedKey,
            model: targetFallbackModel,
            prompt: options.prompt,
            systemInstruction: options.systemInstruction,
            responseSchema: options.useSearchGrounding ? undefined : options.responseSchema,
            expectJson: options.expectJson,
            useSearchGrounding: options.useSearchGrounding,
            timeoutMs,
          });
        } catch (searchErr) {
          if (!options.useSearchGrounding) throw searchErr;
          fallbackResult = await invokeGemini({
            apiKey: validation.normalizedKey,
            model: targetFallbackModel,
            prompt: options.prompt,
            systemInstruction: options.systemInstruction,
            responseSchema: options.responseSchema,
            expectJson: options.expectJson,
            useSearchGrounding: false,
            timeoutMs,
          });
        }
      }

      logTechEvent({
        level: 'info',
        subsystem: 'ai',
        provider: fallbackProvider,
        model: fallbackModel,
        durationMs: Date.now() - fbStart,
        message: `AI fallback succeeded (${fallbackProvider}:${fallbackModel})`,
        details: `Trigger: ${primaryErrorMessage.slice(0, 180)}`,
      });

      return {
        text: fallbackResult.text,
        groundingUrls: fallbackResult.groundingUrls,
        modelMeta: {
          usedFallback: true,
          primaryModel: requestedSystemModel,
          activeProvider: fallbackProvider,
          activeModel: fallbackModel,
          triggerReason: primaryErrorMessage.slice(0, 240),
          keyStatusNotice: `Failover active via personal ${validation.detectedFormat}.`,
          transparencySummary: `Fallback (${fallbackProvider}:${fallbackModel}) after ${requestedSystemModel} error`,
        },
      };
    } catch (fallbackErr) {
      const cleanFallbackErr = redactSecret(
        fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr),
        [personalKey, systemKey],
      );
      logTechEvent({
        level: 'error',
        subsystem: 'ai',
        provider: fallbackProvider,
        model: fallbackModel,
        durationMs: Date.now() - fbStart,
        message: `AI fallback failed (${fallbackProvider}:${fallbackModel})`,
        details: cleanFallbackErr,
      });
      throw new Error(
        `Primary (${requestedSystemModel}) failed (${primaryErrorMessage}) and fallback (${fallbackProvider}:${fallbackModel}) also failed: ${cleanFallbackErr}`,
      );
    }
}

export async function testPersonalFallbackKey(params: {
  provider: FallbackProvider;
  model: string;
  apiKey: string;
}): Promise<{
  ok: boolean;
  provider: FallbackProvider;
  model: string;
  latencyMs: number;
  detectedFormat: string;
  message: string;
}> {
  const validation = validatePersonalKeyForProvider(params.apiKey, params.provider);
  if (!validation.valid) {
    return {
      ok: false,
      provider: params.provider,
      model: params.model,
      latencyMs: 0,
      detectedFormat: validation.detectedFormat,
      message: validation.error || 'Invalid key format.',
    };
  }

  const start = Date.now();
  try {
    if (params.provider === 'claude') {
      await invokeAnthropicClaude({
        apiKey: validation.normalizedKey,
        model: params.model || 'claude-haiku-4-5-20251001',
        prompt: 'Reply with OK.',
        maxTokens: 16,
        timeoutMs: 12_000,
      });
    } else {
      const targetModel = normalizeGeminiModelId(params.model || HYDROGEN_MODEL);
      const ai = createGeminiClient(validation.normalizedKey);
      const config: Record<string, unknown> = {};
      if (isGemini4Model(targetModel)) {
        config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
      } else {
        config.maxOutputTokens = 64;
      }
      const resp = await withTimeout(
        ai.models.generateContent({
          model: targetModel,
          contents: 'Reply with OK.',
          config,
        }),
        12_000,
        'Gemini fallback test',
      );
      if (!resp.text) {
        throw new Error('Model returned an empty response.');
      }
    }

    const latencyMs = Date.now() - start;
    return {
      ok: true,
      provider: params.provider,
      model: params.model,
      latencyMs,
      detectedFormat: validation.detectedFormat,
      message: `Verified ${validation.detectedFormat} against ${params.model} in ${latencyMs}ms.`,
    };
  } catch (err) {
    const latencyMs = Date.now() - start;
    const msg = redactSecret(err instanceof Error ? err.message : String(err), [
      params.apiKey,
      validation.normalizedKey,
    ]);
    return {
      ok: false,
      provider: params.provider,
      model: params.model,
      latencyMs,
      detectedFormat: validation.detectedFormat,
      message: `Verification failed: ${msg}`,
    };
  }
}

function stripTrailingCommas(jsonText: string): string {
  return jsonText.replace(/,\s*([}\]])/g, '$1');
}

function tryRecoverTruncatedJsonArray(candidate: string): unknown[] | null {
  const startIdx = candidate.indexOf('[');
  if (startIdx < 0) return null;
  const slice = candidate.slice(startIdx);

  // Extract every complete top-level object inside the array
  const objects: unknown[] = [];
  let depth = 0;
  let inString = false;
  let escaped = false;
  let objStart = -1;

  for (let i = 1; i < slice.length; i++) {
    const ch = slice[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      if (depth === 0) objStart = i;
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0 && objStart >= 0) {
        const rawObj = slice.slice(objStart, i + 1);
        try {
          objects.push(JSON.parse(stripTrailingCommas(rawObj)));
        } catch {
          // Skip malformed item
        }
        objStart = -1;
      }
    }
  }

  return objects.length > 0 ? objects : null;
}

export function extractJsonFromModelText<T>(rawText: string): T {
  const trimmed = (rawText || '').trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : trimmed).trim();

  const tryParse = (s: string): { ok: true; value: T } | { ok: false } => {
    try {
      return { ok: true, value: JSON.parse(s) as T };
    } catch {
      try {
        return { ok: true, value: JSON.parse(stripTrailingCommas(s)) as T };
      } catch {
        return { ok: false };
      }
    }
  };

  const direct = tryParse(candidate);
  if (direct.ok) return direct.value;

  const firstBracket = candidate.indexOf('[');
  const firstBrace = candidate.indexOf('{');

  // If array appears first (or no object before array), try array extraction first
  if (firstBracket >= 0 && (firstBrace < 0 || firstBracket < firstBrace)) {
    const lastBracket = candidate.lastIndexOf(']');
    if (lastBracket > firstBracket) {
      const arrRes = tryParse(candidate.slice(firstBracket, lastBracket + 1));
      if (arrRes.ok) return arrRes.value;
    }
    const recovered = tryRecoverTruncatedJsonArray(candidate);
    if (recovered) return recovered as unknown as T;
  }

  if (firstBrace >= 0) {
    const lastBrace = candidate.lastIndexOf('}');
    if (lastBrace > firstBrace) {
      const objRes = tryParse(candidate.slice(firstBrace, lastBrace + 1));
      if (objRes.ok) return objRes.value;
    }
  }

  if (firstBracket >= 0) {
    const lastBracket = candidate.lastIndexOf(']');
    if (lastBracket > firstBracket) {
      const arrRes = tryParse(candidate.slice(firstBracket, lastBracket + 1));
      if (arrRes.ok) return arrRes.value;
    }
    const recovered = tryRecoverTruncatedJsonArray(candidate);
    if (recovered) return recovered as unknown as T;
  }

  throw new Error('Model returned non-JSON output.');
}
