/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ALLOWED_READ_EXTENSIONS = new Set([
  '.psd',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.svg',
  '.gif',
]);

export const ALLOWED_SAVE_EXTENSIONS = new Set([
  '.psd',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
]);

export const MIME_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.psd': 'image/vnd.adobe.photoshop',
};

export const MAX_STAGE_BYTES = 50 * 1024 * 1024;
export const MAX_STAGED_FILES = 64;

export const ANTIGRAVITY_WORKTREES_DIR = path.join(
  os.homedir(),
  '.gemini',
  'antigravity',
  'worktrees'
);

const BLOCKED_SYSTEM_PREFIXES = [
  '/etc',
  '/private/etc',
  '/System',
  '/System/Library/Keychains',
  '/Library/Keychains',
  '/usr',
  '/bin',
  '/sbin',
  '/dev',
  '/proc',
  '/sys',
  '/var/db',
  '/private/var/db',
];

const BLOCKED_WINDOWS_ROOT_DIRS = [
  'windows',
  'program files',
  'program files (x86)',
  'programdata',
  'system volume information',
  '$recycle.bin',
  'recovery',
];

const BLOCKED_CREDENTIAL_SEGMENTS = new Set([
  '.ssh',
  '.gnupg',
  '.aws',
  '.kube',
  '.docker',
  '.azure',
  '.gcp',
  '.git-credentials',
  '.netrc',
  '.npmrc',
]);

export function createAppError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

export function resolveDataDir(argv = process.argv.slice(2), env = process.env) {
  let cliDataDir = '';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--data-dir=')) {
      cliDataDir = arg.slice('--data-dir='.length);
      break;
    }
    if (arg.startsWith('--data_dir=')) {
      cliDataDir = arg.slice('--data_dir='.length);
      break;
    }
    if ((arg === '--data-dir' || arg === '--data_dir') && i + 1 < argv.length) {
      cliDataDir = argv[i + 1];
      break;
    }
  }

  const rawDir =
    cliDataDir.trim() ||
    (env.PAINT_STUDIO_DATA_DIR || '').trim() ||
    (env.PLUGIN_DATA || '').trim() ||
    path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'paint-studio');

  const resolved = path.resolve(expandInputPath(rawDir));
  fs.mkdirSync(resolved, { recursive: true });
  return resolved;
}

export function expandInputPath(rawPath, homeDir = os.homedir()) {
  if (typeof rawPath !== 'string') {
    throw createAppError('Path must be a string.', 400);
  }
  const trimmed = rawPath.trim();
  if (!trimmed) {
    throw createAppError('Path cannot be empty.', 400);
  }
  if (trimmed.includes('\0')) {
    throw createAppError('Invalid path: null byte detected.', 400);
  }
  if (trimmed === '~') return homeDir;
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(homeDir, trimmed.slice(2));
  }
  if (trimmed.startsWith('file://')) {
    const parsed = new URL(trimmed);
    if (parsed.hostname && parsed.hostname.toLowerCase() !== 'localhost') {
      throw createAppError('Invalid file URL: remote hosts are not allowed.', 400);
    }
    return fileURLToPath(parsed);
  }
  return trimmed;
}

function normalizeForPrefixCheck(p) {
  return p.replace(/\\/g, '/').toLowerCase();
}

function isWindowsBlockedPath(rawPath) {
  const normalized = normalizeForPrefixCheck(rawPath);
  const driveMatch = normalized.match(/^([a-z]):(?:\/(.*))?$/);
  if (!driveMatch) {
    return false;
  }
  const remainder = (driveMatch[2] || '').replace(/\/+$/, '');
  if (!remainder) {
    // Bare drive root like C:\ or C:/
    return true;
  }
  const firstSegment = remainder.split('/')[0];
  return BLOCKED_WINDOWS_ROOT_DIRS.includes(firstSegment);
}

