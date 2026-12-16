import * as cheerio from 'cheerio';
import {
  ALL_BUILTIN_SOURCE_IDS,
  ALL_DEFAULT_TARGET_AUDIENCES,
  BUILTIN_DISCOVERY_SOURCES,
  DEFAULT_DAILY_EMAIL_TARGET,
} from '../src/shared/catalog.ts';
import { CURATED_MCP_CATALOG } from '../src/shared/mcpCatalog.ts';
import {
  detectScopeTargetingMode,
  isCrossBorderFxScope,
  looksLikeArticleOrGenericTitle,
} from '../src/shared/scopeMode.ts';
import {
  allocateUniqueRuleCode,
  clampDailyEmailTarget,
  evaluateScopeQualityDeterministic,
  findMatchingRuleForUpdate,
  normalizeRuleCodeKey,
  normalizeSourceUrlKey,
  type ScopeQualityEvaluationInput,
} from '../src/shared/scopeQuality.ts';
import type {
  AiEvaluationMode,
  AiScopeBlueprint,
  AiScopeSuggestionBuiltinSource,
  AiScopeSuggestionCustomSource,
  AiScopeSuggestionMcpConnector,
  AiScopeSuggestionRule,
  CustomAccessPattern,
  GateRuleCategory,
  LeadLifecycleStage,
  McpAuthType,
  McpCatalogEntry,
  McpPerspective,
  McpTransportType,
  ModelExecutionMeta,
  ModelPolicyConfig,
  ScopeImprovementFieldUpdates,
  ScopeImprovementPlan,
  ScopeImprovementRuleUpdate,
  ScopeQualityAuditReport,
  ScopeSourceProbeResult,
} from '../src/shared/types.ts';
import {
  isDirectoryOrSocialDomain,
  looksLikeArticleOrEditorialUrl,
  normalizeDomain,
} from './domain.ts';
import { extractJsonFromModelText, generateWithModelPolicy, Type } from './gemini.ts';
import { safeFetch } from './ssrf.ts';

const VALID_RULE_CATEGORIES = new Set<GateRuleCategory>(['ICP', 'GATE', 'EXCLUSION', 'SIGNAL']);
const VALID_AI_MODES = new Set<AiEvaluationMode>(['lite_hybrid', 'lite_full', 'hydrogen_deep']);
const VALID_ACCESS_PATTERNS = new Set<CustomAccessPattern>([
  'JSON_API',
  'SSR_HTML',
  'XML_SITEMAP',
  'MANUAL_LIST',
]);
const BUILTIN_ID_SET = new Set<string>(ALL_BUILTIN_SOURCE_IDS);

const SCOPE_ARCHITECT_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    name: {
      type: Type.STRING,
      description: 'Concise 3-7 word scope title (e.g., "Indian B2B SaaS & Dev Agencies").',
    },
    description: {
      type: Type.STRING,
      description: 'Clear 2-3 sentence plain-English scope summary describing target audiences, geography, and business fit.',
    },
    targetDomain: {
      type: Type.STRING,
      description: 'Comma-separated target verticals/industries (e.g., "B2B SaaS, Product Engineering, Cloud Consultancies").',
    },
    entityLabel: {
      type: Type.STRING,
      description: 'Short noun for target records (e.g., "Organization", "Company", "Individual", "Agency", "Research Buyer").',
    },
    targetAudiences: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description:
        '2 to 5 target audience categories matching the prompt. Prefer matching values from the provided audience list (Businesses, Individuals, Decision-Makers, etc.) and optionally include 1-2 custom scope-specific categories.',
    },
    dailyEmailTarget: {
      type: Type.INTEGER,
      description:
        'Daily email contacts target requested or appropriate for this scope (integer between 10 and 5000; honor any explicit number mentioned in the user prompt, otherwise default 50).',
    },
    defaultPurposeCode: {
      type: Type.STRING,
      description: 'Optional RBI/export purpose code if relevant to Indian cross-border payments (e.g., "P0802"), otherwise empty string "".',
    },
    evaluatorPromptContext: {
      type: Type.STRING,
      description: 'Actionable plain-English evaluation instructions for the AI lead auditor: what qualifies a target, red flags to reject, and preferred signals.',
    },
    aiMode: {
      type: Type.STRING,
      description: 'Recommended AI checking depth: "lite_hybrid" (default fast balanced), "lite_full", or "hydrogen_deep".',
    },
    maxLeadsPerRun: {
      type: Type.INTEGER,
      description: 'Recommended batch size per run between 25 and 500 scaled to meet dailyEmailTarget.',
    },
    concurrency: {
      type: Type.INTEGER,
      description: 'Recommended worker speed between 1 and 5 (default 5).',
    },
    autoEnrichTier1And2: {
      type: Type.BOOLEAN,
      description: 'Whether qualified leads should automatically fetch Contact Us emails, phones, LinkedIn, and corporate details.',
    },
    enableSearchGrounding: {
      type: Type.BOOLEAN,
      description: 'Whether Google Search grounding should be enabled to uncover extra public details.',
    },
    recommendedBuiltinSources: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          sourceId: { type: Type.STRING },
          reason: { type: Type.STRING },
        },
        required: ['sourceId', 'reason'],
      },
      description: 'Subset of the built-in discovery source IDs that best fit the prompt.',
    },
    suggestedSourceUrls: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          name: { type: Type.STRING },
          endpointUrl: { type: Type.STRING },
          accessPattern: { type: Type.STRING },
          reason: { type: Type.STRING },
        },
        required: ['name', 'endpointUrl', 'reason'],
      },
      description:
        '6 to 9 real, live, openly accessible public directory, industry association, chamber of commerce, or listing URLs (https://...) that return HTTP 200 without Cloudflare/login walls. Never invent guessed deep paths.',
    },
    suggestedRules: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          category: { type: Type.STRING, description: 'One of: ICP, GATE, EXCLUSION, SIGNAL' },
          code: { type: Type.STRING, description: 'Short uppercase code such as ICP-01, G1, E1, S1' },
          name: { type: Type.STRING },
          description: { type: Type.STRING },
          purposeCode: { type: Type.STRING },
          billingModel: { type: Type.STRING },
          enabled: { type: Type.BOOLEAN },
          reason: { type: Type.STRING },
        },
        required: ['category', 'code', 'name', 'description'],
      },
      description: 'Tailored set of 10 to 16 qualification rules spanning ICP (2-3), GATE (3-5), EXCLUSION (2-4), and SIGNAL (3-5).',
    },
    suggestedMcpConnectors: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          catalogId: {
            type: Type.STRING,
            description:
              'Exact catalogId from AVAILABLE MCP CONNECTORS (or empty string "" if proposing a specialized public https:// MCP endpoint).',
          },
          name: { type: Type.STRING },
          provider: { type: Type.STRING },
          description: { type: Type.STRING },
          endpointUrl: { type: Type.STRING },
          docsUrl: { type: Type.STRING },
          transport: { type: Type.STRING, description: '"streamable_http" or "sse"' },
          authType: { type: Type.STRING, description: '"none", "bearer", or "api_key"' },
          authHeaderName: { type: Type.STRING },
          perspective: {
            type: Type.STRING,
            description: '"lead_enrichment", "lead_lifecycle", "business_growth", or "full_funnel"',
          },
          category: { type: Type.STRING },
          defaultToolName: { type: Type.STRING },
          autoRunOnEnrich: { type: Type.BOOLEAN },
          reason: { type: Type.STRING },
        },
        required: ['name', 'reason'],
      },
      description:
        '3 to 5 most relevant MCP connectors from the catalog (or custom public MCP servers) that boost lead enrichment, contact accuracy, market research, or CRM lifecycle conversion for this scope.',
    },
    summaryRationale: {
      type: Type.STRING,
      description: '1-2 sentence summary explaining how the suggested sources, MCP connectors, target audiences, and gates match the prompt.',
    },
  },
  required: [
    'name',
    'description',
    'targetDomain',
    'targetAudiences',
    'evaluatorPromptContext',
    'recommendedBuiltinSources',
    'suggestedSourceUrls',
    'suggestedRules',
    'suggestedMcpConnectors',
    'summaryRationale',
  ],
};

const GROUNDED_WORKING_URLS_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    urls: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          name: { type: Type.STRING },
          endpointUrl: { type: Type.STRING },
          reason: { type: Type.STRING },
        },
        required: ['name', 'endpointUrl', 'reason'],
      },
      description:
        '6 to 10 verified, currently live public directory, member list, or association URLs found in live web search results (no login walls, no 404s).',
    },
  },
  required: ['urls'],
};

export function sanitizePublicHttpsUrl(raw: string): string {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  const withScheme = /^https?:\/\//i.test(clean) ? clean : `https://${clean}`;
  try {
    const u = new URL(withScheme);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    const host = u.hostname.toLowerCase();
    if (
      !host ||
      !host.includes('.') ||
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host === 'example.com' ||
      host === 'example.org' ||
      host === 'yourdomain.com' ||
      /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)
    ) {
      return '';
    }
    return u.toString().slice(0, 900);
  } catch {
    return '';
  }
}

function inferAccessPatternFromUrl(url: string, rawPattern?: string): CustomAccessPattern {
  const clean = String(rawPattern || '').trim().toUpperCase() as CustomAccessPattern;
  if (VALID_ACCESS_PATTERNS.has(clean) && clean !== 'MANUAL_LIST') {
    return clean;
  }
  const lower = url.toLowerCase();
  if (lower.endsWith('.xml') || lower.includes('sitemap')) return 'XML_SITEMAP';
  if (lower.endsWith('.json') || lower.includes('/api/')) return 'JSON_API';
  return 'SSR_HTML';
}

export interface WorkingUrlProbeOutcome {
  working: boolean;
  finalUrl: string;
  httpStatus?: number;
  extractedLinks?: number;
  note: string;
}

const SOFT_404_TITLE_RE =
  /\b(404|page not found|not found|access denied|just a moment|attention required|verify you are human|error 403|forbidden|domain for sale|parked domain|site can.?t be reached)\b/i;

/**
 * Live-verifies whether a proposed harvesting source URL actually loads cleanly (HTTP 2xx/3xx,
 * not bot-blocked 403/429, not 404/5xx, not soft-404 / parked / Cloudflare challenge).
 */
