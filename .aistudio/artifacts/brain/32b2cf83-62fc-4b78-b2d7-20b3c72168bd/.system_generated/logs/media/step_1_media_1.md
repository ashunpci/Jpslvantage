# Multi-Scope Harvesting Operations Portal — Functional Features & Working Guide

**Document Purpose:** Practical guide explaining all business capabilities, user workflows, screen controls, decision rules, and end-to-end operation of the Harvesting Operations Portal.  
*(For low-level technical schemas, API contracts, and Firestore security internals, see [`SOLUTION_DETAILS.md`](./SOLUTION_DETAILS.md).)*

---

## 1. Platform Purpose & Concept

The **Harvesting Operations Portal** automates the full lifecycle of finding target organizations online, verifying their websites forensically, qualifying them against customizable rule gates, enriching statutory/decision-maker details, and producing an auditable trail and Excel deliverables.

The portal is **multi-scope by design**:
- **Scope (`HarvestScope`)**: An independent operational workspace representing a business use case (for example, *Indian Cross-Border Digital Exporters*, *B2B SaaS Implementation Partners*, *Vendor KYB Underwriting*, or any *Custom Scope*).
- Each scope brings together **three configurable pillars** under one unified execution engine:
  1. **Catalogues** — Which directories, feeds, or manual domain lists supply candidate organizations.
  2. **Criteria, Gates & Exclusions** — Which target profiles, pass/fail thresholds, proof signals, and disqualifiers govern qualification.
  3. **Execution & AI Policy** — How fast, deep, and resilient each run executes (concurrency, AI throughput mode, and automatic model failover).

---

## 2. Navigation Map & Screen Directory

Users sign in with their verified workspace Google account and access **12 views** from the left sidebar:

| View | Purpose | Key Actions Available |
| :--- | :--- | :--- |
| **1. Home** *(Operations Home)* | Command center showing workspace KPIs, active scope matrix, recent runs, and active AI model status | Launch active scope run; create a new scope; click any counter or run badge to jump directly into filtered views |
| **2. Create New Scope** | Guided end-to-end scope configuration wizard | Pick a template, configure domain & execution defaults, enable/create source catalogues, edit ruleset, Save or Save & Launch |
| **3. Harvest Scopes** | Directory of all configured scopes | Filter scopes by status/model/date; Pause, Activate, Inspect, Delete, or Launch a batch run per scope |
| **4. Scope Workspace** | Single-scope cockpit with 4 sub-tabs (*Config & Defaults*, *Gate Rules*, *Catalogues*, *Runs & Records*) | Edit scope prompts/rules/sources in one place; jump into filtered leads, exceptions, contacts, or audit trail for that scope |
| **5. Run Console** | Live batch and manual domain runner | Select active scope, launch catalogue harvest or paste custom domains (`Name \| domain.com`), watch live phase progress, Stop run |
| **6. Audit Trail** | Run-by-run & cross-run diagnostic explorer across **7 operational sheet views** | Inspect exactly what worked, failed, or was skipped per phase, view error reasons, and inspect primary vs. fallback AI usage |
| **7. Harvested Records** | Complete master ledger of all discovered and audited organizations | Filter by Tier tabs (`Tier 1`, `Tier 2`, `Tier 3`, `Tier 4`), ICP segment, run, model state, or search; open full Record Inspector |
| **8. Gate & Exceptions** | Focused exception & review queue | Toggle *Exceptions & Review* vs *All Gate Results*; inspect failure citations for `Tier 3` holds and `Tier 4` exclusions; Re-Audit records |
| **9. Contacts & Exports** | Decision-maker contact directory & Excel generator | Filter contacts by confidence (`Verified`, `Unverified`, `Accept-All`, `No MX`), scope, or run; export filtered `.xlsx` workbook |
| **10. Source Catalogues** | Built-in and custom directory connector manager | Toggle active sources per scope, build custom connectors (`JSON API`, `SSR HTML`, `XML Sitemap`, `Manual List`), preview-test, run single source |
| **11. AI & Model Policy** | AI mode controls, automatic failover settings, key manager, OpenRouter BYOK, and Gate Simulator | Set system default model, configure masked personal Gemini/Claude keys, test connections, run live gate simulations |
| **12. Gate Rule Engine** | Dedicated ruleset administration table | Filter by scope/category; Add, Edit, Enable/Disable, Delete, and Restore default rules (`ICP`, `GATE`, `EXCLUSION`, `SIGNAL`) |

