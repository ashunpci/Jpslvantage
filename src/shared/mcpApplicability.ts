import { CURATED_MCP_CATALOG } from './mcpCatalog.ts';
import { detectScopeTargetingMode, isCrossBorderFxScope } from './scopeMode.ts';
import type {
  HarvestScopeRecord,
  McpConnectorRecord,
  McpToolDescriptor,
  PipelineStageMode,
} from './types.ts';

export interface McpScopeApplicability {
  applicable: boolean;
  score: number;
  reasons: string[];
  matchedStages: Array<'stage_2_crawl' | 'stage_4_enrich'>;
  recommendedTool: string;
  isPinnedToScope: boolean;
  isCrossScopeCandidate: boolean;
}

function parseConnectorToolsSafe(jsonStr?: string): McpToolDescriptor[] {
  if (!jsonStr) return [];
  try {
    const parsed = JSON.parse(jsonStr);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((t) => t && typeof t === 'object' && typeof t.name === 'string')
      .map((t) => ({
        name: String(t.name),
        description: typeof t.description === 'string' ? t.description : '',
        inputSchema:
          t.inputSchema && typeof t.inputSchema === 'object'
            ? (t.inputSchema as Record<string, unknown>)
            : undefined,
      }));
  } catch {
    return [];
  }
}

/**
 * Resolves the best MCP tool name to invoke for a connector during pipeline runs.
 * Prefers explicitly configured defaultToolName, then discovered tools matching
 * the stage, then curated catalog sampleTools fallback.
 */
export function resolveMcpToolForStage(
  connector: McpConnectorRecord,
  stage?: 'stage_2_crawl' | 'stage_4_enrich',
): string {
  const explicit = (connector.defaultToolName || '').trim();
  const discovered = parseConnectorToolsSafe(connector.discoveredToolsJson);

  if (stage === 'stage_2_crawl' && discovered.length > 0) {
    const crawlTool = discovered.find((t) =>
      /(scrape|crawl|extract|map|search|research)/i.test(t.name),
    );
    if (crawlTool) return crawlTool.name;
  }

  if (explicit) return explicit;

  if (discovered.length > 0) {
    const preferred = discovered.find((t) =>
      /(enrich|search|lookup|company|organization|contact|person|lead|scrape|extract|verify)/i.test(
        t.name,
      ),
    );
    return preferred?.name || discovered[0].name;
  }

  if (connector.catalogId) {
    const catalogMatch = CURATED_MCP_CATALOG.find((c) => c.catalogId === connector.catalogId);
    if (catalogMatch?.sampleTools?.[0]) {
      if (stage === 'stage_2_crawl') {
        const crawlSample = catalogMatch.sampleTools.find((name) =>
          /(scrape|crawl|extract|map|search|research)/i.test(name),
        );
        if (crawlSample) return crawlSample;
      }
      return catalogMatch.sampleTools[0];
    }
  }

  return '';
}

function inferPipelineStagesForConnector(
  connector: McpConnectorRecord,
): Array<'stage_2_crawl' | 'stage_4_enrich'> {
  const category = (connector.category || '').toLowerCase();
  const hay = `${connector.name} ${connector.provider} ${connector.description} ${category}`.toLowerCase();

  const stages: Array<'stage_2_crawl' | 'stage_4_enrich'> = [];
  const isWebCrawlResearch =
    category.includes('web research') ||
    /(firecrawl|exa|tavily|apify|brave|crawl|scrape)/i.test(hay);

  if (isWebCrawlResearch) {
    stages.push('stage_2_crawl');
  }

  // Almost all lead enrichment, CRM, outreach, compliance, SEO, and growth connectors apply at Stage 4
  stages.push('stage_4_enrich');
  return stages;
}

/**
 * Evaluates whether an MCP connector is applicable to a specific harvesting scope.
 * Works across ALL scopes (scopeId === 'ALL' or cross-scope enabled connectors)
 * so every applicable connector automatically enriches and syncs leads for any matching scope.
 */
