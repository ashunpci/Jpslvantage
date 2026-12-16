import { CURATED_MCP_CATALOG } from '../src/shared/mcpCatalog.ts';
import type {
  LeadLifecycleStage,
  McpAuthType,
  McpCatalogEntry,
  McpConnectorCategory,
  McpExecuteResponse,
  McpExtractedLeadEnrichment,
  McpInspectResponse,
  McpPerspective,
  McpToolDescriptor,
  ModelPolicyConfig,
} from '../src/shared/types.ts';
import { extractEmails, extractPhones } from './crawler.ts';
import { extractJsonFromModelText, generateWithModelPolicy, Type } from './gemini.ts';
import { assertSafeOutboundUrl, safeFetch } from './ssrf.ts';
import { logTechEvent } from './techLogger.ts';

const MCP_PROTOCOL_VERSION = '2025-03-26';
const OFFICIAL_MCP_REGISTRY_URL = 'https://registry.modelcontextprotocol.io/v0/servers';

const ALLOWED_HEADER_NAME_RE = /^[a-zA-Z0-9-]{2,64}$/;
const VALID_PERSPECTIVES = new Set<McpPerspective>([
  'lead_enrichment',
  'lead_lifecycle',
  'business_growth',
  'full_funnel',
]);
const VALID_STAGES = new Set<LeadLifecycleStage>([
  'NEW',
  'ENRICHING',
  'QUALIFIED',
  'OUTREACH',
  'ENGAGED',
  'PROPOSAL',
  'WON',
  'NURTURE',
  'DISQUALIFIED',
]);

export interface McpConnectionParams {
  endpointUrl: string;
  authType?: McpAuthType;
  authHeaderName?: string;
  authToken?: string;
  timeoutMs?: number;
}

function buildAuthHeaders(params: McpConnectionParams): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    'User-Agent': 'JPSL-LeadHarvest-MCP-Client/1.0',
  };
  const token = String(params.authToken || '').trim();
  if (!token || params.authType === 'none') return headers;

  if (params.authType === 'api_key') {
    const rawHeader = String(params.authHeaderName || 'X-API-Key').trim();
    const safeHeader = ALLOWED_HEADER_NAME_RE.test(rawHeader) ? rawHeader : 'X-API-Key';
    headers[safeHeader] = token;
  } else {
    headers.Authorization = /^Bearer\s+/i.test(token) ? token : `Bearer ${token}`;
  }
  return headers;
}

/**
 * Parses either a standard JSON-RPC response body or a Server-Sent Events (text/event-stream)
 * stream emitted by Streamable HTTP MCP servers.
 */
export function parseMcpRpcBody<T = Record<string, unknown>>(
  rawBody: string,
  contentType = '',
): { result?: T; error?: { code?: number; message?: string } } {
  const trimmed = String(rawBody || '').trim();
  if (!trimmed) return {};

  const looksLikeSse =
    contentType.toLowerCase().includes('text/event-stream') || /^data:/m.test(trimmed);

  if (looksLikeSse) {
    const lines = trimmed.split(/\r?\n/);
    let lastParsed: { result?: T; error?: { code?: number; message?: string } } = {};
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const obj = JSON.parse(payload) as { result?: T; error?: { code?: number; message?: string } };
        if (obj && (obj.result !== undefined || obj.error !== undefined)) {
          lastParsed = obj;
        }
      } catch {
        // Ignore non-JSON SSE control chunks
      }
    }
    return lastParsed;
  }

  try {
    const obj = JSON.parse(trimmed) as { result?: T; error?: { code?: number; message?: string } };
    return obj && typeof obj === 'object' ? obj : {};
  } catch {
    return { error: { message: `Non-JSON MCP response (${trimmed.slice(0, 140)})` } };
  }
}

async function sendMcpJsonRpc<T = Record<string, unknown>>(
  params: McpConnectionParams,
  method: string,
  rpcParams: Record<string, unknown>,
  sessionId?: string,
  id: number | null = 1,
): Promise<{
  parsed: { result?: T; error?: { code?: number; message?: string } };
  sessionId?: string;
  httpStatus: number;
}> {
  const safeUrl = await assertSafeOutboundUrl(params.endpointUrl);
  const headers = buildAuthHeaders(params);
  if (sessionId) {
    headers['Mcp-Session-Id'] = sessionId;
  }

  const payload: Record<string, unknown> = {
    jsonrpc: '2.0',
    method,
    params: rpcParams,
  };
  if (id !== null) payload.id = id;

  const res = await safeFetch(
    safeUrl.toString(),
    {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    },
    params.timeoutMs ?? 12_000,
  );

  const nextSessionId = res.headers.get('mcp-session-id') || sessionId;
  const contentType = res.headers.get('content-type') || '';
  const bodyText = (await res.text()).slice(0, 250_000);

  if (res.status === 202 || (!bodyText.trim() && res.status >= 200 && res.status < 300)) {
    return { parsed: {}, sessionId: nextSessionId, httpStatus: res.status };
  }

  if (res.status < 200 || res.status >= 300) {
    const parsedErr = parseMcpRpcBody<T>(bodyText, contentType);
    const errMsg =
      parsedErr.error?.message ||
      `MCP endpoint returned HTTP ${res.status}${res.status === 401 || res.status === 403 ? ' (check API key / Bearer token)' : ''}`;
    return {
      parsed: { error: { code: res.status, message: errMsg } },
      sessionId: nextSessionId,
      httpStatus: res.status,
    };
  }

  return {
    parsed: parseMcpRpcBody<T>(bodyText, contentType),
    sessionId: nextSessionId,
    httpStatus: res.status,
  };
}

