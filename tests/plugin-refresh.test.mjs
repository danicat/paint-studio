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

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  REQUIRED_ARTIFACT_PATHS,
  refreshPluginInstall,
} from '../scripts/plugin-refresh.mjs';

function seedMockRepo(repoDir) {
  for (const rel of REQUIRED_ARTIFACT_PATHS) {
    const full = path.join(repoDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, `fixture:${rel}`, 'utf-8');
  }
  fs.writeFileSync(path.join(repoDir, 'LICENSE'), 'Apache-2.0', 'utf-8');
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# Paint Studio', 'utf-8');
  // Seed workspace node_modules and .git to verify they are NEVER deleted
  fs.mkdirSync(path.join(repoDir, 'node_modules', 'typescript', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(repoDir, 'node_modules', 'typescript', 'bin', 'tsc'), 'keep-me', 'utf-8');
  fs.mkdirSync(path.join(repoDir, '.git'), { recursive: true });
  fs.writeFileSync(path.join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf-8');
}

describe('Symlink-Safe Local Plugin Refresh (scripts/plugin-refresh.mjs)', () => {
  test('detects symlink pointing at workspace and leaves workspace node_modules and source untouched', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-refresh-sym-'));
    try {
      const repoDir = path.join(tempRoot, 'workspace-repo');
      const pluginLink = path.join(tempRoot, 'plugins', 'paint-studio');
      seedMockRepo(repoDir);
      fs.mkdirSync(path.dirname(pluginLink), { recursive: true });
      fs.symlinkSync(repoDir, pluginLink, process.platform === 'win32' ? 'junction' : 'dir');

      const validatedTargets = [];
      const res = refreshPluginInstall({
        sourceDir: repoDir,
        targetDir: pluginLink,
        validateFn: (dir) => validatedTargets.push(dir),
      });

      assert.equal(res.mode, 'symlink-in-place');
      assert.equal(res.deletedCount, 0);
      assert.equal(res.copiedCount, 0);
      assert.equal(res.validated, true);
      assert.deepEqual(validatedTargets, [pluginLink]);
      // Workspace node_modules and .git MUST remain completely intact
      assert.equal(
        fs.readFileSync(path.join(repoDir, 'node_modules', 'typescript', 'bin', 'tsc'), 'utf-8'),
        'keep-me'
      );
      assert.equal(fs.existsSync(path.join(repoDir, '.git', 'HEAD')), true);
      assert.equal(fs.lstatSync(pluginLink).isSymbolicLink(), true);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test('fails fast when target is a symlink pointing to a different directory without deleting anything', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-refresh-other-'));
    try {
      const repoDir = path.join(tempRoot, 'workspace-repo');
      const otherDir = path.join(tempRoot, 'other-checkout');
      const pluginLink = path.join(tempRoot, 'plugins', 'paint-studio');
      seedMockRepo(repoDir);
      fs.mkdirSync(path.join(otherDir, 'node_modules'), { recursive: true });
      fs.writeFileSync(path.join(otherDir, 'node_modules', 'sentinel.txt'), 'do-not-delete', 'utf-8');
      fs.mkdirSync(path.dirname(pluginLink), { recursive: true });
      fs.symlinkSync(otherDir, pluginLink, process.platform === 'win32' ? 'junction' : 'dir');

      assert.throws(
        () =>
          refreshPluginInstall({
            sourceDir: repoDir,
            targetDir: pluginLink,
            skipValidate: true,
          }),
        /Refusing to refresh through symlink/
      );
      assert.equal(
        fs.readFileSync(path.join(otherDir, 'node_modules', 'sentinel.txt'), 'utf-8'),
        'do-not-delete'
      );
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test('fails fast when target equals or nests inside source workspace', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-refresh-overlap-'));
    try {
      const repoDir = path.join(tempRoot, 'workspace-repo');
      seedMockRepo(repoDir);

      assert.throws(
        () => refreshPluginInstall({ sourceDir: repoDir, targetDir: repoDir, skipValidate: true }),
        /overlaps source/
      );
      assert.throws(
        () =>
          refreshPluginInstall({
            sourceDir: repoDir,
            targetDir: path.join(repoDir, 'nested-copy'),
            skipValidate: true,
          }),
        /overlaps source/
      );
      assert.equal(fs.existsSync(path.join(repoDir, 'node_modules', 'typescript', 'bin', 'tsc')), true);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test('syncs allowlisted files into an independent directory copy, removes stale copy node_modules, and leaves workspace node_modules intact', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-refresh-copy-'));
    try {
      const repoDir = path.join(tempRoot, 'workspace-repo');
      const copyDir = path.join(tempRoot, 'installed-copy');
      seedMockRepo(repoDir);

      // Seed stale files & stale node_modules inside the independent copy
      fs.mkdirSync(path.join(copyDir, 'node_modules', 'stale-pkg'), { recursive: true });
      fs.writeFileSync(path.join(copyDir, 'node_modules', 'stale-pkg', 'index.js'), 'stale', 'utf-8');
      fs.writeFileSync(path.join(copyDir, 'obsolete.tmp'), 'stale', 'utf-8');

      const res = refreshPluginInstall({
        sourceDir: repoDir,
        targetDir: copyDir,
        skipValidate: true,
      });

      assert.equal(res.mode, 'directory-copy');
      assert.equal(res.deletedCount, 2);
      assert.ok(res.verifiedHashes >= 7);
      // Independent copy has clean allowlisted runtime files and ZERO node_modules/.git/stale files
      assert.equal(fs.existsSync(path.join(copyDir, 'node_modules')), false);
      assert.equal(fs.existsSync(path.join(copyDir, '.git')), false);
      assert.equal(fs.existsSync(path.join(copyDir, 'obsolete.tmp')), false);
      assert.equal(
        fs.readFileSync(path.join(copyDir, 'dist', 'index.html'), 'utf-8'),
        'fixture:dist/index.html'
      );
      // Workspace node_modules remains untouched
      assert.equal(
        fs.readFileSync(path.join(repoDir, 'node_modules', 'typescript', 'bin', 'tsc'), 'utf-8'),
        'keep-me'
      );
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