---

## 3. End-to-End Working Lifecycle

When an operator triggers a harvest (from **Home**, **Harvest Scopes**, **Scope Workspace**, **Run Console**, **Source Catalogues**, or immediately upon finishing **Create New Scope**), the platform executes **4 automated phases** while streaming live step updates and writing audit records after every stage.

### Step A — Input & Trigger Modes
Operators can start harvesting in three ways:
1. **Scheduled / Scope Batch (`daily_batch`)**: Queries all enabled built-in and custom sources for the active scope up to `maxLeadsPerRun` per source.
2. **Single-Source Harvest (`source_harvest`)**: Runs one specific directory or custom feed on demand from **Source Catalogues**.
3. **Manual Domain Batch (`manual_domains`)**: Pastes a list of root domains or `Company Name | domain.com` lines (comma, semicolon, or newline separated) directly in the **Run Console** and runs Phases 2–4 immediately.

---

### Phase 1 — Discovery & Automatic Deduplication
- **How it works:**
  - Connectors query JSON APIs (with pagination), scrape server-rendered partner directories (`SSR HTML`), parse `XML Sitemaps`, parse manual lists, or run Search-grounded AI discovery (`BROWSER_SPA_GROUNDED`).
  - Directory/social hostnames (`linkedin.com`, `shopify.com`, `upwork.com`, `clutch.co`, etc.) are automatically stripped so only real organization websites enter the pipeline.
  - Every URL is normalized to its root domain (respecting multi-part suffixes like `.co.in`, `.co.uk`, `.com.au`) and assigned a deterministic Lead ID (`JPSL-IN-...`).
- **Deduplication behavior:**
  - If the domain already exists in the workspace, no duplicate record is created. Instead, the discovery provenance is appended to the existing record (`discoverySourceCount` increments) and logged in the Audit Trail as `DEDUPED`.
  - If a connector fails or returns zero results, the failure reason is captured in the Audit Trail (`SOURCE FAILED`) while remaining healthy sources continue uninterrupted.

---

### Phase 2 — Forensic Multi-Path Crawl & DNS Verification
- **Parallel Worker Execution:** Candidates move into a concurrent worker pool (`1–5` parallel workers configurable per scope).
- **7-Group Forensic Sweep:** For each candidate domain, the crawler checks DNS Mail Exchange (**MX**) records and inspects up to **7 website sections**:
  1. Homepage (`/`)
  2. Company & Team (`/about`, `/about-us`, `/company`, `/team`)
  3. Contact (`/contact`, `/contact-us`)
  4. Offerings (`/services`, `/what-we-do`, `/solutions`)
  5. Pricing (`/pricing`, `/plans`)
  6. Legal & Policies (`/terms`, `/terms-of-service`, `/privacy-policy`)
  7. Proof & Work (`/case-studies`, `/portfolio`, `/work`)
- **Evidence Extraction:**
  - Strips scripts/styles and hashes raw HTML (`SHA-256`) for forensic traceability.
  - Extracts emails, phone numbers, currencies (`USD`, `GBP`, `EUR`, `INR`, `AUD`, `AED`), technology stack (Shopify, Webflow, HubSpot, Stripe, PayPal, Wise, Razorpay, etc.), and registered legal names / registration IDs (`Pvt Ltd`, `LLP`, `CIN`, `LLPIN`).
- **SPA / Blocked-Site Supplement:** If a domain renders an empty client-side SPA shell or blocks direct HTML scraping (`0` pages or `< 300` clean characters), the portal automatically retrieves factual public website context via Search grounding so qualification isn't blind.

---

### Phase 3 — Two-Layer Gate & Exclusion Qualification
Each crawled organization is evaluated against **only the active (enabled, non-deleted) rules** configured for its Scope:

