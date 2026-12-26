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
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSetupAuthCli } from '../server/cli/setup-auth.mjs';
import { parseDotEnv, resolveEnvPath } from '../server/lib/dotenv.mjs';
import { buildHermeticChildEnv, installHermeticProcessEnv } from './helpers/hermetic-env.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

function createCaptureStream() {
  const chunks = [];
  return {
    write(chunk) {
      chunks.push(String(chunk));
      return true;
    },
    toString() {
      return chunks.join('');
    },
  };
}

describe('setup auth CLI (runSetupAuthCli)', () => {
  test('--path prints resolved ${PLUGIN_DATA}/.env path without creating file', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-cli-path-'));
    try {
      const stdout = createCaptureStream();
      const stderr = createCaptureStream();
      const code = await runSetupAuthCli(['--data-dir', tempDir, '--path'], {
        stdout,
        stderr,
        env: {},
      });
      assert.equal(code, 0);
      assert.equal(stdout.toString().trim(), resolveEnvPath(tempDir));
      assert.equal(stderr.toString(), '');
      assert.equal(fs.existsSync(resolveEnvPath(tempDir)), false);

      const helpOut = createCaptureStream();
      const helpCode = await runSetupAuthCli(['--help'], {
        stdout: helpOut,
        stderr: createCaptureStream(),
        env: {},
      });
      assert.equal(helpCode, 0);
      assert.equal(/mode 0600|0600/i.test(helpOut.toString()), false, '--help must not leak mode 0600 plumbing');
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('--init creates 0600 template .env and does not overwrite existing credentials', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-cli-init-'));
    const envPath = resolveEnvPath(tempDir);
    try {
      const stdout1 = createCaptureStream();
      const stderr1 = createCaptureStream();
      const code1 = await runSetupAuthCli(['--data-dir', tempDir, '--init'], {
        stdout: stdout1,
        stderr: stderr1,
        env: {},
      });
      assert.equal(code1, 0);
      assert.equal(stdout1.toString().trim(), envPath);
      assert.ok(fs.existsSync(envPath));
      if (process.platform !== 'win32') {
        assert.equal(fs.statSync(envPath).mode & 0o777, 0o600, '.env must be created with 0600');
      }

      // Overwrite with custom content and verify --init does NOT clobber it
      fs.writeFileSync(envPath, 'GOOGLE_GENAI_USE_ENTERPRISE=true\nGOOGLE_CLOUD_PROJECT=keep-me\n', {
        mode: 0o600,
      });
      const stdout2 = createCaptureStream();
      const code2 = await runSetupAuthCli(['--data-dir', tempDir, '--init'], {
        stdout: stdout2,
        stderr: createCaptureStream(),
        env: {},
      });
      assert.equal(code2, 0);
      assert.match(fs.readFileSync(envPath, 'utf-8'), /keep-me/);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('--enterprise <project> --location <loc> writes 0600 .env and --check reflects status', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-cli-ent-'));
    const envPath = resolveEnvPath(tempDir);
    try {
      // Unconfigured --check exits 1
      const checkBeforeOut = createCaptureStream();
      const checkBeforeCode = await runSetupAuthCli(['--data-dir', tempDir, '--check'], {
        stdout: checkBeforeOut,
        stderr: createCaptureStream(),
        env: { GEMINI_API_KEY: 'AIzaSyAmbientShouldNotCount1234567890' },
      });
      assert.equal(checkBeforeCode, 1);
      assert.match(checkBeforeOut.toString(), /configured: false/);
      assert.match(checkBeforeOut.toString(), /backend: none/);
      assert.ok(
        !checkBeforeOut.toString().includes('AIzaSyAmbientShouldNotCount'),
        '--check must never print ambient secrets'
      );

      // Configure Enterprise with explicit location
      const entOut = createCaptureStream();
      const entCode = await runSetupAuthCli(
        ['--data-dir', tempDir, '--enterprise', 'my-gcp-project', '--location', 'europe-west4'],
        {
          stdout: entOut,
          stderr: createCaptureStream(),
          env: {},
        }
      );
      assert.equal(entCode, 0);
      assert.ok(fs.existsSync(envPath));
      if (process.platform !== 'win32') {
        assert.equal(fs.statSync(envPath).mode & 0o777, 0o600, '.env must be mode 0600');
      }
      const parsed = parseDotEnv(fs.readFileSync(envPath, 'utf-8'));
      assert.equal(parsed.GOOGLE_GENAI_USE_ENTERPRISE, 'true');
      assert.equal(parsed.GOOGLE_CLOUD_PROJECT, 'my-gcp-project');
      assert.equal(parsed.GOOGLE_CLOUD_LOCATION, 'europe-west4');

      // Configured --check exits 0
      const checkAfterOut = createCaptureStream();
      const checkAfterCode = await runSetupAuthCli(['--data-dir', tempDir, '--check'], {
        stdout: checkAfterOut,
        stderr: createCaptureStream(),
        env: {},
      });
      assert.equal(checkAfterCode, 0);
      assert.match(checkAfterOut.toString(), /configured: true/);
      assert.match(checkAfterOut.toString(), /backend: gemini_enterprise/);
      assert.match(checkAfterOut.toString(), /project: my-gcp-project/);
      assert.match(checkAfterOut.toString(), /location: europe-west4/);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('--check reports configured gemini_api from .env without printing secret or mutating process.env', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-cli-apikey-'));
    const envPath = resolveEnvPath(tempDir);
    const secret = 'AIzaSyDirectFileSecretKey9876543210';
    const restoreEnv = installHermeticProcessEnv({ fakeHome: tempDir });
    try {
      fs.writeFileSync(
        envPath,
        `GOOGLE_GENAI_USE_ENTERPRISE=false\nGEMINI_API_KEY=${secret}\n`,
        { mode: 0o600 }
      );

      const checkOut = createCaptureStream();
      const checkCode = await runSetupAuthCli(['--data-dir', tempDir, '--check'], {
        stdout: checkOut,
        stderr: createCaptureStream(),
        env: {},
      });
      assert.equal(checkCode, 0);
      assert.match(checkOut.toString(), /configured: true/);
      assert.match(checkOut.toString(), /backend: gemini_api/);
      assert.ok(!checkOut.toString().includes(secret), '--check must never print the API key');
      assert.equal(process.env.GEMINI_API_KEY, undefined, '--check must not mutate process.env');
    } finally {
      restoreEnv();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('server/index.mjs dispatches "setup auth" before MCP stdio startup', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-cli-dispatch-'));
    try {
      const serverEntry = path.join(projectRoot, 'server', 'index.mjs');
      const output = execFileSync(
        process.execPath,
        [serverEntry, 'setup', 'auth', '--data-dir', tempDir, '--path'],
        { encoding: 'utf-8', timeout: 5000, env: buildHermeticChildEnv(tempDir) }
      );
      assert.equal(output.trim(), resolveEnvPath(tempDir));
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('parseArgs flag validation handles --help, removed --set-secret, unknown options, missing values, and conflicting actions', async () => {
    const helpOut = createCaptureStream();
    assert.equal(await runSetupAuthCli(['-h'], { stdout: helpOut, stderr: createCaptureStream(), env: {} }), 0);
    assert.match(helpOut.toString(), /Usage: paint-studio setup auth/);
    assert.ok(!helpOut.toString().includes('--set-secret'), 'help text must not advertise --set-secret');

    const removedFlagErr = createCaptureStream();
    assert.equal(
      await runSetupAuthCli(['--set-secret', 'GEMINI_API_KEY'], {
        stdout: createCaptureStream(),
        stderr: removedFlagErr,
        env: {},
      }),
      2
    );
    assert.match(removedFlagErr.toString(), /Unknown option/i);

    const unknownErr = createCaptureStream();
    assert.equal(
      await runSetupAuthCli(['--bogus'], { stdout: createCaptureStream(), stderr: unknownErr, env: {} }),
      2
    );
    assert.match(unknownErr.toString(), /Unknown option/i);

    const missingValErr = createCaptureStream();
    assert.equal(
      await runSetupAuthCli(['--enterprise', '--check'], {
        stdout: createCaptureStream(),
        stderr: missingValErr,
        env: {},
      }),
      2
    );
    assert.match(missingValErr.toString(), /--enterprise/i);

    const emptyValErr = createCaptureStream();
    assert.equal(
      await runSetupAuthCli(['--enterprise='], {
        stdout: createCaptureStream(),
        stderr: emptyValErr,
        env: {},
      }),
      2
    );
    assert.match(emptyValErr.toString(), /Missing project ID/i);

    const conflictErr = createCaptureStream();
    assert.equal(
      await runSetupAuthCli(['--path', '--check'], {
        stdout: createCaptureStream(),
        stderr: conflictErr,
        env: {},
      }),
      2
    );
    assert.match(conflictErr.toString(), /only one action/i);
  });
});