function resolveWithDeepestExistingAncestorInternal(targetPath, depth) {
  let current = path.resolve(targetPath);
  const tail = [];

  while (true) {
    try {
      const real = fs.realpathSync(current);
      return tail.length > 0 ? path.join(real, ...tail.reverse()) : real;
    } catch {
      if (depth < 40) {
        let lstat = null;
        try {
          lstat = fs.lstatSync(current);
        } catch {
          lstat = null;
        }
        if (lstat && lstat.isSymbolicLink()) {
          try {
            const linkTarget = fs.readlinkSync(current);
            const resolvedLink = path.resolve(path.dirname(current), linkTarget);
            const combined = tail.length > 0 ? path.join(resolvedLink, ...tail.reverse()) : resolvedLink;
            return resolveWithDeepestExistingAncestorInternal(combined, depth + 1);
          } catch {
            // Fall through to ancestor walk
          }
        }
      }

      const parent = path.dirname(current);
      if (parent === current) {
        return path.resolve(targetPath);
      }
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

export function resolveWithDeepestExistingAncestor(targetPath) {
  return resolveWithDeepestExistingAncestorInternal(targetPath, 0);
}

export function assertNoDanglingSymlinkInChain(candidatePath) {
  let current = path.resolve(candidatePath);
  while (true) {
    const lstat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (lstat && lstat.isSymbolicLink()) {
      try {
        fs.realpathSync(current);
      } catch {
        throw createAppError(
          `Access denied: target path "${candidatePath}" traverses a dangling symlink.`,
          403
        );
      }
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
}

function hasBlockedCredentialSegment(normalizedPath) {
  const segments = normalizedPath.split('/').filter(Boolean);
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (BLOCKED_CREDENTIAL_SEGMENTS.has(seg)) {
      return true;
    }
    if (seg === '.config' && segments[i + 1] === 'gcloud') {
      return true;
    }
  }
  return false;
}

const BLOCKED_HOME_SUBPATHS = [
  'library/keychains',
  'appdata/local/microsoft/credentials',
  'appdata/roaming/microsoft/credentials',
  'appdata/roaming/microsoft/protect',
  'appdata/local/microsoft/vault',
  'appdata/roaming/microsoft/vault',
];

export function isBlockedSystemPath(candidatePath, { rejectBareHome = false, homeDir = os.homedir() } = {}) {
  if (typeof candidatePath !== 'string' || !candidatePath.trim()) {
    return true;
  }
  const trimmed = candidatePath.trim();
  // Check raw input first for cross-platform Windows paths (e.g. C:\Windows\System32)
  if (isWindowsBlockedPath(trimmed)) {
    return true;
  }
  // Check raw leading-'/' POSIX paths before path.resolve() turns '/etc' into 'D:\etc' on Windows
  if (trimmed.startsWith('/')) {
    const rawPosix = normalizeForPrefixCheck(trimmed).replace(/\/+/g, '/').replace(/\/+$/, '') || '/';
    if (rawPosix === '/' || hasBlockedCredentialSegment(rawPosix)) {
      return true;
    }
    for (const prefix of BLOCKED_SYSTEM_PREFIXES) {
      const lowerPrefix = normalizeForPrefixCheck(prefix).replace(/\/+$/, '');
      if (rawPosix === lowerPrefix || rawPosix.startsWith(`${lowerPrefix}/`)) {
        return true;
      }
    }
  }

  let normalizedInput = trimmed;
  if (trimmed === '~') {
    normalizedInput = homeDir;
  } else if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    normalizedInput = path.join(homeDir, trimmed.slice(2));
  }

  const candidates = new Set([path.resolve(normalizedInput)]);
  try {
    candidates.add(resolveWithDeepestExistingAncestor(normalizedInput));
  } catch {
    // Keep lexical candidate
  }

  const resolvedHome = path.resolve(homeDir);
  let realHome = resolvedHome;
  try {
    if (fs.existsSync(resolvedHome)) {
      realHome = fs.realpathSync(resolvedHome);
    }
  } catch {
    // Keep lexical home
  }

  const homeBlockedPrefixes = [];
  for (const h of new Set([resolvedHome, realHome])) {
    const lowerHome = normalizeForPrefixCheck(h).replace(/\/+$/, '');
    if (!lowerHome) continue;
    for (const sub of BLOCKED_HOME_SUBPATHS) {
      homeBlockedPrefixes.push(`${lowerHome}/${sub}`);
    }
  }

  const envWindowsBlocked = [
    process.env.SystemRoot,
    process.env.WINDIR,
    process.env.ProgramData,
  ]
    .filter((v) => typeof v === 'string' && v.trim())
    .map((v) => normalizeForPrefixCheck(path.resolve(v)).replace(/\/+$/, ''));

  for (const candidate of candidates) {
    if (isWindowsBlockedPath(candidate)) {
      return true;
    }
    // Filesystem root (e.g. "/" or "C:\")
    if (path.dirname(candidate) === candidate) {
      return true;
    }
    if (rejectBareHome && (candidate === resolvedHome || candidate === realHome)) {
      return true;
    }
    const lowerCandidate = normalizeForPrefixCheck(candidate).replace(/\/+$/, '') || '/';
    if (hasBlockedCredentialSegment(lowerCandidate)) {
      return true;
    }
    for (const homePrefix of homeBlockedPrefixes) {
      if (lowerCandidate === homePrefix || lowerCandidate.startsWith(`${homePrefix}/`)) {
        return true;
      }
    }
    for (const prefix of BLOCKED_SYSTEM_PREFIXES) {
      const lowerPrefix = normalizeForPrefixCheck(prefix).replace(/\/+$/, '');
      if (lowerCandidate === lowerPrefix || lowerCandidate.startsWith(`${lowerPrefix}/`)) {
        return true;
      }
    }
    for (const envPrefix of envWindowsBlocked) {
      if (lowerCandidate === envPrefix || lowerCandidate.startsWith(`${envPrefix}/`)) {
        return true;
      }
    }
  }

  return false;
}

export function validateRelativeTarget(rawTarget) {
  if (typeof rawTarget !== 'string' || !rawTarget.trim()) {
    throw createAppError('Target path must be a non-empty relative path.', 400);
  }
  const trimmed = rawTarget.trim();
  if (trimmed.includes('\0')) {
    throw createAppError('Invalid target path: null byte detected.', 400);
  }
  if (
    trimmed.startsWith('file://') ||
    trimmed === '~' ||
    trimmed.startsWith('~/') ||
    trimmed.startsWith('~\\')
  ) {
    throw createAppError('Invalid target path: must be a relative path within the workspace.', 400);
  }
  if (
    path.isAbsolute(trimmed) ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    /^[a-zA-Z]:/.test(trimmed)
  ) {
    throw createAppError('Invalid target path: absolute paths are not allowed.', 400);
  }
  const segments = trimmed.split(/[/\\]+/);
  for (const segment of segments) {
    if (segment === '..') {
      throw createAppError('Invalid target path: parent directory traversal ("..") is not allowed.', 400);
    }
  }
  const normalized = path.normalize(trimmed);
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith(`..${path.sep}`)) {
    throw createAppError('Invalid target path: must point to a file inside the workspace.', 400);
  }
  return normalized;
}

function readGitBranch(gitDir) {
  try {
    const headPath = path.join(gitDir, 'HEAD');
    const rawHead = fs.readFileSync(headPath, 'utf-8').trim();
    if (!rawHead) return '';
    if (rawHead.startsWith('ref:')) {
      const ref = rawHead.slice('ref:'.length).trim();
      if (ref.startsWith('refs/heads/')) {
        return ref.slice('refs/heads/'.length);
      }
      return ref;
    }
    return rawHead.slice(0, 7);
  } catch {
    return '';
  }
}

export function detectGitWorktree(dirPath) {
  if (typeof dirPath !== 'string' || !dirPath.trim()) {
    return null;
  }

  let current;
  try {
    const resolved = path.resolve(dirPath);
    if (!fs.existsSync(resolved)) {
      return null;
    }
    const real = fs.realpathSync(resolved);
    const st = fs.statSync(real);
    current = st.isDirectory() ? real : path.dirname(real);
  } catch {
    return null;
  }

  while (true) {
    const dotGitPath = path.join(current, '.git');
    let dotGitStat = null;
    try {
      dotGitStat = fs.lstatSync(dotGitPath);
    } catch {
      dotGitStat = null;
    }

    if (dotGitStat) {
      if (dotGitStat.isDirectory()) {
        return {
          kind: 'primary',
          repo: path.basename(current),
          branch: readGitBranch(dotGitPath),
        };
      }

      if (dotGitStat.isFile()) {
        let rawContent = '';
        try {
          rawContent = fs.readFileSync(dotGitPath, 'utf-8');
        } catch {
          return null;
        }
        const match = rawContent.match(/^\s*gitdir:\s*(.+?)\s*$/m);
        if (!match) {
          return null;
        }
        const gitDir = path.resolve(current, match[1]);
        const branch = readGitBranch(gitDir);

        let repo = path.basename(current);
        const commonDirPath = path.join(gitDir, 'commondir');
        let resolvedCommonDir = null;
        if (fs.existsSync(commonDirPath)) {
          try {
            const rawCommon = fs.readFileSync(commonDirPath, 'utf-8').trim();
            if (rawCommon) {
              resolvedCommonDir = path.resolve(gitDir, rawCommon);
            }
          } catch {
            resolvedCommonDir = null;
          }
        } else if (path.basename(path.dirname(gitDir)) === 'worktrees') {
          resolvedCommonDir = path.dirname(path.dirname(gitDir));
        }

        if (resolvedCommonDir) {
          const commonBase = path.basename(resolvedCommonDir);
          if (commonBase === '.git') {
            repo = path.basename(path.dirname(resolvedCommonDir));
          } else {
            repo = commonBase.replace(/\.git$/, '');
          }
        }

        return {
          kind: 'linked',
          repo,
          branch,
        };
      }
    }

    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

export function validateWorkspacePath(rawWorkspace, { env = process.env } = {}) {
  if (typeof rawWorkspace !== 'string' || !rawWorkspace.trim()) {
    throw createAppError('Workspace directory path is required.', 400);
  }

  const resolved = path.resolve(expandInputPath(rawWorkspace));
  if (isBlockedSystemPath(resolved, { rejectBareHome: true })) {
    throw createAppError(
      `Access denied: workspace directory "${resolved}" cannot be a protected system root or bare home directory.`,
      403
    );
  }

  if (!fs.existsSync(resolved)) {
    throw createAppError(`Workspace directory does not exist: "${resolved}"`, 400);
  }
  const stat = fs.statSync(resolved);
  if (!stat.isDirectory()) {
    throw createAppError(`Workspace path is not a directory: "${resolved}"`, 400);
  }

  const realDir = fs.realpathSync(resolved);
  if (isBlockedSystemPath(realDir, { rejectBareHome: true })) {
    throw createAppError(
      `Access denied: resolved workspace directory "${realDir}" cannot be a protected system root or bare home directory.`,
      403
    );
  }

  const envRoots = parseEnvAllowedRoots(env);
  if (envRoots.length > 0) {
    const permittedRoots = new Set();
    const addPermitted = (dir) => {
      const res = path.resolve(dir);
      permittedRoots.add(res);
      try {
        if (fs.existsSync(res)) {
          permittedRoots.add(fs.realpathSync(res));
        }
      } catch {
        // Keep lexical path
      }
    };
    for (const root of envRoots) {
      addPermitted(root);
    }
    addPermitted(ANTIGRAVITY_WORKTREES_DIR);

    const allowed = Array.from(permittedRoots).some(
      (root) => realDir === root || realDir.startsWith(root + path.sep)
    );
    if (!allowed) {
      throw createAppError(
        `Access denied: workspace directory "${realDir}" is outside PAINT_STUDIO_ALLOWED_ROOTS.`,
        403
      );
    }
  }

  return {
    workspaceDir: realDir,
    worktree: detectGitWorktree(realDir),
  };
}

export const ENV_ALLOWED_ROOTS = 'PAINT_STUDIO_ALLOWED_ROOTS';

export function parseEnvAllowedRoots(env = process.env) {
  const raw = typeof env?.[ENV_ALLOWED_ROOTS] === 'string' ? env[ENV_ALLOWED_ROOTS].trim() : '';
  if (!raw) return [];
  const out = [];
  for (const entry of raw.split(path.delimiter)) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    let parsed;
    try {
      parsed = path.resolve(expandInputPath(trimmed));
    } catch {
      continue;
    }
    if (!parsed || isBlockedSystemPath(parsed, { rejectBareHome: true })) continue;
    out.push(parsed);
  }
  return Array.from(new Set(out));
}

export function buildAllowedFilesystemRoots({
  workspaceDir = null,
  extraDirs = [],
  allowHomeRoot = false,
} = {}) {
  const roots = new Set();
  const addRoot = (dirPath, permitBareHome = false) => {
    if (typeof dirPath !== 'string' || !dirPath.trim()) {
      return;
    }
    const resolved = path.resolve(dirPath);
    if (isBlockedSystemPath(resolved, { rejectBareHome: !permitBareHome })) {
      return;
    }
    roots.add(resolved);
    try {
      if (fs.existsSync(resolved)) {
        const real = fs.realpathSync(resolved);
        if (!isBlockedSystemPath(real, { rejectBareHome: !permitBareHome })) {
          roots.add(real);
        }
      }
    } catch {
      // Ignore unresolvable realpath; lexical resolved path remains
    }
  };

  if (workspaceDir) addRoot(workspaceDir, allowHomeRoot);
  for (const dir of extraDirs) {
    addRoot(dir, false);
  }

  const allowedRoots = Array.from(roots);
  const isWithinAllowedRoot = (candidate) =>
    allowedRoots.some(
      (root) => candidate === root || candidate.startsWith(root + path.sep)
    );

  return { allowedRoots, isWithinAllowedRoot };
}

export function validateTargetPath(
  targetPath,
  isAllowedFn,
  {
    allowedExtensions = ALLOWED_READ_EXTENSIONS,
    forbidAllSystemGenerated = false,
    requireExtension = true,
  } = {}
) {
  if (targetPath.includes('\0')) {
    throw createAppError('Invalid path: null byte detected.', 400);
  }

  const ext = path.extname(targetPath).toLowerCase();
  if (requireExtension && !allowedExtensions.has(ext)) {
    throw createAppError(
      `Unsupported file extension "${ext}". Allowed extensions: ${Array.from(allowedExtensions).join(', ')}.`,
      400
    );
  }

  const segments = targetPath.split(path.sep);
  const sysGenIdx = segments.indexOf('.system_generated');
  if (sysGenIdx !== -1) {
    if (forbidAllSystemGenerated) {
      throw createAppError('Access denied: writing into ".system_generated" is forbidden.', 400);
    }
    const nextSeg = segments[sysGenIdx + 1];
    if (nextSeg === 'logs' || nextSeg === 'messages') {
      throw createAppError(
        'Access denied: reading internal logs or messages from ".system_generated" is forbidden.',
        400
      );
    }
  }

  if (isBlockedSystemPath(targetPath)) {
    throw createAppError(
      `Access denied: target path "${targetPath}" is inside a protected system directory.`,
      403
    );
  }

  if (!isAllowedFn(targetPath)) {
    throw createAppError(
      `Access denied: target path "${targetPath}" is outside allowed directories.`,
      403
    );
  }

  return { ext };
}

export function resolveReadableFile(
  rawPath,
  {
    workspaceDir,
    extraAllowedDirs = [],
    allowedExtensions = ALLOWED_READ_EXTENSIONS,
    maxBytes = MAX_STAGE_BYTES,
    allowHomeRoot = false,
  } = {}
) {
  if (typeof workspaceDir !== 'string' || !workspaceDir.trim()) {
    throw createAppError('Workspace directory is required to read files.', 400);
  }

  const { isWithinAllowedRoot } = buildAllowedFilesystemRoots({
    workspaceDir,
    extraDirs: extraAllowedDirs,
    allowHomeRoot,
  });

  const expanded = expandInputPath(rawPath, os.homedir());
  const targetPath = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(workspaceDir, expanded);

  // Validate lexical invariants (extension, null bytes, .system_generated, blocked system paths)
  validateTargetPath(targetPath, () => true, {
    allowedExtensions,
    forbidAllSystemGenerated: false,
  });

  // Reject dangling symlinks before checking existence
  assertNoDanglingSymlinkInChain(targetPath);

  // Confine via deepest existing ancestor before existence check so outside paths return 403
  const preResolved = resolveWithDeepestExistingAncestor(targetPath);
  const { ext } = validateTargetPath(preResolved, isWithinAllowedRoot, {
    allowedExtensions,
    forbidAllSystemGenerated: false,
  });

  const lstat = fs.lstatSync(targetPath, { throwIfNoEntry: false });
  if (!lstat) {
    const notFound = createAppError(`File not found: "${targetPath}"`, 404);
    notFound.filePath = targetPath;
    throw notFound;
  }

  let realPath;
  try {
    realPath = fs.realpathSync(targetPath);
  } catch {
    throw createAppError(`Access denied: dangling symlink "${targetPath}".`, 403);
  }

  const { ext: realExt } = validateTargetPath(realPath, isWithinAllowedRoot, {
    allowedExtensions,
    forbidAllSystemGenerated: false,
  });

  const stat = fs.statSync(realPath);
  if (!stat.isFile()) {
    throw createAppError(`Path is not a regular file: "${targetPath}"`, 400);
  }
  if (stat.size > maxBytes) {
    throw createAppError(
      `File "${targetPath}" exceeds maximum allowed size of ${maxBytes} bytes.`,
      413
    );
  }

  const effectiveExt = realExt || ext;
  return {
    path: realPath,
    requestedPath: targetPath,
    name: path.basename(realPath),
    ext: effectiveExt,
    mimeType: MIME_TYPES[effectiveExt] || 'application/octet-stream',
    size: stat.size,
    mtimeMs: stat.mtimeMs,
  };
}

export function resolveWritableFile(
  rawPath,
  {
    workspaceDir,
    allowedExtensions = ALLOWED_SAVE_EXTENSIONS,
    allowHomeRoot = false,
  } = {}
) {
  if (typeof workspaceDir !== 'string' || !workspaceDir.trim()) {
    throw createAppError('Workspace directory is required to save files.', 400);
  }

  // Strictly confine user saves to workspaceDir (or $HOME when unbound; never plugin dataDir or stagedDir)
  const { isWithinAllowedRoot } = buildAllowedFilesystemRoots({
    workspaceDir,
    allowHomeRoot,
  });

  const expanded = expandInputPath(rawPath, os.homedir());
  const targetPath = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(workspaceDir, expanded);

  // Validate lexical invariants first (extension, null bytes, .system_generated, blocked system/credential paths)
  validateTargetPath(targetPath, () => true, {
    allowedExtensions,
    forbidAllSystemGenerated: true,
  });

  // Reject any dangling symlink at target or in any ancestor chain BEFORE mkdirSync
  assertNoDanglingSymlinkInChain(targetPath);

  // Resolve deepest existing ancestor BEFORE mkdirSync
  const preResolvedTarget = resolveWithDeepestExistingAncestor(targetPath);
  if (isBlockedSystemPath(preResolvedTarget)) {
    throw createAppError(
      `Access denied: resolved target path "${preResolvedTarget}" is inside a protected system directory.`,
      403
    );
  }
  const { ext } = validateTargetPath(preResolvedTarget, isWithinAllowedRoot, {
    allowedExtensions,
    forbidAllSystemGenerated: true,
  });

  const targetDir = path.dirname(targetPath);
  const preResolvedDir = resolveWithDeepestExistingAncestor(targetDir);
  if (isBlockedSystemPath(preResolvedDir) || !isWithinAllowedRoot(preResolvedDir)) {
    throw createAppError(
      `Access denied: resolved target directory "${preResolvedDir}" is outside workspace directory.`,
      403
    );
  }

  const existingLstat = fs.lstatSync(targetPath, { throwIfNoEntry: false });
  if (existingLstat && existingLstat.isSymbolicLink()) {
    let realExisting;
    try {
      realExisting = fs.realpathSync(targetPath);
    } catch {
      throw createAppError(`Access denied: target path "${targetPath}" is a dangling symlink.`, 403);
    }
    if (isBlockedSystemPath(realExisting) || !isWithinAllowedRoot(realExisting)) {
      throw createAppError(
        `Access denied: existing target symlink "${realExisting}" is outside workspace directory.`,
        403
      );
    }
  }

  return {
    path: targetPath,
    resolvedPath: preResolvedTarget,
    targetDir,
    filename: path.basename(targetPath),
    ext,
    isWithinAllowedRoot,
  };
}

export function validateSingleSegmentFilename(filename, allowedExtensions = ALLOWED_READ_EXTENSIONS) {
  if (typeof filename !== 'string' || !filename.trim()) {
    throw createAppError('Missing or empty filename.', 400);
  }
  const trimmed = filename.trim();
  if (
    trimmed.includes('\0') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed === '.' ||
    trimmed === '..'
  ) {
    throw createAppError(
      `Invalid filename "${filename}": must be a single file name without directory separators.`,
      400
    );
  }
  const ext = path.extname(trimmed).toLowerCase();
  if (!allowedExtensions.has(ext)) {
    throw createAppError(
      `Unsupported file extension "${ext}". Allowed extensions: ${Array.from(allowedExtensions).join(', ')}.`,
      400
    );
  }
  return { filename: trimmed, ext };
}

export function writeAtomicSecureFile(filePath, content, encoding = undefined) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  try {
    if (encoding) {
      fs.writeFileSync(tmpPath, content, { encoding, mode: 0o600 });
    } else {
      fs.writeFileSync(tmpPath, content, { mode: 0o600 });
    }
    try {
      fs.chmodSync(tmpPath, 0o600);
    } catch {
      // Best-effort on platforms without POSIX chmod
    }
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // Best-effort cleanup of orphaned temp file
    }
    throw err;
  }
}

export const DEFAULT_AI_MODEL = 'gemini-nano-banana-3';

export function isValidModelId(raw) {
  if (typeof raw !== 'string') return false;
  const id = raw.trim();
  if (!id || id.length > 256) return false;
  if (/\s/.test(id)) return false;
  if (/[\x00-\x1f\x7f]/.test(id)) return false;
  if (id.includes('?') || id.includes('#') || id.includes('..')) return false;
  return true;
}

export const DEFAULT_PREFERENCES = Object.freeze({
  lastSaveBasename: null,
  lastFormat: null,
  brushSize: null,
  brushOpacity: null,
  primaryColor: null,
  secondaryColor: null,
  theme: 'host',
  canvasPreset: '800x600',
  toolbarLayout: 'wrap',
  refineModel: DEFAULT_AI_MODEL,
  recentFiles: [],
  recentFolders: [],
});

const TIERED_PREF_KEYS = new Set([
  'lastSaveBasename',
  'lastFormat',
  'brushSize',
  'brushOpacity',
  'primaryColor',
  'secondaryColor',
  'theme',
  'canvasPreset',
  'toolbarLayout',
  'refineModel',
]);

function normalizePatchKeys(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch;
  if ('aiModel' in patch && !('refineModel' in patch)) {
    const cloned = { ...patch, refineModel: patch.aiModel };
    delete cloned.aiModel;
    return cloned;
  }
  return patch;
}

function sanitizePartialPreferences(parsed) {
  const out = {};
  if ('lastSaveBasename' in parsed) {
    if (typeof parsed.lastSaveBasename === 'string' && parsed.lastSaveBasename.trim()) {
      out.lastSaveBasename = parsed.lastSaveBasename.trim().slice(0, 128);
    }
  }
  if ('lastFormat' in parsed && ['psd', 'png', 'jpg', 'webp'].includes(parsed.lastFormat)) {
    out.lastFormat = parsed.lastFormat;
  }
  if (
    'brushSize' in parsed &&
    typeof parsed.brushSize === 'number' &&
    Number.isFinite(parsed.brushSize)
  ) {
    out.brushSize = Math.max(1, Math.min(100, Math.round(parsed.brushSize)));
  }
  if (
    'brushOpacity' in parsed &&
    typeof parsed.brushOpacity === 'number' &&
    Number.isFinite(parsed.brushOpacity)
  ) {
    out.brushOpacity = Math.max(0.01, Math.min(1, parsed.brushOpacity));
  }
  if (
    'primaryColor' in parsed &&
    typeof parsed.primaryColor === 'string' &&
    /^#[0-9a-fA-F]{6}$/.test(parsed.primaryColor)
  ) {
    out.primaryColor = parsed.primaryColor;
  }
  if (
    'secondaryColor' in parsed &&
    typeof parsed.secondaryColor === 'string' &&
    /^#[0-9a-fA-F]{6}$/.test(parsed.secondaryColor)
  ) {
    out.secondaryColor = parsed.secondaryColor;
  }
  if ('theme' in parsed && ['host', 'light', 'dark'].includes(parsed.theme)) {
    out.theme = parsed.theme;
  }
  if (
    'canvasPreset' in parsed &&
    ['800x600', '1024x768', '1280x720', '1024x1024', '1920x1080'].includes(parsed.canvasPreset)
  ) {
    out.canvasPreset = parsed.canvasPreset;
  }
  if ('toolbarLayout' in parsed && ['wrap', 'scroll'].includes(parsed.toolbarLayout)) {
    out.toolbarLayout = parsed.toolbarLayout;
  }
  const rawModel =
    'refineModel' in parsed
      ? parsed.refineModel
      : 'aiModel' in parsed
        ? parsed.aiModel
        : undefined;
  if (rawModel !== undefined && isValidModelId(rawModel)) {
    out.refineModel = rawModel.trim();
  }
  return out;
}

function validatePreferenceValue(key, value) {
  if (value === null || value === undefined) {
    return null;
  }
  switch (key) {
    case 'lastSaveBasename':
      return typeof value === 'string' && value.trim() ? value.trim().slice(0, 128) : null;
    case 'lastFormat':
      if (['psd', 'png', 'jpg', 'webp'].includes(value)) return value;
      throw createAppError(`Invalid lastFormat "${value}".`, 400);
    case 'brushSize':
      if (typeof value === 'number' && Number.isFinite(value)) {
        return Math.max(1, Math.min(100, Math.round(value)));
      }
      throw createAppError('Invalid brushSize: must be a finite number.', 400);
    case 'brushOpacity':
      if (typeof value === 'number' && Number.isFinite(value)) {
        return Math.max(0.01, Math.min(1, value));
      }
      throw createAppError('Invalid brushOpacity: must be a finite number.', 400);
    case 'primaryColor':
      if (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)) return value;
      throw createAppError('Invalid primaryColor: expected #RRGGBB hex string.', 400);
    case 'secondaryColor':
      if (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)) return value;
      throw createAppError('Invalid secondaryColor: expected #RRGGBB hex string.', 400);
    case 'theme':
      if (['host', 'light', 'dark'].includes(value)) return value;
      throw createAppError(`Invalid theme "${value}": expected host, light, or dark.`, 400);
    case 'canvasPreset':
      if (['800x600', '1024x768', '1280x720', '1024x1024', '1920x1080'].includes(value)) {
        return value;
      }
      throw createAppError(`Invalid canvasPreset "${value}".`, 400);
    case 'toolbarLayout':
      if (['wrap', 'scroll'].includes(value)) return value;
      throw createAppError(
        `Invalid toolbarLayout "${value}": expected wrap or scroll.`,
        400
      );
    case 'refineModel':
      if (isValidModelId(value)) return value.trim();
      throw createAppError(
        `Invalid refineModel "${String(value)}": model ID must be 1 to 256 characters with no whitespace, control characters, "?", "#", or "..".`,
        400
      );
    default:
      return undefined;
  }
}

