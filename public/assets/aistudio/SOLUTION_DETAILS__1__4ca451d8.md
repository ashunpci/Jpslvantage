# Multi-Scope Harvesting Operations Portal — End-to-End Solution Document

**Last Updated:** 2026-12-10  
**Application Name:** JPSL Discovery Engine (Multi-Scope Operations Portal)  
**Database:** Cloud Firestore (`ai-studio-9650e5f9-04b1-4bd9-a4a2-07fa8ee9c7c5`)  
**Runtime:** Node.js + Express (`server.ts`) + React 19 / Vite 8 SPA (`src/`)

---

## 1. Executive Overview

The **Multi-Scope Harvesting Operations Portal** is a full-stack discovery, forensic web crawling, configurable rule-gate qualification, statutory/contact enrichment, and audit-reporting platform.

While it ships pre-configured with a production reference scope (**Cross-Border Digital Exporters — India PA-CB**, qualifying Indian digital service agencies across `ICP-04a`–`ICP-04e`, `E1`–`E15`, `G1`–`G7`, and `S1`–`S7`), its architecture is **fully scope-generic**: operators can create and execute unlimited independent harvesting scopes (`HarvestScope`) with distinct target domains, custom discovery catalogues, schema-driven rulesets, and throughput policies—while sharing the same underlying 4-phase execution engine, audit trail, URL-synced filtering, and fallback-aware AI layer.

### Key Capabilities
1. **Generic Multi-Scope Engine**: Create scopes from built-in templates (`jpsl_crossborder`, `b2b_saas_partners`, `vendor_compliance`, `custom`) or custom rules/catalogues via a dedicated guided builder (`CreateScopeView`).
2. **4-Phase Automated Pipeline**: High-volume discovery & deduplication → SSRF-safe forensic multi-path crawl → two-layer AI + deterministic gate evaluation → statutory/contact enrichment, commercial savings math, and multi-sheet XLSX export.
3. **7-Sheet Run Audit Trail**: Every pipeline run records granular `WORKED`, `FAILED`, and `SKIPPED` outcomes across 7 operational views (`runOverview`, `leadMaster`, `discoverySources`, `crawlEvidence`, `gateAudit`, `leadEnrichment`, `leadContacts`) so operators can diagnose exact failures or successes at record or source level.
4. **Gate Rule Engine**: Dynamic per-scope rule management (add, edit, enable, disable, soft-delete, and restore defaults) across Criteria/ICP segments, Ordered Gates, Fast-Fail Exclusions, and Proof Signals.
5. **Fallback-Aware AI Execution Policy**: Always invokes the configured **system default Gemini model** first; automatically fails over on rate limits (`429`), outages (`503`), timeouts, or execution errors to the operator's personal **Gemini** (`AQ.*` / `AIza*`) or **Anthropic Claude** (`sk-ant-api03-*` / `sk-ant-api04-*` / OAuth `sk-ant-oat01-*`) key, recording full non-secret transparency notices on every run and audit entry.
6. **OpenRouter BYOK Studio**: Client-side OpenRouter "Bring Your Own Key" playground with live model directory fetching, key/credit verification, and direct streaming/JSON chat testing.
7. **Shareable Filtered Views & Clickable Drill-Downs**: All summary KPIs and table counters drill directly into pre-filtered views synced with browser URL query parameters.

---

## 2. System Architecture & Technology Stack

### 2.1 Technology Stack
| Layer | Technology | Purpose |
| :--- | :--- | :--- |
| **Frontend UI** | React 19, TypeScript, Vite 8, Tailwind CSS 4 | Single-page operational portal (`@jio_financial_style` visual tokens: `#FFFFFF` surfaces, `#F5F6F8` canvas, `#1A1A1A` charcoal ink, `#5A189A` violet & `#C99A3B` gold accents, `Plus Jakarta Sans` + `Inter` + `JetBrains Mono`) |
| **Backend Server** | Express 4 + `tsx` (`server.ts`) | Serves `/api/*` pipeline endpoints, SSRF-guarded outbound crawlers, AI execution router, XLSX generator, and Vite dev middleware / static `dist/` |
| **Authentication** | Firebase Auth (Google Sign-In) | Verified workspace account auth (`email_verified == true`) |
| **Persistence** | Cloud Firestore (`firebase` v13) | Scoped operational data, per-lead forensic subcollections, run metrics, and per-run audit trail entries |
| **Primary & Fallback AI** | `@google/genai` (`^3.8.0`), Anthropic `/v1/messages`, OpenRouter API | Structured JSON schema audits, Google Search Grounding discovery, enrichment research, and personal failover |
| **Parsing & Export** | `cheerio`, `node:dns/promises`, `exceljs` | HTML DOM extraction, DNS MX verification, and `.xlsx` workbook generation |

### 2.2 High-Level Architecture Diagram