/**
 * Connects to a live MCP server over Streamable HTTP / SSE, runs `initialize` + `tools/list`,
 * and returns discovered tools with their JSON input schemas.
 */
export async function inspectMcpServer(params: McpConnectionParams): Promise<McpInspectResponse> {
  const startedAt = Date.now();
  try {
    await assertSafeOutboundUrl(params.endpointUrl);

    const initRes = await sendMcpJsonRpc<{
      protocolVersion?: string;
      serverInfo?: { name?: string; version?: string };
    }>(
      params,
      'initialize',
      {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'jpsl-lead-harvest-portal', version: '1.0.0' },
      },
      undefined,
      1,
    );

    if (initRes.parsed.error) {
      return {
        ok: false,
        tools: [],
        latencyMs: Date.now() - startedAt,
        message: initRes.parsed.error.message || 'MCP initialize failed.',
      };
    }

    const sessionId = initRes.sessionId;
    // Best-effort initialized notification per MCP spec
    try {
      await sendMcpJsonRpc(params, 'notifications/initialized', {}, sessionId, null);
    } catch {
      // Some stateless MCP gateways omit notification handlers
    }

    const toolsRes = await sendMcpJsonRpc<{
      tools?: Array<{
        name?: string;
        description?: string;
        inputSchema?: Record<string, unknown>;
      }>;
    }>(params, 'tools/list', {}, sessionId, 2);

    if (toolsRes.parsed.error) {
      return {
        ok: false,
        protocolVersion: initRes.parsed.result?.protocolVersion,
        serverName: initRes.parsed.result?.serverInfo?.name,
        serverVersion: initRes.parsed.result?.serverInfo?.version,
        tools: [],
        latencyMs: Date.now() - startedAt,
        message: toolsRes.parsed.error.message || 'Connected, but tools/list failed.',
      };
    }

    const tools: McpToolDescriptor[] = (toolsRes.parsed.result?.tools || [])
      .filter((t) => typeof t?.name === 'string' && t.name.trim().length > 0)
      .slice(0, 40)
      .map((t) => ({
        name: String(t.name).trim().slice(0, 120),
        description: String(t.description || '').trim().slice(0, 300),
        inputSchema:
          t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : undefined,
      }));

    const durationMs = Date.now() - startedAt;
    logTechEvent({
      subsystem: 'mcp',
      source: 'mcp.inspect',
      message: `Inspected MCP server (${tools.length} tool(s))`,
      durationMs,
      details: { endpointUrl: params.endpointUrl, serverName: initRes.parsed.result?.serverInfo?.name, toolsCount: tools.length },
    });

    return {
      ok: true,
      protocolVersion: initRes.parsed.result?.protocolVersion || MCP_PROTOCOL_VERSION,
      serverName: initRes.parsed.result?.serverInfo?.name || 'MCP Server',
      serverVersion: initRes.parsed.result?.serverInfo?.version || '',
      tools,
      latencyMs: durationMs,
      message: `Connected (${tools.length} tool${tools.length === 1 ? '' : 's'} discovered).`,
    };
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    const msg = err instanceof Error ? err.message : 'Could not connect to MCP server.';
    logTechEvent({
      subsystem: 'mcp',
      level: 'error',
      source: 'mcp.inspect',
      message: `MCP inspect failed: ${msg}`,
      durationMs,
      details: { endpointUrl: params.endpointUrl },
    });
    return {
      ok: false,
      tools: [],
      latencyMs: durationMs,
      message: msg,
    };
  }
}

export interface LeadMcpContextInput {
  leadId: string;
  companyName: string;
  domain: string;
  city?: string;
  country?: string;
  legalName?: string;
  cin?: string;
  primaryEmail?: string;
  primaryPhone?: string;
  lifecycleStage?: LeadLifecycleStage | string;
  qualificationTier?: string;
  icpSegment?: string;
  summary?: string;
}

/**
 * Intelligently maps a lead's canonical fields to an MCP tool's JSON inputSchema properties
 * while letting explicit user argument overrides take precedence.
 */