function normalizeRecentFolderEntry(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const resolved = path.resolve(expandInputPath(trimmed));
    try {
      return fs.existsSync(resolved) ? fs.realpathSync(resolved) : resolved;
    } catch {
      return resolved;
    }
  } catch {
    return null;
  }
}

function normalizeRecentFolders(entries) {
  if (!Array.isArray(entries)) return [];
  const out = [];
  const seen = new Set();
  for (const entry of entries) {
    const normalized = normalizeRecentFolderEntry(entry);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
      if (out.length >= 8) break;
    }
  }
  return out;
}

export class PreferencesStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.filePath = path.join(dataDir, 'settings.json');
    this.revision = 0;
    this.waiters = new Set();
  }

  _notifySettings() {
    this.revision++;
    const rev = this.revision;
    for (const waiter of [...this.waiters]) {
      if (rev > waiter.since) {
        this.waiters.delete(waiter);
        waiter.resolve(rev);
      }
    }
    return rev;
  }

  waitForSettingsRevision(sinceRevision, timeoutMs = 15000, signal = null) {
    const since = Number.isFinite(Number(sinceRevision)) ? Number(sinceRevision) : 0;
    if (this.revision > since) {
      return Promise.resolve({ settingsChanged: true, settingsRevision: this.revision });
    }
    const clampedTimeout = Math.max(200, Math.min(25000, Math.round(timeoutMs)));
    return new Promise((resolve) => {
      let timer = null;
      const waiter = {
        since,
        resolve: (rev) => {
          cleanup();
          resolve({ settingsChanged: true, settingsRevision: rev });
        },
        cancel: () => {
          cleanup();
          resolve({ settingsChanged: false, settingsRevision: this.revision });
        },
      };
      const onAbort = () => {
        cleanup();
        resolve({ settingsChanged: false, settingsRevision: this.revision });
      };
      const cleanup = () => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        this.waiters.delete(waiter);
        if (signal) {
          signal.removeEventListener('abort', onAbort);
        }
      };
      this.waiters.add(waiter);
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      timer = setTimeout(() => {
        cleanup();
        resolve({ settingsChanged: false, settingsRevision: this.revision });
      }, clampedTimeout);
      timer.unref?.();
    });
  }

  dispose() {
    for (const waiter of [...this.waiters]) {
      this.waiters.delete(waiter);
      waiter.cancel?.();
    }
  }

  resolveWorkspaceSettingsPath(workspaceDir) {
    const { workspaceDir: realWorkspace } = validateWorkspacePath(workspaceDir);
    const settingsDir = path.join(realWorkspace, '.paint-studio');
    const settingsPath = path.join(settingsDir, 'settings.json');
    assertNoDanglingSymlinkInChain(settingsPath);
    const realTarget = resolveWithDeepestExistingAncestor(settingsPath);
    if (!realTarget.startsWith(realWorkspace + path.sep)) {
      throw createAppError(
        'Access denied: workspace settings path escapes the active workspace.',
        403
      );
    }
    return { settingsDir, settingsPath };
  }

  _readGlobalRaw() {
    if (!fs.existsSync(this.filePath)) {
      return { partial: {}, recentFiles: [], recentFolders: [] };
    }
    const raw = fs.readFileSync(this.filePath, 'utf-8');
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw createAppError(
        `Corrupted settings file at "${this.filePath}": ${err.message}`,
        500
      );
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw createAppError(
        `Invalid settings format at "${this.filePath}": expected JSON object.`,
        500
      );
    }
    return {
      partial: sanitizePartialPreferences(parsed),
      recentFiles: Array.isArray(parsed.recentFiles)
        ? parsed.recentFiles.filter((f) => typeof f === 'string').slice(0, 10)
        : [],
      recentFolders: normalizeRecentFolders(parsed.recentFolders),
    };
  }

  readGlobal() {
    return this._readGlobalRaw().partial;
  }

  readWorkspace(workspaceDir) {
    if (typeof workspaceDir !== 'string' || !workspaceDir.trim()) {
      return {};
    }
    const { settingsPath } = this.resolveWorkspaceSettingsPath(workspaceDir);
    if (!fs.existsSync(settingsPath)) {
      return {};
    }
    const raw = fs.readFileSync(settingsPath, 'utf-8');
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw createAppError(
        `Corrupted workspace settings file at "${settingsPath}": ${err.message}`,
        500
      );
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw createAppError(
        `Invalid workspace settings format at "${settingsPath}": expected JSON object.`,
        500
      );
    }
    return sanitizePartialPreferences(parsed);
  }

  readTwoTier(workspaceDir = '', { envModel = '' } = {}) {
    const hasWorkspace = typeof workspaceDir === 'string' && workspaceDir.trim().length > 0;
    const { partial: globalPartial, recentFiles, recentFolders } = this._readGlobalRaw();
    let workspacePartial = {};
    let workspacePath = '';

    if (hasWorkspace) {
      const { settingsPath } = this.resolveWorkspaceSettingsPath(workspaceDir);
      workspacePath = settingsPath;
      workspacePartial = this.readWorkspace(workspaceDir);
    }

    const effectiveDefaultModel =
      typeof envModel === 'string' && isValidModelId(envModel)
        ? envModel.trim()
        : DEFAULT_AI_MODEL;

    const defaults = {
      ...DEFAULT_PREFERENCES,
      refineModel: effectiveDefaultModel,
      recentFiles: [],
      recentFolders: [],
    };

    const effective = {
      ...defaults,
      ...globalPartial,
      ...(hasWorkspace ? workspacePartial : {}),
      recentFiles,
      recentFolders,
    };

    const overrides = hasWorkspace
      ? Object.keys(workspacePartial)
          .filter((k) => TIERED_PREF_KEYS.has(k) && workspacePartial[k] !== undefined)
          .sort()
      : [];

    return {
      defaults,
      global: globalPartial,
      workspace: workspacePartial,
      effective,
      overrides,
      workspaceBound: hasWorkspace,
      globalPath: this.filePath,
      workspacePath,
      settingsRevision: this.revision,
    };
  }

  read({ envModel = '' } = {}) {
    const { partial, recentFiles, recentFolders } = this._readGlobalRaw();
    const effectiveDefaultModel =
      typeof envModel === 'string' && isValidModelId(envModel)
        ? envModel.trim()
        : DEFAULT_AI_MODEL;
    return {
      ...DEFAULT_PREFERENCES,
      refineModel: effectiveDefaultModel,
      ...partial,
      recentFiles,
      recentFolders,
    };
  }

  update(rawPatch, { notify = true } = {}) {
    const patch = normalizePatchKeys(rawPatch);
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw createAppError('Settings update must be a JSON object.', 400);
    }
    const {
      partial: currentPartial,
      recentFiles: currentRecent,
      recentFolders: currentFolders,
    } = this._readGlobalRaw();
    const nextStored = { ...currentPartial };
    let nextRecent = [...currentRecent];
    let nextFolders = [...currentFolders];
    let hasVisualSettingChange = false;

    for (const key of TIERED_PREF_KEYS) {
      if (key in patch) {
        const validated = validatePreferenceValue(key, patch[key]);
        if (validated === null) {
          delete nextStored[key];
        } else if (validated !== undefined) {
          nextStored[key] = validated;
        }
        hasVisualSettingChange = true;
      }
    }

    if ('addRecentFile' in patch && typeof patch.addRecentFile === 'string' && patch.addRecentFile.trim()) {
      const file = path.resolve(patch.addRecentFile.trim());
      nextRecent = [file, ...currentRecent.filter((f) => f !== file)].slice(0, 10);
    }

    if (Array.isArray(patch.recentFolders)) {
      nextFolders = normalizeRecentFolders(patch.recentFolders);
    }

    if ('addRecentFolder' in patch && typeof patch.addRecentFolder === 'string') {
      const folder = normalizeRecentFolderEntry(patch.addRecentFolder);
      if (folder) {
        nextFolders = [folder, ...nextFolders.filter((f) => f !== folder)].slice(0, 8);
      }
    }

    const toPersist = {
      ...nextStored,
      ...(nextRecent.length > 0 ? { recentFiles: nextRecent } : {}),
      ...(nextFolders.length > 0 ? { recentFolders: nextFolders } : {}),
    };
    writeAtomicSecureFile(this.filePath, JSON.stringify(toPersist, null, 2), 'utf-8');
    if (notify && hasVisualSettingChange) {
      this._notifySettings();
    }
    return {
      ...DEFAULT_PREFERENCES,
      ...nextStored,
      recentFiles: nextRecent,
      recentFolders: nextFolders,
    };
  }

  updateWorkspace(workspaceDir, rawPatch, { notify = true } = {}) {
    const patch = normalizePatchKeys(rawPatch);
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw createAppError('Workspace settings update must be a JSON object.', 400);
    }
    const { settingsPath } = this.resolveWorkspaceSettingsPath(workspaceDir);
    const current = this.readWorkspace(workspaceDir);
    const next = { ...current };

    for (const key of TIERED_PREF_KEYS) {
      if (key in patch) {
        const validated = validatePreferenceValue(key, patch[key]);
        if (validated === null || validated === undefined) {
          delete next[key];
        } else {
          next[key] = validated;
        }
      }
    }

    writeAtomicSecureFile(settingsPath, JSON.stringify(next, null, 2), 'utf-8');
    if (notify) {
      this._notifySettings();
    }
    return next;
  }
}