export async function probeProposedWorkingUrl(rawUrl: string): Promise<WorkingUrlProbeOutcome> {
  const cleanUrl = sanitizePublicHttpsUrl(rawUrl);
  if (!cleanUrl) {
    return { working: false, finalUrl: rawUrl, note: 'Invalid or non-public URL.' };
  }

  try {
    const res = await safeFetch(
      cleanUrl,
      {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,application/xml,application/json,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      },
      6000,
    );

    const finalUrl = res.url || cleanUrl;
    if (res.status < 200 || res.status >= 400) {
      return {
        working: false,
        finalUrl,
        httpStatus: res.status,
        note: `Returned HTTP ${res.status}`,
      };
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const body = (await res.text()).slice(0, 120_000);
    const trimmed = body.trim();
    if (!trimmed) {
      return {
        working: false,
        finalUrl,
        httpStatus: res.status,
        note: 'Empty response body',
      };
    }

    if (
      contentType.includes('json') ||
      contentType.includes('xml') ||
      trimmed.startsWith('{') ||
      trimmed.startsWith('[') ||
      trimmed.startsWith('<?xml')
    ) {
      return {
        working: true,
        finalUrl,
        httpStatus: res.status,
        note: `Verified working (HTTP ${res.status})`,
      };
    }

    const $ = cheerio.load(trimmed);
    const title = ($('title').first().text() || '').trim();
    const h1 = ($('h1').first().text() || '').trim();
    if (SOFT_404_TITLE_RE.test(title) || SOFT_404_TITLE_RE.test(h1)) {
      return {
        working: false,
        finalUrl,
        httpStatus: res.status,
        note: `Soft error or anti-bot wall ("${(title || h1).slice(0, 60)}")`,
      };
    }

    if (
      looksLikeArticleOrEditorialUrl(finalUrl) ||
      looksLikeArticleOrGenericTitle(title) ||
      looksLikeArticleOrGenericTitle(h1)
    ) {
      return {
        working: false,
        finalUrl,
        httpStatus: res.status,
        note: `Skipped editorial/article page ("${(title || h1 || finalUrl).slice(0, 60)}")`,
      };
    }

    const sourceDomain = normalizeDomain(finalUrl);
    const externalDomains = new Set<string>();
    $('a[href^="http"]').each((_, el) => {
      const href = $(el).attr('href') || '';
      const d = normalizeDomain(href);
      if (d && d !== sourceDomain && !isDirectoryOrSocialDomain(d)) {
        externalDomains.add(d);
      }
    });

    return {
      working: true,
      finalUrl,
      httpStatus: res.status,
      extractedLinks: externalDomains.size,
      note:
        externalDomains.size > 0
          ? `Verified working (HTTP ${res.status} · ${externalDomains.size} outbound domains)`
          : `Verified working (HTTP ${res.status})`,
    };
  } catch (err) {
    return {
      working: false,
      finalUrl: cleanUrl,
      note: err instanceof Error ? err.message.slice(0, 100) : 'Unreachable URL',
    };
  }
}

/**
 * Filters a list of proposed source URLs in parallel, keeping ONLY genuinely working URLs
 * (HTTP 2xx/3xx with clean responses). Accepts an optional probe override for unit tests.
 */
export async function filterVerifiedWorkingSourceUrls(
  candidates: AiScopeSuggestionCustomSource[],
  options?: {
    maxKeep?: number;
    excludeUrls?: string[];
    probeFn?: (url: string) => Promise<WorkingUrlProbeOutcome>;
  },
): Promise<{
  working: AiScopeSuggestionCustomSource[];
  droppedCount: number;
}> {
  const maxKeep = options?.maxKeep ?? 6;
  const probe = options?.probeFn ?? probeProposedWorkingUrl;
  const excludeSet = new Set(
    (options?.excludeUrls || []).map((u) => normalizeSourceUrlKey(u)).filter(Boolean),
  );

  // Deduplicate incoming candidates before probing
  const deduped: AiScopeSuggestionCustomSource[] = [];
  const seenInput = new Set<string>();
  for (const item of candidates) {
    const clean = sanitizePublicHttpsUrl(item.endpointUrl);
    if (!clean) continue;
    const key = normalizeSourceUrlKey(clean);
    if (!key || seenInput.has(key) || excludeSet.has(key)) continue;
    seenInput.add(key);
    deduped.push({ ...item, endpointUrl: clean });
  }

  const probeResults = await Promise.all(
    deduped.map(async (item) => {
      const outcome = await probe(item.endpointUrl);
      return { item, outcome };
    }),
  );

  const working: AiScopeSuggestionCustomSource[] = [];
  const seenFinal = new Set<string>();
  let droppedCount = 0;

  for (const { item, outcome } of probeResults) {
    if (!outcome.working) {
      droppedCount++;
      continue;
    }
    const finalClean = sanitizePublicHttpsUrl(outcome.finalUrl) || item.endpointUrl;
    const finalKey = normalizeSourceUrlKey(finalClean);
    if (!finalKey || seenFinal.has(finalKey) || excludeSet.has(finalKey)) {
      continue;
    }
    seenFinal.add(finalKey);
    working.push({
      ...item,
      endpointUrl: finalClean,
      accessPattern: inferAccessPatternFromUrl(finalClean, item.accessPattern),
      verifiedHttpStatus: outcome.httpStatus || 200,
      verifiedNote: outcome.note,
    });
    if (working.length >= maxKeep) break;
  }

  return { working, droppedCount };
}

export interface RawScopeArchitectPayload {
  name?: string;
  description?: string;
  targetDomain?: string;
  entityLabel?: string;
  targetAudiences?: unknown;
  dailyEmailTarget?: unknown;
  defaultPurposeCode?: string;
  evaluatorPromptContext?: string;
  aiMode?: string;
  maxLeadsPerRun?: unknown;
  concurrency?: unknown;
  autoEnrichTier1And2?: unknown;
  enableSearchGrounding?: unknown;
  recommendedBuiltinSources?: Array<{ sourceId?: string; reason?: string }>;
  suggestedSourceUrls?: Array<{
    name?: string;
    endpointUrl?: string;
    accessPattern?: string;
    reason?: string;
  }>;
  suggestedRules?: Array<{
    category?: string;
    code?: string;
    name?: string;
    description?: string;
    purposeCode?: string;
    billingModel?: string;
    enabled?: unknown;
    reason?: string;
  }>;
  suggestedMcpConnectors?: Array<{
    catalogId?: string;
    name?: string;
    provider?: string;
    description?: string;
    endpointUrl?: string;
    docsUrl?: string;
    transport?: string;
    authType?: string;
    authHeaderName?: string;
    perspective?: string;
    category?: string;
    defaultToolName?: string;
    autoRunOnEnrich?: unknown;
    reason?: string;
  }>;
  summaryRationale?: string;
}

const VALID_MCP_PERSPECTIVES = new Set<McpPerspective>([
  'lead_enrichment',
  'lead_lifecycle',
  'business_growth',
  'full_funnel',
]);
const MCP_CATALOG_BY_ID = new Map<string, McpCatalogEntry>(
  CURATED_MCP_CATALOG.map((item) => [item.catalogId, item]),
);

function mcpEntryToSuggestion(
  entry: McpCatalogEntry,
  reason?: string,
  overrides?: {
    defaultToolName?: string;
    autoRunOnEnrich?: boolean;
  },
): AiScopeSuggestionMcpConnector {
  const defaultTool =
    String(overrides?.defaultToolName || '').trim().slice(0, 120) || entry.sampleTools[0] || '';
  return {
    catalogId: entry.catalogId,
    name: entry.name,
    provider: entry.provider,
    description: entry.description,
    endpointUrl: entry.defaultEndpointUrl,
    docsUrl: entry.docsUrl,
    transport: entry.transport,
    authType: entry.authType,
    authHeaderName: entry.authHeaderName,
    perspective: entry.perspective,
    category: entry.category,
    lifecycleStages: [...entry.lifecycleStages],
    growthOutcomes: [...entry.growthOutcomes],
    defaultToolName: defaultTool,
    autoRunOnEnrich: overrides?.autoRunOnEnrich ?? entry.perspective === 'lead_enrichment',
    reason: String(reason || entry.recommendedFor).trim().slice(0, 240),
    isCustom: false,
  };
}

function matchCatalogMcpEntry(item: {
  catalogId?: string;
  name?: string;
  provider?: string;
  endpointUrl?: string;
}): McpCatalogEntry | undefined {
  const cid = String(item.catalogId || '').trim();
  if (cid && MCP_CATALOG_BY_ID.has(cid)) return MCP_CATALOG_BY_ID.get(cid);
  const urlKey = String(item.endpointUrl || '')
    .trim()
    .toLowerCase()
    .replace(/\/+$/, '');
  if (urlKey) {
    const byUrl = CURATED_MCP_CATALOG.find(
      (e) => e.defaultEndpointUrl.toLowerCase().replace(/\/+$/, '') === urlKey,
    );
    if (byUrl) return byUrl;
  }
  const nameLower = String(item.name || '').trim().toLowerCase();
  const providerLower = String(item.provider || '').trim().toLowerCase();
  if (nameLower || providerLower) {
    return CURATED_MCP_CATALOG.find(
      (e) =>
        (nameLower && e.name.toLowerCase() === nameLower) ||
        (providerLower && e.provider.toLowerCase() === providerLower),
    );
  }
  return undefined;
}

function recommendMcpConnectorsDeterministic(params: {
  prompt: string;
  name: string;
  description: string;
  targetDomain: string;
  evaluatorPromptContext: string;
  isPersonOnly: boolean;
  isFxScope: boolean;
  excludeCatalogIds?: Set<string>;
}): AiScopeSuggestionMcpConnector[] {
  const text = `${params.prompt} ${params.name} ${params.description} ${params.targetDomain} ${params.evaluatorPromptContext}`.toLowerCase();
  const scores = new Map<string, { score: number; reason: string }>();

  const boost = (catalogId: string, delta: number, reason: string) => {
    const prev = scores.get(catalogId);
    scores.set(catalogId, {
      score: (prev?.score || 0) + delta,
      reason: prev && prev.score >= delta ? prev.reason : reason,
    });
  };

  // Universal high-signal enrichment backbone
  boost(
    'mcp_apollo',
    18,
    'Verifies decision-maker work emails, titles, and firmographics for this scope.',
  );
  boost(
    'mcp_firecrawl',
    16,
    'Deep-crawls JS-heavy target websites, leadership directories, and Contact Us pages.',
  );
  boost(
    'mcp_exa',
    15,
    'Finds lookalike prospects, executive profiles, and live market expansion signals.',
  );
  boost(
    'mcp_hunter',
    12,
    'Validates domain email patterns and SMTP deliverability to hit daily email targets cleanly.',
  );

  if (/\b(seo|marketing|agency|agencies|shopify|d2c|ecommerce|e-commerce|digital|growth|traffic)\b/i.test(text)) {
    boost(
      'mcp_ahrefs',
      24,
      'Audits prospect organic traffic, domain rating, and keyword gaps to qualify growth potential.',
    );
    boost(
      'mcp_semrush',
      18,
      'Surfaces competitor benchmarks and paid-search intent for agency/marketing outreach.',
    );
  }

  if (/\b(research|market research|insights|consulting|analyst|intelligence|b2b|fmcg|bfsi|pharma|healthcare|enterprise)\b/i.test(text)) {
    boost(
      'mcp_tavily',
      22,
      'Runs live web intelligence on company news, buyer roles, and intent triggers.',
    );
    boost(
      'mcp_exa',
      12,
      'Discovers lookalike B2B buyer accounts and research/insights leadership contacts.',
    );
    boost(
      'mcp_notion',
      10,
      'Publishes structured company research dossiers and outreach briefs for sales teams.',
    );
  }

  if (/\b(india|indian|inr|gst|cin|mca|roc|zoho|bengaluru|mumbai|delhi|noida|pune|hyderabad)\b/i.test(text)) {
    boost(
      'mcp_zoho_crm',
      16,
      'Syncs qualified Indian & global leads and GST/CIN enrichment straight into Zoho CRM.',
    );
    if (!params.isPersonOnly) {
      boost(
        'mcp_mca_compliance',
        18,
        'Verifies corporate registration, active statutory standing, and director provenance.',
      );
    }
    if (/\b(payment|invoice|retainer|billing|saas|checkout)\b/i.test(text) && !params.isPersonOnly) {
      boost(
        'mcp_razorpay',
        12,
        'Supports INR invoicing and payment link workflows once qualified leads reach Proposal.',
      );
    }
  }

  if (params.isFxScope && !params.isPersonOnly) {
    boost(
      'mcp_mca_compliance',
      20,
      'Validates corporate registration and KYB standing for cross-border payment prospects.',
    );
    boost(
      'mcp_stripe',
      14,
      'Connects international billing and subscription lifecycle tracking from Proposal to Won.',
    );
  }

  if (/\b(hubspot|crm|pipeline|deal|sales)\b/i.test(text)) {
    boost(
      'mcp_hubspot',
      20,
      'Automatically creates HubSpot contacts, companies, and deals when leads qualify.',
    );
  }
  if (/\b(salesforce)\b/i.test(text)) {
    boost(
      'mcp_salesforce',
      22,
      'Syncs qualified enterprise accounts and contacts into Salesforce pipelines.',
    );
  }
  if (/\b(outreach|cold email|email|daily|campaign|sequence|followup|follow-up)\b/i.test(text)) {
    boost(
      'mcp_instantly',
      15,
      'Enrolls enriched qualified contacts directly into daily outbound email sequences.',
    );
    boost(
      'mcp_calcom',
      9,
      'Turns positive outreach replies into scheduled discovery meetings.',
    );
  }
  if (/\b(hubspot|crm|pipedrive|salesforce|zoho)\b/i.test(text) === false) {
    boost(
      'mcp_hubspot',
      11,
      'Syncs qualified leads and contact channels into a structured CRM deal pipeline.',
    );
  }

  const ranked = CURATED_MCP_CATALOG.filter((entry) => {
    if (params.excludeCatalogIds?.has(entry.catalogId)) return false;
    if (
      params.isPersonOnly &&
      (entry.catalogId === 'mcp_mca_compliance' ||
        entry.catalogId === 'mcp_razorpay' ||
        entry.catalogId === 'mcp_stripe')
    ) {
      return false;
    }
    return true;
  })
    .map((entry) => ({
      entry,
      score: scores.get(entry.catalogId)?.score || 0,
      reason: scores.get(entry.catalogId)?.reason || entry.recommendedFor,
    }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);

  return ranked
    .slice(0, 4)
    .map((item) => mcpEntryToSuggestion(item.entry, item.reason));
}

function normalizeTargetAudiences(raw: unknown, userSelected?: string[]): string[] {
  const combined: string[] = [];
  const seen = new Set<string>();
  const add = (val: string) => {
    const clean = val.trim().slice(0, 80);
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    combined.push(clean);
  };

  if (Array.isArray(userSelected)) {
    for (const item of userSelected) {
      if (typeof item === 'string') add(item);
    }
  }
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string') add(item);
    }
  }
  if (combined.length === 0) {
    combined.push('Businesses (B2B Companies)');
  }
  return combined.slice(0, 12);
}

