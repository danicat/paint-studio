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
import { createAppError, writeAtomicSecureFile } from './storage.mjs';

export const MANAGED_AUTH_ENV_VARS = Object.freeze([
  'GOOGLE_GENAI_USE_ENTERPRISE',
  'GOOGLE_GENAI_USE_VERTEXAI',
  'GOOGLE_CLOUD_PROJECT',
  'GCLOUD_PROJECT',
  'GOOGLE_CLOUD_LOCATION',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'MODEL',
]);

const MANAGED_AUTH_ENV_SET = new Set(MANAGED_AUTH_ENV_VARS);

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const ENV_KEY_RE = /^[A-Z][A-Z0-9_]*$/;

const DEFAULT_DOTENV_TEMPLATE = `# Paint Studio AI credentials (file permissions: 0600)
#
# Option 1: Gemini Developer API key
# GOOGLE_GENAI_USE_ENTERPRISE=false
# GEMINI_API_KEY=your-api-key
#
# Option 2: Gemini Enterprise / Google Cloud ADC
# GOOGLE_GENAI_USE_ENTERPRISE=true
# GOOGLE_CLOUD_PROJECT=your-gcp-project-id
# GOOGLE_CLOUD_LOCATION=global
`;

export function resolveEnvPath(dataDir) {
  if (typeof dataDir !== 'string' || !dataDir.trim()) {
    throw createAppError('Invalid dataDir: expected a non-empty directory path.', 400);
  }
  return path.join(dataDir, '.env');
}

