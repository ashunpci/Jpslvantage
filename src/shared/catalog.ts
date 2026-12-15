import type {
  DiscoverySourceDefinition,
  GateRuleCategory,
  ScopeTemplateKey,
} from './types.ts';

export const DEFAULT_SYSTEM_MODELS = [
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite (Fast Default)' },
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (Deep Reasoning)' },
] as const;

export const FALLBACK_MODEL_PRESETS: Record<'gemini' | 'claude', { id: string; label: string }[]> = {
  gemini: [
    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
    { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite' },
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon (Pro)' },
  ],
  claude: [
    { id: 'claude-haiku-4-5-20251001', label: 'Claude Haiku 4.5' },
    { id: 'claude-sonnet-4-5-20250929', label: 'Claude Sonnet 4.5' },
    { id: 'claude-opus-4-5-20251101', label: 'Claude Opus 4.5' },
    { id: 'claude-sonnet-4-20250514', label: 'Claude Sonnet 4' },
  ],
};

const ALL_TEMPLATE_KEYS: ScopeTemplateKey[] = [
  'jpsl_crossborder',
  'b2b_saas_partners',
  'vendor_compliance',
  'custom',
];

export const DEFAULT_DAILY_EMAIL_TARGET = 50;

export interface TargetAudienceGroup {
  id: 'businesses' | 'individuals' | 'other';
  label: string;
  options: readonly string[];
}

export const TARGET_AUDIENCE_GROUPS: readonly TargetAudienceGroup[] = [
  {
    id: 'businesses',
    label: 'Businesses & Organizations',
    options: [
      'Businesses (B2B Companies)',
      'Enterprises & Corporates',
      'SMBs & Mid-Market Companies',
      'Startups & Funded Scaleups',
      'Agencies & Consultancies',
      'D2C & E-Commerce Brands',
      'Manufacturers & Exporters',
    ],
  },
  {
    id: 'individuals',
    label: 'Individuals & Decision-Makers',
    options: [
      'Individuals (General / B2C)',
      'Founders & CXOs',
      'Marketing & Growth Leaders',
      'Strategy, Insights & Research Buyers',
      'Procurement & Vendor Managers',
      'Independent Professionals & Consultants',
    ],
  },
  {
    id: 'other',
    label: 'Other Categories',
    options: [
      'Investors (VC / PE / Family Offices)',
      'Industry Associations & Chambers',
      'Academic & Research Institutions',
      'Healthcare Providers & Clinics',
      'Non-Profits & NGOs',
    ],
  },
] as const;

export const ALL_DEFAULT_TARGET_AUDIENCES: string[] = TARGET_AUDIENCE_GROUPS.flatMap((g) => [
  ...g.options,
]);

export const BUILTIN_DISCOVERY_SOURCES: DiscoverySourceDefinition[] = [
  {
    id: 'google_partners_in_all',
    name: 'Google Partners India (All Agencies)',
    category: 'Performance & Digital Agencies',
    accessPattern: 'JSON_API',
    description: 'Multi-stage Google Partners Registry crawler (API, directory pages & grounded extraction) for Indian agencies.',
    endpointUrl: 'https://partnersdirectory.withgoogle.com/api/v1/partners/filter/',
    region: 'India',
    defaultEnabledForTemplates: ALL_TEMPLATE_KEYS,
  },
  {
    id: 'google_partners_in',
    name: 'Google Premier Partners India',
    category: 'Premier Digital Agencies',
    accessPattern: 'JSON_API',
    description: 'Google Premier Partners Registry crawler targeting certified search, video, shopping, and app specialists in India.',
    endpointUrl: 'https://partnersdirectory.withgoogle.com/api/v1/partners/filter/',
    region: 'India',
    defaultEnabledForTemplates: ALL_TEMPLATE_KEYS,
  },
  {
    id: 'shopify_in_store_building',
    name: 'Shopify Partners India — Store Building',
    category: 'E-Commerce Agencies',
    accessPattern: 'SSR_HTML',
    description: 'Paginated Shopify Partner directory crawler for Indian store build & setup agencies.',
    endpointUrl: 'https://www.shopify.com/partners/directory/services/store-setup?country=IN',
    region: 'India',
    defaultEnabledForTemplates: ALL_TEMPLATE_KEYS,
  },
  {
    id: 'shopify_in_marketing',
    name: 'Shopify Partners India — Marketing & Growth',
    category: 'E-Commerce Marketing',
    accessPattern: 'SSR_HTML',
    description: 'Paginated Shopify Partner directory crawler for Indian e-commerce performance & CRO agencies.',
    endpointUrl: 'https://www.shopify.com/partners/directory/services/marketing-and-sales?country=IN',
    region: 'India',
    defaultEnabledForTemplates: ALL_TEMPLATE_KEYS,
  },
  {
    id: 'shopify_in_custom_apps',
    name: 'Shopify Partners India — Custom Apps',
    category: 'Custom App Development',
    accessPattern: 'SSR_HTML',
    description: 'Paginated Shopify Partner directory crawler for Indian custom app and headless commerce engineers.',
    endpointUrl: 'https://www.shopify.com/partners/directory/services/development-and-troubleshooting?country=IN',
    region: 'India',
    defaultEnabledForTemplates: ALL_TEMPLATE_KEYS,
  },
  {
    id: 'shopify_in_integrations',
    name: 'Shopify Partners India — ERP & Integrations',
    category: 'System Integrations',
    accessPattern: 'SSR_HTML',
    description: 'Paginated Shopify Partner directory crawler for Indian ERP, payment, and middleware integrators.',
    endpointUrl: 'https://www.shopify.com/partners/directory/services/expert-guidance?country=IN',
    region: 'India',
    defaultEnabledForTemplates: ALL_TEMPLATE_KEYS,
  },
  {
    id: 'shopify_in_migrations',
    name: 'Shopify Partners India — Platform Migrations',
    category: 'Commerce Migrations',
    accessPattern: 'SSR_HTML',
    description: 'Paginated Shopify Partner directory crawler for agencies migrating global brands to Shopify Plus.',
    endpointUrl: 'https://www.shopify.com/partners/directory/services/store-migration?country=IN',
    region: 'India',
    defaultEnabledForTemplates: ALL_TEMPLATE_KEYS,
  },
  {
    id: 'shopify_in_channel_expansion',
    name: 'Shopify Partners India — Channel Expansion',
    category: 'Omnichannel & Cross-Border',
    accessPattern: 'SSR_HTML',
    description: 'Paginated Shopify Partner directory crawler for international & omnichannel retail expansion agencies.',
    endpointUrl: 'https://www.shopify.com/partners/directory/services/content-writing?country=IN',
    region: 'India',
    defaultEnabledForTemplates: ALL_TEMPLATE_KEYS,
  },
  {
    id: 'hubspot_partners_in',
    name: 'HubSpot Solutions Partners (India)',
    category: 'RevOps & CRM Partners',
    accessPattern: 'BROWSER_SPA_GROUNDED',
    description: 'Search-grounded discovery of Indian HubSpot Solutions Partners serving global B2B clients.',
    endpointUrl: 'https://ecosystem.hubspot.com/marketplace/solutions',
    region: 'India',
    defaultEnabledForTemplates: ALL_TEMPLATE_KEYS,
  },
  {
    id: 'webflow_partners_in',
    name: 'Webflow Certified Partners (India)',
    category: 'Design & Webflow Studios',
    accessPattern: 'BROWSER_SPA_GROUNDED',
    description: 'Search-grounded discovery of Indian Webflow Enterprise & Certified design studios.',
    endpointUrl: 'https://webflow.com/certified-partners',
    region: 'India',
    defaultEnabledForTemplates: ALL_TEMPLATE_KEYS,
  },
  {
    id: 'goodfirms_seo_in',
    name: 'GoodFirms — Top SEO & Performance Agencies (India)',
    category: 'SEO & Growth Agencies',
    accessPattern: 'BROWSER_SPA_GROUNDED',
    description: 'Search-grounded discovery of export-focused Indian SEO & paid media agencies.',
    endpointUrl: 'https://www.goodfirms.co/seo-agencies/india',
    region: 'India',
    defaultEnabledForTemplates: ALL_TEMPLATE_KEYS,
  },
  {
    id: 'goodfirms_design_in',
    name: 'GoodFirms — UI/UX & Product Design Studios (India)',
    category: 'UI/UX Design Studios',
    accessPattern: 'BROWSER_SPA_GROUNDED',
    description: 'Search-grounded discovery of Indian UI/UX, branding, and product engineering studios.',
    endpointUrl: 'https://www.goodfirms.co/design-agencies/india',
    region: 'India',
    defaultEnabledForTemplates: ALL_TEMPLATE_KEYS,
  },
  {
    id: 'salesforce_appexchange_in',
    name: 'Salesforce AppExchange Consulting Partners (India)',
    category: 'Enterprise Cloud Partners',
    accessPattern: 'BROWSER_SPA_GROUNDED',
    description: 'Search-grounded discovery of Indian Salesforce consulting and implementation firms.',
    endpointUrl: 'https://appexchange.salesforce.com/consulting',
    region: 'India',
    defaultEnabledForTemplates: ALL_TEMPLATE_KEYS,
  },
  {
    id: 'zoho_partners_in',
    name: 'Zoho Authorized Implementation Partners (India)',
    category: 'SaaS & ERP Implementation',
    accessPattern: 'BROWSER_SPA_GROUNDED',
    description: 'Search-grounded discovery of Indian Zoho CRM, Books, and Creator implementation partners.',
    endpointUrl: 'https://www.zoho.com/partners/find-partner.html',
    region: 'India',
    defaultEnabledForTemplates: ALL_TEMPLATE_KEYS,
  },
  {
    id: 'clutch_agencies_in',
    name: 'Clutch.co — Top B2B Agencies & Ratings (India)',
    category: 'Agency Directory & Ratings',
    accessPattern: 'BROWSER_SPA_GROUNDED',
    description: 'Verified Indian B2B digital, software, and marketing agencies with client reviews and hourly rates on Clutch.co.',
    endpointUrl: 'https://clutch.co/in/agencies',
    region: 'India',
    defaultEnabledForTemplates: ALL_TEMPLATE_KEYS,
  },
  {
    id: 'designrush_agencies_in',
    name: 'DesignRush — Digital & Tech Agencies (India)',
    category: 'Agency Directory',
    accessPattern: 'BROWSER_SPA_GROUNDED',
    description: 'Export-focused Indian creative, UI/UX, software, and performance marketing agencies listed on DesignRush.',
    endpointUrl: 'https://www.designrush.com/agency/digital-marketing/in',
    region: 'India',
    defaultEnabledForTemplates: ALL_TEMPLATE_KEYS,
  },
  {
    id: 'thecompanycheck_in',
    name: 'TheCompanyCheck — India Corporate Registry',
    category: 'India Registry Search',
    accessPattern: 'BROWSER_SPA_GROUNDED',
    description: 'India corporate registry search for registered Pvt Ltd / LLP digital export firms, directors, and financials.',
    endpointUrl: 'https://www.thecompanycheck.com',
    region: 'India',
    defaultEnabledForTemplates: ALL_TEMPLATE_KEYS,
  },
  {
    id: 'zaubacorp_mca_in',
    name: 'ZaubaCorp — India MCA Registry',
    category: 'India MCA Lookup',
    accessPattern: 'BROWSER_SPA_GROUNDED',
    description: 'India Ministry of Corporate Affairs (MCA) registry lookup for CIN, company status, and registered directors.',
    endpointUrl: 'https://www.zaubacorp.com',
    region: 'India',
    defaultEnabledForTemplates: ALL_TEMPLATE_KEYS,
  },
];

export const ALL_BUILTIN_SOURCE_IDS: string[] = BUILTIN_DISCOVERY_SOURCES.map((s) => s.id);

export const PIPELINE_PHASE_DEFINITIONS: Array<{
  key: import('./types.ts').PipelinePhaseKey;
  stageBadge: string;
  title: string;
  subtitle: string;
  gateFocus: string;
}> = [
  {
    key: 'stage_0_discovery',
    stageBadge: 'Stage 0',
    title: 'Find Leads (Discovery)',
    subtitle: 'Directories and registries searched to find fresh target companies.',
    gateFocus: 'Enters new unique domains into the pipeline',
  },
  {
    key: 'stage_1_crawl',
    stageBadge: 'Stage 1',
    title: 'Website Proof Crawl',
    subtitle: 'Company website pages read to capture clean text, pricing, tech stack, and legal details.',
    gateFocus: 'Captures evidence for G1–G7, S1–S7 & E1–E15',
  },
  {
    key: 'stage_2_gates',
    stageBadge: 'Stage 2',
    title: 'Gateway Rules Check (G1–G7)',
    subtitle: 'Evidence surfaces evaluated against every qualification gate, export signal, and exclusion rule.',
    gateFocus: 'G1 India Entity · G2 Scale · G3 Export · G4 Cap · G5 ICP · G6 Clean Risk · G7 Active',
  },
  {
    key: 'stage_3_people',
    stageBadge: 'Stage 3',
    title: 'Find People & Contacts',
    subtitle: 'Sources checked on qualified leads to find founders, directors, finance leads, and Contact Us desks.',
    gateFocus: 'Feeds qualified outreach contacts & G7 decision-maker proof',
  },
  {
    key: 'stage_4_email',
    stageBadge: 'Stage 4',
    title: 'Find Emails & Patterns',
    subtitle: 'Direct email extraction, public registries, and offline corporate pattern inference.',
    gateFocus: 'Finds reachable work emails without inventing fake verified labels',
  },
  {
    key: 'stage_5_verify',
    stageBadge: 'Stage 5',
    title: 'Verify & Quality Rules',
    subtitle: 'Domain MX checks and strict confidence grading before contacts are exported to Excel.',
    gateFocus: 'verified > accept_all > unverified > no_mx',
  },
];

export const PIPELINE_PHASE_SOURCES: import('./types.ts').PipelinePhaseSourceDefinition[] = [
  // Stage 1 — Website Proof Crawl
  {
    id: 'crawl_homepage',
    phase: 'stage_1_crawl',
    name: 'Company Homepage & Services',
    endpointOrUrl: 'https://<domain>/ , /services , /solutions , /what-we-do',
    purpose: 'Captures core offering, ICP positioning, international client badges, and tech stack.',
    gateMapping: 'G5 (ICP Fit) · S2, S4, S7 · E1–E15',
    status: 'active',
    statusLabel: 'Active',
  },
  {
    id: 'crawl_pricing',
    phase: 'stage_1_crawl',
    name: 'Pricing, Plans & Case Studies',
    endpointOrUrl: 'https://<domain>/pricing , /plans , /case-studies , /portfolio',
    purpose: 'Extracts foreign currencies (USD/GBP/EUR/AUD/AED), retainer/ticket bands, and overseas client proof.',
    gateMapping: 'G3 (Cross-Border Proof) · G4 (Ticket Cap) · S1, S2',
    status: 'active',
    statusLabel: 'Active',
  },
  {
    id: 'crawl_about_team',
    phase: 'stage_1_crawl',
    name: 'About, Company & Team Pages',
    endpointOrUrl: 'https://<domain>/about , /about-us , /company , /team',
    purpose: 'Checks India headquarters/delivery center, headcount scale, founders, and leadership profiles.',
    gateMapping: 'G1 (India Entity) · G2 (Team Size) · G7 (Active)',
    status: 'active',
    statusLabel: 'Active',
  },
  {
    id: 'crawl_contact_us',
    phase: 'stage_1_crawl',
    name: 'Contact Us & Office Pages',
    endpointOrUrl: 'https://<domain>/contact , /contact-us , /reach-us',
    purpose: 'Extracts direct emails, phone/WhatsApp numbers, Indian & foreign offices, LinkedIn, and Google Maps links.',
    gateMapping: 'G1 · G7 · S3 · Guaranteed Qualified Contact',
    status: 'active',
    statusLabel: 'Active',
  },
  {
    id: 'crawl_legal_privacy',
    phase: 'stage_1_crawl',
    name: 'Privacy Policy & Terms of Service',
    endpointOrUrl: 'https://<domain>/privacy-policy , /terms , /terms-of-service',
    purpose: 'Captures registered legal corporate name (Pvt Ltd / LLP), CIN/GST, payment stack, and compliance posture.',
    gateMapping: 'G1 (Legal Entity) · G6 (Clean Risk) · S5, S6',
    status: 'active',
    statusLabel: 'Active',
  },

  // Stage 2 — Gateway Rules Audit Evidence Surfaces (G1–G7)
  {
    id: 'surface_website_dom',
    phase: 'stage_2_gates',
    name: 'WEBSITE_DOM — On-Site Proof',
    endpointOrUrl: 'Company website pages (/privacy-policy, /pricing, /about, /contact)',
    purpose: 'Primary evidence checking India entity & CIN mentions, team scale, cross-border pricing, and exclusion checks.',
    gateMapping: 'G1 (India Entity) · G2 (Scale) · G3 (Export) · G6 (Exclusions)',
    status: 'active',
    statusLabel: 'Active',
  },
  {
    id: 'surface_registry',
    phase: 'stage_2_gates',
    name: 'REGISTRY — India MCA / CIN Records',
    endpointOrUrl: 'ZaubaCorp (zaubacorp.com) · TheCompanyCheck · Tofler',
    purpose: 'Verifies registered Indian corporate entity, CIN/LLPIN, active status, directors, and turnover bands.',
    gateMapping: 'G1 (India Entity Verification) · S6',
    status: 'active',
    statusLabel: 'Active',
  },
  {
    id: 'surface_search_index',
    phase: 'stage_2_gates',
    name: 'SEARCH_INDEX — Public Web Corroboration',
    endpointOrUrl: 'Search snippets, IndiaMART, Clutch, GoodFirms & Google Business',
    purpose: 'Secondary corroboration of services, international clients, headcount, and annual turnover.',
    gateMapping: 'G2 · G3 · G5 · Secondary Evidence',
    status: 'active',
    statusLabel: 'Active',
  },
  {
    id: 'surface_linkedin',
    phase: 'stage_2_gates',
    name: 'LINKEDIN — Public Profile & Company URLs',
    endpointOrUrl: 'Public linkedin.com/company/* & linkedin.com/in/* URLs',
    purpose: 'Confirms active business presence, team footprint, and verified executive/decision-maker roles.',
    gateMapping: 'G7 (Decision-Maker / Active) · G5 (Active Signals)',
    status: 'active',
    statusLabel: 'Active',
  },

  // Stage 3 — Enrichment: Person Discovery
  {
    id: 'people_site_scrape',
    phase: 'stage_3_people',
    name: 'Company Contact Us, Team & Leadership Scrape',
    endpointOrUrl: 'https://<domain> + https://www.<domain> (/contact, /team, /about, /leadership)',
    purpose: 'Primary high-yield scrape for agencies — extracts names, titles, emails, phones, WhatsApp, LinkedIn & Google Maps.',
    gateMapping: 'High yield for agencies · Guaranteed fallback',
    status: 'active',
    statusLabel: 'Active',
  },
  {
    id: 'people_gemini_grounded',
    phase: 'stage_3_people',
    name: 'AI Grounded Leadership & Statutory Research',
    endpointOrUrl: 'Gemini Grounded Web Search (gemini_grounded)',
    purpose: 'Researches founders, directors, CFO/Finance heads, CIN, turnover, LinkedIn, and Google Business with source URLs.',
    gateMapping: 'All qualified Tier 1 & Tier 2 leads',
    status: 'active',
    statusLabel: 'Active',
  },
  {
    id: 'people_public_forums',
    phase: 'stage_3_people',
    name: 'Public Registries & Business Forums',
    endpointOrUrl: 'ZaubaCorp · Tofler · TheCompanyCheck · IndiaMART · Clutch · Google Business',
    purpose: 'Pulls director names, company phones, emails, annual turnover bands, and Google Business listings.',
    gateMapping: 'Statutory & Contact Enrichment',
    status: 'active',
    statusLabel: 'Active',
  },
  {
    id: 'people_github_org',
    phase: 'stage_3_people',
    name: 'GitHub Organization & Public Members API',
    endpointOrUrl: 'https://api.github.com/orgs/<org> (+ public members & repos)',
    purpose: 'Checks public engineering org profiles for company email, blog/contact URL, and public leadership handles.',
    gateMapping: 'Free public API · Tech & SaaS agencies',
    status: 'active',
    statusLabel: 'Active',
  },
  {
    id: 'people_wayback_cdx',
    phase: 'stage_3_people',
    name: 'Wayback Machine Archive Lookup',
    endpointOrUrl: 'https://web.archive.org/cdx/search/cdx',
    purpose: 'Fetches archived /team, /about, or /contact pages when the live site is unreachable or missing team info.',
    gateMapping: 'Automatic fallback when live Contact/Team fails',
    status: 'fallback',
    statusLabel: 'Auto Fallback',
  },
  {
    id: 'people_tinyfish_agent',
    phase: 'stage_3_people',
    name: 'TinyFish Web Agent (Live Browser Enrichment)',
    endpointOrUrl: 'POST https://agent.tinyfish.ai/v1/automation/run-async (+ GET /v1/runs/{id})',
    purpose: 'Runs a single serialized browser agent (max 1 instance at a time) on JS-rendered websites to extract footer/terms legal entity, CIN/GSTIN, Contact Us emails, phones, LinkedIn, and leadership.',
    gateMapping: 'Runs automatically (1 instance max) when TINYFISH_API_KEY is configured in Secrets',
    status: 'optional',
    statusLabel: 'Optional API Key',
  },
  {
    id: 'people_getleads',
    phase: 'stage_3_people',
    name: 'GetLeads Decision-Maker API',
    endpointOrUrl: 'POST https://app.getleads.io/api/v1/contacts/search (+ /search/count)',
    purpose: 'Primary B2B contact API returning name, title, seniority, work_email, email_status, and linkedin_url.',
    gateMapping: 'Runs automatically when GETLEADS_API_KEY is configured',
    status: 'optional',
    statusLabel: 'Optional API Key',
  },
  {
    id: 'people_hunter',
    phase: 'stage_3_people',
    name: 'Hunter.io Domain Search (Free Tier)',
    endpointOrUrl: 'https://api.hunter.io/v2/domain-search',
    purpose: 'Official Hunter.io v2 API (50 free credits/mo) for domain contacts and verified work emails.',
    gateMapping: 'Runs automatically when HUNTER_API_KEY is configured',
    status: 'optional',
    statusLabel: 'Optional API Key',
  },
  {
    id: 'people_linkedin_direct',
    phase: 'stage_3_people',
    name: 'Direct LinkedIn /people/ Scraping',
    endpointOrUrl: 'https://www.linkedin.com/company/<slug>/people/',
    purpose: 'LinkedIn provides public titles and profile URLs only (never emails); automated /people/ scraping is disabled by policy.',
    gateMapping: 'Compliance Policy Guard',
    status: 'disabled_policy',
    statusLabel: 'Disabled by Policy',
  },

  // Stage 4 — Enrichment: Email Discovery
  {
    id: 'email_direct_mailto',
    phase: 'stage_4_email',
    name: 'Contact Us & Website Direct Emails',
    endpointOrUrl: 'mailto: links + on-page Contact Us / Privacy / Team email extraction',
    purpose: 'Highest-confidence business emails observed directly on the company domain.',
    gateMapping: 'Eligible for Verified when MX passes',
    status: 'active',
    statusLabel: 'Active',
  },
  {
    id: 'email_pattern_inference',
    phase: 'stage_4_email',
    name: 'Offline Corporate Email Pattern Inference',
    endpointOrUrl: 'Local pattern engine (first.last, firstlast, f.last, first @domain)',
    purpose: 'Infers likely work email patterns from executive name + company domain when no direct email is listed.',
    gateMapping: 'Always tagged Unverified — never upgraded to Verified',
    status: 'active',
    statusLabel: 'Active (Offline)',
  },
  {
    id: 'email_skrapp_mailmeteor',
    phase: 'stage_4_email',
    name: 'Skrapp.io & Mailmeteor Email Finders',
    endpointOrUrl: 'https://skrapp.io/email-finder · https://mailmeteor.com/tools/email-finder',
    purpose: 'Alternate company URL + person name email resolution references for manual/browser lookup.',
    gateMapping: 'External Lookup Reference',
    status: 'optional',
    statusLabel: 'External Reference',
  },
  {
    id: 'email_rocketreach_contactout',
    phase: 'stage_4_email',
    name: 'RocketReach / ContactOut / Coresignal',
    endpointOrUrl: 'api.rocketreach.co · ContactOut · Coresignal',
    purpose: 'Secondary contact/email sources reserved for user-owned accounts or paid quota.',
    gateMapping: 'Not wired by default (quota/login required)',
    status: 'optional',
    statusLabel: 'User-Owned Optional',
  },

  // Stage 5 — Verification
  {
    id: 'verify_mx_google_doh',
    phase: 'stage_5_verify',
    name: 'Domain MX Lookup (Google DNS + System DNS)',
    endpointOrUrl: 'https://dns.google/resolve?name=<domain>&type=MX',
    purpose: 'Confirms the company domain has active mail exchangers capable of receiving email before outreach.',
    gateMapping: 'Required for Verified status; missing MX tags no_mx',
    status: 'active',
    statusLabel: 'Active',
  },
  {
    id: 'verify_confidence_tiers',
    phase: 'stage_5_verify',
    name: 'Strict Email Confidence Grading & Catch-All Guard',
    endpointOrUrl: 'Confidence hierarchy: verified > accept_all > unverified > no_mx',
    purpose: 'Preserves truthful deliverability labels; never treats catch-all (accept_all) or inferred patterns as verified.',
    gateMapping: 'Applied to every contact before saving & Excel export',
    status: 'active',
    statusLabel: 'Active',
  },
];

export const ENRICHMENT_HARD_RULES: string[] = [
  'Never invent fake verified emails or upgrade a confidence label without stronger direct evidence.',
  'Never overwrite stronger verified evidence with weaker unverified or inferred data.',
  'Never treat a catch-all (accept_all) domain or offline pattern guess as verified.',
  'LinkedIn is used strictly for public titles and profile URLs (never emails); automated /people/ scraping stays disabled.',
  'Every qualified lead is checked across Contact Us, LinkedIn, Google Business, and registries so at least one real contact channel is ready for export.',
];

export function mergeMandatoryBuiltinSources(sourceIds?: string[]): string[] {
  const merged = new Set<string>(ALL_BUILTIN_SOURCE_IDS);
  if (Array.isArray(sourceIds)) {
    for (const id of sourceIds) {
      if (typeof id === 'string' && id.trim()) {
        merged.add(id.trim());
      }
    }
  }
  return Array.from(merged);
}

export interface GateRuleTemplateSeed {
  category: GateRuleCategory;
  code: string;
  name: string;
  description: string;
  purposeCode: string;
  billingModel: string;
  sortOrder: number;
  enabled: boolean;
}

export interface ScopeTemplateDefinition {
  key: ScopeTemplateKey;
  defaultScopeId: string;
  name: string;
  description: string;
  targetDomain: string;
  entityLabel: string;
  defaultPurposeCode: string;
  evaluatorPromptContext: string;
  defaultSources: string[];
  rules: GateRuleTemplateSeed[];
}

const JPSL_RULES: GateRuleTemplateSeed[] = [
  // ICP-04a .. ICP-04e
  {
    category: 'ICP',
    code: 'ICP-04a',
    name: 'Performance Marketing, SEO & Paid Media Export Agencies',
    description: 'Indian digital marketing, SEO, paid social, and CRO agencies billing overseas clients in USD/GBP/EUR.',
    purposeCode: 'P1007',
    billingModel: 'Monthly retainers + campaign management fees',
    sortOrder: 10,
    enabled: true,
  },
  {
    category: 'ICP',
    code: 'ICP-04b',
    name: 'Custom Software, Shopify & SaaS Engineering Studios',
    description: 'Boutique Indian software development, Shopify Plus, Webflow, and product engineering firms serving foreign clients.',
    purposeCode: 'P0802',
    billingModel: 'T&M sprints or milestone retainers',
    sortOrder: 20,
    enabled: true,
  },
  {
    category: 'ICP',
    code: 'ICP-04c',
    name: 'UI/UX, Brand Design & Creative Production Studios',
    description: 'Indian UI/UX design, motion graphics, and digital branding agencies exporting creative work globally.',
    purposeCode: 'P0802',
    billingModel: 'Project milestones + design retainers',
    sortOrder: 30,
    enabled: true,
  },
  {
    category: 'ICP',
    code: 'ICP-04d',
    name: 'RevOps, HubSpot & Marketing Automation Consultancies',
    description: 'Indian CRM, HubSpot, Salesforce, and marketing ops consultancies invoicing US/UK/EU/AU clients.',
    purposeCode: 'P0802',
    billingModel: 'Implementation + monthly ops retainer',
    sortOrder: 40,
    enabled: true,
  },
  {
    category: 'ICP',
    code: 'ICP-04e',
    name: 'Data Analytics, AI & Cloud Modernization Boutiques',
    description: 'Mid-sized Indian analytics, BI, and cloud engineering agencies exporting technical services.',
    purposeCode: 'P0802',
    billingModel: 'Dedicated pod retainers',
    sortOrder: 50,
    enabled: true,
  },

  // Ordered Gates G1 .. G7
  {
    category: 'GATE',
    code: 'G1',
    name: 'India-Domiciled Legal Entity & Operations',
    description: 'Verifiable Indian headquarters, delivery center, or registered entity (Pvt Ltd / LLP / India office).',
    purposeCode: '',
    billingModel: '',
    sortOrder: 100,
    enabled: true,
  },
  {
    category: 'GATE',
    code: 'G2',
    name: 'Agency Team Scale (5–250 FTEs)',
    description: 'Operating business beyond solo freelancer stage (5+ staff) without being a 10,000+ mega-SI.',
    purposeCode: '',
    billingModel: '',
    sortOrder: 110,
    enabled: true,
  },
  {
    category: 'GATE',
    code: 'G3',
    name: 'Multi-Signal Cross-Border Export Proof (>=3 Signals)',
    description: 'Evidence of at least 3 verifiable export signals (S1–S7) such as USD/GBP/EUR pricing, overseas clients, or US/UK/EU offices.',
    purposeCode: '',
    billingModel: '',
    sortOrder: 120,
    enabled: true,
  },
  {
    category: 'GATE',
    code: 'G4',
    name: 'Standard PA-CB Ticket Cap Fit (<= $25,000 / Invoice)',
    description: 'Typical per-invoice value fits standard PA-CB cross-border caps; exceeding cap routes to Tier 2 Overcap.',
    purposeCode: '',
    billingModel: '',
    sortOrder: 130,
    enabled: true,
  },
  {
    category: 'GATE',
    code: 'G5',
    name: 'Target ICP Service Alignment',
    description: 'Primary business model aligns with one of the enabled B2B digital export ICP segments.',
    purposeCode: '',
    billingModel: '',
    sortOrder: 140,
    enabled: true,
  },
  {
    category: 'GATE',
    code: 'G6',
    name: 'Clean Regulatory & Prohibited-Category Posture',
    description: 'Zero evidence of prohibited high-risk verticals (gambling, adult, crypto speculation, unlicensed finance).',
    purposeCode: '',
    billingModel: '',
    sortOrder: 150,
    enabled: true,
  },
  {
    category: 'GATE',
    code: 'G7',
    name: 'Active Digital Footprint & Reachable Domain',
    description: 'Active professional website with reachable pages, valid corporate identity, and active business channels.',
    purposeCode: '',
    billingModel: '',
    sortOrder: 160,
    enabled: true,
  },

  // Exclusions E1 .. E15
  { category: 'EXCLUSION', code: 'E1', name: 'Domestic-Only B2C Retail / E-Commerce Brand', description: 'Sells consumer physical goods primarily within India (INR-only checkout, cart store) rather than B2B export services.', purposeCode: '', billingModel: '', sortOrder: 201, enabled: true },
  { category: 'EXCLUSION', code: 'E2', name: 'Physical Goods / Commodity Exporter', description: 'Exports textiles, handicrafts, machinery, or physical inventory rather than digital services.', purposeCode: '', billingModel: '', sortOrder: 202, enabled: true },
  { category: 'EXCLUSION', code: 'E3', name: 'Domestic-Only Local Service Provider', description: 'Serves strictly Indian domestic SMBs with INR-only pricing and no overseas client proof.', purposeCode: '', billingModel: '', sortOrder: 203, enabled: true },
  { category: 'EXCLUSION', code: 'E4', name: 'Enterprise Mega-SI (>1,000 Staff / Listed IT Giant)', description: 'Large publicly listed IT conglomerate (e.g., TCS, Infosys, Wipro scale) with treasury banking desks.', purposeCode: '', billingModel: '', sortOrder: 204, enabled: true },
  { category: 'EXCLUSION', code: 'E5', name: 'Pure SaaS Product With Self-Serve Only & No Agency Arm', description: 'Consumer or pure self-serve SaaS tool with no B2B services/invoicing motion.', purposeCode: '', billingModel: '', sortOrder: 205, enabled: true },
  { category: 'EXCLUSION', code: 'E6', name: 'Solo Freelancer / Personal Portfolio', description: 'Individual contractor site with no company team, agency structure, or registered firm.', purposeCode: '', billingModel: '', sortOrder: 206, enabled: true },
  { category: 'EXCLUSION', code: 'E7', name: 'Directory, Marketplace, or Lead Aggregator', description: 'Listing portal, review directory, or talent marketplace rather than a direct service provider.', purposeCode: '', billingModel: '', sortOrder: 207, enabled: true },
  { category: 'EXCLUSION', code: 'E8', name: 'Staffing / Recruitment / Placement Agency Only', description: 'Pure headhunting or local staffing firm without digital service export delivery.', purposeCode: '', billingModel: '', sortOrder: 208, enabled: true },
  { category: 'EXCLUSION', code: 'E9', name: 'Training Institute / EdTech Coaching Center', description: 'Local coaching academy or student training institute.', purposeCode: '', billingModel: '', sortOrder: 209, enabled: true },
  { category: 'EXCLUSION', code: 'E10', name: 'Non-Indian Domiciled Agency With No India Delivery Entity', description: 'Foreign agency with zero India headquarters, team, or Indian corporate entity.', purposeCode: '', billingModel: '', sortOrder: 210, enabled: true },
  { category: 'EXCLUSION', code: 'E11', name: 'Gambling, Betting, Fantasy Gaming, or Casino', description: 'Prohibited high-risk gambling, sportsbook, or real-money gaming operator.', purposeCode: '', billingModel: '', sortOrder: 211, enabled: true },
  { category: 'EXCLUSION', code: 'E12', name: 'Crypto Exchange, Token Speculation, or Unregulated Forex', description: 'Prohibited crypto trading, ICO/NFT speculation, or unregulated FX brokerage.', purposeCode: '', billingModel: '', sortOrder: 212, enabled: true },
  { category: 'EXCLUSION', code: 'E13', name: 'Adult Content, Tobacco, Weapons, or Pharma Reseller', description: 'Restricted merchant category under PA-CB and card network underwriting policy.', purposeCode: '', billingModel: '', sortOrder: 213, enabled: true },
  { category: 'EXCLUSION', code: 'E14', name: 'Government, NGO, Charity, or Religious Institution', description: 'Non-commercial entity outside B2B export payment rails.', purposeCode: '', billingModel: '', sortOrder: 214, enabled: true },
  { category: 'EXCLUSION', code: 'E15', name: 'Parked, Defunct, or Under-Construction Domain', description: 'Domain is parked, expired, for sale, or has no active operating business content.', purposeCode: '', billingModel: '', sortOrder: 215, enabled: true },

  // Signals S1 .. S7
  { category: 'SIGNAL', code: 'S1', name: 'Foreign Currency Pricing / Invoicing (USD/GBP/EUR/AUD/AED)', description: 'Explicit foreign currency pricing tiers, quotes, or billing terms on site.', purposeCode: '', billingModel: '', sortOrder: 301, enabled: true },
  { category: 'SIGNAL', code: 'S2', name: 'Overseas Client Case Studies or Testimonials', description: 'Named US, UK, EU, Canada, Australia, or Middle East client portfolios or testimonials.', purposeCode: '', billingModel: '', sortOrder: 302, enabled: true },
  { category: 'SIGNAL', code: 'S3', name: 'International Office or Foreign Phone Number (+1/+44/+61/+971)', description: 'Lists international sales numbers or partner offices alongside India delivery center.', purposeCode: '', billingModel: '', sortOrder: 303, enabled: true },
  { category: 'SIGNAL', code: 'S4', name: 'Global Partner Ecosystem Certifications', description: 'Certified Google Partner, Shopify Plus, HubSpot, Webflow, AWS, or Salesforce badge.', purposeCode: '', billingModel: '', sortOrder: 304, enabled: true },
  { category: 'SIGNAL', code: 'S5', name: 'Cross-Border Payment Stack Mentions (Stripe/Wise/PayPal)', description: 'References global invoicing, Stripe, PayPal, Wise, or international wire settlement.', purposeCode: '', billingModel: '', sortOrder: 305, enabled: true },
  { category: 'SIGNAL', code: 'S6', name: 'India Corporate Identity (Pvt Ltd / LLP / CIN / GST)', description: 'Explicit mention of Indian Private Limited, LLP, CIN, or major Indian tech hub address.', purposeCode: '', billingModel: '', sortOrder: 306, enabled: true },
  { category: 'SIGNAL', code: 'S7', name: 'Dedicated Global Delivery / Offshore Retainer Positioning', description: 'Explicit B2B positioning around global clients, timezone overlap, or offshore retainers.', purposeCode: '', billingModel: '', sortOrder: 307, enabled: true },
];

const B2B_SAAS_PARTNER_RULES: GateRuleTemplateSeed[] = [
  { category: 'ICP', code: 'ICP-PARTNER-1', name: 'Cloud & ERP Implementation Partner', description: 'Certified SaaS, CRM, or ERP systems integrator executing enterprise deployments.', purposeCode: 'P0802', billingModel: 'Implementation + managed support', sortOrder: 10, enabled: true },
  { category: 'ICP', code: 'ICP-PARTNER-2', name: 'Commerce & Middleware Integration Studio', description: 'Technical partner building custom apps, APIs, and headless integrations.', purposeCode: 'P0802', billingModel: 'Project milestone + retainer', sortOrder: 20, enabled: true },
  { category: 'GATE', code: 'G1', name: 'Verified Operating Business Entity', description: 'Established company with corporate identity and office footprint.', purposeCode: '', billingModel: '', sortOrder: 100, enabled: true },
  { category: 'GATE', code: 'G2', name: 'Certified Technical Delivery Team', description: 'Dedicated engineering/consulting team (>=5 professionals).', purposeCode: '', billingModel: '', sortOrder: 110, enabled: true },
  { category: 'GATE', code: 'G3', name: 'Partner Proof Signals (>=2 Signals)', description: 'Verified partner certifications, case studies, or technical stack proofs.', purposeCode: '', billingModel: '', sortOrder: 120, enabled: true },
  { category: 'GATE', code: 'G4', name: 'Mid-Market Deal Fit', description: 'Typical project size fits standard partner onboarding tier.', purposeCode: '', billingModel: '', sortOrder: 130, enabled: true },
  { category: 'GATE', code: 'G5', name: 'Target Partner ICP Match', description: 'Core revenue stems from B2B SaaS or commerce implementation.', purposeCode: '', billingModel: '', sortOrder: 140, enabled: true },
  { category: 'GATE', code: 'G6', name: 'Compliance & Risk Clearance', description: 'No prohibited or sanctioned business indicators.', purposeCode: '', billingModel: '', sortOrder: 150, enabled: true },
  { category: 'GATE', code: 'G7', name: 'Active Corporate Web Presence', description: 'Live corporate domain with reachable service and contact pages.', purposeCode: '', billingModel: '', sortOrder: 160, enabled: true },
  { category: 'EXCLUSION', code: 'E1', name: 'Consumer Retail Storefront', description: 'Direct-to-consumer store rather than a B2B implementation partner.', purposeCode: '', billingModel: '', sortOrder: 201, enabled: true },
  { category: 'EXCLUSION', code: 'E6', name: 'Solo Contractor / Unincorporated Freelancer', description: 'Individual portfolio without partner agency structure.', purposeCode: '', billingModel: '', sortOrder: 206, enabled: true },
  { category: 'EXCLUSION', code: 'E11', name: 'Prohibited High-Risk Vertical', description: 'Gambling, adult, or unlicensed financial operator.', purposeCode: '', billingModel: '', sortOrder: 211, enabled: true },
  { category: 'SIGNAL', code: 'S1', name: 'Official Vendor Partner Badge', description: 'Displays Salesforce, HubSpot, Shopify, Zoho, or AWS partner credentials.', purposeCode: '', billingModel: '', sortOrder: 301, enabled: true },
  { category: 'SIGNAL', code: 'S2', name: 'Enterprise Deployment Case Studies', description: 'Publishes concrete B2B migration, integration, or rollout outcomes.', purposeCode: '', billingModel: '', sortOrder: 302, enabled: true },
  { category: 'SIGNAL', code: 'S3', name: 'Published Integration Architecture & Technical Offerings', description: 'Explicit API, webhook, ERP, or CRM implementation service pages.', purposeCode: '', billingModel: '', sortOrder: 303, enabled: true },
];

const VENDOR_COMPLIANCE_RULES: GateRuleTemplateSeed[] = [
  { category: 'ICP', code: 'ICP-MERCH-1', name: 'Compliant B2B Commercial Merchant / Vendor', description: 'Verified operating vendor with transparent legal terms, privacy policy, and legitimate commercial offering.', purposeCode: 'KYB-STD', billingModel: 'Commercial B2B settlement', sortOrder: 10, enabled: true },
  { category: 'GATE', code: 'G1', name: 'Transparent Legal Entity Disclosure', description: 'Company name, registered address, or corporate identity published on site.', purposeCode: '', billingModel: '', sortOrder: 100, enabled: true },
  { category: 'GATE', code: 'G2', name: 'Operational Legitimacy & Scale', description: 'Genuine operating vendor with contactable business channels.', purposeCode: '', billingModel: '', sortOrder: 110, enabled: true },
  { category: 'GATE', code: 'G3', name: 'Compliance Documentation Proof (>=2 Signals)', description: 'Published terms, privacy policy, refund/service terms, and verifiable contacts.', purposeCode: '', billingModel: '', sortOrder: 120, enabled: true },
  { category: 'GATE', code: 'G4', name: 'Standard Risk Ticket Threshold', description: 'Commercial ticket profile within standard underwriting appetite.', purposeCode: '', billingModel: '', sortOrder: 130, enabled: true },
  { category: 'GATE', code: 'G5', name: 'Approved Merchant Category', description: 'Business model fits approved commercial vendor categories.', purposeCode: '', billingModel: '', sortOrder: 140, enabled: true },
  { category: 'GATE', code: 'G6', name: 'Zero Prohibited Risk Triggers', description: 'Passes E11–E13 prohibited merchant underwriting screen.', purposeCode: '', billingModel: '', sortOrder: 150, enabled: true },
  { category: 'GATE', code: 'G7', name: 'Active Live Domain & MX Records', description: 'Reachable HTTPS site with valid corporate domain infrastructure.', purposeCode: '', billingModel: '', sortOrder: 160, enabled: true },
  { category: 'EXCLUSION', code: 'E11', name: 'Gambling / Betting / Unlicensed Gaming', description: 'Prohibited underwriting category: real-money gambling or betting.', purposeCode: '', billingModel: '', sortOrder: 211, enabled: true },
  { category: 'EXCLUSION', code: 'E12', name: 'Unregulated Crypto / Token / FX Speculation', description: 'Prohibited underwriting category: unlicensed crypto or forex trading.', purposeCode: '', billingModel: '', sortOrder: 212, enabled: true },
  { category: 'EXCLUSION', code: 'E13', name: 'Restricted Goods (Adult, Weapons, Unlicensed Pharma)', description: 'Prohibited merchant category under compliance policy.', purposeCode: '', billingModel: '', sortOrder: 213, enabled: true },
  { category: 'SIGNAL', code: 'S1', name: 'Published Terms of Service & Privacy Policy', description: 'Accessible legal terms and privacy disclosures on corporate domain.', purposeCode: '', billingModel: '', sortOrder: 301, enabled: true },
  { category: 'SIGNAL', code: 'S2', name: 'Verifiable Corporate Contact & Address', description: 'Domain email, phone, and physical office address listed.', purposeCode: '', billingModel: '', sortOrder: 302, enabled: true },
  { category: 'SIGNAL', code: 'S3', name: 'Clear Product/Service Pricing & Scope', description: 'Transparent commercial offerings with clear fulfillment terms.', purposeCode: '', billingModel: '', sortOrder: 303, enabled: true },
];

const CUSTOM_BLANK_RULES: GateRuleTemplateSeed[] = [
  { category: 'ICP', code: 'ICP-01', name: 'Primary Target Profile', description: 'Organizations matching the custom harvesting scope criteria.', purposeCode: 'CUSTOM', billingModel: 'Standard commercial model', sortOrder: 10, enabled: true },
  { category: 'GATE', code: 'G1', name: 'Entity & Region Fit', description: 'Matches target geography and entity type.', purposeCode: '', billingModel: '', sortOrder: 100, enabled: true },
  { category: 'GATE', code: 'G2', name: 'Organization Scale Fit', description: 'Meets minimum team and operational maturity threshold.', purposeCode: '', billingModel: '', sortOrder: 110, enabled: true },
  { category: 'GATE', code: 'G3', name: 'Evidence Proof Signals', description: 'Demonstrates verifiable web signals matching the scope.', purposeCode: '', billingModel: '', sortOrder: 120, enabled: true },
  { category: 'GATE', code: 'G4', name: 'Commercial Fit Cap', description: 'Typical deal size falls within target commercial threshold.', purposeCode: '', billingModel: '', sortOrder: 130, enabled: true },
  { category: 'GATE', code: 'G5', name: 'Target Profile Alignment', description: 'Core offering aligns with enabled ICP rules.', purposeCode: '', billingModel: '', sortOrder: 140, enabled: true },
  { category: 'GATE', code: 'G6', name: 'Compliance Clearance', description: 'No active exclusion rule triggered.', purposeCode: '', billingModel: '', sortOrder: 150, enabled: true },
  { category: 'GATE', code: 'G7', name: 'Active Website Presence', description: 'Reachable corporate website with business evidence.', purposeCode: '', billingModel: '', sortOrder: 160, enabled: true },
  { category: 'EXCLUSION', code: 'E1', name: 'Off-Target Business Model', description: 'Clearly operates outside the scope target domain.', purposeCode: '', billingModel: '', sortOrder: 201, enabled: true },
  { category: 'SIGNAL', code: 'S1', name: 'Core Domain Proof Signal', description: 'Explicit evidence on website matching the scope objective.', purposeCode: '', billingModel: '', sortOrder: 301, enabled: true },
];

export const SCOPE_TEMPLATES: Record<ScopeTemplateKey, ScopeTemplateDefinition> = {
  jpsl_crossborder: {
    key: 'jpsl_crossborder',
    defaultScopeId: 'scope_jpsl_crossborder',
    name: 'Cross-Border Digital Exporters (India PA-CB)',
    description:
      'Production reference scope qualifying Indian B2B digital service agencies exporting to USD/GBP/EUR/AUD/AED clients across ICP-04a–04e, E1–E15, G1–G7, and S1–S7.',
    targetDomain: 'Cross-Border Inbound Payments & Agencies',
    entityLabel: 'Exporter Agency',
    defaultPurposeCode: 'P0802',
    evaluatorPromptContext:
      'Evaluate whether this organization is an India-domiciled B2B digital services exporter agency (marketing, software, Shopify/Webflow, UI/UX, RevOps, analytics) billing overseas clients in foreign currency and suitable for PA-CB cross-border inbound collection rails.',
    defaultSources: [...ALL_BUILTIN_SOURCE_IDS],
    rules: JPSL_RULES,
  },
  b2b_saas_partners: {
    key: 'b2b_saas_partners',
    defaultScopeId: 'scope_b2b_saas_partners',
    name: 'B2B SaaS Implementation & Tech Partners',
    description:
      'Qualify certified cloud, CRM, ERP, and commerce implementation partners with active technical delivery practices.',
    targetDomain: 'Cloud, ERP & E-Commerce Implementation Partners',
    entityLabel: 'Implementation Partner',
    defaultPurposeCode: 'P0802',
    evaluatorPromptContext:
      'Evaluate whether this organization is a legitimate B2B SaaS, CRM, ERP, or commerce implementation partner with certified delivery capability and enterprise client case studies.',
    defaultSources: [...ALL_BUILTIN_SOURCE_IDS],
    rules: B2B_SAAS_PARTNER_RULES,
  },
  vendor_compliance: {
    key: 'vendor_compliance',
    defaultScopeId: 'scope_vendor_compliance',
    name: 'Vendor Risk & Merchant Underwriting Screen',
    description:
      'Forensic KYB compliance screening verifying corporate disclosure, legal terms, and prohibited-category clearance.',
    targetDomain: 'KYB Compliance, Risk Screening & Merchant Governance',
    entityLabel: 'Merchant Vendor',
    defaultPurposeCode: 'KYB-STD',
    evaluatorPromptContext:
      'Perform a forensic KYB underwriting check on this vendor website. Verify transparent corporate identity, legal policies, and screen strictly for prohibited risk categories.',
    defaultSources: [...ALL_BUILTIN_SOURCE_IDS],
    rules: VENDOR_COMPLIANCE_RULES,
  },
  custom: {
    key: 'custom',
    defaultScopeId: 'scope_custom',
    name: 'Custom Harvesting Scope (Blank Template)',
    description:
      'Clean configurable baseline for arbitrary B2B vertical discovery, crawling, and rule-based qualification.',
    targetDomain: 'Custom B2B Target Domain',
    entityLabel: 'Organization',
    defaultPurposeCode: 'CUSTOM',
    evaluatorPromptContext:
      'Evaluate this organization strictly against the enabled target criteria, ordered gates, proof signals, and exclusions configured for this scope.',
    defaultSources: [...ALL_BUILTIN_SOURCE_IDS],
    rules: CUSTOM_BLANK_RULES,
  },
};

export const AUDIT_SHEET_DEFINITIONS = [
  { key: 'runOverview', label: 'Overview & Timeline', sheetName: 'Run Summary' },
  { key: 'leadMaster', label: 'Record Master', sheetName: 'leadMaster' },
  { key: 'discoverySources', label: 'Discovery Sources', sheetName: 'leadDiscoverySource' },
  { key: 'crawlEvidence', label: 'Crawl Evidence', sheetName: 'crawlEvidenceStore' },
  { key: 'gateAudit', label: 'Gate Audit & Signals', sheetName: 'gateAuditMaster' },
  { key: 'leadEnrichment', label: 'Statutory Enrichment', sheetName: 'leadEnrichment' },
  { key: 'leadContacts', label: 'Decision Contacts', sheetName: 'leadContact' },
] as const;
