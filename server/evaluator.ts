import {
  detectScopeTargetingMode,
  looksLikeArticleOrGenericTitle,
  looksLikeBareInstitutionName,
  scopeExplicitlyTargetsMediaPublishers,
} from '../src/shared/scopeMode.ts';
import {
  detectCompetitorMentionsInEvidence,
  mergeCompetitorTags,
  parseCompetitorEntry,
} from '../src/shared/competitors.ts';
import type {
  AiEvaluationMode,
  CrawledPageData,
  EvaluatedGateAudit,
  GateRuleRecord,
  ModelPolicyConfig,
} from '../src/shared/types.ts';
import {
  isNewsMediaOrEditorialDomain,
  looksLikeArticleOrEditorialUrl,
} from './domain.ts';
import { extractJsonFromModelText, generateWithModelPolicy, Type } from './gemini.ts';
import { logTechEvent } from './techLogger.ts';

const AUDIT_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    icpSegment: { type: Type.STRING, description: 'Matched ICP code from Active Target ICP Segments below, or UNCLASSIFIED.' },
    g1Pass: { type: Type.BOOLEAN, description: 'First active gate (G1) pass/fail. Return true if no G1 gate is defined.' },
    g2Pass: { type: Type.BOOLEAN, description: 'Second active gate (G2) pass/fail. Return true if no G2 gate is defined.' },
    g3Pass: { type: Type.BOOLEAN, description: 'Third active gate (G3) pass/fail. Return true if no G3 gate is defined.' },
    g4Pass: { type: Type.BOOLEAN, description: 'Fourth active gate (G4) pass/fail. Return true if no G4 gate is defined.' },
    g5Pass: { type: Type.BOOLEAN, description: 'Fifth active gate (G5) pass/fail. Return true if no G5 gate is defined.' },
    g6Pass: { type: Type.BOOLEAN, description: 'Sixth active gate (G6) pass/fail. Return true if no G6 gate is defined.' },
    g7Pass: { type: Type.BOOLEAN, description: 'Seventh active gate (G7) pass/fail. Return true if no G7 gate is defined.' },
    triggeredExclusions: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'List of triggered exclusion codes (e.g., E1, E6, E11). Empty if none.',
    },
    matchedSignals: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'List of matched proof signal codes (e.g., S1, S2, S4).',
    },
    citations: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Short verbatim evidence snippets from crawled pages justifying gates or exclusions.',
    },
    rationale: { type: Type.STRING, description: 'Concise 2-3 sentence qualification summary.' },
    estimatedTicketUsd: { type: Type.NUMBER, description: 'Estimated average monthly/project invoice in USD.' },
    estimatedHeadcount: { type: Type.INTEGER, description: 'Estimated team size / FTE count.' },
    workingWithCompetitors: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Names from the configured Competitor Watchlist detected on crawled pages (integrations, partnerships, badges, powered-by). Empty if none.',
    },
    competitorEvidenceNote: {
      type: Type.STRING,
      description: 'Short factual evidence snippet explaining how this lead works with any detected competitor, or empty string.',
    },
  },
  required: [
    'icpSegment',
    'g1Pass',
    'g2Pass',
    'g3Pass',
    'g4Pass',
    'g5Pass',
    'g6Pass',
    'g7Pass',
    'triggeredExclusions',
    'matchedSignals',
    'citations',
    'rationale',
    'estimatedTicketUsd',
    'estimatedHeadcount',
  ],
};

function getActiveRules(rules: GateRuleRecord[]) {
  return (rules || []).filter((r) => r.enabled && !r.isDeleted);
}

const SYSTEM_ENTITY_EXCLUSIONS = new Set(['NON_ENTITY_ARTICLE', 'INSTITUTION_NOT_PERSON']);

const EDITORIAL_PUBLISHER_BODY_RE =
  /\b(breaking\s+news|latest\s+news|trending\s+news|related\s+articles|share\s+this\s+article|by\s+staff\s+reporter|editorial\s+team|published\s+on|updated\s+on\s+\w+\s+\d{1,2},?\s+20\d{2}|\d+\s*min\s+read|news\s+desk|top\s+stories|must\s+read)\b/gi;

const COMMERCIAL_ENTITY_BODY_RE =
  /\b(private\s+limited|pvt\.?\s*ltd\.?|llp\b|inc\.?\b|book\s+a\s+demo|request\s+a\s+demo|schedule\s+a\s+demo|our\s+services|our\s+products|our\s+solutions|enterprise\s+pricing|contact\s+sales|api\s+documentation|merchant\s+onboarding)\b/i;

/**
 * Deterministically checks whether a candidate is a generic article, news portal,
 * blog post, how-to guide, or regulatory page rather than a real Company or Individual.
 * Returns a plain-English rejection reason if non-entity, or null if valid to evaluate.
 */
