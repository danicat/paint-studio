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

const SYSTEM_BROWSER_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
];

/**
 * Detects a local Chromium/Chrome executable usable with `playwright-core`.
 * Returns `{ kind: 'playwright', packageName: 'playwright-core', executablePath }`
 * when available, or `{ kind: 'none', packageName: null, executablePath: null }`.
 */
export async function detectHeadlessBrowser() {
  let pw;
  try {
    pw = await import('playwright-core');
  } catch {
    return { kind: 'none', packageName: null, executablePath: null };
  }

  const envPath =
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim() ||
    process.env.CHROME_PATH?.trim() ||
    '';
  if (envPath && fs.existsSync(envPath)) {
    return { kind: 'playwright', packageName: 'playwright-core', executablePath: envPath };
  }

  try {
    const pwPath = pw.chromium?.executablePath?.();
    if (pwPath && fs.existsSync(pwPath)) {
      return { kind: 'playwright', packageName: 'playwright-core', executablePath: pwPath };
    }
  } catch {
    // Fall through to system browser candidates
  }

  for (const candidate of SYSTEM_BROWSER_CANDIDATES) {
    if (fs.existsSync(candidate)) {
      return { kind: 'playwright', packageName: 'playwright-core', executablePath: candidate };
    }
  }

  return { kind: 'none', packageName: 'playwright-core', executablePath: null };
}
