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

import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  ReloadDotEnv,
  initDotEnvFile,
  resolveAuthFromValues,
  resolveEnvPath,
  upsertDotEnvSecret,
  writeEnterpriseDotEnv,
} from '../lib/dotenv.mjs';
import { resolveDataDir } from '../lib/storage.mjs';

const SECRET_KEY_RE = /^[A-Z][A-Z0-9_]*$/;

const USAGE_TEXT = `Usage: paint-studio setup auth [options]

Configure Paint Studio AI credentials in \${PLUGIN_DATA}/.env (mode 0600).

Options:
  --path                             Print the resolved .env file path
  --check                            Print secret-free auth status (exit 0 if configured, 1 otherwise)
  --init                             Create \${PLUGIN_DATA}/.env with a template if missing
  --enterprise <project>             Configure Google Cloud ADC authentication
  --location <loc>                   Google Cloud location for --enterprise (default: global)
  --set-secret <KEY>                 Prompt for a secret on TTY without echo and save it to .env
  --data-dir <dir>                   Override the plugin data directory
  -h, --help                         Show this help message
`;

function readHiddenSecret(stdin, stdout, promptText) {
  return new Promise((resolve, reject) => {
    const bytes = [];
    const wasRaw = Boolean(stdin.isRaw);
    const hasSetRawMode = typeof stdin.setRawMode === 'function';

    let settled = false;
    const cleanup = () => {
      stdin.removeListener('data', onData);
      stdin.removeListener('end', onEnd);
      stdin.removeListener('error', onError);
      if (hasSetRawMode) {
        try {
          stdin.setRawMode(wasRaw);
        } catch {
          // Ignore terminal teardown errors
        }
      }
      if (typeof stdin.pause === 'function') {
        stdin.pause();
      }
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      stdout.write('\n');
      const rawBuf = Buffer.from(bytes);
      bytes.fill(0);
      bytes.length = 0;
      resolve(rawBuf);
    };

    const cancel = () => {
      if (settled) return;
      settled = true;
      cleanup();
      bytes.fill(0);
      bytes.length = 0;
      stdout.write('\n');
      const err = new Error('Secret entry cancelled.');
      err.cancelled = true;
      reject(err);
    };

    const onError = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      bytes.fill(0);
      bytes.length = 0;
      reject(err);
    };

    const onEnd = () => {
      finish();
    };

    const onData = (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      for (let i = 0; i < buf.length; i++) {
        const b = buf[i];
        if (b === 0x03) {
          cancel();
          return;
        }
        if (b === 0x04 || b === 0x0d || b === 0x0a) {
          finish();
          return;
        }
        if (b === 0x7f || b === 0x08) {
          // Remove trailing UTF-8 continuation bytes (10xxxxxx) and the leading byte
          while (bytes.length > 0 && (bytes[bytes.length - 1] & 0xc0) === 0x80) {
            bytes.pop();
          }
          if (bytes.length > 0) {
            bytes.pop();
          }
          continue;
        }
        if (b >= 0x20) {
          bytes.push(b);
        }
      }
    };

    stdout.write(promptText);
    if (hasSetRawMode) {
      stdin.setRawMode(true);
    }
    if (typeof stdin.resume === 'function') {
      stdin.resume();
    }
    stdin.on('data', onData);
    stdin.on('end', onEnd);
    stdin.on('error', onError);
  });
}

function parseCliFlags(args) {
  const { values } = parseArgs({
    args,
    strict: true,
    allowPositionals: false,
    options: {
      help: { type: 'boolean', short: 'h', default: false },
      path: { type: 'boolean', default: false },
      check: { type: 'boolean', default: false },
      init: { type: 'boolean', default: false },
      'data-dir': { type: 'string' },
      enterprise: { type: 'string' },
      location: { type: 'string' },
      'set-secret': { type: 'string' },
    },
  });

  const hasDataDir = Object.prototype.hasOwnProperty.call(values, 'data-dir');
  if (hasDataDir && (!values['data-dir'] || values['data-dir'].startsWith('-'))) {
    throw new Error('Missing value for --data-dir.');
  }

  const hasEnterprise = Object.prototype.hasOwnProperty.call(values, 'enterprise');
  if (hasEnterprise && (!values.enterprise || values.enterprise.startsWith('-'))) {
    throw new Error('Missing project ID for --enterprise.');
  }

  const hasLocation = Object.prototype.hasOwnProperty.call(values, 'location');
  if (hasLocation && (!values.location || values.location.startsWith('-'))) {
    throw new Error('Missing value for --location.');
  }

  const hasSetSecret = Object.prototype.hasOwnProperty.call(values, 'set-secret');
  if (hasSetSecret && (!values['set-secret'] || values['set-secret'].startsWith('-'))) {
    throw new Error('Missing environment variable name for --set-secret.');
  }

  return {
    dataDir: values['data-dir'] ?? '',
    help: Boolean(values.help),
    showPath: Boolean(values.path),
    check: Boolean(values.check),
    init: Boolean(values.init),
    enterpriseProject: values.enterprise ?? '',
    hasEnterprise,
    location: values.location ?? 'global',
    secretKey: values['set-secret'] ?? '',
    hasSetSecret,
  };
}

