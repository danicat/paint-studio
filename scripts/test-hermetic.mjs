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

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const isolatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-hermetic-'));
const isolatedHome = path.join(isolatedRoot, 'home');
fs.mkdirSync(isolatedHome, { recursive: true });

try {
  const testFiles = fs
    .readdirSync(path.join(REPO_ROOT, 'tests'))
    .filter((f) => f.endsWith('.test.mjs'))
    .sort()
    .map((f) => path.join('tests', f));

  const hostileEnv = {
    ...process.env,
    HOME: isolatedHome,
    USERPROFILE: isolatedHome,
    XDG_CONFIG_HOME: path.join(isolatedHome, '.config'),
    XDG_DATA_HOME: path.join(isolatedHome, '.local', 'share'),
    XDG_CACHE_HOME: path.join(isolatedHome, '.cache'),
    APPDATA: path.join(isolatedHome, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(isolatedHome, 'AppData', 'Local'),
    // Hostile ambient values that tests MUST ignore via their own isolation
    PAINT_STUDIO_ALLOWED_ROOTS: path.join(isolatedRoot, 'nonexistent-allowed-root'),
    PAINT_STUDIO_APP_HTML: path.join(isolatedRoot, 'nonexistent-app.html'),
    PAINT_STUDIO_DATA_DIR: path.join(isolatedRoot, 'nonexistent-data-dir'),
    PLUGIN_DATA: path.join(isolatedRoot, 'nonexistent-plugin-data'),
    CLAUDE_PLUGIN_DATA: path.join(isolatedRoot, 'nonexistent-claude-plugin-data'),
    GEMINI_PLUGIN_DATA: path.join(isolatedRoot, 'nonexistent-gemini-plugin-data'),
    GEMINI_API_KEY: 'hostile-ambient-gemini-key-ignored',
    GOOGLE_API_KEY: 'hostile-ambient-google-key-ignored',
    GOOGLE_CLOUD_PROJECT: 'hostile-ambient-project',
    GOOGLE_CLOUD_LOCATION: 'us-central1',
    GOOGLE_GENAI_USE_ENTERPRISE: 'true',
    GOOGLE_APPLICATION_CREDENTIALS: path.join(isolatedRoot, 'nonexistent-adc.json'),
    CLOUDSDK_CONFIG: path.join(isolatedRoot, 'nonexistent-gcloud'),
  };

  const res = spawnSync(process.execPath, ['--test', ...testFiles], {
    cwd: REPO_ROOT,
    env: hostileEnv,
    stdio: 'inherit',
  });

  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }

  // Mechanically prove NO test wrote anything into HOME during the entire suite
  const homeEntries = fs.readdirSync(isolatedHome);
  if (homeEntries.length > 0) {
    console.error(
      `[test:hermetic] FAIL: Test suite polluted isolated $HOME with: ${homeEntries.join(', ')}`
    );
    process.exit(1);
  }

  console.log(
    `[test:hermetic] PASS: All ${testFiles.length} test files passed under hostile ambient env with 0 writes to $HOME.`
  );
} finally {
  fs.rmSync(isolatedRoot, { recursive: true, force: true });
}