export function evaluateMcpConnectorForScope(
  connector: McpConnectorRecord,
  scope: HarvestScopeRecord | null | undefined,
  options: {
    allowCrossScopeAll?: boolean;
  } = {},
): McpScopeApplicability {
  const matchedStages = inferPipelineStagesForConnector(connector);
  const recommendedTool = resolveMcpToolForStage(connector, 'stage_4_enrich');

  if (!scope) {
    return {
      applicable: connector.enabled,
      score: connector.enabled ? 70 : 0,
      reasons: connector.enabled ? ['Workspace-level MCP connector'] : ['Connector is disabled'],
      matchedStages,
      recommendedTool,
      isPinnedToScope: false,
      isCrossScopeCandidate: connector.scopeId !== 'ALL',
    };
  }

  const isPinnedToScope = connector.scopeId === scope.scopeId;
  const isAllScopes = connector.scopeId === 'ALL';
  const isCrossScopeCandidate = !isAllScopes && !isPinnedToScope;

  if (!connector.enabled) {
    return {
      applicable: false,
      score: 0,
      reasons: ['Connector is disabled'],
      matchedStages,
      recommendedTool,
      isPinnedToScope,
      isCrossScopeCandidate,
    };
  }

  // If pinned to a different scope and caller explicitly disabled cross-scope matching, exclude
  if (isCrossScopeCandidate && options.allowCrossScopeAll === false) {
    return {
      applicable: false,
      score: 0,
      reasons: [`Pinned to another scope (${connector.scopeId})`],
      matchedStages,
      recommendedTool,
      isPinnedToScope: false,
      isCrossScopeCandidate: true,
    };
  }

  // Pinned directly to this scope -> always applicable with top priority
  if (isPinnedToScope) {
    return {
      applicable: true,
      score: 100,
      reasons: ['Explicitly assigned to this scope'],
      matchedStages,
      recommendedTool,
      isPinnedToScope: true,
      isCrossScopeCandidate: false,
    };
  }

  // Semantic applicability check for workspace-wide ('ALL') or cross-scope connectors
  const targeting = detectScopeTargetingMode(scope);
  const isFx = isCrossBorderFxScope(scope);
  const scopeText = `${scope.name} ${scope.description} ${scope.targetDomain} ${scope.entityLabel} ${scope.evaluatorPromptContext} ${(scope.targetAudiences || []).join(' ')}`.toLowerCase();
  const isIndiaScope =
    /\b(india|indian|inr|gst|mca|bengaluru|bangalore|mumbai|delhi|hyderabad|pune|chennai|noida|gurgaon)\b/i.test(
      scopeText,
    ) || scope.templateKey === 'jpsl_crossborder';
  const isCommercialB2B =
    !targeting.isPersonOnly ||
    /\b(saas|b2b|agency|vendor|merchant|export|revenue|billing|payment|sales|crm|startup|founder|enterprise|commercial)\b/i.test(
      scopeText,
    );

  const cat = (connector.category || '').toLowerCase();
  const connText = `${connector.name} ${connector.provider} ${connector.description} ${cat}`.toLowerCase();
  const reasons: string[] = [];
  let score = 75;
  let applicable = true;

  // 1. Universal categories apply to every scope (people AND organizations)
  if (
    cat.includes('lead & contact enrichment') ||
    cat.includes('web research') ||
    cat.includes('crm & pipeline') ||
    cat.includes('outreach & email') ||
    cat.includes('meetings & scheduling') ||
    cat.includes('collaboration & alerts') ||
    connector.perspective === 'full_funnel'
  ) {
    applicable = true;
    score = 90;
    if (cat.includes('lead & contact enrichment')) {
      reasons.push('Universal contact & email enrichment');
    } else if (cat.includes('web research')) {
      reasons.push('Universal web intelligence & Stage 2/4 extraction');
    } else if (cat.includes('crm')) {
      reasons.push('Universal CRM & lead lifecycle sync');
    } else if (cat.includes('outreach')) {
      reasons.push('Universal outreach & email automation');
    } else {
      reasons.push(`Applies across all scopes (${connector.category || connector.perspective})`);
    }
  } else if (cat.includes('compliance') || cat.includes('corporate registry')) {
    // Corporate registry / MCA / KYB is applicable to organizations, vendors, cross-border FX, B2B
    if (targeting.isPersonOnly && !isCommercialB2B) {
      applicable = false;
      score = 15;
      reasons.push('Corporate registry checks skipped for individual/person-only scope');
    } else {
      applicable = true;
      score = isFx || scope.templateKey === 'vendor_compliance' || isIndiaScope ? 95 : 80;
      reasons.push('Matched organization / corporate compliance scope');
    }
  } else if (cat.includes('revenue') || cat.includes('billing')) {
    // Billing / payment MCPs (Stripe, Razorpay, PostHog) apply to commercial / B2B / FX scopes
    if (targeting.isPersonOnly && !isCommercialB2B) {
      applicable = false;
      score = 20;
      reasons.push('Commercial billing connector skipped for non-commercial person-only scope');
    } else if (/razorpay/i.test(connText) && !isIndiaScope) {
      applicable = false;
      score = 25;
      reasons.push('India INR billing connector (Razorpay) applies to India-focused scopes');
    } else {
      applicable = true;
      score = isFx ? 92 : 78;
      reasons.push('Matched commercial B2B / revenue growth scope');
    }
  } else if (cat.includes('seo') || cat.includes('marketing')) {
    // SEO & domain traffic (Ahrefs, Semrush) apply to organizations/websites, not individual student/researcher scopes
    if (targeting.isPersonOnly && !/\b(marketing|seo|agency|founder|saas|startup|creator)\b/i.test(scopeText)) {
      applicable = false;
      score = 20;
      reasons.push('Website SEO intelligence skipped for non-commercial person-only scope');
    } else {
      applicable = true;
      score = /\b(agency|digital|marketing|saas|seo|ecommerce|d2c)\b/i.test(scopeText) ? 92 : 76;
      reasons.push('Matched domain/SEO growth intelligence scope');
    }
  } else {
    applicable = true;
    score = 72;
    reasons.push('Applicable across workspace scopes');
  }

  // Regional/provider boost
  if (applicable && isIndiaScope && /zoho|razorpay|mca/i.test(connText)) {
    score = Math.min(99, score + 8);
    reasons.push('India regional match');
  }

  if (applicable && isCrossScopeCandidate) {
    reasons.push('Shared across applicable scopes');
  }

  return {
    applicable,
    score,
    reasons,
    matchedStages,
    recommendedTool,
    isPinnedToScope: false,
    isCrossScopeCandidate,
  };
}