```text
+-----------------------------------------------------------------------------------+
|                        Browser SPA (React 19 + Vite + Tailwind)                   |
|  - HomeView / CreateScopeView / ScopesView / ScopeDetailView / DailyConsoleView   |
|  - AuditTrailView (7 Views) / LeadMasterView / GateExceptionsView / ContactsView  |
|  - SourceCatalogView / GateRuleEngineView / AiSettingsView (BYOK + Fallback)      |
|  - LocalStorage (strictly browser-local):                                         |
|      * harvest_personal_key_gemini   (Gemini AQ.*/AIza* personal fallback key)     |
|      * harvest_personal_key_claude   (Claude sk-ant-* personal fallback key)      |
|      * openrouter_api_key / openrouter_model                                      |
+-------------------+-----------------------------------+---------------------------+
                    |                                   |
   HTTPS + Auth SDK |                                   | POST /api/* (+ x-fallback-api-key header)
                    v                                   v
+---------------------------------------+   +---------------------------------------+
|   Firebase Auth & Cloud Firestore     |   |   Express Backend (server.ts :3000)   |
|  - /harvestScopes/{scopeId}           |   |  - discovery.ts  (JSON/SSR/XML/AI)    |
|  - /leads/{leadId}/...                |   |  - crawler.ts    (7-path + MX + Hash) |
|  - /pipelineRuns/{runId}/auditEntries |   |  - evaluator.ts  (Pre-screen + AI)    |
|  - /dailyConfigs/{uid}                |   |  - enricher.ts   (MCA/Role/ValueMath) |
|  - /customSources/{sourceId}          |   |  - gemini.ts     (Policy + Failover)  |
|  - /gateRules/{ruleId}                |   |  - exporter.ts   (ExcelJS .xlsx)      |
+---------------------------------------+   |  - ssrf.ts       (DNS/IP guard)       |
                                            +-------------------+-------------------+
                                                                |
                    +-------------------------------------------+-------------------+
                    v                                           v                   v
     +-----------------------------+             +--------------------------+   +------------------+
     | External Partner Directories |             | Target Company Websites  |   | AI Providers     |
     | - Google Partners JSON API  |             | - /, /about, /contact    |   | - System Gemini  |
     | - Shopify Partners SSR HTML |             | - /services, /pricing    |   | - Personal Gemini|
     | - Custom JSON/HTML/XML      |             | - /terms, /case-studies  |   | - Personal Claude|
     +-----------------------------+             +--------------------------+   +------------------+
```

---

## 3. Multi-Scope Framework & Configuration

Rather than hardcoding a single vertical, the portal models each harvesting workflow as a `HarvestScopeRecord` paired with scope-specific `GateRuleRecord` rows and source selections.

### 3.1 Built-In Scope Templates (`src/shared/catalog.ts`)
1. **`jpsl_crossborder` — Cross-Border Digital Exporters (India PA-CB)** *(Default scope `scope_jpsl_crossborder`)*
   - **Target Domain:** Cross-Border Inbound Payments & Agencies (`Exporter Agency`).
   - **Rules Seeded:** `ICP-04a`–`ICP-04e`, Exclusions `E1`–`E15`, Positive Gates `G1`–`G7`, Export Signals `S1`–`S7`.
2. **`b2b_saas_partners` — B2B SaaS Implementation & Tech Partners**
   - **Target Domain:** Cloud, ERP & E-Commerce Implementation Partners (`Implementation Partner`).
   - **Rules Seeded:** `ICP-PARTNER-1`, `ICP-PARTNER-2`, Gates `G1`–`G7`, Exclusions `E1`, `E6`, `E11`, Signals `S1`–`S3`.
3. **`vendor_compliance` — Vendor Risk & Merchant Underwriting Screen**
   - **Target Domain:** KYB Compliance, Risk Screening & Merchant Governance (`Merchant Vendor`).
   - **Rules Seeded:** `ICP-MERCH-1`, Gates `G1`–`G7`, Exclusions `E11`–`E13`, Signals `S1`–`S3`.
4. **`custom` — Custom Harvesting Scope (Blank Template)**
   - Clean baseline (`ICP-01`, `G1`–`G7`, `E1`, `S1`) for arbitrary domain/entity harvesting.

### 3.2 End-to-End Scope Creation (`CreateScopeView.tsx`)
Accessible directly from the sidebar (**Create New Scope**) or Home/Scopes pages, the builder configures an entire scope in one flow:
1. **Template & Identity**: Scope name, target domain, entity label, operational status (`active`, `paused`, `archived`), default classification/purpose code, and custom AI evaluator instructions (`evaluatorPromptContext`).
2. **Execution Throughput**: AI mode (`lite_hybrid`, `lite_full`, `hydrogen_deep`), max records per source (`1–250`), worker concurrency (`1–5`), auto-enrich Tier 1 & 2 toggle, and Google Search Grounding toggle.
3. **Source Catalogues & Inline Custom Connectors**: Enable any of the 14 built-in directories and/or define custom `JSON_API`, `SSR_HTML`, `XML_SITEMAP`, or `MANUAL_LIST` connectors directly inside the wizard.
4. **Scoped Gate Ruleset**: Customize Criteria/ICP profiles, Ordered Gates, Exclusions, and Proof Signals before saving.
5. **Save or Save & Launch**: Saves scope, rules, and custom sources atomically to Firestore, sets the scope active, and optionally launches Phase 1–4 immediately.