export class StagedStore {
  constructor(dataDir) {
    this.stagedDir = path.join(dataDir, 'staged');
    fs.mkdirSync(this.stagedDir, { recursive: true });
  }

  stageBuffer(buffer, rawFilename, explicitMimeType = null) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw createAppError('Cannot stage empty binary payload.', 400);
    }
    if (buffer.length > MAX_STAGE_BYTES) {
      throw createAppError(
        `Staged file exceeds maximum allowed size of ${MAX_STAGE_BYTES} bytes.`,
        413
      );
    }

    const { filename, ext } = validateSingleSegmentFilename(rawFilename, ALLOWED_SAVE_EXTENSIONS);
    const base = path.basename(filename, ext).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64) || 'artwork';
    const stagedId = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${base}${ext}`;
    const filePath = path.join(this.stagedDir, stagedId);

    writeAtomicSecureFile(filePath, buffer);
    this.pruneOldFiles();

    const mimeType = explicitMimeType || MIME_TYPES[ext] || 'application/octet-stream';
    return {
      stagedId,
      resourceUri: `paint-studio://staged/${encodeURIComponent(stagedId)}`,
      filePath,
      filename,
      mimeType,
      size: buffer.length,
    };
  }

  pruneOldFiles() {
    try {
      const entries = this.list();
      if (entries.length <= MAX_STAGED_FILES) return;
      for (const stale of entries.slice(MAX_STAGED_FILES)) {
        try {
          fs.unlinkSync(stale.filePath);
        } catch {
          // Best-effort cleanup of old staged items
        }
      }
    } catch {
      // Non-fatal pruning failure
    }
  }

  list() {
    if (!fs.existsSync(this.stagedDir)) return [];
    const entries = fs.readdirSync(this.stagedDir, { withFileTypes: true });
    const items = [];
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.startsWith('.')) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!ALLOWED_READ_EXTENSIONS.has(ext)) continue;
      const filePath = path.join(this.stagedDir, entry.name);
      let stat;
      try {
        stat = fs.statSync(filePath);
      } catch (err) {
        if (err?.code === 'ENOENT') continue;
        throw err;
      }
      items.push({
        stagedId: entry.name,
        resourceUri: `paint-studio://staged/${encodeURIComponent(entry.name)}`,
        filePath,
        filename: entry.name,
        mimeType: MIME_TYPES[ext] || 'application/octet-stream',
        size: stat.size,
        modifiedTime: stat.mtimeMs,
      });
    }
    items.sort((a, b) => b.modifiedTime - a.modifiedTime);
    return items;
  }

  read(rawStagedId) {
    const decoded = decodeURIComponent(String(rawStagedId || ''));
    const { filename: stagedId, ext } = validateSingleSegmentFilename(decoded, ALLOWED_READ_EXTENSIONS);
    const realStagedDir = fs.realpathSync(this.stagedDir);
    const targetPath = path.join(this.stagedDir, stagedId);
    if (!fs.existsSync(targetPath)) {
      throw createAppError(`Staged file not found: "${stagedId}"`, 404);
    }
    const realTargetPath = fs.realpathSync(targetPath);
    if (!realTargetPath.startsWith(realStagedDir + path.sep)) {
      throw createAppError('Access denied: staged file path escapes staged directory.', 403);
    }
    const stat = fs.statSync(realTargetPath);
    if (!stat.isFile()) {
      throw createAppError(`Staged entry is not a regular file: "${stagedId}"`, 400);
    }
    const buffer = fs.readFileSync(realTargetPath);
    return {
      stagedId,
      filePath: realTargetPath,
      mimeType: MIME_TYPES[ext] || 'application/octet-stream',
      size: stat.size,
      buffer,
    };
  }
}

