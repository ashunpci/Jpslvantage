export type ScopeTemplateKey =
  | 'jpsl_crossborder'
  | 'b2b_saas_partners'
  | 'vendor_compliance'
  | 'custom';

export type ScopeStatus = 'active' | 'paused' | 'archived';

export type AiEvaluationMode = 'lite_hybrid' | 'lite_full' | 'hydrogen_deep';

export type FallbackProvider = 'gemini' | 'claude';

export type PipelineStatus = 'DISCOVERED' | 'CRAWLED' | 'AUDITED' | 'ENRICHED' | 'FAILED';

export type QualificationTier =
  | 'PENDING'
  | 'TIER_1_CLEAN'
  | 'TIER_2_OVERCAP'
  | 'TIER_3_REVIEW'
  | 'TIER_4_FAIL';

export type GateRuleCategory = 'ICP' | 'GATE' | 'EXCLUSION' | 'SIGNAL';

export type AccessPattern =
  | 'JSON_API'
  | 'SSR_HTML'
  | 'BROWSER_SPA_GROUNDED'
  | 'XML_SITEMAP'
  | 'MANUAL_LIST';

export type CustomAccessPattern = 'JSON_API' | 'SSR_HTML' | 'XML_SITEMAP' | 'MANUAL_LIST';

export type EmailConfidence = 'verified' | 'unverified' | 'accept_all' | 'no_match' | 'no_mx';

export type RunTriggerMode =
  | 'daily_batch'
  | 'source_harvest'
  | 'manual_domains'
  | 'single_reenrich'
  | 'stage_run'
  | 'uploaded_stage2';

export type PipelineStageMode =
  | 'full_pipeline'
  | 'stage_1_discover'
  | 'stage_2_crawl'
  | 'stage_3_audit'
  | 'stage_4_enrich'
  | 'from_stage_2_to_4'
  | 'from_stage_3_to_4';

export type RunStatus = 'running' | 'completed' | 'failed' | 'aborted';

export type AuditSheetCategory =
  | 'runOverview'
  | 'leadMaster'
  | 'discoverySources'
  | 'crawlEvidence'
  | 'gateAudit'
  | 'leadEnrichment'
  | 'leadContacts';

export type AuditOutcome = 'WORKED' | 'FAILED' | 'SKIPPED';

export type NavTab =
  | 'home'
  | 'create-scope'
  | 'scopes'
  | 'scope-detail'
  | 'console'
  | 'audit-trail'
  | 'leads'
  | 'gate-exceptions'
  | 'contacts'
  | 'sources'
  | 'mcp-connectors'
  | 'ai-settings'
  | 'rules'
  | 'admin-access'
  | 'tech-logs';

export type AccessGrantRole = 'viewer' | 'operator' | 'admin';

export type AccessRightLevel = 'full' | 'read_only';

export type UserType = 'business' | 'tech' | 'super_admin';

