#!/usr/bin/env node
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

import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_SOURCE_DIR = path.resolve(__dirname, '..');

export const ALLOWLISTED_PLUGIN_ENTRIES = [
  'plugin.json',
  'mcp_config.json',
  'rules',
  'dist',
  'assets',
  'LICENSE',
  'README.md',
];

export const REQUIRED_ARTIFACT_PATHS = [
  'plugin.json',
  'mcp_config.json',
  'rules/AGENTS.md',
  'assets/logo.svg',
  'dist/index.html',
  'dist/server.mjs',
  'dist/runtime/resvg.wasm',
  'dist/runtime/webp_enc.wasm',
  'dist/runtime/webp_dec.wasm',
  'dist/runtime/DejaVuSans.ttf',
  'dist/runtime/DejaVuSans-Bold.ttf',
];

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function resolveCanonicalPath(rawPath) {
  const abs = path.resolve(rawPath);
  const missingTail = [];
  let cursor = abs;
  while (true) {
    try {
      const real = fs.realpathSync(cursor);
      return missingTail.length > 0 ? path.join(real, ...missingTail.reverse()) : real;
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
      const parent = path.dirname(cursor);
      if (parent === cursor) return abs;
      missingTail.push(path.basename(cursor));
      cursor = parent;
    }
  }
}

function isSameOrNestedPath(a, b) {
  const relAB = path.relative(a, b);
  const relBA = path.relative(b, a);
  return (
    relAB === '' ||
    (!relAB.startsWith('..') && !path.isAbsolute(relAB)) ||
    relBA === '' ||
    (!relBA.startsWith('..') && !path.isAbsolute(relBA))
  );
}

function verifyRequiredArtifacts(rootDir) {
  const missing = [];
  for (const rel of REQUIRED_ARTIFACT_PATHS) {
    if (!fs.existsSync(path.join(rootDir, rel))) {
      missing.push(rel);
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `Missing required Paint Studio build artifacts in "${rootDir}": ${missing.join(', ')}. Run "npm run build" first.`
    );
  }
}

function collectFilesRecursive(rootDir, relBase = '') {
  const results = [];
  const entries = fs.readdirSync(path.join(rootDir, relBase), { withFileTypes: true });
  for (const entry of entries) {
    const rel = relBase ? path.join(relBase, entry.name) : entry.name;
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursive(rootDir, rel));
    } else if (entry.isFile()) {
      results.push(rel);
    }
  }
  return results;
}

function runStrictPluginValidation(targetDir, validateFn) {
  if (typeof validateFn === 'function') {
    validateFn(targetDir);
    return;
  }
  execFileSync('agy', ['plugin', 'validate', '--strict', targetDir], {
    stdio: 'inherit',
  });
}

/**
 * Safely refreshes or validates a local Antigravity Paint Studio plugin install.
 *
 * Safety invariants:
 * - Always inspects targetDir with lstatSync() before touching the filesystem.
 * - If targetDir is a symlink pointing at sourceDir, NEVER deletes or copies anything
 *   (so workspace source files and node_modules/ can never be wiped); validates in place.
 * - If targetDir is a symlink pointing elsewhere or broken, fails fast without following it.
 * - If targetDir equals, contains, or is inside sourceDir, fails fast without mutating it.
 * - For an independent directory copy, syncs ONLY allowlisted runtime files, strips stale
 *   files (including node_modules/) strictly inside targetDir, and verifies SHA-256 parity.
 */
