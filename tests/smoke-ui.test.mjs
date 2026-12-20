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

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSmokeChecks } from '@danicat/mcp-app-kit-ui/smoke';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DIST_HTML = path.resolve(__dirname, '../dist/index.html');

describe('Kit UI Bundle Smoke Audit (@danicat/mcp-app-kit-ui/smoke)', () => {
  test('dist/index.html passes single-pass kit HTML/CSS audit and headless checks with zero errors or warnings', async () => {
    assert.equal(
      fs.existsSync(DIST_HTML),
      true,
      `Expected built single-file UI bundle at ${DIST_HTML}. Run "npm run build" first.`
    );

    const report = await runSmokeChecks(DIST_HTML, {
      requireSettingsDialog: true,
    });

    const formattedIssues = report.audit.issues
      .map((i) => `[${i.severity}] ${i.code}: ${i.message}${i.detail ? ` (${i.detail})` : ''}`)
      .join('\n');

    assert.equal(
      report.audit.issues.filter((i) => i.severity === 'error').length,
      0,
      `Expected zero audit errors, got:\n${formattedIssues}`
    );
    assert.equal(
      report.audit.issues.length,
      0,
      `Expected zero audit warnings/issues, got:\n${formattedIssues}`
    );
    assert.equal(report.audit.ok, true);
    assert.equal(
      report.ok,
      true,
      `Expected smoke check ok=true (browser=${report.browser.status}: ${report.browser.details.join('; ')})`
    );
  });
});