export function buildMcpToolArgumentsForLead(
  lead: LeadMcpContextInput,
  toolSchema?: Record<string, unknown>,
  customOverrides?: Record<string, unknown>,
): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  const website = lead.domain
    ? /^https?:\/\//i.test(lead.domain)
      ? lead.domain
      : `https://${lead.domain}`
    : '';
  const queryText = [lead.companyName, lead.domain, lead.city, lead.country]
    .filter(Boolean)
    .join(' ');

  const properties =
    toolSchema && typeof toolSchema.properties === 'object' && toolSchema.properties !== null
      ? (toolSchema.properties as Record<string, Record<string, unknown>>)
      : null;

  if (properties && Object.keys(properties).length > 0) {
    for (const [key, propSchema] of Object.entries(properties)) {
      const lower = key.toLowerCase();
      const propType = String(propSchema?.type || '').toLowerCase();
      if (propType === 'number' || propType === 'integer' || propType === 'boolean') continue;

      if (/^(url|website|homepage|site_url|company_url|target_url)$/.test(lower)) {
        if (website) args[key] = website;
      } else if (/domain/.test(lower)) {
        if (lead.domain) args[key] = lead.domain;
      } else if (/company|organization|org_name|account|business|lead_name/.test(lower)) {
        if (lead.companyName) args[key] = lead.companyName;
      } else if (/legal_name/.test(lower)) {
        if (lead.legalName || lead.companyName) args[key] = lead.legalName || lead.companyName;
      } else if (/email/.test(lower)) {
        if (lead.primaryEmail) args[key] = lead.primaryEmail;
      } else if (/phone/.test(lower)) {
        if (lead.primaryPhone) args[key] = lead.primaryPhone;
      } else if (/city/.test(lower)) {
        if (lead.city) args[key] = lead.city;
      } else if (/country/.test(lower)) {
        if (lead.country) args[key] = lead.country;
      } else if (/stage|status|lifecycle/.test(lower)) {
        if (lead.lifecycleStage) args[key] = lead.lifecycleStage;
      } else if (/cin|registration/.test(lower)) {
        if (lead.cin) args[key] = lead.cin;
      } else if (/query|search|prompt|q|topic|keyword/.test(lower)) {
        if (queryText) args[key] = queryText;
      } else if (/note|summary|description|body|message|text/.test(lower)) {
        args[key] =
          lead.summary ||
          `${lead.companyName} (${lead.domain}) — Stage: ${lead.lifecycleStage || 'NEW'}`;
      }
    }
  } else {
    // Generic fallback payload when tool schema was not provided
    if (lead.domain) args.domain = lead.domain;
    if (website) args.url = website;
    if (lead.companyName) args.company = lead.companyName;
    if (queryText) args.query = queryText;
  }

  if (customOverrides && typeof customOverrides === 'object') {
    for (const [k, v] of Object.entries(customOverrides)) {
      if (v !== undefined && v !== '') {
        args[k] = v;
      }
    }
  }
  return args;
}

/**
 * Extracts normalized lead enrichment signals (emails, phones, contacts, CRM external URLs,
 * lifecycle hints, and concise summary) from an arbitrary MCP `tools/call` output.
 */
