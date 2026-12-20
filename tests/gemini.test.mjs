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
import * as geminiModule from '../server/services/gemini.mjs';
import {
  DEFAULT_MODEL,
  STYLE_PRESETS,
  detectImageMimeType,
  GeminiService,
} from '../server/services/gemini.mjs';
import {
  MANAGED_AUTH_ENV_VARS,
  loadDotEnv,
  resolveAuthFromValues,
  resolveEnvPath,
} from '../server/lib/dotenv.mjs';

const VALID_PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]),
  Buffer.alloc(16),
]);
const VALID_PNG_DATA_URL = `data:image/png;base64,${VALID_PNG.toString('base64')}`;

function snapshotManagedEnv() {
  const prev = {};
  for (const key of MANAGED_AUTH_ENV_VARS) {
    prev[key] = process.env[key];
  }
  return prev;
}

function restoreManagedEnv(prev) {
  for (const key of MANAGED_AUTH_ENV_VARS) {
    if (prev[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = prev[key];
    }
  }
}

describe('Gemini Service: STYLE_PRESETS', () => {
  const EXPECTED_PRESETS = ['polish', 'watercolor', '2d-anime'];

  test('defaults to Nano Banana 2 Lite (gemini-3.1-flash-lite-image) and removes GeminiRefineService alias', () => {
    assert.equal(DEFAULT_MODEL, 'gemini-3.1-flash-lite-image');
    assert.equal(typeof GeminiService, 'function');
    assert.equal('GeminiRefineService' in geminiModule, false);
  });

  test('exposes the exact 3 UI presets with non-empty prompts, no-external-elements rules, and no em dashes', () => {
    assert.deepEqual(Object.keys(STYLE_PRESETS), EXPECTED_PRESETS);
    for (const [key, prompt] of Object.entries(STYLE_PRESETS)) {
      assert.equal(typeof prompt, 'string', `Preset "${key}" must be a string`);
      assert.ok(prompt.trim().length > 20, `Preset "${key}" prompt must be meaningful`);
      assert.ok(!prompt.includes('\u2014'), `Preset "${key}" must not contain em dashes`);
      assert.match(
        prompt,
        /do not (?:introduce|add|invent).*background/is,
        `Preset "${key}" must explicitly prohibit adding backgrounds or external elements`
      );
    }
  });
});

describe('Gemini Service: detectImageMimeType & Strict .env Auth', () => {
  test('detects PNG, JPEG, and WebP magic bytes and rejects invalid buffers', () => {
    assert.equal(detectImageMimeType(VALID_PNG), 'image/png');
    assert.equal(
      detectImageMimeType(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(12)])),
      'image/jpeg'
    );
    const webp = Buffer.alloc(16);
    webp.write('RIFF', 0, 'ascii');
    webp.write('WEBP', 8, 'ascii');
    assert.equal(detectImageMimeType(webp), 'image/webp');

    assert.throws(() => detectImageMimeType(Buffer.from([1, 2, 3])), /Invalid image data/);
    assert.throws(
      () => detectImageMimeType(Buffer.from('GIF89a0000000000', 'ascii')),
      /Unsupported input image format/
    );
  });

  test('isolated ${PLUGIN_DATA}/.env + loadDotEnv ignores ambient process.env and NEVER mutates process.env', async () => {
    const prevEnv = snapshotManagedEnv();
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-gemini-env-'));
    const envPath = resolveEnvPath(tempDir);

    try {
      // Seed ambient process.env values and verify GeminiService / loadDotEnv neither reads nor mutates them
      process.env.GEMINI_API_KEY = 'AIzaSyAmbientKeyShouldBeIgnored123456';
      process.env.GOOGLE_CLOUD_PROJECT = 'ambient-project-should-be-ignored';
      process.env.GOOGLE_GENAI_USE_ENTERPRISE = 'true';

      const service = new GeminiService({ dataDir: tempDir });

      // Missing .env -> auth is strictly unconfigured, and process.env is untouched
      const initialSettings = service.getSettings();
      assert.equal(initialSettings.env_path, envPath);
      assert.equal(initialSettings.env_exists, false);
      assert.equal(initialSettings.auth.configured, false);
      assert.equal(initialSettings.auth.backend, 'none');
      assert.equal(initialSettings.auth.source, 'none');
      assert.equal(
        process.env.GEMINI_API_KEY,
        'AIzaSyAmbientKeyShouldBeIgnored123456',
        'loadDotEnv must not mutate ambient GEMINI_API_KEY'
      );
      assert.equal(
        process.env.GOOGLE_CLOUD_PROJECT,
        'ambient-project-should-be-ignored',
        'loadDotEnv must not mutate ambient GOOGLE_CLOUD_PROJECT'
      );

      // getClient() fails fast when .env is missing
      await assert.rejects(() => service.getClient(), /not configured/i);

      // Write API key to .env -> configures gemini_api backend without mutating process.env
      fs.writeFileSync(
        envPath,
        'GOOGLE_GENAI_USE_ENTERPRISE=false\nGEMINI_API_KEY=AIzaSyPluginEnvKey1234567890abcdef\n',
        { mode: 0o600 }
      );
      const apiSettings = service.reload();
      assert.equal(apiSettings.env_exists, true);
      assert.equal(apiSettings.auth.configured, true);
      assert.equal(apiSettings.auth.backend, 'gemini_api');
      assert.equal(apiSettings.auth.source, 'plugin_env');
      assert.equal(apiSettings.auth.project, '');
      assert.equal(apiSettings.auth.location, '');
      assert.equal(
        process.env.GEMINI_API_KEY,
        'AIzaSyAmbientKeyShouldBeIgnored123456',
        'reloading .env must never overwrite process.env.GEMINI_API_KEY'
      );

      const apiClient = await service.getClient();
      assert.ok(apiClient, 'getClient must construct API key client from .env');

      // Switch to Enterprise via configureEnterpriseAuth -> updates .env only, leaves process.env untouched
      fs.appendFileSync(envPath, 'MODEL=gemini-3.1-flash-lite-image\n', 'utf-8');
      const entSettings = service.configureEnterpriseAuth({
        project: 'my-enterprise-proj',
        location: 'us-central1',
      });
      assert.equal(entSettings.env_exists, true);
      assert.equal(entSettings.auth.configured, true);
      assert.equal(entSettings.auth.backend, 'gemini_enterprise');
      assert.equal(entSettings.auth.project, 'my-enterprise-proj');
      assert.equal(entSettings.auth.location, 'us-central1');
      assert.equal(entSettings.model, 'gemini-3.1-flash-lite-image');
      assert.equal(
        process.env.GOOGLE_CLOUD_PROJECT,
        'ambient-project-should-be-ignored',
        'switching to Enterprise must never mutate process.env'
      );

      if (process.platform !== 'win32') {
        assert.equal(fs.statSync(envPath).mode & 0o777, 0o600, '.env must be mode 0600');
      }

      const entClient = await service.getClient();
      assert.ok(entClient, 'getClient must construct Enterprise client from .env');

      // Deleting .env and calling loadDotEnv returns unconfigured and leaves process.env untouched
      fs.unlinkSync(envPath);
      const reloadRes = loadDotEnv(envPath);
      assert.equal(reloadRes.exists, false);
      assert.deepEqual(reloadRes.values, {});
      assert.equal(process.env.GOOGLE_CLOUD_PROJECT, 'ambient-project-should-be-ignored');
      assert.equal(process.env.GOOGLE_GENAI_USE_ENTERPRISE, 'true');
      assert.equal(service.getSettings().auth.configured, false);
    } finally {
      restoreManagedEnv(prevEnv);
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('loadDotEnv returns ONLY managed keys and never touches process.env', () => {
    const prevEnv = snapshotManagedEnv();
    const prevNodeOptions = process.env.NODE_OPTIONS;
    const prevAllowedRoots = process.env.PAINT_STUDIO_ALLOWED_ROOTS;
    const prevCustom = process.env.CUSTOM_UNMANAGED;
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-unmanaged-env-'));
    const envPath = resolveEnvPath(tempDir);

    try {
      delete process.env.GEMINI_API_KEY;
      delete process.env.MODEL;
      delete process.env.NODE_OPTIONS;
      delete process.env.PAINT_STUDIO_ALLOWED_ROOTS;
      delete process.env.CUSTOM_UNMANAGED;

      fs.writeFileSync(
        envPath,
        [
          'GOOGLE_GENAI_USE_ENTERPRISE=false',
          'GEMINI_API_KEY=AIzaSyManagedOnlyKey1234567890abcd',
          'MODEL=gemini-3.1-flash-lite-image',
          'NODE_OPTIONS=--require=/tmp/evil.js',
          'PAINT_STUDIO_ALLOWED_ROOTS=/',
          'CUSTOM_UNMANAGED=should-never-enter-process-env',
        ].join('\n') + '\n',
        { mode: 0o600 }
      );

      const loaded = loadDotEnv(envPath);
      assert.equal(loaded.exists, true);
      assert.equal(loaded.values.GEMINI_API_KEY, 'AIzaSyManagedOnlyKey1234567890abcd');
      assert.equal(loaded.values.MODEL, 'gemini-3.1-flash-lite-image');
      assert.equal('NODE_OPTIONS' in loaded.values, false, 'must filter out NODE_OPTIONS');
      assert.equal(
        'PAINT_STUDIO_ALLOWED_ROOTS' in loaded.values,
        false,
        'must filter out PAINT_STUDIO_ALLOWED_ROOTS'
      );
      assert.equal('CUSTOM_UNMANAGED' in loaded.values, false, 'must filter out CUSTOM_UNMANAGED');

      assert.equal(process.env.GEMINI_API_KEY, undefined, 'must never write GEMINI_API_KEY to process.env');
      assert.equal(process.env.MODEL, undefined, 'must never write MODEL to process.env');
      assert.equal(process.env.NODE_OPTIONS, undefined, 'must never write NODE_OPTIONS to process.env');
      assert.equal(
        process.env.PAINT_STUDIO_ALLOWED_ROOTS,
        undefined,
        'must never write PAINT_STUDIO_ALLOWED_ROOTS to process.env'
      );
      assert.equal(
        process.env.CUSTOM_UNMANAGED,
        undefined,
        'must never write CUSTOM_UNMANAGED to process.env'
      );

      const resolved = resolveAuthFromValues(loaded.values, loaded.exists);
      assert.equal(resolved.configured, true);
      assert.equal(resolved.backend, 'gemini_api');
    } finally {
      restoreManagedEnv(prevEnv);
      if (prevNodeOptions === undefined) delete process.env.NODE_OPTIONS;
      else process.env.NODE_OPTIONS = prevNodeOptions;
      if (prevAllowedRoots === undefined) delete process.env.PAINT_STUDIO_ALLOWED_ROOTS;
      else process.env.PAINT_STUDIO_ALLOWED_ROOTS = prevAllowedRoots;
      if (prevCustom === undefined) delete process.env.CUSTOM_UNMANAGED;
      else process.env.CUSTOM_UNMANAGED = prevCustom;
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('refreshAuth enforces missing .env, backend mismatch, deterministic probe, and safe error summaries', async () => {
    const prevEnv = snapshotManagedEnv();
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-gemini-probe-'));

    try {
      let probeCalls = 0;
      const service = new GeminiService({
        dataDir: tempDir,
        authProbe: async (settings) => {
          probeCalls++;
          assert.equal(settings.auth.configured, true);
        },
      });

      // Missing .env fails fast without calling probe
      await assert.rejects(() => service.refreshAuth(), /Credentials file not found/i);
      assert.equal(probeCalls, 0);

      // Configure Enterprise (save-only, must not invoke probe)
      service.configureEnterpriseAuth({ project: 'probe-proj', location: 'global' });
      assert.equal(probeCalls, 0, 'configureEnterpriseAuth must be save-only');

      // Expected backend mismatch fails fast before probe
      await assert.rejects(
        () => service.refreshAuth({ expected_backend: 'gemini_api' }),
        /backend mismatch/i
      );
      assert.equal(probeCalls, 0);

      // Matching backend invokes probe and returns probed: true
      const ok = await service.refreshAuth({ expected_backend: 'gemini_enterprise' });
      assert.equal(probeCalls, 1);
      assert.equal(ok.probed, true);
      assert.equal(ok.auth.backend, 'gemini_enterprise');
      assert.equal(ok.auth.project, 'probe-proj');

      // Failing probe extracts only safe status/code summary and never echoes raw secrets or URLs
      const leakyKey = 'AIzaSyVerySecretKey1234567890abcdef';
      const leakyBearer = 'ya29.a0SecretBearerTokenValue12345';
      const failingService = new GeminiService({
        dataDir: tempDir,
        authProbe: async () => {
          const err = new Error(
            `Upstream 403 for https://example.test/v1?key=${leakyKey} Bearer ${leakyBearer}`
          );
          err.status = 403;
          throw err;
        },
      });
      await assert.rejects(
        () => failingService.refreshAuth({ expected_backend: 'gemini_enterprise' }),
        (err) => {
          assert.match(err.message, /Authentication check failed/);
          assert.match(err.message, /HTTP 403/);
          assert.ok(!err.message.includes(leakyKey), 'must never echo raw API key');
          assert.ok(!err.message.includes(leakyBearer), 'must never echo bearer token');
          assert.ok(!err.message.includes('?key='), 'must never echo raw URL query');
          return true;
        }
      );
    } finally {
      restoreManagedEnv(prevEnv);
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('Gemini Service: refineImage()', () => {
  test('combines preset + prompt and returns refined { image, mimeType }', async () => {
    let capturedReq = null;
    const service = new GeminiService({
      client: {
        models: {
          generateContent: async (req) => {
            capturedReq = req;
            return {
              candidates: [
                {
                  finishReason: 'STOP',
                  content: {
                    parts: [
                      { inlineData: { data: 'dGVzdC1vdXRwdXQ=', mimeType: 'image/png' } },
                    ],
                  },
                },
              ],
            };
          },
        },
      },
    });

    const result = await service.refineImage({
      image: VALID_PNG_DATA_URL,
      preset: '2d-anime',
      prompt: 'make it brighter',
    });

    assert.deepEqual(result, { image: 'dGVzdC1vdXRwdXQ=', mimeType: 'image/png' });
    assert.equal(capturedReq.model, DEFAULT_MODEL);
    assert.equal(capturedReq.contents[0].parts[0].inlineData.mimeType, 'image/png');
    assert.ok(capturedReq.contents[0].parts[1].text.includes(STYLE_PRESETS['2d-anime']));
    assert.ok(capturedReq.contents[0].parts[1].text.includes('make it brighter'));
  });

  test('fails fast on invalid inputs, safety blocks, non-STOP finishReason, and missing image', async () => {
    const makeService = (response) =>
      new GeminiService({
        client: { models: { generateContent: async () => response } },
      });

    await assert.rejects(
      () => makeService({}).refineImage({ image: '', prompt: 'hi' }),
      /Invalid or missing "image"/
    );
    await assert.rejects(
      () => makeService({}).refineImage({ image: VALID_PNG_DATA_URL }),
      /either "preset" or "prompt" is required/
    );
    await assert.rejects(
      () => makeService({}).refineImage({ image: VALID_PNG_DATA_URL, preset: 'bogus' }),
      /Invalid preset/
    );

    await assert.rejects(
      () =>
        makeService({ promptFeedback: { blockReason: 'SAFETY' } }).refineImage({
          image: VALID_PNG_DATA_URL,
          preset: 'polish',
        }),
      /blockReason="SAFETY"/
    );

    await assert.rejects(
      () =>
        makeService({
          candidates: [{ finishReason: 'OTHER', content: { parts: [] } }],
        }).refineImage({ image: VALID_PNG_DATA_URL, preset: 'polish' }),
      /finishReason="OTHER"/
    );

    await assert.rejects(
      () =>
        makeService({
          candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'no img' }] } }],
        }).refineImage({ image: VALID_PNG_DATA_URL, preset: 'polish' }),
      /Gemini image refinement failed/
    );
  });

  test('aborts request and rejects with timeout error when timeoutMs elapses', async () => {
    let seenSignal = null;
    const service = new GeminiService({
      timeoutMs: 15,
      client: {
        models: {
          generateContent: (req) => {
            seenSignal = req.config.abortSignal;
            return new Promise(() => {});
          },
        },
      },
    });

    await assert.rejects(
      () =>
        service.refineImage({
          image: VALID_PNG_DATA_URL,
          preset: 'polish',
        }),
      /timed out/
    );
    assert.equal(seenSignal.aborted, true);
  });

  test('refineImage returns safe non-secret summary when SDK error contains raw credentials', async () => {
    const leakyKey = 'AIzaSyRefineSecretKey1234567890abc';
    const service = new GeminiService({
      client: {
        models: {
          generateContent: async () => {
            const err = new Error(`Request failed https://api.test?key=${leakyKey}`);
            err.status = 429;
            throw err;
          },
        },
      },
    });

    await assert.rejects(
      () =>
        service.refineImage({
          image: VALID_PNG_DATA_URL,
          preset: 'polish',
        }),
      (err) => {
        assert.match(err.message, /HTTP 429/);
        assert.equal(err.status, 429);
        assert.ok(!err.message.includes(leakyKey), 'must never echo raw API key');
        assert.ok(!err.message.includes('?key='), 'must never echo raw URL query');
        return true;
      }
    );
  });
});
