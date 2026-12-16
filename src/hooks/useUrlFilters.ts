import { useCallback, useEffect, useState } from 'react';
import type { AuditSheetCategory, NavTab, UrlFilterState } from '../shared/types.ts';

const VALID_TABS: NavTab[] = [
  'home',
  'create-scope',
  'scopes',
  'scope-detail',
  'console',
  'audit-trail',
  'leads',
  'gate-exceptions',
  'contacts',
  'sources',
  'mcp-connectors',
  'ai-settings',
  'rules',
  'admin-access',
  'tech-logs',
];

const VALID_SHEETS: AuditSheetCategory[] = [
  'runOverview',
  'leadMaster',
  'discoverySources',
  'crawlEvidence',
  'gateAudit',
  'leadEnrichment',
  'leadContacts',
];

const DEFAULT_FILTERS: UrlFilterState = {
  tab: 'home',
  scopeId: '',
  runId: '',
  status: '',
  outcome: '',
  tier: '',
  icp: '',
  modelState: 'all',
  dateFrom: '',
  dateTo: '',
  q: '',
  sheet: 'runOverview',
};

function readFiltersFromWindow(): UrlFilterState {
  if (typeof window === 'undefined') return DEFAULT_FILTERS;
  const sp = new URLSearchParams(window.location.search);
  const tabParam = (sp.get('tab') || 'home') as NavTab;
  const sheetParam = (sp.get('sheet') || 'runOverview') as AuditSheetCategory;
  const modelParam = sp.get('modelState') || 'all';

  return {
    tab: VALID_TABS.includes(tabParam) ? tabParam : 'home',
    scopeId: sp.get('scopeId') || '',
    runId: sp.get('runId') || '',
    status: sp.get('status') || '',
    outcome: sp.get('outcome') || '',
    tier: sp.get('tier') || '',
    icp: sp.get('icp') || '',
    modelState:
      modelParam === 'primary' || modelParam === 'fallback' ? modelParam : 'all',
    dateFrom: sp.get('dateFrom') || '',
    dateTo: sp.get('dateTo') || '',
    q: sp.get('q') || '',
    sheet: VALID_SHEETS.includes(sheetParam) ? sheetParam : 'runOverview',
  };
}

function writeFiltersToWindow(next: UrlFilterState, replace = false): void {
  if (typeof window === 'undefined') return;
  const sp = new URLSearchParams();
  if (next.tab && next.tab !== 'home') sp.set('tab', next.tab);
  if (next.scopeId) sp.set('scopeId', next.scopeId);
  if (next.runId) sp.set('runId', next.runId);
  if (next.status) sp.set('status', next.status);
  if (next.outcome) sp.set('outcome', next.outcome);
  if (next.tier) sp.set('tier', next.tier);
  if (next.icp) sp.set('icp', next.icp);
  if (next.modelState && next.modelState !== 'all') sp.set('modelState', next.modelState);
  if (next.dateFrom) sp.set('dateFrom', next.dateFrom);
  if (next.dateTo) sp.set('dateTo', next.dateTo);
  if (next.q) sp.set('q', next.q);
  if (next.sheet && next.sheet !== 'runOverview') sp.set('sheet', next.sheet);

  const queryStr = sp.toString();
  const nextUrl = `${window.location.pathname}${queryStr ? `?${queryStr}` : ''}`;
  if (replace) {
    window.history.replaceState({}, '', nextUrl);
  } else {
    window.history.pushState({}, '', nextUrl);
  }
}

export function useUrlFilters() {
  const [filters, setFiltersState] = useState<UrlFilterState>(() => readFiltersFromWindow());

  useEffect(() => {
    const onPopState = () => {
      setFiltersState(readFiltersFromWindow());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const updateFilters = useCallback(
    (patch: Partial<UrlFilterState>, options?: { replace?: boolean; clearOthers?: boolean }) => {
      setFiltersState((prev) => {
        const base = options?.clearOthers
          ? { ...DEFAULT_FILTERS, tab: patch.tab ?? prev.tab }
          : prev;
        const next: UrlFilterState = { ...base, ...patch };
        writeFiltersToWindow(next, options?.replace ?? false);
        return next;
      });
    },
    [],
  );

  const navigateTo = useCallback(
    (tab: NavTab, patch: Partial<Omit<UrlFilterState, 'tab'>> = {}, preserveScope = true) => {
      setFiltersState((prev) => {
        const next: UrlFilterState = {
          ...DEFAULT_FILTERS,
          tab,
          scopeId: preserveScope ? prev.scopeId : '',
          ...patch,
        };
        writeFiltersToWindow(next, false);
        return next;
      });
    },
    [],
  );

  const resetFilters = useCallback(() => {
    setFiltersState((prev) => {
      const next: UrlFilterState = {
        ...DEFAULT_FILTERS,
        tab: prev.tab,
        scopeId: prev.scopeId,
      };
      writeFiltersToWindow(next, false);
      return next;
    });
  }, []);

  const copyShareableLink = useCallback(async (): Promise<boolean> => {
    const url = window.location.href;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(url);
        return true;
      }
    } catch {
      // Fallback below for iframe contexts where Clipboard API is restricted
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = url;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }, []);

  const activeFilterCount = [
    filters.runId,
    filters.status,
    filters.outcome,
    filters.tier,
    filters.icp,
    filters.modelState !== 'all' ? filters.modelState : '',
    filters.dateFrom,
    filters.dateTo,
    filters.q,
  ].filter(Boolean).length;

  return {
    filters,
    updateFilters,
    navigateTo,
    resetFilters,
    copyShareableLink,
    activeFilterCount,
  };
}