1. **Deterministic Pre-Screen (in `Flash-Lite Hybrid` mode):**
   - **Zero-Token Routing:** Domains with `0` reachable web pages are safely routed to `Tier 3 Review` for manual check without wasting AI tokens.
   - **Regulatory Guardrails:** Immediately blocks obvious prohibited categories (e.g., gambling `E11`, crypto speculation `E12` without agency context).
   - **Default Scope Fast-Fail:** For the default India Cross-Border Exporters scope, obvious domestic B2C retail stores (`E1`), solo freelancer portfolios (`E6`), and sites with zero agency/foreign indicators across multiple pages are rejected deterministically (`Tier 4 Fail`). Non-default custom scopes skip those agency heuristics so custom domains are judged purely on their own rules.
2. **AI Gate Evaluation & Signal Citations:**
   - Crawled text and metadata are evaluated against active **Exclusions**, **Ordered Gates (`G1–G7`)**, **Proof Signals (`S1–S7`)**, and **Target Segments (`ICP`)**.
   - **Fallback Resilience:** Runs on the system default model first; if rate-limited or unavailable, automatically retries using the operator's personal Gemini or Claude fallback key (when enabled).
3. **Final Qualification Tier Assignment:**

| Tier | Badge / Outcome | Rule Criteria | Next Action |
| :--- | :--- | :--- | :--- |
| **`TIER_1_CLEAN`** | **Qualified (Clean)** | Zero exclusions triggered; all active positive gates (`G1`–`G7`) passed including ticket cap fit (`G4`). | **Auto-Enriched** in Phase 4 (when enabled) |
| **`TIER_2_OVERCAP`** | **Qualified (Overcap)** | Zero exclusions; core fit & compliance gates (`G1`, `G2`, `G3`, `G5`, `G6`, `G7`) passed, but typical deal/invoice ticket exceeds standard `G4` cap. | **Auto-Enriched** in Phase 4 for tailored review |
| **`TIER_3_REVIEW`** | **Manual Review Hold** | Not excluded and fits target segment (`G5`) and scale (`G2`), with partial proof signals (`>= threshold - 1`) or unreachable pages needing human check. | Held in **Gate & Exceptions** queue (`Enrichment Skipped`) |
| **`TIER_4_FAIL`** | **Failed / Excluded** | Triggered an enabled Exclusion rule (`E1`–`E15`) OR failed core target/gate requirements. | Logged with exact exclusion/gate citations (`Enrichment Skipped`) |

---

### Phase 4 — Statutory Enrichment, Contact Extraction & Value Math
For qualified records (`Tier 1 Clean` and `Tier 2 Overcap`, or any record triggered via **Re-run & Enrich**):
1. **Statutory Profile:** Extracts observed registered legal entity name, CIN / LLPIN (only if explicitly verifiable—never fabricated), RoC jurisdiction, incorporation date, paid-up capital, and corporate status (`Active` / `Unverified`).
2. **Strict Role-Filtered Contacts:**
   - Identifies real leadership/finance decision-makers (`Founder`, `Co-Founder`, `CEO`, `CFO`, `COO`, `CXO`, `Managing Director`, `Director`, `Owner`, `CA`, `Finance Head`, `Accounts`, `President`, `CRO`, `VP Payments/Revenue`, `Payments Manager`).
   - **Automatically filters out** non-decision/non-finance roles (Marketing, SEO, Growth, HR, Recruiting, Sales/BDE, Customer Success, IT/CTO, Creative/Art Directors unless holding an executive title).
   - Cross-checks emails against live **MX records** and scraped site addresses, tagging confidence as `verified`, `unverified`, `no_match`, or `no_mx`.
3. **Commercial Value & Purpose Code Math:**
   - Models estimated monthly invoice count, average invoice size (`USD`), and monthly export volume.
   - Compares estimated legacy AD-I bank costs (`2.75% FX spread + $35 wire/FIRC per invoice`) against optimized `0.75% FX / $0 wire` rails to project **Annual Savings in USD and INR** (at `84.5 INR/USD`).
   - Assigns the applicable RBI / scope purpose code (e.g., `P1007` for marketing/SEO agencies, `P0802` for software/design/analytics studios, or custom scope purpose codes).

---

## 4. Detailed Feature Breakdown

