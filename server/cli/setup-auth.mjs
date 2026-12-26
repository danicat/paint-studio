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
  initDotEnvFile,
  loadDotEnv,
  resolveAuthFromValues,
  resolveEnvPath,
  writeEnterpriseDotEnv,
} from '../lib/dotenv.mjs';
import { resolveDataDir } from '../lib/storage.mjs';

const USAGE_TEXT = `Usage: paint-studio setup auth [options]

Configure Paint Studio App AI credentials in \${PLUGIN_DATA}/.env (private owner-only file).

Options:
  --path                             Print the resolved .env file path
  --check                            Print secret-free auth status (exit 0 if configured, 1 otherwise)
  --init                             Create \${PLUGIN_DATA}/.env with a template if missing
  --enterprise <project>             Configure Google Cloud ADC authentication
  --location <loc>                   Google Cloud location for --enterprise (default: global)
  --data-dir <dir>                   Override the plugin data directory
  -h, --help                         Show this help message
`;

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

  return {
    dataDir: values['data-dir'] ?? '',
    help: Boolean(values.help),
    showPath: Boolean(values.path),
    check: Boolean(values.check),
    init: Boolean(values.init),
    enterpriseProject: values.enterprise ?? '',
    hasEnterprise,
    location: values.location ?? 'global',
  };
}

export async function runSetupAuthCli(args = [], io = {}) {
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
    const { exists: envExists, values } = loadDotEnv(envPath);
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

  return finishWith(0);
}
