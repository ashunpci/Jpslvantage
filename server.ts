import 'dotenv/config';
import ExcelJS from 'exceljs';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import child_process from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILTIN_DISCOVERY_SOURCES } from './src/shared/catalog.ts';
import { normalizePersonalApiKey, redactSecret } from './src/shared/keyFormats.ts';
import {
  parseUploadedLeadRows,
  parseUploadedLeadsText,
} from './src/shared/leadUploadParser.ts';
import type {
  AiEvaluationMode,
  CrawledPageData,
  CustomSourceRecord,
  DiscoveryScopeContext,
  FallbackProvider,
  GateRuleRecord,
  LeadContactRecord,
  LeadMasterRecord,
  ModelPolicyConfig,
} from './src/shared/types.ts';
import { crawlDomainForensic } from './server/crawler.ts';
import { discoverCandidates, runCustomSourceWithMeta } from './server/discovery.ts';
import { enrichQualifiedLead } from './server/enricher.ts';
import { evaluateLeadGates } from './server/evaluator.ts';
import { buildExportWorkbook } from './server/exporter.ts';
import { buildProductFeatureDocBuffer } from './server/productDocGenerator.ts';
import { checkAiModelHealth, testPersonalFallbackKey } from './server/gemini.ts';
import {
  auditScopeQualityLive,
  generateScopeBlueprintFromPrompt,
  generateScopeImprovements,
} from './server/scopeArchitect.ts';
import {
  discoverMcpConnectorsLive,
  executeMcpToolForLead,
  inspectMcpServer,
} from './server/mcpClient.ts';
import { runScopeAssistantChat } from './server/assistant.ts';
import {
  applySafeWorkspaceEdit,
  listEditableWorkspaceFiles,
  readSafeWorkspaceFile,
  verifyWorkspaceCaller,
} from './server/workspaceAccess.ts';
import { runSingleTinyFishDiagnostic } from './server/tinyfish.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3000;

function extractFallbackKey(req: Request): string {
  const headerVal = req.headers['x-fallback-api-key'];
  const rawHeader = Array.isArray(headerVal) ? headerVal[0] : headerVal;
  const bodyKey =
    req.body && typeof req.body === 'object' && typeof req.body.fallbackApiKey === 'string'
      ? req.body.fallbackApiKey
      : '';
  return normalizePersonalApiKey(rawHeader || bodyKey || '');
}