export function detectNonEntityEditorialReason(params: {
  domain: string;
  companyName: string;
  pages: CrawledPageData[];
  allowMediaDomains?: boolean;
  personOnly?: boolean;
}): string | null {
  if (!params.allowMediaDomains && isNewsMediaOrEditorialDomain(params.domain)) {
    return `Domain "${params.domain}" is a news, media, editorial, or regulatory portal rather than a commercial company or target individual.`;
  }

  if (looksLikeArticleOrGenericTitle(params.companyName)) {
    return `Candidate name "${params.companyName}" is an article/listicle/how-to headline rather than a company or individual name.`;
  }

  const primaryPage =
    params.pages.find((p) => p.subpath === '/' || p.subpath === '') || params.pages[0];
  if (!primaryPage) return null;

  if (
    looksLikeArticleOrEditorialUrl(primaryPage.url, {
      personOnly: params.personOnly,
      allowMediaDomains: params.allowMediaDomains,
    })
  ) {
    return `Primary crawled URL (${primaryPage.url}) is an editorial article, news story, or blog guide rather than an entity homepage.`;
  }

  const primaryTitle = (primaryPage.pageTitle || '').trim();
  const primaryText = (primaryPage.extractedTextClean || '').slice(0, 12_000);
  const editorialMatches = primaryText.match(EDITORIAL_PUBLISHER_BODY_RE) || [];
  const hasEditorialTag = primaryText.includes('PageType: EditorialArticle');
  const hasCommercialEntityCue = COMMERCIAL_ENTITY_BODY_RE.test(primaryText);

  if (primaryTitle && looksLikeArticleOrGenericTitle(primaryTitle) && !hasCommercialEntityCue) {
    return `Primary page title ("${primaryTitle.slice(0, 100)}") indicates a generic article or guide rather than a target company or individual.`;
  }

  if (hasEditorialTag && editorialMatches.length >= 2 && !hasCommercialEntityCue) {
    return 'Crawled page declares editorial article metadata with news/blog publishing markers and no commercial company or individual service profile.';
  }

  if (editorialMatches.length >= 4 && !hasCommercialEntityCue && params.pages.length <= 2) {
    return 'Crawled site exhibits strong news/editorial publisher patterns without commercial company or target individual evidence.';
  }

  return null;
}

