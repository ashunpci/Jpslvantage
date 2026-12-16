import { AsyncLocalStorage } from 'node:async_hooks';
import { normalizePersonalApiKey } from '../src/shared/keyFormats.ts';
import type { ServerEnrichmentProvider } from '../src/shared/enrichmentKeys.ts';

export interface ServerEnrichmentRuntimeConfig {
  keys: Partial<Record<ServerEnrichmentProvider, string>>;
  disabled: Set<ServerEnrichmentProvider>;
}

const enrichmentContextStorage = new AsyncLocalStorage<ServerEnrichmentRuntimeConfig>();

export function runWithServerEnrichmentConfig<T>(
  config: {
    keys?: Partial<Record<ServerEnrichmentProvider, string>>;
    disabled?: ServerEnrichmentProvider[];
  },
  fn: () => T,
): T {
  const keys: Partial<Record<ServerEnrichmentProvider, string>> = {};
  if (config.keys) {
    for (const [k, v] of Object.entries(config.keys)) {
      const normalized = normalizePersonalApiKey(v || '');
      if (normalized) {
        keys[k as ServerEnrichmentProvider] = normalized;
      }
    }
  }
  const disabled = new Set<ServerEnrichmentProvider>(config.disabled || []);
  return enrichmentContextStorage.run({ keys, disabled }, fn);
}

export function getEnvEnrichmentKey(provider: ServerEnrichmentProvider): string {
  switch (provider) {
    case 'tinyfish':
      return (
        process.env.TINYFISH_API_KEY ||
        process.env.TINY_FISH_API_KEY ||
        process.env.TINYFISH_KEY ||
        process.env.TINYFISH ||
        ''
      ).trim();
    case 'getleads':
      return (process.env.GETLEADS_API_KEY || '').trim();
    case 'hunter':
      return (process.env.HUNTER_API_KEY || '').trim();
  }
}

export function resolveServerEnrichmentKey(
  provider: ServerEnrichmentProvider,
  explicitOverrideKey?: string,
): string {
  const explicit = normalizePersonalApiKey(explicitOverrideKey || '');
  if (explicit) return explicit;

  const store = enrichmentContextStorage.getStore();
  if (store?.disabled.has(provider)) {
    return '';
  }
  const requestKey = normalizePersonalApiKey(store?.keys[provider] || '');
  if (requestKey) return requestKey;

  return getEnvEnrichmentKey(provider);
}

export function getServerEnrichmentIntegrationFlags(): {
  tinyfish: boolean;
  getleads: boolean;
  hunter: boolean;
} {
  return {
    tinyfish: Boolean(resolveServerEnrichmentKey('tinyfish')),
    getleads: Boolean(resolveServerEnrichmentKey('getleads')),
    hunter: Boolean(resolveServerEnrichmentKey('hunter')),
  };
}

export function getServerEnvEnrichmentFlags(): {
  tinyfish: boolean;
  getleads: boolean;
  hunter: boolean;
} {
  return {
    tinyfish: Boolean(getEnvEnrichmentKey('tinyfish')),
    getleads: Boolean(getEnvEnrichmentKey('getleads')),
    hunter: Boolean(getEnvEnrichmentKey('hunter')),
  };
}