### 3.3 Dynamic Gate Rule Engine (`GateRuleEngineView.tsx`)
Operators can manage rules per scope across four categories (`ICP`, `GATE`, `EXCLUSION`, `SIGNAL`):
- **Add** custom rules with code, name, description, optional purpose code, billing model, and sort order.
- **Edit** any built-in or custom rule's threshold, description, or metadata.
- **Enable / Disable** rules dynamically without deleting them (disabled rules are omitted from prompt injection and deterministic gate checks).
- **Delete / Restore Defaults**: Soft-deletes built-in rules (`isDeleted: true`) or permanently deletes custom rules; supports one-click restore per scope.

### 3.4 Discovery Source Catalogues (`SourceCatalogView.tsx`)
14 built-in connectors across 3 access patterns:
- **`JSON_API` (High-Volume Direct API)**: `google_partners_in_all` and `google_partners_in` paginate `partnersdirectory.withgoogle.com/api/v1/partners/filter/` up to `limit <= 250`.
- **`SSR_HTML` (Server-Rendered Cheerio Scraper)**: 6 Shopify Partners India directories (`store_building`, `marketing`, `custom_app_development`, `integrations`, `migrations`, `channel_expansion`), scraping listing pages and resolving each partner's external website using a 6-worker concurrent pool.
- **`BROWSER_SPA_GROUNDED` (AI Search-Grounded Discovery)**: HubSpot Solutions Partners, Webflow Certified Partners, GoodFirms SEO/Design, Salesforce AppExchange, Zoho Partners.
- **Custom Sources (`customSources`)**: Supports `JSON_API` (dot-path extraction `jsonArrayPath`, `jsonWebsiteField`, `jsonNameField`, `jsonCityField`, `{page}`/`{offset}` pagination), `SSR_HTML` (`cssLinkSelector` + `{page}`), `XML_SITEMAP` (`<loc>`/`<link>` regex extraction), and `MANUAL_LIST`, plus a **Preview Test** endpoint (`POST /api/sources/test`) returning up to 10 sample candidates before saving.

---

## 4. End-to-End 4-Phase Harvesting Pipeline

Orchestrated client-side with real-time Firestore persistence and live progress telemetry (`src/lib/pipelineRunner.ts`), each run executes against the selected `HarvestScopeRecord` and its active `GateRuleRecord[]`:

### 4.1 Deterministic Domain Normalization & Lead Identity (`server/domain.ts`)
- `normalizeDomain(rawInput)` strips protocols, `www.`, query parameters, paths, and ports, and preserves multi-part Indian/international ccTLDs (`.co.in`, `.org.in`, `.net.in`, `.com.au`, `.co.uk`, etc.).
- `generateLeadId(domain)` produces a deterministic ID (`JPSL-IN-<6-digit-hash>-<8-char-sha256>`) so re-discovering the same root domain across different sources **deduplicates automatically** and appends new discovery provenance rather than creating duplicate master records.

### 4.2 Phase 1 — Discovery & Cross-Source Deduplication (`server/discovery.ts`)
- **Endpoint:** `POST /api/pipeline/discover`
- Executes enabled built-in sources, scope-bound custom sources, and/or manual batch text (`Company Name | domain.com`).
- Filters out directory/social/marketplace hostnames (`DIRECTORY_DOMAINS`: `linkedin.com`, `shopify.com`, `upwork.com`, `clutch.co`, etc.).
- Deduplicates candidates within the batch by root domain and returns `{ candidates, errors, sourceStats }` where `sourceStats` records per-connector `WORKED`/`FAILED` counts and `modelMeta` for the Audit Trail.
- Client upserts each candidate into `/leads/{leadId}` and writes `/leads/{leadId}/discoverySources/{sourceId}` (`upsertDiscoveredLead`).

### 4.3 Phase 2 — Forensic Multi-Path Crawl (`server/crawler.ts`)
- **Endpoint:** `POST /api/pipeline/crawl`
- Runs DNS MX resolution (`dns.resolveMx(domain)`) alongside parallel `GET` requests (7s timeout each, SSRF-checked via `assertSafeOutboundUrl`) across **7 subpath groups**:
  1. `/`
  2. `/about`, `/about-us`, `/company`, `/team`
  3. `/contact`, `/contact-us`
  4. `/services`, `/what-we-do`, `/solutions`
  5. `/pricing`, `/plans`
  6. `/terms`, `/terms-of-service`, `/privacy-policy`
  7. `/case-studies`, `/portfolio`, `/work`
- For each reachable page, strips `<script>`, `<style>`, `<noscript>`, `<svg>`, `<iframe>`, computes a **SHA-256 hash** of raw HTML, and extracts:
  - Clean body text (up to 22,000 chars per subpath)
  - Email addresses, international/local phone numbers
  - Currencies (`USD ($)`, `GBP (£)`, `EUR (€)`, `INR (₹)`, `AUD`, `AED`)
  - Tech stack markers (Shopify, Webflow, HubSpot, WordPress, React/Next.js, WooCommerce, Stripe, PayPal, Wise, Razorpay, GTM)
  - Legal mentions (`Private Limited`, `Pvt Ltd`, `LLP`, `CIN [UL]...`, `AAA-XXXX`)
