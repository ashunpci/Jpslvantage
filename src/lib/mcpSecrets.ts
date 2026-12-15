/**
 * Browser-local storage for optional per-connector MCP auth tokens / API keys.
 * Tokens are NEVER written to Firestore; they stay on the user's device and are
 * transmitted exclusively in the `X-MCP-Auth-Token` request header to backend
 * `/api/mcp/*` proxy endpoints.
 */

const STORAGE_PREFIX = 'jio_vantage_mcp_token_v1:';

function storageKey(connectorId: string): string {
  return `${STORAGE_PREFIX}${String(connectorId || '').trim()}`;
}

export function getMcpConnectorToken(connectorId: string): string {
  if (typeof window === 'undefined' || !connectorId) return '';
  try {
    return window.localStorage.getItem(storageKey(connectorId)) || '';
  } catch {
    return '';
  }
}

export function setMcpConnectorToken(connectorId: string, token: string): void {
  if (typeof window === 'undefined' || !connectorId) return;
  try {
    const clean = String(token || '').trim();
    if (!clean) {
      window.localStorage.removeItem(storageKey(connectorId));
    } else {
      window.localStorage.setItem(storageKey(connectorId), clean);
    }
  } catch {
    // Storage unavailable (private mode or quota)
  }
}

export function clearMcpConnectorToken(connectorId: string): void {
  if (typeof window === 'undefined' || !connectorId) return;
  try {
    window.localStorage.removeItem(storageKey(connectorId));
  } catch {
    // Ignore storage errors
  }
}

export function hasMcpConnectorToken(connectorId: string): boolean {
  return Boolean(getMcpConnectorToken(connectorId));
}