export function preScreenLeadDeterministic(params: {
  domain: string;
  companyName: string;
  pages: CrawledPageData[];
  scopeId?: string;
  templateKey?: string;
  scopeName?: string;
  scopeDescription?: string;
  targetDomain?: string;
  entityLabel?: string;
  targetAudiences?: string[];
  evaluatorPromptContext?: string;
  activeRules?: GateRuleRecord[];
}): EvaluatedGateAudit | null {
  const activeRules = getActiveRules(params.activeRules || []);
  const activeExclusionCodes = new Set(
    activeRules.filter((r) => r.category === 'EXCLUSION').map((r) => r.code.toUpperCase()),
  );
  const isDefaultJpslScope = !params.scopeId || params.scopeId === 'scope_jpsl_crossborder';
  const scopeModeInput = {
    scopeId: params.scopeId,
    templateKey: params.templateKey,
    name: params.scopeName,
    description: params.scopeDescription,
    targetDomain: params.targetDomain,
    entityLabel: params.entityLabel,
    targetAudiences: params.targetAudiences,
    evaluatorPromptContext: params.evaluatorPromptContext,
  };
  const targeting = detectScopeTargetingMode(scopeModeInput);
  const allowMediaDomains = scopeExplicitlyTargetsMediaPublishers(scopeModeInput);

  const makeMeta = (summary: string) => ({
    usedFallback: false,
    primaryModel: 'deterministic-prescreen',
    activeProvider: 'deterministic' as const,
    activeModel: 'deterministic-prescreen',
    triggerReason: '',
    keyStatusNotice: 'Resolved deterministically with 0 AI tokens.',
    transparencySummary: summary,
  });

  // 0a. Universal Non-Entity / Generic Article Guardrail (applies to ALL scopes)
  const editorialReason = detectNonEntityEditorialReason({
    domain: params.domain,
    companyName: params.companyName,
    pages: params.pages,
    allowMediaDomains,
    personOnly: targeting.isPersonOnly,
  });
  if (editorialReason) {
    return {
      qualificationTier: 'TIER_4_FAIL',
      icpSegment: 'UNCLASSIFIED',
      isExcluded: true,
      isQualified: false,
      g1Pass: false,
      g2Pass: false,
      g3Pass: false,
      g4Pass: true,
      g5Pass: false,
      g6Pass: false,
      g7Pass: params.pages.length > 0,
      triggeredExclusions: ['NON_ENTITY_ARTICLE'],
      matchedSignals: [],
      citations: [editorialReason],
      rationale: `Rejected automatically because only real ${targeting.isPersonOnly ? 'individual people' : 'operating companies/organizations'} can be harvested for this scope — generic articles, news portals, and editorial guides are excluded.`,
      evaluationLayer: 'deterministic_prescreen',
      estimatedTicketUsd: 0,
      estimatedHeadcount: 0,
      modelMeta: makeMeta('Deterministic Pre-Screen (Generic article/editorial page rejected)'),
    };
  }

  // 0b. Person-only scope guardrail: never qualify bare institution/organization names as people leads
  if (targeting.isPersonOnly && looksLikeBareInstitutionName(params.companyName)) {
    return {
      qualificationTier: 'TIER_4_FAIL',
      icpSegment: 'UNCLASSIFIED',
      isExcluded: true,
      isQualified: false,
      g1Pass: false,
      g2Pass: false,
      g3Pass: false,
      g4Pass: true,
      g5Pass: false,
      g6Pass: false,
      g7Pass: params.pages.length > 0,
      triggeredExclusions: ['INSTITUTION_NOT_PERSON'],
      matchedSignals: [],
      citations: [
        `Candidate "${params.companyName}" is an organization/institution name rather than an identifiable individual matching: ${targeting.personCategories.join(', ') || 'target person categories'}.`,
      ],
      rationale: `Rejected automatically because this scope targets only individual people (${targeting.personCategories.join(', ') || 'specified person categories'}), not institution or company names.`,
      evaluationLayer: 'deterministic_prescreen',
      estimatedTicketUsd: 0,
      estimatedHeadcount: 0,
      modelMeta: makeMeta('Deterministic Pre-Screen (Institution rejected on person-only scope)'),
    };
  }

  // 1. Zero reachable pages -> Tier 3 Review (0 tokens)
  if (!params.pages || params.pages.length === 0) {
    return {
      qualificationTier: 'TIER_3_REVIEW',
      icpSegment: 'UNCLASSIFIED',
      isExcluded: false,
      isQualified: false,
      g1Pass: false,
      g2Pass: false,
      g3Pass: false,
      g4Pass: true,
      g5Pass: false,
      g6Pass: true,
      g7Pass: false,
      triggeredExclusions: [],
      matchedSignals: [],
      citations: ['No reachable web pages loaded during crawl.'],
      rationale: 'Zero pages loaded from domain; routed to Tier 3 Manual Review without consuming AI tokens.',
      evaluationLayer: 'deterministic_prescreen',
      estimatedTicketUsd: 0,
      estimatedHeadcount: 0,
      modelMeta: makeMeta('Deterministic Pre-Screen (0 pages -> Tier 3 Review)'),
    };
  }

  const combinedText = params.pages
    .map((p) => `${p.pageTitle} ${p.extractedTextClean}`)
    .join('\n')
    .toLowerCase();

  // 2. Universal prohibited category fast-fails (E11 Gambling, E12 Crypto/NFT speculation)
  const hasAgencyContext =
    /\b(agency|consultancy|consulting|web development|digital marketing|seo services|shopify partner|software development|ui\/ux)\b/i.test(
      combinedText,
    );

  if (
    (activeExclusionCodes.size === 0 || activeExclusionCodes.has('E11')) &&
    /\b(online casino|sportsbook|real money betting|betting odds|rummy cash|slot machine|gambling license)\b/i.test(
      combinedText,
    )
  ) {
    return {
      qualificationTier: 'TIER_4_FAIL',
      icpSegment: 'UNCLASSIFIED',
      isExcluded: true,
      isQualified: false,
      g1Pass: false,
      g2Pass: false,
      g3Pass: false,
      g4Pass: false,
      g5Pass: false,
      g6Pass: false,
      g7Pass: true,
      triggeredExclusions: ['E11'],
      matchedSignals: [],
      citations: ['Detected gambling/betting terminology on crawled website.'],
      rationale: 'Fast-failed deterministic regulatory check (E11: Gambling / Betting prohibited category).',
      evaluationLayer: 'deterministic_prescreen',
      estimatedTicketUsd: 0,
      estimatedHeadcount: 0,
      modelMeta: makeMeta('Deterministic Pre-Screen (E11 fast-fail)'),
    };
  }

  if (
    (activeExclusionCodes.size === 0 || activeExclusionCodes.has('E12')) &&
    !hasAgencyContext &&
    /\b(crypto exchange|token presale|meme coin|nft minting|forex leverage|binary options|defi staking pool)\b/i.test(
      combinedText,
    )
  ) {
    return {
      qualificationTier: 'TIER_4_FAIL',
      icpSegment: 'UNCLASSIFIED',
      isExcluded: true,
      isQualified: false,
      g1Pass: false,
      g2Pass: false,
      g3Pass: false,
      g4Pass: false,
      g5Pass: false,
      g6Pass: false,
      g7Pass: true,
      triggeredExclusions: ['E12'],
      matchedSignals: [],
      citations: ['Detected crypto/NFT speculation without B2B agency context.'],
      rationale: 'Fast-failed deterministic regulatory check (E12: Crypto / Forex speculation).',
      evaluationLayer: 'deterministic_prescreen',
      estimatedTicketUsd: 0,
      estimatedHeadcount: 0,
      modelMeta: makeMeta('Deterministic Pre-Screen (E12 fast-fail)'),
    };
  }

  // 3. Default JPSL India Cross-Border Exporters fast-fails (bypassed for non-default scopes)
  if (isDefaultJpslScope) {
    const allCurrencies = new Set(params.pages.flatMap((p) => p.currencies || []));
    const hasForeignCurrency = Array.from(allCurrencies).some((c) => !c.startsWith('INR'));

    if (
      (activeExclusionCodes.size === 0 || activeExclusionCodes.has('E1')) &&
      !hasAgencyContext &&
      !hasForeignCurrency &&
      /\b(add to cart|cash on delivery|free shipping across india|shop now|buy online in india)\b/i.test(
        combinedText,
      ) &&
      allCurrencies.has('INR (₹)')
    ) {
      return {
        qualificationTier: 'TIER_4_FAIL',
        icpSegment: 'UNCLASSIFIED',
        isExcluded: true,
        isQualified: false,
        g1Pass: true,
        g2Pass: false,
        g3Pass: false,
        g4Pass: false,
        g5Pass: false,
        g6Pass: true,
        g7Pass: true,
        triggeredExclusions: ['E1'],
        matchedSignals: [],
        citations: ['Detected domestic INR-only B2C cart/shipping storefront without B2B agency positioning.'],
        rationale: 'Fast-failed E1: Domestic-only B2C retail storefront rather than a B2B digital export agency.',
        evaluationLayer: 'deterministic_prescreen',
        estimatedTicketUsd: 0,
        estimatedHeadcount: 0,
        modelMeta: makeMeta('Deterministic Pre-Screen (E1 domestic retail fast-fail)'),
      };
    }

    if (
      (activeExclusionCodes.size === 0 || activeExclusionCodes.has('E6')) &&
      /\b(i am a freelance|hire me as a freelancer|my personal portfolio|solo freelancer)\b/i.test(
        combinedText,
      ) &&
      !/\b(our team|private limited|pvt ltd|llp|our agency|our studio)\b/i.test(combinedText)
    ) {
      return {
        qualificationTier: 'TIER_4_FAIL',
        icpSegment: 'UNCLASSIFIED',
        isExcluded: true,
        isQualified: false,
        g1Pass: true,
        g2Pass: false,
        g3Pass: false,
        g4Pass: false,
        g5Pass: false,
        g6Pass: true,
        g7Pass: true,
        triggeredExclusions: ['E6'],
        matchedSignals: [],
        citations: ['Personal freelancer phrasing found with no agency or corporate entity markers.'],
        rationale: 'Fast-failed E6: Solo freelancer portfolio rather than an agency entity.',
        evaluationLayer: 'deterministic_prescreen',
        estimatedTicketUsd: 0,
        estimatedHeadcount: 1,
        modelMeta: makeMeta('Deterministic Pre-Screen (E6 solo freelancer fast-fail)'),
      };
    }

    const hasExportMarker =
      hasForeignCurrency ||
      /\b(global clients|international clients|usa|united states|united kingdom|uk clients|europe|australia|canada|dubai|offshore|cross-border|export)\b/i.test(
        combinedText,
      );

    if (params.pages.length >= 2 && !hasAgencyContext && !hasExportMarker) {
      return {
        qualificationTier: 'TIER_4_FAIL',
        icpSegment: 'UNCLASSIFIED',
        isExcluded: false,
        isQualified: false,
        g1Pass: false,
        g2Pass: false,
        g3Pass: false,
        g4Pass: false,
        g5Pass: false,
        g6Pass: true,
        g7Pass: true,
        triggeredExclusions: ['E3'],
        matchedSignals: [],
        citations: ['Crawled 2+ pages with zero B2B digital agency or cross-border export indicators.'],
        rationale: 'Fast-failed deterministic pre-screen: no digital agency or overseas export signals found across crawled pages.',
        evaluationLayer: 'deterministic_prescreen',
        estimatedTicketUsd: 0,
        estimatedHeadcount: 0,
        modelMeta: makeMeta('Deterministic Pre-Screen (0 agency/export signals)'),
      };
    }
  }

  return null;
}

