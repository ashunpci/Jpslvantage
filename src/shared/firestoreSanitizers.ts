import type { RunAuditEntryRecord } from './types.ts';

export const VALID_AUDIT_SHEET_CATEGORIES = new Set<RunAuditEntryRecord['sheetCategory']>([
  'runOverview',
  'leadMaster',
  'discoverySources',
  'crawlEvidence',
  'gateAudit',
  'leadEnrichment',
  'leadContacts',
]);

export const VALID_AUDIT_OUTCOMES = new Set<RunAuditEntryRecord['outcome']>([
  'WORKED',
  'FAILED',
  'SKIPPED',
]);

export function sanitizeDocId(raw: string, prefix = 'id'): string {
  const cleaned = String(raw || '')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 110);
  return cleaned || `${prefix}_${Date.now()}`;
}

/**
 * Slices a trimmed string by Unicode code points so UTF-16 surrogate pairs are never split
 * and the resulting character count strictly satisfies Firestore Security Rules `string.size() <= max`.
 */
export function clampUnicodeStr(v: unknown, max: number): string {
  const s = String(v ?? '').trim();
  if (max <= 0 || !s) return '';
  if (s.length <= max) return s;
  let out = '';
  for (const ch of s) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out;
}

export function buildSanitizedRunAuditEntryPayload(
  entry: Omit<RunAuditEntryRecord, 'entryId' | 'createdAt'>,
  entryId: string,
  activeAuthUid?: string | null,
): Omit<RunAuditEntryRecord, 'createdAt'> {
  const safeEntryId = sanitizeDocId(entryId, 'aud');
  const safeRunId = sanitizeDocId(entry.runId, 'run');
  const safeScopeId = sanitizeDocId(entry.scopeId, 'scope');
  const safeOwnerId = clampUnicodeStr(activeAuthUid || entry.ownerId, 128);
  const safeSheetCategory: RunAuditEntryRecord['sheetCategory'] =
    VALID_AUDIT_SHEET_CATEGORIES.has(entry.sheetCategory)
      ? entry.sheetCategory
      : 'runOverview';
  const safeOutcome: RunAuditEntryRecord['outcome'] = VALID_AUDIT_OUTCOMES.has(entry.outcome)
    ? entry.outcome
    : 'FAILED';

  return {
    entryId: safeEntryId,
    ownerId: safeOwnerId,
    runId: safeRunId,
    scopeId: safeScopeId,
    sheetCategory: safeSheetCategory,
    outcome: safeOutcome,
    phase: clampUnicodeStr(entry.phase, 60),
    leadId: clampUnicodeStr(entry.leadId, 128),
    domain: clampUnicodeStr(entry.domain, 255),
    companyName: clampUnicodeStr(entry.companyName, 240),
    badge: clampUnicodeStr(entry.badge, 80),
    summary: clampUnicodeStr(entry.summary, 1000),
    errorReason: clampUnicodeStr(entry.errorReason, 1000),
    metricsText: clampUnicodeStr(entry.metricsText, 600),
    usedFallback: Boolean(entry.usedFallback),
    activeModel: clampUnicodeStr(entry.activeModel, 120),
  };
}
