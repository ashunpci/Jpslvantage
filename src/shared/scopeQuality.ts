import { ALL_BUILTIN_SOURCE_IDS, DEFAULT_DAILY_EMAIL_TARGET } from './catalog.ts';
import type {
  AiEvaluationMode,
  CustomAccessPattern,
  GateRuleCategory,
  ScopeDailyVerdict,
  ScopeQualityAuditReport,
  ScopeQualityAutoFixPatch,
  ScopeQualityCheckItem,
  ScopeSourceProbeResult,
  ScopeStatus,
} from './types.ts';

export const DAILY_EMAIL_TARGET = DEFAULT_DAILY_EMAIL_TARGET;

export interface ScopeQualityRuleInput {
  category: GateRuleCategory;
  code: string;
  name: string;
  description?: string;
  enabled: boolean;
}

export interface ScopeQualityCustomSourceInput {
  name: string;
  endpointUrl?: string;
  accessPattern?: CustomAccessPattern;
  manualListText?: string;
  enabled: boolean;
}

export interface ScopeQualityEvaluationInput {
  name: string;
  description: string;
  targetDomain: string;
  entityLabel?: string;
  status?: ScopeStatus;
  evaluatorPromptContext?: string;
  enabledSources: string[];
  customSources: ScopeQualityCustomSourceInput[];
  rules: ScopeQualityRuleInput[];
  aiMode?: AiEvaluationMode;
  maxLeadsPerRun?: number;
  concurrency?: number;
  autoEnrichTier1And2?: boolean;
  enableSearchGrounding?: boolean;
  dailyEmailTarget?: number;
  targetAudiences?: string[];
  sourceProbes?: ScopeSourceProbeResult[];
}

function isValidHttpUrl(raw?: string): boolean {
  const clean = String(raw || '').trim();
  if (!clean) return false;
  try {
    const u = new URL(/^https?:\/\//i.test(clean) ? clean : `https://${clean}`);
    return (
      (u.protocol === 'https:' || u.protocol === 'http:') &&
      u.hostname.includes('.') &&
      u.hostname !== 'localhost'
    );
  } catch {
    return false;
  }
}

export function clampDailyEmailTarget(raw?: number): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_DAILY_EMAIL_TARGET;
  return Math.min(5000, Math.max(1, Math.round(num)));
}

/**
 * Canonical comparison key for custom source URLs so http/https, www., and trailing slashes
 * match reliably when removing broken sources or deduplicating newly suggested URLs.
 */
export function normalizeSourceUrlKey(raw?: string): string {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  const withScheme = /^https?:\/\//i.test(clean) ? clean : `https://${clean}`;
  try {
    const u = new URL(withScheme);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const path = u.pathname.replace(/\/+$/, '').toLowerCase();
    const query = u.search ? u.search.toLowerCase() : '';
    return `${host}${path}${query}`;
  } catch {
    return clean
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/^www\./, '')
      .replace(/\/+$/, '');
  }
}

/**
 * Normalizes a rule code for resilient matching (e.g. "Gate 06", "G-6", "G6" -> "G6").
 */
export function normalizeRuleCodeKey(raw?: string): string {
  const upper = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (!upper) return '';
  const m = upper.match(/^(ICP|GATE|G|EXCLUSION|EXCL|EX|E|SIGNAL|SIG|S)0*(\d+)$/);
  if (m) {
    const rawPrefix = m[1];
    const num = m[2];
    const canonPrefix =
      rawPrefix === 'ICP'
        ? 'ICP'
        : rawPrefix === 'GATE' || rawPrefix === 'G'
          ? 'G'
          : rawPrefix === 'SIGNAL' || rawPrefix === 'SIG' || rawPrefix === 'S'
            ? 'S'
            : 'E';
    return `${canonPrefix}${num}`;
  }
  return upper;
}

/**
 * Matches a rule update payload against existing scope rules by exact code,
 * normalized code alias (e.g. "Gate 6" -> "G6"), or exact rule name.
 */
export function findMatchingRuleForUpdate<T extends { code: string; name: string }>(
  existingRules: T[],
  update: { code?: string; name?: string },
): T | undefined {
  const exactCode = String(update.code || '').trim().toUpperCase();
  if (exactCode) {
    const exactMatch = existingRules.find(
      (r) => String(r.code || '').trim().toUpperCase() === exactCode,
    );
    if (exactMatch) return exactMatch;

    const normKey = normalizeRuleCodeKey(exactCode);
    if (normKey) {
      const normMatch = existingRules.find(
        (r) => normalizeRuleCodeKey(r.code) === normKey,
      );
      if (normMatch) return normMatch;
    }
  }

  const targetName = String(update.name || '').trim().toLowerCase();
  if (targetName) {
    return existingRules.find(
      (r) => String(r.name || '').trim().toLowerCase() === targetName,
    );
  }
  return undefined;
}