export class DraftStore {
  constructor(dataDir) {
    this.dataDir = path.resolve(dataDir);
    this.unboundDraftsDir = path.join(this.dataDir, 'drafts');
  }

  resolveScopeDir(workspaceDir = '') {
    const rawWorkspace = typeof workspaceDir === 'string' ? workspaceDir.trim() : '';
    if (rawWorkspace) {
      const { workspaceDir: realWorkspace } = validateWorkspacePath(rawWorkspace);
      const paintStudioDir = path.join(realWorkspace, '.paint-studio');
      const draftsDir = path.join(paintStudioDir, 'drafts');
      assertNoDanglingSymlinkInChain(draftsDir);
      const realDraftsTarget = resolveWithDeepestExistingAncestor(draftsDir);
      if (!realDraftsTarget.startsWith(realWorkspace + path.sep)) {
        throw createAppError(
          'Access denied: workspace drafts directory escapes the active workspace.',
          403
        );
      }
      return {
        scope: 'workspace',
        paintStudioDir,
        draftsDir,
        psdPath: path.join(draftsDir, 'unsaved.psd'),
        metaPath: path.join(draftsDir, 'meta.json'),
      };
    }

    return {
      scope: 'unbound',
      paintStudioDir: null,
      draftsDir: this.unboundDraftsDir,
      psdPath: path.join(this.unboundDraftsDir, 'unsaved.psd'),
      metaPath: path.join(this.unboundDraftsDir, 'meta.json'),
    };
  }

