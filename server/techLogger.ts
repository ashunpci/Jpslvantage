import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import { redactSecret } from '../src/shared/keyFormats.ts';
import type { TechLogEntry, TechLogLevel, TechLogSubsystem } from '../src/shared/types.ts';

const MAX_BUFFERED_LOGS = 2500;

export interface TechLogContext {
  runId?: string;
  scopeId?: string;
  leadId?: string;
  domain?: string;
  actorEmail?: string;
}

const techLogContextStorage = new AsyncLocalStorage<TechLogContext>();
const ringBuffer: TechLogEntry[] = [];

function clamp(val: unknown, max: number): string {
  if (typeof val !== 'string') return '';
  return redactSecret(val.trim()).slice(0, max);
}

export function runWithTechLogContext<T>(ctx: TechLogContext, fn: () => T): T {
  const prev = techLogContextStorage.getStore() || {};
  const merged: TechLogContext = {
    runId: ctx.runId || prev.runId,
    scopeId: ctx.scopeId || prev.scopeId,
    leadId: ctx.leadId || prev.leadId,
    domain: ctx.domain || prev.domain,
    actorEmail: ctx.actorEmail || prev.actorEmail,
  };
  return techLogContextStorage.run(merged, fn);
}

export function getCurrentTechLogContext(): TechLogContext {
  return techLogContextStorage.getStore() || {};
}

export function logTechEvent(params: {
  level?: TechLogLevel;
  subsystem: TechLogSubsystem | string;
  message: string;
  runId?: string;
  scopeId?: string;
  leadId?: string;
  domain?: string;
  actorEmail?: string;
  provider?: string;
  source?: string;
  model?: string;
  targetUrl?: string;
  method?: string;
  path?: string;
  status?: number;
  httpStatus?: number;
  durationMs?: number;
  details?: unknown;
  stack?: string;
}): TechLogEntry {
  const ctx = techLogContextStorage.getStore() || {};
  let detailsStr = '';
  if (typeof params.details === 'string') {
    detailsStr = params.details;
  } else if (params.details !== undefined && params.details !== null) {
    try {
      detailsStr = JSON.stringify(params.details);
    } catch {
      detailsStr = String(params.details);
    }
  }
  const entry: TechLogEntry = {
    id: `tlog_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
    timestamp: new Date().toISOString(),
    level: params.level || 'info',
    subsystem: clamp(params.subsystem || 'service', 40) || 'service',
    message: clamp(params.message || 'Event recorded', 900),
    runId: clamp(params.runId || ctx.runId || '', 128) || undefined,
    scopeId: clamp(params.scopeId || ctx.scopeId || '', 128) || undefined,
    leadId: clamp(params.leadId || ctx.leadId || '', 128) || undefined,
    domain: clamp(params.domain || ctx.domain || '', 255) || undefined,
    actorEmail: clamp(params.actorEmail || ctx.actorEmail || '', 200) || undefined,
    provider: clamp(params.provider || params.source || '', 80) || undefined,
    model: clamp(params.model || '', 120) || undefined,
    targetUrl: clamp(params.targetUrl || '', 550) || undefined,
    method: clamp(params.method || '', 16) || undefined,
    path: clamp(params.path || '', 380) || undefined,
    status:
      typeof params.status === 'number' && Number.isFinite(params.status)
        ? params.status
        : typeof params.httpStatus === 'number' && Number.isFinite(params.httpStatus)
          ? params.httpStatus
          : undefined,
    durationMs:
      typeof params.durationMs === 'number' && Number.isFinite(params.durationMs)
        ? Math.max(0, Math.round(params.durationMs))
        : undefined,
    details: detailsStr ? clamp(detailsStr, 2200) : undefined,
    stack: params.stack ? clamp(params.stack, 3000) : undefined,
  };

  ringBuffer.push(entry);
  if (ringBuffer.length > MAX_BUFFERED_LOGS) {
    ringBuffer.splice(0, ringBuffer.length - MAX_BUFFERED_LOGS);
  }
  return entry;
}

export function getTechLogs(filters?: {
  level?: string;
  subsystem?: string;
  runId?: string;
  scopeId?: string;
  q?: string;
  limit?: number;
}): { logs: TechLogEntry[]; totalBuffered: number } {
  const level = (filters?.level || '').trim().toLowerCase();
  const subsystem = (filters?.subsystem || '').trim().toLowerCase();
  const runId = (filters?.runId || '').trim();
  const scopeId = (filters?.scopeId || '').trim();
  const q = (filters?.q || '').trim().toLowerCase();
  const limit = Math.min(2000, Math.max(1, Number(filters?.limit) || 400));

  let items = [...ringBuffer].reverse();

  if (level && level !== 'all') {
    items = items.filter((item) => item.level === level);
  }
  if (subsystem && subsystem !== 'all') {
    items = items.filter((item) => item.subsystem.toLowerCase() === subsystem);
  }
  if (runId && runId !== 'all') {
    items = items.filter((item) => item.runId === runId);
  }
  if (scopeId && scopeId !== 'all') {
    items = items.filter((item) => item.scopeId === scopeId);
  }
  if (q) {
    items = items.filter((item) => {
      const hay = `${item.message} ${item.subsystem} ${item.path || ''} ${item.targetUrl || ''} ${item.domain || ''} ${item.runId || ''} ${item.provider || ''} ${item.model || ''} ${item.details || ''} ${item.actorEmail || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }

  return {
    logs: items.slice(0, limit),
    totalBuffered: ringBuffer.length,
  };
}

export function clearTechLogs(): number {
  const cleared = ringBuffer.length;
  ringBuffer.length = 0;
  logTechEvent({
    level: 'info',
    subsystem: 'service',
    message: `Technical log buffer cleared (${cleared} prior entries removed).`,
  });
  return cleared;
}

export function getRuntimeMetrics() {
  const mem = process.memoryUsage();
  return {
    uptimeSeconds: Math.round(process.uptime()),
    nodeVersion: process.version,
    memoryRssMb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
    heapUsedMb: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
    heapTotalMb: Math.round((mem.heapTotal / 1024 / 1024) * 10) / 10,
    platform: process.platform,
  };
}
