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
import {
  DEFAULT_MODEL,
  STYLE_PRESETS,
  detectImageMimeType,
  formatSafeGeminiError,
  GeminiService,
} from '../server/services/gemini.mjs';
import {
  loadDotEnv,
  resolveAuthFromValues,
  resolveEnvPath,
} from '../server/lib/dotenv.mjs';
import { installHermeticProcessEnv } from './helpers/hermetic-env.mjs';

const VALID_PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]),
  Buffer.alloc(16),
]);
const VALID_PNG_DATA_URL = `data:image/png;base64,${VALID_PNG.toString('base64')}`;

describe('Gemini Service: Model Probe', () => {
  test('testModel runs a real zero-fallback probe against the exact requested model ID and fails fast on 404 or invalid IDs', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-model-probe-'));
    const restoreEnv = installHermeticProcessEnv({ fakeHome: tempDir });
    const envPath = resolveEnvPath(tempDir);
    fs.writeFileSync(
      envPath,
      'GOOGLE_GENAI_USE_ENTERPRISE=true\nGOOGLE_CLOUD_PROJECT=probe-proj\nGOOGLE_CLOUD_LOCATION=global\n',
      'utf-8'
    );

    const probedModels = [];
    const mockClient = {
      models: {
        get: async ({ model, config }) => {
          probedModels.push(model);
          assert.ok(config?.abortSignal instanceof AbortSignal);
          if (model === 'nonexistent-model-xyz') {
            const err = new Error('model not found');
            err.status = 404;
            throw err;
          }
          return { name: model };
        },
      },
    };

    try {
      const service = new GeminiService({ dataDir: tempDir, client: mockClient });

      const okRes = await service.testModel('gemini-nano-banana-3');
      assert.equal(okRes.ok, true);
      assert.equal(okRes.model, 'gemini-nano-banana-3');
      assert.equal(typeof okRes.latencyMs, 'number');

      const slashRes = await service.testModel('publishers/google/models/gemini-nano-banana-2.1');
      assert.equal(slashRes.ok, true);
      assert.equal(slashRes.model, 'publishers/google/models/gemini-nano-banana-2.1');

      await assert.rejects(
        () => service.testModel('nonexistent-model-xyz'),
        (err) => {
          assert.match(err.message, /nonexistent-model-xyz/);
          assert.match(err.message, /404/);
          return true;
        }
      );

      // Zero fallback: only the exact requested model IDs were probed
      assert.deepEqual(probedModels, [
        'gemini-nano-banana-3',
        'publishers/google/models/gemini-nano-banana-2.1',
        'nonexistent-model-xyz',
      ]);

      await assert.rejects(() => service.testModel(''), /Invalid model identifier/);
      await assert.rejects(() => service.testModel('bad model id'), /Invalid model identifier/);
      await assert.rejects(() => service.testModel('bad?query'), /Invalid model identifier/);
      await assert.rejects(() => service.testModel('../escape'), /Invalid model identifier/);
    } finally {
      restoreEnv();
      fs.rmSync(tempDir, { recursive: true, force: true });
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
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-gemini-env-'));
    const restoreEnv = installHermeticProcessEnv({ fakeHome: tempDir });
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
      restoreEnv();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('loadDotEnv returns ONLY managed keys and never touches process.env', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-unmanaged-env-'));
    const restoreEnv = installHermeticProcessEnv({
      fakeHome: tempDir,
      overrides: {
        NODE_OPTIONS: undefined,
        CUSTOM_UNMANAGED: undefined,
      },
    });
    const envPath = resolveEnvPath(tempDir);

    try {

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
      restoreEnv();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('refreshAuth enforces missing .env, backend mismatch, deterministic probe, and safe error summaries', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-gemini-probe-'));
    const restoreEnv = installHermeticProcessEnv({ fakeHome: tempDir });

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
      restoreEnv();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('Gemini Service: refineImage() via Interactions API', () => {
  test('combines preset + prompt via interactions.create() without temperature and extracts output_image or steps image', async () => {
    let capturedReq = null;
    let capturedOpts = null;
    const service = new GeminiService({
      client: {
        interactions: {
          create: async (req, opts) => {
            capturedReq = req;
            capturedOpts = opts;
            return {
              status: 'completed',
              output_image: {
                type: 'image',
                data: 'dGVzdC1vdXRwdXQ=',
                mime_type: 'image/png',
              },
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
    assert.equal(capturedReq.store, false);
    assert.deepEqual(capturedReq.response_format, { type: 'image' });
    assert.equal('temperature' in capturedReq, false, 'must not send deprecated temperature');
    assert.equal('generation_config' in capturedReq, false);
    assert.equal(typeof capturedReq.system_instruction, 'string');
    assert.equal(capturedReq.input[0].type, 'image');
    assert.equal(capturedReq.input[0].mime_type, 'image/png');
    assert.equal(capturedReq.input[1].type, 'text');
    assert.ok(capturedReq.input[1].text.includes(STYLE_PRESETS['2d-anime']));
    assert.ok(capturedReq.input[1].text.includes('make it brighter'));
    assert.ok(capturedOpts?.signal instanceof AbortSignal);
    assert.equal(typeof capturedOpts?.timeout, 'number');

    // Also handles responses where image is delivered inside interaction.steps (without output_image helper)
    const stepsService = new GeminiService({
      client: {
        interactions: {
          create: async () => ({
            status: 'completed',
            steps: [
              {
                type: 'model_output',
                content: [{ type: 'image', data: 'c3RlcC1pbWFnZQ==', mime_type: 'image/jpeg' }],
              },
            ],
          }),
        },
      },
    });
    const stepsResult = await stepsService.refineImage({
      image: VALID_PNG_DATA_URL,
      preset: 'polish',
    });
    assert.deepEqual(stepsResult, { image: 'c3RlcC1pbWFnZQ==', mimeType: 'image/jpeg' });
  });

  test('constructs real @google/genai >= 3.8.0 clients with interactions.create() across BOTH gemini_api and gemini_enterprise backends (zero model fallback)', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-both-backends-'));
    const restoreEnv = installHermeticProcessEnv({ fakeHome: tempDir });
    const envPath = resolveEnvPath(tempDir);

    try {
      // 1. gemini_api backend
      fs.writeFileSync(
        envPath,
        'GOOGLE_GENAI_USE_ENTERPRISE=false\nGEMINI_API_KEY=AIzaSyTestApiKey1234567890abcdef\n',
        { mode: 0o600 }
      );
      const apiService = new GeminiService({ dataDir: tempDir });
      const apiClient = await apiService.getClient();
      assert.equal(typeof apiClient.interactions?.create, 'function');
      assert.equal(apiService.getSettings().auth.backend, 'gemini_api');

      const seenModelsApi = [];
      apiClient.interactions.create = async (req) => {
        seenModelsApi.push(req.model);
        return {
          status: 'completed',
          output_image: { type: 'image', data: 'YXBpLWltZw==', mime_type: 'image/png' },
        };
      };
      const apiOut = await apiService.refineImage({
        image: VALID_PNG_DATA_URL,
        preset: 'polish',
      });
      assert.equal(apiOut.image, 'YXBpLWltZw==');
      assert.deepEqual(seenModelsApi, ['gemini-nano-banana-3']);

      // 2. gemini_enterprise (ADC) backend
      apiService.configureEnterpriseAuth({ project: 'ent-proj', location: 'global' });
      const entClient = await apiService.getClient();
      assert.equal(typeof entClient.interactions?.create, 'function');
      assert.equal(apiService.getSettings().auth.backend, 'gemini_enterprise');

      const seenModelsEnt = [];
      entClient.interactions.create = async (req) => {
        seenModelsEnt.push(req.model);
        const err = new Error(
          JSON.stringify({
            error: {
              code: 400,
              message: 'Unsupported parameter in request.',
              status: 'INVALID_ARGUMENT',
            },
          })
        );
        err.status = 400;
        throw err;
      };
      // Zero silent fallback to nano-banana-2.1 on HTTP 400: fails fast with real reason + recovery step
      await assert.rejects(
        () => apiService.refineImage({ image: VALID_PNG_DATA_URL, preset: 'watercolor' }),
        (err) => {
          assert.equal(err.status, 400);
          assert.match(err.message, /HTTP 400/);
          assert.match(err.message, /Unsupported parameter in request/);
          assert.match(err.message, /Settings \(⌘,\)/);
          return true;
        }
      );
      assert.deepEqual(seenModelsEnt, ['gemini-nano-banana-3']);
    } finally {
      restoreEnv();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('fails fast on invalid inputs, failed interaction status, interaction errors, and missing image', async () => {
    const makeService = (response) =>
      new GeminiService({
        client: { interactions: { create: async () => response } },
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
        makeService({
          status: 'failed',
          errors: [{ code: 'SAFETY', message: 'Blocked by safety filter' }],
        }).refineImage({
          image: VALID_PNG_DATA_URL,
          preset: 'polish',
        }),
      /SAFETY: Blocked by safety filter/
    );

    await assert.rejects(
      () =>
        makeService({
          status: 'cancelled',
        }).refineImage({ image: VALID_PNG_DATA_URL, preset: 'polish' }),
      /status="cancelled"/
    );

    await assert.rejects(
      () =>
        makeService({
          status: 'completed',
          output_text: 'I cannot edit this image.',
          steps: [{ type: 'model_output', content: [{ type: 'text', text: 'I cannot edit this image.' }] }],
        }).refineImage({ image: VALID_PNG_DATA_URL, preset: 'polish' }),
      /returned text instead of an image.*I cannot edit this image/
    );
  });

  test('aborts request and rejects with timeout error when timeoutMs elapses', async () => {
    let seenSignal = null;
    const service = new GeminiService({
      timeoutMs: 15,
      client: {
        interactions: {
          create: (_req, opts) => {
            seenSignal = opts?.signal;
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

  test('formatSafeGeminiError surfaces plain-English HTTP 400 causes + recovery steps while scrubbing raw credentials', async () => {
    // 1. JSON ApiError HTTP 400 preserves real reason + recovery guidance
    const err400 = new Error(
      '{"error":{"code":400,"message":"temperature is not supported for this model.","status":"INVALID_ARGUMENT"}}'
    );
    err400.status = 400;
    const msg400 = formatSafeGeminiError(err400, 'refinement');
    assert.match(msg400, /HTTP 400/);
    assert.match(msg400, /temperature is not supported for this model/);
    assert.match(msg400, /Settings \(⌘,\)/);

    // 2. Structured statusCode + body.error.message (Speakeasy Interactions error)
    const errSpeakeasy = new Error('API error occurred');
    errSpeakeasy.statusCode = 400;
    errSpeakeasy.body = { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'Invalid mime_type provided.' } };
    const msgSpeakeasy = formatSafeGeminiError(errSpeakeasy, 'refinement');
    assert.match(msgSpeakeasy, /HTTP 400/);
    assert.match(msgSpeakeasy, /Invalid mime_type provided/);
    assert.match(msgSpeakeasy, /Settings \(⌘,\)/);

    // 3. Raw API key / URL query strings are strictly scrubbed on refineImage error
    const leakyKey = 'AIzaSyRefineSecretKey1234567890abc';
    const service = new GeminiService({
      client: {
        interactions: {
          create: async () => {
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
        assert.match(err.message, /Wait a moment and retry/i);
        assert.equal(err.status, 429);
        assert.ok(!err.message.includes(leakyKey), 'must never echo raw API key');
        assert.ok(!err.message.includes('?key='), 'must never echo raw URL query');
        return true;
      }
    );
  });
});