### 4.1 Clickable Analytics & Home Operations Hub (`HomeView`)
Every numeric metric on the **Home** page, **Harvest Scopes**, **Scope Workspace**, and **Run Console** acts as a direct navigation drill-down:
- Clicking **Configured Scopes** / `active` / `paused` / `rules` opens **Harvest Scopes** or **Gate Rule Engine** pre-filtered to that status/scope.
- Clicking **Harvested Records** / `qualified` / `review` / `excluded` opens **Harvested Records** or **Gate & Exceptions** pre-filtered to that tier.
- Clicking **Decision-Maker Contacts** / `verified` / `$value` opens **Contacts & Exports** (filtered by `Verified` or `ALL`) or Tier 1 value records.
- Clicking **Pipeline Executions** / `completed` / `fallback` / `failed` opens the **Audit Trail** pre-filtered to `WORKED`, `Model = Fallback`, or `FAILED`.
- Clicking any counter inside the **Configured Scopes Matrix** (Active Rules, Records, Qualified, Exceptions, Contacts, or Latest Run) drills straight into that scope's filtered dataset.

### 4.2 End-to-End Scope Creation (`CreateScopeView`)
Instead of editing separate screens manually, **Create New Scope** provides a single-flow builder:
- **Start from 4 Templates:**
  1. *Cross-Border Digital Exporters (India PA-CB)* (`jpsl_crossborder`)
  2. *B2B SaaS Implementation & Tech Partners* (`b2b_saas_partners`)
  3. *Vendor Risk & Merchant Underwriting Screen* (`vendor_compliance`)
  4. *Custom Harvesting Scope (Blank Template)* (`custom`)
- Selecting a template pre-populates domain description, entity noun (e.g., *Implementation Partner*, *Merchant Vendor*), evaluator prompt context, default sources, and starter ruleset—all editable before creation.
- Supports adding **inline custom sources** (`JSON_API`, `SSR_HTML`, `XML_SITEMAP`, `MANUAL_LIST`) and adding/toggling/removing **criteria, gates, exclusions, and signals** right inside the wizard.
- Two completion buttons: **Save Scope** (opens Scope Workspace) or **Save & Launch Run** (persists everything and starts Phase 1–4 immediately).

### 4.3 Gate Rule Engine (`GateRuleEngineView`)
Provides complete control over qualification logic per scope:
- **4 Rule Categories:**
  - `ICP` (*Target Segment / Criteria*): Defines accepted business segments, billing models, and purpose codes (e.g., `ICP-04a`..`ICP-04e`).
  - `GATE` (*Ordered Gates*): Defines sequential pass/fail requirements (`G1`–`G7`). Disabling a gate auto-passes that gate in evaluation.
  - `EXCLUSION` (*Exclusions*): Defines fast-fail disqualifiers (`E1`–`E15`). Disabling an exclusion prevents that condition from disqualifying leads.
  - `SIGNAL` (*Proof Signals*): Defines verifiable web signals (`S1`–`S7`) feeding Gate `G3`.
- **Supported Operations:** Switch scope filter, search by code/name/description/purpose code, **Add Rule**, **Edit Rule**, **Toggle Enable/Disable**, **Delete Rule**, and **Restore Scope Defaults**.

### 4.4 Source Catalogues & Custom Connector Testing (`SourceCatalogView`)
- **Scope-Aware Toggling:** Enable/disable any of the 14 built-in sources (`Google Partners`, `Shopify Partners`, `HubSpot`, `Webflow`, `GoodFirms`, `Salesforce`, `Zoho`) or custom sources per scope, plus tune `Max Records / Source` (`1–250`) and `Auto-Enrich Tier 1 & 2`.
- **Custom Source Builder:** Supports `JSON API` (custom dot-paths for array, website, name, city + `{page}`/`{offset}` tokens), `SSR HTML` (custom CSS link selector + `{page}`), `XML Sitemap`, and `Manual List`.
- **Test Source Preview:** Fetches and displays up to **5 live sample candidates** with domain normalization before committing the connector to the catalogue.
- **Single-Source Run:** Clicking **Harvest** on any enabled source immediately runs a scoped harvest for just that source.