  _ensureWorkspaceGitignore(paintStudioDir) {
    if (!paintStudioDir) return;
    fs.mkdirSync(paintStudioDir, { recursive: true });
    const gitignorePath = path.join(paintStudioDir, '.gitignore');
    let existing = '';
    try {
      if (fs.existsSync(gitignorePath)) {
        existing = fs.readFileSync(gitignorePath, 'utf-8');
      }
    } catch {
      existing = '';
    }
    const lines = existing.split(/\r?\n/).map((line) => line.trim());
    if (!lines.includes('drafts/') && !lines.includes('drafts')) {
      const prefix = existing && !existing.endsWith('\n') ? `${existing}\n` : existing;
      writeAtomicSecureFile(gitignorePath, `${prefix}drafts/\n`, 'utf-8');
    }
  }

  inspect(workspaceDir = '') {
    const loc = this.resolveScopeDir(workspaceDir);
    if (!fs.existsSync(loc.psdPath)) {
      return null;
    }
    assertNoDanglingSymlinkInChain(loc.psdPath);
    let stat;
    try {
      stat = fs.statSync(loc.psdPath);
    } catch {
      return null;
    }
    if (!stat.isFile() || stat.size < 4) {
      return null;
    }

    let parsedMeta = {};
    if (fs.existsSync(loc.metaPath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(loc.metaPath, 'utf-8'));
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          parsedMeta = raw;
        }
      } catch {
        parsedMeta = {};
      }
    }

    const documentName =
      typeof parsedMeta.documentName === 'string' && parsedMeta.documentName.trim()
        ? parsedMeta.documentName.trim().slice(0, 128)
        : 'Untitled';
    const updatedAt =
      typeof parsedMeta.updatedAt === 'number' && Number.isFinite(parsedMeta.updatedAt)
        ? parsedMeta.updatedAt
        : Math.round(stat.mtimeMs);
    const width =
      typeof parsedMeta.width === 'number' && Number.isFinite(parsedMeta.width) && parsedMeta.width > 0
        ? Math.round(parsedMeta.width)
        : undefined;
    const height =
      typeof parsedMeta.height === 'number' && Number.isFinite(parsedMeta.height) && parsedMeta.height > 0
        ? Math.round(parsedMeta.height)
        : undefined;
    const layerCount =
      typeof parsedMeta.layerCount === 'number' &&
      Number.isFinite(parsedMeta.layerCount) &&
      parsedMeta.layerCount > 0
        ? Math.round(parsedMeta.layerCount)
        : undefined;

    return {
      scope: loc.scope,
      documentName,
      updatedAt,
      ...(width ? { width } : {}),
      ...(height ? { height } : {}),
      ...(layerCount ? { layerCount } : {}),
      size: stat.size,
    };
  }

  write(buffer, meta = {}, workspaceDir = '') {
    if (!Buffer.isBuffer(buffer) || buffer.length < 4) {
      throw createAppError('Cannot save empty or invalid draft payload.', 400);
    }
    if (buffer.length > MAX_STAGE_BYTES) {
      throw createAppError(
        `Draft payload exceeds maximum allowed size of ${MAX_STAGE_BYTES} bytes.`,
        413
      );
    }
    if (buffer.subarray(0, 4).toString('ascii') !== '8BPS') {
      throw createAppError('Invalid draft format: expected PSD binary payload.', 400);
    }

    const loc = this.resolveScopeDir(workspaceDir);
    if (loc.paintStudioDir) {
      this._ensureWorkspaceGitignore(loc.paintStudioDir);
    }
    fs.mkdirSync(loc.draftsDir, { recursive: true });

    const cleanMeta = {
      scope: loc.scope,
      documentName:
        typeof meta.documentName === 'string' && meta.documentName.trim()
          ? meta.documentName.trim().slice(0, 128)
          : 'Untitled',
      updatedAt: Date.now(),
      ...(typeof meta.width === 'number' && Number.isFinite(meta.width) && meta.width > 0
        ? { width: Math.round(meta.width) }
        : {}),
      ...(typeof meta.height === 'number' && Number.isFinite(meta.height) && meta.height > 0
        ? { height: Math.round(meta.height) }
        : {}),
      ...(typeof meta.layerCount === 'number' &&
      Number.isFinite(meta.layerCount) &&
      meta.layerCount > 0
        ? { layerCount: Math.round(meta.layerCount) }
        : {}),
      size: buffer.length,
    };

    writeAtomicSecureFile(loc.psdPath, buffer);
    writeAtomicSecureFile(loc.metaPath, JSON.stringify(cleanMeta, null, 2), 'utf-8');
    return cleanMeta;
  }

  read(workspaceDir = '') {
    const loc = this.resolveScopeDir(workspaceDir);
    if (!fs.existsSync(loc.psdPath)) {
      throw createAppError('No unsaved draft found for this scope.', 404);
    }
    assertNoDanglingSymlinkInChain(loc.psdPath);
    const realDraftsDir = fs.realpathSync(loc.draftsDir);
    const realPsdPath = fs.realpathSync(loc.psdPath);
    if (!realPsdPath.startsWith(realDraftsDir + path.sep)) {
      throw createAppError('Access denied: draft path escapes drafts directory.', 403);
    }
    const buffer = fs.readFileSync(realPsdPath);
    const meta = this.inspect(workspaceDir);
    return {
      buffer,
      mimeType: MIME_TYPES['.psd'],
      meta,
    };
  }

  clear(workspaceDir = '') {
    const loc = this.resolveScopeDir(workspaceDir);
    let removed = false;
    for (const target of [loc.psdPath, loc.metaPath]) {
      try {
        if (fs.existsSync(target)) {
          fs.unlinkSync(target);
          removed = true;
        }
      } catch (err) {
        if (err?.code !== 'ENOENT') {
          throw err;
        }
      }
    }
    return { cleared: true, removed };
  }
}