/**
 * Allocates a guaranteed unique uppercase rule code so newly suggested gates/rules
 * are never silently dropped when AI picks a code that already exists on the scope.
 */
export function allocateUniqueRuleCode(
  category: GateRuleCategory,
  desiredCode: string,
  usedExactCodes: Set<string>,
): string {
  const usedNorm = new Set<string>(
    Array.from(usedExactCodes).map((c) => normalizeRuleCodeKey(c)),
  );
  const cleaned = String(desiredCode || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 16);

  if (
    cleaned &&
    !usedExactCodes.has(cleaned) &&
    !usedNorm.has(normalizeRuleCodeKey(cleaned))
  ) {
    usedExactCodes.add(cleaned);
    return cleaned;
  }

  const prefix =
    category === 'ICP' ? 'ICP' : category === 'GATE' ? 'G' : category === 'EXCLUSION' ? 'E' : 'S';
  let seq = 1;
  while (seq < 500) {
    const candidate =
      category === 'ICP' ? `${prefix}-${String(seq).padStart(2, '0')}` : `${prefix}${seq}`;
    if (
      !usedExactCodes.has(candidate) &&
      !usedNorm.has(normalizeRuleCodeKey(candidate))
    ) {
      usedExactCodes.add(candidate);
      return candidate;
    }
    seq += 1;
  }
  const fallback = `${prefix}${Date.now().toString().slice(-4)}`;
  usedExactCodes.add(fallback);
  return fallback;
}

/**
 * Pure deterministic scope readiness & daily yield audit (runs instantly in browser during config
 * AND on server before/after live URL probes and AI review).
 * Dynamically benchmarks against the scope's configured dailyEmailTarget (not restricted to 50).
 */