### 4.5 Record Inspector Drawer (`LeadInspectorDrawer`)
Clicking any organization in **Harvested Records**, **Gate & Exceptions**, **Scope Workspace**, **Contacts**, **Run Console**, or **Audit Trail** opens a 5-tab dossier drawer:
1. **Overview & Value Math:** Executive summary, modeled annual savings (`USD`/`INR`), legacy bank vs optimized rail comparison, plus an **interactive ROI simulator** where operators can adjust Monthly Export Volume (`$`) and Invoices/Month sliders live.
2. **Phase 1 Provenance:** Every directory source that discovered the organization, source category, profile URL, and raw payload.
3. **Phase 2 Crawl:** Expandable list of every crawled subpath, HTTP status, SHA-256 content hash, emails, phones, currencies, tech stack, legal mentions, and clean text.
4. **Phase 3 Gates & Model Audit:** Visual pass/fail breakdown for `G1`–`G7`, triggered exclusions with verbatim web citations, matched signals, and model provenance (primary vs fallback model & reason).
5. **Phase 4 Registry & Contacts:** Extracted corporate legal entity, CIN/LLPIN, RoC state, company status, source URLs, and role-filtered executive/finance contacts.
- Header actions include **Re-run & Enrich** (forces full Phases 2–4 refresh + enrichment) and **Delete Record**.

### 4.6 Run Audit Trail — 7 Diagnostic Views (`AuditTrailView`)
Every pipeline run records a comprehensive audit trail organized around the 7 operational dataset layers:
1. **Overview & Timeline (`Run Summary`)**: Run lifecycle milestones (`Started`, `Run Completed` / `Stopped` / `Failed`), counts, and fallback disclosure.
2. **Record Master (`leadMaster`)**: Final per-organization outcome (`ENRICHED`, Tier status, or pipeline error summary).
3. **Discovery Sources (`leadDiscoverySource`)**: Connector health (`SOURCE OK` vs `SOURCE FAILED` with HTTP/parse error reasons) and per-domain discovery/deduplication events.
4. **Crawl Evidence (`crawlEvidenceStore`)**: Subpaths crawled with HTTP status codes, MX status, detected currencies/emails, or unreachable errors.
5. **Gate Audit & Signals (`gateAuditMaster`)**: `G1`–`G7` pass/fail flags, signal count, exclusion triggers, Tier 3 review reasons, and exact model used per record.
6. **Statutory Enrichment (`leadEnrichment`)**: Extracted legal registration, purpose code, annual savings, or explicit skip rationale (e.g., Tier 3/4 hold).
7. **Decision Contacts (`leadContact`)**: Summary of role-filtered contacts found or `0 CONTACTS` explanation.

Operators can view **Latest Run**, select a **Specific Run**, or switch to **All Runs**, filter outcomes by **Worked / Failed / Skipped**, expand any row for error diagnostics, and jump straight to the Record Inspector.

### 4.7 Cross-Portal Filtering & Shareable URLs (`SharedFilterBar` & `useUrlFilters`)
All list views (**Harvest Scopes**, **Audit Trail**, **Harvested Records**, **Gate & Exceptions**, **Contacts & Exports**, **Source Catalogues**) provide a consistent filter bar synced to browser URL parameters:
- Search query (`q`)
- Scope selector (`scopeId`)
- Run selector (`runId`: `Latest Run`, `All Recent Runs`, or specific run)
- Qualification Tier (`tier`), Outcome (`outcome`), Status (`status`), ICP Segment (`icp`)
- **Model Execution Filter (`modelState`)**: `All Runs`, `Primary Default Only`, or `Fallback Triggered`
- Date range (`dateFrom`, `dateTo`) with quick presets (**Today**, **Last 7 Days**, **Clear**)
- **Copy Shareable Link**: Copies the exact URL including active filters so teammates land on the identical filtered view.

### 4.8 AI & Model Policy, Key Formats, BYOK & Simulator (`AiSettingsView`)
1. **System AI Throughput & Health Probe:**
   - Live status panel showing whether the system `GEMINI_API_KEY` is active and testing availability/latency of `gemini-3.1-flash-lite`, `gemini-4-hydrogen`, and Google Search grounding (cached for 60s, with manual refresh).
   - Selectable AI mode (`Flash-Lite Hybrid`, `Flash-Lite Full`, `Hydrogen Deep`), worker concurrency (`1–5`), max records/source (`1–250`), and Search Grounding toggle.
