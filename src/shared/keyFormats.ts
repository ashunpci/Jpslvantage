import type { FallbackProvider } from './types.ts';

export const PERSONAL_KEY_STORAGE_KEYS: Record<FallbackProvider, string> = {
  gemini: 'harvest_personal_key_gemini',
  claude: 'harvest_personal_key_claude',
};

const LEGACY_PERSONAL_KEY = 'harvest_personal_fallback_key';

export interface KeyFormatValidationResult {
  valid: boolean;
  normalizedKey: string;
  detectedFormat: string;
  suggestedProvider?: FallbackProvider;
  error?: string;
}

export function normalizePersonalApiKey(raw: string): string {
  if (!raw) return '';
  let key = raw.trim();
  if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) {
    key = key.slice(1, -1).trim();
  }
  if (/^bearer\s+/i.test(key)) {
    key = key.replace(/^bearer\s+/i, '').trim();
  }
  return key;
}

export function detectKeyFormat(raw: string): {
  provider: FallbackProvider | 'openrouter' | 'anthropic_admin' | 'unknown';
  label: string;
  isOAuth?: boolean;
} {
  const key = normalizePersonalApiKey(raw);
  if (!key) return { provider: 'unknown', label: 'Empty' };

  if (/^AQ\.[A-Za-z0-9._-]{12,}$/.test(key)) {
    return { provider: 'gemini', label: 'Gemini Auth Key (AQ.*)' };
  }
  if (/^AIza[0-9A-Za-z_-]{16,}$/.test(key)) {
    return { provider: 'gemini', label: 'Gemini API Key (AIza*)' };
  }
  if (/^sk-ant-admin[0-9A-Za-z_-]*$/i.test(key)) {
    return { provider: 'anthropic_admin', label: 'Anthropic Org Admin Key (Unsupported)' };
  }
  if (/^sk-ant-oat01-[A-Za-z0-9._-]{12,}$/.test(key)) {
    return { provider: 'claude', label: 'Claude OAuth Token (sk-ant-oat01-*)', isOAuth: true };
  }
  if (/^sk-ant-api0[34]-[A-Za-z0-9._-]{12,}$/.test(key)) {
    return { provider: 'claude', label: 'Claude Developer API Key (sk-ant-api03/04-*)' };
  }
  if (/^sk-ant-[A-Za-z0-9._-]{12,}$/.test(key)) {
    return { provider: 'claude', label: 'Claude API Key (sk-ant-*)' };
  }
  if (/^sk-or-v[0-9]-[A-Za-z0-9._-]{12,}$/.test(key) || /^sk-or-[A-Za-z0-9._-]{12,}$/.test(key)) {
    return { provider: 'openrouter', label: 'OpenRouter Key (sk-or-*)' };
  }
  return { provider: 'unknown', label: 'Unrecognized Key Format' };
}

export function validatePersonalKeyForProvider(
  raw: string,
  provider: FallbackProvider,
): KeyFormatValidationResult {
  const normalizedKey = normalizePersonalApiKey(raw);
  if (!normalizedKey) {
    return {
      valid: false,
      normalizedKey: '',
      detectedFormat: 'Empty',
      error: 'Please paste a personal API key before saving or testing.',
    };
  }

  const detected = detectKeyFormat(normalizedKey);

  if (detected.provider === 'anthropic_admin') {
    return {
      valid: false,
      normalizedKey,
      detectedFormat: detected.label,
      error:
        'Anthropic Org Admin keys (sk-ant-admin*) cannot invoke /v1/messages. Use a Developer API key (sk-ant-api03-* / sk-ant-api04-*) or OAuth token (sk-ant-oat01-*).',
    };
  }

  if (detected.provider === 'openrouter') {
    return {
      valid: false,
      normalizedKey,
      detectedFormat: detected.label,
      error:
        'OpenRouter keys (sk-or-*) belong in the OpenRouter BYOK Studio below, not in the Gemini/Claude fallback slot.',
    };
  }

  if (detected.provider === 'gemini' && provider !== 'gemini') {
    return {
      valid: false,
      normalizedKey,
      detectedFormat: detected.label,
      suggestedProvider: 'gemini',
      error: `Detected a ${detected.label} while Anthropic Claude is selected. Switch provider to Google Gemini to use this key.`,
    };
  }

  if (detected.provider === 'claude' && provider !== 'claude') {
    return {
      valid: false,
      normalizedKey,
      detectedFormat: detected.label,
      suggestedProvider: 'claude',
      error: `Detected a ${detected.label} while Google Gemini is selected. Switch provider to Anthropic Claude to use this key.`,
    };
  }

  if (detected.provider === 'unknown') {
    return {
      valid: false,
      normalizedKey,
      detectedFormat: detected.label,
      error:
        provider === 'gemini'
          ? 'Expected a Google Gemini key starting with AQ. or AIza.'
          : 'Expected an Anthropic Claude key starting with sk-ant-api03-, sk-ant-api04-, or sk-ant-oat01-.',
    };
  }

  return {
    valid: true,
    normalizedKey,
    detectedFormat: detected.label,
  };
}