export function extractEnrichmentFromMcpOutput(
  rawText: string,
  structuredObj?: unknown,
): McpExtractedLeadEnrichment {
  const combinedText = [
    rawText,
    structuredObj ? JSON.stringify(structuredObj) : '',
  ]
    .filter(Boolean)
    .join('\n');

  const emails = extractEmails(combinedText).slice(0, 12);
  const phones = extractPhones(combinedText).slice(0, 8);

  const contacts: McpExtractedLeadEnrichment['contacts'] = [];
  const seenContactEmails = new Set<string>();

  const scanContactsFromObject = (node: unknown, depth = 0) => {
    if (!node || depth > 4 || contacts.length >= 8) return;
    if (Array.isArray(node)) {
      for (const item of node.slice(0, 20)) scanContactsFromObject(item, depth + 1);
      return;
    }
    if (typeof node === 'object') {
      const rec = node as Record<string, unknown>;
      const nameVal = String(
        rec.fullName || rec.full_name || rec.name || rec.contact_name || '',
      ).trim();
      const emailVal = String(rec.email || rec.work_email || rec.email_address || '').trim();
      const titleVal = String(rec.title || rec.job_title || rec.role || rec.designation || '').trim();
      const phoneVal = String(rec.phone || rec.mobile || rec.phone_number || '').trim();
      const linkedinVal = String(rec.linkedin_url || rec.linkedin || '').trim();

      if (nameVal && (emailVal || titleVal || linkedinVal) && nameVal.length <= 100) {
        const key = (emailVal || nameVal).toLowerCase();
        if (!seenContactEmails.has(key)) {
          seenContactEmails.add(key);
          contacts.push({
            fullName: nameVal.slice(0, 120),
            rawTitle: titleVal.slice(0, 120),
            email: emailVal.slice(0, 180),
            phone: phoneVal.slice(0, 60),
            linkedinUrl: /^https?:\/\//i.test(linkedinVal) ? linkedinVal.slice(0, 400) : '',
          });
        }
      }
      for (const val of Object.values(rec)) {
        if (val && typeof val === 'object') scanContactsFromObject(val, depth + 1);
      }
    }
  };

  if (structuredObj) {
    scanContactsFromObject(structuredObj);
  } else {
    try {
      const maybeJson = JSON.parse(rawText);
      scanContactsFromObject(maybeJson);
    } catch {
      // Plain text response; regex extraction above already captured emails & phones
    }
  }

  // Detect any CRM deal/contact URL returned by CRM MCP connectors
  let crmExternalUrl = '';
  const crmUrlMatch = combinedText.match(
    /https:\/\/[a-z0-9.-]*(?:hubspot|salesforce|lightning\.force|pipedrive|attio|zoho|notion|stripe|cal)\.com\/[^\s"'<>)]{4,240}/i,
  );
  if (crmUrlMatch?.[0]) {
    crmExternalUrl = crmUrlMatch[0].replace(/[.,;)]+$/, '');
  }

  let suggestedLifecycleStage: LeadLifecycleStage | undefined;
  if (structuredObj && typeof structuredObj === 'object' && !Array.isArray(structuredObj)) {
    const rec = structuredObj as Record<string, unknown>;
    const rawStage = String(
      rec.suggestedLifecycleStage || rec.lifecycleStage || rec.lifecycle_stage || rec.stage || '',
    )
      .trim()
      .toUpperCase();
    const validStageSet = new Set<LeadLifecycleStage>([
      'NEW',
      'ENRICHING',
      'QUALIFIED',
      'OUTREACH',
      'ENGAGED',
      'PROPOSAL',
      'WON',
      'NURTURE',
      'DISQUALIFIED',
    ]);
    if (validStageSet.has(rawStage as LeadLifecycleStage)) {
      suggestedLifecycleStage = rawStage as LeadLifecycleStage;
    }
  }
  if (!suggestedLifecycleStage) {
    if (/deal_created|opportunity_created|proposal_sent|invoice_created/i.test(combinedText)) {
      suggestedLifecycleStage = 'PROPOSAL';
    } else if (/meeting_booked|booking_confirmed|replied/i.test(combinedText)) {
      suggestedLifecycleStage = 'ENGAGED';
    } else if (/added_to_sequence|campaign_enrolled|email_sent/i.test(combinedText)) {
      suggestedLifecycleStage = 'OUTREACH';
    }
  }

  const cleanSnippet = rawText.replace(/\s+/g, ' ').trim().slice(0, 360);
  const summaryParts: string[] = [];
  if (emails.length > 0) summaryParts.push(`${emails.length} email(s)`);
  if (phones.length > 0) summaryParts.push(`${phones.length} phone(s)`);
  if (contacts.length > 0) summaryParts.push(`${contacts.length} contact(s)`);
  if (crmExternalUrl) summaryParts.push('CRM record linked');

  const summaryAppend =
    summaryParts.length > 0
      ? `MCP enriched: ${summaryParts.join(', ')}. ${cleanSnippet.slice(0, 180)}`.trim()
      : cleanSnippet;

  return {
    emails,
    phones,
    contacts,
    summaryAppend: summaryAppend.slice(0, 450),
    crmExternalUrl,
    suggestedLifecycleStage,
  };
}

/**
 * Executes a real MCP `tools/call` invocation against a connected MCP server for a specific lead.
 */
