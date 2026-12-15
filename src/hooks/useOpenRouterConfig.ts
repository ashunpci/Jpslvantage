import { useCallback, useEffect, useState } from 'react';

const KEY_STORAGE = 'openrouter_api_key';
const MODEL_STORAGE = 'openrouter_model';
const CACHE_TTL_MS = 5 * 60 * 1000;

export interface OpenRouterModelInfo {
  id: string;
  name: string;
  context_length?: number;
  pricing?: { prompt?: string; completion?: string };
}

let cachedModels: { items: OpenRouterModelInfo[]; expiresAt: number } | null = null;

export function useOpenRouterConfig() {
  const [apiKey, setApiKeyState] = useState<string>(() =>
    typeof window !== 'undefined' ? window.localStorage.getItem(KEY_STORAGE) || '' : '',
  );
  const [selectedModel, setSelectedModelState] = useState<string>(() =>
    typeof window !== 'undefined'
      ? window.localStorage.getItem(MODEL_STORAGE) || 'openrouter/auto'
      : 'openrouter/auto',
  );
  const [models, setModels] = useState<OpenRouterModelInfo[]>(
    cachedModels?.items || [{ id: 'openrouter/auto', name: 'OpenRouter Auto Router' }],
  );
  const [loadingModels, setLoadingModels] = useState(false);
  const [keyStatus, setKeyStatus] = useState<{
    checked: boolean;
    valid: boolean;
    label: string;
    usage?: number;
    limit?: number | null;
  }>({ checked: false, valid: false, label: 'Not verified' });

  const saveApiKey = useCallback((raw: string) => {
    const clean = raw.trim();
    setApiKeyState(clean);
    if (typeof window !== 'undefined') {
      if (clean) window.localStorage.setItem(KEY_STORAGE, clean);
      else window.localStorage.removeItem(KEY_STORAGE);
    }
  }, []);

  const saveModel = useCallback((model: string) => {
    const clean = model.trim() || 'openrouter/auto';
    setSelectedModelState(clean);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(MODEL_STORAGE, clean);
    }
  }, []);

  const fetchModels = useCallback(async (force = false) => {
    const now = Date.now();
    if (!force && cachedModels && cachedModels.expiresAt > now) {
      setModels(cachedModels.items);
      return;
    }
    setLoadingModels(true);
    try {
      const res = await fetch('https://openrouter.ai/api/v1/models');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { data?: OpenRouterModelInfo[] };
      const list: OpenRouterModelInfo[] = [
        { id: 'openrouter/auto', name: 'OpenRouter Auto Router' },
        ...(json.data || []).slice(0, 200),
      ];
      cachedModels = { items: list, expiresAt: now + CACHE_TTL_MS };
      setModels(list);
    } catch {
      // Keep default list gracefully
    } finally {
      setLoadingModels(false);
    }
  }, []);

  useEffect(() => {
    fetchModels(false);
  }, [fetchModels]);

  const verifyKey = useCallback(async (overrideKey?: string) => {
    const key = (overrideKey ?? apiKey).trim();
    if (!key) {
      setKeyStatus({ checked: true, valid: false, label: 'No OpenRouter key entered.' });
      return false;
    }
    try {
      const res = await fetch('https://openrouter.ai/api/v1/key', {
        headers: { Authorization: `Bearer ${key}` },
      });
      if (!res.ok) {
        const msg =
          res.status === 401
            ? 'Invalid OpenRouter API key (401).'
            : res.status === 402
              ? 'Insufficient credits on OpenRouter account (402).'
              : `Verification failed (HTTP ${res.status}).`;
        setKeyStatus({ checked: true, valid: false, label: msg });
        return false;
      }
      const json = (await res.json()) as {
        data?: { label?: string; usage?: number; limit?: number | null };
      };
      const usage = json.data?.usage ?? 0;
      const limit = json.data?.limit ?? null;
      setKeyStatus({
        checked: true,
        valid: true,
        usage,
        limit,
        label: `Key verified · Usage: $${usage.toFixed(4)}${limit !== null ? ` / $${limit}` : ''}`,
      });
      return true;
    } catch (err) {
      setKeyStatus({
        checked: true,
        valid: false,
        label: err instanceof Error ? err.message : 'Network error verifying key.',
      });
      return false;
    }
  }, [apiKey]);

  const sendChatCompletion = useCallback(
    async (prompt: string): Promise<{ ok: boolean; content: string; modelUsed: string }> => {
      const key = apiKey.trim();
      if (!key) {
        return { ok: false, content: 'Save an OpenRouter API key first.', modelUsed: selectedModel };
      }
      try {
        const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${key}`,
          },
          body: JSON.stringify({
            model: selectedModel || 'openrouter/auto',
            stream: false,
            messages: [{ role: 'user', content: prompt }],
          }),
        });

        if (!res.ok) {
          const errText = await res.text();
          const reason =
            res.status === 401
              ? '401 Unauthorized — check OpenRouter API key.'
              : res.status === 402
                ? '402 Payment Required — add credits in OpenRouter.'
                : res.status === 429
                  ? '429 Rate Limited — try another model or wait briefly.'
                  : `HTTP ${res.status}: ${errText.slice(0, 200)}`;
          return { ok: false, content: reason, modelUsed: selectedModel };
        }

        const json = (await res.json()) as {
          model?: string;
          choices?: Array<{ message?: { content?: string } }>;
        };
        const content = json.choices?.[0]?.message?.content || '(Empty response)';
        return { ok: true, content, modelUsed: json.model || selectedModel };
      } catch (err) {
        return {
          ok: false,
          content: err instanceof Error ? err.message : 'Network error contacting OpenRouter.',
          modelUsed: selectedModel,
        };
      }
    },
    [apiKey, selectedModel],
  );

  return {
    apiKey,
    selectedModel,
    models,
    loadingModels,
    keyStatus,
    saveApiKey,
    saveModel,
    fetchModels,
    verifyKey,
    sendChatCompletion,
  };
}