function extractMcpAuthToken(req: Request): string {
  const headerVal = req.headers['x-mcp-auth-token'];
  const rawHeader = Array.isArray(headerVal) ? headerVal[0] : headerVal;
  return typeof rawHeader === 'string' ? rawHeader.trim().slice(0, 2000) : '';
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '6mb' }));

  // Ensure API responses are never cached by intermediaries or browsers
  app.use('/api', (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });

  // --- API Routes ---

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, service: 'harvesting-operations-portal', timestamp: new Date().toISOString() });
  });

  app.get('/api/ai/status', async (req: Request, res: Response) => {
    try {
      const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const status = await checkAiModelHealth(refresh);
      res.json(status);
    } catch (err) {
      res.status(500).json({
        error: redactSecret(err instanceof Error ? err.message : String(err)),
      });
    }
  });

  app.post('/api/ai/test-fallback', async (req: Request, res: Response) => {
    const apiKey = extractFallbackKey(req);
    try {
      const provider: FallbackProvider = req.body?.provider === 'claude' ? 'claude' : 'gemini';
      const model =
        typeof req.body?.model === 'string' && req.body.model.trim()
          ? req.body.model.trim()
          : provider === 'claude'
            ? 'claude-haiku-4-5-20251001'
            : 'gemini-4-hydrogen';

      const result = await testPersonalFallbackKey({ provider, model, apiKey });
      res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      res.status(500).json({
        ok: false,
        message: redactSecret(err instanceof Error ? err.message : String(err), [apiKey]),
      });
    }
  });

  app.post('/api/git/push', async (req: Request, res: Response) => {
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    const repoUrl =
      typeof req.body?.repoUrl === 'string' && req.body.repoUrl.trim()
        ? req.body.repoUrl.trim()
        : 'https://github.com/ashunpci/Jpslvantage.git';

    if (!token) {
      res.status(400).json({ ok: false, message: 'Please enter a valid GitHub Personal Access Token.' });
      return;
    }

    try {
      let authenticatedUrl = repoUrl;
      if (repoUrl.startsWith('https://')) {
        authenticatedUrl = repoUrl.replace('https://', `https://${token}@`);
      }

      const cwd = path.resolve(__dirname);
      const run = (cmd: string) => {
        try {
          return child_process.execSync(cmd, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (e: any) {
          throw new Error(e.stderr || e.message || String(e));
        }
      };

      run('git config user.email "developer@ai.studio"');
      run('git config user.name "AI Studio Developer"');
      run('git config --global --add safe.directory /app/applet');
      run('git remote remove origin || true');
      run(`git remote add origin "${authenticatedUrl}"`);
      run('git branch -M main');
      run('git add .');
      run('git commit -m "Update repository from Jio Vantage AI Studio applet" || true');
      const output = run('git push -u origin main');

      res.json({ ok: true, message: 'Successfully pushed to GitHub!', output: output.slice(0, 400) });
    } catch (err) {
      res.status(500).json({
        ok: false,
        message: redactSecret(err instanceof Error ? err.message : String(err), [token]),
      });
    }
  });

  app.post('/api/enrichment/tinyfish-test', async (req: Request, res: Response) => {
    try {
      const domain = typeof req.body?.domain === 'string' ? req.body.domain.trim() : '';
      const companyName =
        typeof req.body?.companyName === 'string' ? req.body.companyName.trim() : undefined;
      const location =
        typeof req.body?.location === 'string' ? req.body.location.trim() : undefined;

      const diag = await runSingleTinyFishDiagnostic({
        domain,
        companyName,
        location,
        timeoutMs: 75_000,
      });
      // Avoid HTTP 503 here because upstream reverse proxies may rewrite 503 into an HTML warmup page
      res.status(diag.ok ? 200 : 400).json(diag);
    } catch (err) {
      res.status(500).json({
        ok: false,
        message: redactSecret(err instanceof Error ? err.message : String(err)),
      });
    }
  });

  app.get('/api/sources', (_req: Request, res: Response) => {
    res.json({ sources: BUILTIN_DISCOVERY_SOURCES });
  });

  app.post('/api/sources/test', async (req: Request, res: Response) => {
    try {
      const customSource = req.body?.customSource as Partial<CustomSourceRecord> | undefined;
      if (!customSource || (!customSource.endpointUrl && !customSource.manualListText)) {
        res.status(400).json({ error: 'Please enter a website URL or paste a company list first.' });
        return;
      }
      const limit = Math.min(10, Math.max(1, Number(req.body?.limit) || 5));
      const { candidates, detectedPattern, detectedFormatLabel } = await runCustomSourceWithMeta(
        {
          ...customSource,
          sourceId: customSource.sourceId || 'preview_test',
          name: customSource.name || 'Preview Source',
        },
        limit,
      );
      res.json({
        candidates,
        count: candidates.length,
        detectedPattern,
        detectedFormatLabel,
      });
    } catch (err) {
      res.status(400).json({
        error: redactSecret(err instanceof Error ? err.message : String(err)),
      });
    }
  });

  app.post('/api/pipeline/discover', async (req: Request, res: Response) => {
    const fallbackApiKey = extractFallbackKey(req);
    try {
      const result = await discoverCandidates({
        sourceIds: Array.isArray(req.body?.sourceIds) ? req.body.sourceIds : [],
        customSources: Array.isArray(req.body?.customSources) ? req.body.customSources : [],
        manualInput: typeof req.body?.manualInput === 'string' ? req.body.manualInput : '',
        limitPerSource: Number(req.body?.limitPerSource) || 100,
        targetTotalLeads: Number(req.body?.targetTotalLeads || req.body?.limitPerSource) || 100,
        excludeDomains: Array.isArray(req.body?.excludeDomains) ? req.body.excludeDomains : [],
        runSeed: typeof req.body?.runSeed === 'number' ? req.body.runSeed : Date.now(),
        enforceAllBuiltinSources: Boolean(req.body?.enforceAllBuiltinSources),
        scopeContext:
          req.body?.scopeContext && typeof req.body.scopeContext === 'object'
            ? (req.body.scopeContext as DiscoveryScopeContext)
            : undefined,
        aiMode: (req.body?.aiMode as AiEvaluationMode) || 'lite_hybrid',
        modelPolicy: req.body?.modelPolicy as Partial<ModelPolicyConfig> | undefined,
        fallbackApiKey,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: redactSecret(err instanceof Error ? err.message : String(err), [fallbackApiKey]),
      });
    }
  });

  app.post('/api/pipeline/crawl', async (req: Request, res: Response) => {
    const fallbackApiKey = extractFallbackKey(req);
    try {
      const domain = typeof req.body?.domain === 'string' ? req.body.domain.trim() : '';
      if (!domain) {
        res.status(400).json({ error: 'Missing domain for forensic crawl.' });
        return;
      }

      const CRAWL_ROUTE_TIMEOUT_MS = 45_000;
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
      const result = await Promise.race([
        crawlDomainForensic(
          domain,
          req.body?.modelPolicy as Partial<ModelPolicyConfig> | undefined,
          fallbackApiKey,
        ),
        new Promise<{
          domain: string;
          mxValid: boolean;
          mxHosts: string[];
          pages: CrawledPageData[];
          supplementUsed: boolean;
        }>((resolve) => {
          timeoutHandle = setTimeout(() => {
            resolve({
              domain,
              mxValid: false,
              mxHosts: [],
              pages: [],
              supplementUsed: false,
            });
          }, CRAWL_ROUTE_TIMEOUT_MS);
        }),
      ]).finally(() => {
        if (timeoutHandle) clearTimeout(timeoutHandle);
      });

      if (!res.headersSent) {
        res.json(result);
      }
    } catch (err) {
      if (!res.headersSent) {
        res.status(400).json({
          error: redactSecret(err instanceof Error ? err.message : String(err), [fallbackApiKey]),
        });
      }
    }
  });

  app.post('/api/pipeline/evaluate', async (req: Request, res: Response) => {
    const fallbackApiKey = extractFallbackKey(req);
    try {
      const domain = typeof req.body?.domain === 'string' ? req.body.domain.trim() : '';
      const companyName =
        typeof req.body?.companyName === 'string' && req.body.companyName.trim()
          ? req.body.companyName.trim()
          : domain;
      if (!domain) {
        res.status(400).json({ error: 'Missing domain for gate evaluation.' });
        return;
      }
      const pages: CrawledPageData[] = Array.isArray(req.body?.pages) ? req.body.pages : [];
      const activeRules: GateRuleRecord[] = Array.isArray(req.body?.activeRules)
        ? req.body.activeRules
        : [];

      const audit = await evaluateLeadGates({
        domain,
        companyName,
        pages,
        aiMode: (req.body?.aiMode as AiEvaluationMode) || 'lite_hybrid',
        activeRules,
        scopeId: typeof req.body?.scopeId === 'string' ? req.body.scopeId : undefined,
        templateKey: typeof req.body?.templateKey === 'string' ? req.body.templateKey : undefined,
        scopeName: typeof req.body?.scopeName === 'string' ? req.body.scopeName : undefined,
        scopeDescription:
          typeof req.body?.scopeDescription === 'string' ? req.body.scopeDescription : undefined,
        targetDomain: typeof req.body?.targetDomain === 'string' ? req.body.targetDomain : undefined,
        entityLabel: typeof req.body?.entityLabel === 'string' ? req.body.entityLabel : undefined,
        targetAudiences: Array.isArray(req.body?.targetAudiences)
          ? req.body.targetAudiences.filter((a: unknown): a is string => typeof a === 'string')
          : undefined,
        evaluatorPromptContext:
          typeof req.body?.evaluatorPromptContext === 'string'
            ? req.body.evaluatorPromptContext
            : undefined,
        modelPolicy: req.body?.modelPolicy as Partial<ModelPolicyConfig> | undefined,
        fallbackApiKey,
      });

      res.json(audit);
    } catch (err) {
      res.status(500).json({
        error: redactSecret(err instanceof Error ? err.message : String(err), [fallbackApiKey]),
      });
    }
  });

  app.post('/api/pipeline/enrich', async (req: Request, res: Response) => {
    const fallbackApiKey = extractFallbackKey(req);
    try {
      const domain = typeof req.body?.domain === 'string' ? req.body.domain.trim() : '';
      const companyName =
        typeof req.body?.companyName === 'string' && req.body.companyName.trim()
          ? req.body.companyName.trim()
          : domain;
      if (!domain) {
        res.status(400).json({ error: 'Missing domain for enrichment.' });
        return;
      }

      const qualificationTier =
        typeof req.body?.qualificationTier === 'string' ? req.body.qualificationTier.trim() : '';
      const isQualifiedFlag = req.body?.isQualified;
      const isAllowedTier =
        qualificationTier === 'TIER_1_CLEAN' || qualificationTier === 'TIER_2_OVERCAP';
      if (
        (qualificationTier && !isAllowedTier) ||
        isQualifiedFlag === false
      ) {
        res.status(400).json({ error: 'Enrichment is only allowed for qualified leads.' });
        return;
      }

      let pages: CrawledPageData[] = Array.isArray(req.body?.pages) ? req.body.pages : [];
      let mxValid = Boolean(req.body?.mxValid);
      const modelPolicy = req.body?.modelPolicy as Partial<ModelPolicyConfig> | undefined;

      if (pages.length === 0) {
        try {
          const crawled = await crawlDomainForensic(domain, modelPolicy, fallbackApiKey);
          pages = crawled.pages;
          mxValid = crawled.mxValid;
        } catch {
          // Non-fatal: proceed with public forum scraping even if website is unreachable
        }
      }

      const bundle = await enrichQualifiedLead({
        domain,
        companyName,
        location: typeof req.body?.location === 'string' ? req.body.location.trim() : undefined,
        icpSegment: typeof req.body?.icpSegment === 'string' ? req.body.icpSegment : 'ICP-01',
        estimatedTicketUsd: Number(req.body?.estimatedTicketUsd) || 0,
        estimatedHeadcount: Number(req.body?.estimatedHeadcount) || 15,
        mxValid,
        pages,
        aiMode: (req.body?.aiMode as AiEvaluationMode) || 'lite_hybrid',
        enableSearchGrounding:
          req.body?.enableSearchGrounding === undefined
            ? true
            : Boolean(req.body.enableSearchGrounding),
        activeRules: Array.isArray(req.body?.activeRules) ? req.body.activeRules : [],
        scopeId: typeof req.body?.scopeId === 'string' ? req.body.scopeId : undefined,
        templateKey: typeof req.body?.templateKey === 'string' ? req.body.templateKey : undefined,
        scopeName: typeof req.body?.scopeName === 'string' ? req.body.scopeName : undefined,
        scopeDescription:
          typeof req.body?.scopeDescription === 'string' ? req.body.scopeDescription : undefined,
        targetDomain: typeof req.body?.targetDomain === 'string' ? req.body.targetDomain : undefined,
        entityLabel: typeof req.body?.entityLabel === 'string' ? req.body.entityLabel : undefined,
        targetAudiences: Array.isArray(req.body?.targetAudiences)
          ? req.body.targetAudiences.filter((a: unknown): a is string => typeof a === 'string')
          : undefined,
        defaultPurposeCode:
          typeof req.body?.defaultPurposeCode === 'string'
            ? req.body.defaultPurposeCode
            : undefined,
        modelPolicy,
        fallbackApiKey,
      });

      res.json(bundle);
    } catch (err) {
      res.status(500).json({
        error: redactSecret(err instanceof Error ? err.message : String(err), [fallbackApiKey]),
      });
    }
  });

  app.post('/api/scopes/suggest', async (req: Request, res: Response) => {
    const fallbackApiKey = extractFallbackKey(req);
    try {
      const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
      if (prompt.length < 10) {
        res.status(400).json({
          error: 'Please enter a plain-English description of at least 10 characters.',
        });
        return;
      }

      const blueprint = await generateScopeBlueprintFromPrompt({
        prompt,
        currentScopeName:
          typeof req.body?.currentScopeName === 'string' ? req.body.currentScopeName : undefined,
        currentTargetDomain:
          typeof req.body?.currentTargetDomain === 'string'
            ? req.body.currentTargetDomain
            : undefined,
        dailyEmailTarget:
          typeof req.body?.dailyEmailTarget === 'number' && req.body.dailyEmailTarget > 0
            ? req.body.dailyEmailTarget
            : undefined,
        targetAudiences: Array.isArray(req.body?.targetAudiences)
          ? req.body.targetAudiences.filter((a: unknown): a is string => typeof a === 'string')
          : undefined,
        existingRulesSummary:
          typeof req.body?.existingRulesSummary === 'string'
            ? req.body.existingRulesSummary
            : undefined,
        existingCustomSourceUrls: Array.isArray(req.body?.existingCustomSourceUrls)
          ? req.body.existingCustomSourceUrls.filter((u: unknown): u is string => typeof u === 'string')
          : undefined,
        modelPolicy: req.body?.modelPolicy as Partial<ModelPolicyConfig> | undefined,
        fallbackApiKey,
      });

      res.json(blueprint);
    } catch (err) {
      res.status(500).json({
        error: redactSecret(err instanceof Error ? err.message : String(err), [fallbackApiKey]),
      });
    }
  });

  app.post('/api/scopes/audit-quality', async (req: Request, res: Response) => {
    const fallbackApiKey = extractFallbackKey(req);
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const report = await auditScopeQualityLive({
        input: {
          name: typeof body.name === 'string' ? body.name : '',
          description: typeof body.description === 'string' ? body.description : '',
          targetDomain: typeof body.targetDomain === 'string' ? body.targetDomain : '',
          entityLabel: typeof body.entityLabel === 'string' ? body.entityLabel : 'Organization',
          status:
            body.status === 'paused' || body.status === 'archived' ? body.status : 'active',
          evaluatorPromptContext:
            typeof body.evaluatorPromptContext === 'string' ? body.evaluatorPromptContext : '',
          enabledSources: Array.isArray(body.enabledSources)
            ? body.enabledSources.filter((s: unknown): s is string => typeof s === 'string')
            : [],
          customSources: Array.isArray(body.customSources) ? body.customSources : [],
          rules: Array.isArray(body.rules) ? body.rules : [],
          aiMode: (body.aiMode as AiEvaluationMode) || 'lite_hybrid',
          maxLeadsPerRun: Number(body.maxLeadsPerRun) || 100,
          concurrency: Number(body.concurrency) || 5,
          autoEnrichTier1And2:
            body.autoEnrichTier1And2 === undefined ? true : Boolean(body.autoEnrichTier1And2),
          enableSearchGrounding:
            body.enableSearchGrounding === undefined ? true : Boolean(body.enableSearchGrounding),
          dailyEmailTarget:
            typeof body.dailyEmailTarget === 'number' && body.dailyEmailTarget > 0
              ? body.dailyEmailTarget
              : undefined,
          targetAudiences: Array.isArray(body.targetAudiences)
            ? body.targetAudiences.filter((a: unknown): a is string => typeof a === 'string')
            : [],
        },
        modelPolicy: body.modelPolicy as Partial<ModelPolicyConfig> | undefined,
        fallbackApiKey,
      });

      res.json(report);
    } catch (err) {
      res.status(500).json({
        error: redactSecret(err instanceof Error ? err.message : String(err), [fallbackApiKey]),
      });
    }
  });

  app.post('/api/scopes/improve', async (req: Request, res: Response) => {
    const fallbackApiKey = extractFallbackKey(req);
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const selectedRecommendations = Array.isArray(body.selectedRecommendations)
        ? body.selectedRecommendations.filter((r: unknown): r is string => typeof r === 'string')
        : [];
      const businessRemarks =
        typeof body.businessRemarks === 'string' ? body.businessRemarks.trim().slice(0, 1500) : '';
      if (selectedRecommendations.length === 0 && !businessRemarks) {
        res.status(400).json({
          error: 'Select at least one recommended improvement or enter your remarks.',
        });
        return;
      }

      const plan = await generateScopeImprovements({
        input: {
          name: typeof body.name === 'string' ? body.name : '',
          description: typeof body.description === 'string' ? body.description : '',
          targetDomain: typeof body.targetDomain === 'string' ? body.targetDomain : '',
          entityLabel: typeof body.entityLabel === 'string' ? body.entityLabel : 'Organization',
          status:
            body.status === 'paused' || body.status === 'archived' ? body.status : 'active',
          evaluatorPromptContext:
            typeof body.evaluatorPromptContext === 'string' ? body.evaluatorPromptContext : '',
          enabledSources: Array.isArray(body.enabledSources)
            ? body.enabledSources.filter((s: unknown): s is string => typeof s === 'string')
            : [],
          customSources: Array.isArray(body.customSources) ? body.customSources : [],
          rules: Array.isArray(body.rules) ? body.rules : [],
          aiMode: (body.aiMode as AiEvaluationMode) || 'lite_hybrid',
          maxLeadsPerRun: Number(body.maxLeadsPerRun) || 100,
          concurrency: Number(body.concurrency) || 5,
          autoEnrichTier1And2:
            body.autoEnrichTier1And2 === undefined ? true : Boolean(body.autoEnrichTier1And2),
          enableSearchGrounding:
            body.enableSearchGrounding === undefined ? true : Boolean(body.enableSearchGrounding),
          dailyEmailTarget:
            typeof body.dailyEmailTarget === 'number' && body.dailyEmailTarget > 0
              ? body.dailyEmailTarget
              : undefined,
          targetAudiences: Array.isArray(body.targetAudiences)
            ? body.targetAudiences.filter((a: unknown): a is string => typeof a === 'string')
            : [],
          sourceProbes: Array.isArray(body.sourceProbes) ? body.sourceProbes : [],
        },
        selectedRecommendations,
        businessRemarks,
        modelPolicy: body.modelPolicy as Partial<ModelPolicyConfig> | undefined,
        fallbackApiKey,
      });

      res.json(plan);
    } catch (err) {
      res.status(500).json({
        error: redactSecret(err instanceof Error ? err.message : String(err), [fallbackApiKey]),
      });
    }
  });

  // --- Scope-Aware Chatbot Assistant (Super Admin, Tech User, Business User) ---
  app.post('/api/assistant/chat', async (req: Request, res: Response) => {
    const fallbackApiKey = extractFallbackKey(req);
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const message = typeof body.message === 'string' ? body.message.trim() : '';
      if (!message) {
        res.status(400).json({ error: 'Enter a message for the assistant.' });
        return;
      }
      if (!body.context || typeof body.context !== 'object' || !body.context.permissions) {
        res.status(400).json({ error: 'Workspace scope context is required.' });
        return;
      }

      const headerPersona = req.headers['x-active-persona'];
      const requestedPersona =
        typeof headerPersona === 'string'
          ? headerPersona
          : typeof body.activeUserType === 'string'
            ? body.activeUserType
            : typeof body.context?.permissions?.userType === 'string'
              ? body.context.permissions.userType
              : undefined;

      const verifiedCaller = await verifyWorkspaceCaller(
        req.headers.authorization,
        requestedPersona,
      );

      const response = await runScopeAssistantChat({
        message,
        history: Array.isArray(body.history) ? body.history : [],
        context: body.context,
        verifiedCaller,
        modelPolicy: body.modelPolicy as Partial<ModelPolicyConfig> | undefined,
        fallbackApiKey,
      });

      res.json(response);
    } catch (err) {
      res.status(500).json({
        error: redactSecret(err instanceof Error ? err.message : String(err), [fallbackApiKey]),
      });
    }
  });

  // --- Sandboxed Workspace Code Endpoints (Verified Tech User or Super Admin ONLY) ---
  app.post('/api/assistant/workspace/read', async (req: Request, res: Response) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const headerPersona = req.headers['x-active-persona'];
      const requestedPersona =
        typeof headerPersona === 'string'
          ? headerPersona
          : typeof body.activeUserType === 'string'
            ? body.activeUserType
            : undefined;
      const caller = await verifyWorkspaceCaller(req.headers.authorization, requestedPersona);
      if (!caller.authenticated) {
        res.status(401).json({ ok: false, error: 'Sign in required.' });
        return;
      }
      if (!caller.canEditCode) {
        const canSwitchUp =
          caller.availableUserTypes.includes('tech') ||
          caller.availableUserTypes.includes('super_admin');
        res.status(403).json({
          ok: false,
          error: canSwitchUp
            ? 'You are currently working in Business User mode. Switch your active role to Tech User or Super Admin to inspect code.'
            : 'Code inspection is restricted to Tech Users and Super Admins.',
        });
        return;
      }
      const filePath = typeof body.filePath === 'string' ? body.filePath.trim() : '';
      if (!filePath) {
        const files = await listEditableWorkspaceFiles();
        res.json({ ok: true, files });
        return;
      }
      const result = await readSafeWorkspaceFile(filePath, 18000);
      if (!result.ok) {
        res.status(400).json(result);
        return;
      }
      res.json(result);
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to inspect workspace file.',
      });
    }
  });

  app.post('/api/assistant/workspace/apply', async (req: Request, res: Response) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const headerPersona = req.headers['x-active-persona'];
      const requestedPersona =
        typeof headerPersona === 'string'
          ? headerPersona
          : typeof body.activeUserType === 'string'
            ? body.activeUserType
            : undefined;
      const caller = await verifyWorkspaceCaller(req.headers.authorization, requestedPersona);
      if (!caller.authenticated) {
        res.status(401).json({ ok: false, message: 'Sign in required.' });
        return;
      }
      if (!caller.canEditCode) {
        const canSwitchUp =
          caller.availableUserTypes.includes('tech') ||
          caller.availableUserTypes.includes('super_admin');
        res.status(403).json({
          ok: false,
          message: canSwitchUp
            ? 'You are currently working in Business User mode. Switch your active role to Tech User or Super Admin to edit code.'
            : 'Code changes are restricted to Tech Users and Super Admins.',
        });
        return;
      }
      const filePath = typeof body.filePath === 'string' ? body.filePath.trim() : '';
      const mode =
        body.mode === 'create' || body.mode === 'revert' ? body.mode : 'edit';
      const result = await applySafeWorkspaceEdit({
        filePath,
        mode,
        findText: typeof body.findText === 'string' ? body.findText : undefined,
        replaceText: typeof body.replaceText === 'string' ? body.replaceText : undefined,
        fullContent: typeof body.fullContent === 'string' ? body.fullContent : undefined,
      });
      res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      res.status(500).json({
        ok: false,
        message: err instanceof Error ? err.message : 'Failed to apply code change.',
      });
    }
  });

  // --- MCP Connector Routes (Inspect, Execute on Lead, Live Discovery) ---

  app.post('/api/mcp/inspect', async (req: Request, res: Response) => {
    const authToken = extractMcpAuthToken(req);
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const endpointUrl = typeof body.endpointUrl === 'string' ? body.endpointUrl.trim() : '';
      if (!endpointUrl) {
        res.status(400).json({ ok: false, message: 'Enter an HTTPS MCP server URL first.', tools: [], latencyMs: 0 });
        return;
      }
      const authType =
        body.authType === 'bearer' || body.authType === 'api_key' ? body.authType : 'none';
      const authHeaderName =
        typeof body.authHeaderName === 'string' ? body.authHeaderName.trim().slice(0, 80) : '';

      const result = await inspectMcpServer({
        endpointUrl,
        authType,
        authHeaderName,
        authToken,
      });
      res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      res.status(400).json({
        ok: false,
        message: redactSecret(err instanceof Error ? err.message : String(err), [authToken]),
        tools: [],
        latencyMs: 0,
      });
    }
  });

  app.post('/api/mcp/execute', async (req: Request, res: Response) => {
    const authToken = extractMcpAuthToken(req);
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const endpointUrl = typeof body.endpointUrl === 'string' ? body.endpointUrl.trim() : '';
      const toolName = typeof body.toolName === 'string' ? body.toolName.trim() : '';
      if (!endpointUrl || !toolName) {
        res.status(400).json({
          ok: false,
          toolName: toolName || '',
          summary: 'Both MCP endpointUrl and toolName are required.',
          rawContentText: '',
          extracted: {
            emails: [],
            phones: [],
            contacts: [],
            summaryAppend: '',
            crmExternalUrl: '',
          },
          durationMs: 0,
          error: 'Both MCP endpointUrl and toolName are required.',
        });
        return;
      }
      const authType =
        body.authType === 'bearer' || body.authType === 'api_key' ? body.authType : 'none';
      const authHeaderName =
        typeof body.authHeaderName === 'string' ? body.authHeaderName.trim().slice(0, 80) : '';
      const leadInput = body.lead && typeof body.lead === 'object' ? body.lead : {};

      const result = await executeMcpToolForLead({
        connection: {
          endpointUrl,
          authType,
          authHeaderName,
          authToken,
        },
        toolName,
        lead: {
          leadId: String(leadInput.leadId || ''),
          companyName: String(leadInput.companyName || ''),
          domain: String(leadInput.domain || ''),
          city: typeof leadInput.city === 'string' ? leadInput.city : '',
          country: typeof leadInput.country === 'string' ? leadInput.country : '',
          primaryEmail: typeof leadInput.primaryEmail === 'string' ? leadInput.primaryEmail : '',
          primaryPhone: typeof leadInput.primaryPhone === 'string' ? leadInput.primaryPhone : '',
          lifecycleStage:
            typeof leadInput.lifecycleStage === 'string' ? leadInput.lifecycleStage : 'NEW',
          icpSegment: typeof leadInput.icpSegment === 'string' ? leadInput.icpSegment : '',
          summary: typeof leadInput.summary === 'string' ? leadInput.summary : '',
        },
        toolSchema:
          body.toolSchema && typeof body.toolSchema === 'object' ? body.toolSchema : undefined,
        customArgs:
          body.customArgs && typeof body.customArgs === 'object' ? body.customArgs : undefined,
      });

      res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      const msg = redactSecret(err instanceof Error ? err.message : String(err), [authToken]);
      res.status(400).json({
        ok: false,
        toolName: '',
        summary: msg,
        rawContentText: '',
        extracted: {
          emails: [],
          phones: [],
          contacts: [],
          summaryAppend: '',
          crmExternalUrl: '',
        },
        durationMs: 0,
        error: msg,
      });
    }
  });

  app.post('/api/mcp/discover', async (req: Request, res: Response) => {
    const fallbackApiKey = extractFallbackKey(req);
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const validStages = new Set([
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
      const rawStage = typeof body.lifecycleStage === 'string' ? body.lifecycleStage.trim().toUpperCase() : 'ALL';
      const result = await discoverMcpConnectorsLive({
        query: typeof body.query === 'string' ? body.query.trim().slice(0, 200) : '',
        perspective:
          body.perspective === 'lead_enrichment' ||
          body.perspective === 'lead_lifecycle' ||
          body.perspective === 'business_growth' ||
          body.perspective === 'full_funnel'
            ? body.perspective
            : 'ALL',
        lifecycleStage: validStages.has(rawStage)
          ? (rawStage as
              | 'NEW'
              | 'ENRICHING'
              | 'QUALIFIED'
              | 'OUTREACH'
              | 'ENGAGED'
              | 'PROPOSAL'
              | 'WON'
              | 'NURTURE'
              | 'DISQUALIFIED')
          : 'ALL',
        growthOutcome:
          typeof body.growthOutcome === 'string' ? body.growthOutcome.trim().slice(0, 120) : '',
        includeLiveWebSearch: Boolean(body.includeLiveWebSearch),
        modelPolicy: body.modelPolicy as Partial<ModelPolicyConfig> | undefined,
        fallbackApiKey,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: redactSecret(err instanceof Error ? err.message : String(err), [fallbackApiKey]),
      });
    }
  });

  app.post('/api/export/xlsx', async (req: Request, res: Response) => {
    try {
      const leads: LeadMasterRecord[] = Array.isArray(req.body?.leads) ? req.body.leads : [];
      const contacts: LeadContactRecord[] = Array.isArray(req.body?.contacts) ? req.body.contacts : [];
      const buffer = await buildExportWorkbook(leads, contacts);
      const filename = `jpsl-harvest-export-${new Date().toISOString().slice(0, 10)}.xlsx`;
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(buffer);
    } catch (err) {
      res.status(500).json({
        error: redactSecret(err instanceof Error ? err.message : String(err)),
      });
    }
  });

  app.get('/api/docs/product-feature-doc', async (_req: Request, res: Response) => {
    try {
      const buffer = await buildProductFeatureDocBuffer();
      const filename = 'Jio_Vantage_Product_Feature_Document.docx';
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      );
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(buffer);
    } catch (err) {
      res.status(500).json({
        error: redactSecret(err instanceof Error ? err.message : String(err)),
      });
    }
  });

  app.post('/api/leads/parse-upload', async (req: Request, res: Response) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const filename = typeof body.filename === 'string' ? body.filename.trim().slice(0, 200) : 'uploaded-leads';
      const scopeId = typeof body.scopeId === 'string' ? body.scopeId.trim().slice(0, 128) : '';
      const maxLeads = Math.min(500, Math.max(1, Number(body.maxLeads) || 500));

      if (typeof body.base64 === 'string' && body.base64.trim()) {
        const cleanB64 = body.base64.replace(/^data:[^;]+;base64,/, '');
        const rawBuf = Buffer.from(cleanB64, 'base64');
        if (rawBuf.length === 0 || rawBuf.length > 6 * 1024 * 1024) {
          res.status(400).json({ error: 'Uploaded spreadsheet must be between 1 byte and 6 MB.' });
          return;
        }
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(rawBuf as unknown as Parameters<typeof workbook.xlsx.load>[0]);
        const worksheet = workbook.worksheets[0];
        if (!worksheet) {
          res.status(400).json({ error: 'Excel workbook contains no worksheets.' });
          return;
        }
        const rows: string[][] = [];
        worksheet.eachRow({ includeEmpty: false }, (row) => {
          const cells: string[] = [];
          row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
            let val = '';
            const raw = cell.value;
            if (raw === null || raw === undefined) {
              val = '';
            } else if (typeof raw === 'object' && 'hyperlink' in raw && typeof raw.hyperlink === 'string') {
              val = raw.text ? String(raw.text) : raw.hyperlink;
              if (!val.includes('.') && raw.hyperlink.includes('.')) val = raw.hyperlink;
            } else if (typeof raw === 'object' && 'text' in raw && typeof raw.text === 'string') {
              val = raw.text;
            } else if (typeof raw === 'object' && 'richText' in raw && Array.isArray(raw.richText)) {
              val = raw.richText.map((rt: { text?: string }) => rt.text || '').join('');
            } else if (typeof raw === 'object' && 'result' in raw && raw.result !== undefined) {
              val = String(raw.result);
            } else {
              val = String(raw);
            }
            while (cells.length < colNumber - 1) cells.push('');
            cells[colNumber - 1] = val.trim();
          });
          if (cells.some((c) => c.length > 0)) rows.push(cells);
        });
        const parsed = parseUploadedLeadRows(rows, {
          scopeId,
          sourceName: `Uploaded Excel (${filename})`,
          maxLeads,
        });
        res.json(parsed);
        return;
      }

      if (typeof body.text === 'string' && body.text.trim()) {
        const parsed = parseUploadedLeadsText(body.text, {
          scopeId,
          sourceName: `Uploaded File (${filename})`,
          maxLeads,
        });
        res.json(parsed);
        return;
      }

      res.status(400).json({ error: 'Provide either spreadsheet base64 content or CSV/text content.' });
    } catch (err) {
      res.status(400).json({
        error: redactSecret(
          err instanceof Error ? err.message : 'Could not parse uploaded lead file.',
        ),
      });
    }
  });

  // Unmatched /api/* always returns JSON 404 (never falls through to SPA HTML)
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // JSON error handler for malformed JSON bodies or API middleware errors
  app.use((err: Error, req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/api')) {
      res.status(400).json({ error: redactSecret(err.message || 'Invalid request payload.') });
      return;
    }
    next(err);
  });

  // --- Vite Dev Middleware or Static Production Dist ---
  const distDir = path.resolve(__dirname, 'dist');
  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(distDir);

  if (isProd) {
    app.use(express.static(distDir));
    app.get('*', (req: Request, res: Response) => {
      if (req.path.startsWith('/api')) {
        res.status(404).json({ error: 'API endpoint not found.' });
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Jio Vantage server listening on http://0.0.0.0:${PORT}`);
  });
}

process.on('unhandledRejection', (reason) => {
  console.error('[server] Unhandled promise rejection (kept alive):', reason);
});

process.on('uncaughtException', (err) => {
  console.error('[server] Uncaught exception (kept alive):', err);
});

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