- **SPA / Scrape-Block Supplement**: If 0 pages load or total extracted text `< 300` chars, invokes a Google Search–grounded Gemini lookup (`groundedWebsiteSupplement`) to capture factual public web evidence (`/grounded-web-summary`).
- Client saves all page evidence to `/leads/{leadId}/crawlEvidence/{evidenceId}`.

### 4.4 Phase 3 — Two-Layer Exclusion & Ordered Gate Audit (`server/evaluator.ts`)
- **Endpoint:** `POST /api/pipeline/evaluate`
- **Step A — Deterministic Pre-Screen (`preScreenLeadDeterministic`, active in `lite_hybrid` mode & empty-page fallback):**
  - If `pages.length === 0` → routes cleanly to `TIER_3_REVIEW` (`UNCLASSIFIED`, 0 LLM tokens).
  - Universal fast-fail checks if enabled: `E11` (gambling/betting) and `E12` (crypto/NFT speculation without agency service context) → `TIER_4_FAIL`.
  - Default JPSL scope (`scope_jpsl_crossborder`) fast-fail checks (explicitly **bypassed** for non-default scopes so custom verticals aren't rejected by India D2C agency heuristics): `E1` (domestic B2C retail), `E6` (solo freelancer profile), or zero agency/export signals across `>= 2` pages → `TIER_4_FAIL`.
- **Step B — Structured Model Evaluation (`evaluateLeadGates`):**
  - Builds a scope-specific prompt injecting **only enabled & non-deleted** `EXCLUSION`, `GATE`, `SIGNAL`, and `ICP` rules for that scope, plus the scope's `evaluatorPromptContext` and up to 28,000 chars of crawled evidence.
  - Enforces strict JSON output matching `AUDIT_SCHEMA` via `generateWithModelPolicy` (system default model first, personal Gemini/Claude failover if triggered).
- **Step C — Deterministic Tier Assignment (`G1–G7`, `S1–S7`):**
  - `g3Required = min(3, max(1, signalRules.length || 3))` (default: `>= 3` signals matched).
  - Disabled gates default to `true` (`activeGateSet.has('Gx') ? parsed.gxPass : true`).
  - **Tier Logic:**
    - Any active Exclusion triggered → `isQualified = false`, **`TIER_4_FAIL`**
    - All active gates `G1, G2, G3, G5, G6, G7` pass AND `G4` (ticket cap) passes → `isQualified = true`, **`TIER_1_CLEAN`**
    - All active gates `G1, G2, G3, G5, G6, G7` pass BUT `G4` fails (overcap) → `isQualified = true`, **`TIER_2_OVERCAP`**
    - Fits ICP (`G5`), scale (`G2`), and near-threshold signals (`>= g3Required - 1`), missing full proof → **`TIER_3_REVIEW`**
    - Otherwise → **`TIER_4_FAIL`**
- Client persists the result to `/leads/{leadId}/gateAudits/{auditId}` and updates `/leads/{leadId}`.

### 4.5 Phase 4 — Statutory Enrichment, Strict Role-Filtered Contacts & Value Math (`server/enricher.ts`)
- **Endpoint:** `POST /api/pipeline/enrich`
- Triggered automatically when `autoEnrichTier1And2` is enabled and the lead qualifies as `TIER_1_CLEAN` or `TIER_2_OVERCAP` (or on manual **Force Enrich**).
1. **Statutory & Leadership Research**: Extracts registered legal entity name, CIN/LLPIN (explicitly observed only—never fabricated), RoC state, incorporation date, paid-up capital, company status, and named leadership (`directorsAndLeaders`) via Google Search Grounding (if enabled) or structured `generateWithModelPolicy`.
2. **Strict Role Filtering (`filterTargetRole`)**:
   - **Allows & Normalizes:** `Founder / Co-Founder`, `CEO`, `CFO`, `COO`, `CXO`, `Managing Director`, `Director` (when not non-executive excluded role), `Owner`, `CA`, `Finance Head`, `Accounts`, `President`, `CRO`, `VP (Payments / Revenue)`, `Product Manager (Payments)`, `Payments Manager`.
   - **Drops:** Marketing, Brand, Growth, SEO, Content, Social Media, HR/Recruiting, CRM, Sales/BDE/Account Executive, Customer Success, IT Manager/CTO/Tech Lead, Creative/Art/Design Director (unless holding a top executive title).
   - **Email Confidence Classification:** Checks live DNS MX (`mxValid`) and matches scraped domain emails (`verified`), observed domain emails (`unverified`), or derived `firstname@domain` (`unverified` if MX valid, `no_mx` / `no_match` otherwise). Up to 6 contacts per lead.
3. **Commercial Value & RBI Purpose Code Math (`computeJpslValueMath`)**:
   - Clamps staff estimate `5–50`; calculates `invoiceCountPerMonth = clamp(round(clampedStaff / 3.5), 3, 12)`.
   - `avgInvoiceUsd`: uses `estimatedTicketUsd` if in `$500–$45,000`, otherwise `$4,200` (`ICP-04b`/`04e`) or `$2,800`.
   - `monthlyVolumeUsd = avgInvoiceUsd * invoiceCountPerMonth`.
   - `legacyBankMonthlyCostUsd = round(monthlyVolumeUsd * 0.0275 + invoiceCountPerMonth * 35)` *(2.75% FX spread + $35 wire/FIRC fee)*.
   - `jpslMonthlyCostUsd = round(monthlyVolumeUsd * 0.0075)` *(0.75% FX, $0 wire)*.
   - `annualSavingsUsd = max(0, legacyBankMonthlyCostUsd - jpslMonthlyCostUsd) * 12` and `annualSavingsInr = round(annualSavingsUsd * 84.5)`.
   - Assigns purpose code from matching enabled `ICP` rule, scope `defaultPurposeCode`, or `P1007` (`ICP-04a`) / `P0802`.

### 4.6 Concurrency, Cancellation & XLSX Export
- **Worker Pool**: Phase 2–4 executes across `min(concurrency, candidates.length)` parallel async workers (`concurrency` bounded `1–5`), with live progress callbacks and `AbortController` stop support.
- **ExcelJS Export (`POST /api/export/xlsx`, `server/exporter.ts`)**: Generates a 2-tab `.xlsx` workbook (`JPSL_Contacts` and `Lead_Master`) reflecting currently filtered leads/contacts or the entire ledger.

---

## 5. Run-Level Audit Trail (7 Operational Sheet Views)

During every pipeline execution, `pipelineRunner.ts` writes `RunAuditEntryRecord` documents under `/pipelineRuns/{runId}/auditEntries/{entryId}`. Every step records its outcome (`WORKED`, `FAILED`, or `SKIPPED`), metrics, error reasons, and AI model/fallback provenance across **7 distinct sub-views** in `AuditTrailView.tsx`:

| Sub-View Key | Label | Sheet Equivalent | Recorded Content |
| :--- | :--- | :--- | :--- |
| `runOverview` | Overview & Timeline | `Run Summary` | Run start/completion/abort events, throughput stats, phase breakdown, and end-of-run model fallback summary |
| `leadMaster` | Record Master | `leadMaster` | Final per-record pipeline outcome (`ENRICHED`, Tier badge, or stage-level failure summary) |
| `discoverySources` | Discovery Sources | `leadDiscoverySource` | Connector health per source (`SOURCE OK` / `SOURCE FAILED` + candidate count) and per-record new/deduped provenance |
| `crawlEvidence` | Crawl Evidence | `crawlEvidenceStore` | Subpaths fetched with HTTP codes, MX validity, currencies/emails found, or unreachable errors |
| `gateAudit` | Gate Audit & Signals | `gateAuditMaster` | `G1–G7` flags, signal count, triggered exclusions, skip/review reasons, and whether primary or fallback model evaluated |
| `leadEnrichment` | Statutory Enrichment | `leadEnrichment` | Extracted CIN/legal entity, purpose code, annual FX savings, or explicit skip reason when tier `< Tier 2` |
| `leadContacts` | Decision Contacts | `leadContact` | Extracted role-filtered contacts, email confidence statuses, or `0 CONTACTS` reason |

---

## 6. AI Model Policy, Failover & Key Management

### 6.1 AI Execution Modes & Health Check
- **Modes (`AiEvaluationMode`)**:
  - `lite_hybrid` *(Recommended)*: Runs deterministic pre-screen first (`0` tokens on obvious non-fits/exclusions) and routes ambiguous/qualified sites to the system default model.
  - `lite_full`: Sends every reachable crawled domain to model evaluation.
  - `hydrogen_deep`: Prioritizes deep reasoning (`gemini-4-hydrogen`) for complex edge cases.
- **Health Endpoint (`GET /api/ai/status`)**: Runs parallel `8.5s`-bounded health probes against `gemini-3.1-flash-lite`, `gemini-4-hydrogen`, and Google Search grounding, caching results for `60s` (`checkAiModelHealth` in `server/gemini.ts`).

### 6.2 Fallback-Aware Model Execution Policy (`generateWithModelPolicy`)
All server AI steps route through `generateWithModelPolicy()` in `server/gemini.ts`:
1. **Primary First**: Always attempts the configured **system default model** (`defaultSystemModel`, e.g., `gemini-3.1-flash-lite`, `gemini-3.5-flash-lite`, or `gemini-4-hydrogen`) using the server `process.env.GEMINI_API_KEY` (with retry backoff and `22,000ms` timeout).
2. **Automatic Failover Trigger**: If the primary call fails (e.g., `429 RESOURCE_EXHAUSTED`, `503 UNAVAILABLE`, timeout, or execution error):
   - Checks `fallbackEnabled` and whether a transient personal key was supplied in header `x-fallback-api-key` (or body `fallbackApiKey`).
   - If disabled or missing key, raises a clear, actionable error prompting the user to configure/enable their personal key in **AI & Model Policy** settings.
   - If enabled and present, executes against the user's selected **fallback provider & model**:
     - **Google Gemini**: Invokes `@google/genai` with the personal Gemini key (`gemini-4-hydrogen`, `gemini-3.5-flash-lite`, `gemini-4-neon`, `gemini-3.1-flash-lite`, or custom model ID).
     - **Anthropic Claude**: Invokes `POST https://api.anthropic.com/v1/messages` (`anthropic-version: 2023-06-01`, supporting `claude-haiku-4-5-20251001`, `claude-sonnet-4-5-20250929`, `claude-opus-4-5-20251101`, `claude-sonnet-4-20250514`, or custom model ID).
3. **Execution Transparency (`ModelExecutionMeta`)**: Returns `{ usedFallback, primaryModel, activeProvider, activeModel, triggerReason, keyStatusNotice, transparencySummary }`, persisted on `PipelineRun`, `GateAudit`, `LeadMaster`, and `RunAuditEntry` so runs explicitly disclose whenever a fallback model executed.

### 6.3 Latest Key Formats, Normalization & Secret Safety (`src/shared/keyFormats.ts`)
- **Supported Latest Key Formats**:
  - **Google Gemini**: Latest Google AI Studio Auth Keys (`AQ.*`, regex `/^AQ\.[A-Za-z0-9._-]{12,}$/`) and classic keys (`AIza*`, regex `/^AIza[0-9A-Za-z_-]{16,}$/`).
  - **Anthropic Claude**: Developer API keys (`sk-ant-api03-*`, `sk-ant-api04-*`, `sk-ant-*`) sent via `x-api-key`, AND Claude OAuth tokens (`sk-ant-oat01-*`) sent automatically via `Authorization: Bearer` + `anthropic-beta: oauth-2025-04-20`.
  - **Org-Admin Guard**: Detects Anthropic Admin keys (`sk-ant-admin*`) and blocks saving/testing with clear guidance because admin keys cannot invoke `/v1/messages`.
  - **Cross-Provider Mismatch Guard**: Detects if a Gemini key is pasted while Claude is selected (or vice versa, or an OpenRouter `sk-or-*` key) and offers a one-click provider switch in the modal.
- **Input Normalization (`normalizePersonalApiKey`)**: Automatically trims whitespace, strips accidental wrapping quotes (`"..."` / `'...'`), and strips pasted `Bearer ` prefixes.
- **Strict Secret Isolation**:
  - Saved personal keys are stored **only in browser `localStorage`** in separate per-provider slots (`harvest_personal_key_gemini` and `harvest_personal_key_claude`, with read migration for legacy `harvest_personal_fallback_key`).
  - Keys are **never** written to Firestore (`dailyConfigs` stores only `fallbackEnabled`, `fallbackProvider`, `fallbackModel`).
  - The UI never renders saved keys back into text inputs in plaintext; only non-secret format badges (e.g., `Configured (Gemini Auth Key (AQ.*))`) are shown.
  - `redactSecret()` on the server scrubs normalized/raw secrets plus any matching `AQ.*`, `AIza*`, `sk-ant-*`, or `sk-or-v*` prefixes from every error message and HTTP response.
- **Live Key Verification (`POST /api/ai/test-fallback`)**: Validates key format + provider compatibility first, then performs a minimal completion check (`ThinkingLevel.LOW` + `maxOutputTokens: 64` for Gemini 4 thinking models, `maxTokens: 16` for Claude) and reports latency and detected format.

### 6.4 OpenRouter BYOK Studio (`useOpenRouterConfig.ts` & `AiSettingsView.tsx`)
- Persists `openrouter_api_key` and `openrouter_model` (default `'openrouter/auto'`) in `localStorage`.
- Fetches live model list from `GET https://openrouter.ai/api/v1/models` with 5-minute in-memory caching and a searchable dropdown.
- Verifies keys via `GET https://openrouter.ai/api/v1/key` displaying valid credit balances or error details.
- Submits direct client-side chat/throughput tests to `POST https://openrouter.ai/api/v1/chat/completions` (`stream: false`), surfacing `401`, `402`, and `429` cleanly.

---

## 7. Frontend Portal Views, Clickable Analytics & URL Filter Sync

### 7.1 Navigation Views (`NavTab`)
| Tab Key | Sidebar Label | Component | Primary Responsibility |
| :--- | :--- | :--- | :--- |
| `home` | Operations Home | `HomeView.tsx` | Workspace KPI cards, active scopes matrix, recent run history, model status & clickable drill-downs into every metric |
| `create-scope` | Create New Scope | `CreateScopeView.tsx` | Full end-to-end scope configuration wizard (template, sources, rules, execution policy, optional immediate launch) |
| `scopes` | Harvest Scopes | `ScopesView.tsx` | Filterable directory of all scopes with inline stats, status management, inspect, and one-click run launch |
| `scope-detail` | Scope Workspace | `ScopeDetailView.tsx` | Dedicated per-scope dashboard: metadata editor, scoped criteria/gates/exclusions/signals editor, catalogues, scoped runs & records |
| `console` | Run Console | `DailyConsoleView.tsx` | Active scope selector, manual domain batch runner, live worker phase progress feed, stop run button, and model transparency banner |
| `audit-trail` | Audit Trail | `AuditTrailView.tsx` | Per-run or cross-run inspection across all 7 sheet views (`WORKED` / `FAILED` / `SKIPPED`) |
| `leads` | Harvested Records | `LeadMasterView.tsx` | Full filterable ledger of discovered/audited/enriched records; click any row to open `LeadInspectorDrawer` |
| `gate-exceptions` | Gate & Exceptions | `GateExceptionsView.tsx` | Focused triage table for `TIER_3_REVIEW` and `TIER_4_FAIL` / excluded records with gate citations & re-audit actions |
| `contacts` | Contacts & Exports | `ContactsExportView.tsx` | Role-filtered decision-maker contacts ledger with MX/confidence status and filtered `.xlsx` download |
| `sources` | Source Catalogues | `SourceCatalogView.tsx` | Built-in source toggles per scope, custom source CRUD + live preview test, and single-source harvest triggers |
| `ai-settings` | AI & Model Policy | `AiSettingsView.tsx` | System AI mode, failover policy config, masked Gemini/Claude key modal, OpenRouter BYOK Studio, and Live Gate Simulator |
| `rules` | Gate Rule Engine | `GateRuleEngineView.tsx` | Scope-filtered CRUD table for `ICP`, `GATE`, `EXCLUSION`, and `SIGNAL` rules |

### 7.2 URL-Synced Cross-Page Filtering (`useUrlFilters.ts` & `SharedFilterBar.tsx`)
All list views and the Audit Trail share synchronized URL query parameters (`?tab=...&scopeId=...&runId=...&status=...&outcome=...&tier=...&icp=...&modelState=...&dateFrom=...&dateTo=...&q=...`):
- Supports browser Back/Forward (`popstate`), one-click **Copy Shareable Link**, active filter counts, and **Reset Filters**.
- Clicking any numeric counter on **Home**, **Harvest Scopes**, **Scope Workspace**, or **Run Console** navigates directly with the exact corresponding filter applied (e.g., clicking `Tier 1 Clean` opens `leads` filtered to `tier=TIER_1_CLEAN` and that scope).

---

## 8. Backend API Endpoints & Safe JSON Handling

All API routes live in `server.ts` under `/api/*`. Unmatched `/api/*` paths explicitly return JSON `404`, and Express error middleware catches malformed JSON or payload errors and returns JSON rather than falling through to SPA HTML. Client (`src/lib/safeJson.ts`) and server (`parseExternalJsonResponse` in `server/discovery.ts`) validate HTTP content types and HTML `<` / `<!doctype` prefixes before `JSON.parse()` so HTML gateway/404 pages never throw cryptic `Unexpected token '<'` errors.

| Method & Path | Purpose | Key Inputs / Outputs |
| :--- | :--- | :--- |
| `GET /api/health` | Liveness check | `{ ok: true, service: "harvesting-operations-portal" }` |
| `GET /api/ai/status` | System Gemini availability probe (`?refresh=1` bypasses 60s cache) | `{ keyConfigured, defaultSystemModel, liteModelAvailable, hydrogenAvailable, searchGroundingAvailable, recommendedMode, latencyMs, cached }` |
| `POST /api/ai/test-fallback` | Verify personal Gemini or Claude key (accepts `x-fallback-api-key`) | `{ ok, provider, model, latencyMs, detectedFormat, message }` |
| `GET /api/sources` | List built-in discovery catalogue definitions | `{ sources: DiscoverySourceDefinition[] }` |
| `POST /api/sources/test` | Preview-test custom source (capped 1–10 samples) | Input: `{ customSource, limit }` → Output: `{ candidates, count }` |
| `POST /api/pipeline/discover` | Phase 1 multi-source & manual batch discovery | Input: `{ sourceIds, customSources, manualInput, limitPerSource, aiMode, modelPolicy }` → Output: `{ candidates, errors, sourceStats }` |
| `POST /api/pipeline/crawl` | Phase 2 forensic 7-subpath crawl + DNS MX lookup | Input: `{ domain }` → Output: `{ domain, mxValid, mxHosts, pages }` |
| `POST /api/pipeline/evaluate` | Phase 3 two-layer exclusion & gate audit | Input: `{ domain, companyName, pages, aiMode, activeRules, scope*, modelPolicy }` → Output: `EvaluatedGateAudit` |
| `POST /api/pipeline/enrich` | Phase 4 statutory/contact enrichment & value math | Input: `{ domain, companyName, icpSegment, estimatedTicketUsd, estimatedHeadcount, pages, aiMode, enableSearchGrounding, activeRules, scopeName, defaultPurposeCode, modelPolicy }` → Output: `EnrichmentBundle` |
| `POST /api/export/xlsx` | Build downloadable `.xlsx` workbook | Input: `{ leads, contacts }` → Binary `.xlsx` (`JPSL_Contacts` + `Lead_Master`) |

---

## 9. Persistence, Schema & Security Controls

### 9.1 Firestore Data Model (`firebase-blueprint.json`)
| Collection Path | Key Fields & Purpose |
| :--- | :--- |
| `/harvestScopes/{scopeId}` | Scope definition (`scopeId`, `ownerId`, `templateKey`, `status`, `enabledSources`, `aiMode`, `concurrency`, `evaluatorPromptContext`, `defaultPurposeCode`) |
| `/leads/{leadId}` | Canonical domain record (`leadId`, `ownerId`, `scopeId`, `pipelineStatus`, `qualificationTier`, `icpSegment`, `isExcluded`, `isQualified`, `annualSavingsUsd`, `usedFallback`, `activeModel`) |
| `/leads/{leadId}/discoverySources/{sourceId}` | Raw directory provenance (`sourceName`, `sourceUrl`, `rawCardPayload`) |
| `/leads/{leadId}/crawlEvidence/{evidenceId}` | Subpath HTML snapshot metadata (`subpath`, `httpStatus`, `sha256Hash`, `extractedTextClean`, `emails`, `phones`, `currencies`, `techStack`, `legalMentions`) |
| `/leads/{leadId}/gateAudits/{auditId}` | Gate booleans (`g1Pass`–`g7Pass`), `triggeredExclusions`, citations, `signalEvidence`, and model fallback metadata |
| `/leads/{leadId}/enrichments/{enrichmentId}` | Corporate statutory registration (`legalName`, `cin`, `rocState`, `companyStatus`) and FX math (`monthlyVolumeUsd`, `annualSavingsUsd`, `purposeCode`, `pitchSummary`) |
| `/leads/{leadId}/contacts/{contactId}` | Role-filtered leadership/finance contact (`fullName`, `normalizedRole`, `din`, `email`, `emailConfidence`, `mxValid`) |
| `/pipelineRuns/{runId}` | Batch execution summary counters, `primaryModel`, `usedFallback`, `fallbackCount`, `modelNotice` |
| `/pipelineRuns/{runId}/auditEntries/{entryId}` | Granular audit log across the 7 operational categories (`WORKED`, `FAILED`, `SKIPPED`) |
| `/dailyConfigs/{configId}` | Non-secret operator defaults (`activeScopeId`, `aiMode`, `defaultSystemModel`, `fallbackEnabled`, `fallbackProvider`, `fallbackModel`) |
| `/customSources/{sourceId}` | User-defined `JSON_API`, `SSR_HTML`, `XML_SITEMAP`, or `MANUAL_LIST` connectors |
| `/gateRules/{ruleId}` | Scope-bound `ICP`, `GATE`, `EXCLUSION`, and `SIGNAL` rules |

### 9.2 Security Controls (`firestore.rules`, `server/ssrf.ts`, `security_spec.md`)
1. **Default-Deny & Owner + Admin Gate**: Every Firestore read/write requires `request.auth != null && request.auth.token.email_verified == true`. Documents are strictly isolated to `ownerId == request.auth.uid` (or verified workspace admin `ashutosh.dubey@jfs.in`).
2. **Master Gate Subcollections**: Lead subcollections validate parent `/leads/{leadId}` existence and ownership; `auditEntries` validate parent `/pipelineRuns/{runId}` ownership.
3. **Immutable & Schema-Validated Writes**: Strict `hasAll`/`hasOnly` field whitelists, bounded strings/arrays, valid ID regex (`^[a-zA-Z0-9_\-]+$`), immutable `ownerId`/`createdAt`/`templateKey`, and server-enforced `request.time` timestamps. No secret API keys can be injected into Firestore.
4. **Outbound SSRF Defense (`server/ssrf.ts`)**: All external HTTP fetches (`assertSafeOutboundUrl`) allow only `http:`/`https:`, block `localhost`/`.local`/`.internal`/`169.254.169.254`, resolve DNS via `dns.lookup(..., { all: true })`, and reject any loopback, link-local, RFC1918 private (`10/8`, `172.16/12`, `192.168/16`), CGNAT (`100.64/10`), multicast, or IPv6 unique-local address.

---

## 10. Configuration, Testing & Operations

### 10.1 Environment Variables
- `GEMINI_API_KEY`: Server-side system Google Gemini API key (configured via `.env` or runtime secret manager; never exposed to client bundles).
- `PORT`: Server listening port (defaults to `3000`).

### 10.2 Scripts & Verification Commands
- **Development Server (Express + Vite Middleware):** `npm run dev` (`tsx server.ts` on port `3000`)
- **Production Build & Start:** `npm run build` (`vite build`) → `npm run start` (`node server.ts` serving `dist/`)
- **Typecheck / Lint:** `npm run lint` (`tsc --noEmit`)
- **Automated End-to-End & Unit Test Suite:** `npx tsx --test server/__tests__/pipeline.test.ts` (14 test suites covering domain normalization, SSRF blocking, strict role filtering, economic value math, deterministic pre-screen, Gate Rule Engine CRUD math, live Phase 1 Google Partners + Shopify SSR harvesting, custom JSON/manual connectors, live Phase 2–4 + XLSX generation, parallel AI health probe caching, safe HTML-vs-JSON handling, multi-scope template rule isolation, fallback failover policy, and `AQ.*`/`AIza*`/`sk-ant-*` key validation & secret redaction).