export interface ApplicableMcpMatch {
  connector: McpConnectorRecord;
  applicability: McpScopeApplicability;
  toolName: string;
}

/**
 * Returns all enabled MCP connectors applicable to a scope (and optional pipeline stage),
 * sorted by applicability score descending.
 *
 * By default (`allowCrossScopeAll: true`), ANY enabled connector visible to the user
 * (whether assigned to 'ALL' or to another scope) is evaluated for applicability so
 * MCP connectors are automatically used for every scope where they are applicable.
 */
export function getApplicableMcpConnectorsForScope(
  connectors: McpConnectorRecord[],
  scope: HarvestScopeRecord | null | undefined,
  options: {
    stage?: PipelineStageMode;
    requireAutoRun?: boolean;
    requireRunnableTool?: boolean;
    allowCrossScopeAll?: boolean;
  } = {},
): ApplicableMcpMatch[] {
  const allowCrossScopeAll = options.allowCrossScopeAll !== false;
  const stageFilter: 'stage_2_crawl' | 'stage_4_enrich' | undefined =
    options.stage === 'stage_2_crawl'
      ? 'stage_2_crawl'
      : options.stage === 'stage_4_enrich'
        ? 'stage_4_enrich'
        : undefined;

  const matches: ApplicableMcpMatch[] = [];
  for (const connector of connectors || []) {
    if (!connector.enabled) continue;
    if (options.requireAutoRun && !connector.autoRunOnEnrich) continue;

    const applicability = evaluateMcpConnectorForScope(connector, scope, {
      allowCrossScopeAll,
    });
    if (!applicability.applicable) continue;
    if (stageFilter && !applicability.matchedStages.includes(stageFilter)) continue;

    const toolName = resolveMcpToolForStage(connector, stageFilter || 'stage_4_enrich');
    if (options.requireRunnableTool && !toolName) continue;

    matches.push({
      connector,
      applicability,
      toolName,
    });
  }

  return matches.sort(
    (a, b) =>
      b.applicability.score - a.applicability.score ||
      a.connector.name.localeCompare(b.connector.name),
  );
}

/**
 * Given a connector and all available scopes, returns which scopes this connector applies to.
 */
export function getApplicableScopesForConnector(
  connector: McpConnectorRecord,
  scopes: HarvestScopeRecord[],
  allowCrossScopeAll = true,
): Array<{ scope: HarvestScopeRecord; applicability: McpScopeApplicability }> {
  return (scopes || [])
    .map((scope) => ({
      scope,
      applicability: evaluateMcpConnectorForScope(connector, scope, { allowCrossScopeAll }),
    }))
    .filter((entry) => entry.applicability.applicable)
    .sort((a, b) => b.applicability.score - a.applicability.score);
}
