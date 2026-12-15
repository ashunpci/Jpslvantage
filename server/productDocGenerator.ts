import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  Header,
  HeadingLevel,
  Packer,
  PageBreak,
  PageNumber,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import { BUILTIN_DISCOVERY_SOURCES } from '../src/shared/catalog.ts';
import { LEAD_LIFECYCLE_STAGES, MCP_PERSPECTIVE_OPTIONS } from '../src/shared/mcpCatalog.ts';

const BRAND_PURPLE = '5A189A';
const BRAND_PURPLE_LIGHT = 'F3EBF9';
const SLATE_DARK = '1A1A1A';
const SLATE_MUTED = '5C6470';
const BORDER_GRAY = 'D1D5DB';
const ROW_ALT = 'F8FAFC';

function h1(text: string): Paragraph {
  return new Paragraph({
    heading: HeadingLevel.HEADING_1,
    spacing: { before: 340, after: 140 },
    border: {
      bottom: { style: BorderStyle.SINGLE, size: 8, color: BRAND_PURPLE, space: 4 },
    },
    children: [
      new TextRun({
        text,
        bold: true,
        size: 30,
        color: BRAND_PURPLE,
        font: 'Calibri',
      }),
    ],
  });
}

function h2(text: string): Paragraph {
  return new Paragraph({
    heading: HeadingLevel.HEADING_2,
    spacing: { before: 240, after: 100 },
    children: [
      new TextRun({
        text,
        bold: true,
        size: 24,
        color: SLATE_DARK,
        font: 'Calibri',
      }),
    ],
  });
}

function h3(text: string): Paragraph {
  return new Paragraph({
    heading: HeadingLevel.HEADING_3,
    spacing: { before: 160, after: 60 },
    children: [
      new TextRun({
        text,
        bold: true,
        size: 21,
        color: BRAND_PURPLE,
        font: 'Calibri',
      }),
    ],
  });
}

function p(text: string, opts?: { boldPrefix?: string; italic?: boolean; after?: number }): Paragraph {
  const children: TextRun[] = [];
  if (opts?.boldPrefix) {
    children.push(
      new TextRun({
        text: opts.boldPrefix,
        bold: true,
        size: 21,
        color: SLATE_DARK,
        font: 'Calibri',
      }),
    );
  }
  children.push(
    new TextRun({
      text,
      italics: opts?.italic,
      size: 21,
      color: SLATE_DARK,
      font: 'Calibri',
    }),
  );
  return new Paragraph({
    spacing: { after: opts?.after ?? 110, line: 276 },
    children,
  });
}

function bullet(boldPrefix: string, text: string): Paragraph {
  return new Paragraph({
    bullet: { level: 0 },
    spacing: { after: 75, line: 264 },
    children: [
      ...(boldPrefix
        ? [
            new TextRun({
              text: `${boldPrefix}: `,
              bold: true,
              size: 20,
              color: SLATE_DARK,
              font: 'Calibri',
            }),
          ]
        : []),
      new TextRun({
        text,
        size: 20,
        color: SLATE_DARK,
        font: 'Calibri',
      }),
    ],
  });
}

function calloutBox(title: string, body: string): Table {
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: {
      top: { style: BorderStyle.SINGLE, size: 6, color: BRAND_PURPLE },
      bottom: { style: BorderStyle.SINGLE, size: 6, color: BRAND_PURPLE },
      left: { style: BorderStyle.SINGLE, size: 24, color: BRAND_PURPLE },
      right: { style: BorderStyle.SINGLE, size: 6, color: BRAND_PURPLE },
    },
    rows: [
      new TableRow({
        children: [
          new TableCell({
            shading: { type: ShadingType.CLEAR, color: 'auto', fill: BRAND_PURPLE_LIGHT },
            margins: { top: 140, bottom: 140, left: 200, right: 200 },
            children: [
              new Paragraph({
                spacing: { after: 60 },
                children: [
                  new TextRun({
                    text: title,
                    bold: true,
                    size: 21,
                    color: BRAND_PURPLE,
                    font: 'Calibri',
                  }),
                ],
              }),
              new Paragraph({
                spacing: { after: 0, line: 264 },
                children: [
                  new TextRun({
                    text: body,
                    size: 20,
                    color: SLATE_DARK,
                    font: 'Calibri',
                  }),
                ],
              }),
            ],
          }),
        ],
      }),
    ],
  });
}