export interface AccessGrantRecord {
  grantId: string;
  email: string;
  displayName: string;
  role: AccessGrantRole;
  userType?: UserType;
  allowedUserTypes?: UserType[];
  isActive: boolean;
  allScopes: boolean;
  allowedScopeIds: string[];
  canView: boolean;
  canRun: boolean;
  canDownload: boolean;
  grantedByEmail: string;
  grantedByUid: string;
  notes: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface EffectivePermissions {
  loading: boolean;
  hasAccess: boolean;
  isAdmin: boolean;
  isSuperAdmin: boolean;
  isScopeAdmin: boolean;
  adminScopeIds: string[];
  isBootstrapAdmin: boolean;
  userType: UserType;
  baseUserType: UserType;
  availableUserTypes: UserType[];
  canEditCode: boolean;
  allScopes: boolean;
  allowedScopeIds: string[];
  canView: boolean;
  canRun: boolean;
  canDownload: boolean;
  canCreateScope: boolean;
  roleLabel: string;
  grant: AccessGrantRecord | null;
}

export interface ModelPolicyConfig {
  defaultSystemModel: string;
  fallbackEnabled: boolean;
  fallbackProvider: FallbackProvider;
  fallbackModel: string;
}

export interface ModelExecutionMeta {
  usedFallback: boolean;
  primaryModel: string;
  activeProvider: 'gemini' | 'claude' | 'deterministic';
  activeModel: string;
  triggerReason: string;
  keyStatusNotice: string;
  transparencySummary: string;
}

export type PipelinePhaseKey =
  | 'stage_0_discovery'
  | 'stage_1_crawl'
  | 'stage_2_gates'
  | 'stage_3_people'
  | 'stage_4_email'
  | 'stage_5_verify';

export type PipelinePhaseSourceStatus =
  | 'active'
  | 'fallback'
  | 'optional'
  | 'disabled_policy';

export interface PipelinePhaseSourceDefinition {
  id: string;
  phase: PipelinePhaseKey;
  name: string;
  endpointOrUrl: string;
  purpose: string;
  gateMapping: string;
  status: PipelinePhaseSourceStatus;
  statusLabel: string;
  note?: string;
}

export interface DiscoverySourceDefinition {
  id: string;
  name: string;
  category: string;
  accessPattern: 'JSON_API' | 'SSR_HTML' | 'BROWSER_SPA_GROUNDED';
  description: string;
  endpointUrl: string;
  region: string;
  defaultEnabledForTemplates: ScopeTemplateKey[];
}

export interface HarvestScopeRecord {
  scopeId: string;
  ownerId: string;
  name: string;
  description: string;
  targetDomain: string;
  entityLabel: string;
  templateKey: ScopeTemplateKey;
  status: ScopeStatus;
  defaultPurposeCode: string;
  evaluatorPromptContext: string;
  enabledSources: string[];
  aiMode: AiEvaluationMode;
  maxLeadsPerRun: number;
  concurrency: number;
  autoEnrichTier1And2: boolean;
  enableSearchGrounding: boolean;
  dailyEmailTarget?: number;
  targetAudiences?: string[];
  competitors?: string[];
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface GateRuleRecord {
  ruleId: string;
  ownerId: string;
  scopeId: string;
  category: GateRuleCategory;
  code: string;
  name: string;
  description: string;
  purposeCode: string;
  billingModel: string;
  sortOrder: number;
  enabled: boolean;
  isBuiltIn: boolean;
  isDeleted: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface CustomSourceRecord {
  sourceId: string;
  ownerId: string;
  scopeId: string;
  name: string;
  accessPattern: CustomAccessPattern;
  endpointUrl: string;
  enabled: boolean;
  jsonArrayPath: string;
  jsonWebsiteField: string;
  jsonNameField: string;
  jsonCityField: string;
  cssLinkSelector: string;
  manualListText: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface DailyConfigRecord {
  configId: string;
  ownerId: string;
  activeScopeId: string;
  aiMode: AiEvaluationMode;
  defaultSystemModel: string;
  fallbackEnabled: boolean;
  fallbackProvider: FallbackProvider;
  fallbackModel: string;
  defaultMaxLeadsPerSource: number;
  defaultConcurrency: number;
  enableSearchGrounding: boolean;
  autoEnrichTier1And2: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface LeadMasterRecord {
  leadId: string;
  ownerId: string;
  scopeId: string;
  lastRunId: string;
  domain: string;
  companyName: string;
  city: string;
  country: string;
  pipelineStatus: PipelineStatus;
  qualificationTier: QualificationTier;
  icpSegment: string;
  isExcluded: boolean;
  isQualified: boolean;
  triggeredExclusions: string[];
  matchedSignalsCount: number;
  discoverySourceCount: number;
  crawlPagesCount: number;
  contactsCount: number;
  mxValid: boolean;
  estimatedTicketUsd: number;
  estimatedHeadcount: number;
  annualSavingsUsd: number;
  annualSavingsInr: number;
  purposeCode: string;
  legalName: string;
  cin: string;
  entityType?: McaEntityType | string;
  llpin?: string;
  gstin?: string;
  pan?: string;
  companyStatus?: string;
  mcaConfidence?: McaConfidence | string;
  statusFlagged?: boolean;
  primaryEmail?: string;
  primaryPhone?: string;
  annualTurnover?: string;
  forumSourcesCount?: number;
  summary: string;
  usedFallback: boolean;
  activeProvider: string;
  activeModel: string;
  modelNotice: string;
  lifecycleStage?: LeadLifecycleStage;
  lifecycleNotes?: string;
  crmExternalUrl?: string;
  lastMcpSyncAt?: string;
  mcpEnrichedCount?: number;
  competitorTags?: string[];
  competitorEvidence?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface LeadDiscoverySourceRecord {
  sourceRecordId: string;
  ownerId: string;
  leadId: string;
  sourceId: string;
  sourceName: string;
  sourceCategory: string;
  sourceUrl: string;
  rawCardPayload: string;
  discoveredAt?: unknown;
  createdAt?: unknown;
}

export interface CrawledPageData {
  url: string;
  subpath: string;
  httpStatus: number;
  sha256Hash: string;
  pageTitle: string;
  extractedTextClean: string;
  emails: string[];
  phones: string[];
  currencies: string[];
  techStack: string[];
  legalMentions: string[];
}

export interface CrawlEvidenceRecord extends CrawledPageData {
  evidenceId: string;
  ownerId: string;
  leadId: string;
  createdAt?: unknown;
}

export interface GateAuditRecord {
  auditId: string;
  ownerId: string;
  leadId: string;
  scopeId: string;
  runId: string;
  qualificationTier: Exclude<QualificationTier, 'PENDING'>;
  icpSegment: string;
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
  citations: string[];
  rationale: string;
  evaluationLayer: 'deterministic_prescreen' | 'ai_structured_audit';
  estimatedTicketUsd: number;
  estimatedHeadcount: number;
  usedFallback: boolean;
  primaryModel: string;
  activeProvider: string;
  activeModel: string;
  modelNotice: string;
  createdAt?: unknown;
}

export type McaEntityType =
  | 'Pvt Ltd'
  | 'Ltd'
  | 'LLP'
  | 'OPC'
  | 'Proprietorship/Unregistered'
  | 'Unknown';

export type McaConfidence = 'HIGH' | 'MEDIUM' | 'LOW';

export interface McaDirectorRecord {
  name: string;
  din: string;
  designation: string;
}

export interface McaCandidateRecord {
  legal_name: string;
  cin: string;
  reason: string;
}

export interface McaStrictReport {
  lead_name: string;
  website: string;
  legal_name: string;
  entity_type: McaEntityType;
  cin: string;
  llpin: string;
  gstin: string;
  pan: string;
  company_status: string;
  incorporation_date: string;
  roc: string;
  company_class: string;
  authorised_capital_inr: number | null;
  paid_up_capital_inr: number | null;
  registered_address: string;
  state: string;
  nic_code: string;
  industry: string;
  mca_email: string;
  directors: McaDirectorRecord[];
  confidence: McaConfidence;
  candidates: McaCandidateRecord[];
  sources: {
    legal_name: string;
    cin: string;
  };
  notes: string;
}

export interface LeadEnrichmentRecord {
  enrichmentId: string;
  ownerId: string;
  leadId: string;
  legalName: string;
  cin: string;
  entityType?: McaEntityType | string;
  llpin?: string;
  gstin?: string;
  pan?: string;
  rocState: string;
  incorporationDate: string;
  paidUpCapital: string;
  companyStatus: string;
  companyClass?: string;
  authorisedCapitalInr?: number | null;
  paidUpCapitalInr?: number | null;
  registeredAddress?: string;
  state?: string;
  nicCode?: string;
  industry?: string;
  mcaEmail?: string;
  mcaConfidence?: McaConfidence | string;
  statusFlagged?: boolean;
  legalNameSourceUrl?: string;
  cinSourceUrl?: string;
  mcaNotes?: string;
  mcaReportJson?: string;
  annualTurnover?: string;
  turnoverSource?: string;
  companyEmails?: string[];
  companyPhones?: string[];
  forumSources?: string[];
  purposeCode: string;
  invoiceCountPerMonth: number;
  avgInvoiceUsd: number;
  monthlyVolumeUsd: number;
  legacyBankMonthlyCostUsd: number;
  jpslMonthlyCostUsd: number;
  annualSavingsUsd: number;
  annualSavingsInr: number;
  pitchSummary: string;
  sourceUrls: string[];
  usedFallback: boolean;
  activeModel: string;
  createdAt?: unknown;
}

export interface LeadContactRecord {
  contactId: string;
  ownerId: string;
  leadId: string;
  scopeId: string;
  runId: string;
  companyName: string;
  domain: string;
  fullName: string;
  rawTitle: string;
  normalizedRole: string;
  din: string;
  email: string;
  phone?: string;
  emailConfidence: EmailConfidence;
  mxValid: boolean;
  linkedinUrl: string;
  sourceNote: string;
  createdAt?: unknown;
}

export interface PipelineRunRecord {
  runId: string;
  ownerId: string;
  scopeId: string;
  scopeName: string;
  triggerMode: RunTriggerMode;
  status: RunStatus;
  aiMode: AiEvaluationMode;
  discoveredCount: number;
  dedupedCount: number;
  crawledCount: number;
  tier1Count: number;
  tier2Count: number;
  tier3Count: number;
  tier4Count: number;
  enrichedCount: number;
  contactsFoundCount: number;
  failedCount: number;
  primaryModel: string;
  usedFallback: boolean;
  fallbackCount: number;
  fallbackProvider: string;
  fallbackModel: string;
  modelNotice: string;
  stageMode?: PipelineStageMode;
  currentPhase?: string;
  checkpointTotal?: number;
  checkpointCompleted?: number;
  pendingLeadIds?: string[];
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface RunAuditEntryRecord {
  entryId: string;
  ownerId: string;
  runId: string;
  scopeId: string;
  sheetCategory: AuditSheetCategory;
  outcome: AuditOutcome;
  phase: string;
  leadId: string;
  domain: string;
  companyName: string;
  badge: string;
  summary: string;
  errorReason: string;
  metricsText: string;
  usedFallback: boolean;
  activeModel: string;
  createdAt?: unknown;
}

export interface DiscoveredCandidate {
  leadId: string;
  domain: string;
  companyName: string;
  city: string;
  country: string;
  sourceId: string;
  sourceName: string;
  sourceCategory: string;
  sourceUrl: string;
  rawCardPayload: string;
  email?: string;
  phone?: string;
  linkedinUrl?: string;
  contactName?: string;
  contactTitle?: string;
  competitorTags?: string[];
  competitorEvidence?: string;
}

export interface DiscoverySourceStat {
  sourceId: string;
  sourceName: string;
  accessPattern: string;
  outcome: 'WORKED' | 'FAILED';
  discoveredCount: number;
  errorReason: string;
  modelMeta?: ModelExecutionMeta;
}

export interface CrawlResultPayload {
  domain: string;
  mxValid: boolean;
  mxHosts: string[];
  pages: CrawledPageData[];
  supplementUsed?: boolean;
  modelMeta?: ModelExecutionMeta;
}

export interface EvaluatedGateAudit {
  qualificationTier: Exclude<QualificationTier, 'PENDING'>;
  icpSegment: string;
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
  citations: string[];
  rationale: string;
  evaluationLayer: 'deterministic_prescreen' | 'ai_structured_audit';
  estimatedTicketUsd: number;
  estimatedHeadcount: number;
  competitorTags?: string[];
  competitorEvidence?: string;
  modelMeta: ModelExecutionMeta;
}

export interface EnrichmentContactDraft {
  fullName: string;
  rawTitle: string;
  normalizedRole: string;
  din: string;
  email: string;
  phone: string;
  emailConfidence: EmailConfidence;
  mxValid: boolean;
  linkedinUrl: string;
  sourceNote: string;
}

export interface EnrichmentBundle {
  legalName: string;
  cin: string;
  entityType: McaEntityType;
  llpin: string;
  gstin: string;
  pan: string;
  rocState: string;
  incorporationDate: string;
  paidUpCapital: string;
  companyStatus: string;
  companyClass: string;
  authorisedCapitalInr: number | null;
  paidUpCapitalInr: number | null;
  registeredAddress: string;
  state: string;
  nicCode: string;
  industry: string;
  mcaEmail: string;
  mcaConfidence: McaConfidence;
  statusFlagged: boolean;
  legalNameSourceUrl: string;
  cinSourceUrl: string;
  mcaNotes: string;
  mcaReport: McaStrictReport;
  annualTurnover: string;
  turnoverSource: string;
  companyEmails: string[];
  companyPhones: string[];
  forumSources: string[];
  purposeCode: string;
  invoiceCountPerMonth: number;
  avgInvoiceUsd: number;
  monthlyVolumeUsd: number;
  legacyBankMonthlyCostUsd: number;
  jpslMonthlyCostUsd: number;
  annualSavingsUsd: number;
  annualSavingsInr: number;
  pitchSummary: string;
  sourceUrls: string[];
  contacts: EnrichmentContactDraft[];
  modelMeta: ModelExecutionMeta;
}

export interface AiHealthStatus {
  keyConfigured: boolean;
  defaultSystemModel: string;
  liteModelAvailable: boolean;
  hydrogenAvailable: boolean;
  searchGroundingAvailable: boolean;
  recommendedMode: AiEvaluationMode;
  latencyMs: number;
  checkedAt: string;
  cached: boolean;
  message: string;
  enrichmentIntegrations?: {
    tinyfish: boolean;
    getleads: boolean;
    hunter: boolean;
  };
  enrichmentServerSecrets?: {
    tinyfish: boolean;
    getleads: boolean;
    hunter: boolean;
  };
}

export interface UrlFilterState {
  tab: NavTab;
  scopeId: string;
  runId: string;
  status: string;
  outcome: string;
  tier: string;
  icp: string;
  modelState: 'all' | 'primary' | 'fallback';
  dateFrom: string;
  dateTo: string;
  q: string;
  sheet: AuditSheetCategory;
}

export interface AiScopeSuggestionBuiltinSource {
  sourceId: string;
  reason: string;
}

export interface AiScopeSuggestionCustomSource {
  name: string;
  endpointUrl: string;
  accessPattern: CustomAccessPattern;
  reason: string;
  verifiedHttpStatus?: number;
  verifiedNote?: string;
}

export interface AiScopeSuggestionRule {
  category: GateRuleCategory;
  code: string;
  name: string;
  description: string;
  purposeCode: string;
  billingModel: string;
  enabled: boolean;
  reason: string;
}

export interface AiScopeSuggestionMcpConnector {
  catalogId: string;
  name: string;
  provider: string;
  description: string;
  endpointUrl: string;
  docsUrl: string;
  transport: McpTransportType;
  authType: McpAuthType;
  authHeaderName: string;
  perspective: McpPerspective;
  category: string;
  lifecycleStages: LeadLifecycleStage[];
  growthOutcomes: string[];
  defaultToolName: string;
  autoRunOnEnrich: boolean;
  reason: string;
  isCustom?: boolean;
}

export interface AiScopeBlueprint {
  name: string;
  description: string;
  targetDomain: string;
  entityLabel: string;
  defaultPurposeCode: string;
  evaluatorPromptContext: string;
  aiMode: AiEvaluationMode;
  maxLeadsPerRun: number;
  concurrency: number;
  autoEnrichTier1And2: boolean;
  enableSearchGrounding: boolean;
  dailyEmailTarget: number;
  targetAudiences: string[];
  recommendedBuiltinSources: AiScopeSuggestionBuiltinSource[];
  suggestedSourceUrls: AiScopeSuggestionCustomSource[];
  suggestedRules: AiScopeSuggestionRule[];
  suggestedMcpConnectors?: AiScopeSuggestionMcpConnector[];
  summaryRationale: string;
  droppedBrokenUrlsCount?: number;
  modelMeta: ModelExecutionMeta;
}

export interface DiscoveryScopeContext {
  scopeId?: string;
  scopeName?: string;
  description?: string;
  targetDomain?: string;
  entityLabel?: string;
  templateKey?: ScopeTemplateKey;
  evaluatorPromptContext?: string;
  enableSearchGrounding?: boolean;
  dailyEmailTarget?: number;
  targetAudiences?: string[];
  competitors?: string[];
  icpSummaries?: string[];
  exclusionSummaries?: string[];
}

export type ScopeQualityCheckStatus = 'pass' | 'warn' | 'fail';

export type ScopeDailyVerdict = 'EFFECTIVE_DAILY' | 'NEEDS_TUNING' | 'INEFFECTIVE';

export interface ScopeQualityCheckItem {
  id: string;
  label: string;
  status: ScopeQualityCheckStatus;
  summary: string;
  recommendation?: string;
}

export interface ScopeSourceProbeResult {
  name: string;
  url: string;
  status: 'reachable' | 'grounded_fallback' | 'unreachable';
  httpStatus?: number;
  extractedLinks?: number;
  note: string;
}

export interface ScopeQualityAutoFixPatch {
  maxLeadsPerRun?: number;
  concurrency?: number;
  autoEnrichTier1And2?: boolean;
  enableSearchGrounding?: boolean;
  status?: ScopeStatus;
}

export interface ScopeQualityAuditReport {
  score: number;
  verdict: ScopeDailyVerdict;
  verdictLabel: string;
  verdictSummary: string;
  dailyEmailTarget: number;
  estimatedDailyLeads: number;
  estimatedDailyQualified: number;
  estimatedDailyEmails: number;
  meetsDailyEmailTarget: boolean;
  checks: ScopeQualityCheckItem[];
  sourceProbes: ScopeSourceProbeResult[];
  strengths: string[];
  recommendedFixes: string[];
  autoFixPatch: ScopeQualityAutoFixPatch;
  aiAssessment?: string;
  isLiveAudit: boolean;
  auditedAt: string;
  modelMeta?: ModelExecutionMeta;
}

export interface ScopeImprovementFieldUpdates {
  description?: string;
  targetDomain?: string;
  evaluatorPromptContext?: string;
  targetAudiences?: string[];
  dailyEmailTarget?: number;
  status?: ScopeStatus;
  maxLeadsPerRun?: number;
  concurrency?: number;
  autoEnrichTier1And2?: boolean;
  enableSearchGrounding?: boolean;
  enabledSources?: string[];
  competitors?: string[];
}

export interface ScopeImprovementRuleUpdate {
  code: string;
  newCategory?: GateRuleCategory;
  name?: string;
  description?: string;
  enabled?: boolean;
  reason: string;
}

export interface ScopeImprovementPlan {
  changeSummary: string;
  appliedRecommendations: string[];
  scopeFieldUpdates: ScopeImprovementFieldUpdates;
  customSourcesToAdd: AiScopeSuggestionCustomSource[];
  customSourceUrlsToRemove: Array<{
    name: string;
    endpointUrl: string;
    reason: string;
  }>;
  rulesToAdd: AiScopeSuggestionRule[];
  rulesToUpdate: ScopeImprovementRuleUpdate[];
  droppedBrokenUrlsCount?: number;
  modelMeta?: ModelExecutionMeta;
}

export type LeadLifecycleStage =
  | 'NEW'
  | 'ENRICHING'
  | 'QUALIFIED'
  | 'OUTREACH'
  | 'ENGAGED'
  | 'PROPOSAL'
  | 'WON'
  | 'NURTURE'
  | 'DISQUALIFIED';

export type McpTransportType = 'streamable_http' | 'sse';

export type McpAuthType = 'none' | 'bearer' | 'api_key';

export type McpPerspective =
  | 'lead_enrichment'
  | 'lead_lifecycle'
  | 'business_growth'
  | 'full_funnel';

export type McpConnectorCategory =
  | 'Lead & Contact Enrichment'
  | 'CRM & Pipeline Management'
  | 'Outreach & Email Automation'
  | 'Web Research & Intelligence'
  | 'Meetings & Scheduling'
  | 'Revenue, Billing & Analytics'
  | 'SEO, Content & Marketing'
  | 'Compliance & Corporate Registry'
  | 'Collaboration & Alerts';

export interface McpToolDescriptor {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpCatalogEntry {
  catalogId: string;
  name: string;
  provider: string;
  description: string;
  defaultEndpointUrl: string;
  docsUrl: string;
  transport: McpTransportType;
  authType: McpAuthType;
  authHeaderName: string;
  perspective: McpPerspective;
  category: McpConnectorCategory;
  lifecycleStages: LeadLifecycleStage[];
  growthOutcomes: string[];
  sampleTools: string[];
  recommendedFor: string;
  sourceOrigin: 'curated' | 'mcp_registry' | 'web_discovered';
  verifiedOfficial?: boolean;
}

export interface McpConnectorRecord {
  connectorId: string;
  ownerId: string;
  scopeId: string; // 'ALL' or specific scopeId
  catalogId: string;
  name: string;
  provider: string;
  description: string;
  endpointUrl: string;
  docsUrl: string;
  transport: McpTransportType;
  authType: McpAuthType;
  authHeaderName: string;
  perspective: McpPerspective;
  category: string;
  lifecycleStages: LeadLifecycleStage[];
  growthOutcomes: string[];
  enabled: boolean;
  autoRunOnEnrich: boolean;
  defaultToolName: string;
  discoveredToolsJson: string;
  lastTestStatus: 'untested' | 'connected' | 'error';
  lastTestMessage: string;
  lastTestedAt: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface McpInspectResponse {
  ok: boolean;
  protocolVersion?: string;
  serverName?: string;
  serverVersion?: string;
  tools: McpToolDescriptor[];
  latencyMs: number;
  message: string;
}

export interface McpExtractedLeadEnrichment {
  emails: string[];
  phones: string[];
  contacts: Array<{
    fullName: string;
    rawTitle: string;
    email: string;
    phone: string;
    linkedinUrl: string;
  }>;
  summaryAppend: string;
  crmExternalUrl: string;
  suggestedLifecycleStage?: LeadLifecycleStage;
}

export interface McpExecuteResponse {
  ok: boolean;
  toolName: string;
  durationMs: number;
  summary: string;
  rawContentText: string;
  extracted: McpExtractedLeadEnrichment;
  error?: string;
}

export interface LeadMcpExecutionRecord {
  executionId: string;
  ownerId: string;
  leadId: string;
  scopeId: string;
  connectorId: string;
  connectorName: string;
  toolName: string;
  lifecycleStage: string;
  status: 'WORKED' | 'FAILED';
  summary: string;
  extractedDataJson: string;
  durationMs: number;
  createdAt?: unknown;
}

export type AssistantTabId =
  | 'home'
  | 'console'
  | 'leads'
  | 'contacts'
  | 'scopes'
  | 'create-scope'
  | 'scope-detail'
  | 'sources'
  | 'mcp-connectors'
  | 'gate-exceptions'
  | 'audit-trail'
  | 'rules'
  | 'ai-settings'
  | 'admin-access'
  | 'tech-logs';

export type AssistantActionType =
  | 'navigate'
  | 'switch_scope'
  | 'update_scope_config'
  | 'add_rule'
  | 'toggle_rule'
  | 'update_rule'
  | 'add_custom_source'
  | 'run_pipeline'
  | 'enrich_pending_leads'
  | 'export_leads'
  | 'grant_scope_access'
  | 'revoke_scope_access'
  | 'inspect_code_file'
  | 'edit_code_file'
  | 'create_code_file';

export interface AssistantAction {
  id: string;
  type: AssistantActionType;
  label: string;
  summary: string;
  requiresConfirmation: boolean;
  payload: Record<string, unknown>;
}

export interface AssistantChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface AssistantUserPermissionsContext {
  email: string;
  roleLabel: string;
  userType: UserType;
  availableUserTypes?: UserType[];
  isSuperAdmin: boolean;
  isGlobalAdmin: boolean;
  canEditCode: boolean;
  canAdminActiveScope: boolean;
  canView: boolean;
  canRun: boolean;
  canDownload: boolean;
  canCreateScope?: boolean;
  allScopes: boolean;
  allowedScopeIds: string[];
}

export interface AssistantScopeContext {
  activeTab: AssistantTabId;
  permissions: AssistantUserPermissionsContext;
  activeScope: {
    scopeId: string;
    name: string;
    description: string;
    targetDomain: string;
    entityLabel: string;
    status: ScopeStatus;
    aiMode: AiEvaluationMode;
    maxLeadsPerRun: number;
    concurrency: number;
    autoEnrichTier1And2: boolean;
    enableSearchGrounding: boolean;
    dailyEmailTarget?: number;
    targetAudiences: string[];
    competitors?: string[];
    enabledSources: string[];
    evaluatorPromptContext: string;
  } | null;
  availableScopes: Array<{
    scopeId: string;
    name: string;
    targetDomain: string;
    status: ScopeStatus;
    canAdmin: boolean;
  }>;
  activeRules: Array<{
    ruleId: string;
    category: GateRuleCategory;
    code: string;
    name: string;
    description: string;
    enabled: boolean;
  }>;
  customSources: Array<{
    sourceId: string;
    name: string;
    accessPattern: CustomAccessPattern;
    url: string;
    enabled: boolean;
  }>;
  builtInSourceIds: string[];
  metrics: {
    totalLeads: number;
    qualifiedLeads: number;
    enrichedLeads: number;
    pendingEnrichLeads: number;
    excludedLeads: number;
    totalContacts: number;
    activeMcpConnectors: number;
    recentRunsCount: number;
  };
  teamGrants?: Array<{
    email: string;
    displayName: string;
    role: AccessGrantRole;
    userType?: UserType;
    allowedUserTypes?: UserType[];
    isActive: boolean;
    allScopes: boolean;
    allowedScopeIds: string[];
    canView: boolean;
    canRun: boolean;
    canDownload: boolean;
  }>;
}

export interface AssistantChatRequest {
  message: string;
  history?: AssistantChatTurn[];
  context: AssistantScopeContext;
  modelPolicy?: Partial<ModelPolicyConfig>;
}

export interface AssistantChatResponse {
  reply: string;
  actions: AssistantAction[];
  suggestedFollowUps: string[];
  activeModel: string;
  usedFallback: boolean;
  notice?: string;
  verifiedUserType?: UserType;
  inspectedFiles?: string[];
}

export interface WorkspaceCodeApplyResponse {
  ok: boolean;
  filePath: string;
  mode: 'edit' | 'create' | 'revert';
  message: string;
  previousContent?: string;
  updatedSnippet?: string;
}

export type TechLogLevel = 'info' | 'warn' | 'error';

export type TechLogSubsystem =
  | 'ai'
  | 'api'
  | 'bot'
  | 'crawler'
  | 'service'
  | 'mcp'
  | 'database'
  | 'auth'
  | 'export';

export interface TechLogEntry {
  id: string;
  timestamp: string;
  level: TechLogLevel;
  subsystem: TechLogSubsystem | string;
  message: string;
  runId?: string;
  scopeId?: string;
  leadId?: string;
  domain?: string;
  actorEmail?: string;
  provider?: string;
  model?: string;
  targetUrl?: string;
  method?: string;
  path?: string;
  status?: number;
  durationMs?: number;
  details?: string;
  stack?: string;
}

export interface TechLogsResponse {
  ok: boolean;
  logs: TechLogEntry[];
  totalBuffered: number;
  runtime: {
    uptimeSeconds: number;
    nodeVersion: string;
    memoryRssMb: number;
    heapUsedMb: number;
    heapTotalMb: number;
    platform: string;
  };
}

export type AppVersionChangeCategory =
  | 'scope'
  | 'rule'
  | 'gate_rule'
  | 'source'
  | 'custom_source'
  | 'access_grant'
  | 'access_control'
  | 'ai_policy'
  | 'mcp'
  | 'mcp_connector'
  | 'database_sync'
  | 'system';

export type AppVersionChangeAction = 'create' | 'update' | 'delete' | 'sync' | 'config';

export interface AppVersionChangeRecord {
  changeId: string;
  appVersion: string;
  actorUid: string;
  actorEmail: string;
  actorRole: string;
  category: AppVersionChangeCategory;
  action: AppVersionChangeAction;
  targetId: string;
  targetName: string;
  scopeId?: string;
  summary: string;
  beforeJson: string;
  afterJson: string;
  createdAt?: unknown;
}

export interface DatabaseSyncReport {
  syncedAt: string;
  durationMs: number;
  scopesCount: number;
  gateRulesCount: number;
  customSourcesCount: number;
  leadsCount: number;
  contactsCount: number;
  pipelineRunsCount: number;
  mcpConnectorsCount: number;
  accessGrantsCount: number;
  repairedLeadsCount: number;
}

export type BackgroundJobType = 'pipeline' | 'enrich_pending_batch';

export type BackgroundSyncDeltaType =
  | 'upsert_candidate'
  | 'crawl_result'
  | 'gate_audit'
  | 'enrichment_result'
  | 'mcp_execution'
  | 'audit_entry';

export interface BackgroundSyncDelta {
  seq: number;
  type: BackgroundSyncDeltaType;
  leadId: string;
  domain: string;
  companyName: string;
  timestamp: string;
  payload: Record<string, unknown>;
}

export interface BackgroundJobProgress {
  runId: string;
  jobType: BackgroundJobType;
  scopeId: string;
  scopeName: string;
  stageMode: PipelineStageMode;
  triggerMode: RunTriggerMode;
  status: RunStatus;
  running: boolean;
  phaseLabel: string;
  currentPhase: string;
  totalCandidates: number;
  processedCandidates: number;
  discoveredCount: number;
  dedupedCount: number;
  crawledCount: number;
  tier1Count: number;
  tier2Count: number;
  tier3Count: number;
  tier4Count: number;
  enrichedCount: number;
  contactsFoundCount: number;
  mcpSyncedCount: number;
  failedCount: number;
  usedFallback: boolean;
  fallbackCount: number;
  fallbackProvider: string;
  fallbackModel: string;
  primaryModel: string;
  modelNotice: string;
  currentDomain?: string;
  pendingLeadIds: string[];
  completedLeadIds: string[];
  resumable: boolean;
  unsyncedDeltasCount: number;
  lastSyncedSeq: number;
  latestDeltaSeq: number;
  updatedAt: string;
  startedAt: string;
  logs: Array<{
    id: string;
    timestamp: string;
    phase: string;
    status: 'info' | 'worked' | 'skipped' | 'failed';
    domain?: string;
    message: string;
  }>;
}

export interface BackgroundJobSnapshot {
  ok: boolean;
  job: BackgroundJobProgress;
  deltas: BackgroundSyncDelta[];
}

export interface BackgroundJobsListResponse {
  ok: boolean;
  jobs: BackgroundJobProgress[];
}