export async function executeMcpToolForLead(params: {
  connection: McpConnectionParams;
  toolName: string;
  lead: LeadMcpContextInput;
  toolSchema?: Record<string, unknown>;
  customArgs?: Record<string, unknown>;
}): Promise<McpExecuteResponse> {
  const startedAt = Date.now();
  const cleanToolName = String(params.toolName || '').trim();
  if (!cleanToolName) {
    return {
      ok: false,
      toolName: '',
      durationMs: 0,
      summary: 'No MCP tool selected.',
      rawContentText: '',
      extracted: { emails: [], phones: [], contacts: [], summaryAppend: '', crmExternalUrl: '' },
      error: 'Please select an MCP tool name to execute.',
    };
  }

  try {
    await assertSafeOutboundUrl(params.connection.endpointUrl);

    const initRes = await sendMcpJsonRpc(
      params.connection,
      'initialize',
      {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'jpsl-lead-harvest-portal', version: '1.0.0' },
      },
      undefined,
      1,
    );
    if (initRes.parsed.error) {
      throw new Error(initRes.parsed.error.message || 'MCP initialize failed.');
    }

    const sessionId = initRes.sessionId;
    try {
      await sendMcpJsonRpc(params.connection, 'notifications/initialized', {}, sessionId, null);
    } catch {
      // Optional for stateless gateways
    }

    const toolArgs = buildMcpToolArgumentsForLead(
      params.lead,
      params.toolSchema,
      params.customArgs,
    );

    const callRes = await sendMcpJsonRpc<{
      content?: Array<{ type?: string; text?: string; data?: unknown }>;
      structuredContent?: unknown;
      isError?: boolean;
    }>(
      params.connection,
      'tools/call',
      {
        name: cleanToolName,
        arguments: toolArgs,
      },
      sessionId,
      2,
    );

    if (callRes.parsed.error) {
      throw new Error(callRes.parsed.error.message || `MCP tool ${cleanToolName} failed.`);
    }

    const result = callRes.parsed.result || {};
    const contentBlocks = Array.isArray(result.content) ? result.content : [];
    const textBlocks = contentBlocks
      .map((b) => (typeof b.text === 'string' ? b.text : b.data ? JSON.stringify(b.data) : ''))
      .filter(Boolean);
    const rawContentText =
      textBlocks.join('\n').trim() ||
      (result.structuredContent ? JSON.stringify(result.structuredContent, null, 2) : '') ||
      JSON.stringify(result);

    if (result.isError) {
      return {
        ok: false,
        toolName: cleanToolName,
        durationMs: Date.now() - startedAt,
        summary: rawContentText.slice(0, 400) || `Tool ${cleanToolName} reported an error.`,
        rawContentText: rawContentText.slice(0, 8000),
        extracted: { emails: [], phones: [], contacts: [], summaryAppend: '', crmExternalUrl: '' },
        error: rawContentText.slice(0, 400),
      };
    }

    const extracted = extractEnrichmentFromMcpOutput(rawContentText, result.structuredContent);
    const summary =
      extracted.summaryAppend ||
      `Executed ${cleanToolName} successfully (${rawContentText.length} chars returned).`;
    const durationMs = Date.now() - startedAt;

    logTechEvent({
      subsystem: 'mcp',
      source: 'mcp.execute',
      message: `Executed MCP tool ${cleanToolName} for ${params.lead.domain || params.lead.companyName}`,
      durationMs,
      leadId: params.lead.leadId,
      domain: params.lead.domain,
      details: {
        endpointUrl: params.connection.endpointUrl,
        emails: extracted.emails.length,
        phones: extracted.phones.length,
        contacts: extracted.contacts.length,
      },
    });

    return {
      ok: true,
      toolName: cleanToolName,
      durationMs,
      summary: summary.slice(0, 500),
      rawContentText: rawContentText.slice(0, 8000),
      extracted,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'MCP execution failed.';
    const durationMs = Date.now() - startedAt;
    logTechEvent({
      subsystem: 'mcp',
      level: 'error',
      source: 'mcp.execute',
      message: `MCP tool ${cleanToolName} failed: ${msg}`,
      durationMs,
      leadId: params.lead.leadId,
      domain: params.lead.domain,
      details: { endpointUrl: params.connection.endpointUrl },
    });
    return {
      ok: false,
      toolName: cleanToolName,
      durationMs,
      summary: msg.slice(0, 400),
      rawContentText: '',
      extracted: { emails: [], phones: [], contacts: [], summaryAppend: '', crmExternalUrl: '' },
      error: msg.slice(0, 400),
    };
  }
}

const LEAD_GROWTH_RELEVANCE_RE =
  /\b(lead|crm|sales|enrich|contact|email|outreach|prospect|hubspot|salesforce|pipedrive|zoho|attio|apollo|clay|hunter|clearbit|zoominfo|lusha|linkedin|scrape|crawl|firecrawl|exa|tavily|apify|stripe|razorpay|billing|revenue|marketing|seo|ahrefs|semrush|analytics|posthog|mixpanel|amplitude|calendar|cal\.com|calendly|meeting|slack|notion|zapier|make|n8n|pipedream|whatsapp|twilio|resend|mailchimp|sendgrid|intercom|zendesk|support|growth|company|registry|kyb|compliance|invoice)\b/i;