export function resolveHomeRoot(homeDir = os.homedir()) {
  if (typeof homeDir !== 'string' || !homeDir.trim()) {
    throw createAppError('Could not determine user home directory.', 500);
  }
  const resolved = path.resolve(homeDir.trim());
  if (!fs.existsSync(resolved)) {
    throw createAppError(`Home directory not found: "${resolved}"`, 404);
  }
  const realHome = fs.realpathSync(resolved);
  if (isBlockedSystemPath(realHome, { rejectBareHome: false, homeDir: realHome })) {
    throw createAppError(
      `Access denied: home directory "${realHome}" is inside a protected system directory.`,
      403
    );
  }
  const stat = fs.statSync(realHome);
  if (!stat.isDirectory()) {
    throw createAppError(`Home path is not a directory: "${realHome}"`, 400);
  }
  return realHome;
}

export function listBrowseDirectory(dirPath, workspaceRoot, { allowHomeRoot = false } = {}) {
  if (typeof workspaceRoot !== 'string' || !workspaceRoot.trim()) {
    throw createAppError('Workspace root is required to browse files.', 400);
  }

  const resolvedRoot = path.resolve(expandInputPath(workspaceRoot));
  if (isBlockedSystemPath(resolvedRoot, { rejectBareHome: !allowHomeRoot })) {
    throw createAppError(
      `Access denied: workspace root "${resolvedRoot}" is a protected system directory.`,
      403
    );
  }
  if (!fs.existsSync(resolvedRoot)) {
    throw createAppError(`Workspace directory not found: "${resolvedRoot}"`, 404);
  }
  const hardRootReal = fs.realpathSync(resolvedRoot);
  if (isBlockedSystemPath(hardRootReal, { rejectBareHome: !allowHomeRoot })) {
    throw createAppError(
      `Access denied: workspace root "${hardRootReal}" is a protected system directory.`,
      403
    );
  }
  const isWithinAllowedRoot = (candidate) =>
    candidate === hardRootReal ||
    candidate.startsWith(hardRootReal + path.sep) ||
    candidate === resolvedRoot ||
    candidate.startsWith(resolvedRoot + path.sep);

  const resolved = path.resolve(expandInputPath(dirPath));
  if (!isWithinAllowedRoot(resolved)) {
    throw createAppError(
      `Access denied: directory "${resolved}" is outside allowed filesystem roots.`,
      403
    );
  }
  if (!fs.existsSync(resolved)) {
    throw createAppError(`Directory not found: "${resolved}"`, 404);
  }
  const realDir = fs.realpathSync(resolved);
  const isWithinRealCeiling = (candidate) =>
    candidate === hardRootReal || candidate.startsWith(hardRootReal + path.sep);

  if (!isWithinRealCeiling(realDir) || isBlockedSystemPath(realDir, { rejectBareHome: !allowHomeRoot })) {
    throw createAppError(
      `Access denied: resolved directory "${realDir}" is outside allowed filesystem roots.`,
      403
    );
  }
  const stat = fs.statSync(realDir);
  if (!stat.isDirectory()) {
    throw createAppError(`Path is not a directory: "${resolved}"`, 400);
  }

  const rawEntries = fs.readdirSync(realDir, { withFileTypes: true });
  const dirs = [];
  const files = [];

  for (const entry of rawEntries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') {
      continue;
    }
    const fullPath = path.join(realDir, entry.name);
    let realEntry;
    try {
      realEntry = fs.realpathSync(fullPath);
    } catch {
      continue;
    }
    if (!isWithinRealCeiling(realEntry) || isBlockedSystemPath(realEntry)) {
      continue;
    }
    let entryStat;
    try {
      entryStat = fs.statSync(realEntry);
    } catch {
      continue;
    }
    if (entryStat.isDirectory()) {
      dirs.push({
        name: entry.name,
        path: fullPath,
        kind: 'dir',
        ext: '',
        size: 0,
        modifiedTime: entryStat.mtimeMs,
      });
    } else if (entryStat.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (ALLOWED_READ_EXTENSIONS.has(ext)) {
        files.push({
          name: entry.name,
          path: fullPath,
          kind: 'file',
          ext,
          size: entryStat.size,
          modifiedTime: entryStat.mtimeMs,
        });
      }
    }
  }

  dirs.sort((a, b) => a.name.localeCompare(b.name));
  files.sort((a, b) => b.modifiedTime - a.modifiedTime);

  const parentCandidate = path.dirname(realDir);
  const parentDir =
    realDir !== hardRootReal &&
    parentCandidate !== realDir &&
    isWithinRealCeiling(parentCandidate)
      ? parentCandidate
      : null;

  return {
    currentDir: realDir,
    parentDir,
    entries: [...dirs, ...files],
  };
}
