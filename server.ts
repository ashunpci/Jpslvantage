import 'dotenv/config';
import ExcelJS from 'exceljs';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import child_process from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILTIN_DISCOVERY_SOURCES } from './src/shared/catalog.ts';
import {
  DEFAULT_PRIMARY_GEMINI_KEY,
  normalizePersonalApiKey,
  redactSecret,
} from './src/shared/keyFormats.ts';

if (!process.env.GEMINI_API_KEY || process.env.GEMINI_API_KEY.startsWith('__AIST')) {
  process.env.GEMINI_API_KEY = DEFAULT_PRIMARY_GEMINI_KEY;
}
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
import {
  discoverCandidates,
  discoverCompetitorClienteleCandidates,
  runCustomSourceWithMeta,
} from './server/discovery.ts';
import {
  enrichQualifiedLead,
  testGetLeadsConnection,
  testHunterConnection,
} from './server/enricher.ts';
import { runWithServerEnrichmentConfig } from './server/enrichmentContext.ts';
import type { ServerEnrichmentProvider } from './src/shared/enrichmentKeys.ts';
import { evaluateLeadGates } from './server/evaluator.ts';
import { buildExportWorkbook, buildObservabilityWorkbook } from './server/exporter.ts';
import { buildProductFeatureDocBuffer } from './server/productDocGenerator.ts';
import {
  checkAiModelHealth,
  runWithRequestPrimaryKey,
  testPersonalFallbackKey,
} from './server/gemini.ts';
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
  clearTechLogs,
  getRuntimeMetrics,
  getTechLogs,
  logTechEvent,
  runWithTechLogContext,
} from './server/techLogger.ts';
import {
  applySafeWorkspaceEdit,
  listEditableWorkspaceFiles,
  readSafeWorkspaceFile,
  verifyWorkspaceCaller,
} from './server/workspaceAccess.ts';
import { runSingleTinyFishDiagnostic } from './server/tinyfish.ts';
import {
  backgroundJobManager,
  type StartBackgroundJobInput,
} from './server/backgroundJobs.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3000;

function extractPrimaryApiKey(req: Request): string {
  const headerVal = req.headers['x-primary-api-key'];
  const rawHeader = Array.isArray(headerVal) ? headerVal[0] : headerVal;
  const bodyKey =
    req.body && typeof req.body === 'object' && typeof req.body.primaryApiKey === 'string'
      ? req.body.primaryApiKey
      : req.body?.modelPolicy && typeof req.body.modelPolicy === 'object' && typeof req.body.modelPolicy.primaryApiKey === 'string'
        ? req.body.modelPolicy.primaryApiKey
        : '';
  return normalizePersonalApiKey(rawHeader || bodyKey || '');
}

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

function extractHeaderString(req: Request, name: string): string {
  const val = req.headers[name];
  const raw = Array.isArray(val) ? val[0] : val;
  return typeof raw === 'string' ? raw : '';
}