function unquoteDotEnvValue(rawValue) {
  const trimmed = rawValue.trim();
  if (trimmed.length >= 2) {
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
      const inner = trimmed.slice(1, -1);
      return inner.replace(/\\(["\\])/g, '$1');
    }
    if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

function formatDotEnvValue(value) {
  if (/[\s#"'\=`$\\]/.test(value)) {
    const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return `"${escaped}"`;
  }
  return value;
}

function validateValueNoControlChars(value, label) {
  if (typeof value !== 'string') {
    throw createAppError(`Invalid ${label}: expected a string.`, 400);
  }
  if (CONTROL_CHAR_RE.test(value)) {
    throw createAppError(`Invalid ${label}: newlines, null bytes, and control characters are not allowed.`, 400);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw createAppError(`Invalid ${label}: value cannot be empty.`, 400);
  }
  return trimmed;
}

function serializeDotEnv(entries) {
  const lines = [];
  for (const [key, value] of Object.entries(entries)) {
    if (!ENV_KEY_RE.test(key)) continue;
    lines.push(`${key}=${formatDotEnvValue(String(value))}`);
  }
  return lines.length > 0 ? `${lines.join('\n')}\n` : '';
}

export function parseDotEnv(raw) {
  if (typeof raw !== 'string' || !raw) {
    return {};
  }
  const values = {};
  const lines = raw.split(/\r?\n/);
  for (const rawLine of lines) {
    let line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    if (line.startsWith('export ')) {
      line = line.slice('export '.length).trim();
    }
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) {
      continue;
    }
    const key = line.slice(0, eqIdx).trim();
    if (!key) {
      continue;
    }
    const rawVal = line.slice(eqIdx + 1);
    values[key] = unquoteDotEnvValue(rawVal);
  }
  return values;
}

export function ReloadDotEnv(envPath, env = process.env) {
  for (const key of MANAGED_AUTH_ENV_VARS) {
    delete env[key];
  }

  if (!envPath || !fs.existsSync(envPath)) {
    return { envPath, exists: false, values: {} };
  }

  const raw = fs.readFileSync(envPath, 'utf-8');
  const values = parseDotEnv(raw);
  for (const [key, value] of Object.entries(values)) {
    if (MANAGED_AUTH_ENV_SET.has(key)) {
      env[key] = value;
    }
  }

  return { envPath, exists: true, values };
}

export function resolveAuthFromValues(values, exists = true) {
  const safeValues = values && typeof values === 'object' ? values : {};
  const useEnterprise =
    String(safeValues.GOOGLE_GENAI_USE_ENTERPRISE || '').trim().toLowerCase() === 'true';
  const project = String(safeValues.GOOGLE_CLOUD_PROJECT || '').trim();
  const location = String(safeValues.GOOGLE_CLOUD_LOCATION || 'global').trim() || 'global';
  const apiKey = String(safeValues.GEMINI_API_KEY || safeValues.GOOGLE_API_KEY || '').trim();

  if (useEnterprise && project) {
    return {
      configured: true,
      backend: 'gemini_enterprise',
      source: 'plugin_env',
      project,
      location,
      detail: `Connected via Google Cloud ADC (${project}, ${location}).`,
    };
  }

  if (!useEnterprise && apiKey) {
    return {
      configured: true,
      backend: 'gemini_api',
      source: 'plugin_env',
      project: '',
      location: '',
      detail: 'Connected via Gemini API key.',
    };
  }

  return {
    configured: false,
    backend: 'none',
    source: 'none',
    project: '',
    location: '',
    detail: exists
      ? 'Credentials file is missing required settings.'
      : 'AI support is not configured yet.',
  };
}

export function resolveAuthFromDotEnv(envPath, env = process.env) {
  const { exists, values } = ReloadDotEnv(envPath, env);
  return resolveAuthFromValues(values, exists);
}

export function writeEnterpriseDotEnv(envPath, { project, location = 'global' } = {}) {
  const cleanProject = validateValueNoControlChars(project, 'project');
  const rawLocation =
    location === undefined || location === null || String(location).trim() === ''
      ? 'global'
      : location;
  const cleanLocation = validateValueNoControlChars(rawLocation, 'location');

  let existing = {};
  if (fs.existsSync(envPath)) {
    existing = parseDotEnv(fs.readFileSync(envPath, 'utf-8'));
  }

  const next = {};
  for (const [k, v] of Object.entries(existing)) {
    if (
      k === 'GEMINI_API_KEY' ||
      k === 'GOOGLE_API_KEY' ||
      k === 'GOOGLE_GENAI_USE_VERTEXAI' ||
      k === 'GCLOUD_PROJECT' ||
      k === 'GOOGLE_GENAI_USE_ENTERPRISE' ||
      k === 'GOOGLE_CLOUD_PROJECT' ||
      k === 'GOOGLE_CLOUD_LOCATION'
    ) {
      continue;
    }
    next[k] = v;
  }

  const ordered = {
    GOOGLE_GENAI_USE_ENTERPRISE: 'true',
    GOOGLE_CLOUD_PROJECT: cleanProject,
    GOOGLE_CLOUD_LOCATION: cleanLocation,
    ...next,
  };

  writeAtomicSecureFile(envPath, serializeDotEnv(ordered), 'utf-8');
  return {
    envPath,
    project: cleanProject,
    location: cleanLocation,
  };
}

export function upsertDotEnvSecret(envPath, key, value) {
  if (typeof key !== 'string' || !ENV_KEY_RE.test(key)) {
    throw createAppError(
      `Invalid environment key "${String(key)}": expected uppercase identifier matching /^[A-Z][A-Z0-9_]*$/.`,
      400
    );
  }
  const cleanValue = validateValueNoControlChars(value, key);

  let existing = {};
  if (fs.existsSync(envPath)) {
    existing = parseDotEnv(fs.readFileSync(envPath, 'utf-8'));
  }

  const next = { ...existing };
  if (key === 'GEMINI_API_KEY' || key === 'GOOGLE_API_KEY') {
    next.GOOGLE_GENAI_USE_ENTERPRISE = 'false';
  }
  next[key] = cleanValue;

  writeAtomicSecureFile(envPath, serializeDotEnv(next), 'utf-8');
  return { envPath, key };
}

export function initDotEnvFile(envPath) {
  if (fs.existsSync(envPath)) {
    return { envPath, created: false };
  }
  writeAtomicSecureFile(envPath, DEFAULT_DOTENV_TEMPLATE, 'utf-8');
  return { envPath, created: true };
}