export function redactSecret(input: string, extraSecrets: string[] = []): string {
  if (!input) return '';
  let out = String(input);
  for (const secret of extraSecrets) {
    const clean = normalizePersonalApiKey(secret);
    if (clean && clean.length >= 6) {
      out = out.split(clean).join('[REDACTED]');
    }
    if (secret && secret.length >= 6) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  out = out
    .replace(/\bAQ\.[A-Za-z0-9._-]{8,}\b/g, '[REDACTED_GEMINI_KEY]')
    .replace(/\bAIza[0-9A-Za-z_-]{12,}\b/g, '[REDACTED_GEMINI_KEY]')
    .replace(/\bsk-ant-[A-Za-z0-9._-]{8,}\b/g, '[REDACTED_CLAUDE_KEY]')
    .replace(/\bsk-or-[A-Za-z0-9._-]{8,}\b/g, '[REDACTED_OPENROUTER_KEY]')
    .replace(/\bsk-[A-Za-z0-9._-]{16,}\b/g, '[REDACTED_API_KEY]')
    .replace(/\bBearer\s+[A-Za-z0-9._-]{16,}\b/gi, 'Bearer [REDACTED_TOKEN]');
  return out;
}

export function getStoredPersonalKey(provider: FallbackProvider): string {
  if (typeof window === 'undefined') return '';
  const direct = window.localStorage.getItem(PERSONAL_KEY_STORAGE_KEYS[provider]) || '';
  if (direct) return normalizePersonalApiKey(direct);

  // Migrate legacy single-slot key if it matches the requested provider
  const legacy = window.localStorage.getItem(LEGACY_PERSONAL_KEY) || '';
  if (legacy) {
    const detected = detectKeyFormat(legacy);
    if (detected.provider === provider) {
      const normalized = normalizePersonalApiKey(legacy);
      window.localStorage.setItem(PERSONAL_KEY_STORAGE_KEYS[provider], normalized);
      return normalized;
    }
  }
  return '';
}

export function saveStoredPersonalKey(provider: FallbackProvider, rawKey: string): string {
  const normalized = normalizePersonalApiKey(rawKey);
  if (typeof window !== 'undefined') {
    window.localStorage.setItem(PERSONAL_KEY_STORAGE_KEYS[provider], normalized);
  }
  return normalized;
}

export function clearStoredPersonalKey(provider: FallbackProvider): void {
  if (typeof window !== 'undefined') {
    window.localStorage.removeItem(PERSONAL_KEY_STORAGE_KEYS[provider]);
  }
}

export function getMaskedKeyBadge(provider: FallbackProvider): {
  configured: boolean;
  label: string;
} {
  const stored = getStoredPersonalKey(provider);
  if (!stored) return { configured: false, label: 'Not configured' };
  const detected = detectKeyFormat(stored);
  return {
    configured: true,
    label: `Configured (${detected.label})`,
  };
}

export const PRIMARY_KEY_STORAGE_KEY = 'harvest_primary_gemini_key';
export const DEFAULT_PRIMARY_GEMINI_KEY = '';

export function getStoredPrimaryApiKey(): string {
  if (typeof window === 'undefined') return DEFAULT_PRIMARY_GEMINI_KEY;
  const stored = window.localStorage.getItem(PRIMARY_KEY_STORAGE_KEY) || '';
  if (stored.trim()) {
    return normalizePersonalApiKey(stored);
  }
  return DEFAULT_PRIMARY_GEMINI_KEY;
}

export function saveStoredPrimaryApiKey(rawKey: string): string {
  const normalized = normalizePersonalApiKey(rawKey);
  if (typeof window !== 'undefined') {
    if (normalized) {
      window.localStorage.setItem(PRIMARY_KEY_STORAGE_KEY, normalized);
    } else {
      window.localStorage.removeItem(PRIMARY_KEY_STORAGE_KEY);
    }
  }
  return normalized || DEFAULT_PRIMARY_GEMINI_KEY;
}

export function clearStoredPrimaryApiKey(): void {
  if (typeof window !== 'undefined') {
    window.localStorage.removeItem(PRIMARY_KEY_STORAGE_KEY);
  }
}

export function getMaskedPrimaryKeyBadge(): {
  isCustom: boolean;
  label: string;
} {
  if (typeof window === 'undefined') return { isCustom: false, label: 'Default System Key Active' };
  const stored = window.localStorage.getItem(PRIMARY_KEY_STORAGE_KEY) || '';
  if (!stored.trim()) {
    return { isCustom: false, label: 'Default System Key Active (Server Environment)' };
  }
  const detected = detectKeyFormat(stored);
  return {
    isCustom: true,
    label: `Custom Primary Key Active (${detected.label})`,
  };
}

