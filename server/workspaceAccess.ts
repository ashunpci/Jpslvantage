import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { UserType, WorkspaceCodeApplyResponse } from '../src/shared/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKSPACE_ROOT = path.resolve(__dirname, '..');

const BOOTSTRAP_SUPER_ADMIN_EMAILS = new Set([
  'adashutosh@gmail.com',
  'ashutosh.dubey@jfs.in',
]);

const ALLOWED_ROOT_DIRS = ['src', 'server'] as const;
const ALLOWED_EXTENSIONS = new Set(['.ts', '.tsx', '.css', '.json']);
const BLOCKED_RELATIVE_PATHS = new Set([
  'server/workspaceAccess.ts',
  'src/lib/firebase.ts',
]);
const MAX_EDITABLE_FILE_BYTES = 160 * 1024;

interface FirebaseClientConfig {
  projectId: string;
  apiKey: string;
  firestoreDatabaseId: string;
}

export interface VerifiedWorkspaceCaller {
  authenticated: boolean;
  email: string;
  uid: string;
  userType: UserType;
  baseUserType: UserType;
  availableUserTypes: UserType[];
  isSuperAdmin: boolean;
  canEditCode: boolean;
  role: 'viewer' | 'operator' | 'admin' | 'none';
  allScopes: boolean;
  allowedScopeIds: string[];
}

interface CacheEntry {
  caller: VerifiedWorkspaceCaller;
  expiresAt: number;
}

const callerCache = new Map<string, CacheEntry>();
let cachedFirebaseConfig: FirebaseClientConfig | null = null;

function loadFirebaseConfig(): FirebaseClientConfig | null {
  if (cachedFirebaseConfig) return cachedFirebaseConfig;
  try {
    const raw = fs.readFileSync(path.join(WORKSPACE_ROOT, 'firebase-applet-config.json'), 'utf8');
    const parsed = JSON.parse(raw) as Partial<FirebaseClientConfig>;
    if (!parsed.apiKey || !parsed.projectId) return null;
    cachedFirebaseConfig = {
      apiKey: parsed.apiKey,
      projectId: parsed.projectId,
      firestoreDatabaseId: parsed.firestoreDatabaseId || '(default)',
    };
    return cachedFirebaseConfig;
  } catch {
    return null;
  }
}

function unauthenticatedCaller(): VerifiedWorkspaceCaller {
  return {
    authenticated: false,
    email: '',
    uid: '',
    userType: 'business',
    baseUserType: 'business',
    availableUserTypes: ['business'],
    isSuperAdmin: false,
    canEditCode: false,
    role: 'none',
    allScopes: false,
    allowedScopeIds: [],
  };
}

function readFirestoreString(fields: Record<string, unknown>, key: string): string {
  const val = fields[key] as { stringValue?: string } | undefined;
  return typeof val?.stringValue === 'string' ? val.stringValue : '';
}

function readFirestoreBool(fields: Record<string, unknown>, key: string): boolean {
  const val = fields[key] as { booleanValue?: boolean } | undefined;
  return val?.booleanValue === true;
}

function readFirestoreStringArray(fields: Record<string, unknown>, key: string): string[] {
  const val = fields[key] as { arrayValue?: { values?: Array<{ stringValue?: string }> } } | undefined;
  const items = val?.arrayValue?.values;
  if (!Array.isArray(items)) return [];
  return items
    .map((v) => (typeof v?.stringValue === 'string' ? v.stringValue : ''))
    .filter(Boolean);
}

const PERSONA_ORDER: readonly UserType[] = ['super_admin', 'tech', 'business'];

function resolveServerAvailableUserTypes(
  rawAllowed: string[],
  isSuperAdmin: boolean,
  rawUserType: string,
): UserType[] {
  if (isSuperAdmin) {
    return ['super_admin', 'tech', 'business'];
  }
  const picked = new Set<UserType>();
  for (const item of rawAllowed) {
    if (item === 'tech' || item === 'business') {
      picked.add(item);
    }
  }
  if (picked.size === 0) {
    if (rawUserType === 'tech') {
      picked.add('tech');
      picked.add('business');
    } else {
      picked.add('business');
    }
  }
  return PERSONA_ORDER.filter((t) => t !== 'super_admin' && picked.has(t));
}