2. **Fallback-Aware Policy & Masked Personal Keys:**
   - Choose **System Default Model** (`gemini-3.1-flash-lite`, `gemini-3.5-flash-lite`, `gemini-4-hydrogen`) and configure optional automatic failover when rate limits (`429`), outages (`503`), or timeouts occur.
   - Select **Fallback Provider** (**Google Gemini** or **Anthropic Claude**) and **Fallback Model** (latest Gemini 4 / 3.5 Flash-Lite or Claude Haiku/Sonnet/Opus 4.5 presets, or toggle **Custom Model ID**).
   - **Personal Key Modal:** Separate browser-local masked storage per provider (`Gemini` vs `Claude`). Supports:
     - **Gemini Latest Auth Keys (`AQ.*`)** & **Classic Keys (`AIza*`)**
     - **Claude Developer API Keys (`sk-ant-api03-*`, `sk-ant-api04-*`)** & **OAuth Tokens (`sk-ant-oat01-*`)**
     - Automatic whitespace, quote, and `Bearer ` prefix stripping
     - Live format detection badge + cross-provider switch prompt + block on org-admin keys (`sk-ant-admin*`)
     - **Test Connection** button verifying live API responsiveness without ever printing or echoing secrets.
3. **Live Gate & Exclusion Simulator:** Test any domain + website text snippet directly against active Gate Rule Engine rules without crawling or writing to Firestore.
4. **OpenRouter BYOK Studio:** Configure an OpenRouter key (`openrouter_api_key`), verify remaining credits, pick from live fetched models (`openrouter/auto` or searchable catalog), and send test completions.

---

## 5. Common Operator Workflows

### Workflow 1: Running a Daily Batch & Auditing Failures
1. Open **Home** or **Run Console** and confirm the active scope (e.g., *Cross-Border Digital Exporters*).
2. Click **Run Active Scope** (or **Launch Daily Batch**). Watch Phase 1 → Phase 4 progress live; click **Stop Run** anytime if needed.
3. Once finished, check the end-of-run **Model Execution Transparency** banner to confirm whether the system default model handled all steps or if fallback triggered.
4. Click **Inspect Audit Trail** to verify per-connector discovery health in *Discovery Sources*, check HTTP failures in *Crawl Evidence*, and review `TIER_3_REVIEW` / `TIER_4_FAIL` rationales in *Gate Audit & Signals*.

### Workflow 2: Launching a New Vertical Scope
1. Click **Create New Scope** in the sidebar.
2. Select a starter template (e.g., *B2B SaaS Implementation & Tech Partners* or *Custom Blank*).
3. Customize the target domain, entity noun, AI evaluator context, source catalogues (or add a custom `JSON API` / `XML Sitemap` feed), and edit the ruleset.
4. Click **Save & Launch Run** to immediately harvest, crawl, audit, and enrich records under that isolated scope.

### Workflow 3: Preventing Rate-Limit Interruptions with Personal Fallback Keys
1. Navigate to **AI & Model Policy**.
2. Keep **System Default Model** on `gemini-3.1-flash-lite` and toggle **Automatic Fallback** ON.
3. Pick **Google Gemini** (`gemini-4-hydrogen`) or **Anthropic Claude** (`claude-haiku-4-5-20251001`).
4. Click **Manage Personal Fallback Key**, paste your latest `AQ.*` / `AIza*` or `sk-ant-api03-*` / `sk-ant-oat01-*` key, click **Test Connection** until verified green, and click **Save Key**.
5. Future runs now seamlessly fail over if the system model hits `429`/`503`/timeout, while clearly flagging `Fallback` on affected runs and records.

### Workflow 4: Triaging Exceptions & Exporting Qualified Contacts
1. Click the **review** or **excluded** counter on **Home** (or open **Gate & Exceptions**).
2. Filter by scope, run, or search term, then click any record to open the **Record Inspector** and inspect exact gate citations (`G1`–`G7`) and crawled webpage text.
3. Click **Re-run & Enrich** on false negatives or updated websites to re-evaluate immediately.
4. Navigate to **Contacts & Exports**, filter by **Scope** and **Verified Email**, and click **Export Contacts XLSX** to download the two-sheet spreadsheet (`JPSL_Contacts` + `Lead_Master`).
