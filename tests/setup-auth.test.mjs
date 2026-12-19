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
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSetupAuthCli } from '../server/cli/setup-auth.mjs';
import { parseDotEnv, resolveEnvPath } from '../server/lib/dotenv.mjs';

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

function createMockTtyStdin(chunksToEmit) {
  const emitter = new EventEmitter();
  emitter.isTTY = true;
  emitter.isRaw = false;
  emitter.rawModeCalls = [];
  emitter.setRawMode = (mode) => {
    emitter.isRaw = Boolean(mode);
    emitter.rawModeCalls.push(Boolean(mode));
  };
  emitter.resume = () => {
    if (emitter._emitted) return;
    emitter._emitted = true;
    queueMicrotask(() => {
      for (const chunk of chunksToEmit) {
        emitter.emit('data', Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8'));
      }
    });
  };
  emitter.pause = () => {};
  return emitter;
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

  test('--set-secret GEMINI_API_KEY fails fast on non-TTY stdin with exit 2', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-cli-nontty-'));
    try {
      const stdout = createCaptureStream();
      const stderr = createCaptureStream();
      const nonTtyStdin = new EventEmitter();
      nonTtyStdin.isTTY = false;

      const code = await runSetupAuthCli(
        ['--data-dir', tempDir, '--set-secret', 'GEMINI_API_KEY'],
        {
          stdin: nonTtyStdin,
          stdout,
          stderr,
          env: {},
        }
      );
      assert.equal(code, 2);
      assert.match(stderr.toString(), /interactive terminal \(TTY\)/i);
      assert.equal(fs.existsSync(resolveEnvPath(tempDir)), false);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('--set-secret GEMINI_API_KEY reads hidden TTY input, writes 0600 .env with GOOGLE_GENAI_USE_ENTERPRISE=false, and --check never prints the secret', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-cli-tty-'));
    const envPath = resolveEnvPath(tempDir);
    const secret = 'AIzaSyMockHiddenSecretKey9876543210';

    try {
      const stdout = createCaptureStream();
      const stderr = createCaptureStream();
      // Include a typo + backspace (\x7f) before finishing with \r
      const mockStdin = createMockTtyStdin([`${secret}X`, '\x7f', '\r']);

      const code = await runSetupAuthCli(
        ['--data-dir', tempDir, '--set-secret', 'GEMINI_API_KEY'],
        {
          stdin: mockStdin,
          stdout,
          stderr,
          env: {},
        }
      );
      assert.equal(code, 0, `expected exit 0, stderr=${stderr.toString()}`);
      assert.equal(stderr.toString(), '');
      assert.ok(!stdout.toString().includes(secret), 'TTY prompt must never echo secret to stdout');
      assert.deepEqual(mockStdin.rawModeCalls, [true, false], 'must enable raw mode and restore it');

      assert.ok(fs.existsSync(envPath));
      if (process.platform !== 'win32') {
        assert.equal(fs.statSync(envPath).mode & 0o777, 0o600, '.env must have 0600 permissions');
      }

      const parsed = parseDotEnv(fs.readFileSync(envPath, 'utf-8'));
      assert.equal(parsed.GEMINI_API_KEY, secret);
      assert.equal(parsed.GOOGLE_GENAI_USE_ENTERPRISE, 'false');

      // --check exits 0 and prints zero secrets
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
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('--set-secret rejects blank/whitespace secret with exit 2', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-cli-blank-'));
    try {
      const stdout = createCaptureStream();
      const stderr = createCaptureStream();
      const mockStdin = createMockTtyStdin(['   \r']);

      const code = await runSetupAuthCli(
        ['--data-dir', tempDir, '--set-secret', 'GEMINI_API_KEY'],
        {
          stdin: mockStdin,
          stdout,
          stderr,
          env: {},
        }
      );
      assert.equal(code, 2);
      assert.match(stderr.toString(), /cannot be blank/i);
      assert.equal(fs.existsSync(resolveEnvPath(tempDir)), false);
    } finally {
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
        { encoding: 'utf-8', timeout: 5000 }
      );
      assert.equal(output.trim(), resolveEnvPath(tempDir));
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('parseArgs flag validation handles --help, unknown options, missing values, and conflicting actions', async () => {
    const helpOut = createCaptureStream();
    assert.equal(await runSetupAuthCli(['-h'], { stdout: helpOut, stderr: createCaptureStream() }), 0);
    assert.match(helpOut.toString(), /Usage: paint-studio setup auth/);

    const unknownErr = createCaptureStream();
    assert.equal(
      await runSetupAuthCli(['--bogus'], { stdout: createCaptureStream(), stderr: unknownErr }),
      2
    );
    assert.match(unknownErr.toString(), /Unknown option/i);

    const missingValErr = createCaptureStream();
    assert.equal(
      await runSetupAuthCli(['--enterprise', '--check'], {
        stdout: createCaptureStream(),
        stderr: missingValErr,
      }),
      2
    );
    assert.match(missingValErr.toString(), /--enterprise/i);

    const emptyValErr = createCaptureStream();
    assert.equal(
      await runSetupAuthCli(['--enterprise='], {
        stdout: createCaptureStream(),
        stderr: emptyValErr,
      }),
      2
    );
    assert.match(emptyValErr.toString(), /Missing project ID/i);

    const conflictErr = createCaptureStream();
    assert.equal(
      await runSetupAuthCli(['--path', '--check'], {
        stdout: createCaptureStream(),
        stderr: conflictErr,
      }),
      2
    );
    assert.match(conflictErr.toString(), /only one action/i);
  });
});