export async function runSetupAuthCli(args = [], io = {}) {
  const stdin = io.stdin ?? process.stdin;
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const env = io.env ?? process.env;
  const exit = typeof io.exit === 'function' ? io.exit : null;

  const finishWith = (code) => {
    if (exit) {
      exit(code);
    }
    return code;
  };

  let opts;
  try {
    opts = parseCliFlags(Array.isArray(args) ? args : []);
  } catch (err) {
    stderr.write(`Error: ${err.message}\n`);
    return finishWith(2);
  }

  if (opts.help) {
    stdout.write(USAGE_TEXT);
    return finishWith(0);
  }

  const actions = [
    opts.showPath && '--path',
    opts.check && '--check',
    opts.init && '--init',
    opts.hasEnterprise && '--enterprise',
    opts.hasSetSecret && '--set-secret',
  ].filter(Boolean);

  if (actions.length === 0) {
    stdout.write(USAGE_TEXT);
    return finishWith(0);
  }

  if (actions.length > 1) {
    stderr.write(
      `Error: Specify only one action at a time (got ${actions.join(', ')}).\n`
    );
    return finishWith(2);
  }

  const dataDir = opts.dataDir
    ? path.resolve(opts.dataDir)
    : resolveDataDir([], env);
  const envPath = resolveEnvPath(dataDir);

  if (opts.showPath) {
    stdout.write(`${envPath}\n`);
    return finishWith(0);
  }

  if (opts.check) {
    const { exists: envExists, values } = ReloadDotEnv(envPath, { ...env });
    const auth = resolveAuthFromValues(values, envExists);
    stdout.write(
      [
        `env_path: ${envPath}`,
        `env_exists: ${envExists}`,
        `configured: ${Boolean(auth.configured)}`,
        `backend: ${auth.backend || 'none'}`,
        `project: ${auth.project || ''}`,
        `location: ${auth.location || ''}`,
        `detail: ${auth.detail || ''}`,
      ].join('\n') + '\n'
    );
    return finishWith(auth.configured ? 0 : 1);
  }

  if (opts.init) {
    try {
      initDotEnvFile(envPath);
      stdout.write(`${envPath}\n`);
      return finishWith(0);
    } catch (err) {
      stderr.write(`Error: ${err.message}\n`);
      return finishWith(1);
    }
  }

  if (opts.hasEnterprise) {
    try {
      const project = opts.enterpriseProject.trim();
      const location = opts.location.trim() || 'global';
      if (!project) {
        stderr.write('Error: Google Cloud Project ID is required.\n');
        return finishWith(2);
      }
      writeEnterpriseDotEnv(envPath, { project, location });
      stdout.write(
        `Configured Google Cloud ADC (${project}, ${location}) in ${envPath}\n`
      );
      return finishWith(0);
    } catch (err) {
      stderr.write(`Error: ${err.message}\n`);
      return finishWith(2);
    }
  }

  if (opts.hasSetSecret) {
    const key = opts.secretKey.trim();
    if (!SECRET_KEY_RE.test(key)) {
      stderr.write(
        `Error: Invalid key "${key}". Key must match /^[A-Z][A-Z0-9_]*$/.\n`
      );
      return finishWith(2);
    }

    if (!stdin || !stdin.isTTY) {
      stderr.write(
        'Error: --set-secret requires an interactive terminal (TTY). Run this command directly in your terminal instead of piping input.\n'
      );
      return finishWith(2);
    }

    let rawBuf = null;
    try {
      rawBuf = await readHiddenSecret(stdin, stdout, `Enter value for ${key}: `);
      const value = rawBuf.toString('utf8').trim();
      rawBuf.fill(0);
      rawBuf = null;

      if (!value) {
        stderr.write(`Error: Secret value for ${key} cannot be blank.\n`);
        return finishWith(2);
      }

      upsertDotEnvSecret(envPath, key, value);
      stdout.write(`Saved ${key} to ${envPath}\n`);
      return finishWith(0);
    } catch (err) {
      if (rawBuf) {
        rawBuf.fill(0);
      }
      stderr.write(`Error: ${err.message}\n`);
      return finishWith(err?.cancelled ? 2 : 1);
    }
  }

  return finishWith(0);
}