function extractServerEnrichmentConfig(req: Request): {
  keys: Partial<Record<ServerEnrichmentProvider, string>>;
  disabled: ServerEnrichmentProvider[];
} {
  const keys: Partial<Record<ServerEnrichmentProvider, string>> = {};
  const tinyfish = normalizePersonalApiKey(extractHeaderString(req, 'x-tinyfish-api-key'));
  const getleads = normalizePersonalApiKey(extractHeaderString(req, 'x-getleads-api-key'));
  const hunter = normalizePersonalApiKey(extractHeaderString(req, 'x-hunter-api-key'));
  if (tinyfish) keys.tinyfish = tinyfish;
  if (getleads) keys.getleads = getleads;
  if (hunter) keys.hunter = hunter;

  const rawDisabled = extractHeaderString(req, 'x-enrichment-disabled');
  const validProviders = new Set<ServerEnrichmentProvider>(['tinyfish', 'getleads', 'hunter']);
  const disabled = rawDisabled
    .split(',')
    .map((s) => s.trim().toLowerCase() as ServerEnrichmentProvider)
    .filter((s) => validProviders.has(s));

  return { keys, disabled };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  // Ensure API responses are never cached, bind Primary Gemini Key + TechLog run context, and record API telemetry
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const primaryApiKey = extractPrimaryApiKey(req);
    const headerRunId = req.headers['x-run-id'];
    const headerScopeId = req.headers['x-scope-id'];
    const headerActor = req.headers['x-actor-email'];
    const runId =
      (typeof headerRunId === 'string' && headerRunId.trim()) ||
      (req.body && typeof req.body === 'object' && typeof req.body.runId === 'string'
        ? req.body.runId.trim()
        : '');
    const scopeId =
      (typeof headerScopeId === 'string' && headerScopeId.trim()) ||
      (req.body && typeof req.body === 'object' && typeof req.body.scopeId === 'string'
        ? req.body.scopeId.trim()
        : req.body?.scopeContext && typeof req.body.scopeContext.scopeId === 'string'
          ? String(req.body.scopeContext.scopeId).trim()
          : '');
    const actorEmail = typeof headerActor === 'string' ? headerActor.trim() : '';

    const startedAt = Date.now();
    const skipSelfPolling =
      req.path === '/health' ||
      req.path.startsWith('/admin/tech-logs') ||
      req.path.startsWith('/pipeline/run-logs') ||
      (req.method === 'GET' && req.path.startsWith('/jobs'));

    res.on('finish', () => {
      if (skipSelfPolling) return;
      const durationMs = Date.now() - startedAt;
      const status = res.statusCode;
      logTechEvent({
        subsystem: 'api',
        level: status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info',
        source: `${req.method} /api${req.path}`,
        message: `${req.method} /api${req.path} -> HTTP ${status}`,
        httpStatus: status,
        durationMs,
        runId: runId || undefined,
        scopeId: scopeId || undefined,
        actorEmail: actorEmail || undefined,
        details: {
          domain: typeof req.body?.domain === 'string' ? req.body.domain : undefined,
        },
      });
    });

    const enrichmentConfig = extractServerEnrichmentConfig(req);
    runWithTechLogContext(
      {
        runId: runId || undefined,
        scopeId: scopeId || undefined,
        actorEmail: actorEmail || undefined,
        domain: typeof req.body?.domain === 'string' ? req.body.domain : undefined,
      },
      () =>
        runWithRequestPrimaryKey(primaryApiKey, () =>
          runWithServerEnrichmentConfig(enrichmentConfig, () => next()),
        ),
    );
  });

  // --- API Routes ---

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, service: 'harvesting-operations-portal', timestamp: new Date().toISOString() });
  });

  app.get('/api/ai/status', async (req: Request, res: Response) => {
    const primaryApiKey = extractPrimaryApiKey(req);
    try {
      const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const status = await checkAiModelHealth(refresh, primaryApiKey);
      res.json(status);
    } catch (err) {
      res.status(500).json({
        error: redactSecret(err instanceof Error ? err.message : String(err), [primaryApiKey]),
      });
    }
  });

  app.post('/api/ai/test-primary', async (req: Request, res: Response) => {
    const primaryApiKey = extractPrimaryApiKey(req);
    try {
      const model =
        typeof req.body?.model === 'string' && req.body.model.trim()
          ? req.body.model.trim()
          : 'gemini-3.5-flash-lite';
      const health = await checkAiModelHealth(true, primaryApiKey);
      res.json({
        ok: health.keyConfigured && (health.liteModelAvailable || health.hydrogenAvailable),
        model,
        latencyMs: health.latencyMs,
        message: health.message,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        message: redactSecret(err instanceof Error ? err.message : String(err), [primaryApiKey]),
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
    const rawRepoUrl =
      typeof req.body?.repoUrl === 'string' && req.body.repoUrl.trim()
        ? req.body.repoUrl.trim()
        : 'https://github.com/ashunpci/Jpslvantage.git';

    if (!token) {
      res.status(400).json({ ok: false, message: 'Please enter a valid GitHub Personal Access Token.' });
      return;
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawRepoUrl);
    } catch {
      res.status(400).json({ ok: false, message: 'Please enter a valid HTTPS Git repository URL.' });
      return;
    }

    if (parsedUrl.protocol !== 'https:' || !parsedUrl.hostname) {
      res.status(400).json({
        ok: false,
        message: 'Repository URL must use HTTPS (e.g. https://github.com/owner/repo.git).',
      });
      return;
    }

    const cleanRepoUrl = `${parsedUrl.origin}${parsedUrl.pathname}`;
    const authUrlObj = new URL(cleanRepoUrl);
    authUrlObj.username = 'x-access-token';
    authUrlObj.password = token;
    const authenticatedUrl = authUrlObj.toString();

    const cwd = path.resolve(__dirname);
    const git = (
      args: string[],
      allowFail = false,
    ): { ok: boolean; stdout: string; stderr: string } => {
      try {
        const stdout = child_process.execFileSync('git', args, {
          cwd,
          encoding: 'utf8',
          maxBuffer: 10 * 1024 * 1024,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        });
        return { ok: true, stdout: (stdout || '').trim(), stderr: '' };
      } catch (e: any) {
        const stderr = (
          e?.stderr ? String(e.stderr) : e?.message ? String(e.message) : String(e)
        ).trim();
        if (allowFail) {
          return {
            ok: false,
            stdout: (e?.stdout ? String(e.stdout) : '').trim(),
            stderr,
          };
        }
        throw new Error(stderr || 'Git command failed');
      }
    };

    try {
      if (!fs.existsSync(path.join(cwd, '.git'))) {
        const initRes = git(['init', '-b', 'main'], true);
        if (!initRes.ok) {
          git(['init']);
          git(['branch', '-M', 'main']);
        }
      }

      git(['config', '--global', '--add', 'safe.directory', cwd], true);
      git(['config', 'user.email', 'developer@ai.studio']);
      git(['config', 'user.name', 'AI Studio Developer']);
      git(['branch', '-M', 'main']);

      const existingRemote = git(['remote', 'get-url', 'origin'], true);
      if (existingRemote.ok) {
        git(['remote', 'set-url', 'origin', authenticatedUrl]);
      } else {
        git(['remote', 'add', 'origin', authenticatedUrl]);
      }

      // Sync commit graph with origin/main if remote already has commits (preserving local workspace files)
      const fetched = git(['fetch', 'origin', 'main'], true);
      const hasHead = git(['rev-parse', '--verify', 'HEAD'], true).ok;
      const hasRemoteMain = git(['rev-parse', '--verify', 'refs/remotes/origin/main'], true).ok;

      if (fetched.ok && hasRemoteMain) {
        if (!hasHead) {
          git(['reset', '--soft', 'refs/remotes/origin/main']);
        } else {
          const isAncestor = git(
            ['merge-base', '--is-ancestor', 'refs/remotes/origin/main', 'HEAD'],
            true,
          ).ok;
          if (!isAncestor) {
            git(['reset', '--soft', 'refs/remotes/origin/main']);
          }
        }
      } else if (!fetched.ok && fetched.stderr) {
        const lowerErr = fetched.stderr.toLowerCase();
        if (
          !lowerErr.includes("couldn't find remote ref") &&
          !lowerErr.includes('remote ref main does not exist')
        ) {
          if (
            lowerErr.includes('authentication failed') ||
            lowerErr.includes('could not read username') ||
            lowerErr.includes('repository not found') ||
            lowerErr.includes('permission') ||
            lowerErr.includes('403') ||
            lowerErr.includes('401')
          ) {
            throw new Error(fetched.stderr);
          }
        }
      }

      git(['add', '-A']);
      const statusOut = git(['status', '--porcelain']).stdout;
      let commitCreated = false;
      if (statusOut) {
        git(['commit', '-m', 'Update repository from Jio Vantage AI Studio applet']);
        commitCreated = true;
      } else if (!git(['rev-parse', '--verify', 'HEAD'], true).ok) {
        res.status(400).json({ ok: false, message: 'No tracked files found to commit.' });
        return;
      }

      const localSha = git(['rev-parse', 'HEAD']).stdout;
      const remoteSha = git(['rev-parse', 'refs/remotes/origin/main'], true);
      if (remoteSha.ok && remoteSha.stdout === localSha) {
        res.json({
          ok: true,
          message: 'GitHub repository is already up to date with latest code on main.',
          output: `HEAD ${localSha.slice(0, 7)} matches origin/main`,
        });
        return;
      }

      git(['push', '-u', 'origin', 'main']);
      const summaryOutput = `Pushed ${commitCreated ? 'new commit ' : ''}${localSha.slice(0, 7)} to ${cleanRepoUrl} (main)`;

      res.json({
        ok: true,
        message: 'Successfully pushed to GitHub!',
        output: redactSecret(summaryOutput, [token, encodeURIComponent(token)]).slice(0, 400),
      });
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      res.status(500).json({
        ok: false,
        message: redactSecret(rawMsg, [token, encodeURIComponent(token)]),
      });
    } finally {
      // Never leave the PAT persisted inside .git/config on disk
      try {
        if (fs.existsSync(path.join(cwd, '.git'))) {
          child_process.execFileSync('git', ['remote', 'set-url', 'origin', cleanRepoUrl], {
            cwd,
            stdio: 'ignore',
          });
        }
      } catch {
        // Ignore cleanup failure if remote wasn't initialized
      }
    }
  });

  app.post('/api/enrichment/tinyfish-test', async (req: Request, res: Response) => {
    const explicitKey =
      typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : '';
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
        apiKey: explicitKey || undefined,
        timeoutMs: 75_000,
      });
      // Avoid HTTP 503 here because upstream reverse proxies may rewrite 503 into an HTML warmup page
      res.status(diag.ok ? 200 : 400).json(diag);
    } catch (err) {
      res.status(500).json({
        ok: false,
        message: redactSecret(
          err instanceof Error ? err.message : String(err),
          explicitKey ? [explicitKey] : [],
        ),
      });
    }
  });

  app.post('/api/enrichment/getleads-test', async (req: Request, res: Response) => {
    const explicitKey =
      typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : '';
    try {
      const domain = typeof req.body?.domain === 'string' ? req.body.domain.trim() : '';
      const result = await testGetLeadsConnection({
        domain,
        apiKey: explicitKey || undefined,
      });
      res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      res.status(500).json({
        ok: false,
        message: redactSecret(
          err instanceof Error ? err.message : String(err),
          explicitKey ? [explicitKey] : [],
        ),
      });
    }
  });

  app.post('/api/enrichment/hunter-test', async (req: Request, res: Response) => {
    const explicitKey =
      typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : '';
    try {
      const domain = typeof req.body?.domain === 'string' ? req.body.domain.trim() : '';
      const result = await testHunterConnection({
        domain,
        apiKey: explicitKey || undefined,
      });
      res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      res.status(500).json({
        ok: false,
        message: redactSecret(
          err instanceof Error ? err.message : String(err),
          explicitKey ? [explicitKey] : [],
        ),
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
        skipGapFill: Boolean(req.body?.skipGapFill),
        deadlineMs: typeof req.body?.deadlineMs === 'number' ? req.body.deadlineMs : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: redactSecret(err instanceof Error ? err.message : String(err), [fallbackApiKey]),
      });
    }
  });

  app.post('/api/pipeline/discover-competitors', async (req: Request, res: Response) => {
    const fallbackApiKey = extractFallbackKey(req);
    try {
      const competitors = Array.isArray(req.body?.competitors)
        ? req.body.competitors.filter((c: unknown): c is string => typeof c === 'string')
        : [];
      if (competitors.length === 0) {
        res.json({ candidates: [], sourceStats: [] });
        return;
      }
      const excludeDomains = Array.isArray(req.body?.excludeDomains)
        ? req.body.excludeDomains.filter((d: unknown): d is string => typeof d === 'string')
        : [];
      const result = await discoverCompetitorClienteleCandidates({
        competitors,
        scopeContext:
          req.body?.scopeContext && typeof req.body.scopeContext === 'object'
            ? (req.body.scopeContext as DiscoveryScopeContext)
            : undefined,
        maxPerCompetitor: Number(req.body?.maxPerCompetitor) || 12,
        excludedSet: new Set(excludeDomains.map((d: string) => d.trim().toLowerCase())),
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

  app.get('/api/pipeline/run-logs/:runId', async (req: Request, res: Response) => {
    try {
      const runId = String(req.params.runId || '').trim();
      if (!runId) {
        res.status(400).json({ ok: false, logs: [], error: 'Missing runId.' });
        return;
      }
      const caller = await verifyWorkspaceCaller(
        req.headers.authorization,
        typeof req.headers['x-active-persona'] === 'string'
          ? req.headers['x-active-persona']
          : undefined,
      );
      if (!caller.authenticated) {
        res.status(401).json({ ok: false, logs: [], error: 'Authentication required.' });
        return;
      }
      const { logs } = getTechLogs({ runId, limit: 800 });
      res.json({ ok: true, runId, logs });
    } catch (err) {
      res.status(500).json({
        ok: false,
        logs: [],
        error: redactSecret(err instanceof Error ? err.message : String(err)),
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
        competitors: Array.isArray(req.body?.competitors)
          ? req.body.competitors.filter((c: unknown): c is string => typeof c === 'string')
          : undefined,
        existingCompetitorTags: Array.isArray(req.body?.existingCompetitorTags)
          ? req.body.existingCompetitorTags.filter((c: unknown): c is string => typeof c === 'string')
          : undefined,
        existingCompetitorEvidence:
          typeof req.body?.existingCompetitorEvidence === 'string'
            ? req.body.existingCompetitorEvidence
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
        let crawlTimer: ReturnType<typeof setTimeout> | undefined;
        try {
          const crawled = await Promise.race([
            crawlDomainForensic(domain, modelPolicy, fallbackApiKey),
            new Promise<null>((resolve) => {
              crawlTimer = setTimeout(() => resolve(null), 15_000);
            }),
          ]);
          if (crawled) {
            pages = crawled.pages;
            mxValid = crawled.mxValid;
          }
        } catch {
          // Non-fatal: proceed with public forum scraping even if website is unreachable
        } finally {
          if (crawlTimer) clearTimeout(crawlTimer);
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
        const canSwitchUp = caller.availableUserTypes.includes('super_admin');
        res.status(403).json({
          ok: false,
          error: canSwitchUp
            ? 'You are currently working in Business View. Switch to Super Admin View to inspect workspace code.'
            : 'Code inspection is restricted to Super Admin View.',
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
        const canSwitchUp = caller.availableUserTypes.includes('super_admin');
        res.status(403).json({
          ok: false,
          message: canSwitchUp
            ? 'You are currently working in Business View. Switch to Super Admin View to edit code.'
            : 'Code changes are restricted to Super Admin View.',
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
      const scopes: Array<{ scopeId: string; name: string }> = Array.isArray(req.body?.scopes)
        ? req.body.scopes
        : [];
      const buffer = await buildExportWorkbook(leads, contacts, scopes);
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

  // --- Super Admin Technical Logs & Run Observability Endpoints ---
  app.get('/api/admin/tech-logs', async (req: Request, res: Response) => {
    try {
      const caller = await verifyWorkspaceCaller(
        req.headers.authorization,
        typeof req.headers['x-active-persona'] === 'string'
          ? req.headers['x-active-persona']
          : undefined,
      );
      if (!caller.authenticated) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      if (!caller.isSuperAdmin) {
        res.status(403).json({ error: 'Technical logs are restricted to Super Admin View.' });
        return;
      }
      const { logs, totalBuffered } = getTechLogs({
        level: typeof req.query.level === 'string' ? (req.query.level as 'all' | 'info' | 'warn' | 'error') : 'all',
        subsystem: typeof req.query.subsystem === 'string' ? (req.query.subsystem as 'ALL') : 'ALL',
        runId: typeof req.query.runId === 'string' ? req.query.runId : undefined,
        scopeId: typeof req.query.scopeId === 'string' ? req.query.scopeId : undefined,
        q: typeof req.query.q === 'string' ? req.query.q : undefined,
        limit: Number(req.query.limit) || 400,
      });
      res.json({
        ok: true,
        logs,
        totalBuffered,
        runtime: getRuntimeMetrics(),
      });
    } catch (err) {
      res.status(500).json({
        error: redactSecret(err instanceof Error ? err.message : String(err)),
      });
    }
  });

  app.post('/api/admin/tech-logs/clear', async (req: Request, res: Response) => {
    try {
      const caller = await verifyWorkspaceCaller(
        req.headers.authorization,
        typeof req.headers['x-active-persona'] === 'string'
          ? req.headers['x-active-persona']
          : undefined,
      );
      if (!caller.authenticated) {
        res.status(401).json({ ok: false, error: 'Authentication required.' });
        return;
      }
      if (!caller.isSuperAdmin) {
        res.status(403).json({ ok: false, error: 'Restricted to Super Admin View.' });
        return;
      }
      const clearedCount = clearTechLogs();
      res.json({ ok: true, clearedCount });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: redactSecret(err instanceof Error ? err.message : String(err)),
      });
    }
  });

  app.post('/api/admin/tech-logs/export', async (req: Request, res: Response) => {
    try {
      const caller = await verifyWorkspaceCaller(
        req.headers.authorization,
        typeof req.headers['x-active-persona'] === 'string'
          ? req.headers['x-active-persona']
          : undefined,
      );
      if (!caller.authenticated) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      if (!caller.isSuperAdmin) {
        res.status(403).json({ error: 'Observability export is restricted to Super Admin View.' });
        return;
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const runIdFilter = typeof body.runId === 'string' ? body.runId.trim() : '';
      const { logs: serverLogs } = getTechLogs({ runId: runIdFilter || undefined, limit: 2500 });
      const clientLogs = Array.isArray(body.techLogs) ? body.techLogs : [];
      const seenIds = new Set<string>();
      const mergedLogs = [...clientLogs, ...serverLogs].filter((l) => {
        if (!l || typeof l !== 'object') return false;
        const id = String((l as { id?: string }).id || `${(l as { timestamp?: string }).timestamp}_${(l as { message?: string }).message}`);
        if (seenIds.has(id)) return false;
        seenIds.add(id);
        return true;
      });
      const versionChanges = Array.isArray(body.versionChanges) ? body.versionChanges : [];
      const runs = Array.isArray(body.runs) ? body.runs : [];
      const scopes = Array.isArray(body.scopes) ? body.scopes : [];
      const buffer = await buildObservabilityWorkbook({
        techLogs: mergedLogs,
        versionChanges,
        runs,
        scopes,
      });
      const filename = `jio-vantage-observability-${runIdFilter ? `${runIdFilter}-` : ''}${new Date().toISOString().slice(0, 10)}.xlsx`;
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

  // --- Persistent Background Job Routes (Survive tab close, reload, throttling) ---

  const extractMcpTokensMap = (raw: unknown): Record<string, string> => {
    const out: Record<string, string> = {};
    if (!raw || typeof raw !== 'object') return out;
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim()) {
        out[k.slice(0, 128)] = v.trim().slice(0, 2000);
      }
    }
    return out;
  };

  app.get('/api/jobs', async (req: Request, res: Response) => {
    try {
      const caller = await verifyWorkspaceCaller(
        req.headers.authorization,
        typeof req.headers['x-active-persona'] === 'string'
          ? req.headers['x-active-persona']
          : undefined,
      );
      if (!caller.authenticated) {
        res.status(401).json({ ok: false, jobs: [], error: 'Authentication required.' });
        return;
      }
      const scopeId = typeof req.query.scopeId === 'string' ? req.query.scopeId.trim() : '';
      const jobs = backgroundJobManager.listJobs({
        ownerId: caller.uid,
        scopeId: scopeId || undefined,
        includeAllOwners: caller.isSuperAdmin,
      });
      res.json({ ok: true, jobs });
    } catch (err) {
      res.status(500).json({
        ok: false,
        jobs: [],
        error: redactSecret(err instanceof Error ? err.message : String(err)),
      });
    }
  });

  app.get('/api/jobs/:runId', async (req: Request, res: Response) => {
    try {
      const caller = await verifyWorkspaceCaller(
        req.headers.authorization,
        typeof req.headers['x-active-persona'] === 'string'
          ? req.headers['x-active-persona']
          : undefined,
      );
      if (!caller.authenticated) {
        res.status(401).json({ ok: false, error: 'Authentication required.' });
        return;
      }
      const runId = String(req.params.runId || '').trim();
      const jobOwner = backgroundJobManager.getJobOwnerId(runId);
      if (!jobOwner) {
        res.status(404).json({ ok: false, error: 'Background job checkpoint not found.' });
        return;
      }
      if (!caller.isSuperAdmin && jobOwner !== caller.uid) {
        res.status(403).json({ ok: false, error: 'Access denied for this background job.' });
        return;
      }
      const sinceSeq = Number(req.query.sinceSeq) || 0;
      const snapshot = backgroundJobManager.getJobSnapshot(runId, sinceSeq);
      if (!snapshot) {
        res.status(404).json({ ok: false, error: 'Background job checkpoint not found.' });
        return;
      }
      res.json(snapshot);
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: redactSecret(err instanceof Error ? err.message : String(err)),
      });
    }
  });

  app.post('/api/jobs/start', async (req: Request, res: Response) => {
    const primaryApiKey = extractPrimaryApiKey(req);
    const fallbackApiKey = extractFallbackKey(req);
    try {
      const caller = await verifyWorkspaceCaller(
        req.headers.authorization,
        typeof req.headers['x-active-persona'] === 'string'
          ? req.headers['x-active-persona']
          : undefined,
      );
      if (!caller.authenticated) {
        res.status(401).json({ ok: false, error: 'Authentication required.' });
        return;
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const scope = body.scope;
      if (!scope || typeof scope !== 'object' || typeof scope.scopeId !== 'string') {
        res.status(400).json({ ok: false, error: 'Valid target scope payload is required.' });
        return;
      }
      const ownsScope = scope.ownerId === caller.uid;
      if (
        !caller.isSuperAdmin &&
        (caller.role === 'none' || (caller.role === 'viewer' && !ownsScope))
      ) {
        res.status(403).json({ ok: false, error: 'Run permission is required to start background jobs.' });
        return;
      }
      if (
        !caller.isSuperAdmin &&
        !caller.allScopes &&
        !ownsScope &&
        !caller.allowedScopeIds.includes(scope.scopeId)
      ) {
        res.status(403).json({ ok: false, error: 'You do not have permission for this scope.' });
        return;
      }

      const enrichmentCfg = extractServerEnrichmentConfig(req);
      const jobInput: StartBackgroundJobInput = {
        runId: typeof body.runId === 'string' ? body.runId.trim() : '',
        ownerId: caller.uid,
        actorEmail: caller.email,
        jobType: body.jobType === 'enrich_pending_batch' ? 'enrich_pending_batch' : 'pipeline',
        scope,
        allScopes: Array.isArray(body.allScopes) ? body.allScopes : undefined,
        activeRules: Array.isArray(body.activeRules) ? body.activeRules : [],
        customSources: Array.isArray(body.customSources) ? body.customSources : [],
        mcpConnectors: Array.isArray(body.mcpConnectors) ? body.mcpConnectors : [],
        modelPolicy: body.modelPolicy,
        triggerMode: body.triggerMode || 'daily_batch',
        stageMode: body.stageMode,
        overrideSourceIds: Array.isArray(body.overrideSourceIds)
          ? body.overrideSourceIds
          : undefined,
        existingDomains: Array.isArray(body.existingDomains) ? body.existingDomains : [],
        initialItems: Array.isArray(body.initialItems) ? body.initialItems : undefined,
        importOnly: Boolean(body.importOnly),
        reprocessCompleted: Boolean(body.reprocessCompleted),
        skipAlreadyEnriched: Boolean(body.skipAlreadyEnriched),
        forceEnrichAll: Boolean(body.forceEnrichAll),
        useApplicableMcpConnectors: body.useApplicableMcpConnectors !== false,
        manualInput: typeof body.manualInput === 'string' ? body.manualInput : '',
      };

      const job = backgroundJobManager.startJob(jobInput, {
        primaryApiKey,
        fallbackApiKey,
        enrichmentKeys: enrichmentCfg.keys,
        disabledEnrichmentProviders: enrichmentCfg.disabled,
        mcpAuthTokens: extractMcpTokensMap(body.mcpAuthTokens),
      });

      res.json({ ok: true, job });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: redactSecret(err instanceof Error ? err.message : String(err), [
          primaryApiKey,
          fallbackApiKey,
        ]),
      });
    }
  });

  app.post('/api/jobs/:runId/resume', async (req: Request, res: Response) => {
    const primaryApiKey = extractPrimaryApiKey(req);
    const fallbackApiKey = extractFallbackKey(req);
    try {
      const caller = await verifyWorkspaceCaller(
        req.headers.authorization,
        typeof req.headers['x-active-persona'] === 'string'
          ? req.headers['x-active-persona']
          : undefined,
      );
      if (!caller.authenticated) {
        res.status(401).json({ ok: false, error: 'Authentication required.' });
        return;
      }
      const runId = String(req.params.runId || '').trim();
      const jobOwner = backgroundJobManager.getJobOwnerId(runId);
      if (!jobOwner) {
        res.status(404).json({ ok: false, error: 'Background job checkpoint not found.' });
        return;
      }
      if (!caller.isSuperAdmin && jobOwner !== caller.uid) {
        res.status(403).json({ ok: false, error: 'Access denied for this background job.' });
        return;
      }

      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const enrichmentCfg = extractServerEnrichmentConfig(req);
      const job = backgroundJobManager.resumeJob(
        runId,
        {
          primaryApiKey,
          fallbackApiKey,
          enrichmentKeys: enrichmentCfg.keys,
          disabledEnrichmentProviders: enrichmentCfg.disabled,
          mcpAuthTokens: extractMcpTokensMap(body.mcpAuthTokens),
        },
        {
          scope: body.scope && typeof body.scope === 'object' ? body.scope : undefined,
          activeRules: Array.isArray(body.activeRules) ? body.activeRules : undefined,
          customSources: Array.isArray(body.customSources) ? body.customSources : undefined,
          mcpConnectors: Array.isArray(body.mcpConnectors) ? body.mcpConnectors : undefined,
          modelPolicy: body.modelPolicy && typeof body.modelPolicy === 'object' ? body.modelPolicy : undefined,
        },
      );
      res.json({ ok: true, job });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: redactSecret(err instanceof Error ? err.message : String(err), [
          primaryApiKey,
          fallbackApiKey,
        ]),
      });
    }
  });

  app.post('/api/jobs/:runId/stop', async (req: Request, res: Response) => {
    try {
      const caller = await verifyWorkspaceCaller(
        req.headers.authorization,
        typeof req.headers['x-active-persona'] === 'string'
          ? req.headers['x-active-persona']
          : undefined,
      );
      if (!caller.authenticated) {
        res.status(401).json({ ok: false, error: 'Authentication required.' });
        return;
      }
      const runId = String(req.params.runId || '').trim();
      const jobOwner = backgroundJobManager.getJobOwnerId(runId);
      if (!jobOwner) {
        res.status(404).json({ ok: false, error: 'Background job not found.' });
        return;
      }
      if (!caller.isSuperAdmin && jobOwner !== caller.uid) {
        res.status(403).json({ ok: false, error: 'Access denied for this background job.' });
        return;
      }
      const job = await backgroundJobManager.stopJob(runId);
      res.json({ ok: true, job });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: redactSecret(err instanceof Error ? err.message : String(err)),
      });
    }
  });

  app.post('/api/jobs/:runId/ack-sync', async (req: Request, res: Response) => {
    try {
      const caller = await verifyWorkspaceCaller(
        req.headers.authorization,
        typeof req.headers['x-active-persona'] === 'string'
          ? req.headers['x-active-persona']
          : undefined,
      );
      if (!caller.authenticated) {
        res.status(401).json({ ok: false, error: 'Authentication required.' });
        return;
      }
      const runId = String(req.params.runId || '').trim();
      const jobOwner = backgroundJobManager.getJobOwnerId(runId);
      if (!jobOwner) {
        res.status(404).json({ ok: false, error: 'Background job not found.' });
        return;
      }
      if (!caller.isSuperAdmin && jobOwner !== caller.uid) {
        res.status(403).json({ ok: false, error: 'Access denied for this background job.' });
        return;
      }
      const syncedSeq = Number(req.body?.syncedSeq) || 0;
      const job = backgroundJobManager.ackSync(runId, syncedSeq);
      res.json({ ok: true, job });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: redactSecret(err instanceof Error ? err.message : String(err)),
      });
    }
  });

  app.delete('/api/jobs/:runId', async (req: Request, res: Response) => {
    try {
      const caller = await verifyWorkspaceCaller(
        req.headers.authorization,
        typeof req.headers['x-active-persona'] === 'string'
          ? req.headers['x-active-persona']
          : undefined,
      );
      if (!caller.authenticated) {
        res.status(401).json({ ok: false, error: 'Authentication required.' });
        return;
      }
      const runId = String(req.params.runId || '').trim();
      const jobOwner = backgroundJobManager.getJobOwnerId(runId);
      if (!jobOwner) {
        res.status(404).json({ ok: false, error: 'Background job not found.' });
        return;
      }
      if (!caller.isSuperAdmin && jobOwner !== caller.uid) {
        res.status(403).json({ ok: false, error: 'Access denied for this background job.' });
        return;
      }
      const dismissed = backgroundJobManager.dismissJob(runId);
      if (!dismissed) {
        res.status(400).json({ ok: false, error: 'Cannot dismiss a running background job. Pause it first.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: redactSecret(err instanceof Error ? err.message : String(err)),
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