/**
 * Strictly steps down a verified caller's active persona if (and only if) the requested
 * persona is explicitly inside their server-verified `availableUserTypes`.
 * NEVER escalates a caller's permissions beyond their verified grant.
 */
export function applyServerPersonaStepDown(
  baseCaller: VerifiedWorkspaceCaller,
  requestedPersona?: string | null,
): VerifiedWorkspaceCaller {
  if (!baseCaller.authenticated || !requestedPersona || typeof requestedPersona !== 'string') {
    return baseCaller;
  }
  const normalized = requestedPersona.trim().toLowerCase() as UserType;
  if (normalized !== 'super_admin' && normalized !== 'tech' && normalized !== 'business') {
    return baseCaller;
  }
  if (!baseCaller.availableUserTypes.includes(normalized)) {
    return baseCaller;
  }
  if (normalized === 'super_admin') {
    return baseCaller.isSuperAdmin ? baseCaller : baseCaller;
  }
  if (normalized === 'tech') {
    return {
      ...baseCaller,
      userType: 'tech',
      isSuperAdmin: false,
      canEditCode: true,
    };
  }
  // normalized === 'business'
  return {
    ...baseCaller,
    userType: 'business',
    isSuperAdmin: false,
    canEditCode: false,
  };
}

/**
 * Verifies the caller's Firebase Auth ID token server-side via Google Identity Toolkit
 * and resolves their authoritative userType ('super_admin' | 'tech' | 'business') from
 * bootstrap admins or their Firestore accessGrants/{email} document, applying an optional
 * strict step-down persona if the caller holds access to that role.
 */