function styledTable(headers: string[], rows: string[][], colWidthsPct?: number[]): Table {
  const cellBorders = {
    top: { style: BorderStyle.SINGLE, size: 4, color: BORDER_GRAY },
    bottom: { style: BorderStyle.SINGLE, size: 4, color: BORDER_GRAY },
    left: { style: BorderStyle.SINGLE, size: 4, color: BORDER_GRAY },
    right: { style: BorderStyle.SINGLE, size: 4, color: BORDER_GRAY },
  };

  const headerRow = new TableRow({
    tableHeader: true,
    children: headers.map(
      (header, i) =>
        new TableCell({
          width: colWidthsPct?.[i]
            ? { size: colWidthsPct[i], type: WidthType.PERCENTAGE }
            : undefined,
          shading: { type: ShadingType.CLEAR, color: 'auto', fill: BRAND_PURPLE },
          borders: cellBorders,
          margins: { top: 100, bottom: 100, left: 130, right: 130 },
          children: [
            new Paragraph({
              spacing: { after: 0 },
              children: [
                new TextRun({
                  text: header,
                  bold: true,
                  size: 19,
                  color: 'FFFFFF',
                  font: 'Calibri',
                }),
              ],
            }),
          ],
        }),
    ),
  });

  const bodyRows = rows.map(
    (row, rIdx) =>
      new TableRow({
        children: row.map(
          (val, cIdx) =>
            new TableCell({
              width: colWidthsPct?.[cIdx]
                ? { size: colWidthsPct[cIdx], type: WidthType.PERCENTAGE }
                : undefined,
              shading:
                rIdx % 2 === 1
                  ? { type: ShadingType.CLEAR, color: 'auto', fill: ROW_ALT }
                  : undefined,
              borders: cellBorders,
              margins: { top: 85, bottom: 85, left: 130, right: 130 },
              children: [
                new Paragraph({
                  spacing: { after: 0, line: 240 },
                  children: [
                    new TextRun({
                      text: val,
                      bold: cIdx === 0,
                      size: 19,
                      color: SLATE_DARK,
                      font: 'Calibri',
                    }),
                  ],
                }),
              ],
            }),
        ),
      }),
  );

  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [headerRow, ...bodyRows],
  });
}

function spacer(pts = 120): Paragraph {
  return new Paragraph({ spacing: { after: pts }, children: [] });
}

