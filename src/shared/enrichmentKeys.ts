import { normalizePersonalApiKey } from './keyFormats.ts';

export type ServerEnrichmentProvider = 'tinyfish' | 'getleads' | 'hunter';

export interface ServerEnrichmentMeta {
  id: ServerEnrichmentProvider;
  name: string;
  envVarName: string;
  placeholder: string;
  description: string;
  defaultTestDomain: string;
}

export const SERVER_ENRICHMENT_PROVIDERS: ServerEnrichmentMeta[] = [
  {
    id: 'tinyfish',
    name: 'TinyFish Web Agent',
    envVarName: 'TINYFISH_API_KEY',
    placeholder: 'Paste TINYFISH_API_KEY to enable live browser agent...',
    description:
      'Live browser agent for JS-heavy websites (strictly 1 instance at a time). Extracts footer/terms CIN, Contact Us emails, phones & directors.',
    defaultTestDomain: 'razorpay.com',
  },
  {
    id: 'getleads',
    name: 'GetLeads API',
    envVarName: 'GETLEADS_API_KEY',
    placeholder: 'Paste GETLEADS_API_KEY to enable B2B contact lookup...',
    description: 'Optional B2B decision-maker contact directory lookup by company domain.',
    defaultTestDomain: 'razorpay.com',
  },
  {
    id: 'hunter',
    name: 'Hunter.io v2',
    envVarName: 'HUNTER_API_KEY',
    placeholder: 'Paste HUNTER_API_KEY to enable domain email finder...',
    description: 'Optional domain email finder & verification (50 free monthly lookups on Hunter free tier).',
    defaultTestDomain: 'razorpay.com',
  },
];

const KEY_STORAGE_PREFIX = 'harvest_enrichment_key_';
const ENABLED_STORAGE_PREFIX = 'harvest_enrichment_enabled_';

export function getStoredEnrichmentKey(provider: ServerEnrichmentProvider): string {
  if (typeof window === 'undefined') return '';
  const raw = window.localStorage.getItem(`${KEY_STORAGE_PREFIX}${provider}`) || '';
  return normalizePersonalApiKey(raw);
}

export function saveStoredEnrichmentKey(provider: ServerEnrichmentProvider, rawKey: string): string {
  const normalized = normalizePersonalApiKey(rawKey);
  if (typeof window !== 'undefined') {
    if (normalized) {
      window.localStorage.setItem(`${KEY_STORAGE_PREFIX}${provider}`, normalized);
      window.localStorage.setItem(`${ENABLED_STORAGE_PREFIX}${provider}`, '1');
    } else {
      window.localStorage.removeItem(`${KEY_STORAGE_PREFIX}${provider}`);
    }
  }
  return normalized;
}

export function clearStoredEnrichmentKey(provider: ServerEnrichmentProvider): void {
  if (typeof window !== 'undefined') {
    window.localStorage.removeItem(`${KEY_STORAGE_PREFIX}${provider}`);
    window.localStorage.removeItem(`${ENABLED_STORAGE_PREFIX}${provider}`);
  }
}

export function isEnrichmentProviderEnabled(provider: ServerEnrichmentProvider): boolean {
  if (typeof window === 'undefined') return true;
  const flag = window.localStorage.getItem(`${ENABLED_STORAGE_PREFIX}${provider}`);
  if (flag === '0' || flag === 'false') return false;
  return true;
}

export function setEnrichmentProviderEnabled(
  provider: ServerEnrichmentProvider,
  enabled: boolean,
): void {
  if (typeof window !== 'undefined') {
    window.localStorage.setItem(`${ENABLED_STORAGE_PREFIX}${provider}`, enabled ? '1' : '0');
  }
}

export function getDisabledEnrichmentProviders(): ServerEnrichmentProvider[] {
  const providers: ServerEnrichmentProvider[] = ['tinyfish', 'getleads', 'hunter'];
  return providers.filter((p) => !isEnrichmentProviderEnabled(p));
}

export function getEnrichmentConnectorUiState(
  provider: ServerEnrichmentProvider,
  serverEnvConfigured = false,
): {
  configured: boolean;
  hasBrowserKey: boolean;
  hasServerSecret: boolean;
  enabled: boolean;
  active: boolean;
  source: 'browser' | 'server_env' | 'none';
  statusLabel: string;
} {
  const hasBrowserKey = Boolean(getStoredEnrichmentKey(provider));
  const hasServerSecret = Boolean(serverEnvConfigured);
  const configured = hasBrowserKey || hasServerSecret;
  const enabled = isEnrichmentProviderEnabled(provider);
  const active = configured && enabled;
  const source: 'browser' | 'server_env' | 'none' = hasBrowserKey
    ? 'browser'
    : hasServerSecret
      ? 'server_env'
      : 'none';

  let statusLabel = 'Not configured';
  if (active) {
    statusLabel = source === 'browser' ? 'Enabled (Browser Key)' : 'Enabled (Server Secret)';
  } else if (configured && !enabled) {
    statusLabel = 'Paused';
  }

  return {
    configured,
    hasBrowserKey,
    hasServerSecret,
    enabled,
    active,
    source,
    statusLabel,
  };
}