export function normalizeScopeBlueprint(params: {
  prompt: string;
  raw: RawScopeArchitectPayload;
  modelMeta: ModelExecutionMeta;
  requestedDailyEmailTarget?: number;
  requestedTargetAudiences?: string[];
}): AiScopeBlueprint {
  const r = params.raw || {};
  const cleanPrompt = params.prompt.trim();

  const name =
    String(r.name || '')
      .trim()
      .slice(0, 140) ||
    cleanPrompt
      .split(/[.!?\n]/)[0]
      .trim()
      .slice(0, 72) ||
    'Custom Target Scope';

  const description = String(r.description || cleanPrompt).trim().slice(0, 950);
  const targetDomain = String(r.targetDomain || name).trim().slice(0, 220);
  const evaluatorPromptContext = String(
    r.evaluatorPromptContext ||
      `Evaluate whether the prospect matches the scope brief: ${cleanPrompt}`,
  )
    .trim()
    .slice(0, 3800);

  const rawAiMode = String(r.aiMode || 'lite_hybrid').trim() as AiEvaluationMode;
  const aiMode: AiEvaluationMode = VALID_AI_MODES.has(rawAiMode) ? rawAiMode : 'lite_hybrid';

  const dailyEmailTarget = clampDailyEmailTarget(
    params.requestedDailyEmailTarget ?? (Number(r.dailyEmailTarget) || DEFAULT_DAILY_EMAIL_TARGET),
  );
  const targetAudiences = normalizeTargetAudiences(
    r.targetAudiences,
    params.requestedTargetAudiences,
  );

  const targeting = detectScopeTargetingMode({
    name,
    description,
    targetDomain,
    entityLabel: String(r.entityLabel || '').trim(),
    targetAudiences,
    evaluatorPromptContext,
  });
  const isFxScope = isCrossBorderFxScope({
    name,
    description,
    targetDomain,
    defaultPurposeCode: String(r.defaultPurposeCode || '').trim(),
    evaluatorPromptContext,
  });

  const rawEntityLabel = String(r.entityLabel || '').trim().slice(0, 60);
  const entityLabel = targeting.isPersonOnly
    ? !rawEntityLabel || /^(organization|company|agency|firm|business)$/i.test(rawEntityLabel)
      ? 'Individual'
      : rawEntityLabel
    : rawEntityLabel || 'Organization';

  const rawPurposeCode = String(r.defaultPurposeCode || '')
    .trim()
    .toUpperCase()
    .slice(0, 32);
  const defaultPurposeCode = isFxScope ? rawPurposeCode : '';

  // Scale recommended batch size dynamically to match dailyEmailTarget (up to 500/run)
  const minRecommendedBatch = Math.min(
    500,
    Math.max(25, Math.ceil((dailyEmailTarget / 0.65) / 10) * 10),
  );
  const rawMaxLeads = Number(r.maxLeadsPerRun);
  const maxLeadsPerRun = Number.isFinite(rawMaxLeads)
    ? Math.min(500, Math.max(minRecommendedBatch, Math.round(rawMaxLeads)))
    : minRecommendedBatch;

  const rawConc = Number(r.concurrency);
  const concurrency = Number.isFinite(rawConc)
    ? Math.min(5, Math.max(1, Math.round(rawConc)))
    : 5;

  const autoEnrichTier1And2 =
    r.autoEnrichTier1And2 === undefined ? true : Boolean(r.autoEnrichTier1And2);
  const enableSearchGrounding =
    r.enableSearchGrounding === undefined ? true : Boolean(r.enableSearchGrounding);

  // Built-in sources: strictly filter against known catalog IDs & deduplicate.
  // Never attach B2B agency/corporate registries to person-only scopes.
  const seenBuiltin = new Set<string>();
  const recommendedBuiltinSources: AiScopeSuggestionBuiltinSource[] = [];
  if (!targeting.isPersonOnly && Array.isArray(r.recommendedBuiltinSources)) {
    for (const item of r.recommendedBuiltinSources) {
      const sid = String(item?.sourceId || '').trim();
      if (!sid || !BUILTIN_ID_SET.has(sid) || seenBuiltin.has(sid)) continue;
      seenBuiltin.add(sid);
      recommendedBuiltinSources.push({
        sourceId: sid,
        reason: String(item?.reason || 'Matches target industry profile').trim().slice(0, 200),
      });
    }
  }

  // Suggested external source URLs: validate public HTTPS URLs & deduplicate (verified live afterwards)
  const seenUrls = new Set<string>();
  const suggestedSourceUrls: AiScopeSuggestionCustomSource[] = [];
  if (Array.isArray(r.suggestedSourceUrls)) {
    for (const item of r.suggestedSourceUrls) {
      const url = sanitizePublicHttpsUrl(String(item?.endpointUrl || ''));
      if (!url) continue;
      const key = url.toLowerCase().replace(/\/+$/, '');
      if (seenUrls.has(key)) continue;
      seenUrls.add(key);
      const label =
        String(item?.name || '').trim().slice(0, 140) ||
        (() => {
          try {
            return new URL(url).hostname.replace(/^www\./, '');
          } catch {
            return 'Suggested Directory';
          }
        })();
      suggestedSourceUrls.push({
        name: label,
        endpointUrl: url,
        accessPattern: inferAccessPatternFromUrl(url, item?.accessPattern),
        reason: String(item?.reason || 'Relevant public directory for this target scope')
          .trim()
          .slice(0, 220),
      });
      if (suggestedSourceUrls.length >= 12) break;
    }
  }

  // Suggested rules: normalize categories, enforce unique uppercase codes
  const seenRuleCodes = new Set<string>();
  const categoryCounters: Record<GateRuleCategory, number> = {
    ICP: 0,
    GATE: 0,
    EXCLUSION: 0,
    SIGNAL: 0,
  };
  const prefixByCategory: Record<GateRuleCategory, string> = {
    ICP: 'ICP',
    GATE: 'G',
    EXCLUSION: 'E',
    SIGNAL: 'S',
  };

  const suggestedRules: AiScopeSuggestionRule[] = [];
  if (Array.isArray(r.suggestedRules)) {
    for (const item of r.suggestedRules) {
      const rawCat = String(item?.category || '').trim().toUpperCase() as GateRuleCategory;
      const category: GateRuleCategory = VALID_RULE_CATEGORIES.has(rawCat) ? rawCat : 'SIGNAL';
      const ruleName = String(item?.name || '').trim().slice(0, 150);
      if (!ruleName) continue;

      categoryCounters[category] += 1;
      let code = String(item?.code || '')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9_-]/g, '')
        .slice(0, 32);
      if (!code || seenRuleCodes.has(`${category}:${code}`)) {
        const prefix = prefixByCategory[category];
        const num = categoryCounters[category];
        code = category === 'ICP' ? `${prefix}-${String(num).padStart(2, '0')}` : `${prefix}${num}`;
        while (seenRuleCodes.has(`${category}:${code}`)) {
          categoryCounters[category] += 1;
          const nextNum = categoryCounters[category];
          code =
            category === 'ICP'
              ? `${prefix}-${String(nextNum).padStart(2, '0')}`
              : `${prefix}${nextNum}`;
        }
      }
      seenRuleCodes.add(`${category}:${code}`);

      suggestedRules.push({
        category,
        code,
        name: ruleName,
        description: String(item?.description || '').trim().slice(0, 900),
        purposeCode: String(item?.purposeCode || '').trim().toUpperCase().slice(0, 32),
        billingModel: String(item?.billingModel || '').trim().slice(0, 100),
        enabled: item?.enabled === undefined ? true : Boolean(item.enabled),
        reason: String(item?.reason || '').trim().slice(0, 220),
      });
      if (suggestedRules.length >= 24) break;
    }
  }

  // Suggested MCP Connectors: match curated catalog or validate custom HTTPS endpoints,
  // respect person-only scopes, and backfill relevant recommendations deterministically.
  const seenMcpCatalog = new Set<string>();
  const seenMcpEndpoints = new Set<string>();
  const suggestedMcpConnectors: AiScopeSuggestionMcpConnector[] = [];

  if (Array.isArray(r.suggestedMcpConnectors)) {
    for (const item of r.suggestedMcpConnectors) {
      if (!item || typeof item !== 'object') continue;
      const catalogMatch = matchCatalogMcpEntry(item);
      if (catalogMatch) {
        if (
          targeting.isPersonOnly &&
          (catalogMatch.catalogId === 'mcp_mca_compliance' ||
            catalogMatch.catalogId === 'mcp_razorpay' ||
            catalogMatch.catalogId === 'mcp_stripe')
        ) {
          continue;
        }
        const endpointKey = catalogMatch.defaultEndpointUrl.toLowerCase().replace(/\/+$/, '');
        if (seenMcpCatalog.has(catalogMatch.catalogId) || seenMcpEndpoints.has(endpointKey)) {
          continue;
        }
        seenMcpCatalog.add(catalogMatch.catalogId);
        seenMcpEndpoints.add(endpointKey);
        suggestedMcpConnectors.push(
          mcpEntryToSuggestion(catalogMatch, item.reason, {
            defaultToolName: item.defaultToolName,
            autoRunOnEnrich:
              typeof item.autoRunOnEnrich === 'boolean' ? item.autoRunOnEnrich : undefined,
          }),
        );
      } else {
        const cleanEndpoint = sanitizePublicHttpsUrl(String(item.endpointUrl || ''));
        const cleanName = String(item.name || '').trim().slice(0, 140);
        if (!cleanEndpoint || !cleanName) continue;
        const endpointKey = cleanEndpoint.toLowerCase().replace(/\/+$/, '');
        if (seenMcpEndpoints.has(endpointKey)) continue;
        seenMcpEndpoints.add(endpointKey);

        const rawPerspective = String(item.perspective || 'lead_enrichment').trim() as McpPerspective;
        const perspective: McpPerspective = VALID_MCP_PERSPECTIVES.has(rawPerspective)
          ? rawPerspective
          : 'lead_enrichment';
        const transport: McpTransportType = item.transport === 'sse' ? 'sse' : 'streamable_http';
        const authType: McpAuthType =
          item.authType === 'bearer' || item.authType === 'api_key' ? item.authType : 'none';
        const lifecycleStages: LeadLifecycleStage[] = ['ENRICHING', 'QUALIFIED'];

        suggestedMcpConnectors.push({
          catalogId: '',
          name: cleanName,
          provider: String(item.provider || cleanName).trim().slice(0, 100),
          description:
            String(item.description || item.reason || '').trim().slice(0, 600) ||
            'Custom MCP connector recommended for this harvesting scope.',
          endpointUrl: cleanEndpoint,
          docsUrl: sanitizePublicHttpsUrl(String(item.docsUrl || '')) || '',
          transport,
          authType,
          authHeaderName:
            String(item.authHeaderName || '').trim().slice(0, 60) ||
            (authType === 'api_key' ? 'X-API-Key' : authType === 'bearer' ? 'Authorization' : ''),
          perspective,
          category:
            String(item.category || '').trim().slice(0, 80) || 'Lead & Contact Enrichment',
          lifecycleStages,
          growthOutcomes: ['Contact & Email Coverage', 'Company & Market Intelligence'],
          defaultToolName: String(item.defaultToolName || '').trim().slice(0, 120),
          autoRunOnEnrich:
            typeof item.autoRunOnEnrich === 'boolean'
              ? item.autoRunOnEnrich
              : perspective === 'lead_enrichment',
          reason:
            String(item.reason || 'Custom MCP server recommended for this scope')
              .trim()
              .slice(0, 240),
          isCustom: true,
        });
      }
      if (suggestedMcpConnectors.length >= 5) break;
    }
  }

  if (suggestedMcpConnectors.length < 3) {
    const backfill = recommendMcpConnectorsDeterministic({
      prompt: cleanPrompt,
      name,
      description,
      targetDomain,
      evaluatorPromptContext,
      isPersonOnly: targeting.isPersonOnly,
      isFxScope,
      excludeCatalogIds: seenMcpCatalog,
    });
    for (const candidate of backfill) {
      const endpointKey = candidate.endpointUrl.toLowerCase().replace(/\/+$/, '');
      if (seenMcpEndpoints.has(endpointKey)) continue;
      seenMcpEndpoints.add(endpointKey);
      if (candidate.catalogId) seenMcpCatalog.add(candidate.catalogId);
      suggestedMcpConnectors.push(candidate);
      if (suggestedMcpConnectors.length >= 4) break;
    }
  }

  const summaryRationale =
    String(r.summaryRationale || '').trim().slice(0, 500) ||
    `Suggested ${recommendedBuiltinSources.length} built-in directories, ${suggestedSourceUrls.length} working source URLs, ${suggestedMcpConnectors.length} MCP connectors, and ${suggestedRules.length} tailored qualification checks based on your prompt.`;

  return {
    name,
    description,
    targetDomain,
    entityLabel,
    defaultPurposeCode,
    evaluatorPromptContext,
    aiMode,
    maxLeadsPerRun,
    concurrency,
    autoEnrichTier1And2,
    enableSearchGrounding,
    dailyEmailTarget,
    targetAudiences,
    recommendedBuiltinSources,
    suggestedSourceUrls,
    suggestedRules,
    suggestedMcpConnectors,
    summaryRationale,
    modelMeta: params.modelMeta,
  };
}