export async function buildProductFeatureDocBuffer(options?: {
  generatedDate?: string;
  workspaceName?: string;
}): Promise<Buffer> {
  const generatedDate =
    options?.generatedDate ||
    new Date().toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  const workspaceName = options?.workspaceName || 'Jio Vantage';
  const builtinSourceCount = BUILTIN_DISCOVERY_SOURCES.length;

  const doc = new Document({
    creator: workspaceName,
    title: `${workspaceName} — Product Feature Document`,
    description:
      'Comprehensive Product Feature Specification covering Multi-Scope Lead Discovery, Forensic Crawling, Gate Qualification, Statutory & Forum Enrichment, MCP Connectors, AI Workspace Assistant, and Multi-Role RBAC.',
    styles: {
      default: {
        document: {
          run: {
            font: 'Calibri',
            size: 21,
            color: SLATE_DARK,
          },
        },
      },
    },
    sections: [
      {
        properties: {
          page: {
            margin: { top: 1080, bottom: 1080, left: 1080, right: 1080 },
          },
        },
        headers: {
          default: new Header({
            children: [
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                children: [
                  new TextRun({
                    text: `${workspaceName}  |  Product Feature Document`,
                    size: 17,
                    color: SLATE_MUTED,
                    font: 'Calibri',
                  }),
                ],
              }),
            ],
          }),
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                children: [
                  new TextRun({
                    text: `${workspaceName} Operations Portal  ·  Product Capabilities & Feature Specification  ·  Page `,
                    size: 17,
                    color: SLATE_MUTED,
                    font: 'Calibri',
                  }),
                  new TextRun({
                    children: [PageNumber.CURRENT],
                    size: 17,
                    color: SLATE_MUTED,
                    font: 'Calibri',
                  }),
                  new TextRun({
                    text: ' of ',
                    size: 17,
                    color: SLATE_MUTED,
                    font: 'Calibri',
                  }),
                  new TextRun({
                    children: [PageNumber.TOTAL_PAGES],
                    size: 17,
                    color: SLATE_MUTED,
                    font: 'Calibri',
                  }),
                ],
              }),
            ],
          }),
        },
        children: [
          // ==================== COVER / TITLE SECTION ====================
          spacer(500),
          new Paragraph({
            spacing: { after: 120 },
            children: [
              new TextRun({
                text: 'PRODUCT FEATURE DOCUMENT',
                bold: true,
                size: 22,
                color: BRAND_PURPLE,
                font: 'Calibri',
              }),
            ],
          }),
          new Paragraph({
            spacing: { after: 180 },
            children: [
              new TextRun({
                text: workspaceName,
                bold: true,
                size: 56,
                color: SLATE_DARK,
                font: 'Calibri',
              }),
            ],
          }),
          new Paragraph({
            spacing: { after: 360, line: 320 },
            children: [
              new TextRun({
                text: 'Multi-Scope B2B & Decision-Maker Lead Discovery, Forensic Qualification, Statutory Enrichment, MCP Lifecycle Automation & AI Operations Portal',
                size: 26,
                color: SLATE_MUTED,
                font: 'Calibri',
              }),
            ],
          }),
          styledTable(
            ['Document Attribute', 'Details'],
            [
              ['Product Name', `${workspaceName} (JPSL Discovery Engine)`],
              ['Document Type', 'Product Feature Specification & Business Capabilities Guide'],
              ['Version', 'v2.4 — Production Feature Release'],
              ['Last Updated', generatedDate],
              [
                'Intended Audience',
                'Executive Leadership, Business & Sales Ops, Product Managers, Engineering & InfoSec',
              ],
              [
                'Platform Architecture',
                'React 19 SPA + Express/Node.js API Backend + Firebase Auth & Firestore + Gemini / Claude AI',
              ],
            ],
            [32, 68],
          ),
          spacer(300),
          calloutBox(
            'Executive Purpose',
            `${workspaceName} automates the full top-of-funnel commercial workflow — from defining isolated target campaigns (Scopes) and harvesting live prospects across ${builtinSourceCount} built-in directories, custom sources, and public forums, to qualifying every lead against transparent rules, enriching statutory/turnover/contact records, executing Model Context Protocol (MCP) CRM integrations, and governing multi-team access with live role switching.`,
          ),
          new Paragraph({ children: [new PageBreak()] }),

          // ==================== SECTION 1: EXECUTIVE SUMMARY ====================
          h1('1. Executive Summary & Core Product Pillars'),
          p(
            `${workspaceName} is an enterprise lead harvesting, qualification, enrichment, and outreach operations portal designed for multi-campaign B2B and decision-maker acquisition. Rather than forcing all teams into a single static directory or opaque spreadsheet, the platform isolates each business objective into an independent Harvest Scope with its own discovery sources, target audiences, qualification gates, enrichment context, and user access boundaries.`,
          ),
          p(
            'Every discovered lead moves through a verifiable, audit-logged 6-stage pipeline with real-time progress tracking, transparent AI model provenance, and direct export to structured Excel workbooks or connected CRM/enrichment MCP tools.',
          ),
          spacer(60),
          styledTable(
            ['Product Pillar', 'Core Capability', 'Primary Business Outcome'],
            [
              [
                '1. Multi-Scope Campaign Architecture',
                'Isolated Harvest Scopes with AI Scope Architect, audience-aware targeting, daily email targets, and quality audits.',
                'Launch new verticals or campaigns in minutes without cross-contaminating rules or leads.',
              ],
              [
                '2. 6-Stage Harvesting Pipeline',
                'Multi-source discovery, canonical deduplication, forensic website crawling, rule-gate qualification, enrichment, and export.',
                'Repeatable, evidence-backed lead generation with full traceability from source URL to email.',
              ],
              [
                '3. Public Registry & Forum Enrichment',
                'MCA/CIN/GSTIN/PAN extraction, turnover lookup, and public forum scraping across 8 registries + personal LinkedIn profiles.',
                'Higher outreach conversion with verified legal identity, revenue sizing, and real decision-makers.',
              ],
              [
                '4. Lead Master & 6-Tab Dossier',
                'Unified lead table, URL-synced filtering, Gate Exceptions queue, and 6-tab executive dossier drawer.',
                'Sales and compliance teams inspect exact crawl citations and gate decisions in one click.',
              ],
              [
                '5. MCP Connectors Hub',
                'Discoverable Model Context Protocol servers filtered by enrichment, lifecycle CRM, and business growth perspectives.',
                'Extend leads directly into external CRMs, enrichment APIs, and outreach tools without custom code.',
              ],
              [
                '6. Built-In AI Workspace Assistant',
                'Persona-aware chat drawer that operates scopes, rules, pipelines, team grants, and sandboxed code edits.',
                'Faster daily operations for business teams and live app iteration for technical teams.',
              ],
              [
                '7. Scope-Level RBAC & Role Switching',
                'Super Admin, Tech User, and Business User personas with per-scope assignments and strict step-down role switching.',
                'Enterprise governance with safe testing across roles and zero unauthorized privilege escalation.',
              ],
              [
                '8. AI Governance & Auditability',
                'Configurable Gemini primary models, optional Gemini/Claude BYOK fallback, and 7-sheet immutable run audit logs.',
                'Zero vendor lock-in, predictable cost/quality tuning, and complete operational audit trails.',
              ],
            ],
            [24, 41, 35],
          ),

          // ==================== SECTION 2: MULTI-SCOPE ARCHITECTURE ====================
          h1('2. Multi-Scope Campaign Architecture & Lifecycle'),
          p(
            'A Harvest Scope is the foundational workspace unit in Jio Vantage. Each scope encapsulates a target domain, entity definition, target audience list, daily email goal, enabled built-in and custom sources, ICP/Gate/Exclusion/Signal rulebook, and AI evaluation prompt context.',
          ),

          h2('2.1 AI Scope Architect (Natural-Language Scope Creation)'),
          bullet(
            'Brief-to-Blueprint Generation',
            'Super Admins describe a campaign in plain English (e.g., Indian cross-border agencies, enterprise market-research buyers, or individual consultants). The AI Scope Architect synthesizes a complete scope name, description, target audiences, daily email target, evaluator prompt context, built-in sources, custom directory URLs, and structured ICP/Gate/Exclusion/Signal rules.',
          ),
          bullet(
            'Live URL Reachability Verification',
            'Before presenting suggested custom source URLs, the backend actively probes every candidate URL over HTTP and automatically discards broken (404), blocked (403/500), localhost/private-IP, or placeholder URLs while reporting how many broken links were filtered out.',
          ),
          bullet(
            'Starter Scope Templates',
            'Supports pre-built templates (JPSL Cross-Border FX, B2B SaaS Partners, Vendor Compliance) as well as fully custom vertical scopes.',
          ),

          h2('2.2 Audience-Aware & Person-Only Targeting Controls'),
          bullet(
            'Multi-Select Target Audiences',
            'Each scope configures structured audience tags across Businesses & Organizations (B2B Companies, Enterprises, SMBs, Startups, Agencies, D2C, Manufacturers), Individuals & Decision-Makers (Founders & CXOs, Marketing Leaders, Research Buyers, Independent Consultants), and Institutional/Other categories.',
          ),
          bullet(
            'Person-Only Enforcement',
            'When a scope targets individuals rather than organizations, the discovery and qualification engine automatically detects Person-Only mode, rejects bare institution/company names, and restricts harvested leads exclusively to people matching the configured individual categories.',
          ),
          bullet(
            'Contextual Cross-Border FX ROI Simulator',
            'Interactive FX savings modeling (comparing legacy bank wire fees & FX markups against JPSL rates) is scoped exclusively to cross-border FX campaigns and automatically hidden for non-FX scopes.',
          ),

          h2('2.3 Scope Home Lifecycle Map, Business Remarks & Quality Audit'),
          bullet(
            'Plain-English Scope Lifecycle on Home',
            'The Home dashboard renders a clear visual lifecycle for the active scope showing its configured sources, hard qualification gates, enrichment channels, and export outputs so business stakeholders immediately understand what the scope is running for.',
          ),
          bullet(
            'Business Remarks & Recommended Improvements',
            'Stakeholders can submit plain-English remarks or select recommended quality fixes to generate a structured Scope Improvement Plan (updating targets, audiences, prompt context, sources, and rules) and apply changes with one click.',
          ),
          bullet(
            'Deterministic + Live Quality Audit',
            'Evaluates whether a scope can realistically hit its configured daily email target (customizable per scope, e.g. 20 to 5,000/day), probes live source reachability, flags over-restrictive gates, and offers an automatic one-click Auto-Fix patch.',
          ),

          // ==================== SECTION 3: 6-STAGE PIPELINE ====================
          h1('3. Automated 6-Stage Lead Harvesting & Enrichment Pipeline'),
          p(
            'Operators and Admins execute batches from the Find Leads (Daily Console) view in four trigger modes: Daily Batch (all enabled scope sources), Source Harvest (selected sources), Manual Domains (paste explicit company names/domains), or Single Re-Enrich.',
          ),
          spacer(60),
          styledTable(
            ['Stage', 'Name', 'Key Capabilities & Outputs'],
            [
              [
                'Stage 1',
                'Multi-Source Discovery',
                `Harvests candidates from ${builtinSourceCount} built-in directories (Google Partners India, 6 Shopify Partners categories, HubSpot, Webflow, GoodFirms, Clutch, DesignRush, ZaubaCorp, TheCompanyCheck, etc.) plus unlimited Custom Sources (JSON API, SSR HTML, XML Sitemap, Manual List) with backend auto-detection and optional Search Grounding.`,
              ],
              [
                'Stage 2',
                'Canonical Deduplication',
                'Normalizes domains, strips directory/social aggregator false positives, and generates scope-isolated canonical Lead IDs so the same company can be evaluated cleanly under different scopes without data collision.',
              ],
              [
                'Stage 3',
                'Forensic Website Crawling',
                'Fetches homepages and automatically discovers high-signal subpaths (/contact, /about, /team, /pricing, /careers). Records HTTP status, SHA-256 content hashes, emails, Indian/international mobile numbers, WhatsApp links, currencies, tech stack, and legal mentions.',
              ],
              [
                'Stage 4',
                'Rule-Gate Qualification',
                'Runs a fast deterministic pre-screen followed by structured AI auditing against the scope’s ICP, GATE, EXCLUSION, and SIGNAL rules. Assigns TIER_1_CLEAN, TIER_2_OVERCAP, TIER_3_REVIEW, or TIER_4_FAIL with exact citations and rationale.',
              ],
              [
                'Stage 5',
                'Statutory, Forum & Contact Enrichment',
                'Enriches qualified leads with MCA statutory identifiers (Legal Name, 21-char CIN, LLPIN, GSTIN, PAN, company status), annual turnover, public registry/forum intelligence across ZaubaCorp, Tofler, IndiaMART, Justdial, Clutch, AmbitionBox, Reddit, and GitHub, plus real decision-maker personal LinkedIn (/in/) profiles and MX-checked email confidence.',
              ],
              [
                'Stage 6',
                'Lifecycle, Audit & Export',
                'Persists immutable 7-sheet Run Audit Entries, updates lead lifecycle status, optionally invokes auto-run MCP connectors, and enables one-click formatted Excel (.xlsx) outreach exports.',
              ],
            ],
            [12, 24, 64],
          ),

          // ==================== SECTION 4: LEAD MASTER & DOSSIER ====================
          h1('4. Lead Master, Executive Dossier & Export Reporting'),
          h2('4.1 Lead Master & Shared Filtering'),
          bullet(
            'Unified Multi-Dimensional Filtering',
            'Filter leads in real time by Scope, Qualification Tier, Pipeline Status, ICP Segment, Date Range, AI Model State (Primary vs. Fallback), and full-text search across company name, domain, city, CIN, email, and summary. All active filters synchronize directly with the browser URL for easy bookmarking and sharing.',
          ),
          bullet(
            'Direct Per-Lead & Batch Enrichment',
            'Trigger immediate statutory, forum, and contact enrichment on a single lead or batch-enrich all qualified leads pending enrichment within the active scope.',
          ),
          bullet(
            'Gate Exceptions (Needs Review)',
            'Dedicated exception review queue isolating TIER_3_REVIEW and excluded leads alongside their exact triggered exclusion codes and audit rationale so analysts can verify edge cases quickly.',
          ),

          h2('4.2 Six-Tab Executive Lead Inspector Drawer'),
          p('Clicking any lead opens a slide-over forensic dossier organized into six focused tabs:'),
          bullet('Overview & Lifecycle', 'Qualification badge, pitch summary, turnover & savings metrics, editable 9-stage Lead Lifecycle selector, CRM external link, and lifecycle notes.'),
          bullet('Discovery Sources', 'Exact provenance cards showing which directory/custom source discovered the lead and its raw source payload.'),
          bullet('Crawl Evidence', 'Every crawled URL and subpath with HTTP status, SHA-256 hash, detected currencies, tech stack, phones, and extracted clean text.'),
          bullet('Gate Audits', 'Rule-by-rule pass/fail breakdown (G1–G7), matched signals, triggered exclusions, citations, and AI model provenance.'),
          bullet('Statutory & Forum Intelligence', 'MCA corporate profile (Legal Name, CIN/LLPIN/GSTIN/PAN, incorporation status, confidence score), annual turnover with source attribution, company emails/phones, and scraped public forum snippets.'),
          bullet('Contacts & MCP History', 'Decision-maker contacts (Name, Role, DIN, Email with MX confidence badge, Phone, Personal LinkedIn /in/ link) plus one-click MCP tool execution and historical MCP execution logs.'),

          h2('4.3 Nine-Stage Lead Lifecycle & Structured Excel Export'),
          p(
            `Every lead tracks commercial progression through ${LEAD_LIFECYCLE_STAGES.length} standardized lifecycle stages: ${LEAD_LIFECYCLE_STAGES.map((s) => s.label).join(' → ')}.`,
          ),
          p(
            'The Contacts & Export view compiles all verified contacts for the active scope and generates a formatted multi-sheet Excel (.xlsx) workbook via ExcelJS containing both the Lead Master summary sheet and the Decision-Maker Contacts sheet ready for CRM import or outbound campaigns.',
          ),

          // ==================== SECTION 5: MCP CONNECTORS HUB ====================
          h1('5. Model Context Protocol (MCP) Connectors Hub'),
          p(
            'Jio Vantage includes a native MCP Connectors Hub enabling teams to discover, configure, test, and run external Model Context Protocol servers directly against harvested leads without writing custom integration code.',
          ),
          bullet(
            'Business-Perspective Discovery & Filtering',
            `Browse a curated registry plus live web-discovered MCP servers filtered across ${MCP_PERSPECTIVE_OPTIONS.length - 1} strategic perspectives: Lead Enrichment, Lead Lifecycle & CRM, Business Growth, and Full Funnel — plus filters by Lifecycle Stage and Growth Outcome.`,
          ),
          bullet(
            'Protocol Handshake & Tool Inspection',
            'Supports both Streamable HTTP and SSE transports with live MCP initialize and tools/list inspection, displaying discovered tool schemas and connection latency.',
          ),
          bullet(
            'Zero-Secret Cloud Storage',
            'Non-secret connector metadata (endpoint URL, transport, scope binding, discovered tools) is stored in Firestore per scope or workspace-wide (ALL), while Bearer/API key tokens remain strictly in client-local browser storage and are forwarded transiently per request.',
          ),
          bullet(
            'Automated Lead Merge & Execution Audit',
            'Running an MCP tool on a lead automatically extracts newly discovered emails, phones, contacts, CRM external URLs, and optional lifecycle stage updates, merges them onto the lead record, and logs a permanent audit entry under leads/{leadId}/mcpExecutions.',
          ),

          // ==================== SECTION 6: AI WORKSPACE ASSISTANT ====================
          h1('6. Vantage — Built-In AI Workspace Assistant (Multi-Persona Chat)'),
          p(
            'Accessible from any screen via the top-bar Vantage button or floating launcher, Vantage provides a conversational copilot grounded in live scope metrics, rules, sources, leads, and permissions.',
          ),
          styledTable(
            ['Action Category', 'Supported Assistant Actions', 'Safety & Confirmation Control'],
            [
              [
                'Navigation & Scope Context',
                'Navigate to any permitted view with pre-applied filters; switch active scope.',
                'Instant execution; restricted tabs hidden for non-admins.',
              ],
              [
                'Scope & Rule Configuration',
                'Update scope settings (daily email target, max leads, AI mode, audiences, prompt context), add/toggle/edit gate rules, add custom sources.',
                'Requires Scope Admin or Super Admin permission on the active scope.',
              ],
              [
                'Pipeline & Outreach Ops',
                'Launch daily or manual-domain harvesting batches, enrich pending qualified leads, download Excel lead reports.',
                'High-impact pipeline/enrichment actions always require explicit user confirmation.',
              ],
              [
                'Team Access Governance',
                'Grant or update Super Admin, Tech User, or Business User access per scope; revoke user access.',
                'Strictly Super Admin only; confirmation required; non-super-admins always scoped.',
              ],
              [
                'Sandboxed Code & App Editing',
                'Inspect project files, propose architecture/UI improvements, apply targeted file edits or create new modules inside src/ and server/ with 1-click file revert.',
                'Strictly verified Tech User or Super Admin only; protected security modules blocked; confirmation required before writes.',
              ],
            ],
            [24, 44, 32],
          ),

          // ==================== SECTION 7: RBAC & ROLE SWITCHING ====================
          h1('7. Role-Based Access Control (RBAC), Personas & Live Role Switching'),
          p(
            'Jio Vantage enforces strict Google-authenticated, email-keyed RBAC at both the Firestore Security Rules layer and the Express API layer. Normalized email ID is the primary key for every access record: updating an existing user logically supersedes conflicting prior rights (given vs. taken) with a live diff preview. Only Super Admins hold All Scopes visibility; all other active users work in their assigned scope(s) and can create and run their own new scopes.',
          ),

          h2('7.1 Three-Tier Persona & Capability Matrix'),
          styledTable(
            ['Capability', 'Super Admin', 'Tech User', 'Business User'],
            [
              ['Scope Visibility', 'All Scopes (current & future)', 'Assigned scope(s) + own created scopes', 'Assigned scope(s) + own created scopes'],
              ['Live App Features (View / Run / Export)', 'Full access', 'Per assigned scope role + full control on own scopes', 'Per assigned scope role + full control on own scopes'],
              ['Scope Config, Rules & Sources', 'All scopes', 'If Scope Admin or Scope Owner', 'If Scope Admin or Scope Owner'],
              ['Create & Run Own New Scopes', 'Yes', 'Yes', 'Yes'],
              ['AI Settings & Team Access Management', 'Yes (UI & Vantage)', 'No', 'No'],
              ['Code Inspection & File Editing via Vantage', 'Yes (sandboxed src/ & server/)', 'Yes (sandboxed src/ & server/)', 'Strictly Disabled (Live App Only)'],
              ['Switchable Working Roles', 'All 3 (Super Admin, Tech, Business)', 'Tech + Business (if enabled) or Tech Only', 'Business Only'],
            ],
            [30, 23, 24, 23],
          ),

          h2('7.2 Live Working Role Switcher (Strict Step-Down)'),
          bullet(
            'Switch Anywhere in One Click',
            'Users granted multiple roles (Super Admins automatically hold all 3; Tech Users can be granted Tech + Business) can switch their active working persona from the Top Header Bar, Sidebar Account Footer, or directly inside Vantage.',
          ),
          bullet(
            'Instant UI & Server Enforcement',
            'Stepping down from Super Admin to Tech User or Business User immediately hides Super Admin tabs (Team Access, AI Settings) while preserving Create Scope access and sends the X-Active-Persona header to backend assistant/code APIs. In Business User mode, all code inspection and editing endpoints return HTTP 403.',
          ),
          bullet(
            'Zero Privilege Escalation',
            'Both client state and server-side token verification restrict role switching strictly to the user’s server-verified allowedUserTypes. A Business User can never escalate to Tech User or Super Admin, and Firestore subscriptions remain uninterrupted when stepping down.',
          ),

          // ==================== SECTION 8: AI GOVERNANCE ====================
          h1('8. AI Model Policy, Fallback Governance & Audit Trail'),
          bullet(
            'Selectable Evaluation Depth',
            'Supports three AI evaluation modes per scope: Lite Hybrid (fast deterministic pre-screen + AI audit), Lite Full (full lightweight AI evaluation), and Hydrogen Deep (deep reasoning for complex qualification and assistant tasks).',
          ),
          bullet(
            'Managed Primary + Optional BYOK Fallback',
            'Runs on server-side managed Gemini models by default (Gemini 3.5 Flash-Lite / Gemini 4 Hydrogen) with optional automatic fallback to Gemini or Anthropic Claude using client-stored personal API keys forwarded transiently via request headers (never persisted in Firestore).',
          ),
          bullet(
            'Live AI Health & Model Provenance',
            'The AI Settings console displays live API connectivity, active models, and quota health. Every audited lead, enrichment record, and pipeline run permanently logs activeProvider, activeModel, usedFallback, and modelNotice.',
          ),
          bullet(
            '7-Sheet Immutable Run Audit Trail',
            'Every pipeline execution records granular WORKED, FAILED, and SKIPPED events across 7 audit categories (Run Overview, Lead Master, Discovery Sources, Crawl Evidence, Gate Audit, Lead Enrichment, Lead Contacts) for complete operational transparency.',
          ),

          // ==================== SECTION 9: SECURITY & ARCHITECTURE ====================
          h1('9. Security, Privacy & Technical Architecture'),
          styledTable(
            ['Layer', 'Implementation & Safeguards'],
            [
              [
                'Frontend Application',
                'React 19, TypeScript, Tailwind CSS v4, Lucide icons, URL-synchronized filter hooks, responsive desktop sidebar + mobile bottom navigation drawer.',
              ],
              [
                'Backend API Server',
                'Node.js + Express (`server.ts`) hosting REST endpoints for discovery, crawling, qualification, forum/MCA enrichment, scope architecting, MCP execution, Excel/Word exports, and AI assistant.',
              ],
              [
                'Database & Auth',
                'Firebase Authentication (verified Google Sign-In) + Cloud Firestore with real-time onSnapshot synchronization across scopes, leads, subcollections, runs, rules, connectors, and access grants.',
              ],
              [
                'Firestore Security Rules',
                'Default-deny baseline, verified email checks, per-scope read/write enforcement, strict admin-only All Scopes invariant, immutable audit subcollections, and field-level allowlists on updates.',
              ],
              [
                'Network & Crawling Safety',
                'SSRF protection blocking private/loopback/link-local IPs and non-HTTP protocols, bounded response byte reading, per-request timeouts, and automatic secret redaction on all API error payloads.',
              ],
              [
                'Code Assistant Sandboxing',
                'Server-side Firebase ID token verification via Identity Toolkit + Firestore grant lookup, strict path confinement to src/ and server/ (.ts/.tsx/.css/.json only), symlink escape prevention, and permanent blocklist on core security modules.',
              ],
            ],
            [26, 74],
          ),

          // ==================== SECTION 10: VIEWS & API REFERENCE ====================
          h1('10. Application Views & Backend API Quick Reference'),
          h2('10.1 Workspace Navigation Views (14 Modules)'),
          styledTable(
            ['Section', 'View Name', 'Primary Purpose & Access Level'],
            [
              ['Lead Generation', 'Home', 'Executive scope KPIs, scope lifecycle blueprint, business remarks & conditional FX ROI simulator (All Users).'],
              ['Lead Generation', 'Find Leads (Console)', 'Launch live Daily Batch, Source Harvest, or Manual Domain pipeline runs with real-time progress (Operators & Admins).'],
              ['Lead Generation', 'All Leads (Lead Master)', 'Searchable, filterable lead database with 6-tab Executive Inspector Drawer & enrichment actions (All Users).'],
              ['Lead Generation', 'Contacts & Export', 'Decision-maker directory with MX confidence, LinkedIn profiles, and Excel (.xlsx) export (All Users; export requires Download right).'],
              ['Campaign Setup', 'Target Scopes', 'Overview of accessible harvest scopes, status toggles, and quick scope switching (All Users).'],
              ['Campaign Setup', 'Create Scope', 'AI Scope Architect & manual scope wizard with live URL reachability verification (All Authorized Users).'],
              ['Campaign Setup', 'Scope Overview', 'Scope settings, daily email targets, target audiences, Quality Audit & 1-click Auto-Fix (All Users; edit requires Scope Admin).'],
              ['Campaign Setup', 'Lead Sources', 'Manage 18 built-in directories and custom JSON/HTML/Sitemap/Manual sources (All Users; edit requires Scope Admin).'],
              ['Campaign Setup', 'MCP Connectors', 'Discover, filter, inspect, and manage MCP servers by lead/growth perspective (All Users; edit requires Scope Admin).'],
              ['Review & Settings', 'Needs Review', 'Gate Exceptions queue for TIER_3_REVIEW and excluded leads with audit citations (All Users).'],
              ['Review & Settings', 'Run History', 'Historical pipeline runs and 7-sheet granular Run Audit Trail viewer (All Users).'],
              ['Review & Settings', 'Qualification Rules', 'Create, edit, enable/disable, and restore default ICP, Gate, Exclusion, and Signal rules (Scope Admin & Super Admin).'],
              ['Review & Settings', 'AI Settings', 'System model selection, Gemini/Claude BYOK fallback policy, and live AI health checks (Super Admin).'],
              ['Review & Settings', 'Team Access', 'Grant/update/revoke Google email access, scope assignments, and switchable role modes (Super Admin).'],
            ],
            [20, 24, 56],
          ),

          spacer(140),
          h2('10.2 Core Backend REST API Endpoints'),
          styledTable(
            ['Endpoint', 'Method', 'Responsibility'],
            [
              ['/api/health', 'GET', 'Service liveness & backend readiness check.'],
              ['/api/ai/status', 'GET', 'Live Gemini/Claude model connectivity & health status.'],
              ['/api/scopes/suggest', 'POST', 'AI Scope Architect generating verified scope blueprints from business prompts.'],
              ['/api/scopes/audit-quality', 'POST', 'Deterministic + AI daily-target readiness audit and live URL probing.'],
              ['/api/scopes/generate-improvements', 'POST', 'Generates structured scope improvement plans from remarks & recommendations.'],
              ['/api/pipeline/discover', 'POST', 'Executes built-in directory and custom source harvesting for a scope.'],
              ['/api/pipeline/crawl', 'POST', 'Forensic multi-subpath website crawler with SHA-256 evidence extraction.'],
              ['/api/pipeline/evaluate', 'POST', 'Deterministic pre-screen + AI gate qualification audit.'],
              ['/api/pipeline/enrich', 'POST', 'MCA statutory verification, 8-forum scraping, turnover & LinkedIn contact enrichment.'],
              ['/api/mcp/discover | /inspect | /execute', 'POST', 'Live MCP server discovery, protocol inspection, and per-lead tool execution.'],
              ['/api/assistant/chat', 'POST', 'Persona-verified Vantage AI assistant generating safe, RBAC-filtered workspace actions.'],
              ['/api/assistant/workspace/read | /apply', 'POST', 'Sandboxed code inspection & targeted file edits (verified Tech User / Super Admin only).'],
              ['/api/export/xlsx', 'POST', 'Generates formatted 2-sheet ExcelJS outreach workbook (.xlsx).'],
              ['/api/docs/product-feature-doc', 'GET', 'Generates and downloads this formatted Microsoft Word (.docx) Product Feature Document.'],
            ],
            [36, 12, 52],
          ),
        ],
      },
    ],
  });

  const buffer = await Packer.toBuffer(doc);
  return Buffer.from(buffer);
}