function classifyPerspectiveFromText(text: string): {
  perspective: McpPerspective;
  category: McpConnectorCategory;
  stages: LeadLifecycleStage[];
  outcomes: string[];
} {
  const lower = text.toLowerCase();
  if (/hubspot|salesforce|pipedrive|zoho|attio|crm|deal|pipeline/.test(lower)) {
    return {
      perspective: 'lead_lifecycle',
      category: 'CRM & Pipeline Management',
      stages: ['QUALIFIED', 'OUTREACH', 'ENGAGED', 'PROPOSAL', 'WON', 'NURTURE'],
      outcomes: ['CRM Pipeline Sync', 'Meeting & Conversion Lift'],
    };
  }
  if (/outreach|sequence|email|resend|sendgrid|mailchimp|instantly|smartlead|whatsapp|sms/.test(lower)) {
    return {
      perspective: 'lead_lifecycle',
      category: 'Outreach & Email Automation',
      stages: ['QUALIFIED', 'OUTREACH', 'ENGAGED', 'NURTURE'],
      outcomes: ['Outbound Velocity', 'Meeting & Conversion Lift'],
    };
  }
  if (/calendar|calendly|cal\.com|meeting|booking|schedule/.test(lower)) {
    return {
      perspective: 'lead_lifecycle',
      category: 'Meetings & Scheduling',
      stages: ['OUTREACH', 'ENGAGED', 'PROPOSAL'],
      outcomes: ['Meeting & Conversion Lift'],
    };
  }
  if (/stripe|razorpay|billing|invoice|revenue|subscription|analytics|posthog|mixpanel|growth/.test(lower)) {
    return {
      perspective: 'business_growth',
      category: 'Revenue, Billing & Analytics',
      stages: ['PROPOSAL', 'WON', 'NURTURE'],
      outcomes: ['Revenue & Retention Growth'],
    };
  }
  if (/seo|ahrefs|semrush|keyword|backlink|content|ads|marketing/.test(lower)) {
    return {
      perspective: 'business_growth',
      category: 'SEO, Content & Marketing',
      stages: ['ENRICHING', 'QUALIFIED', 'OUTREACH', 'PROPOSAL'],
      outcomes: ['SEO & Demand Generation', 'Company & Market Intelligence'],
    };
  }
  if (/zapier|make|n8n|pipedream|workflow|automation/.test(lower)) {
    return {
      perspective: 'full_funnel',
      category: 'CRM & Pipeline Management',
      stages: ['NEW', 'ENRICHING', 'QUALIFIED', 'OUTREACH', 'ENGAGED', 'PROPOSAL', 'WON'],
      outcomes: ['CRM Pipeline Sync', 'Outbound Velocity', 'Revenue & Retention Growth'],
    };
  }
  if (/registry|kyb|kyc|mca|compliance|opencorporates|credit/.test(lower)) {
    return {
      perspective: 'lead_enrichment',
      category: 'Compliance & Corporate Registry',
      stages: ['ENRICHING', 'QUALIFIED', 'PROPOSAL'],
      outcomes: ['Compliance & Risk Checks', 'Company & Market Intelligence'],
    };
  }
  if (/crawl|scrape|search|firecrawl|exa|tavily|apify|browser/.test(lower)) {
    return {
      perspective: 'lead_enrichment',
      category: 'Web Research & Intelligence',
      stages: ['NEW', 'ENRICHING', 'QUALIFIED'],
      outcomes: ['Company & Market Intelligence', 'Contact & Email Coverage'],
    };
  }
  return {
    perspective: 'lead_enrichment',
    category: 'Lead & Contact Enrichment',
    stages: ['NEW', 'ENRICHING', 'QUALIFIED'],
    outcomes: ['Contact & Email Coverage', 'Company & Market Intelligence'],
  };
}

/**
 * Queries the live official MCP Registry (registry.modelcontextprotocol.io) and filters results
 * strictly for Lead Enrichment, Lead Lifecycle, or Business Growth relevance.
 */
