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

export const AMBIENT_LEAK_ENV_VARS = [
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GOOGLE_CLOUD_PROJECT',
  'GOOGLE_CLOUD_LOCATION',
  'GOOGLE_GENAI_USE_ENTERPRISE',
  'GOOGLE_GENAI_USE_VERTEXAI',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'CLOUDSDK_CONFIG',
  'CLOUDSDK_CORE_PROJECT',
  'MODEL',
  'PAINT_STUDIO_ALLOWED_ROOTS',
  'PAINT_STUDIO_DATA_DIR',
  'PAINT_STUDIO_APP_HTML',
  'PLUGIN_DATA',
  'CLAUDE_PLUGIN_DATA',
  'GEMINI_PLUGIN_DATA',
];

/**
 * Builds an isolated environment object for spawned child processes so tests
 * never inherit host credentials, ambient gcloud config, or the user's real $HOME.
 */
export function buildHermeticChildEnv(fakeHome, overrides = {}) {
  const env = { ...process.env };
  for (const key of AMBIENT_LEAK_ENV_VARS) {
    delete env[key];
  }
  if (fakeHome) {
    env.HOME = fakeHome;
    env.USERPROFILE = fakeHome;
    env.XDG_CONFIG_HOME = path.join(fakeHome, '.config');
    env.XDG_DATA_HOME = path.join(fakeHome, '.local', 'share');
    env.XDG_CACHE_HOME = path.join(fakeHome, '.cache');
    env.APPDATA = path.join(fakeHome, 'AppData', 'Roaming');
    env.LOCALAPPDATA = path.join(fakeHome, 'AppData', 'Local');
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = String(value);
    }
  }
  return env;
}

/**
 * Temporarily clears ambient credential, gcloud, and plugin-config variables
 * from process.env (and optionally isolates HOME/USERPROFILE) for the duration
 * of a test, restoring the exact original values unconditionally.
 */
export function installHermeticProcessEnv({ fakeHome = null, overrides = {} } = {}) {
  const keys = new Set([
    ...AMBIENT_LEAK_ENV_VARS,
    ...(fakeHome
      ? [
          'HOME',
          'USERPROFILE',
          'XDG_CONFIG_HOME',
          'XDG_DATA_HOME',
          'XDG_CACHE_HOME',
          'APPDATA',
          'LOCALAPPDATA',
        ]
      : []),
    ...Object.keys(overrides),
  ]);
  const prev = {};
  for (const key of keys) {
    prev[key] = process.env[key];
  }
  for (const key of AMBIENT_LEAK_ENV_VARS) {
    delete process.env[key];
  }
  if (fakeHome) {
    process.env.HOME = fakeHome;
    process.env.USERPROFILE = fakeHome;
    process.env.XDG_CONFIG_HOME = path.join(fakeHome, '.config');
    process.env.XDG_DATA_HOME = path.join(fakeHome, '.local', 'share');
    process.env.XDG_CACHE_HOME = path.join(fakeHome, '.cache');
    process.env.APPDATA = path.join(fakeHome, 'AppData', 'Roaming');
    process.env.LOCALAPPDATA = path.join(fakeHome, 'AppData', 'Local');
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = String(value);
    }
  }
  return () => {
    for (const [key, value] of Object.entries(prev)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  };
}