async function discoverGroundedReplacementUrls(params: {
  prompt: string;
  targetDomain: string;
  targetAudiences: string[];
  excludeUrls: string[];
  modelPolicy?: Partial<ModelPolicyConfig>;
  fallbackApiKey?: string;
}): Promise<AiScopeSuggestionCustomSource[]> {
  try {
    const res = await generateWithModelPolicy({
      prompt: `Search the live web and return 8 REAL, CURRENTLY WORKING, publicly accessible directory, industry association, chamber of commerce, member list, or listing page URLs (https://...) that return HTTP 200 directly (NO Cloudflare blocks, NO login walls, NO 404 pages) for this lead-harvesting scope:

Scope Brief: ${params.prompt}
Target Verticals: ${params.targetDomain}
Target Audiences: ${params.targetAudiences.join(', ')}

Prefer open association directories, Wikipedia lists of companies/firms, GitHub awesome lists, Crunchbase-free public trade portals, official government/industry registries, and top-level directory pages that open reliably.
Do NOT repeat these URLs: ${params.excludeUrls.slice(0, 12).join(', ') || 'none'}.
Return strictly valid JSON with { "urls": [{ "name": "...", "endpointUrl": "https://...", "reason": "..." }] }.`,
      systemInstruction:
        'You are a web research specialist. Only return real URLs directly observed in live Google Search grounding results that load cleanly without login walls. Return strictly valid JSON.',
      aiMode: 'lite_full',
      useSearchGrounding: true,
      responseSchema: GROUNDED_WORKING_URLS_SCHEMA,
      expectJson: true,
      modelPolicy: params.modelPolicy,
      fallbackApiKey: params.fallbackApiKey,
      timeoutMs: 25_000,
    });

    const parsed = extractJsonFromModelText<{
      urls?: Array<{ name?: string; endpointUrl?: string; reason?: string }>;
    }>(res.text);

    const out: AiScopeSuggestionCustomSource[] = [];
    if (Array.isArray(parsed?.urls)) {
      for (const item of parsed.urls) {
        const clean = sanitizePublicHttpsUrl(String(item?.endpointUrl || ''));
        if (!clean) continue;
        out.push({
          name:
            String(item?.name || '').trim().slice(0, 140) ||
            new URL(clean).hostname.replace(/^www\./, ''),
          endpointUrl: clean,
          accessPattern: inferAccessPatternFromUrl(clean),
          reason: String(item?.reason || 'Verified public directory from live search')
            .trim()
            .slice(0, 220),
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

export async function generateScopeBlueprintFromPrompt(params: {
  prompt: string;
  currentScopeName?: string;
  currentTargetDomain?: string;
  dailyEmailTarget?: number;
  targetAudiences?: string[];
  existingRulesSummary?: string;
  existingCustomSourceUrls?: string[];
  modelPolicy?: Partial<ModelPolicyConfig>;
  fallbackApiKey?: string;
}): Promise<AiScopeBlueprint> {
  const cleanPrompt = params.prompt.trim();
  if (cleanPrompt.length < 10) {
    throw new Error('Please describe your target scope in at least one sentence (10+ characters).');
  }

  const builtinCatalogPrompt = BUILTIN_DISCOVERY_SOURCES.map(
    (s) => `- ${s.id}: "${s.name}" (${s.category}, ${s.region}) — ${s.description}`,
  ).join('\n');

  const mcpCatalogPrompt = CURATED_MCP_CATALOG.map(
    (m) =>
      `- ${m.catalogId}: "${m.name}" (${m.provider}, ${m.perspective}, ${m.category}; defaultTool: ${m.sampleTools[0] || ''}) — ${m.recommendedFor}`,
  ).join('\n');

  const existingContextLines: string[] = [];
  if (params.currentScopeName) {
    existingContextLines.push(`Current scope name: ${params.currentScopeName}`);
  }
  if (params.currentTargetDomain) {
    existingContextLines.push(`Current target verticals: ${params.currentTargetDomain}`);
  }
  if (params.dailyEmailTarget && params.dailyEmailTarget > 0) {
    existingContextLines.push(
      `User-configured daily email contacts goal: ${clampDailyEmailTarget(params.dailyEmailTarget)} emails/day (scale maxLeadsPerRun accordingly, between 25 and 500).`,
    );
  }
  if (params.targetAudiences && params.targetAudiences.length > 0) {
    existingContextLines.push(
      `User-selected target audience categories: ${params.targetAudiences.join(', ')} (keep these and optionally add 1-2 closely related scope-specific categories).`,
    );
  }
  if (params.existingRulesSummary) {
    existingContextLines.push(`Current rules on this scope:\n${params.existingRulesSummary}`);
  }
  if (params.existingCustomSourceUrls && params.existingCustomSourceUrls.length > 0) {
    existingContextLines.push(
      `Existing custom source URLs already attached (do not repeat these exact URLs):\n${params.existingCustomSourceUrls.join('\n')}`,
    );
  }

  const systemInstruction = `You are a senior lead-harvesting architect for Jio Vantage.
Given a user's plain-English scope description, design a complete, ready-to-run harvesting blueprint:
1. Scope metadata: crisp name, clear description, target verticals, entityLabel, evaluatorPromptContext, dailyEmailTarget, and targetAudiences (2–5 categories from Businesses, Individuals, Decision-Makers, or other scope-specific categories).
   - IMPORTANT: If the prompt targets individual PEOPLE (e.g., doctors, researchers, consultants, founders, freelancers, creators, specific roles), set entityLabel to a person noun (e.g., "Individual", "Doctor", "Researcher", "Consultant"), leave recommendedBuiltinSources empty [], and include an EXCLUSION rule rejecting bare company/institution names and people outside the requested categories.
   - Set defaultPurposeCode to "" UNLESS the scope is specifically about Indian cross-border FX / export payments.
2. Recommended built-in discovery sources: choose ONLY the relevant IDs from the provided Built-In Catalogue (do NOT blindly pick agency sources if the scope targets non-agency industries or individuals).
3. Suggested external Source URLs: propose 6 to 9 REAL, CURRENTLY LIVE, openly accessible public directory, industry association, trade body, member directory, or listing URLs (https://...) that return HTTP 200 directly (avoid sites behind strict Cloudflare 403 blocks or login walls, and NEVER invent unverified deep subpaths or fake domains). Every URL will be live-tested via HTTP before being shown to the user, and broken URLs will be discarded.
4. Qualification Checks (suggestedRules): create 10 to 16 crisp, practical, domain-specific rules covering ALL four categories:
   - ICP (2-3 target segments, codes like ICP-01, ICP-02)
   - GATE (3-5 hard must-pass gates, codes like G1, G2, G3, G4)
   - EXCLUSION (2-4 hard disqualify conditions, codes like E1, E2, E3)
   - SIGNAL (3-5 positive buying/fit signals, codes like S1, S2, S3, S4)
5. Suggested MCP Connectors (suggestedMcpConnectors): select 3 to 5 matching MCP servers from AVAILABLE MCP CONNECTORS (using their exact catalogId and defaultToolName, plus a specific reason tied to this scope's enrichment, CRM lifecycle sync, SEO/market intelligence, or outbound conversion goals). You may also include 1 custom real public https:// MCP server if uniquely valuable for this domain.
Return strictly valid JSON matching the schema. Be concise, specific, and practical so the user can review, edit, add, or delete any item in seconds.`;

  const userPrompt = `USER SCOPE BRIEF / PROMPT:
"""
${cleanPrompt}
"""

${existingContextLines.length > 0 ? `SCOPE CONTEXT:\n${existingContextLines.join('\n\n')}\n\n` : ''}STANDARD TARGET AUDIENCE CATEGORIES (pick matching ones + add 1-2 scope-specific categories if helpful):
- ${ALL_DEFAULT_TARGET_AUDIENCES.join('\n- ')}

AVAILABLE BUILT-IN DISCOVERY DIRECTORIES (only pick sourceId values from this exact list):
${builtinCatalogPrompt}

AVAILABLE MCP CONNECTORS (pick 3-5 matching catalogId entries tailored to this scope):
${mcpCatalogPrompt}

Generate the complete recommended scope blueprint, target audiences, daily email target, matching built-in sources, live working public source URLs, suggested MCP connectors, and tailored ICP / GATE / EXCLUSION / SIGNAL checks.`;

  const result = await generateWithModelPolicy({
    prompt: userPrompt,
    systemInstruction,
    aiMode: 'hydrogen_deep',
    useSearchGrounding: false,
    responseSchema: SCOPE_ARCHITECT_SCHEMA,
    modelPolicy: params.modelPolicy,
    fallbackApiKey: params.fallbackApiKey,
  });

  const parsed = extractJsonFromModelText<RawScopeArchitectPayload>(result.text);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('AI returned an unreadable scope blueprint. Please try regenerating.');
  }

  const normalized = normalizeScopeBlueprint({
    prompt: cleanPrompt,
    raw: parsed,
    modelMeta: result.modelMeta,
    requestedDailyEmailTarget: params.dailyEmailTarget,
    requestedTargetAudiences: params.targetAudiences,
  });

  // Live-verify every AI-proposed URL and strictly drop dead/403/404/5xx/broken URLs!
  const firstPass = await filterVerifiedWorkingSourceUrls(normalized.suggestedSourceUrls, {
    maxKeep: 6,
    excludeUrls: params.existingCustomSourceUrls,
  });

  let verifiedSources = [...firstPass.working];
  let totalDropped = firstPass.droppedCount;

  // If fewer than 3 verified working URLs survived, run a fast Google Search-grounded replacement pass
  // and live-verify those too so users always receive working harvesting source URLs.
  if (verifiedSources.length < 3) {
    const alreadyTried = [
      ...(params.existingCustomSourceUrls || []),
      ...normalized.suggestedSourceUrls.map((s) => s.endpointUrl),
      ...verifiedSources.map((s) => s.endpointUrl),
    ];
    const replacementCandidates = await discoverGroundedReplacementUrls({
      prompt: cleanPrompt,
      targetDomain: normalized.targetDomain,
      targetAudiences: normalized.targetAudiences,
      excludeUrls: alreadyTried,
      modelPolicy: params.modelPolicy,
      fallbackApiKey: params.fallbackApiKey,
    });

    if (replacementCandidates.length > 0) {
      const secondPass = await filterVerifiedWorkingSourceUrls(replacementCandidates, {
        maxKeep: Math.max(1, 6 - verifiedSources.length),
        excludeUrls: [
          ...(params.existingCustomSourceUrls || []),
          ...verifiedSources.map((s) => s.endpointUrl),
        ],
      });
      verifiedSources = [...verifiedSources, ...secondPass.working].slice(0, 6);
      totalDropped += secondPass.droppedCount;
    }
  }

  // Guarantee at least one built-in directory ONLY for non-person organization scopes when both built-in and verified working URLs are empty
  const normalizedTargeting = detectScopeTargetingMode({
    name: normalized.name,
    description: normalized.description,
    targetDomain: normalized.targetDomain,
    entityLabel: normalized.entityLabel,
    targetAudiences: normalized.targetAudiences,
    evaluatorPromptContext: normalized.evaluatorPromptContext,
  });
  const finalBuiltins = [...normalized.recommendedBuiltinSources];
  if (!normalizedTargeting.isPersonOnly && finalBuiltins.length === 0 && verifiedSources.length === 0) {
    for (const fallbackId of ['zaubacorp_mca_in', 'thecompanycheck_in', 'clutch_agencies_in']) {
      if (BUILTIN_ID_SET.has(fallbackId)) {
        finalBuiltins.push({
          sourceId: fallbackId,
          reason: 'Broad public registry fallback for discovery alongside AI Web Search Grounding.',
        });
      }
    }
  }

  return {
    ...normalized,
    recommendedBuiltinSources: finalBuiltins,
    suggestedSourceUrls: verifiedSources,
    droppedBrokenUrlsCount: totalDropped,
  };
}

async function probeCustomSourceUrl(
  name: string,
  rawUrl: string,
): Promise<ScopeSourceProbeResult> {
  const cleanUrl = sanitizePublicHttpsUrl(rawUrl);
  if (!cleanUrl) {
    return {
      name,
      url: rawUrl,
      status: 'unreachable',
      note: 'Invalid or non-public URL format. Use a valid https:// directory or website URL.',
    };
  }

  try {
    const res = await safeFetch(
      cleanUrl,
      {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,application/json,*/*;q=0.8',
        },
      },
      6500,
    );

    if (!res.ok) {
      if (res.status === 403 || res.status === 429 || res.status === 503 || res.status === 401) {
        return {
          name,
          url: cleanUrl,
          status: 'grounded_fallback',
          httpStatus: res.status,
          note: `Site blocks direct bots (HTTP ${res.status}); automatically covered by AI Web Search Grounding during runs.`,
        };
      }
      return {
        name,
        url: cleanUrl,
        status: 'unreachable',
        httpStatus: res.status,
        note: `Returned HTTP ${res.status}. Verify the URL path or replace with an active working directory page.`,
      };
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const text = (await res.text()).slice(0, 180_000);

    if (contentType.includes('json') || text.trim().startsWith('[') || text.trim().startsWith('{')) {
      return {
        name,
        url: cleanUrl,
        status: 'reachable',
        httpStatus: res.status,
        note: `Reachable JSON endpoint (HTTP ${res.status}).`,
      };
    }

    const $ = cheerio.load(text);
    const sourceDomain = normalizeDomain(cleanUrl);
    const externalDomains = new Set<string>();
    $('a[href^="http"]').each((_, el) => {
      const href = $(el).attr('href') || '';
      const d = normalizeDomain(href);
      if (d && d !== sourceDomain && !isDirectoryOrSocialDomain(d)) {
        externalDomains.add(d);
      }
    });

    if (externalDomains.size >= 3) {
      return {
        name,
        url: cleanUrl,
        status: 'reachable',
        httpStatus: res.status,
        extractedLinks: externalDomains.size,
        note: `Reachable directly (HTTP ${res.status}) — found ${externalDomains.size} external domains on page.`,
      };
    }

    return {
      name,
      url: cleanUrl,
      status: 'grounded_fallback',
      httpStatus: res.status,
      extractedLinks: externalDomains.size,
      note: `Page loads via JS/dynamic filters (${externalDomains.size} static outbound links); automatically covered via AI Web Search Grounding.`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isTimeoutOrReset = /abort|timeout|econnreset|fetch failed/i.test(msg);
    return {
      name,
      url: cleanUrl,
      status: isTimeoutOrReset ? 'grounded_fallback' : 'unreachable',
      note: isTimeoutOrReset
        ? 'Direct request timed out; AI Web Search Grounding will discover matching leads from this source instead.'
        : `Could not reach URL (${msg.slice(0, 110)}).`,
    };
  }
}

const QUALITY_AUDIT_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    aiAssessment: {
      type: Type.STRING,
      description:
        'Concise 2-3 sentence expert verdict on whether this scope will effectively discover its target audience daily and meet its configured daily email contacts target.',
    },
    extraStrengths: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: '1 to 2 short specific strengths of this scope configuration.',
    },
    extraFixes: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: '1 to 3 concrete, actionable improvements to boost daily target-audience email yield.',
    },
  },
  required: ['aiAssessment', 'extraStrengths', 'extraFixes'],
};

export async function auditScopeQualityLive(params: {
  input: ScopeQualityEvaluationInput;
  modelPolicy?: Partial<ModelPolicyConfig>;
  fallbackApiKey?: string;
}): Promise<ScopeQualityAuditReport> {
  const customUrlSources = (params.input.customSources || [])
    .filter((c) => c.enabled && c.accessPattern !== 'MANUAL_LIST' && String(c.endpointUrl || '').trim())
    .slice(0, 6);

  // 1. Live parallel SSRF-safe probes on configured custom source URLs
  const sourceProbes = await Promise.all(
    customUrlSources.map((s) => probeCustomSourceUrl(s.name, s.endpointUrl || '')),
  );

  // 2. Deterministic quality & dynamic daily email target evaluation
  const baseReport = evaluateScopeQualityDeterministic({
    ...params.input,
    sourceProbes,
  });

  // 3. Concise Gemini effectiveness review (graceful fallback if AI unavailable)
  try {
    const activeRules = (params.input.rules || []).filter((r) => r.enabled);
    const rulesDigest = activeRules
      .slice(0, 14)
      .map((r) => `${r.category} ${r.code}: ${r.name}`)
      .join('; ');
    const probeDigest = sourceProbes
      .map((p) => `${p.name} (${p.status}: ${p.note})`)
      .join('\n- ');
    const audienceList =
      params.input.targetAudiences && params.input.targetAudiences.length > 0
        ? params.input.targetAudiences.join(', ')
        : 'Not explicitly selected';
    const goal = baseReport.dailyEmailTarget;

    const prompt = `Audit this Lead Harvesting Scope for daily operational effectiveness (Scope Goal: at least ${goal} reachable email contacts/day for the configured target audience):

Scope Name: ${params.input.name || 'Unnamed Scope'}
Target Audiences: ${audienceList}
Target Verticals: ${params.input.targetDomain || 'Not specified'}
Description / Audience Brief: ${params.input.description || 'Not specified'}
Evaluator Context: ${params.input.evaluatorPromptContext || 'Not specified'}
Status: ${params.input.status || 'active'}
Daily Email Target: ${goal} contacts/day · Batch Size: ${params.input.maxLeadsPerRun || 100} leads/run · Auto-Enrich: ${params.input.autoEnrichTier1And2 ?? true ? 'ON' : 'OFF'} · Search Grounding: ${params.input.enableSearchGrounding ?? true ? 'ON' : 'OFF'}
Built-in Sources: ${(params.input.enabledSources || []).length} · Custom URLs: ${customUrlSources.length}
Active Rules (${activeRules.length}): ${rulesDigest || 'None'}
Live URL Probe Results:
${probeDigest ? `- ${probeDigest}` : '- None (relies on built-in sources & AI Web Search Grounding)'}
Deterministic Forecast: Score ${baseReport.score}/100, Verdict=${baseReport.verdict}, Projected ~${baseReport.estimatedDailyLeads} leads -> ~${baseReport.estimatedDailyQualified} qualified -> ~${baseReport.estimatedDailyEmails} email contacts/day vs goal of ${goal}/day.

Return strictly valid JSON evaluating whether this scope will effectively reach its target audience on a daily basis (${goal}+ emails/day), plus concrete strengths and recommendations.`;

    const aiResult = await generateWithModelPolicy({
      prompt,
      systemInstruction:
        'You are a pragmatic outbound operations & lead-generation quality auditor. Give crisp, honest, actionable feedback on daily audience reach and feasibility against the scope-defined daily email goal. Return strictly valid JSON.',
      responseSchema: QUALITY_AUDIT_SCHEMA,
      expectJson: true,
      aiMode: 'lite_full',
      useSearchGrounding: false,
      modelPolicy: params.modelPolicy,
      fallbackApiKey: params.fallbackApiKey,
      timeoutMs: 14_000,
    });

    const parsed = extractJsonFromModelText<{
      aiAssessment?: string;
      extraStrengths?: string[];
      extraFixes?: string[];
    }>(aiResult.text);

    const extraStrengths = Array.isArray(parsed?.extraStrengths)
      ? parsed.extraStrengths.map((s) => String(s).trim()).filter(Boolean)
      : [];
    const extraFixes = Array.isArray(parsed?.extraFixes)
      ? parsed.extraFixes.map((s) => String(s).trim()).filter(Boolean)
      : [];

    return {
      ...baseReport,
      strengths: Array.from(new Set([...baseReport.strengths, ...extraStrengths])).slice(0, 5),
      recommendedFixes: Array.from(new Set([...baseReport.recommendedFixes, ...extraFixes])).slice(
        0,
        6,
      ),
      aiAssessment: String(parsed?.aiAssessment || '').trim().slice(0, 650) || undefined,
      isLiveAudit: true,
      auditedAt: new Date().toISOString(),
      modelMeta: aiResult.modelMeta,
    };
  } catch {
    return {
      ...baseReport,
      isLiveAudit: true,
      auditedAt: new Date().toISOString(),
    };
  }
}

const SCOPE_IMPROVEMENT_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    changeSummary: {
      type: Type.STRING,
      description: '1-2 sentence plain-English summary of the exact scope improvements proposed.',
    },
    description: {
      type: Type.STRING,
      description:
        'Improved scope description / audience brief ONLY if recommendations ask to expand or clarify the brief; otherwise leave empty string.',
    },
    targetDomain: {
      type: Type.STRING,
      description:
        'Improved comma-separated target verticals ONLY if recommendations ask to sharpen verticals; otherwise leave empty string.',
    },
    evaluatorPromptContext: {
      type: Type.STRING,
      description:
        'Improved AI evaluator instructions ONLY if recommendations ask to refine qualification or buyer-role guidance; otherwise leave empty string.',
    },
    targetAudiencesToAdd: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description:
        'Individual Target Audience category strings (ONE category per array item, NEVER comma-joined) to select (e.g. "Businesses (B2B Companies)", "Individuals (General / B2C)", "Founders & C-Suite Executives", "Marketing & Growth Leaders"). Leave empty array if not requested.',
    },
    dailyEmailTarget: {
      type: Type.INTEGER,
      description:
        'Updated daily email contacts goal (10 to 5000) ONLY if the user remarks or recommendations ask to raise, lower, or change the daily lead/email target; otherwise 0.',
    },
    recommendedBuiltinSourceIds: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description:
        'Built-in sourceIds to enable ONLY when directly relevant to the scope audience. Leave empty array if built-in sources are unrelated.',
    },
    customSourcesToAdd: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          name: { type: Type.STRING },
          endpointUrl: { type: Type.STRING },
          accessPattern: { type: Type.STRING },
          reason: { type: Type.STRING },
        },
        required: ['name', 'endpointUrl', 'reason'],
      },
      description:
        'Real, currently live public directory, member list, or association URLs to add when recommendations ask for more or replacement working sources. Leave empty array if not requested.',
    },
    rulesToAdd: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          category: { type: Type.STRING },
          code: { type: Type.STRING },
          name: { type: Type.STRING },
          description: { type: Type.STRING },
          purposeCode: { type: Type.STRING },
          billingModel: { type: Type.STRING },
          enabled: { type: Type.BOOLEAN },
          reason: { type: Type.STRING },
        },
        required: ['category', 'code', 'name', 'description', 'reason'],
      },
      description:
        'New ICP, GATE, EXCLUSION, or SIGNAL rules to add when recommendations ask for missing rules. Leave empty array if not requested.',
    },
    rulesToUpdate: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          code: { type: Type.STRING },
          newCategory: { type: Type.STRING },
          name: { type: Type.STRING },
          description: { type: Type.STRING },
          enabled: { type: Type.BOOLEAN },
          reason: { type: Type.STRING },
        },
        required: ['code', 'reason'],
      },
      description:
        'Updates to existing rules matched by code (for example moving excess GATE rules to SIGNAL or refining rule text). Leave empty array if not requested.',
    },
  },
  required: [
    'changeSummary',
    'description',
    'targetDomain',
    'evaluatorPromptContext',
    'targetAudiencesToAdd',
    'customSourcesToAdd',
    'rulesToAdd',
    'rulesToUpdate',
  ],
};

export interface ImprovementIntents {
  needsSearchGrounding: boolean;
  needsAutoEnrich: boolean;
  needsBatchIncrease: boolean;
  needsActiveStatus: boolean;
  needsRemoveBrokenUrls: boolean;
  needsAddUrls: boolean;
  needsAudienceCategories: boolean;
  needsBriefOrVerticals: boolean;
  needsRulesOrGates: boolean;
  needsRebalanceHardGates: boolean;
  requiresAi: boolean;
}

export function classifyImprovementIntents(recommendations: string[]): ImprovementIntents {
  const joined = recommendations.join(' \n ').toLowerCase();
  const needsSearchGrounding = /search grounding/.test(joined);
  const needsAutoEnrich = /auto-?enrich/.test(joined);
  const needsBatchIncrease =
    /leads\s*\/\s*run|batch|maxleadsperrun|increase.*leads|raise leads|volume|capacity/.test(joined);
  const needsActiveStatus = /scope status to active|paused|archived/.test(joined);
  const needsRemoveBrokenUrls =
    /remove|replace|fix.*invalid|non-working|unreachable|broken|dead url|dead source/.test(joined);
  const needsAddUrls =
    /directory|directories|association|url|source|channel|coverage|replace.*source|replace.*url|non-working|unreachable|broken|website|site|portal|registry|catalog|catalogue|member list|suggest sources/.test(
      joined,
    );
  const needsAudienceCategories = /target audience categor|select.*audience|businesses.*individuals/.test(
    joined,
  );
  const needsBriefOrVerticals =
    /brief|description|vertical|evaluator|geography|buyer|prompt|context|persona|role|title|industry|icp/.test(
      joined,
    );
  const needsRulesOrGates =
    /rule|gate|exclusion|signal|icp|suggest sources & gates|filter|qualif|disqualif|criteria|criterion/.test(
      joined,
    );
  const needsRebalanceHardGates =
    /hard gates.*move|over-reject|too many.*gate|3[–-]5 core gates|reduce.*gate|convert.*gate.*signal|move.*gate.*signal|relax.*gate|loosen.*gate|simplify.*gate|fewer.*gate|strict.*gate/.test(
      joined,
    );

  // Only pure operational toggles/sliders are deterministic-only.
  // Any source URL replacement/addition, gate/rule creation, or brief/audience edit MUST invoke AI.
  const knownDeterministicOnly =
    recommendations.length > 0 &&
    recommendations.every((rec) => {
      const r = rec.toLowerCase().trim();
      const isPureOperational =
        /^(enable "search grounding"|enable search grounding|enable "auto-enrich|enable auto-enrich|increase leads \/ run|raise leads \/ run|set scope status to active)/.test(
          r,
        );
      const mentionsSourcesOrGatesOrCopy =
        /directory|directories|association|source url|non-working|unreachable|broken|invalid source|replace|add 2[–-]4|attach at least|rule|gate|exclusion|signal|icp|expand|select.*audience|brief|vertical/.test(
          r,
        );
      return isPureOperational && !mentionsSourcesOrGatesOrCopy;
    });

  const requiresAi =
    !knownDeterministicOnly &&
    (needsAddUrls ||
      needsRemoveBrokenUrls ||
      needsAudienceCategories ||
      needsBriefOrVerticals ||
      needsRulesOrGates ||
      recommendations.some(
        (r) =>
          !/^(enable "search grounding"|enable search grounding|enable "auto-enrich|enable auto-enrich|increase leads \/ run|raise leads \/ run|set scope status to active)/i.test(
            r.trim(),
          ),
      ));

  return {
    needsSearchGrounding,
    needsAutoEnrich,
    needsBatchIncrease,
    needsActiveStatus,
    needsRemoveBrokenUrls,
    needsAddUrls,
    needsAudienceCategories,
    needsBriefOrVerticals,
    needsRulesOrGates,
    needsRebalanceHardGates,
    requiresAi,
  };
}

function inferDeterministicAudiences(input: ScopeQualityEvaluationInput): string[] {
  const text = `${input.name} ${input.description} ${input.targetDomain} ${input.evaluatorPromptContext || ''}`.toLowerCase();
  const picked = new Set<string>(
    (input.targetAudiences || []).map((a) => String(a || '').trim()).filter(Boolean),
  );
  if (/\b(individual|consumer|b2c|freelancer|solo|retail investor|personal|consultant)\b/.test(text)) {
    picked.add('Individuals (General / B2C)');
  }
  if (/\b(founder|ceo|cxo|c-suite|owner|director|managing director)\b/.test(text)) {
    picked.add('Founders & C-Suite Executives');
  }
  if (/\b(marketing|cmo|growth|brand|performance|seo|digital)\b/.test(text)) {
    picked.add('Marketing & Growth Leaders');
  }
  if (/\b(research|insight|strategy|analyst|market intelligence)\b/.test(text)) {
    picked.add('Strategy, Insights & Research Buyers');
  }
  if (/\b(d2c|ecommerce|e-commerce|shopify|consumer brand)\b/.test(text)) {
    picked.add('D2C & E-Commerce Brands');
  }
  if (/\b(saas|software|tech|cto|engineering|ai|cloud)\b/.test(text)) {
    picked.add('Startups & Scale-ups');
  }
  if (/\b(agency|agencies|consulting|service provider)\b/.test(text)) {
    picked.add('Agencies & Service Providers');
  }
  if (/\b(university|academic|college|researcher|institute)\b/.test(text)) {
    picked.add('Academic Institutions / Researchers');
  }
  if (/\b(ngo|non-profit|nonprofit|association|foundation)\b/.test(text)) {
    picked.add('Non-Profits / NGOs / Associations');
  }
  if (picked.size === 0) {
    picked.add('Businesses (B2B Companies)');
  }
  return Array.from(picked).slice(0, 8);
}

/**
 * Pure deterministic improvement builder for operational settings, invalid/unreachable URL removal,
 * excess hard-gate rebalancing, and baseline audience inference.
 */
export function buildDeterministicScopeImprovement(
  input: ScopeQualityEvaluationInput,
  selectedRecommendations: string[],
): ScopeImprovementPlan {
  const cleanRecs = selectedRecommendations.map((r) => String(r || '').trim()).filter(Boolean);
  const report = evaluateScopeQualityDeterministic(input);
  const activeProjection =
    input.status && input.status !== 'active'
      ? evaluateScopeQualityDeterministic({ ...input, status: 'active' })
      : report;
  const intents = classifyImprovementIntents(cleanRecs);
  const scopeFieldUpdates: ScopeImprovementFieldUpdates = {};
  const customSourceUrlsToRemove: ScopeImprovementPlan['customSourceUrlsToRemove'] = [];
  const rulesToUpdate: ScopeImprovementRuleUpdate[] = [];
  const summaryParts: string[] = [];

  if (intents.needsActiveStatus && report.autoFixPatch.status === 'active') {
    scopeFieldUpdates.status = 'active';
    summaryParts.push('activate scope');
  }
  if (
    intents.needsSearchGrounding &&
    (activeProjection.autoFixPatch.enableSearchGrounding || input.enableSearchGrounding === false)
  ) {
    scopeFieldUpdates.enableSearchGrounding = true;
    summaryParts.push('enable AI Search Grounding');
  }
  if (
    intents.needsAutoEnrich &&
    (activeProjection.autoFixPatch.autoEnrichTier1And2 || input.autoEnrichTier1And2 === false)
  ) {
    scopeFieldUpdates.autoEnrichTier1And2 = true;
    summaryParts.push('enable Auto-Enrich');
  }
  if (intents.needsBatchIncrease && activeProjection.autoFixPatch.maxLeadsPerRun) {
    scopeFieldUpdates.maxLeadsPerRun = activeProjection.autoFixPatch.maxLeadsPerRun;
    if (activeProjection.autoFixPatch.concurrency) {
      scopeFieldUpdates.concurrency = activeProjection.autoFixPatch.concurrency;
    }
    summaryParts.push(`increase Leads / Run to ${activeProjection.autoFixPatch.maxLeadsPerRun}`);
  }

  // Remove invalid or unreachable URLs if requested
  if (intents.needsRemoveBrokenUrls) {
    const unreachableProbes = (input.sourceProbes || []).filter((p) => p.status === 'unreachable');
    const unreachableUrlSet = new Set(
      unreachableProbes.map((p) => normalizeSourceUrlKey(p.url)).filter(Boolean),
    );
    const unreachableNameSet = new Set(
      unreachableProbes.map((p) => String(p.name || '').trim().toLowerCase()).filter(Boolean),
    );
    for (const cs of input.customSources || []) {
      if (!cs.enabled || cs.accessPattern === 'MANUAL_LIST') continue;
      const rawUrl = String(cs.endpointUrl || '').trim();
      const sanitized = sanitizePublicHttpsUrl(rawUrl);
      const normalizedKey = normalizeSourceUrlKey(sanitized || rawUrl);
      const nameKey = String(cs.name || '').trim().toLowerCase();
      if (!sanitized) {
        customSourceUrlsToRemove.push({
          name: cs.name || 'Invalid source',
          endpointUrl: rawUrl,
          reason: 'Invalid or non-public URL format',
        });
      } else if (
        (normalizedKey && unreachableUrlSet.has(normalizedKey)) ||
        (nameKey && unreachableNameSet.has(nameKey))
      ) {
        customSourceUrlsToRemove.push({
          name: cs.name || sanitized,
          endpointUrl: rawUrl,
          reason: 'Returned unreachable status during live URL check',
        });
      }
    }
    if (customSourceUrlsToRemove.length > 0) {
      summaryParts.push(
        `remove ${customSourceUrlsToRemove.length} broken source URL${customSourceUrlsToRemove.length > 1 ? 's' : ''}`,
      );
    }
  }

  // Rebalance excess hard gates (>7 active GATE rules) -> move tail gates to SIGNAL
  if (intents.needsRebalanceHardGates) {
    const activeGates = (input.rules || []).filter((r) => r.enabled && r.category === 'GATE');
    if (activeGates.length > 5) {
      for (const extraGate of activeGates.slice(5)) {
        rulesToUpdate.push({
          code: extraGate.code,
          newCategory: 'SIGNAL',
          reason: 'Moved from Hard Gate to Positive Signal to avoid over-rejecting valid daily leads.',
        });
      }
      summaryParts.push(`convert ${activeGates.length - 5} excess hard gate(s) to positive signals`);
    }
  }

  // Infer baseline Target Audiences if empty and requested
  if (intents.needsAudienceCategories && (!input.targetAudiences || input.targetAudiences.length === 0)) {
    const inferred = inferDeterministicAudiences(input);
    scopeFieldUpdates.targetAudiences = inferred;
    summaryParts.push(`select ${inferred.length} target audience categor${inferred.length === 1 ? 'y' : 'ies'}`);
  }

  const changeSummary =
    summaryParts.length > 0
      ? `Prepared changes to ${summaryParts.join(', ')}.`
      : 'Reviewed selected recommendations for your scope configuration.';

  return {
    changeSummary,
    appliedRecommendations: cleanRecs,
    scopeFieldUpdates,
    customSourcesToAdd: [],
    customSourceUrlsToRemove,
    rulesToAdd: [],
    rulesToUpdate,
    droppedBrokenUrlsCount: 0,
  };
}

const FALLBACK_RULES_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    rulesToAdd: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          category: { type: Type.STRING },
          code: { type: Type.STRING },
          name: { type: Type.STRING },
          description: { type: Type.STRING },
          enabled: { type: Type.BOOLEAN },
          reason: { type: Type.STRING },
        },
        required: ['category', 'code', 'name', 'description', 'reason'],
      },
    },
    rulesToUpdate: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          code: { type: Type.STRING },
          newCategory: { type: Type.STRING },
          name: { type: Type.STRING },
          description: { type: Type.STRING },
          enabled: { type: Type.BOOLEAN },
          reason: { type: Type.STRING },
        },
        required: ['code', 'reason'],
      },
    },
  },
  required: ['rulesToAdd', 'rulesToUpdate'],
};

/**
 * Merges deterministic rule updates (e.g. moving excess GATEs to SIGNAL) with AI-authored rule updates
 * by normalized rule code so neither overwrites or discards the other.
 */
export function mergeScopeRuleUpdates(
  baseUpdates: ScopeImprovementRuleUpdate[],
  aiUpdates: ScopeImprovementRuleUpdate[],
): ScopeImprovementRuleUpdate[] {
  const byKey = new Map<string, ScopeImprovementRuleUpdate>();
  const order: string[] = [];

  const upsert = (upd: ScopeImprovementRuleUpdate) => {
    const key = normalizeRuleCodeKey(upd.code) || upd.code.trim().toUpperCase();
    if (!key) return;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, { ...upd });
      order.push(key);
    } else {
      byKey.set(key, {
        code: prev.code,
        newCategory: upd.newCategory ?? prev.newCategory,
        name: upd.name ?? prev.name,
        description: upd.description ?? prev.description,
        enabled: upd.enabled !== undefined ? upd.enabled : prev.enabled,
        reason: upd.reason || prev.reason,
      });
    }
  };

  for (const u of baseUpdates) upsert(u);
  for (const u of aiUpdates) upsert(u);

  return order.map((k) => byKey.get(k)!);
}