export function assignDeterministicTier(params: {
  parsed: {
    icpSegment?: string;
    g1Pass?: boolean;
    g2Pass?: boolean;
    g3Pass?: boolean;
    g4Pass?: boolean;
    g5Pass?: boolean;
    g6Pass?: boolean;
    g7Pass?: boolean;
    triggeredExclusions?: string[];
    matchedSignals?: string[];
  };
  activeRules: GateRuleRecord[];
}): {
  qualificationTier: Exclude<EvaluatedGateAudit['qualificationTier'], 'PENDING'>;
  isExcluded: boolean;
  isQualified: boolean;
  g1Pass: boolean;
  g2Pass: boolean;
  g3Pass: boolean;
  g4Pass: boolean;
  g5Pass: boolean;
  g6Pass: boolean;
  g7Pass: boolean;
  triggeredExclusions: string[];
  matchedSignals: string[];
} {
  const active = getActiveRules(params.activeRules);
  const activeGateRules = active.filter((r) => r.category === 'GATE');
  const activeGates = new Set(activeGateRules.map((r) => r.code.toUpperCase()));
  const activeExclusionSet = new Set(
    active.filter((r) => r.category === 'EXCLUSION').map((r) => r.code.toUpperCase()),
  );
  const activeSignalRules = active.filter((r) => r.category === 'SIGNAL');
  const isCustomGateSet =
    activeGateRules.length > 0 &&
    (!activeGates.has('G5') || !activeGates.has('G6') || !activeGates.has('G7'));
  const g3Required = isCustomGateSet
    ? Math.min(2, Math.max(1, activeSignalRules.length || 1))
    : Math.min(3, Math.max(1, activeSignalRules.length || 3));

  const triggeredExclusions = (params.parsed.triggeredExclusions || [])
    .map((c) => String(c).trim().toUpperCase())
    .filter(
      (c) =>
        c &&
        (SYSTEM_ENTITY_EXCLUSIONS.has(c) ||
          activeExclusionSet.size === 0 ||
          activeExclusionSet.has(c)),
    );

  const matchedSignals = Array.from(
    new Set((params.parsed.matchedSignals || []).map((s) => String(s).trim().toUpperCase()).filter(Boolean)),
  );

  // Map ordered custom gates (if codes aren't literally G1..G7) onto slots G1..G7
  const standardSlotActive = (slotIdx: number, code: string) => {
    if (activeGates.size === 0) return true;
    if (activeGates.has(code)) return true;
    const nonStandardCount = activeGateRules.filter((r) => !/^G[1-7]$/i.test(r.code)).length;
    return nonStandardCount > 0 && slotIdx <= activeGateRules.length;
  };

  const gateOrDefault = (slotIdx: number, code: string, val?: boolean) =>
    standardSlotActive(slotIdx, code) ? Boolean(val) : true;

  const g1Pass = gateOrDefault(1, 'G1', params.parsed.g1Pass);
  const g2Pass = gateOrDefault(2, 'G2', params.parsed.g2Pass);
  const g3Pass = standardSlotActive(3, 'G3')
    ? Boolean(params.parsed.g3Pass) || matchedSignals.length >= g3Required
    : true;
  const g4Pass = gateOrDefault(4, 'G4', params.parsed.g4Pass);
  const g5Pass = gateOrDefault(5, 'G5', params.parsed.g5Pass);
  const g6Pass = gateOrDefault(6, 'G6', params.parsed.g6Pass) && triggeredExclusions.length === 0;
  const g7Pass = gateOrDefault(7, 'G7', params.parsed.g7Pass);

  const isExcluded = triggeredExclusions.length > 0;
  if (isExcluded) {
    return {
      qualificationTier: 'TIER_4_FAIL',
      isExcluded: true,
      isQualified: false,
      g1Pass,
      g2Pass,
      g3Pass,
      g4Pass,
      g5Pass,
      g6Pass: false,
      g7Pass,
      triggeredExclusions,
      matchedSignals,
    };
  }

  const corePass = g1Pass && g2Pass && g3Pass && g5Pass && g6Pass && g7Pass;
  if (corePass && g4Pass) {
    return {
      qualificationTier: 'TIER_1_CLEAN',
      isExcluded: false,
      isQualified: true,
      g1Pass,
      g2Pass,
      g3Pass,
      g4Pass,
      g5Pass,
      g6Pass,
      g7Pass,
      triggeredExclusions: [],
      matchedSignals,
    };
  }

  if (corePass && !g4Pass) {
    return {
      qualificationTier: 'TIER_2_OVERCAP',
      isExcluded: false,
      isQualified: true,
      g1Pass,
      g2Pass,
      g3Pass,
      g4Pass,
      g5Pass,
      g6Pass,
      g7Pass,
      triggeredExclusions: [],
      matchedSignals,
    };
  }

  if (g5Pass && g2Pass && matchedSignals.length >= Math.max(0, g3Required - 1)) {
    return {
      qualificationTier: 'TIER_3_REVIEW',
      isExcluded: false,
      isQualified: false,
      g1Pass,
      g2Pass,
      g3Pass,
      g4Pass,
      g5Pass,
      g6Pass,
      g7Pass,
      triggeredExclusions: [],
      matchedSignals,
    };
  }

  return {
    qualificationTier: 'TIER_4_FAIL',
    isExcluded: false,
    isQualified: false,
    g1Pass,
    g2Pass,
    g3Pass,
    g4Pass,
    g5Pass,
    g6Pass,
    g7Pass,
    triggeredExclusions: [],
    matchedSignals,
  };
}