export function evaluateScopeQualityDeterministic(
  input: ScopeQualityEvaluationInput,
): ScopeQualityAuditReport {
  const name = String(input.name || '').trim();
  const description = String(input.description || '').trim();
  const targetDomain = String(input.targetDomain || '').trim();
  const evaluatorPromptContext = String(input.evaluatorPromptContext || '').trim();
  const status: ScopeStatus = input.status || 'active';
  const dailyEmailTarget = clampDailyEmailTarget(input.dailyEmailTarget);
  const targetAudiences = Array.isArray(input.targetAudiences)
    ? input.targetAudiences.map((a) => String(a || '').trim()).filter(Boolean)
    : [];
  const maxLeadsPerRun = Math.min(500, Math.max(1, Number(input.maxLeadsPerRun) || 100));
  const concurrency = Math.min(5, Math.max(1, Number(input.concurrency) || 5));
  const autoEnrich = input.autoEnrichTier1And2 ?? true;
  const searchGrounding = input.enableSearchGrounding ?? true;

  const activeBuiltins = (input.enabledSources || []).filter((id) =>
    ALL_BUILTIN_SOURCE_IDS.includes(id),
  );
  const activeCustomSources = (input.customSources || []).filter((c) => c.enabled);
  const validCustomUrlSources = activeCustomSources.filter(
    (c) => c.accessPattern !== 'MANUAL_LIST' && isValidHttpUrl(c.endpointUrl),
  );
  const invalidCustomUrlSources = activeCustomSources.filter(
    (c) => c.accessPattern !== 'MANUAL_LIST' && !isValidHttpUrl(c.endpointUrl),
  );
  const manualListSources = activeCustomSources.filter(
    (c) => c.accessPattern === 'MANUAL_LIST' && String(c.manualListText || '').trim().length > 0,
  );

  const activeRules = (input.rules || []).filter((r) => r.enabled);
  const icpRules = activeRules.filter((r) => r.category === 'ICP');
  const gateRules = activeRules.filter((r) => r.category === 'GATE');
  const exclusionRules = activeRules.filter((r) => r.category === 'EXCLUSION');
  const signalRules = activeRules.filter((r) => r.category === 'SIGNAL');

  const sourceProbes = input.sourceProbes || [];
  const checks: ScopeQualityCheckItem[] = [];
  const strengths: string[] = [];
  const recommendedFixes: string[] = [];
  const autoFixPatch: ScopeQualityAutoFixPatch = {};

  let score = 0;

  // 1. Target Audience Brief, Categories & Verticals (25 pts)
  const briefLen = description.length;
  const hasSpecificVerticals = targetDomain.length >= 6;
  const hasEvaluatorGuidance = evaluatorPromptContext.length >= 30;
  const hasAudienceCategories = targetAudiences.length > 0;
  const combinedBrief = `${name} ${description} ${targetDomain} ${evaluatorPromptContext} ${targetAudiences.join(' ')}`.toLowerCase();
  const hasGeoOrSegmentHint =
    /\b(india|us|usa|uk|eu|europe|apac|global|singapore|dubai|enterprise|mid-market|startup|b2b|b2c|business|businesses|individual|individuals|fmcg|saas|bfsi|healthcare|pharma|retail|d2c|research|agency|agencies|consulting|cmo|vp|director|founder|cxo|investor|ngo|academic)\b/.test(
      combinedBrief,
    );

  if (name.length >= 3 && briefLen >= 50 && hasSpecificVerticals && hasGeoOrSegmentHint) {
    const audiencePoints = hasEvaluatorGuidance && hasAudienceCategories ? 25 : hasEvaluatorGuidance || hasAudienceCategories ? 23 : 20;
    score += audiencePoints;
    const audienceSummary = hasAudienceCategories
      ? `Target audiences (${targetAudiences.slice(0, 3).join(', ')}${targetAudiences.length > 3 ? ` +${targetAudiences.length - 3}` : ''}), verticals, and AI brief are clearly defined.`
      : 'Strong audience brief and target verticals configured. Select Target Audience categories (Businesses, Individuals, etc.) for sharper targeting.';
    checks.push({
      id: 'audience_brief',
      label: 'Target Audience & Brief',
      status: hasAudienceCategories ? 'pass' : 'warn',
      summary: audienceSummary,
      recommendation: hasAudienceCategories
        ? undefined
        : 'Select one or more Target Audience categories (e.g., Businesses, Individuals, Decision-Makers) in Scope Details.',
    });
    if (!hasAudienceCategories) {
      recommendedFixes.push('Select at least one Target Audience category so discovery and enrichment prioritize the right contact profiles.');
    }
    strengths.push(
      hasAudienceCategories
        ? `Clear audience targeting (${targetAudiences.slice(0, 2).join(', ')}) for "${targetDomain}".`
        : `Clear target audience definition for "${targetDomain}".`,
    );
  } else if (name.length >= 3 && (briefLen >= 20 || hasSpecificVerticals)) {
    score += hasAudienceCategories ? 16 : 13;
    const rec =
      !hasAudienceCategories
        ? 'Select Target Audience categories (Businesses, Individuals, or custom categories) and expand the brief with geography and buyer profile.'
        : briefLen < 50
          ? 'Expand the scope description with buyer roles, industries, company size, and geography so daily search finds more relevant leads.'
          : 'Add specific industries and criteria to Target Verticals and AI Evaluator Context.';
    checks.push({
      id: 'audience_brief',
      label: 'Target Audience & Brief',
      status: 'warn',
      summary: 'Audience brief is somewhat short or generic for daily precision discovery.',
      recommendation: rec,
    });
    recommendedFixes.push(rec);
  } else {
    score += 4;
    const rec =
      'Write a clear 2–3 sentence scope prompt specifying your target audiences, industries, and geography.';
    checks.push({
      id: 'audience_brief',
      label: 'Target Audience & Brief',
      status: 'fail',
      summary: 'Scope name, description, or target verticals are incomplete.',
      recommendation: rec,
    });
    recommendedFixes.push(rec);
  }

  // 2. Discovery Sources & Daily Freshness Channels (25 pts)
  const totalWebChannels =
    activeBuiltins.length + validCustomUrlSources.length + (searchGrounding ? 2 : 0);
  const unreachableProbes = sourceProbes.filter((p) => p.status === 'unreachable');
  const groundedFallbackProbes = sourceProbes.filter((p) => p.status === 'grounded_fallback');

  if (
    totalWebChannels >= 3 &&
    invalidCustomUrlSources.length === 0 &&
    unreachableProbes.length === 0
  ) {
    score += 25;
    const fallbackNote =
      groundedFallbackProbes.length > 0
        ? ` (${groundedFallbackProbes.length} protected directory URL${groundedFallbackProbes.length > 1 ? 's' : ''} automatically covered via AI Web Search Grounding)`
        : '';
    checks.push({
      id: 'discovery_sources',
      label: 'Discovery Sources & Grounding',
      status: 'pass',
      summary: `${activeBuiltins.length} built-in director${activeBuiltins.length === 1 ? 'y' : 'ies'}, ${validCustomUrlSources.length} working custom URL${validCustomUrlSources.length === 1 ? '' : 's'}, and ${searchGrounding ? 'AI Web Search Grounding ON' : 'direct crawlers only'}${fallbackNote}.`,
    });
    strengths.push(
      searchGrounding
        ? 'Multi-channel discovery with AI Web Search Grounding enabled for continuous daily net-new leads.'
        : 'Multiple active working directory sources configured.',
    );
  } else if (totalWebChannels >= 1 || manualListSources.length > 0) {
    score += 14;
    const issues: string[] = [];
    if (!searchGrounding) {
      issues.push('Enable Search Grounding so daily runs continuously discover net-new prospects beyond static pages.');
      autoFixPatch.enableSearchGrounding = true;
    }
    if (invalidCustomUrlSources.length > 0) {
      issues.push(
        `Fix or remove ${invalidCustomUrlSources.length} invalid source URL${invalidCustomUrlSources.length > 1 ? 's' : ''}.`,
      );
    }
    if (unreachableProbes.length > 0) {
      issues.push(
        `Remove or replace ${unreachableProbes.length} non-working source URL${unreachableProbes.length > 1 ? 's' : ''} (${unreachableProbes.map((p) => p.name).join(', ')}).`,
      );
    }
    if (activeBuiltins.length === 0 && validCustomUrlSources.length < 2) {
      issues.push('Add 2–4 verified working industry directory or association URLs for broader daily coverage.');
    }
    const rec = issues[0] || 'Enable Search Grounding and add 2+ working public directory URLs.';
    checks.push({
      id: 'discovery_sources',
      label: 'Discovery Sources & Grounding',
      status: 'warn',
      summary:
        manualListSources.length > 0 && totalWebChannels === 0
          ? 'Only a static manual list is configured (will not find fresh daily leads).'
          : 'Limited discovery channel diversity or a source URL needs attention.',
      recommendation: rec,
    });
    recommendedFixes.push(...issues);
  } else {
    score += 0;
    autoFixPatch.enableSearchGrounding = true;
    const rec =
      'Enable Search Grounding and attach at least 2 working directory URLs or built-in sources so the pipeline can discover leads.';
    checks.push({
      id: 'discovery_sources',
      label: 'Discovery Sources & Grounding',
      status: 'fail',
      summary: 'No active discovery channels or search grounding configured.',
      recommendation: rec,
    });
    recommendedFixes.push(rec);
  }

  // 3. Qualification Gates & Rules Balance (20 pts)
  const hasCoreRuleMix = icpRules.length >= 1 && gateRules.length >= 1;
  const tooManyHardGates = gateRules.length > 7;
  if (hasCoreRuleMix && !tooManyHardGates && (exclusionRules.length >= 1 || signalRules.length >= 1)) {
    score += 20;
    checks.push({
      id: 'gates_balance',
      label: 'Qualification Gates & Exclusions',
      status: 'pass',
      summary: `${icpRules.length} ICP, ${gateRules.length} hard gate${gateRules.length === 1 ? '' : 's'}, ${exclusionRules.length} exclusion${exclusionRules.length === 1 ? '' : 's'}, and ${signalRules.length} signal${signalRules.length === 1 ? '' : 's'} active.`,
    });
    strengths.push('Well-balanced qualification gates filter noise without choking daily volume.');
  } else if (tooManyHardGates) {
    score += 11;
    const rec = `You have ${gateRules.length} active hard gates — keep 3–5 core gates and move secondary criteria into Signals so qualified volume meets your ${dailyEmailTarget}+ emails/day target.`;
    checks.push({
      id: 'gates_balance',
      label: 'Qualification Gates & Exclusions',
      status: 'warn',
      summary: `${gateRules.length} hard gates may over-reject valid prospects and reduce daily email yield.`,
      recommendation: rec,
    });
    recommendedFixes.push(rec);
  } else if (activeRules.length > 0) {
    score += 12;
    const rec =
      icpRules.length === 0
        ? 'Add at least 1 Target Segment (ICP) rule so AI categorizes prospects accurately.'
        : 'Add 2–4 Hard Gates and 1–2 Exclusions to filter out poor-fit prospects before enrichment.';
    checks.push({
      id: 'gates_balance',
      label: 'Qualification Gates & Exclusions',
      status: 'warn',
      summary: `Only ${activeRules.length} active rule(s) configured (${icpRules.length} ICP, ${gateRules.length} Gates).`,
      recommendation: rec,
    });
    recommendedFixes.push(rec);
  } else {
    score += 5;
    const rec =
      'Click "Suggest Sources & Gates" to auto-generate ICP segments, hard gates, exclusions, and signals from your scope description.';
    checks.push({
      id: 'gates_balance',
      label: 'Qualification Gates & Exclusions',
      status: 'warn',
      summary: 'No custom qualification gates configured yet.',
      recommendation: rec,
    });
    recommendedFixes.push(rec);
  }

  // 4. Daily Email Yield Forecast (vs. Scope's Configured dailyEmailTarget) (30 pts)
  const channelCoverageFactor =
    totalWebChannels >= 3
      ? 1.0
      : totalWebChannels >= 1
        ? searchGrounding
          ? 0.85
          : 0.55
        : manualListSources.length > 0
          ? 0.25
          : 0;

  const briefPrecisionFactor = briefLen >= 50 && hasSpecificVerticals ? 1.0 : briefLen >= 20 ? 0.88 : 0.7;
  const gatePassRate =
    gateRules.length === 0
      ? 0.65
      : gateRules.length <= 4
        ? 0.62
        : gateRules.length <= 6
          ? 0.52
          : 0.36;

  // Higher contact density when targeting Individuals/Decision-Makers alongside Businesses
  const targetsIndividuals = targetAudiences.some((a) =>
    /individual|founder|cxo|leader|buyer|manager|consultant|freelancer/i.test(a),
  );
  const emailsPerQualifiedLead = autoEnrich
    ? searchGrounding
      ? targetsIndividuals
        ? 1.3
        : 1.15
      : 0.85
    : 0.35;

  const estimatedDailyLeads =
    status !== 'active' ? 0 : Math.round(maxLeadsPerRun * channelCoverageFactor);
  const estimatedDailyQualified = Math.round(
    estimatedDailyLeads * gatePassRate * briefPrecisionFactor,
  );
  const estimatedDailyEmails = Math.round(estimatedDailyQualified * emailsPerQualifiedLead);
  const meetsDailyEmailTarget =
    status === 'active' && estimatedDailyEmails >= dailyEmailTarget;

  if (status !== 'active') {
    score += 0;
    autoFixPatch.status = 'active';
    const rec = `Set Scope Status to Active (currently "${status}") to run daily lead discovery.`;
    checks.push({
      id: 'daily_email_capacity',
      label: `Daily Yield vs. ${dailyEmailTarget}+ Emails/Day Goal`,
      status: 'fail',
      summary: `Scope is currently ${status}; daily discovery will yield 0 email IDs until activated.`,
      recommendation: rec,
    });
    recommendedFixes.push(rec);
  } else if (meetsDailyEmailTarget && autoEnrich && searchGrounding) {
    score += 30;
    checks.push({
      id: 'daily_email_capacity',
      label: `Daily Yield vs. ${dailyEmailTarget}+ Emails/Day Goal`,
      status: 'pass',
      summary: `Projected ~${estimatedDailyEmails} email IDs/day from ~${estimatedDailyQualified} qualified leads (${maxLeadsPerRun} leads/run, Auto-Enrich & Search Grounding ON).`,
    });
    strengths.push(
      `Configured to meet your scope goal of ${dailyEmailTarget}+ daily email contacts (~${estimatedDailyEmails} projected/day).`,
    );
  } else {
    if (!autoEnrich) autoFixPatch.autoEnrichTier1And2 = true;
    if (!searchGrounding) autoFixPatch.enableSearchGrounding = true;
    if (concurrency < 4) autoFixPatch.concurrency = 5;

    const postFixChannelFactor = totalWebChannels >= 3 ? 0.95 : 0.85;
    const effectiveRate = Math.max(
      0.32,
      gatePassRate *
        (targetsIndividuals ? 1.2 : 1.05) *
        Math.min(0.9, briefPrecisionFactor) *
        postFixChannelFactor,
    );
    const rawNeededBatch = Math.ceil(dailyEmailTarget / effectiveRate) + 10;
    const neededBatch = Math.min(500, Math.max(25, Math.ceil(rawNeededBatch / 10) * 10));
    if (maxLeadsPerRun < neededBatch) {
      autoFixPatch.maxLeadsPerRun = neededBatch;
    }

    const yieldIssues: string[] = [];
    if (!autoEnrich) {
      yieldIssues.push(
        'Enable "Auto-Enrich Qualified Leads" so contact emails, leadership, and company details are collected automatically.',
      );
    }
    if (!searchGrounding) {
      yieldIssues.push(
        'Enable "Search Grounding" to uncover net-new daily target leads and additional verified email contacts.',
      );
    }
    if (maxLeadsPerRun < neededBatch) {
      yieldIssues.push(
        `Increase Leads / Run from ${maxLeadsPerRun} to at least ${neededBatch} so qualified leads yield ${dailyEmailTarget}+ email contacts daily.`,
      );
    }
    if (rawNeededBatch > 500) {
      const runsPerDay = Math.ceil(rawNeededBatch / 500);
      yieldIssues.push(
        `To reach ${dailyEmailTarget}+ email contacts/day, schedule ~${runsPerDay} batch runs per day at 500 leads/run.`,
      );
    }

    const attainmentRatio = dailyEmailTarget > 0 ? estimatedDailyEmails / dailyEmailTarget : 0;
    const isSevereShortfall = attainmentRatio < 0.6 || !autoEnrich;
    score += isSevereShortfall ? 8 : 18;
    const rec =
      yieldIssues[0] ||
      `Raise Leads / Run to ${neededBatch} with Auto-Enrich & Search Grounding enabled to reach ${dailyEmailTarget}+ email contacts/day.`;

    checks.push({
      id: 'daily_email_capacity',
      label: `Daily Yield vs. ${dailyEmailTarget}+ Emails/Day Goal`,
      status: isSevereShortfall ? 'fail' : 'warn',
      summary: `Projected ~${estimatedDailyEmails} email IDs/day (scope goal: ${dailyEmailTarget}+/day) at ${maxLeadsPerRun} leads/run.`,
      recommendation: rec,
    });
    recommendedFixes.push(...yieldIssues);
  }

  // Clamp score 0..100
  const finalScore = Math.min(100, Math.max(0, Math.round(score)));
  const hasAnyFail = checks.some((c) => c.status === 'fail');
  const attainmentRatio = dailyEmailTarget > 0 ? estimatedDailyEmails / dailyEmailTarget : 0;

  let verdict: ScopeDailyVerdict;
  let verdictLabel: string;
  let verdictSummary: string;

  if (!hasAnyFail && finalScore >= 75 && meetsDailyEmailTarget) {
    verdict = 'EFFECTIVE_DAILY';
    verdictLabel = 'Effective for Daily Target Audience Search';
    verdictSummary = `This scope is ready for daily execution: projected ~${estimatedDailyLeads} net-new target leads, ~${estimatedDailyQualified} qualified leads, and ~${estimatedDailyEmails} email contacts/day (meets your scope target of ${dailyEmailTarget}+ emails/day).`;
  } else if (status === 'active' && finalScore >= 50 && attainmentRatio >= 0.6) {
    verdict = 'NEEDS_TUNING';
    verdictLabel = `Partially Effective — Tune for ${dailyEmailTarget}+ Emails/Day`;
    verdictSummary = `This scope will find target leads daily (~${estimatedDailyEmails} projected email contacts/day), but tuning batch volume, sources, or enrichment is recommended to reliably hit your ${dailyEmailTarget}+/day goal.`;
  } else {
    verdict = 'INEFFECTIVE';
    verdictLabel = 'Not Yet Effective for Daily Search';
    verdictSummary = `Current settings are projected to produce ~${estimatedDailyEmails} email contacts/day (below your scope goal of ${dailyEmailTarget}+/day). Apply the recommended fixes below before running daily campaigns.`;
  }

  const uniqueFixes = Array.from(new Set(recommendedFixes)).slice(0, 6);

  return {
    score: finalScore,
    verdict,
    verdictLabel,
    verdictSummary,
    dailyEmailTarget,
    estimatedDailyLeads,
    estimatedDailyQualified,
    estimatedDailyEmails,
    meetsDailyEmailTarget,
    checks,
    sourceProbes,
    strengths: strengths.slice(0, 4),
    recommendedFixes: uniqueFixes,
    autoFixPatch,
    isLiveAudit: false,
    auditedAt: new Date().toISOString(),
  };
}