async function searchOfficialMcpRegistry(
  query: string,
  perspectiveFilter?: 'ALL' | McpPerspective,
): Promise<McpCatalogEntry[]> {
  try {
    const url = new URL(OFFICIAL_MCP_REGISTRY_URL);
    if (query.trim()) {
      url.searchParams.set('search', query.trim().slice(0, 80));
    }
    url.searchParams.set('limit', '25');

    const res = await safeFetch(
      url.toString(),
      { headers: { Accept: 'application/json', 'User-Agent': 'JPSL-LeadHarvest-MCP-Discovery/1.0' } },
      6500,
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      servers?: Array<{
        server?: {
          name?: string;
          title?: string;
          description?: string;
          websiteUrl?: string;
          repository?: { url?: string };
          remotes?: Array<{ type?: string; url?: string }>;
        };
      }>;
    };

    const rows = Array.isArray(data?.servers) ? data.servers : [];
    const results: McpCatalogEntry[] = [];
    const seenEndpoints = new Set<string>();

    for (const row of rows) {
      const srv = row?.server;
      if (!srv || !srv.name) continue;
      const remote = (srv.remotes || []).find(
        (r) =>
          typeof r?.url === 'string' &&
          /^https?:\/\//i.test(r.url) &&
          !r.url.includes('{') &&
          !r.url.includes('localhost'),
      );
      if (!remote?.url) continue;

      const textBlob = `${srv.title || srv.name} ${srv.description || ''}`;
      if (!LEAD_GROWTH_RELEVANCE_RE.test(textBlob)) continue;

      const classified = classifyPerspectiveFromText(textBlob);
      if (
        perspectiveFilter &&
        perspectiveFilter !== 'ALL' &&
        classified.perspective !== perspectiveFilter &&
        classified.perspective !== 'full_funnel'
      ) {
        continue;
      }

      const normEndpoint = remote.url.trim().toLowerCase().replace(/\/+$/, '');
      if (seenEndpoints.has(normEndpoint)) continue;
      seenEndpoints.add(normEndpoint);

      const cleanName = (srv.title || srv.name.split('/').pop() || srv.name).trim();
      const provider = srv.name.includes('/') ? srv.name.split('/')[0] : cleanName;

      results.push({
        catalogId: `reg_${srv.name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60)}`,
        name: cleanName.slice(0, 120),
        provider: provider.slice(0, 80),
        description: String(srv.description || 'Official MCP Registry server for lead & growth workflows.').slice(0, 320),
        defaultEndpointUrl: remote.url.trim(),
        docsUrl: srv.websiteUrl || srv.repository?.url || 'https://registry.modelcontextprotocol.io',
        transport: remote.type?.toLowerCase().includes('sse') ? 'sse' : 'streamable_http',
        authType: 'bearer',
        authHeaderName: 'Authorization',
        perspective: classified.perspective,
        category: classified.category,
        lifecycleStages: classified.stages,
        growthOutcomes: classified.outcomes,
        sampleTools: [],
        recommendedFor: `Discovered live from Official MCP Registry for ${classified.category}.`,
        sourceOrigin: 'mcp_registry',
        verifiedOfficial: true,
      });
    }

    return results.slice(0, 10);
  } catch {
    return [];
  }
}

const DISCOVER_MCP_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    connectors: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          name: { type: Type.STRING },
          provider: { type: Type.STRING },
          description: { type: Type.STRING },
          defaultEndpointUrl: { type: Type.STRING },
          docsUrl: { type: Type.STRING },
          authType: { type: Type.STRING },
          perspective: { type: Type.STRING },
          lifecycleStages: { type: Type.ARRAY, items: { type: Type.STRING } },
          growthOutcomes: { type: Type.ARRAY, items: { type: Type.STRING } },
          sampleTools: { type: Type.ARRAY, items: { type: Type.STRING } },
          recommendedFor: { type: Type.STRING },
        },
        required: ['name', 'provider', 'description', 'defaultEndpointUrl', 'docsUrl', 'perspective'],
      },
    },
  },
  required: ['connectors'],
};

/**
 * Discovers MCP connectors tailored specifically for Lead Enrichment, Lead Lifecycle Management,
 * or Business Growth perspectives by combining:
 * 1. Curated verified catalog matches
 * 2. Live Official MCP Registry search (registry.modelcontextprotocol.io)
 * 3. Optional Google Search-grounded Gemini discovery for niche queries
 */