export async function evaluateLeadGates(params: {
  domain: string;
  companyName: string;
  pages: CrawledPageData[];
  aiMode?: AiEvaluationMode;
  activeRules?: GateRuleRecord[];
  scopeId?: string;
  templateKey?: string;
  scopeName?: string;
  scopeDescription?: string;
  targetDomain?: string;
  entityLabel?: string;
  targetAudiences?: string[];
  evaluatorPromptContext?: string;
  competitors?: string[];
  existingCompetitorTags?: string[];
  existingCompetitorEvidence?: string;
  modelPolicy?: Partial<ModelPolicyConfig>;
  fallbackApiKey?: string;
}): Promise<EvaluatedGateAudit> {
  const startedAt = Date.now();
  const aiMode: AiEvaluationMode = params.aiMode || 'lite_hybrid';
  const activeRules = getActiveRules(params.activeRules || []);
  const scopeModeInput = {
    scopeId: params.scopeId,
    templateKey: params.templateKey,
    name: params.scopeName,
    description: params.scopeDescription,
    targetDomain: params.targetDomain,
    entityLabel: params.entityLabel,
    targetAudiences: params.targetAudiences,
    evaluatorPromptContext: params.evaluatorPromptContext,
  };
  const targeting = detectScopeTargetingMode(scopeModeInput);
  const allowMediaDomains = scopeExplicitlyTargetsMediaPublishers(scopeModeInput);
  const isNonEntityEditorial = Boolean(
    detectNonEntityEditorialReason({
      domain: params.domain,
      companyName: params.companyName,
      pages: params.pages,
      allowMediaDomains,
      personOnly: targeting.isPersonOnly,
    }),
  );

  // Deterministic competitor watchlist check across crawled evidence + existing candidate tags
  const deterministicComp = detectCompetitorMentionsInEvidence({
    competitors: params.competitors || [],
    pages: params.pages,
    domain: params.domain,
    companyName: params.companyName,
  });
  const baseCompetitorTags = mergeCompetitorTags(
    params.existingCompetitorTags,
    deterministicComp.matchedTags,
  );
  const baseCompetitorEvidence =
    deterministicComp.evidence || (params.existingCompetitorEvidence || '').trim();

  const attachCompetitorInfo = (
    audit: EvaluatedGateAudit,
    aiTags?: string[],
    aiEvidence?: string,
  ): EvaluatedGateAudit => {
    const mergedTags = mergeCompetitorTags(baseCompetitorTags, aiTags);
    const evidence = (
      [baseCompetitorEvidence, (aiEvidence || '').trim()].filter(Boolean).join(' | ') || ''
    ).slice(0, 420);
    return {
      ...audit,
      ...(mergedTags.length > 0 ? { competitorTags: mergedTags } : {}),
      ...(evidence ? { competitorEvidence: evidence } : {}),
    };
  };

  // Layer 1: Deterministic pre-screen in lite_hybrid, empty-page, non-entity article/editorial, or person-only institution rejection
  if (
    aiMode === 'lite_hybrid' ||
    !params.pages ||
    params.pages.length === 0 ||
    isNonEntityEditorial ||
    (targeting.isPersonOnly && looksLikeBareInstitutionName(params.companyName))
  ) {
    const pre = preScreenLeadDeterministic({
      domain: params.domain,
      companyName: params.companyName,
      pages: params.pages,
      scopeId: params.scopeId,
      templateKey: params.templateKey,
      scopeName: params.scopeName,
      scopeDescription: params.scopeDescription,
      targetDomain: params.targetDomain,
      entityLabel: params.entityLabel,
      targetAudiences: params.targetAudiences,
      evaluatorPromptContext: params.evaluatorPromptContext,
      activeRules,
    });
    if (pre) {
      const enrichedPre = attachCompetitorInfo(pre);
      logTechEvent({
        subsystem: 'service',
        source: 'evaluator.evaluateLeadGates',
        message: `Pre-screen ${enrichedPre.qualificationTier} for ${params.domain}`,
        durationMs: Date.now() - startedAt,
        scopeId: params.scopeId,
        domain: params.domain,
        details: {
          layer: enrichedPre.evaluationLayer,
          tier: enrichedPre.qualificationTier,
          competitorTags: enrichedPre.competitorTags,
        },
      });
      return enrichedPre;
    }
  }

  // Layer 2: Structured AI Audit
  const icpRules = activeRules.filter((r) => r.category === 'ICP');
  const gateRules = activeRules.filter((r) => r.category === 'GATE');
  const exclusionRules = activeRules.filter((r) => r.category === 'EXCLUSION');
  const signalRules = activeRules.filter((r) => r.category === 'SIGNAL');

  const evidenceBundle = params.pages
    .map((p) => {
      const metaLine = [
        `URL: ${p.url} (${p.subpath}, HTTP ${p.httpStatus})`,
        `Title: ${p.pageTitle}`,
        p.currencies.length ? `Currencies: ${p.currencies.join(', ')}` : '',
        p.emails.length ? `Emails: ${p.emails.slice(0, 6).join(', ')}` : '',
        p.phones.length ? `Phones: ${p.phones.slice(0, 4).join(', ')}` : '',
        p.techStack.length ? `Tech: ${p.techStack.join(', ')}` : '',
        p.legalMentions.length ? `Legal: ${p.legalMentions.slice(0, 5).join('; ')}` : '',
      ]
        .filter(Boolean)
        .join('\n');
      return `${metaLine}\nText:\n${p.extractedTextClean.slice(0, 4800)}`;
    })
    .join('\n\n---\n\n')
    .slice(0, 28_000);

  const isDefaultJpslScope = !params.scopeId || params.scopeId === 'scope_jpsl_crossborder';

  const gateLines =
    gateRules.length > 0
      ? gateRules
          .slice(0, 7)
          .map((r, idx) => `- Slot g${idx + 1}Pass (${r.code}): ${r.name} — ${r.description}`)
          .join('\n')
      : '- G1..G7 standard qualification gates';

  const customScopeNote = isDefaultJpslScope
    ? ''
    : `\nIMPORTANT: This is a custom harvesting scope ("${params.scopeName || 'Custom Scope'}"). Evaluate strictly against THIS scope's Target Domain, Scope Instructions, Active ICP Segments, Active Ordered Gates, and Active Exclusions above. Do NOT require Indian digital agency or cross-border payment criteria unless explicitly stated in this scope's rules. For any gate slot g1Pass..g7Pass not listed in ACTIVE ORDERED GATES above, return true.\n`;

  const personOnlyNote = targeting.isPersonOnly
    ? `\nCRITICAL PERSON-ONLY ENFORCEMENT:
- This scope harvests ONLY individual PEOPLE belonging strictly to these categories: ${targeting.personCategories.join(', ')}.
- If "${params.companyName}" is merely an institution, company, hospital, university, or organization name (rather than a specific identifiable individual person), OR if the individual's profession/role does NOT match one of the allowed person categories above, you MUST set g1Pass=false, g5Pass=false, icpSegment="UNCLASSIFIED", and include "INSTITUTION_NOT_PERSON" in triggeredExclusions.\n`
    : `\nCRITICAL ENTITY INTEGRITY ENFORCEMENT (COMPANY / ORGANIZATION SCOPE):
- This scope harvests ONLY real operating companies/organizations — NEVER news sites, media publications, blogs, editorial articles, how-to guides, listicles ("Top 10..."), comparison/review portals, wiki/glossary pages, or government/regulatory circulars (RBI, NPCI, PIB).
- A site that merely WRITES ABOUT the topic (e.g., an article explaining bill payments or listing bill payment apps) is NOT a valid lead! If the crawled evidence represents an editorial article, news publisher, blog, or informational guide rather than a real target organization, you MUST set g1Pass=false, g5Pass=false, icpSegment="UNCLASSIFIED", and include "NON_ENTITY_ARTICLE" in triggeredExclusions.\n`;

  const audienceLine =
    params.targetAudiences && params.targetAudiences.length > 0
      ? `\nTarget Audience Categories: ${params.targetAudiences.join(', ')}`
      : '';

  const competitorNames = (params.competitors || [])
    .map((c) => parseCompetitorEntry(c)?.name)
    .filter((n): n is string => Boolean(n));
  const competitorSection =
    competitorNames.length > 0
      ? `\nCOMPETITOR WATCHLIST (Identify if this lead already uses, integrates with, partners with, or is listed as a client of any of these competitors):\n${competitorNames.map((n) => `- ${n}`).join('\n')}\n`
      : '';

  const prompt = `Evaluate ${targeting.isPersonOnly ? 'individual person lead' : 'target'} "${params.companyName}" (${params.domain}) for Harvesting Scope: "${
    params.scopeName || 'Cross-Border Digital Exporters'
  }".
Target Domain: ${params.targetDomain || 'Cross-Border Inbound Payments & Agencies'}
Entity Type: ${params.entityLabel || (targeting.isPersonOnly ? 'Individual Person' : 'Exporter Agency')}${audienceLine}
Scope Instructions: ${
    params.evaluatorPromptContext ||
    (targeting.isPersonOnly
      ? 'Verify whether this named individual belongs to the requested person categories, satisfies active gates and proof signals, and has zero active exclusions.'
      : 'Verify whether this organization matches the target criteria, ordered gates, proof signals, and has zero active exclusions.')
  }${customScopeNote}${personOnlyNote}${competitorSection}

ACTIVE TARGET ICP SEGMENTS:
${icpRules.map((r) => `- ${r.code}: ${r.name} — ${r.description}`).join('\n') || '- ICP-01: Primary Target Profile'}

ACTIVE ORDERED GATES (map each active gate to its g1Pass..g7Pass boolean; return true for unused slots):
${gateLines}

ACTIVE FAST-FAIL EXCLUSIONS (Only trigger if concrete evidence proves the exclusion):
${exclusionRules.map((r) => `- ${r.code}: ${r.name} — ${r.description}`).join('\n') || '- None'}

ACTIVE PROOF SIGNALS:
${signalRules.map((r) => `- ${r.code}: ${r.name} — ${r.description}`).join('\n') || '- S1: Core proof signal'}

CRAWLED WEBSITE EVIDENCE:
${evidenceBundle}

Return strictly valid JSON matching the schema with factual citations from the evidence.`;

  const result = await generateWithModelPolicy({
    prompt,
    systemInstruction: targeting.isPersonOnly
      ? 'You are a strict qualification auditor for individual/person leads. Reject bare institution or company names, reject people outside the requested person categories, and reject generic articles/news/blog pages (triggeredExclusions: ["NON_ENTITY_ARTICLE"]). Never hallucinate proof not present in the crawled evidence. Return strictly valid JSON.'
      : 'You are a strict compliance and B2B qualification auditor. Evaluate strictly against the provided Scope Instructions and Active Rules. Immediately reject news portals, editorial blogs, how-to articles, listicles, or regulatory circulars that merely write about the topic instead of being a real operating target company (triggeredExclusions: ["NON_ENTITY_ARTICLE"]). Never hallucinate proof not present in the crawled evidence. Return strictly valid JSON.',
    responseSchema: AUDIT_SCHEMA,
    expectJson: true,
    aiMode,
    modelPolicy: params.modelPolicy,
    fallbackApiKey: params.fallbackApiKey,
  });

  let parsed: {
    icpSegment?: string;
    g1Pass?: boolean;
    g2Pass?: boolean;
    g3Pass?: boolean;
    g4Pass?: boolean;
    g5Pass?: boolean;
    g6Pass?: boolean;
    g7Pass?: boolean;
    triggeredExclusions?: string[];
    matchedSignals?: string[];
    citations?: string[];
    rationale?: string;
    estimatedTicketUsd?: number;
    estimatedHeadcount?: number;
    workingWithCompetitors?: string[];
    competitorEvidenceNote?: string;
  };

  try {
    parsed = extractJsonFromModelText(result.text);
  } catch {
    // Deterministic fallback when AI returns truncated or malformed JSON (never throw HTTP 500)
    const combined = params.pages
      .map((p) => `${p.pageTitle} ${p.extractedTextClean}`)
      .join(' ')
      .toLowerCase();

    if (!isDefaultJpslScope) {
      const domainKeywords = `${params.targetDomain || ''} ${params.scopeName || ''} ${params.evaluatorPromptContext || ''}`
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 4 && !['with', 'that', 'this', 'from', 'their', 'about', 'target', 'scope', 'leads', 'company', 'companies', 'organization'].includes(w));
      const uniqueKeywords = Array.from(new Set(domainKeywords)).slice(0, 24);
      const matchedKeywords = uniqueKeywords.filter((kw) => combined.includes(kw));
      const hasSubstantiveSite = params.pages.some((p) => p.extractedTextClean.length >= 250);
      const hasContactSignal = params.pages.some((p) => p.emails.length > 0 || p.phones.length > 0);
      const relevancePass = matchedKeywords.length >= 1 || hasSubstantiveSite;
      const fallbackSignals: string[] = [];
      if (hasSubstantiveSite) fallbackSignals.push(signalRules[0]?.code || 'S1');
      if (hasContactSignal) fallbackSignals.push(signalRules[1]?.code || 'S2');
      if (matchedKeywords.length >= 2) fallbackSignals.push(signalRules[2]?.code || 'S3');

      parsed = {
        icpSegment: relevancePass ? icpRules[0]?.code || 'ICP-01' : 'UNCLASSIFIED',
        g1Pass: hasSubstantiveSite,
        g2Pass: relevancePass,
        g3Pass: fallbackSignals.length >= 1,
        g4Pass: true,
        g5Pass: relevancePass,
        g6Pass: true,
        g7Pass: params.pages.length > 0,
        triggeredExclusions: [],
        matchedSignals: fallbackSignals,
        citations: [
          matchedKeywords.length > 0
            ? `Deterministic fallback matched scope keywords: ${matchedKeywords.slice(0, 5).join(', ')}.`
            : 'AI response was malformed; evaluated via deterministic website content fallback.',
        ],
        rationale: `Fallback scope-aware audit applied for ${params.companyName} (${params.domain}) across ${params.pages.length} crawled page(s).`,
        estimatedTicketUsd: 2500,
        estimatedHeadcount: 25,
      };
    } else {
      const hasExport =
        /\b(global|international|usa|uk|europe|australia|canada|offshore|cross-border|usd|\$|£|€)\b/i.test(
          combined,
        );
      const hasIndia =
        /\b(india|bengaluru|bangalore|mumbai|delhi|gurugram|noida|hyderabad|chennai|pune|ahmedabad|pvt\.?\s*ltd|private limited|\+91)\b/i.test(
          combined,
        );
      const hasAgency =
        /\b(agency|consulting|consultancy|development|marketing|seo|shopify|hubspot|webflow|salesforce|zoho|software)\b/i.test(
          combined,
        );
      const fallbackSignals: string[] = [];
      if (hasExport) fallbackSignals.push('S1');
      if (hasAgency) fallbackSignals.push('S2');
      if (params.pages.some((p) => p.emails.length > 0 || p.phones.length > 0)) fallbackSignals.push('S3');

      parsed = {
        icpSegment: hasAgency ? 'ICP-04b' : 'UNCLASSIFIED',
        g1Pass: hasIndia,
        g2Pass: hasExport,
        g3Pass: fallbackSignals.length >= 2,
        g4Pass: true,
        g5Pass: hasAgency,
        g6Pass: true,
        g7Pass: params.pages.length > 0,
        triggeredExclusions: [],
        matchedSignals: fallbackSignals,
        citations: ['AI response was malformed; evaluated via deterministic website evidence fallback.'],
        rationale: `Fallback heuristic audit applied for ${params.companyName} (${params.domain}) across ${params.pages.length} crawled page(s).`,
        estimatedTicketUsd: hasAgency ? 2800 : 0,
        estimatedHeadcount: hasAgency ? 15 : 0,
      };
    }
  }

  const assigned = assignDeterministicTier({ parsed, activeRules });

  const safeTicket = Number.isFinite(Number(parsed.estimatedTicketUsd))
    ? Math.max(0, Number(parsed.estimatedTicketUsd))
    : 0;
  const safeHeadcount = Number.isFinite(Number(parsed.estimatedHeadcount))
    ? Math.max(0, Math.round(Number(parsed.estimatedHeadcount)))
    : 0;

  const allowedCompMap = new Map<string, string>(
    competitorNames.map((n) => [n.toLowerCase(), n]),
  );
  const aiCompetitorTags = (Array.isArray(parsed.workingWithCompetitors) ? parsed.workingWithCompetitors : [])
    .map((raw) => {
      const clean = String(raw || '').trim();
      if (!clean) return '';
      if (allowedCompMap.size === 0) return clean;
      return allowedCompMap.get(clean.toLowerCase()) || '';
    })
    .filter(Boolean);

  const finalAudit = attachCompetitorInfo(
    {
      ...assigned,
      icpSegment: String(parsed.icpSegment || 'UNCLASSIFIED').slice(0, 75),
      citations: (Array.isArray(parsed.citations) ? parsed.citations : [])
        .map((c) => String(c).slice(0, 320))
        .slice(0, 20),
      rationale: String(parsed.rationale || 'Structured gate audit completed.').slice(0, 1800),
      evaluationLayer: 'ai_structured_audit',
      estimatedTicketUsd: safeTicket,
      estimatedHeadcount: safeHeadcount,
      modelMeta: result.modelMeta,
    },
    aiCompetitorTags,
    parsed.competitorEvidenceNote,
  );

  logTechEvent({
    subsystem: 'service',
    source: 'evaluator.evaluateLeadGates',
    message: `AI audit ${finalAudit.qualificationTier} (${finalAudit.icpSegment}) for ${params.domain}`,
    durationMs: Date.now() - startedAt,
    scopeId: params.scopeId,
    domain: params.domain,
    details: {
      tier: finalAudit.qualificationTier,
      icpSegment: finalAudit.icpSegment,
      exclusions: finalAudit.triggeredExclusions,
      competitorTags: finalAudit.competitorTags,
      model: finalAudit.modelMeta?.activeModel,
    },
  });

  return finalAudit;
}