export async function verifyWorkspaceCaller(
  authHeader: string | undefined,
  requestedPersona?: string | null,
): Promise<VerifiedWorkspaceCaller> {
  if (!authHeader || typeof authHeader !== 'string') return unauthenticatedCaller();
  const match = authHeader.trim().match(/^Bearer\s+([A-Za-z0-9._-]+)$/);
  if (!match) return unauthenticatedCaller();
  const idToken = match[1];
  if (idToken.length < 40 || idToken.length > 8192) return unauthenticatedCaller();

  const tokenHash = crypto.createHash('sha256').update(idToken).digest('hex');
  const cached = callerCache.get(tokenHash);
  if (cached && cached.expiresAt > Date.now()) {
    return applyServerPersonaStepDown(cached.caller, requestedPersona);
  }

  const fbConfig = loadFirebaseConfig();
  if (!fbConfig) return unauthenticatedCaller();

  try {
    const lookupRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(fbConfig.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      },
    );
    if (!lookupRes.ok) return unauthenticatedCaller();

    const lookupData = (await lookupRes.json()) as {
      users?: Array<{ localId?: string; email?: string; emailVerified?: boolean }>;
    };
    const fbUser = lookupData.users?.[0];
    const email = (fbUser?.email || '').trim().toLowerCase();
    const uid = (fbUser?.localId || '').trim();
    if (!email || !uid) return unauthenticatedCaller();

    // 1. Bootstrap Super Admins always have verified Super Admin & all 3 switchable personas
    if (BOOTSTRAP_SUPER_ADMIN_EMAILS.has(email)) {
      const caller: VerifiedWorkspaceCaller = {
        authenticated: true,
        email,
        uid,
        userType: 'super_admin',
        baseUserType: 'super_admin',
        availableUserTypes: ['super_admin', 'tech', 'business'],
        isSuperAdmin: true,
        canEditCode: true,
        role: 'admin',
        allScopes: true,
        allowedScopeIds: [],
      };
      callerCache.set(tokenHash, { caller, expiresAt: Date.now() + 20_000 });
      return applyServerPersonaStepDown(caller, requestedPersona);
    }

    // 2. Fetch the user's own accessGrants/{email} document from Firestore using their verified Bearer token
    const docUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      fbConfig.projectId,
    )}/databases/${encodeURIComponent(fbConfig.firestoreDatabaseId)}/documents/accessGrants/${encodeURIComponent(
      email,
    )}`;

    const grantRes = await fetch(docUrl, {
      method: 'GET',
      headers: { Authorization: `Bearer ${idToken}` },
    });

    if (!grantRes.ok) {
      const caller: VerifiedWorkspaceCaller = {
        authenticated: true,
        email,
        uid,
        userType: 'business',
        baseUserType: 'business',
        availableUserTypes: ['business'],
        isSuperAdmin: false,
        canEditCode: false,
        role: 'none',
        allScopes: false,
        allowedScopeIds: [],
      };
      callerCache.set(tokenHash, { caller, expiresAt: Date.now() + 10_000 });
      return caller;
    }

    const grantDoc = (await grantRes.json()) as { fields?: Record<string, unknown> };
    const fields = grantDoc.fields || {};
    const isActive = readFirestoreBool(fields, 'isActive');
    if (!isActive) {
      const caller: VerifiedWorkspaceCaller = {
        authenticated: true,
        email,
        uid,
        userType: 'business',
        baseUserType: 'business',
        availableUserTypes: ['business'],
        isSuperAdmin: false,
        canEditCode: false,
        role: 'none',
        allScopes: false,
        allowedScopeIds: [],
      };
      callerCache.set(tokenHash, { caller, expiresAt: Date.now() + 10_000 });
      return caller;
    }

    const rawRole = readFirestoreString(fields, 'role');
    const role: 'viewer' | 'operator' | 'admin' =
      rawRole === 'admin' || rawRole === 'operator' ? rawRole : 'viewer';
    const allScopes = role === 'admin' && readFirestoreBool(fields, 'allScopes');
    const allowedScopeIds = readFirestoreStringArray(fields, 'allowedScopeIds');
    const rawUserType = readFirestoreString(fields, 'userType');
    const rawAllowedUserTypes = readFirestoreStringArray(fields, 'allowedUserTypes');

    const isSuperAdmin = role === 'admin' && allScopes;
    const availableUserTypes = resolveServerAvailableUserTypes(
      rawAllowedUserTypes,
      isSuperAdmin,
      rawUserType,
    );
    const userType: UserType = isSuperAdmin
      ? 'super_admin'
      : availableUserTypes.includes('tech') &&
          (rawUserType === 'tech' || !availableUserTypes.includes('business'))
        ? 'tech'
        : 'business';

    const caller: VerifiedWorkspaceCaller = {
      authenticated: true,
      email,
      uid,
      userType,
      baseUserType: userType,
      availableUserTypes,
      isSuperAdmin,
      canEditCode: isSuperAdmin || userType === 'tech',
      role,
      allScopes,
      allowedScopeIds,
    };
    callerCache.set(tokenHash, { caller, expiresAt: Date.now() + 20_000 });
    return applyServerPersonaStepDown(caller, requestedPersona);
  } catch {
    return unauthenticatedCaller();
  }
}

/**
 * Validates and confines a relative workspace file path strictly inside `src/` or `server/`.
 * Blocks path traversal, hidden files, symlinks outside sandbox, and protected security modules.
 */
export function resolveSafeWorkspacePath(
  rawRelativePath: string,
  options: { allowCreate?: boolean } = {},
): { ok: true; relativePath: string; absolutePath: string } | { ok: false; error: string } {
  if (typeof rawRelativePath !== 'string' || !rawRelativePath.trim()) {
    return { ok: false, error: 'File path is required.' };
  }
  if (rawRelativePath.includes('\0')) {
    return { ok: false, error: 'Invalid file path.' };
  }

  const normalized = rawRelativePath
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');

  const segments = normalized.split('/').filter(Boolean);
  if (segments.length < 2) {
    return { ok: false, error: 'File must be inside src/ or server/.' };
  }
  for (const seg of segments) {
    if (seg === '.' || seg === '..' || seg.startsWith('.')) {
      return { ok: false, error: 'Hidden paths and directory traversal are not allowed.' };
    }
  }

  const rootDir = segments[0];
  if (!(ALLOWED_ROOT_DIRS as readonly string[]).includes(rootDir)) {
    return { ok: false, error: 'Only files inside src/ and server/ can be inspected or modified.' };
  }

  const ext = path.extname(normalized).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    return { ok: false, error: `Unsupported file extension "${ext}". Allowed: .ts, .tsx, .css, .json.` };
  }

  const cleanRel = segments.join('/');
  if (BLOCKED_RELATIVE_PATHS.has(cleanRel)) {
    return { ok: false, error: `Protected core security module "${cleanRel}" cannot be modified via chat.` };
  }

  const allowedRootAbs = path.resolve(WORKSPACE_ROOT, rootDir);
  const resolved = path.resolve(WORKSPACE_ROOT, cleanRel);
  if (!resolved.startsWith(allowedRootAbs + path.sep)) {
    return { ok: false, error: 'Resolved file path escaped the allowed directory.' };
  }

  // Symlink confinement check on existing file or nearest existing ancestor
  try {
    const rootReal = fs.realpathSync(allowedRootAbs);
    let checkPath = resolved;
    while (!fs.existsSync(checkPath) && checkPath !== allowedRootAbs) {
      if (!options.allowCreate) {
        return { ok: false, error: `File not found: ${cleanRel}` };
      }
      checkPath = path.dirname(checkPath);
    }
    const targetReal = fs.realpathSync(checkPath);
    if (targetReal !== rootReal && !targetReal.startsWith(rootReal + path.sep)) {
      return { ok: false, error: 'Symlink path outside allowed workspace directory is blocked.' };
    }
  } catch {
    return { ok: false, error: 'Could not verify target file path.' };
  }

  return { ok: true, relativePath: cleanRel, absolutePath: resolved };
}

export async function listEditableWorkspaceFiles(): Promise<string[]> {
  const results: string[] = [];

  async function walk(absDir: string, relPrefix: string) {
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'dist') {
        continue;
      }
      const nextRel = `${relPrefix}/${entry.name}`;
      const nextAbs = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        await walk(nextAbs, nextRel);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (ALLOWED_EXTENSIONS.has(ext) && !BLOCKED_RELATIVE_PATHS.has(nextRel)) {
          results.push(nextRel);
        }
      }
    }
  }

  for (const root of ALLOWED_ROOT_DIRS) {
    await walk(path.join(WORKSPACE_ROOT, root), root);
  }
  return results.sort();
}

export async function readSafeWorkspaceFile(
  relPath: string,
  maxChars = 14000,
): Promise<{ ok: true; filePath: string; content: string; truncated: boolean } | { ok: false; error: string }> {
  const check = resolveSafeWorkspacePath(relPath, { allowCreate: false });
  if (!check.ok) return check;
  try {
    const stat = await fsp.stat(check.absolutePath);
    if (!stat.isFile()) return { ok: false, error: 'Target is not a regular file.' };
    if (stat.size > MAX_EDITABLE_FILE_BYTES) {
      return { ok: false, error: 'File exceeds maximum safe inspection size.' };
    }
    const raw = await fsp.readFile(check.absolutePath, 'utf8');
    const truncated = raw.length > maxChars;
    return {
      ok: true,
      filePath: check.relativePath,
      content: truncated ? raw.slice(0, maxChars) + '\n/* ... truncated ... */' : raw,
      truncated,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to read file.' };
  }
}

export async function applySafeWorkspaceEdit(params: {
  filePath: string;
  mode: 'edit' | 'create' | 'revert';
  findText?: string;
  replaceText?: string;
  fullContent?: string;
}): Promise<WorkspaceCodeApplyResponse> {
  const allowCreate = params.mode === 'create' || params.mode === 'revert';
  const check = resolveSafeWorkspacePath(params.filePath, { allowCreate });
  if (!check.ok) {
    return { ok: false, filePath: params.filePath, mode: params.mode, message: check.error };
  }

  try {
    if (params.mode === 'create') {
      if (fs.existsSync(check.absolutePath)) {
        return {
          ok: false,
          filePath: check.relativePath,
          mode: 'create',
          message: `File ${check.relativePath} already exists. Use edit mode instead.`,
        };
      }
      const content = typeof params.fullContent === 'string' ? params.fullContent : '';
      if (!content.trim()) {
        return { ok: false, filePath: check.relativePath, mode: 'create', message: 'File content cannot be empty.' };
      }
      if (Buffer.byteLength(content, 'utf8') > MAX_EDITABLE_FILE_BYTES) {
        return { ok: false, filePath: check.relativePath, mode: 'create', message: 'File content exceeds size limit.' };
      }
      await fsp.mkdir(path.dirname(check.absolutePath), { recursive: true });
      await fsp.writeFile(check.absolutePath, content, 'utf8');
      return {
        ok: true,
        filePath: check.relativePath,
        mode: 'create',
        previousContent: '',
        updatedSnippet: content.slice(0, 800),
        message: `Created ${check.relativePath}.`,
      };
    }

    if (params.mode === 'revert') {
      const content = typeof params.fullContent === 'string' ? params.fullContent : '';
      if (content === '') {
        if (fs.existsSync(check.absolutePath)) {
          await fsp.unlink(check.absolutePath);
        }
        return {
          ok: true,
          filePath: check.relativePath,
          mode: 'revert',
          message: `Removed newly created file ${check.relativePath}.`,
        };
      }
      if (Buffer.byteLength(content, 'utf8') > MAX_EDITABLE_FILE_BYTES) {
        return { ok: false, filePath: check.relativePath, mode: 'revert', message: 'Revert payload exceeds size limit.' };
      }
      await fsp.writeFile(check.absolutePath, content, 'utf8');
      return {
        ok: true,
        filePath: check.relativePath,
        mode: 'revert',
        message: `Reverted ${check.relativePath} to its previous version.`,
      };
    }

    // mode === 'edit'
    const previousContent = await fsp.readFile(check.absolutePath, 'utf8');
    const findText = typeof params.findText === 'string' ? params.findText : '';
    const replaceText = typeof params.replaceText === 'string' ? params.replaceText : '';
    if (!findText) {
      return {
        ok: false,
        filePath: check.relativePath,
        mode: 'edit',
        message: 'findText is required to apply a targeted code edit.',
      };
    }

    const firstIdx = previousContent.indexOf(findText);
    if (firstIdx === -1) {
      return {
        ok: false,
        filePath: check.relativePath,
        mode: 'edit',
        message: `Could not locate the target snippet in ${check.relativePath}. It may have already changed.`,
      };
    }
    const secondIdx = previousContent.indexOf(findText, firstIdx + findText.length);
    if (secondIdx !== -1) {
      return {
        ok: false,
        filePath: check.relativePath,
        mode: 'edit',
        message: `Target snippet matched multiple places in ${check.relativePath}. Provide more surrounding context.`,
      };
    }

    const nextContent =
      previousContent.slice(0, firstIdx) +
      replaceText +
      previousContent.slice(firstIdx + findText.length);

    if (Buffer.byteLength(nextContent, 'utf8') > MAX_EDITABLE_FILE_BYTES) {
      return {
        ok: false,
        filePath: check.relativePath,
        mode: 'edit',
        message: 'Resulting file exceeds maximum editable size.',
      };
    }

    await fsp.writeFile(check.absolutePath, nextContent, 'utf8');
    const previewStart = Math.max(0, firstIdx - 120);
    const previewEnd = Math.min(nextContent.length, firstIdx + replaceText.length + 120);
    return {
      ok: true,
      filePath: check.relativePath,
      mode: 'edit',
      previousContent,
      updatedSnippet: nextContent.slice(previewStart, previewEnd),
      message: `Updated ${check.relativePath}. Reload or navigate to see UI changes live.`,
    };
  } catch (err) {
    return {
      ok: false,
      filePath: check.relativePath,
      mode: params.mode,
      message: err instanceof Error ? err.message : 'Failed to update file.',
    };
  }
}