export async function discoverMcpConnectorsLive(params: {
  query: string;
  perspective?: 'ALL' | McpPerspective;
  lifecycleStage?: 'ALL' | LeadLifecycleStage;
  growthOutcome?: string;
  includeLiveWebSearch?: boolean;
  modelPolicy?: Partial<ModelPolicyConfig>;
  fallbackApiKey?: string;
}): Promise<{
  connectors: McpCatalogEntry[];
  registryCount: number;
  webDiscoveredCount: number;
}> {
  const q = String(params.query || '').trim();
  const perspective = params.perspective || 'ALL';
  const stage = params.lifecycleStage || 'ALL';
  const outcome = String(params.growthOutcome || '').trim();

  // 1. Live Official MCP Registry query
  const registryMatches = await searchOfficialMcpRegistry(
    q || (perspective === 'business_growth' ? 'analytics' : perspective === 'lead_lifecycle' ? 'crm' : 'lead'),
    perspective,
  );

  // 2. Optional Google Search-grounded Gemini discovery for custom/niche queries
  let webMatches: McpCatalogEntry[] = [];
  if (params.includeLiveWebSearch && (q.length >= 2 || perspective !== 'ALL')) {
    try {
      const searchPrompt = `Find 4 to 6 REAL, existing Model Context Protocol (MCP) remote HTTP servers specifically useful for B2B/B2C lead enrichment, lead lifecycle management, CRM operations, or business growth.
User Query: "${q || 'lead enrichment, CRM lifecycle, and business growth MCP servers'}"
Target Perspective: ${perspective}
Target Lifecycle Stage: ${stage}
Target Business Growth Goal: ${outcome || 'Any'}

Rules:
- Only return REAL, published remote MCP servers (hosted HTTPS endpoints or official vendor MCP servers). Never invent fake domains or localhost URLs.
- Every connector must genuinely help with Lead Enrichment, Lead Lifecycle Management, or Business Growth (skip generic coding/gaming/personal-OS MCP servers).
- perspective MUST be one of: lead_enrichment, lead_lifecycle, business_growth, full_funnel.
- authType MUST be one of: none, bearer, api_key.
- lifecycleStages items MUST be from: NEW, ENRICHING, QUALIFIED, OUTREACH, ENGAGED, PROPOSAL, WON, NURTURE, DISQUALIFIED.`;

      const aiRes = await generateWithModelPolicy({
        prompt: searchPrompt,
        systemInstruction:
          'You are an MCP ecosystem researcher focused strictly on B2B lead generation, CRM lifecycle operations, and business growth integrations. Return strictly valid JSON.',
        responseSchema: DISCOVER_MCP_SCHEMA,
        expectJson: true,
        aiMode: 'lite_full',
        useSearchGrounding: true,
        modelPolicy: params.modelPolicy,
        fallbackApiKey: params.fallbackApiKey,
        timeoutMs: 18_000,
      });

      const parsed = extractJsonFromModelText<{
        connectors?: Array<{
          name?: string;
          provider?: string;
          description?: string;
          defaultEndpointUrl?: string;
          docsUrl?: string;
          authType?: string;
          perspective?: string;
          lifecycleStages?: string[];
          growthOutcomes?: string[];
          sampleTools?: string[];
          recommendedFor?: string;
        }>;
      }>(aiRes.text);

      for (const c of (parsed?.connectors || []).slice(0, 6)) {
        const endpoint = String(c.defaultEndpointUrl || '').trim();
        if (!/^https:\/\//i.test(endpoint) || /localhost|example\.com|127\.0\.0\.1/i.test(endpoint)) {
          continue;
        }
        const rawPersp = String(c.perspective || '').trim() as McpPerspective;
        const classified = classifyPerspectiveFromText(`${c.name || ''} ${c.description || ''}`);
        const finalPersp = VALID_PERSPECTIVES.has(rawPersp) ? rawPersp : classified.perspective;
        const validStages = (Array.isArray(c.lifecycleStages) ? c.lifecycleStages : [])
          .map((s) => String(s || '').trim().toUpperCase() as LeadLifecycleStage)
          .filter((s) => VALID_STAGES.has(s));

        webMatches.push({
          catalogId: `web_${String(c.name || 'mcp').toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 50)}`,
          name: String(c.name || 'MCP Server').trim().slice(0, 120),
          provider: String(c.provider || 'Community').trim().slice(0, 80),
          description: String(c.description || '').trim().slice(0, 320),
          defaultEndpointUrl: endpoint.slice(0, 500),
          docsUrl: /^https?:\/\//i.test(String(c.docsUrl || ''))
            ? String(c.docsUrl).trim().slice(0, 400)
            : endpoint.slice(0, 400),
          transport: 'streamable_http',
          authType:
            c.authType === 'none' || c.authType === 'api_key' ? c.authType : 'bearer',
          authHeaderName: c.authType === 'api_key' ? 'X-API-Key' : 'Authorization',
          perspective: finalPersp,
          category: classified.category,
          lifecycleStages: validStages.length > 0 ? validStages : classified.stages,
          growthOutcomes:
            Array.isArray(c.growthOutcomes) && c.growthOutcomes.length > 0
              ? c.growthOutcomes.map((g) => String(g).trim()).filter(Boolean).slice(0, 4)
              : classified.outcomes,
          sampleTools: Array.isArray(c.sampleTools)
            ? c.sampleTools.map((t) => String(t).trim()).filter(Boolean).slice(0, 6)
            : [],
          recommendedFor: String(
            c.recommendedFor || `Discovered via live web search for "${q || perspective}".`,
          ).slice(0, 220),
          sourceOrigin: 'web_discovered',
        });
      }
    } catch {
      webMatches = [];
    }
  }

  // Deduplicate against curated catalog by normalized endpoint / provider+name
  const curatedKeys = new Set(
    CURATED_MCP_CATALOG.map((c) => c.defaultEndpointUrl.toLowerCase().replace(/\/+$/, '')),
  );
  const deduped: McpCatalogEntry[] = [];
  const seenKeys = new Set<string>(curatedKeys);

  for (const item of [...registryMatches, ...webMatches]) {
    const key = item.defaultEndpointUrl.toLowerCase().replace(/\/+$/, '');
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    deduped.push(item);
  }

  logTechEvent({
    subsystem: 'mcp',
    source: 'mcp.discover',
    message: `MCP connector search "${q || perspective}" returned ${deduped.length} connector(s)`,
    details: { registryCount: registryMatches.length, webDiscoveredCount: webMatches.length },
  });

  return {
    connectors: deduped,
    registryCount: registryMatches.length,
    webDiscoveredCount: webMatches.length,
  };
}