export function refreshPluginInstall({
  sourceDir = DEFAULT_SOURCE_DIR,
  targetDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'paint-studio'),
  skipValidate = false,
  validateFn = null,
} = {}) {
  const resolvedSource = fs.realpathSync(path.resolve(sourceDir));
  const resolvedTargetPath = path.resolve(targetDir);
  verifyRequiredArtifacts(resolvedSource);

  let targetLstat = null;
  try {
    targetLstat = fs.lstatSync(resolvedTargetPath);
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }

  // Guard 1: Symlink target — NEVER delete or mutate through a symlink.
  if (targetLstat?.isSymbolicLink()) {
    let linkReal = null;
    try {
      linkReal = fs.realpathSync(resolvedTargetPath);
    } catch {
      throw new Error(
        `Refusing to mutate broken symlink "${resolvedTargetPath}". Repair or remove the symlink explicitly.`
      );
    }
    if (linkReal === resolvedSource) {
      if (!skipValidate) {
        runStrictPluginValidation(resolvedTargetPath, validateFn);
      }
      return {
        mode: 'symlink-in-place',
        sourceDir: resolvedSource,
        targetDir: resolvedTargetPath,
        deletedCount: 0,
        copiedCount: 0,
        verifiedHashes: 0,
        validated: !skipValidate,
      };
    }
    throw new Error(
      `Refusing to refresh through symlink "${resolvedTargetPath}" -> "${linkReal}" (expected "${resolvedSource}"). Update or remove the symlink explicitly.`
    );
  }

  // Guard 2: Never mutate sourceDir, an ancestor of sourceDir, or a subdirectory inside sourceDir.
  const effectiveTarget = resolveCanonicalPath(resolvedTargetPath);
  if (isSameOrNestedPath(resolvedSource, effectiveTarget)) {
    throw new Error(
      `Refusing to refresh plugin into workspace path "${effectiveTarget}" (overlaps source "${resolvedSource}").`
    );
  }

  if (targetLstat && !targetLstat.isDirectory()) {
    throw new Error(`Target plugin path "${resolvedTargetPath}" exists and is not a directory.`);
  }

  // Independent copy mode: clean stale entries strictly inside targetDir and copy allowlisted files.
  fs.mkdirSync(resolvedTargetPath, { recursive: true });

  const existingEntries = fs.readdirSync(resolvedTargetPath);
  let deletedCount = 0;
  for (const name of existingEntries) {
    const entryPath = path.join(resolvedTargetPath, name);
    fs.rmSync(entryPath, { recursive: true, force: true });
    deletedCount++;
  }

  let copiedCount = 0;
  for (const entry of ALLOWLISTED_PLUGIN_ENTRIES) {
    const srcPath = path.join(resolvedSource, entry);
    if (!fs.existsSync(srcPath)) continue;
    const dstPath = path.join(resolvedTargetPath, entry);
    fs.cpSync(srcPath, dstPath, { recursive: true, dereference: false });
    copiedCount++;
  }

  // Verify SHA-256 parity for all dist/ artifacts.
  const distFiles = collectFilesRecursive(resolvedSource, 'dist');
  for (const rel of distFiles) {
    const srcHash = sha256File(path.join(resolvedSource, rel));
    const dstHash = sha256File(path.join(resolvedTargetPath, rel));
    if (srcHash !== dstHash) {
      throw new Error(`SHA-256 parity mismatch after copy for "${rel}".`);
    }
  }

  if (!skipValidate) {
    runStrictPluginValidation(resolvedTargetPath, validateFn);
  }

  return {
    mode: 'directory-copy',
    sourceDir: resolvedSource,
    targetDir: resolvedTargetPath,
    deletedCount,
    copiedCount,
    verifiedHashes: distFiles.length,
    validated: !skipValidate,
  };
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--skip-validate') {
      opts.skipValidate = true;
    } else if (arg === '--target' && i + 1 < argv.length) {
      opts.targetDir = argv[++i];
    } else if (arg.startsWith('--target=')) {
      opts.targetDir = arg.slice('--target='.length);
    } else if (arg === '--source' && i + 1 < argv.length) {
      opts.sourceDir = argv[++i];
    } else if (arg.startsWith('--source=')) {
      opts.sourceDir = arg.slice('--source='.length);
    } else if (arg === '-h' || arg === '--help') {
      console.log(
        'Usage: node scripts/plugin-refresh.mjs [--source <dir>] [--target <dir>] [--skip-validate]'
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename);
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(__filename);
  }
}

if (isDirectExecution()) {
  try {
    const result = refreshPluginInstall(parseCliArgs(process.argv.slice(2)));
    if (result.mode === 'symlink-in-place') {
      console.log(
        `[plugin:refresh] Symlinked plugin install detected (${result.targetDir} -> ${result.sourceDir}); workspace files and node_modules left untouched.`
      );
    } else {
      console.log(
        `[plugin:refresh] Refreshed directory copy at ${result.targetDir} (${result.copiedCount} entries copied, ${result.verifiedHashes} dist/ SHA-256 hashes verified).`
      );
    }
  } catch (err) {
    console.error(`[plugin:refresh] ERROR: ${err?.message || String(err)}`);
    process.exit(1);
  }
}