/**
 * Generates concrete, reviewable scope improvements for the user's selected quality recommendations.
 * Combines deterministic operational fixes with AI-authored brief/rule/audience refinements and
 * strictly live-verified working source URLs (HTTP 2xx/3xx).
 */
export async function generateScopeImprovements(params: {
  input: ScopeQualityEvaluationInput;
  selectedRecommendations: string[];
  businessRemarks?: string;
  modelPolicy?: Partial<ModelPolicyConfig>;
  fallbackApiKey?: string;
  probeFn?: (url: string) => Promise<WorkingUrlProbeOutcome>;
}): Promise<ScopeImprovementPlan> {
  const cleanRemarks = String(params.businessRemarks || '').trim().slice(0, 1500);
  const rawRecs = (params.selectedRecommendations || [])
    .map((r) => String(r || '').trim())
    .filter(Boolean)
    .slice(0, 8);
  const cleanRecs = cleanRemarks
    ? [...rawRecs, `Business team remark: ${cleanRemarks}`].slice(0, 9)
    : rawRecs;

  if (cleanRecs.length === 0) {
    throw new Error('Select at least one recommended improvement or enter business remarks to generate changes.');
  }

  const intents = classifyImprovementIntents(cleanRecs);

  // If the user asked to remove/replace broken sources but hasn't run a live URL probe yet,
  // probe enabled custom URLs right now so broken links are reliably detected and removed.
  let effectiveInput = params.input;
  if (intents.needsRemoveBrokenUrls && !params.probeFn) {
    const existingProbeKeys = new Set(
      (params.input.sourceProbes || []).map((p) => normalizeSourceUrlKey(p.url)).filter(Boolean),
    );
    const unprobedCustom = (params.input.customSources || [])
      .filter(
        (cs) =>
          cs.enabled &&
          cs.accessPattern !== 'MANUAL_LIST' &&
          String(cs.endpointUrl || '').trim() &&
          !existingProbeKeys.has(normalizeSourceUrlKey(cs.endpointUrl)),
      )
      .slice(0, 8);
    if (unprobedCustom.length > 0) {
      const freshProbes = await Promise.all(
        unprobedCustom.map((cs) => probeCustomSourceUrl(cs.name, cs.endpointUrl || '')),
      );
      effectiveInput = {
        ...params.input,
        sourceProbes: [...(params.input.sourceProbes || []), ...freshProbes],
      };
    }
  }

  const basePlan = buildDeterministicScopeImprovement(effectiveInput, cleanRecs);

  // Fast path: if every selected recommendation is purely a deterministic operational setting
  // and no free-text business remarks were entered, return immediately.
  if (!cleanRemarks && !intents.requiresAi) {
    return basePlan;
  }

  const isFxScope = isCrossBorderFxScope({
    name: effectiveInput.name,
    description: effectiveInput.description,
    targetDomain: effectiveInput.targetDomain,
    evaluatorPromptContext: effectiveInput.evaluatorPromptContext,
  });
  const targeting = detectScopeTargetingMode({
    name: effectiveInput.name,
    description: effectiveInput.description,
    targetDomain: effectiveInput.targetDomain,
    entityLabel: effectiveInput.entityLabel,
    targetAudiences: effectiveInput.targetAudiences,
    evaluatorPromptContext: effectiveInput.evaluatorPromptContext,
  });

  const existingCustomUrls = (effectiveInput.customSources || [])
    .map((c) => String(c.endpointUrl || '').trim())
    .filter(Boolean);
  const existingRules = effectiveInput.rules || [];
  const existingRuleCodes = new Set(
    existingRules.map((r) => String(r.code || '').trim().toUpperCase()).filter(Boolean),
  );
  const activeRuleCounts = {
    ICP: existingRules.filter((r) => r.enabled && r.category === 'ICP').length,
    GATE: existingRules.filter((r) => r.enabled && r.category === 'GATE').length,
    EXCLUSION: existingRules.filter((r) => r.enabled && r.category === 'EXCLUSION').length,
    SIGNAL: existingRules.filter((r) => r.enabled && r.category === 'SIGNAL').length,
  };

  const builtinCatalogDigest = BUILTIN_DISCOVERY_SOURCES.map(
    (s) => `- ${s.id}: ${s.name} (${s.description})`,
  ).join('\n');

  const rulesDigest = existingRules
    .slice(0, 28)
    .map(
      (r) =>
        `- [${r.enabled ? 'ON' : 'OFF'}] ${r.category} ${r.code}: ${r.name}${r.description ? ` — ${r.description}` : ''}`,
    )
    .join('\n');

  const sourcesDigest = (effectiveInput.customSources || [])
    .slice(0, 14)
    .map((s) => `- ${s.name}: ${s.endpointUrl || '(manual list)'} [${s.enabled ? 'ON' : 'OFF'}]`)
    .join('\n');

  const probeDigest = (effectiveInput.sourceProbes || [])
    .map((p) => `- ${p.name} (${p.url}): ${p.status} — ${p.note}`)
    .join('\n');

  const goal = clampDailyEmailTarget(effectiveInput.dailyEmailTarget);
  const currentAudiences =
    effectiveInput.targetAudiences && effectiveInput.targetAudiences.length > 0
      ? effectiveInput.targetAudiences.join(', ')
      : 'None selected';

  const prompt = `You are improving an existing Lead Harvesting Scope strictly according to the user's SELECTED RECOMMENDED IMPROVEMENTS.

SELECTED RECOMMENDATIONS TO IMPLEMENT:
${cleanRecs.map((r, i) => `${i + 1}. ${r}`).join('\n')}

CURRENT SCOPE CONFIGURATION:
- Scope Name: ${effectiveInput.name || 'Unnamed Scope'}
- Daily Email Contacts Goal: ${goal}+ contacts/day
- Current Target Audiences: ${currentAudiences}
- Target Verticals: ${effectiveInput.targetDomain || '(empty)'}
- Scope Description / Brief: ${effectiveInput.description || '(empty)'}
- Evaluator Prompt Context: ${effectiveInput.evaluatorPromptContext || '(empty)'}
- Current Enabled Built-in Sources: ${(effectiveInput.enabledSources || []).join(', ') || 'None'}
- Current Custom Source URLs:
${sourcesDigest || '- None'}
- Live URL Probe Results:
${probeDigest || '- None'}
- Current Active Rule Counts: ICP=${activeRuleCounts.ICP}, GATE=${activeRuleCounts.GATE}, EXCLUSION=${activeRuleCounts.EXCLUSION}, SIGNAL=${activeRuleCounts.SIGNAL}
- Current Rules:
${rulesDigest || '- None'}

STANDARD TARGET AUDIENCE OPTIONS (you may pick from these and/or add concise custom scope-specific categories):
${ALL_DEFAULT_TARGET_AUDIENCES.join(', ')}

AVAILABLE BUILT-IN SOURCES (ONLY recommend if genuinely relevant to this scope's target audience and NOT a person-only scope; otherwise leave empty):
${builtinCatalogDigest}

STRICT INSTRUCTIONS:
1. Implement ALL changes needed to fulfill the SELECTED RECOMMENDATIONS above. Leave unrelated fields empty.
2. If recommendations ask to expand the description, target verticals, or evaluator guidance, write specific, high-precision B2B/B2C copy naming industries, buyer roles, company profiles, and geography.
3. If recommendations mention sources, directories, associations, websites, coverage, or removing/replacing non-working/broken URLs, YOU MUST populate "customSourcesToAdd" with 4-6 REAL, LIVE, publicly accessible directory, member list, registry, or association URLs (https://..., NO login walls, NO guessed deep paths, NO example.com, NO duplicates of existing URLs). Also include relevant "recommendedBuiltinSourceIds" if appropriate for B2B organization scopes.
4. If recommendations mention rules, gates, exclusions, ICP, signals, qualification, filtering, or "Suggest Sources & Gates":
   - Inspect Current Active Rule Counts above (ICP=${activeRuleCounts.ICP}, GATE=${activeRuleCounts.GATE}, EXCLUSION=${activeRuleCounts.EXCLUSION}, SIGNAL=${activeRuleCounts.SIGNAL}).
   - YOU MUST populate "rulesToAdd" with concrete, domain-specific rules for every missing or requested category (e.g. 1-2 ICP, 2-4 GATE, 1-3 EXCLUSION, 2-3 SIGNAL) using unique codes (ICP-01.., G1.., E1.., S1..) that do NOT collide with existing codes.
   - Leave "purposeCode" as "" unless this is specifically an Indian cross-border FX/export payments scope.
5. If recommendations mention too many hard gates, relaxing/tightening gates, or adjusting existing rules, YOU MUST populate "rulesToUpdate" referencing the EXACT existing rule codes listed above (e.g. moving secondary GATE codes to SIGNAL, refining rule text, or setting enabled: false).
6. Return strictly valid JSON matching the schema.`;

  const wantsNewSources =
    intents.needsAddUrls ||
    intents.needsRemoveBrokenUrls ||
    basePlan.customSourceUrlsToRemove.length > 0 ||
    (Boolean(cleanRemarks) &&
      /source|url|directory|directories|website|site|portal|registry|catalog|list|member/i.test(
        cleanRemarks,
      ));

  try {
    const aiResult = await generateWithModelPolicy({
      prompt,
      systemInstruction:
        'You are a precision lead-generation scope architect. Produce concrete, high-impact scope edits that directly fulfill every selected quality improvement for sources, gates, and brief. Return strictly valid JSON.',
      responseSchema: SCOPE_IMPROVEMENT_SCHEMA,
      expectJson: true,
      aiMode: 'lite_full',
      useSearchGrounding: false,
      modelPolicy: params.modelPolicy,
      fallbackApiKey: params.fallbackApiKey,
      timeoutMs: 45_000,
    });

    const parsed = extractJsonFromModelText<{
      changeSummary?: string;
      description?: string;
      targetDomain?: string;
      evaluatorPromptContext?: string;
      dailyEmailTarget?: number;
      targetAudiencesToAdd?: string[];
      recommendedBuiltinSourceIds?: string[];
      customSourcesToAdd?: Array<{
        name?: string;
        endpointUrl?: string;
        accessPattern?: string;
        reason?: string;
      }>;
      rulesToAdd?: Array<{
        category?: string;
        code?: string;
        name?: string;
        description?: string;
        purposeCode?: string;
        billingModel?: string;
        enabled?: boolean;
        reason?: string;
      }>;
      rulesToUpdate?: Array<{
        code?: string;
        newCategory?: string;
        name?: string;
        description?: string;
        enabled?: boolean;
        reason?: string;
      }>;
    }>(aiResult.text);

    const scopeFieldUpdates: ScopeImprovementFieldUpdates = {
      ...basePlan.scopeFieldUpdates,
    };

    const nextDesc = String(parsed?.description || '').trim().slice(0, 2000);
    if (nextDesc && nextDesc !== String(effectiveInput.description || '').trim()) {
      scopeFieldUpdates.description = nextDesc;
    }

    const nextDomain = String(parsed?.targetDomain || '').trim().slice(0, 400);
    if (nextDomain && nextDomain !== String(effectiveInput.targetDomain || '').trim()) {
      scopeFieldUpdates.targetDomain = nextDomain;
    }

    const nextEvalCtx = String(parsed?.evaluatorPromptContext || '').trim().slice(0, 2000);
    if (nextEvalCtx && nextEvalCtx !== String(effectiveInput.evaluatorPromptContext || '').trim()) {
      scopeFieldUpdates.evaluatorPromptContext = nextEvalCtx;
    }

    const rawNextEmailTarget = Number(parsed?.dailyEmailTarget);
    if (Number.isFinite(rawNextEmailTarget) && rawNextEmailTarget >= 10) {
      const clampedTarget = clampDailyEmailTarget(rawNextEmailTarget);
      if (clampedTarget !== goal) {
        scopeFieldUpdates.dailyEmailTarget = clampedTarget;
        const neededBatch = Math.min(
          500,
          Math.max(25, Math.ceil(clampedTarget / 0.65 / 10) * 10),
        );
        if ((effectiveInput.maxLeadsPerRun || 100) < neededBatch) {
          scopeFieldUpdates.maxLeadsPerRun = neededBatch;
        }
      }
    }

    // Merge Target Audiences (split mistakenly comma-joined multi-category items cleanly)
    const aiAudiences = Array.isArray(parsed?.targetAudiencesToAdd)
      ? parsed.targetAudiencesToAdd
          .flatMap((rawItem) => {
            const text = String(rawItem || '').trim();
            if (!text) return [];
            if (ALL_DEFAULT_TARGET_AUDIENCES.includes(text)) return [text];
            const matchedDefaults = ALL_DEFAULT_TARGET_AUDIENCES.filter((d) =>
              text.toLowerCase().includes(d.toLowerCase()),
            );
            if (matchedDefaults.length >= 2) return matchedDefaults;
            if (text.length > 55 && text.includes(',')) {
              return text
                .split(',')
                .map((p) => p.trim())
                .filter(Boolean);
            }
            return [text];
          })
          .map((a) => a.slice(0, 80))
          .filter(Boolean)
      : [];
    if (aiAudiences.length > 0) {
      const mergedAudiences = Array.from(
        new Set([...(effectiveInput.targetAudiences || []), ...aiAudiences]),
      ).slice(0, 20);
      if (mergedAudiences.length > (effectiveInput.targetAudiences || []).length) {
        scopeFieldUpdates.targetAudiences = mergedAudiences;
      }
    }

    // Merge valid built-in source IDs if suggested (never attach B2B directories to person-only scopes)
    const aiBuiltins =
      !targeting.isPersonOnly && Array.isArray(parsed?.recommendedBuiltinSourceIds)
        ? parsed.recommendedBuiltinSourceIds
            .map((id) => String(id || '').trim())
            .filter((id) => BUILTIN_ID_SET.has(id))
        : [];
    if (aiBuiltins.length > 0) {
      const mergedBuiltins = Array.from(
        new Set([...(effectiveInput.enabledSources || []), ...aiBuiltins]),
      );
      if (mergedBuiltins.length > (effectiveInput.enabledSources || []).length) {
        scopeFieldUpdates.enabledSources = mergedBuiltins;
      }
    }

    // Sanitize and LIVE-VERIFY any proposed custom source URLs (strictly HTTP 2xx/3xx working URLs only)
    const rawProposedUrls: AiScopeSuggestionCustomSource[] = Array.isArray(parsed?.customSourcesToAdd)
      ? parsed.customSourcesToAdd
          .map((s) => {
            const cleanUrl = sanitizePublicHttpsUrl(s.endpointUrl || '');
            if (!cleanUrl) return null;
            return {
              name: String(s.name || '').trim().slice(0, 120) || 'Verified Directory',
              endpointUrl: cleanUrl,
              accessPattern: inferAccessPatternFromUrl(cleanUrl, s.accessPattern),
              reason: String(s.reason || 'Recommended working directory source').trim().slice(0, 220),
            };
          })
          .filter((x): x is AiScopeSuggestionCustomSource => Boolean(x))
      : [];

    let workingUrls: AiScopeSuggestionCustomSource[] = [];
    let droppedBrokenUrlsCount = 0;

    if (rawProposedUrls.length > 0) {
      const firstPass = await filterVerifiedWorkingSourceUrls(rawProposedUrls, {
        maxKeep: 5,
        excludeUrls: existingCustomUrls,
        probeFn: params.probeFn,
      });
      workingUrls = [...firstPass.working];
      droppedBrokenUrlsCount += firstPass.droppedCount;
    }

    // If recommendations specifically asked for new/replacement working URLs and <2 survived live HTTP check,
    // run our Google Search-grounded replacement discovery and live-verify those too!
    if (wantsNewSources && workingUrls.length < 2 && !params.probeFn) {
      const groundedCandidates = await discoverGroundedReplacementUrls({
        targetDomain: scopeFieldUpdates.targetDomain || effectiveInput.targetDomain || '',
        prompt: `${effectiveInput.name || ''}. ${scopeFieldUpdates.description || effectiveInput.description || cleanRecs.join('. ')}`.trim(),
        targetAudiences: scopeFieldUpdates.targetAudiences || effectiveInput.targetAudiences || [],
        excludeUrls: [...existingCustomUrls, ...workingUrls.map((u) => u.endpointUrl)],
        modelPolicy: params.modelPolicy,
        fallbackApiKey: params.fallbackApiKey,
      });
      if (groundedCandidates.length > 0) {
        const secondPass = await filterVerifiedWorkingSourceUrls(groundedCandidates, {
          maxKeep: Math.max(0, 4 - workingUrls.length),
          excludeUrls: [...existingCustomUrls, ...workingUrls.map((u) => u.endpointUrl)],
        });
        workingUrls = [...workingUrls, ...secondPass.working];
        droppedBrokenUrlsCount += secondPass.droppedCount;
      }
    }

    // Normalize & deduplicate rulesToAdd
    const usedCodes = new Set<string>(existingRuleCodes);
    const rulesToAdd: AiScopeSuggestionRule[] = [];

    const appendProposedRules = (
      items:
        | Array<{
            category?: string;
            code?: string;
            name?: string;
            description?: string;
            purposeCode?: string;
            billingModel?: string;
            enabled?: boolean;
            reason?: string;
          }>
        | undefined,
    ) => {
      if (!Array.isArray(items)) return;
      for (const r of items.slice(0, 12)) {
        const catRaw = String(r.category || '').trim().toUpperCase() as GateRuleCategory;
        const category: GateRuleCategory = VALID_RULE_CATEGORIES.has(catRaw) ? catRaw : 'GATE';
        const rName = String(r.name || '').trim().slice(0, 120);
        if (!rName) continue;
        const code = allocateUniqueRuleCode(category, String(r.code || ''), usedCodes);
        const rawPurpose = String(r.purposeCode || '').trim().toUpperCase().slice(0, 16);
        const cleanPurpose = isFxScope && /^P\d{3,4}$/i.test(rawPurpose) ? rawPurpose : '';
        rulesToAdd.push({
          category,
          code,
          name: rName,
          description: String(r.description || rName).trim().slice(0, 400),
          purposeCode: cleanPurpose,
          billingModel: String(r.billingModel || '').trim().slice(0, 80),
          enabled: r.enabled !== false,
          reason: String(r.reason || 'Recommended rule improvement').trim().slice(0, 220),
        });
      }
    };

    appendProposedRules(parsed?.rulesToAdd);

    // Validate rulesToUpdate against existing rules using resilient code/name matching
    const parseAiRuleUpdates = (
      items:
        | Array<{
            code?: string;
            newCategory?: string;
            name?: string;
            description?: string;
            enabled?: boolean;
            reason?: string;
          }>
        | undefined,
    ): ScopeImprovementRuleUpdate[] => {
      const out: ScopeImprovementRuleUpdate[] = [];
      const seen = new Set<string>();
      if (!Array.isArray(items)) return out;
      for (const u of items.slice(0, 12)) {
        const matched = findMatchingRuleForUpdate(existingRules, {
          code: u.code,
          name: u.name,
        });
        if (!matched) continue;
        const canonicalCode = String(matched.code || '').trim().toUpperCase();
        if (!canonicalCode || seen.has(canonicalCode)) continue;
        const newCatRaw = String(u.newCategory || '').trim().toUpperCase() as GateRuleCategory;
        const newCategory = VALID_RULE_CATEGORIES.has(newCatRaw) ? newCatRaw : undefined;
        const uName = String(u.name || '').trim().slice(0, 120) || undefined;
        const uDesc = String(u.description || '').trim().slice(0, 400) || undefined;
        const enabled = typeof u.enabled === 'boolean' ? u.enabled : undefined;
        if (!newCategory && !uName && !uDesc && enabled === undefined) continue;
        seen.add(canonicalCode);
        out.push({
          code: canonicalCode,
          newCategory,
          name: uName,
          description: uDesc,
          enabled,
          reason: String(u.reason || 'Recommended rule adjustment').trim().slice(0, 220),
        });
      }
      return out;
    };

    const aiRuleUpdates = parseAiRuleUpdates(parsed?.rulesToUpdate);
    let mergedRuleUpdates = mergeScopeRuleUpdates(basePlan.rulesToUpdate, aiRuleUpdates);

    // If recommendations explicitly asked for gates/rules and AI returned none, run a focused gate-only pass
    if (
      intents.needsRulesOrGates &&
      rulesToAdd.length === 0 &&
      mergedRuleUpdates.length === 0 &&
      !params.probeFn
    ) {
      try {
        const rulesOnlyRes = await generateWithModelPolicy({
          prompt: `Generate concrete qualification rules (ICP, GATE, EXCLUSION, SIGNAL) and/or adjustments to existing rules to fulfill these recommendations for "${effectiveInput.name}":

RECOMMENDATIONS:
${cleanRecs.map((r, i) => `${i + 1}. ${r}`).join('\n')}

SCOPE BRIEF: ${scopeFieldUpdates.description || effectiveInput.description || '(empty)'}
TARGET VERTICALS: ${scopeFieldUpdates.targetDomain || effectiveInput.targetDomain || '(empty)'}
CURRENT ACTIVE COUNTS: ICP=${activeRuleCounts.ICP}, GATE=${activeRuleCounts.GATE}, EXCLUSION=${activeRuleCounts.EXCLUSION}, SIGNAL=${activeRuleCounts.SIGNAL}
EXISTING RULES:
${rulesDigest || '- None'}

Return strictly valid JSON with { "rulesToAdd": [...], "rulesToUpdate": [...] }. Generate at least 2-6 tailored rules covering missing categories.`,
          systemInstruction:
            'You are a lead qualification architect. Always generate crisp, domain-specific ICP, GATE, EXCLUSION, and SIGNAL rules or concrete updates to existing rules. Return strictly valid JSON.',
          responseSchema: FALLBACK_RULES_SCHEMA,
          expectJson: true,
          aiMode: 'lite_full',
          useSearchGrounding: false,
          modelPolicy: params.modelPolicy,
          fallbackApiKey: params.fallbackApiKey,
          timeoutMs: 25_000,
        });
        const rulesOnlyParsed = extractJsonFromModelText<{
          rulesToAdd?: Array<{
            category?: string;
            code?: string;
            name?: string;
            description?: string;
            enabled?: boolean;
            reason?: string;
          }>;
          rulesToUpdate?: Array<{
            code?: string;
            newCategory?: string;
            name?: string;
            description?: string;
            enabled?: boolean;
            reason?: string;
          }>;
        }>(rulesOnlyRes.text);
        appendProposedRules(rulesOnlyParsed?.rulesToAdd);
        mergedRuleUpdates = mergeScopeRuleUpdates(
          mergedRuleUpdates,
          parseAiRuleUpdates(rulesOnlyParsed?.rulesToUpdate),
        );
      } catch {
        // Non-fatal; continue with remaining improvements
      }
    }

    const changeSummary =
      String(parsed?.changeSummary || '').trim().slice(0, 350) || basePlan.changeSummary;

    return {
      changeSummary,
      appliedRecommendations: cleanRecs,
      scopeFieldUpdates,
      customSourcesToAdd: workingUrls,
      customSourceUrlsToRemove: basePlan.customSourceUrlsToRemove,
      rulesToAdd,
      rulesToUpdate: mergedRuleUpdates,
      droppedBrokenUrlsCount,
      modelMeta: aiResult.modelMeta,
    };
  } catch (err) {
    // Even if primary AI JSON synthesis fails/times out, still try grounded source discovery if sources were requested
    let fallbackWorkingUrls: AiScopeSuggestionCustomSource[] = [];
    let fallbackDropped = 0;
    if (wantsNewSources && !params.probeFn) {
      const groundedCandidates = await discoverGroundedReplacementUrls({
        targetDomain: effectiveInput.targetDomain || '',
        prompt: `${effectiveInput.name || ''}. ${effectiveInput.description || cleanRecs.join('. ')}`.trim(),
        targetAudiences: effectiveInput.targetAudiences || [],
        excludeUrls: existingCustomUrls,
        modelPolicy: params.modelPolicy,
        fallbackApiKey: params.fallbackApiKey,
      });
      if (groundedCandidates.length > 0) {
        const verified = await filterVerifiedWorkingSourceUrls(groundedCandidates, {
          maxKeep: 4,
          excludeUrls: existingCustomUrls,
        });
        fallbackWorkingUrls = verified.working;
        fallbackDropped = verified.droppedCount;
      }
    }

    const hasDeterministicOrFallbackChanges =
      Object.keys(basePlan.scopeFieldUpdates || {}).length > 0 ||
      basePlan.customSourceUrlsToRemove.length > 0 ||
      basePlan.rulesToUpdate.length > 0 ||
      fallbackWorkingUrls.length > 0;

    if (hasDeterministicOrFallbackChanges) {
      const summaryExtra =
        fallbackWorkingUrls.length > 0
          ? ` Found ${fallbackWorkingUrls.length} live-verified replacement source URL${fallbackWorkingUrls.length > 1 ? 's' : ''}.`
          : '';
      return {
        ...basePlan,
        changeSummary: `${basePlan.changeSummary}${summaryExtra}`.trim(),
        customSourcesToAdd: fallbackWorkingUrls,
        droppedBrokenUrlsCount: fallbackDropped,
      };
    }

    throw new Error(
      err instanceof Error
        ? `Could not generate AI scope improvements: ${err.message}`
        : 'Could not generate AI scope improvements. Please retry.',
    );
  }
}

