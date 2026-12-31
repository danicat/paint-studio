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
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectHeadlessBrowser } from '../helpers/browser.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DIST_HTML = path.resolve(__dirname, '../../dist/index.html');

/**
 * Serves a tiny real parent-iframe MCP Apps host harness over 127.0.0.1 so
 * Paint Studio's real PostMessageTransport handshakes cleanly in UNBOUND mode.
 */
async function startMockHostServer(options = {}) {
  const configured = options.configured ?? true;
  const theme = options.theme ?? 'light';
  const workspace = options.workspace ?? '';
  const worktree =
    options.worktree !== undefined
      ? options.worktree
      : workspace
        ? { kind: 'primary', repo: 'demo-repo', branch: 'main' }
        : null;
  const unsavedDraft = options.unsavedDraft ?? null;
  const hostStyles = options.hostStyles ?? null;
  const worktreesByPath = options.worktreesByPath ?? {};
  const rejectWorkspaces = options.rejectWorkspaces ?? [];
  const listFilesDirs = options.listFilesDirs ?? null;
  const appHtml = fs.readFileSync(DIST_HTML, 'utf-8');

  let boundOrigin = '';
  let storedDraftBuffer = null;

  const buildHostHtml = () => `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Mock MCP Host</title>
<style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;display:block;overflow:hidden;}</style>
</head>
<body>
<iframe id="app-frame" src="/app.html"></iframe>
<script>
  const frame = document.getElementById('app-frame');
  const sentMessages = [];
  window.__mockSentMessages = sentMessages;

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || msg.id === undefined) return;
    const reply = (result) => {
      frame.contentWindow.postMessage({ jsonrpc: '2.0', id: msg.id, result }, '*');
    };
    if (msg.method === 'ui/initialize') {
      reply({
        protocolVersion: '2026-01-26',
        hostInfo: { name: 'playwright-smoke-host', version: '1.0.0' },
        hostCapabilities: {
          message: { text: {} },
          updateModelContext: { text: {}, resourceLink: {} },
          serverTools: {},
        },
        hostContext: {
          theme: ${JSON.stringify(theme)},
          ${hostStyles ? `styles: ${JSON.stringify(hostStyles)},` : ''}
          displayMode: 'inline',
          availableDisplayModes: ['inline'],
        },
      });
      return;
    }
    if (msg.method === 'ui/message') {
      const textPart = msg.params?.content?.find?.((c) => c.type === 'text');
      sentMessages.push(textPart?.text || '');
      reply({ isError: false });
      return;
    }
    if (msg.method === 'ui/update-model-context') {
      reply({});
      return;
    }
    if (msg.method === 'tools/call') {
      const name = msg.params?.name;
      if (name === 'paint_studio_get_state') {
        const requestedWs = String(msg.params?.arguments?.workspace || '').trim();
        window.__recordedGetStateCalls = window.__recordedGetStateCalls || [];
        window.__recordedGetStateCalls.push(requestedWs);
        const rejectedList = ${JSON.stringify(rejectWorkspaces)};
        if (requestedWs && rejectedList.includes(requestedWs)) {
          reply({
            isError: true,
            content: [{ type: 'text', text: 'Folder is outside your home directory.' }],
          });
          return;
        }
        const activeWs = requestedWs || ${JSON.stringify(workspace)};
        const worktreesMap = ${JSON.stringify(worktreesByPath)};
        const activeWt =
          requestedWs && Object.prototype.hasOwnProperty.call(worktreesMap, requestedWs)
            ? worktreesMap[requestedWs]
            : requestedWs
              ? null
              : ${JSON.stringify(worktree)};
        reply({
          content: [{ type: 'text', text: 'ok' }],
          structuredContent: {
            transfer: { origin: ${JSON.stringify(boundOrigin)}, token: 'smoke-test-token-0123456789abcdef' },
            workspace: activeWs,
            homeDir: '/Users/smoke-user',
            worktree: activeWt,
            preferences: {
              lastSaveBasename: null,
              lastFormat: 'psd',
              brushSize: null,
              brushOpacity: null,
              primaryColor: null,
              secondaryColor: null,
              theme: 'host',
              canvasPreset: '800x600',
              toolbarLayout: 'wrap',
              refineModel: 'gemini-nano-banana-3',
              recentFiles: [],
            },
            preferencesState: {
              defaults: {
                lastSaveBasename: null,
                lastFormat: null,
                brushSize: null,
                brushOpacity: null,
                primaryColor: null,
                secondaryColor: null,
                theme: 'host',
                canvasPreset: '800x600',
                toolbarLayout: 'wrap',
                refineModel: 'gemini-nano-banana-3',
                recentFiles: [],
              },
              global: { theme: 'host', canvasPreset: '800x600', toolbarLayout: 'wrap' },
              workspace: {},
              effective: {
                lastSaveBasename: null,
                lastFormat: 'psd',
                brushSize: null,
                brushOpacity: null,
                primaryColor: null,
                secondaryColor: null,
                theme: 'host',
                canvasPreset: '800x600',
                toolbarLayout: 'wrap',
                refineModel: 'gemini-nano-banana-3',
                recentFiles: [],
              },
              overrides: [],
              workspaceBound: Boolean(activeWs),
              globalPath: '/tmp/paint-studio-smoke/settings.json',
              workspacePath: activeWs ? activeWs + '/.paint-studio/settings.json' : '',
            },
            staged: [],
            unsavedDraft: ${JSON.stringify(unsavedDraft)},
            settings: {
              env_path: '/tmp/paint-studio-smoke/.env',
              env_exists: ${JSON.stringify(configured)},
              auth: {
                configured: ${JSON.stringify(configured)},
                backend: ${JSON.stringify(configured ? 'gemini_enterprise' : 'none')},
                source: ${JSON.stringify(configured ? 'env' : 'none')},
                project: ${JSON.stringify(configured ? 'smoke-project' : '')},
                location: 'global',
                detail: ${JSON.stringify(configured ? 'Google Cloud Enterprise credentials active.' : 'No App AI credentials configured.')},
              },
            },
          },
        });
        return;
      }
      if (name === 'paint_studio_list_files') {
        const requestedDir = String(msg.params?.arguments?.dir || '').trim() || '/Users/smoke-user';
        const customDirs = ${JSON.stringify(listFilesDirs)};
        if (customDirs && Object.prototype.hasOwnProperty.call(customDirs, requestedDir)) {
          const listing = customDirs[requestedDir];
          reply({
            content: [{ type: 'text', text: 'Listed ' + listing.entries.length + ' items in ' + listing.currentDir }],
            structuredContent: {
              workspace: '/Users/smoke-user',
              isHomeScope: true,
              currentDir: listing.currentDir,
              parentDir: listing.parentDir ?? null,
              entries: listing.entries,
              staged: [],
            },
          });
          return;
        }
        reply({
          content: [{ type: 'text', text: 'Listed 2 items in /Users/smoke-user' }],
          structuredContent: {
            workspace: '/Users/smoke-user',
            isHomeScope: true,
            currentDir: '/Users/smoke-user',
            parentDir: null,
            entries: [
              { name: 'Desktop', path: '/Users/smoke-user/Desktop', kind: 'dir', ext: '', size: 0, modifiedTime: 0 },
              { name: 'sketch.png', path: '/Users/smoke-user/sketch.png', kind: 'file', ext: '.png', size: 1024, modifiedTime: 0 },
            ],
            staged: [],
          },
        });
        return;
      }
      if (name === 'app_get_settings') {
        reply({
          content: [{ type: 'text', text: 'ok' }],
          structuredContent: {
            env_path: '/tmp/paint-studio-smoke/.env',
            env_exists: ${JSON.stringify(configured)},
            auth: {
              configured: ${JSON.stringify(configured)},
              backend: ${JSON.stringify(configured ? 'gemini_enterprise' : 'none')},
              source: ${JSON.stringify(configured ? 'env' : 'none')},
              project: ${JSON.stringify(configured ? 'smoke-project' : '')},
              location: 'global',
              detail: ${JSON.stringify(configured ? 'Google Cloud Enterprise credentials active.' : 'No App AI credentials configured.')},
            },
          },
        });
        return;
      }
      if (name === 'app_test_model') {
        const model = String(msg.params?.arguments?.model || '').trim();
        if (model === 'bad-model-404') {
          reply({
            isError: true,
            content: [{ type: 'text', text: 'Model "bad-model-404" was not found (HTTP 404). Verify the exact model ID and try again.' }],
          });
          return;
        }
        reply({
          content: [{ type: 'text', text: 'Model "' + model + '" is reachable (14 ms).' }],
          structuredContent: {
            ok: true,
            model,
            latencyMs: 14,
            message: 'Model "' + model + '" is reachable (14 ms).',
          },
        });
        return;
      }
      if (name === 'paint_studio_refine_image') {
        const args = msg.params?.arguments || {};
        window.__recordedRefineCalls = window.__recordedRefineCalls || [];
        window.__recordedRefineCalls.push({
          stagedId: args.stagedId,
          preset: args.preset,
          prompt: args.prompt || '',
          faithfulness: args.faithfulness || 'strict',
        });
        const delayMs = args.prompt === '__slow_cancel__' ? 2500 : 120;
        setTimeout(() => {
          reply({
            content: [{ type: 'text', text: 'Refined image staged as refined-smoke-1' }],
            structuredContent: {
              staged: {
                stagedId: 'refined-smoke-1',
                resourceUri: 'paint-studio://staged/refined-smoke-1',
                filePath: '/tmp/paint-studio-smoke/refined-smoke-1.png',
                filename: 'ai-refined.png',
                mimeType: 'image/png',
                size: 68,
              },
              preset: args.preset || 'polish',
              faithfulness: args.faithfulness || 'strict',
              model: 'gemini-nano-banana-3',
            },
          });
        }, delayMs);
        return;
      }
      if (name === 'paint_studio_save_preferences') {
        const args = msg.params?.arguments || {};
        window.__recordedSavePrefsCalls = window.__recordedSavePrefsCalls || [];
        window.__recordedSavePrefsCalls.push(args);
        const nextEff = {
          lastSaveBasename: args.lastSaveBasename ?? null,
          lastFormat: args.lastFormat || 'psd',
          brushSize: args.brushSize ?? null,
          brushOpacity: args.brushOpacity ?? null,
          primaryColor: args.primaryColor ?? null,
          secondaryColor: args.secondaryColor ?? null,
          theme: args.theme || 'host',
          canvasPreset: args.canvasPreset || '800x600',
          toolbarLayout: args.toolbarLayout || 'wrap',
          refineModel: args.refineModel || args.aiModel || 'gemini-nano-banana-3',
          recentFiles: [],
        };
        reply({
          content: [{ type: 'text', text: 'ok' }],
          structuredContent: {
            preferences: nextEff,
            preferencesState: {
              defaults: {
                lastSaveBasename: null,
                lastFormat: null,
                brushSize: null,
                brushOpacity: null,
                primaryColor: null,
                secondaryColor: null,
                theme: 'host',
                canvasPreset: '800x600',
                toolbarLayout: 'wrap',
                refineModel: 'gemini-nano-banana-3',
                recentFiles: [],
              },
              global: {
                theme: nextEff.theme,
                canvasPreset: nextEff.canvasPreset,
                toolbarLayout: nextEff.toolbarLayout,
                ...(args.refineModel || args.aiModel
                  ? { refineModel: args.refineModel || args.aiModel }
                  : {}),
              },
              workspace: {},
              effective: nextEff,
              overrides: [],
              workspaceBound: ${JSON.stringify(Boolean(workspace))},
              globalPath: '/tmp/paint-studio-smoke/settings.json',
              workspacePath: ${JSON.stringify(workspace ? `${workspace}/.paint-studio/settings.json` : '')},
            },
          },
        });
        return;
      }
      reply({ content: [{ type: 'text', text: 'ok' }], structuredContent: {} });
    }
  });
</script>
</body>
</html>`;

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', boundOrigin || 'http://127.0.0.1');
    if (reqUrl.pathname === '/api/stage') {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', '*');
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const buf = Buffer.concat(chunks);
        const filename = decodeURIComponent(String(req.headers['x-filename'] || 'staged.png'));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            stagedId: 'stage-smoke-1',
            resourceUri: `paint-studio://staged/${filename}`,
            filePath: `/tmp/paint-studio-smoke/${filename}`,
            filename,
            mimeType: 'image/png',
            size: buf.length,
          })
        );
      });
      return;
    }
    if (reqUrl.pathname.startsWith('/api/staged/')) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', '*');
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }
      // 1x1 valid solid indigo PNG
      const tinyPng = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        'base64'
      );
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(tinyPng);
      return;
    }
    if (reqUrl.pathname === '/api/file') {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', '*');
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }
      const requestedPath = reqUrl.searchParams.get('path') || '/Users/smoke-user/sketch.png';
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          error: `File not found: "${requestedPath}"`,
          statusCode: 404,
        })
      );
      return;
    }
    if (reqUrl.pathname === '/api/save') {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', '*');
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const buf = Buffer.concat(chunks);
        const dir = decodeURIComponent(String(req.headers['x-directory'] || '/Users/smoke-user'));
        const filename = decodeURIComponent(String(req.headers['x-filename'] || 'artwork.psd'));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            success: true,
            filename,
            path: `${dir.replace(/\/+$/, '')}/${filename}`,
            size: buf.length,
          })
        );
      });
      return;
    }
    if (reqUrl.pathname === '/api/drafts/current') {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', '*');
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }
      if (req.method === 'POST') {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          storedDraftBuffer = Buffer.concat(chunks);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              success: true,
              draft: {
                scope: 'unbound',
                documentName: 'Untitled',
                updatedAt: Date.now(),
                size: storedDraftBuffer.length,
              },
            })
          );
        });
        return;
      }
      if (req.method === 'DELETE') {
        storedDraftBuffer = null;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ cleared: true }));
        return;
      }
      if (req.method === 'GET' && storedDraftBuffer) {
        res.writeHead(200, { 'Content-Type': 'image/vnd.adobe.photoshop' });
        res.end(storedDraftBuffer);
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
      return;
    }
    if (reqUrl.pathname === '/app.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(appHtml);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(buildHostHtml());
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  boundOrigin = `http://127.0.0.1:${address.port}`;
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

describe('UI Bundle Smoke Audit & Interactive Chromium QA', () => {
  test('dist/index.html passes bundle integrity and headless interaction smoke checks with zero errors', async (t) => {
    assert.equal(
      fs.existsSync(DIST_HTML),
      true,
      `Expected built single-file UI bundle at ${DIST_HTML}. Run "npm run build" first.`
    );

    const html = fs.readFileSync(DIST_HTML, 'utf-8');
    assert.ok(html.includes('<!DOCTYPE html>') || html.includes('<!doctype html>'), 'Expected HTML5 doctype');
    assert.doesNotMatch(
      html,
      /<(?:script|link)\b[^>]+(?:src|href)\s*=\s*["']https?:\/\//i,
      'Single-file UI bundle must not reference external CDN scripts or stylesheets'
    );

    const requireBrowser = process.env.REQUIRE_BROWSER === '1';
    const detected = await detectHeadlessBrowser();
    if (detected.kind !== 'playwright' || !detected.executablePath) {
      if (requireBrowser) {
        assert.fail('REQUIRE_BROWSER=1 is set, but Playwright or Chromium executable is unavailable.');
      }
      t.skip('Playwright Chromium executable not found in this environment');
      return;
    }

    const hostServer = await startMockHostServer({ configured: true, theme: 'light' });
    const pw = await import(detected.packageName || 'playwright-core');
    const browser = await pw.chromium.launch({
      headless: true,
      executablePath: detected.executablePath,
    });

    try {
      const page = await browser.newPage({ viewport: { width: 720, height: 800 } });
      const runtimeErrors = [];
      page.on('pageerror', (err) => runtimeErrors.push(String(err)));
      page.on('console', (msg) => {
        if (msg.type() === 'error') runtimeErrors.push(msg.text());
      });

      await page.goto(hostServer.url, { waitUntil: 'load' });
      const frame = page.frameLocator('#app-frame');
      const frameHandle = await page.locator('#app-frame').elementHandle();
      const appFrame = await frameHandle.contentFrame();
      assert.ok(appFrame);
      await frame.locator('.kit-folder-pill').waitFor({ state: 'visible', timeout: 5000 });

      // New Canvas drawer open/close
      await frame.locator('#new-canvas-btn').click();
      await frame.locator('#canvas-drawer').waitFor({ state: 'visible' });
      assert.match(await frame.locator('#canvas-drawer').textContent(), /New Canvas/);
      await frame.locator('#new-canvas-btn').click();
      await frame.locator('#canvas-drawer').waitFor({ state: 'hidden' });

      // Resize Canvas drawer open/close
      await frame.locator('#tool-resize-canvas').click();
      await frame.locator('#canvas-drawer').waitFor({ state: 'visible' });
      assert.match(await frame.locator('#canvas-drawer').textContent(), /Resize Canvas/);
      await frame.locator('#tool-resize-canvas').click();
      await frame.locator('#canvas-drawer').waitFor({ state: 'hidden' });

      // Layers drawer open/close
      await frame.locator('#layers-toggle-btn').click();
      await frame.locator('#layers-container').waitFor({ state: 'visible' });
      await frame.locator('#layers-toggle-btn').click();
      await frame.locator('#layers-container').waitFor({ state: 'hidden' });

      // Settings dialog open/close + App AI Model picker
      await frame.locator('#settings-btn').click();
      await appFrame.waitForFunction(
        () => Boolean(document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog[open]')),
        undefined,
        { timeout: 5000 }
      );
      await frame.locator('.kit-model-picker').waitFor({ state: 'visible' });
      assert.match(await frame.locator('.kit-model-picker').textContent(), /App AI Model/);
      await appFrame.evaluate(() => {
        document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('[data-kit-settings-action="cancel"]')?.click();
      });
      await appFrame.waitForFunction(
        () => !document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog[open]'),
        undefined,
        { timeout: 5000 }
      );

      assert.deepEqual(runtimeErrors, [], `Expected zero runtime errors, got: ${runtimeErrors.join('; ')}`);
    } finally {
      await browser.close();
      await hostServer.close();
    }
  });

  test('unbound interactive Chromium QA: white canvas, New/Transparent, Resize sidebar, Header order, Cut/Copy icons, Wrap/Scroll, Layers pill, $HOME Save, Lazy Auth, and Folder Switcher', async (t) => {
    const requireBrowser = process.env.REQUIRE_BROWSER === '1';
    const detected = await detectHeadlessBrowser();
    if (detected.kind !== 'playwright' || !detected.executablePath) {
      if (requireBrowser) {
        assert.fail(
          'REQUIRE_BROWSER=1 is set, but Playwright or Chromium executable is unavailable.'
        );
      }
      t.skip('Playwright Chromium executable not found in this environment');
      return;
    }

    const videoDir = process.env.VIDEO_DIR?.trim() || '';
    if (videoDir) {
      fs.mkdirSync(videoDir, { recursive: true });
    }
    const hostServer = await startMockHostServer({ configured: true, theme: 'light' });
    const pw = await import(detected.packageName || 'playwright-core');
    const browser = await pw.chromium.launch({
      headless: true,
      executablePath: detected.executablePath,
    });

    try {
      const context = await browser.newContext({
        viewport: { width: 720, height: 800 },
        ...(videoDir
          ? { recordVideo: { dir: videoDir, size: { width: 720, height: 800 } } }
          : {}),
      });
      const page = await context.newPage();
      const runtimeErrors = [];
      page.on('pageerror', (err) => runtimeErrors.push(String(err)));
      page.on('console', (msg) => {
        if (msg.type() === 'error') {
          runtimeErrors.push(msg.text());
        }
      });

      await page.goto(hostServer.url, { waitUntil: 'load' });
      const frame = page.frameLocator('#app-frame');
      const frameHandle = await page.locator('#app-frame').elementHandle();
      const appFrame = await frameHandle.contentFrame();
      assert.ok(appFrame, 'Expected Paint Studio iframe');

      await frame.locator('#active-file-pill').waitFor({ state: 'visible' });
      await appFrame.waitForFunction(
        () => {
          const folderPill = document.querySelector('.kit-folder-pill');
          return Boolean(folderPill && !folderPill.disabled);
        },
        { timeout: 5000 }
      );

      // #1: Initial canvas pixel at center is opaque white (#FFFFFF)
      const initialPixel = await appFrame.evaluate(() => {
        const canvas = document.querySelector('.canvas-main');
        const ctx = canvas?.getContext('2d');
        if (!ctx) return null;
        return Array.from(ctx.getImageData(400, 300, 1, 1).data);
      });
      assert.deepEqual(initialPixel, [255, 255, 255, 255], 'Expected opaque white initial canvas');

      // #6: Gemini Refine uses managed kit tooltip (no misleading "Local")
      const refineTip = await appFrame.evaluate(() => {
        const btn = document.getElementById('ai-refine-toggle-btn');
        return {
          aria: btn?.getAttribute('aria-label'),
          tip: btn?.getAttribute('data-kit-tooltip'),
          kbd: btn?.getAttribute('data-kit-tooltip-kbd'),
        };
      });
      assert.equal(refineTip.aria, 'Gemini Refine (R)');
      assert.equal(refineTip.tip, 'Gemini Refine');
      assert.equal(refineTip.kbd, 'R');

      // Managed Shadow-DOM tooltip appears on hover and auto-dismisses
      await frame.locator('#ai-refine-toggle-btn').hover();
      await appFrame.waitForFunction(() => {
        const tip = document.querySelector('.kit-tooltip-host')?.shadowRoot?.querySelector('[role="tooltip"]');
        return Boolean(tip && !tip.hidden && tip.textContent?.includes('Gemini Refine'));
      });
      await page.mouse.move(10, 10);

      // #2: New Canvas drawer supports Transparent background AND White background
      await frame.locator('#new-canvas-btn').click();
      await frame.locator('#canvas-bg-transparent').click();
      await frame.locator('#canvas-new-btn').click();
      const transparentPixel = await appFrame.evaluate(() => {
        const canvas = document.querySelector('.canvas-main');
        const ctx = canvas?.getContext('2d');
        return ctx ? Array.from(ctx.getImageData(400, 300, 1, 1).data) : null;
      });
      assert.deepEqual(transparentPixel, [0, 0, 0, 0], 'Expected transparent new canvas');

      await frame.locator('#new-canvas-btn').click();
      await frame.locator('#canvas-bg-white').click();
      await frame.locator('#canvas-new-btn').click();

      // #4: Resize Canvas moved to left tool sidebar
      await frame.locator('#tool-resize-canvas').click();
      assert.equal(await frame.locator('#canvas-resize-btn').isVisible(), true);
      await frame.locator('#tool-resize-canvas').click();
      assert.equal(await frame.locator('#canvas-drawer').isVisible(), false);

      // Inline click-to-rename (#active-file-pill) — Enter commits, Escape cancels
      await frame.locator('#active-file-pill').click();
      await frame.locator('#active-file-rename-input').fill('cat-hero');
      await frame.locator('#active-file-rename-input').press('Enter');
      assert.equal(await frame.locator('#active-file-pill').textContent(), 'cat-hero');

      await frame.locator('#active-file-pill').click();
      await frame.locator('#active-file-rename-input').fill('should-cancel');
      await frame.locator('#active-file-rename-input').press('Escape');
      assert.equal(await frame.locator('#active-file-pill').textContent(), 'cat-hero');

      // Draw a stroke and verify Undo + Redo
      const canvasBox = await frame.locator('#canvas-viewport-container canvas').first().boundingBox();
      assert.ok(canvasBox && canvasBox.width > 10 && canvasBox.height > 10);
      await page.mouse.move(canvasBox.x + 60, canvasBox.y + 60);
      await page.mouse.down();
      await page.mouse.move(canvasBox.x + 140, canvasBox.y + 110, { steps: 6 });
      await page.mouse.up();
      await appFrame.waitForFunction(
        () => document.querySelector('#undo-btn')?.getAttribute('aria-disabled') === 'false',
        { timeout: 3000 }
      );
      await frame.locator('#undo-btn').click();
      await appFrame.waitForFunction(
        () => document.querySelector('#redo-btn')?.getAttribute('aria-disabled') === 'false',
        { timeout: 3000 }
      );
      await frame.locator('#redo-btn').click();

      // #8 & #9: Cut/Copy icons & zero clipping at narrow 380px viewport
      await page.setViewportSize({ width: 380, height: 760 });
      await frame.locator('#tool-select').click();
      const selectionUiCheck = await appFrame.evaluate(() => {
        const cut = document.getElementById('prop-sel-cut');
        const copy = document.getElementById('prop-sel-copy');
        const bar = document.getElementById('property-bar');
        if (!cut || !copy || !bar) return null;
        const copyRect = copy.getBoundingClientRect();
        const barRect = bar.getBoundingClientRect();
        return {
          cutHasSvg: Boolean(cut.querySelector('svg')),
          copyHasSvg: Boolean(copy.querySelector('svg')),
          copyNotClipped: copyRect.right <= barRect.right + 1,
        };
      });
      assert.ok(selectionUiCheck?.cutHasSvg, 'Expected Cut button SVG icon');
      assert.ok(selectionUiCheck?.copyHasSvg, 'Expected Copy button SVG icon');
      assert.equal(selectionUiCheck.copyNotClipped, true, 'Expected Copy button unclipped at 380px');
      await page.setViewportSize({ width: 720, height: 800 });
      await frame.locator('#tool-brush').click();

      // #12: Multi-layer [Layers] pill in bottom Agent Dock
      await frame.locator('#layers-toggle-btn').click();
      await frame.locator('#btn-add-layer').click();
      await frame.locator('#layers-toggle-btn').click();
      await frame.locator('#dock-chip-layers').click();
      await frame.locator('#dock-layers-popover').waitFor({ state: 'visible' });
      const checkboxes = frame.locator('#dock-layers-popover .dock-layer-checkbox');
      assert.equal(await checkboxes.count(), 2);
      await checkboxes.nth(0).check();
      await checkboxes.nth(1).check();
      assert.equal(await frame.locator('#dock-chip-layers').textContent(), 'Layers (2)');
      await page.keyboard.press('Escape');
      assert.equal(await frame.locator('#dock-layers-popover').isVisible(), false);

      // Shared kit File Picker Open + Save (ModalStack, $HOME scope pill, formatPathWithSlashBreaks, zero <a download>)
      await frame.locator('#open-file-btn').click();
      await appFrame.waitForFunction(() => {
        const sr = document.querySelector('.kit-file-picker-host')?.shadowRoot;
        const d = sr?.querySelector('dialog');
        return Boolean(d && d.open && sr?.textContent?.includes('sketch.png'));
      });
      const openPickerCheck = await appFrame.evaluate(() => {
        const sr = document.querySelector('.kit-file-picker-host')?.shadowRoot;
        return {
          scopeText: sr?.querySelector('[data-kit-file-picker-scope]')?.textContent?.trim(),
          hasPathWrap: Boolean(sr?.querySelector('.kit-path-wrap')),
          hasDownloadAnchor: Boolean(sr?.querySelector('a[download]')),
        };
      });
      assert.equal(openPickerCheck.scopeText, 'Home ($HOME)');
      assert.equal(openPickerCheck.hasPathWrap, true);
      assert.equal(openPickerCheck.hasDownloadAnchor, false);
      // Stack-safe Cancel closes File Picker cleanly
      await appFrame.evaluate(() => {
        const sr = document.querySelector('.kit-file-picker-host')?.shadowRoot;
        const cancelBtn = Array.from(sr?.querySelectorAll('button') || []).find(
          (b) => b.textContent?.trim() === 'Cancel'
        );
        cancelBtn?.click();
      });
      await appFrame.waitForFunction(() => {
        const d = document.querySelector('.kit-file-picker-host')?.shadowRoot?.querySelector('dialog');
        return !d?.open;
      });

      // Save via shared kit File Picker in $HOME when unbound
      await frame.locator('#save-psd-btn').click();
      await appFrame.waitForFunction(() => {
        const sr = document.querySelector('.kit-file-picker-host')?.shadowRoot;
        const d = sr?.querySelector('dialog');
        const input = sr?.querySelector('input[type="text"]');
        const saveBtn = Array.from(sr?.querySelectorAll('button') || []).find(
          (b) => b.textContent?.trim() === 'Save'
        );
        return Boolean(d && d.open && input && input.value === 'cat-hero.psd' && saveBtn && !saveBtn.disabled);
      });
      await appFrame.evaluate(() => {
        const sr = document.querySelector('.kit-file-picker-host')?.shadowRoot;
        const saveBtn = Array.from(sr?.querySelectorAll('button') || []).find(
          (b) => b.textContent?.trim() === 'Save'
        );
        saveBtn?.click();
      });
      await appFrame.waitForFunction(() => {
        const sr = document.querySelector('.kit-file-picker-host')?.shadowRoot;
        return Boolean(sr?.textContent?.includes('/Users/smoke-user/cat-hero.psd'));
      });
      // Non-clipping Shadow-DOM toast rendered in .kit-toast-host
      const toastPresent = await appFrame.evaluate(() => {
        const sr = document.querySelector('.kit-toast-host')?.shadowRoot;
        return Boolean(sr?.querySelector('.kit-toast'));
      });
      assert.equal(toastPresent, true, 'Expected Shadow-DOM kit toast after save');
      await page.keyboard.press('Escape');
      await appFrame.waitForFunction(() => {
        const d = document.querySelector('.kit-file-picker-host')?.shadowRoot?.querySelector('dialog');
        return !d?.open;
      });

      // Settings modal: Pattern A transactional Save/Cancel footer, preset-free App AI Model Picker (live Test gate),
      // unsaved-changes discard warning, live theme preview revert, and atomic Save across Tool bar layout
      await frame.locator('#settings-btn').click();
      await appFrame.waitForFunction(() => {
        const d = document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog');
        return Boolean(d && d.open);
      });
      const settingsStructure = await appFrame.evaluate(() => {
        const sr = document.querySelector('.kit-settings-host')?.shadowRoot;
        const shell = sr?.querySelector('.kit-settings-shell');
        const footer = sr?.querySelector('[data-kit-settings-footer="true"]');
        const saveBtn = sr?.querySelector('button[data-kit-settings-action="save"]');
        const cancelBtn = sr?.querySelector('button[data-kit-settings-action="cancel"]');
        const generalBtn = sr?.querySelector('[data-kit-settings-scope="global"]');
        const workspaceBtn = sr?.querySelector('[data-kit-settings-scope="workspace"]');
        const presetButtons = document.querySelectorAll('.kit-model-picker [data-model-id]');
        const midFormSaveBtn = document.querySelector('.kit-model-picker [data-kit-model-action="save"]');
        const legacyDoneBtn = sr?.getElementById('settings-done-btn') || document.getElementById('settings-done-btn');
        return {
          generalText: generalBtn?.textContent?.trim(),
          workspaceText: workspaceBtn?.textContent?.trim(),
          workspaceDisabledWhenUnbound: Boolean(workspaceBtn?.disabled),
          footerIsLastChild: Boolean(shell && footer && shell.lastElementChild === footer),
          saveDisabledInitially: Boolean(saveBtn?.disabled),
          cancelEnabledInitially: Boolean(cancelBtn && !cancelBtn.disabled),
          presetButtonCount: presetButtons.length,
          hasMidFormSave: Boolean(midFormSaveBtn),
          hasLegacyDone: Boolean(legacyDoneBtn),
        };
      });
      assert.equal(settingsStructure.generalText, 'General');
      assert.equal(settingsStructure.workspaceText, 'This Workspace');
      assert.equal(settingsStructure.workspaceDisabledWhenUnbound, true);
      assert.equal(settingsStructure.footerIsLastChild, true, 'Sticky Cancel/Save footer must be strictly last in .kit-settings-shell');
      assert.equal(settingsStructure.saveDisabledInitially, true, 'Save button must be disabled when dialog is clean');
      assert.equal(settingsStructure.cancelEnabledInitially, true, 'Cancel button must be enabled');
      assert.equal(settingsStructure.presetButtonCount, 0, 'Model picker must contain zero hardcoded preset chips/buttons');
      assert.equal(settingsStructure.hasMidFormSave, false, 'Model picker must not render a mid-form Save button');
      assert.equal(settingsStructure.hasLegacyDone, false, 'Legacy #settings-done-btn must be retired');

      // Model Picker defaults to gemini-nano-banana-3; modifying model gates Save until live Test passes
      assert.equal(await frame.locator('.kit-model-input').inputValue(), 'gemini-nano-banana-3');
      await frame.locator('.kit-model-input').fill('gemini-nano-banana-2.1');
      assert.equal(
        await appFrame.evaluate(() =>
          Boolean(document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('button[data-kit-settings-action="save"]')?.disabled)
        ),
        true,
        'Bottom Save button must stay disabled for an untested modified model ID'
      );

      // Zero-fallback failure on non-existent model ID keeps bottom Save disabled
      await frame.locator('.kit-model-input').fill('bad-model-404');
      await frame.locator('[data-kit-model-action="test"]').click();
      await appFrame.waitForFunction(() => {
        const st = document.querySelector('[data-kit-model-status]');
        return Boolean(st && st.className.includes('kit-status-error') && st.textContent?.includes('bad-model-404'));
      });
      assert.equal(
        await appFrame.evaluate(() =>
          Boolean(document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('button[data-kit-settings-action="save"]')?.disabled)
        ),
        true,
        'Bottom Save button must remain disabled after a failed live model Test'
      );

      // Live Theme preview + unsaved-changes discard warning + live Theme revert on Discard
      await frame.locator('[data-theme-pref="dark"]').click();
      await appFrame.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'dark');
      await appFrame.evaluate(() => {
        document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('button[data-kit-settings-action="cancel"]')?.click();
      });
      await appFrame.waitForFunction(() => {
        const prompt = document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('[data-kit-settings-discard-prompt="true"]');
        return Boolean(prompt && !prompt.hidden);
      });
      // Keep editing preserves dialog and live dark preview
      await appFrame.evaluate(() => {
        document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('button[data-kit-settings-discard-action="keep"]')?.click();
      });
      await appFrame.waitForFunction(() => {
        const sr = document.querySelector('.kit-settings-host')?.shadowRoot;
        const prompt = sr?.querySelector('[data-kit-settings-discard-prompt="true"]');
        const dialog = sr?.querySelector('dialog[open]');
        return Boolean(dialog && prompt?.hidden && document.documentElement.getAttribute('data-theme') === 'dark');
      });
      // Discard changes reverts live dark preview back to light and closes dialog
      await page.keyboard.press('Escape');
      await appFrame.waitForFunction(() => {
        const prompt = document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('[data-kit-settings-discard-prompt="true"]');
        return Boolean(prompt && !prompt.hidden);
      });
      await appFrame.evaluate(() => {
        document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('button[data-kit-settings-discard-action="discard"]')?.click();
      });
      await appFrame.waitForFunction(() => {
        const openDialog = document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog[open]');
        return !openDialog && document.documentElement.getAttribute('data-theme') === 'light';
      });

      // Re-open Settings: verify discarded edits reverted, then pass live Test + toggle Tool bar layout + Save atomically
      await frame.locator('#settings-btn').click();
      await appFrame.waitForFunction(() =>
        Boolean(document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog[open]'))
      );
      assert.equal(await frame.locator('.kit-model-input').inputValue(), 'gemini-nano-banana-3');
      await frame.locator('.kit-model-input').fill('gemini-nano-banana-2.1');
      await frame.locator('[data-kit-model-action="test"]').click();
      await appFrame.waitForFunction(() => {
        const st = document.querySelector('[data-kit-model-status]');
        return Boolean(st && st.className.includes('kit-status-success') && st.textContent?.includes('gemini-nano-banana-2.1'));
      });
      assert.equal(
        await appFrame.evaluate(() =>
          Boolean(document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('button[data-kit-settings-action="save"]')?.disabled)
        ),
        false,
        'Bottom Save button must enable after live model Test passes'
      );

      // Kit Responsive Toolbar layout toggle (Wrap | Scroll) previews live and saves atomically
      await frame.locator('[data-layout-option="scroll"]').click();
      assert.deepEqual(
        await appFrame.evaluate(() => ({
          rootAttr: document.getElementById('app-root')?.dataset.toolbarLayout,
          kitAttr: document.querySelector('.kit-toolbar.property-bar-inner')?.getAttribute('data-layout'),
        })),
        { rootAttr: 'scroll', kitAttr: 'scroll' }
      );
      await appFrame.evaluate(() => {
        document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('button[data-kit-settings-action="save"]')?.click();
      });
      await appFrame.waitForFunction(
        () => !document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog[open]')
      );
      assert.equal(
        await appFrame.evaluate(() => document.getElementById('app-root')?.dataset.toolbarLayout),
        'scroll'
      );

      // Re-open to verify saved model persisted, then restore Wrap layout and Save
      await frame.locator('#settings-btn').click();
      await appFrame.waitForFunction(() =>
        Boolean(document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog[open]'))
      );
      assert.equal(await frame.locator('.kit-model-input').inputValue(), 'gemini-nano-banana-2.1');
      await frame.locator('[data-layout-option="wrap"]').click();
      assert.deepEqual(
        await appFrame.evaluate(() => ({
          rootAttr: document.getElementById('app-root')?.dataset.toolbarLayout,
          kitAttr: document.querySelector('.kit-toolbar.property-bar-inner')?.getAttribute('data-layout'),
        })),
        { rootAttr: 'wrap', kitAttr: 'wrap' }
      );
      await appFrame.evaluate(() => {
        document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('button[data-kit-settings-action="save"]')?.click();
      });
      await appFrame.waitForFunction(
        () => !document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog[open]')
      );

      // Zone 1 Folder Switcher opens and closes cleanly with Browse... + Recent folders
      await frame.locator('.kit-folder-pill').click();
      await frame.locator('.kit-folder-menu').waitFor({ state: 'visible' });
      assert.equal(await frame.locator('.kit-folder-browse-btn').isVisible(), true);
      await page.keyboard.press('Escape');
      await frame.locator('.kit-folder-menu').waitFor({ state: 'hidden' });

      assert.deepEqual(runtimeErrors, [], `Expected zero runtime errors, got: ${runtimeErrors.join('; ')}`);
      await context.close();
    } finally {
      await browser.close();
      await hostServer.close();
    }
  });

  test('lazy App AI auth (#7) and Folder Switcher: unconfigured launch opens blank canvas with draft recovery banner and Gemini Refine opens Shadow-DOM auth dialog', async (t) => {
    const requireBrowser = process.env.REQUIRE_BROWSER === '1';
    const detected = await detectHeadlessBrowser();
    if (detected.kind !== 'playwright' || !detected.executablePath) {
      if (requireBrowser) {
        assert.fail('REQUIRE_BROWSER=1 is set, but Playwright or Chromium executable is unavailable.');
      }
      t.skip('Playwright Chromium executable not found in this environment');
      return;
    }

    const hostServer = await startMockHostServer({
      configured: false,
      theme: 'light',
      unsavedDraft: {
        scope: 'unbound',
        documentName: 'cat-sketch',
        updatedAt: Date.now(),
        width: 800,
        height: 600,
        layerCount: 2,
        size: 4096,
      },
    });
    const pw = await import(detected.packageName || 'playwright-core');
    const browser = await pw.chromium.launch({
      headless: true,
      executablePath: detected.executablePath,
    });

    try {
      const page = await browser.newPage({ viewport: { width: 520, height: 760 } });
      await page.goto(hostServer.url, { waitUntil: 'load' });
      const frame = page.frameLocator('#app-frame');
      const frameHandle = await page.locator('#app-frame').elementHandle();
      const appFrame = await frameHandle.contentFrame();

      await appFrame.waitForFunction(
        () => Boolean(document.querySelector('.kit-folder-pill')),
        { timeout: 5000 }
      );

      // #7: Must NOT block first launch on App AI auth!
      const authOpenOnBoot = await appFrame.evaluate(() =>
        Boolean(document.querySelector('.kit-auth-dialog-host')?.shadowRoot?.querySelector('dialog')?.open)
      );
      assert.equal(authOpenOnBoot, false);

      // Built-In Zone 1 Notice Slot: non-intrusive kit inline notice banner mounts right below .kit-zone-header
      await frame.locator('.kit-notice-banner-slot .kit-notice-banner').waitFor({ state: 'visible' });
      const noticeSlotNextToHeader = await appFrame.evaluate(() => {
        const header = document.querySelector('.kit-zone-header');
        return Boolean(header?.nextElementSibling?.classList.contains('kit-notice-banner-slot'));
      });
      assert.equal(noticeSlotNextToHeader, true, 'Expected built-in Zone 1 notice slot immediately after .kit-zone-header');
      assert.match(await frame.locator('.kit-notice-banner-slot .kit-notice-banner').textContent(), /cat-sketch/);
      assert.equal(await frame.locator('.kit-notice-banner-slot button:has-text("Open draft")').isVisible(), true);
      assert.equal(await frame.locator('.kit-notice-banner-slot button:has-text("Dismiss")').isVisible(), true);

      // Clicking Gemini Refine lazily opens Shadow-DOM Configure App AI modal with dismiss allowed
      await frame.locator('#ai-refine-toggle-btn').click();
      await appFrame.waitForFunction(() =>
        Boolean(document.querySelector('.kit-auth-dialog-host')?.shadowRoot?.querySelector('dialog')?.open)
      );
      await page.keyboard.press('Escape');
      await appFrame.waitForFunction(
        () => !document.querySelector('.kit-auth-dialog-host')?.shadowRoot?.querySelector('dialog')?.open
      );
    } finally {
      await browser.close();
      await hostServer.close();
    }
  });

  test('linked Git worktree Zone 1 layout at 380px width: anti-stutter icon + bare document name + Folder Switcher showing repo · branch without duplicate branch button', async (t) => {
    const requireBrowser = process.env.REQUIRE_BROWSER === '1';
    const detected = await detectHeadlessBrowser();
    if (detected.kind !== 'playwright' || !detected.executablePath) {
      if (requireBrowser) {
        assert.fail('REQUIRE_BROWSER=1 is set, but Playwright or Chromium executable is unavailable.');
      }
      t.skip('Playwright Chromium executable not found in this environment');
      return;
    }

    const hostServer = await startMockHostServer({
      configured: true,
      theme: 'dark',
      workspace: '/Users/smoke-user/.gemini/antigravity/worktrees/paint-studio/feat-isolation',
      worktree: {
        kind: 'linked',
        repo: 'paint-studio',
        branch: 'feat/isolation',
      },
    });
    const pw = await import(detected.packageName || 'playwright-core');
    const browser = await pw.chromium.launch({
      headless: true,
      executablePath: detected.executablePath,
    });

    try {
      const page = await browser.newPage({ viewport: { width: 380, height: 760 } });
      await page.goto(hostServer.url, { waitUntil: 'load' });
      const frameHandle = await page.locator('#app-frame').elementHandle();
      const appFrame = await frameHandle.contentFrame();
      assert.ok(appFrame);

      await appFrame.waitForFunction(
        () => {
          const pill = document.querySelector('.kit-folder-pill');
          return Boolean(pill && pill.textContent?.includes('paint-studio'));
        },
        undefined,
        { timeout: 5000 }
      );

      const layout = await appFrame.evaluate(() => {
        const header = document.getElementById('header-bar');
        const pill = document.getElementById('active-file-pill');
        const appTitle = document.querySelector('.app-title');
        const folderPill = document.querySelector('.kit-folder-pill');
        const duplicateWtBtn = document.getElementById('worktree-branch-btn');
        const settingsBtn = document.getElementById('settings-btn');
        const headerRect = header?.getBoundingClientRect();
        const settingsRect = settingsBtn?.getBoundingClientRect();
        const folderPillRect = folderPill ? folderPill.getBoundingClientRect() : null;
        return {
          docName: pill?.textContent?.trim() || '',
          hasAppTitle: Boolean(appTitle),
          folderPillVisible: Boolean(folderPillRect && folderPillRect.width > 0 && folderPillRect.height > 0),
          folderPillText: folderPill?.textContent?.trim() || '',
          hasDuplicateWtBtn: Boolean(duplicateWtBtn),
          headerOverflowX: header ? header.scrollWidth > header.clientWidth : true,
          settingsClipped: Boolean(headerRect && settingsRect && settingsRect.right > headerRect.right + 1),
        };
      });

      assert.equal(layout.docName, 'Untitled');
      assert.equal(layout.hasAppTitle, false, 'Zone 1 header must not repeat app name beneath host tab bar');
      assert.equal(layout.folderPillVisible, true, 'Zone 1 Folder Switcher pill must remain visible');
      assert.match(layout.folderPillText, /paint-studio\s*·\s*feat\/isolation/);
      assert.equal(layout.hasDuplicateWtBtn, false, 'Duplicate #worktree-branch-btn must be removed');
      assert.equal(layout.headerOverflowX, false, 'Zone 1 header must not overflow horizontally at 380px');
      assert.equal(layout.settingsClipped, false, 'Settings button must not clip past right edge at 380px');
    } finally {
      await browser.close();
      await hostServer.close();
    }
  });

  test('TB-0113 Dark Mode WCAG 2.2 AA contrast, Shadow-DOM overlays, zero raw title tooltips, and host CSS/variable override isolation', async (t) => {
    const requireBrowser = process.env.REQUIRE_BROWSER === '1';
    const detected = await detectHeadlessBrowser();
    if (detected.kind !== 'playwright' || !detected.executablePath) {
      if (requireBrowser) {
        assert.fail('REQUIRE_BROWSER=1 is set, but Playwright or Chromium executable is unavailable.');
      }
      t.skip('Playwright Chromium executable not found in this environment');
      return;
    }

    const screenshotsDir = process.env.SCREENSHOTS_DIR?.trim() || '';
    if (screenshotsDir) {
      fs.mkdirSync(screenshotsDir, { recursive: true });
    }

    // Light host injecting hostile light CSS variables AND host font CSS rules
    const hostServer = await startMockHostServer({
      configured: true,
      theme: 'light',
      hostStyles: {
        variables: {
          '--color-background-primary': '#ffffff',
          '--color-background-secondary': '#f8fafc',
          '--color-background-tertiary': '#f1f5f9',
          '--color-text-primary': '#0f172a',
          '--color-text-secondary': '#334155',
        },
        css: {
          fonts: '@font-face { font-family: "HostLightSentinel"; src: local("Arial"); }',
        },
      },
    });

    const pw = await import(detected.packageName || 'playwright-core');
    const browser = await pw.chromium.launch({
      headless: true,
      executablePath: detected.executablePath,
    });

    const contrastHelperSource = `
      function parseRgba(cssColor) {
        const m = String(cssColor || '').match(/rgba?\\(\\s*(\\d+(?:\\.\\d+)?)\\s*,\\s*(\\d+(?:\\.\\d+)?)\\s*,\\s*(\\d+(?:\\.\\d+)?)(?:\\s*,\\s*(\\d+(?:\\.\\d+)?))?\\s*\\)/i);
        if (!m) return null;
        return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] !== undefined ? Number(m[4]) : 1 };
      }
      function blendOver(fg, bg) {
        const a = fg.a;
        return {
          r: fg.r * a + bg.r * (1 - a),
          g: fg.g * a + bg.g * (1 - a),
          b: fg.b * a + bg.b * (1 - a),
          a: 1,
        };
      }
      function relLuminance(c) {
        const ch = [c.r, c.g, c.b].map((v) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
        });
        return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
      }
      function contrastRatio(c1, c2) {
        const l1 = relLuminance(c1);
        const l2 = relLuminance(c2);
        const hi = Math.max(l1, l2);
        const lo = Math.min(l1, l2);
        return (hi + 0.05) / (lo + 0.05);
      }
      function effectiveBg(el) {
        let cur = el;
        const layers = [];
        while (cur) {
          const bg = parseRgba(getComputedStyle(cur).backgroundColor);
          if (bg && bg.a > 0) layers.push(bg);
          if (bg && bg.a >= 0.999) break;
          cur = cur.parentElement || (cur.getRootNode && cur.getRootNode().host) || null;
        }
        let acc = { r: 24, g: 26, b: 32, a: 1 };
        for (let i = layers.length - 1; i >= 0; i--) {
          acc = blendOver(layers[i], acc);
        }
        return acc;
      }
    `;

    try {
      const page = await browser.newPage({ viewport: { width: 760, height: 820 } });
      const runtimeErrors = [];
      page.on('pageerror', (err) => runtimeErrors.push(String(err)));
      page.on('console', (msg) => {
        if (msg.type() === 'error') {
          runtimeErrors.push(msg.text());
        }
      });

      await page.goto(hostServer.url, { waitUntil: 'load' });
      const frame = page.frameLocator('#app-frame');
      const frameHandle = await page.locator('#app-frame').elementHandle();
      const appFrame = await frameHandle.contentFrame();
      assert.ok(appFrame);

      await appFrame.waitForFunction(
        () => {
          const folderPill = document.querySelector('.kit-folder-pill');
          return Boolean(folderPill && !folderPill.disabled);
        },
        undefined,
        { timeout: 5000 }
      );

      // 1. System Light Mode check: host font CSS is present and TextTool Add button has >= 4.5:1 contrast
      const lightBootCheck = await appFrame.evaluate(() => ({
        theme: document.documentElement.getAttribute('data-theme'),
        themeSource: document.documentElement.dataset.themeSource,
        hasHostFonts: Boolean(document.head.querySelector('style[data-kit-host-fonts]')),
      }));
      assert.equal(lightBootCheck.theme, 'light');
      assert.equal(lightBootCheck.themeSource, 'host');
      assert.equal(lightBootCheck.hasHostFonts, true);

      await frame.locator('#tool-text').click();
      const canvasBox = await frame.locator('#canvas-viewport-container canvas').first().boundingBox();
      assert.ok(canvasBox && canvasBox.width > 50);
      await page.mouse.click(canvasBox.x + 120, canvasBox.y + 120);
      await appFrame.waitForFunction(() =>
        Boolean(document.getElementById('engine-floating-text-host')?.shadowRoot?.getElementById('engine-text-commit-btn'))
      );

      const lightTextBtn = await appFrame.evaluate(
        new Function(`
          ${contrastHelperSource}
          const host = document.getElementById('engine-floating-text-host');
          const btn = host?.shadowRoot?.getElementById('engine-text-commit-btn');
          const st = btn ? getComputedStyle(btn) : null;
          const fg = st ? parseRgba(st.color) : null;
          const bg = st ? parseRgba(st.backgroundColor) : null;
          return {
            inShadowDom: Boolean(host?.shadowRoot?.getElementById('engine-floating-text-box')),
            ratio: fg && bg ? contrastRatio(fg, bg) : 0,
            color: st?.color,
            backgroundColor: st?.backgroundColor,
          };
        `)
      );
      assert.equal(lightTextBtn.inShadowDom, true, 'TextTool floating box must mount inside open Shadow DOM');
      assert.ok(
        lightTextBtn.ratio >= 4.5,
        `Expected Light Mode TextTool Add button contrast >= 4.5:1, got ${lightTextBtn.ratio.toFixed(2)}:1 (${lightTextBtn.color} on ${lightTextBtn.backgroundColor})`
      );

      if (screenshotsDir) {
        await page.screenshot({ path: path.join(screenshotsDir, 'tb-0113-light-text-tool.png') });
      }
      await page.keyboard.press('Escape');

      // 2. Open Settings: verify "System" label (not "Follow Host") and switch to explicit Dark Mode on Light Host
      await frame.locator('#settings-btn').click();
      await appFrame.waitForFunction(() =>
        Boolean(document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog')?.open)
      );
      const themeOptionLabels = await appFrame.evaluate(() => {
        return Array.from(document.querySelectorAll('[data-theme-pref]') || []).map((btn) => ({
          value: btn.getAttribute('data-theme-pref'),
          label: btn.textContent?.trim(),
        }));
      });
      assert.deepEqual(themeOptionLabels, [
        { value: 'host', label: 'System' },
        { value: 'light', label: 'Light' },
        { value: 'dark', label: 'Dark' },
      ]);

      await frame.locator('[data-theme-pref="dark"]').click();
      await appFrame.evaluate(() => {
        document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('button[data-kit-settings-action="save"]')?.click();
      });
      await appFrame.waitForFunction(
        () => !document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog')?.open
      );

      // Verify explicit Dark override stripped BOTH host variables AND host font <style> tag
      const darkOverrideState = await appFrame.evaluate(() => ({
        theme: document.documentElement.getAttribute('data-theme'),
        themeSource: document.documentElement.dataset.themeSource,
        uiBg: getComputedStyle(document.documentElement).getPropertyValue('--ui-bg').trim().toLowerCase(),
        hostInlineBgVar: document.documentElement.style.getPropertyValue('--color-background-primary'),
        hasHostFonts: Boolean(document.head.querySelector('style[data-kit-host-fonts]')),
      }));
      assert.equal(darkOverrideState.theme, 'dark');
      assert.equal(darkOverrideState.themeSource, 'user');
      assert.equal(darkOverrideState.uiBg, '#181a20', 'Dark Mode --ui-bg must use elevated neutral #181a20');
      assert.equal(darkOverrideState.hostInlineBgVar, '', 'Host inline CSS variables must be stripped under explicit Dark override');
      assert.equal(darkOverrideState.hasHostFonts, false, 'Host style[data-kit-host-fonts] must be stripped under explicit Dark override');

      // 3. Interactive states in Dark-on-Light-host:
      // 3a. Layer Panel: add layer (active), hide background layer (last row) so active layer stays drawable
      await frame.locator('#layers-toggle-btn').click();
      await frame.locator('#btn-add-layer').click();
      await frame.locator('.layer-eye-btn:not(.layer-lock-btn)').last().click();

      const layerContrast = await appFrame.evaluate(
        new Function(`
          ${contrastHelperSource}
          const eyeBtn = document.querySelector('.layer-eye-btn.hidden-layer');
          const lockBtn = document.querySelector('.layer-lock-btn');
          const measure = (el) => {
            if (!el) return null;
            const st = getComputedStyle(el);
            const bg = effectiveBg(el);
            const fgRaw = parseRgba(st.color);
            const op = parseFloat(st.opacity);
            const fg = fgRaw ? blendOver({ ...fgRaw, a: fgRaw.a * op }, bg) : null;
            return {
              opacity: op,
              color: st.color,
              ratio: fg ? contrastRatio(fg, bg) : 0,
              hasTitleAttr: el.hasAttribute('title'),
              hasKitTooltip: Boolean(el.getAttribute('data-kit-tooltip')),
            };
          };
          return { eye: measure(eyeBtn), lock: measure(lockBtn) };
        `)
      );
      assert.ok(layerContrast.eye, 'Expected hidden layer eye button');
      assert.ok(layerContrast.lock, 'Expected unlocked layer lock button');
      assert.equal(layerContrast.eye.opacity, 1, 'Hidden layer eye icon must not dim via low opacity');
      assert.equal(layerContrast.lock.opacity, 1, 'Unlocked layer lock icon must not dim via low opacity');
      assert.ok(
        layerContrast.eye.ratio >= 3.0,
        `Expected Dark Mode hidden eye icon contrast >= 3.0:1, got ${layerContrast.eye.ratio.toFixed(2)}:1`
      );
      assert.ok(
        layerContrast.lock.ratio >= 3.0,
        `Expected Dark Mode unlocked lock icon contrast >= 3.0:1, got ${layerContrast.lock.ratio.toFixed(2)}:1`
      );
      assert.equal(layerContrast.eye.hasTitleAttr, false);
      assert.equal(layerContrast.lock.hasTitleAttr, false);
      assert.equal(layerContrast.eye.hasKitTooltip, true);
      assert.equal(layerContrast.lock.hasKitTooltip, true);

      // 3b. TextTool in Dark-on-Light-host: Shadow DOM, Add button >= 4.5:1, and typing 'b' does NOT trigger Brush shortcut
      await frame.locator('#tool-text').click();
      const canvasBox2 = await frame.locator('#canvas-viewport-container canvas').first().boundingBox();
      assert.ok(canvasBox2 && canvasBox2.width > 50);
      await page.mouse.click(canvasBox2.x + 80, canvasBox2.y + 110);
      await appFrame.waitForFunction(
        () =>
          Boolean(
            document.getElementById('engine-floating-text-host')?.shadowRoot?.getElementById('engine-text-commit-btn')
          ) && document.activeElement?.id === 'engine-floating-text-host',
        undefined,
        { timeout: 5000 }
      );
      await page.keyboard.type('b');

      const darkTextCheck = await appFrame.evaluate(
        new Function(`
          ${contrastHelperSource}
          const host = document.getElementById('engine-floating-text-host');
          const sr = host?.shadowRoot;
          const btn = sr?.getElementById('engine-text-commit-btn');
          const input = sr?.getElementById('engine-text-input');
          const box = sr?.getElementById('engine-floating-text-box');
          const btnStyle = btn ? getComputedStyle(btn) : null;
          const boxStyle = box ? getComputedStyle(box) : null;
          const fg = btnStyle ? parseRgba(btnStyle.color) : null;
          const bg = btnStyle ? parseRgba(btnStyle.backgroundColor) : null;
          return {
            inShadowDom: Boolean(sr && box),
            hostTheme: host?.getAttribute('data-theme'),
            inputValue: input?.value || '',
            textToolStillActive: document.getElementById('tool-text')?.getAttribute('aria-pressed') === 'true',
            ratio: fg && bg ? contrastRatio(fg, bg) : 0,
            boxBgAlpha: boxStyle ? parseRgba(boxStyle.backgroundColor)?.a : 0,
            color: btnStyle?.color,
            backgroundColor: btnStyle?.backgroundColor,
          };
        `)
      );
      assert.equal(darkTextCheck.inShadowDom, true);
      assert.equal(darkTextCheck.hostTheme, 'dark');
      assert.equal(darkTextCheck.inputValue, 'b');
      assert.equal(darkTextCheck.textToolStillActive, true, 'Typing "b" inside Shadow-DOM TextTool input must not trigger Brush shortcut');
      assert.equal(darkTextCheck.boxBgAlpha, 1, 'TextTool floating box background must be opaque');
      assert.ok(
        darkTextCheck.ratio >= 4.5,
        `Expected Dark-on-Light-host TextTool Add button contrast >= 4.5:1, got ${darkTextCheck.ratio.toFixed(2)}:1 (${darkTextCheck.color} on ${darkTextCheck.backgroundColor})`
      );

      // 3c. AgentDock layers popover in Shadow DOM + opaque surface + stays open on checkbox click
      await frame.locator('#dock-chip-layers').click();
      await appFrame.waitForFunction(() =>
        Boolean(document.getElementById('dock-layers-popover-host')?.shadowRoot?.getElementById('dock-layers-popover'))
      );
      const dockPopoverCheck = await appFrame.evaluate(
        new Function(`
          ${contrastHelperSource}
          const host = document.getElementById('dock-layers-popover-host');
          const sr = host?.shadowRoot;
          const pop = sr?.getElementById('dock-layers-popover');
          const st = pop ? getComputedStyle(pop) : null;
          const bg = st ? parseRgba(st.backgroundColor) : null;
          const firstRow = sr?.querySelector('.dock-layer-row');
          const rowFg = firstRow ? parseRgba(getComputedStyle(firstRow).color) : null;
          return {
            inShadowDom: Boolean(sr && pop),
            hostTheme: host?.getAttribute('data-theme'),
            bgAlpha: bg?.a ?? 0,
            rowContrast: rowFg && bg ? contrastRatio(rowFg, bg) : 0,
          };
        `)
      );
      assert.equal(dockPopoverCheck.inShadowDom, true);
      assert.equal(dockPopoverCheck.hostTheme, 'dark');
      assert.equal(dockPopoverCheck.bgAlpha, 1, 'AgentDock layers popover background must be opaque');
      assert.ok(
        dockPopoverCheck.rowContrast >= 4.5,
        `Expected AgentDock layers popover row contrast >= 4.5:1, got ${dockPopoverCheck.rowContrast.toFixed(2)}:1`
      );
      // Clicking checkbox inside Shadow DOM must toggle selection WITHOUT closing popover
      await frame.locator('#dock-layers-popover .dock-layer-checkbox').first().click();
      assert.equal(await frame.locator('#dock-layers-popover').isVisible(), true);

      // 3d. AiRefineBar in Dark-on-Light-host
      await frame.locator('#ai-refine-toggle-btn').click();
      await frame.locator('#ai-refine-bar').waitFor({ state: 'visible' });
      const refineCheck = await appFrame.evaluate(
        new Function(`
          ${contrastHelperSource}
          const btn = document.getElementById('btn-ai-refine-generate');
          const st = btn ? getComputedStyle(btn) : null;
          const fg = st ? parseRgba(st.color) : null;
          const bg = st ? parseRgba(st.backgroundColor) : null;
          return {
            visible: Boolean(btn),
            ratio: fg && bg ? contrastRatio(fg, bg) : 0,
          };
        `)
      );
      assert.equal(refineCheck.visible, true);
      assert.ok(
        refineCheck.ratio >= 4.5,
        `Expected AiRefineBar primary button contrast >= 4.5:1 in Dark Mode, got ${refineCheck.ratio.toFixed(2)}:1`
      );

      // Re-open AgentDock layers popover so LayerPanel + TextTool + AiRefineBar + Dock Popover are all visible together
      await frame.locator('#dock-chip-layers').click();
      await frame.locator('#dock-layers-popover').waitFor({ state: 'visible' });

      // Capture Dark-on-Light-host interactive screenshot (LayerPanel + TextTool + AiRefineBar + AgentDock popover visible!)
      if (screenshotsDir) {
        await page.screenshot({ path: path.join(screenshotsDir, 'tb-0113-dark-on-light-host-interactive.png') });
      }

      // 3e. Zero raw `title` attributes across primary Paint Studio UI containers
      const rawTitleElements = await appFrame.evaluate(() => {
        const roots = [
          '#header-bar',
          '#toolbar-container',
          '#property-bar',
          '#ai-refine-bar',
          '#layers-container',
          '#canvas-drawer',
          '#agent-dock',
        ];
        const found = [];
        for (const sel of roots) {
          const root = document.querySelector(sel);
          if (!root) continue;
          if (root.hasAttribute('title')) found.push(`${sel} (${root.getAttribute('title')})`);
          for (const el of root.querySelectorAll('[title]')) {
            found.push(`${sel} -> ${el.tagName.toLowerCase()}#${el.id || ''}.${el.className || ''} (${el.getAttribute('title')})`);
          }
        }
        return found;
      });
      assert.deepEqual(
        rawTitleElements,
        [],
        `Expected zero raw title attributes on primary UI controls, found:\n${rawTitleElements.join('\n')}`
      );

      // Close open popovers/boxes before triggering 404 overlay test
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');

      // 4. File-not-found overlay mounts inside open Shadow DOM with >= 4.5:1 primary button contrast
      await page.evaluate(() => {
        document.getElementById('app-frame').contentWindow.postMessage(
          {
            jsonrpc: '2.0',
            method: 'ui/notifications/tool-result',
            params: {
              content: [{ type: 'text', text: 'File not found' }],
              structuredContent: {
                initialFileError: {
                  displayName: 'missing-sketch.png',
                  filePath: '/Users/smoke-user/missing-sketch.png',
                },
              },
            },
          },
          '*'
        );
      });
      await appFrame.waitForFunction(
        () => Boolean(document.getElementById('file-not-found-overlay-host')?.shadowRoot?.getElementById('file-not-found-overlay')),
        undefined,
        { timeout: 5000 }
      );
      const fnfCheck = await appFrame.evaluate(
        new Function(`
          ${contrastHelperSource}
          const host = document.getElementById('file-not-found-overlay-host');
          const sr = host?.shadowRoot;
          const btn = sr?.getElementById('file-not-found-blank-btn');
          const st = btn ? getComputedStyle(btn) : null;
          const fg = st ? parseRgba(st.color) : null;
          const bg = st ? parseRgba(st.backgroundColor) : null;
          return {
            inShadowDom: Boolean(sr?.getElementById('file-not-found-overlay')),
            hostTheme: host?.getAttribute('data-theme'),
            ratio: fg && bg ? contrastRatio(fg, bg) : 0,
          };
        `)
      );
      assert.equal(fnfCheck.inShadowDom, true);
      assert.equal(fnfCheck.hostTheme, 'dark');
      assert.ok(
        fnfCheck.ratio >= 4.5,
        `Expected File Not Found primary button contrast >= 4.5:1, got ${fnfCheck.ratio.toFixed(2)}:1`
      );
      if (screenshotsDir) {
        await page.screenshot({ path: path.join(screenshotsDir, 'tb-0113-dark-file-not-found.png') });
      }
      await page.keyboard.press('Escape');
      await appFrame.waitForFunction(() => !document.getElementById('file-not-found-overlay-host'));

      console.log(
        `[TB-0113 Measured WCAG Contrast] Light TextTool Add=${lightTextBtn.ratio.toFixed(2)}:1 | Dark-on-Light TextTool Add=${darkTextCheck.ratio.toFixed(2)}:1 | Dark Hidden Eye=${layerContrast.eye.ratio.toFixed(2)}:1 | Dark Unlocked Lock=${layerContrast.lock.ratio.toFixed(2)}:1 | Dark Dock Popover=${dockPopoverCheck.rowContrast.toFixed(2)}:1 | Dark AiRefine=${refineCheck.ratio.toFixed(2)}:1 | Dark 404 Btn=${fnfCheck.ratio.toFixed(2)}:1`
      );
    } finally {
      await browser.close();
      await hostServer.close();
    }
  });

  test('TB-0114: AiRefineBar (faithfulness, Cancel, Accept/Reject), distinct Attach/Send payloads, and 3 opaque error toasts clearing Zone 4 #agent-dock across Light, Dark, and Light-host modes', async (t) => {
    const requireBrowser = process.env.REQUIRE_BROWSER === '1';
    const detected = await detectHeadlessBrowser();
    if (detected.kind !== 'playwright' || !detected.executablePath) {
      if (requireBrowser) {
        assert.fail('REQUIRE_BROWSER=1 is set, but Playwright or Chromium executable is unavailable.');
      }
      t.skip('Playwright Chromium executable not found in this environment');
      return;
    }

    const hostServer = await startMockHostServer({
      configured: true,
      theme: 'light',
      hostStyles: {
        variables: {
          '--color-background-primary': '#ffffff',
          '--color-text-primary': '#0f172a',
        },
        css: {
          fonts: 'body { --injected-host-font: 1; }',
        },
      },
    });
    const pw = await import(detected.packageName || 'playwright-core');
    const browser = await pw.chromium.launch({
      headless: true,
      executablePath: detected.executablePath,
    });

    try {
      const page = await browser.newPage({ viewport: { width: 460, height: 760 } });
      await page.goto(hostServer.url, { waitUntil: 'load' });
      const frame = page.frameLocator('#app-frame');
      const frameHandle = await page.locator('#app-frame').elementHandle();
      const appFrame = await frameHandle.contentFrame();
      assert.ok(appFrame);

      await appFrame.waitForFunction(
        () => {
          const folderPill = document.querySelector('.kit-folder-pill');
          const dock = document.getElementById('agent-dock');
          return Boolean(folderPill && !folderPill.disabled && dock && !dock.hidden);
        },
        undefined,
        { timeout: 5000 }
      );

      // Intercept ui/message and ui/update-model-context on host page for distinct payload verification
      await page.evaluate(() => {
        window.__tb0114Messages = [];
        window.__tb0114Contexts = [];
        window.addEventListener('message', (e) => {
          if (e.data?.method === 'ui/message') {
            window.__tb0114Messages.push(e.data.params);
          } else if (e.data?.method === 'ui/update-model-context') {
            window.__tb0114Contexts.push(e.data.params);
          }
        });
      });

      // 1. Distinct Attach vs Send payloads + chip label metadata
      const consoleLogs = [];
      page.on('console', (m) => consoleLogs.push(`[${m.type()}] ${m.text()}`));
      page.on('pageerror', (e) => consoleLogs.push(`[pageerror] ${e.message}`));
      await frame.locator('#agent-dock-input').fill('Check line weights');
      await frame.locator('#dock-attach-btn').click();
      try {
        await frame.locator('#dock-attached-banner').waitFor({ state: 'visible', timeout: 4000 });
      } catch (e) {
        const toastDump = await appFrame.evaluate(() =>
          document.querySelector('.kit-toast-host')?.shadowRoot?.textContent || '(no toast)'
        );
        throw new Error(`Attach banner did not appear. Toasts: ${toastDump} | Console: ${consoleLogs.join(' || ')}`, { cause: e });
      }

      await frame.locator('#agent-dock-input').fill('Check line weights');
      await frame.locator('#dock-send-btn').click();
      await page.waitForFunction(() => window.__tb0114Messages.length >= 1 && window.__tb0114Contexts.length >= 1);

      const dockPayloads = await page.evaluate(() => ({
        attach: window.__tb0114Contexts[0],
        send: window.__tb0114Messages[0],
      }));
      const attachTextBlock = dockPayloads.attach.content.find((c) => c.type === 'text');
      const sendTextBlock = dockPayloads.send.content.find((c) => c.type === 'text');
      assert.ok(attachTextBlock && sendTextBlock);
      assert.match(attachTextBlock.text, /^\[Paint Studio · Context\]/);
      assert.match(attachTextBlock.text, /Context: Check line weights/);
      assert.ok(
        attachTextBlock._meta?.['com.google.antigravity/ui']?.label?.includes('Paint Studio'),
        'Attach text block must carry com.google.antigravity/ui chip label metadata'
      );
      assert.match(sendTextBlock.text, /^\[Paint Studio · Request\]/);
      assert.notEqual(attachTextBlock.text, sendTextBlock.text, 'Attach and Send must never emit identical text');

      // 2. AiRefineBar: faithfulness selector + Refine -> Cancel + Refine -> Reject + Refine -> Accept
      await frame.locator('#ai-refine-toggle-btn').click();
      await frame.locator('#ai-refine-bar').waitFor({ state: 'visible' });

      await frame.locator('#ai-refine-faithfulness').selectOption('creative');
      await frame.locator('#ai-refine-prompt').fill('__slow_cancel__');
      await frame.locator('#btn-ai-refine-generate').click();
      await frame.locator('#btn-ai-refine-cancel').waitFor({ state: 'visible' });
      await frame.locator('#btn-ai-refine-cancel').click();
      await frame.locator('#btn-ai-refine-cancel').waitFor({ state: 'hidden' });

      // Complete refine -> preview bar -> Reject
      await frame.locator('#ai-refine-faithfulness').selectOption('balanced');
      await frame.locator('#ai-refine-prompt').fill('Clean ink');
      await frame.locator('#btn-ai-refine-generate').click();
      await frame.locator('#ai-refine-preview-bar').waitFor({ state: 'visible' });
      await frame.locator('#btn-ai-refine-reject').click();
      await frame.locator('#ai-refine-preview-bar').waitFor({ state: 'hidden' });

      // Complete refine -> preview bar -> Accept
      await frame.locator('#ai-refine-faithfulness').selectOption('strict');
      await frame.locator('#ai-refine-prompt').fill('Crisp cel shading');
      await frame.locator('#btn-ai-refine-generate').click();
      await frame.locator('#ai-refine-preview-bar').waitFor({ state: 'visible' });
      await frame.locator('#btn-ai-refine-accept').click();
      await frame.locator('#ai-refine-preview-bar').waitFor({ state: 'hidden' });

      const refineCalls = await page.evaluate(() => window.__recordedRefineCalls || []);
      assert.deepEqual(
        refineCalls.map((c) => c.faithfulness),
        ['creative', 'balanced', 'strict'],
        'AiRefineBar must forward selected faithfulness values to paint_studio_refine_image'
      );

      // 3. Three consecutive error toasts: strictly opaque (alpha === 1), WCAG AA >= 4.5:1, and positioned cleanly ABOVE Zone 4 #agent-dock across Light-host, Explicit Dark (over Light host!), and Explicit Light
      const trigger3ErrorToasts = async (prefix) => {
        for (let i = 1; i <= 3; i++) {
          await page.evaluate((msg) => {
            document.getElementById('app-frame').contentWindow.postMessage(
              {
                jsonrpc: '2.0',
                method: 'ui/notifications/tool-result',
                params: {
                  isError: true,
                  content: [{ type: 'text', text: msg }],
                },
              },
              '*'
            );
          }, `${prefix} error ${i}: could not complete action. Retry or check Settings.`);
        }
        await appFrame.waitForFunction(
          () => (document.querySelector('.kit-toast-host')?.shadowRoot?.querySelectorAll('.kit-toast-danger')?.length ?? 0) === 3,
          undefined,
          { timeout: 5000 }
        );
      };

      const contrastHelperSource = `
        function parseRgba(cssColor) {
          const m = String(cssColor || '').match(/rgba?\\(\\s*(\\d+(?:\\.\\d+)?)\\s*,\\s*(\\d+(?:\\.\\d+)?)\\s*,\\s*(\\d+(?:\\.\\d+)?)(?:\\s*,\\s*(\\d+(?:\\.\\d+)?))?\\s*\\)/i);
          if (!m) return null;
          return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] !== undefined ? Number(m[4]) : 1 };
        }
        function relLuminance(c) {
          const ch = [c.r, c.g, c.b].map((v) => {
            const s = v / 255;
            return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
          });
          return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
        }
        function contrastRatio(c1, c2) {
          const l1 = relLuminance(c1);
          const l2 = relLuminance(c2);
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        }
      `;

      const measureToastsAboveDock = async () =>
        appFrame.evaluate(
          new Function(`
            ${contrastHelperSource}
            const dock = document.getElementById('agent-dock');
            const dockRect = dock.getBoundingClientRect();
            const host = document.querySelector('.kit-toast-host');
            const sr = host?.shadowRoot;
            const cards = Array.from(sr?.querySelectorAll('.kit-toast-danger') || []);
            const measurements = cards.map((card) => {
              const r = card.getBoundingClientRect();
              const cs = getComputedStyle(card);
              const bg = parseRgba(cs.backgroundColor);
              const fg = parseRgba(cs.color);
              return {
                bottom: r.bottom,
                top: r.top,
                height: r.height,
                bgAlpha: bg ? bg.a : 0,
                contrast: bg && fg ? contrastRatio(fg, bg) : 0,
              };
            });
            return {
              dockTop: dockRect.top,
              dockHeight: dockRect.height,
              count: measurements.length,
              minBgAlpha: Math.min(...measurements.map((m) => m.bgAlpha)),
              minContrast: Math.min(...measurements.map((m) => m.contrast)),
              maxToastBottom: Math.max(...measurements.map((m) => m.bottom)),
              hostFontsPresent: Boolean(document.head.querySelector('style[data-kit-host-fonts]')),
            };
          `)
        );

      // 3a. Light-host (System)
      await trigger3ErrorToasts('Light-host');
      const mLightHost = await measureToastsAboveDock();
      assert.equal(mLightHost.count, 3);
      assert.equal(mLightHost.minBgAlpha, 1, 'Light-host error toasts must be strictly opaque (alpha === 1)');
      assert.ok(mLightHost.minContrast >= 4.5, `Expected Light-host toast contrast >= 4.5:1, got ${mLightHost.minContrast.toFixed(2)}:1`);
      assert.ok(
        mLightHost.maxToastBottom <= mLightHost.dockTop + 1,
        `Light-host toasts overlapped Zone 4 #agent-dock: toastBottom=${mLightHost.maxToastBottom} > dockTop=${mLightHost.dockTop}`
      );

      // 3b. Explicit Dark override over Light host (also proves v0.3.6 strips style[data-kit-host-fonts] natively without our deleted shim!)
      await frame.locator('#settings-btn').click();
      await appFrame.waitForFunction(() => Boolean(document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog[open]')));
      await frame.locator('[data-theme-pref="dark"]').click();
      await appFrame.evaluate(() => {
        document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('button[data-kit-settings-action="save"]')?.click();
      });
      await appFrame.waitForFunction(() => !document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog[open]') && document.documentElement.getAttribute('data-theme') === 'dark');
      await trigger3ErrorToasts('Dark-override');
      const mDark = await measureToastsAboveDock();
      assert.equal(mDark.count, 3);
      assert.equal(mDark.hostFontsPresent, false, 'kit v0.3.6 must strip style[data-kit-host-fonts] on explicit Dark override without local shim');
      assert.equal(mDark.minBgAlpha, 1, 'Dark error toasts must be strictly opaque (alpha === 1)');
      assert.ok(mDark.minContrast >= 4.5, `Expected Dark toast contrast >= 4.5:1, got ${mDark.minContrast.toFixed(2)}:1`);
      assert.ok(
        mDark.maxToastBottom <= mDark.dockTop + 1,
        `Dark toasts overlapped Zone 4 #agent-dock: toastBottom=${mDark.maxToastBottom} > dockTop=${mDark.dockTop}`
      );

      // 3c. Explicit Light override
      await frame.locator('#settings-btn').click();
      await appFrame.waitForFunction(() => Boolean(document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog[open]')));
      await frame.locator('[data-theme-pref="light"]').click();
      await appFrame.evaluate(() => {
        document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('button[data-kit-settings-action="save"]')?.click();
      });
      await appFrame.waitForFunction(() => !document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog[open]') && document.documentElement.getAttribute('data-theme') === 'light');
      await trigger3ErrorToasts('Light-override');
      const mLight = await measureToastsAboveDock();
      assert.equal(mLight.count, 3);
      assert.equal(mLight.minBgAlpha, 1, 'Light error toasts must be strictly opaque (alpha === 1)');
      assert.ok(mLight.minContrast >= 4.5, `Expected Light toast contrast >= 4.5:1, got ${mLight.minContrast.toFixed(2)}:1`);
      assert.ok(
        mLight.maxToastBottom <= mLight.dockTop + 1,
        `Light toasts overlapped Zone 4 #agent-dock: toastBottom=${mLight.maxToastBottom} > dockTop=${mLight.dockTop}`
      );
      console.log(
        `[TB-0114 Toast Clearance] Light-host bottom=${Math.round(mLightHost.maxToastBottom)}<=dockTop=${Math.round(mLightHost.dockTop)} (${mLightHost.minContrast.toFixed(2)}:1) | Dark bottom=${Math.round(mDark.maxToastBottom)}<=dockTop=${Math.round(mDark.dockTop)} (${mDark.minContrast.toFixed(2)}:1) | Light bottom=${Math.round(mLight.maxToastBottom)}<=dockTop=${Math.round(mLight.dockTop)} (${mLight.minContrast.toFixed(2)}:1)`
      );
    } finally {
      await browser.close();
      await hostServer.close();
    }
  });

  test('TB-0145: interactive drawers, File Picker & Settings dialogs, Wave 8 AiRefineBar/toasts WCAG AA contrast, Shadow-DOM opacity, and elementFromPoint occlusion across Light, Dark, and Dark-on-Light-host modes', async (t) => {
    const requireBrowser = process.env.REQUIRE_BROWSER === '1';
    const detected = await detectHeadlessBrowser();
    if (detected.kind !== 'playwright' || !detected.executablePath) {
      if (requireBrowser) {
        assert.fail('REQUIRE_BROWSER=1 is set, but Playwright or Chromium executable is unavailable.');
      }
      t.skip('Playwright Chromium executable not found in this environment');
      return;
    }

    const pw = await import(detected.packageName || 'playwright-core');
    const browser = await pw.chromium.launch({
      headless: true,
      executablePath: detected.executablePath,
    });

    const helperFnsSource = `
      function parseRgba(cssColor) {
        const m = String(cssColor || '').match(/rgba?\\(\\s*(\\d+(?:\\.\\d+)?)\\s*,\\s*(\\d+(?:\\.\\d+)?)\\s*,\\s*(\\d+(?:\\.\\d+)?)(?:\\s*,\\s*(\\d+(?:\\.\\d+)?))?\\s*\\)/i);
        if (!m) return null;
        return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] !== undefined ? Number(m[4]) : 1 };
      }
      function blendOver(fg, bg) {
        const a = fg.a;
        return {
          r: fg.r * a + bg.r * (1 - a),
          g: fg.g * a + bg.g * (1 - a),
          b: fg.b * a + bg.b * (1 - a),
          a: 1,
        };
      }
      function relLuminance(c) {
        const ch = [c.r, c.g, c.b].map((v) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
        });
        return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
      }
      function contrastRatio(c1, c2) {
        const l1 = relLuminance(c1);
        const l2 = relLuminance(c2);
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      }
      function effectiveBg(el, fallbackRgb) {
        const layers = [];
        let cur = el;
        while (cur) {
          if (cur.nodeType === 1) {
            const bg = parseRgba(getComputedStyle(cur).backgroundColor);
            if (bg && bg.a > 0) {
              layers.push(bg);
              if (bg.a >= 0.999) break;
            }
          }
          cur = cur.parentElement || (cur.getRootNode && cur.getRootNode().host) || null;
        }
        let acc = fallbackRgb || { r: 255, g: 255, b: 255, a: 1 };
        for (let i = layers.length - 1; i >= 0; i--) {
          acc = blendOver(layers[i], acc);
        }
        return acc;
      }
      function measureContrast(el, fallbackRgb) {
        if (!el) return { found: false, ratio: 0, bgAlpha: 0 };
        const cs = getComputedStyle(el);
        const fg = parseRgba(cs.color);
        const ownBg = parseRgba(cs.backgroundColor);
        const effBg = effectiveBg(el, fallbackRgb);
        const effectiveFg = fg ? blendOver({ ...fg, a: fg.a * Number(cs.opacity || 1) }, effBg) : null;
        return {
          found: true,
          ratio: effectiveFg ? contrastRatio(effectiveFg, effBg) : 0,
          bgAlpha: ownBg ? ownBg.a : 0,
        };
      }
      function hitTestCenter(el, rootDocOrShadow) {
        if (!el) return { ok: false, reason: 'missing element' };
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return { ok: false, reason: 'zero rect' };
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const topHit = document.elementFromPoint(cx, cy);
        const shadowHit =
          rootDocOrShadow && rootDocOrShadow !== document && typeof rootDocOrShadow.elementFromPoint === 'function'
            ? rootDocOrShadow.elementFromPoint(cx, cy)
            : null;
        return {
          ok: true,
          cx: Math.round(cx),
          cy: Math.round(cy),
          topHitTag: topHit ? topHit.tagName.toLowerCase() : null,
          topHitId: topHit?.id || '',
          topHitClass: typeof topHit?.className === 'string' ? topHit.className : '',
          topHitInsideEl: Boolean(topHit && (topHit === el || el.contains(topHit))),
          shadowHitInsideEl: Boolean(shadowHit && (shadowHit === el || el.contains(shadowHit))),
        };
      }
    `;

    const modeScenarios = [
      {
        name: 'Light',
        hostTheme: 'light',
        hostStyles: null,
        switchTo: 'light',
        expectedTheme: 'light',
        fallbackBg: { r: 255, g: 255, b: 255, a: 1 },
      },
      {
        name: 'Dark',
        hostTheme: 'dark',
        hostStyles: null,
        switchTo: 'dark',
        expectedTheme: 'dark',
        fallbackBg: { r: 24, g: 26, b: 32, a: 1 },
      },
      {
        name: 'Dark-on-Light-host',
        hostTheme: 'light',
        hostStyles: {
          variables: {
            '--color-background-primary': '#ffffff',
            '--color-text-primary': '#0f172a',
            '--color-border-primary': '#cbd5e1',
          },
          css: {
            fonts: 'body { --tb0145-host-font-probe: 1; }',
          },
        },
        switchTo: 'dark',
        expectedTheme: 'dark',
        fallbackBg: { r: 24, g: 26, b: 32, a: 1 },
      },
    ];

    const summaryLines = [];

    try {
      for (const scenario of modeScenarios) {
        const hostServer = await startMockHostServer({
          configured: true,
          theme: scenario.hostTheme,
          hostStyles: scenario.hostStyles,
        });

        try {
          const page = await browser.newPage({ viewport: { width: 520, height: 800 } });
          const consoleErrors = [];
          page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));
          page.on('console', (m) => {
            if (m.type() === 'error') {
              const text = m.text();
              if (text.includes(`[NotificationManager Error] Paint Studio Error ${scenario.name} error `)) {
                return;
              }
              consoleErrors.push(`console.error: ${text}`);
            }
          });

          await page.goto(hostServer.url, { waitUntil: 'load' });
          const frame = page.frameLocator('#app-frame');
          const frameHandle = await page.locator('#app-frame').elementHandle();
          const appFrame = await frameHandle.contentFrame();
          assert.ok(appFrame);

          await appFrame.waitForFunction(
            () => {
              const folderPill = document.querySelector('.kit-folder-pill');
              const dock = document.getElementById('agent-dock');
              return Boolean(folderPill && !folderPill.disabled && dock && !dock.hidden);
            },
            undefined,
            { timeout: 5000 }
          );

          // Apply explicit theme via Settings dialog AND verify Settings dialog contrast, opacity, & elementFromPoint occlusion!
          await frame.locator('#settings-btn').click();
          await appFrame.waitForFunction(() =>
            Boolean(document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog[open]'))
          );
          await frame.locator(`[data-theme-pref="${scenario.switchTo}"]`).click();
          await appFrame.waitForFunction(
            (expected) => document.documentElement.getAttribute('data-theme') === expected,
            scenario.expectedTheme,
            { timeout: 5000 }
          );
          // Allow 140ms button color transition to settle after theme switch inside open Settings dialog
          await page.waitForTimeout(220);

          // 1. Settings Dialog audit (Shadow-DOM opacity, WCAG AA contrast, elementFromPoint occlusion)
          const settingsAudit = await appFrame.evaluate(
            new Function(
              'fallbackBg',
              `
              ${helperFnsSource}
              const host = document.querySelector('.kit-settings-host');
              const sr = host?.shadowRoot;
              const dialog = sr?.querySelector('dialog[open]');
              const dialogBg = dialog ? parseRgba(getComputedStyle(dialog).backgroundColor) : null;
              const title = sr?.querySelector('.kit-settings-title') || document.querySelector('.kit-settings-title');
              const cardTitle = sr?.querySelector('.kit-settings-card-title') || document.querySelector('.kit-settings-card-title');
              const allSettingsBtns = [
                ...Array.from(sr?.querySelectorAll('button') || []),
                ...Array.from(document.querySelectorAll('button')),
              ];
              const configureBtn = allSettingsBtns.find((b) => b.textContent?.trim() === 'Configure App AI');
              const cancelBtn = sr?.querySelector('button[data-kit-settings-action="cancel"]');
              const saveBtn = sr?.querySelector('button[data-kit-settings-action="save"]');
              const closeBtn = sr?.querySelector('button[aria-label="Close settings"]');
              const activeThemeBtn =
                sr?.querySelector('[data-theme-pref][aria-pressed="true"]') ||
                document.querySelector('[data-theme-pref][aria-pressed="true"]');
              const saveHit = hitTestCenter(saveBtn, sr);
              const cancelHit = hitTestCenter(cancelBtn, sr);
              const cfgHit = hitTestCenter(configureBtn, sr);
              // Confirm underlying canvas center is blocked by top-layer settings host (never leaks through)
              const canvas = document.querySelector('.canvas-main');
              const canvasRect = canvas?.getBoundingClientRect();
              const behindHit = canvasRect
                ? document.elementFromPoint(canvasRect.left + canvasRect.width / 2, canvasRect.top + canvasRect.height / 2)
                : null;
              return {
                hostTheme: host?.getAttribute('data-theme'),
                dialogAlpha: dialogBg ? dialogBg.a : 0,
                titleContrast: measureContrast(title, fallbackBg).ratio,
                cardTitleContrast: measureContrast(cardTitle, fallbackBg).ratio,
                configureContrast: measureContrast(configureBtn, fallbackBg).ratio,
                saveContrast: measureContrast(saveBtn, fallbackBg).ratio,
                cancelContrast: measureContrast(cancelBtn, fallbackBg).ratio,
                activeThemeContrast: measureContrast(activeThemeBtn, fallbackBg).ratio,
                closeIconContrast: measureContrast(closeBtn, fallbackBg).ratio,
                saveHitOnSettings: Boolean(saveHit.ok && (saveHit.topHitClass.includes('kit-settings-host') || saveHit.topHitInsideEl || saveHit.shadowHitInsideEl)),
                cancelHitOnSettings: Boolean(cancelHit.ok && (cancelHit.topHitClass.includes('kit-settings-host') || cancelHit.topHitInsideEl || cancelHit.shadowHitInsideEl)),
                cfgHitOnSettings: Boolean(cfgHit.ok && (cfgHit.topHitClass.includes('kit-settings-host') || cfgHit.topHitInsideEl || cfgHit.shadowHitInsideEl)),
                behindBlockedByModal: Boolean(behindHit && behindHit !== canvas && (behindHit === host || behindHit.closest?.('.kit-settings-host'))),
                hostFontsPresent: Boolean(document.head.querySelector('style[data-kit-host-fonts]')),
              };
            `
            ),
            scenario.fallbackBg
          );

          assert.equal(settingsAudit.hostTheme, scenario.expectedTheme, `${scenario.name}: Settings host data-theme`);
          assert.equal(settingsAudit.dialogAlpha, 1, `${scenario.name}: Settings dialog must be strictly opaque`);
          assert.ok(settingsAudit.titleContrast >= 4.5, `${scenario.name}: Settings title contrast ${settingsAudit.titleContrast.toFixed(2)}:1 < 4.5`);
          assert.ok(settingsAudit.cardTitleContrast >= 4.5, `${scenario.name}: Settings card title contrast ${settingsAudit.cardTitleContrast.toFixed(2)}:1 < 4.5`);
          assert.ok(settingsAudit.configureContrast >= 4.5, `${scenario.name}: Configure App AI button contrast ${settingsAudit.configureContrast.toFixed(2)}:1 < 4.5`);
          assert.ok(settingsAudit.saveContrast >= 4.5, `${scenario.name}: Settings Save button contrast ${settingsAudit.saveContrast.toFixed(2)}:1 < 4.5`);
          assert.ok(settingsAudit.cancelContrast >= 4.5, `${scenario.name}: Settings Cancel button contrast ${settingsAudit.cancelContrast.toFixed(2)}:1 < 4.5`);
          assert.ok(settingsAudit.activeThemeContrast >= 4.5, `${scenario.name}: Settings active theme button contrast ${settingsAudit.activeThemeContrast.toFixed(2)}:1 < 4.5`);
          assert.ok(settingsAudit.closeIconContrast >= 3.0, `${scenario.name}: Settings close icon contrast ${settingsAudit.closeIconContrast.toFixed(2)}:1 < 3.0`);
          assert.equal(settingsAudit.saveHitOnSettings, true, `${scenario.name}: elementFromPoint must hit Settings Save button unoccluded`);
          assert.equal(settingsAudit.cancelHitOnSettings, true, `${scenario.name}: elementFromPoint must hit Settings Cancel button unoccluded`);
          assert.equal(settingsAudit.cfgHitOnSettings, true, `${scenario.name}: elementFromPoint must hit Configure App AI button unoccluded`);
          assert.equal(settingsAudit.behindBlockedByModal, true, `${scenario.name}: open Settings modal must intercept clicks over underlying canvas`);
          if (scenario.name === 'Dark-on-Light-host') {
            assert.equal(settingsAudit.hostFontsPresent, false, 'Dark-on-Light-host must strip style[data-kit-host-fonts]');
          }

          await appFrame.evaluate(() => {
            document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('button[data-kit-settings-action="save"]')?.click();
          });
          await appFrame.waitForFunction(
            () => !document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog[open]')
          );

          // 2. New Canvas Drawer audit (#canvas-drawer in new mode)
          await frame.locator('#new-canvas-btn').click();
          await frame.locator('#canvas-new-btn').waitFor({ state: 'visible' });
          const newDrawerAudit = await appFrame.evaluate(
            new Function(
              'fallbackBg',
              `
              ${helperFnsSource}
              const drawer = document.getElementById('canvas-drawer');
              const drawerBg = drawer ? parseRgba(getComputedStyle(drawer).backgroundColor) : null;
              const title = drawer?.querySelector('.drawer-title-wrap span');
              const preset = drawer?.querySelector('.canvas-preset-btn');
              const widthInput = document.getElementById('canvas-width-input');
              const bgWhite = document.getElementById('canvas-bg-white');
              const newBtn = document.getElementById('canvas-new-btn');
              const closeBtn = document.getElementById('canvas-drawer-close');
              return {
                drawerAlpha: drawerBg ? drawerBg.a : 0,
                titleContrast: measureContrast(title, fallbackBg).ratio,
                presetContrast: measureContrast(preset, fallbackBg).ratio,
                inputContrast: measureContrast(widthInput, fallbackBg).ratio,
                bgBtnContrast: measureContrast(bgWhite, fallbackBg).ratio,
                primaryBtnContrast: measureContrast(newBtn, fallbackBg).ratio,
                closeIconContrast: measureContrast(closeBtn, fallbackBg).ratio,
                newBtnHit: hitTestCenter(newBtn, document).topHitInsideEl,
                widthInputHit: hitTestCenter(widthInput, document).topHitInsideEl,
                closeBtnHit: hitTestCenter(closeBtn, document).topHitInsideEl,
              };
            `
            ),
            scenario.fallbackBg
          );
          assert.equal(newDrawerAudit.drawerAlpha, 1, `${scenario.name}: New Canvas drawer must be strictly opaque`);
          assert.ok(newDrawerAudit.titleContrast >= 4.5, `${scenario.name}: New Canvas title contrast ${newDrawerAudit.titleContrast.toFixed(2)}:1 < 4.5`);
          assert.ok(newDrawerAudit.presetContrast >= 4.5, `${scenario.name}: New Canvas preset contrast ${newDrawerAudit.presetContrast.toFixed(2)}:1 < 4.5`);
          assert.ok(newDrawerAudit.inputContrast >= 4.5, `${scenario.name}: New Canvas input contrast ${newDrawerAudit.inputContrast.toFixed(2)}:1 < 4.5`);
          assert.ok(newDrawerAudit.bgBtnContrast >= 4.5, `${scenario.name}: New Canvas bg pill contrast ${newDrawerAudit.bgBtnContrast.toFixed(2)}:1 < 4.5`);
          assert.ok(newDrawerAudit.primaryBtnContrast >= 4.5, `${scenario.name}: New Canvas primary button contrast ${newDrawerAudit.primaryBtnContrast.toFixed(2)}:1 < 4.5`);
          assert.ok(newDrawerAudit.closeIconContrast >= 3.0, `${scenario.name}: New Canvas close icon contrast ${newDrawerAudit.closeIconContrast.toFixed(2)}:1 < 3.0`);
          assert.equal(newDrawerAudit.newBtnHit, true, `${scenario.name}: elementFromPoint must hit #canvas-new-btn unoccluded`);
          assert.equal(newDrawerAudit.widthInputHit, true, `${scenario.name}: elementFromPoint must hit #canvas-width-input unoccluded`);
          assert.equal(newDrawerAudit.closeBtnHit, true, `${scenario.name}: elementFromPoint must hit #canvas-drawer-close unoccluded`);
          await frame.locator('#canvas-drawer-close').click();
          await frame.locator('#canvas-drawer').waitFor({ state: 'hidden' });

          // 3. Resize Canvas Drawer audit (#canvas-drawer in resize mode)
          await frame.locator('#tool-resize-canvas').click();
          await frame.locator('#canvas-resize-btn').waitFor({ state: 'visible' });
          const resizeDrawerAudit = await appFrame.evaluate(
            new Function(
              'fallbackBg',
              `
              ${helperFnsSource}
              const drawer = document.getElementById('canvas-drawer');
              const drawerBg = drawer ? parseRgba(getComputedStyle(drawer).backgroundColor) : null;
              const resizeBtn = document.getElementById('canvas-resize-btn');
              const flattenBtn = document.getElementById('canvas-flatten-btn');
              const clearBtn = document.getElementById('canvas-clear-layer-btn');
              const closeBtn = document.getElementById('canvas-drawer-close');
              return {
                drawerAlpha: drawerBg ? drawerBg.a : 0,
                resizeContrast: measureContrast(resizeBtn, fallbackBg).ratio,
                flattenContrast: measureContrast(flattenBtn, fallbackBg).ratio,
                clearContrast: measureContrast(clearBtn, fallbackBg).ratio,
                closeIconContrast: measureContrast(closeBtn, fallbackBg).ratio,
                resizeBtnHit: hitTestCenter(resizeBtn, document).topHitInsideEl,
                flattenBtnHit: hitTestCenter(flattenBtn, document).topHitInsideEl,
                clearBtnHit: hitTestCenter(clearBtn, document).topHitInsideEl,
              };
            `
            ),
            scenario.fallbackBg
          );
          assert.equal(resizeDrawerAudit.drawerAlpha, 1, `${scenario.name}: Resize Canvas drawer must be strictly opaque`);
          assert.ok(resizeDrawerAudit.resizeContrast >= 4.5, `${scenario.name}: Resize primary btn contrast ${resizeDrawerAudit.resizeContrast.toFixed(2)}:1 < 4.5`);
          assert.ok(resizeDrawerAudit.flattenContrast >= 4.5, `${scenario.name}: Flatten btn contrast ${resizeDrawerAudit.flattenContrast.toFixed(2)}:1 < 4.5`);
          assert.ok(resizeDrawerAudit.clearContrast >= 4.5, `${scenario.name}: Clear Layer btn contrast ${resizeDrawerAudit.clearContrast.toFixed(2)}:1 < 4.5`);
          assert.ok(resizeDrawerAudit.closeIconContrast >= 3.0, `${scenario.name}: Resize close icon contrast ${resizeDrawerAudit.closeIconContrast.toFixed(2)}:1 < 3.0`);
          assert.equal(resizeDrawerAudit.resizeBtnHit, true, `${scenario.name}: elementFromPoint must hit #canvas-resize-btn`);
          assert.equal(resizeDrawerAudit.flattenBtnHit, true, `${scenario.name}: elementFromPoint must hit #canvas-flatten-btn`);
          assert.equal(resizeDrawerAudit.clearBtnHit, true, `${scenario.name}: elementFromPoint must hit #canvas-clear-layer-btn`);
          await frame.locator('#canvas-drawer-close').click();
          await frame.locator('#canvas-drawer').waitFor({ state: 'hidden' });

          // 4. File Picker Dialog audit (Save mode — tests primary Save, Cancel, filename input, scope pill, Shadow-DOM opacity & occlusion)
          await frame.locator('#save-psd-btn').click();
          await appFrame.waitForFunction(() => {
            const sr = document.querySelector('.kit-file-picker-host')?.shadowRoot;
            const d = sr?.querySelector('dialog');
            const saveBtn = sr?.querySelector('[data-kit-file-picker-confirm="true"]');
            return Boolean(d && d.open && sr?.textContent?.includes('sketch.png') && saveBtn && !saveBtn.disabled);
          });
          // Allow 140ms button enabled-state CSS transition to settle before sampling computed contrast
          await page.waitForTimeout(220);
          const filePickerAudit = await appFrame.evaluate(
            new Function(
              'fallbackBg',
              `
              ${helperFnsSource}
              const host = document.querySelector('.kit-file-picker-host');
              const sr = host?.shadowRoot;
              const dialog = sr?.querySelector('dialog[open]');
              const dialogBg = dialog ? parseRgba(getComputedStyle(dialog).backgroundColor) : null;
              const title = sr?.querySelector('.kit-file-picker-title') || sr?.querySelector('h2');
              const scopeBadge = sr?.querySelector('[data-kit-file-picker-scope]');
              const entryBtn = Array.from(sr?.querySelectorAll('button') || []).find((b) => b.textContent?.includes('sketch.png'));
              const cancelBtn = sr?.querySelector('[data-kit-file-picker-cancel="true"]');
              const saveBtn = sr?.querySelector('[data-kit-file-picker-confirm="true"]');
              const closeBtn = sr?.querySelector('button[aria-label*="Close"]');
              const saveStyle = saveBtn ? getComputedStyle(saveBtn) : null;
              const cancelHit = hitTestCenter(cancelBtn, sr);
              const saveHit = hitTestCenter(saveBtn, sr);
              return {
                hostTheme: host?.getAttribute('data-theme'),
                dialogAlpha: dialogBg ? dialogBg.a : 0,
                titleContrast: measureContrast(title, fallbackBg).ratio,
                scopeContrast: measureContrast(scopeBadge, fallbackBg).ratio,
                entryContrast: measureContrast(entryBtn, fallbackBg).ratio,
                cancelContrast: measureContrast(cancelBtn, fallbackBg).ratio,
                saveContrast: measureContrast(saveBtn, fallbackBg).ratio,
                saveDebug: saveStyle ? { color: saveStyle.color, bg: saveStyle.backgroundColor, opacity: saveStyle.opacity, disabled: saveBtn.disabled, text: saveBtn.textContent } : null,
                closeIconContrast: measureContrast(closeBtn, fallbackBg).ratio,
                cancelHitOk: Boolean(cancelHit.ok && cancelHit.topHitClass.includes('kit-file-picker-host') && cancelHit.shadowHitInsideEl),
                saveHitOk: Boolean(saveHit.ok && saveHit.topHitClass.includes('kit-file-picker-host') && saveHit.shadowHitInsideEl),
              };
            `
            ),
            scenario.fallbackBg
          );
          assert.equal(filePickerAudit.hostTheme, scenario.expectedTheme, `${scenario.name}: File Picker host data-theme`);
          assert.equal(filePickerAudit.dialogAlpha, 1, `${scenario.name}: File Picker dialog must be strictly opaque`);
          assert.ok(filePickerAudit.titleContrast >= 4.5, `${scenario.name}: File Picker title contrast ${filePickerAudit.titleContrast.toFixed(2)}:1 < 4.5`);
          assert.ok(filePickerAudit.scopeContrast >= 4.5, `${scenario.name}: File Picker scope contrast ${filePickerAudit.scopeContrast.toFixed(2)}:1 < 4.5`);
          assert.ok(filePickerAudit.entryContrast >= 4.5, `${scenario.name}: File Picker file row contrast ${filePickerAudit.entryContrast.toFixed(2)}:1 < 4.5`);
          assert.ok(filePickerAudit.cancelContrast >= 4.5, `${scenario.name}: File Picker Cancel contrast ${filePickerAudit.cancelContrast.toFixed(2)}:1 < 4.5`);
          assert.ok(filePickerAudit.saveContrast >= 4.5, `${scenario.name}: File Picker Save contrast ${filePickerAudit.saveContrast.toFixed(2)}:1 < 4.5 (${JSON.stringify(filePickerAudit.saveDebug)})`);
          assert.ok(filePickerAudit.closeIconContrast >= 3.0, `${scenario.name}: File Picker close icon contrast ${filePickerAudit.closeIconContrast.toFixed(2)}:1 < 3.0`);
          assert.equal(filePickerAudit.cancelHitOk, true, `${scenario.name}: elementFromPoint must hit File Picker Cancel inside Shadow DOM`);
          assert.equal(filePickerAudit.saveHitOk, true, `${scenario.name}: elementFromPoint must hit File Picker Save inside Shadow DOM`);

          await appFrame.evaluate(() => {
            const sr = document.querySelector('.kit-file-picker-host')?.shadowRoot;
            Array.from(sr?.querySelectorAll('button') || []).find((b) => b.textContent?.trim() === 'Cancel')?.click();
          });
          await appFrame.waitForFunction(
            () => !document.querySelector('.kit-file-picker-host')?.shadowRoot?.querySelector('dialog[open]')
          );

          // 4b. Open File Picker dialog occlusion & opacity check
          await frame.locator('#open-file-btn').click();
          await appFrame.waitForFunction(() => {
            const sr = document.querySelector('.kit-file-picker-host')?.shadowRoot;
            const d = sr?.querySelector('dialog');
            return Boolean(d && d.open && sr?.textContent?.includes('sketch.png'));
          });
          const openPickerAudit = await appFrame.evaluate(
            new Function(
              'fallbackBg',
              `
              ${helperFnsSource}
              const host = document.querySelector('.kit-file-picker-host');
              const sr = host?.shadowRoot;
              const dialog = sr?.querySelector('dialog[open]');
              const dialogBg = dialog ? parseRgba(getComputedStyle(dialog).backgroundColor) : null;
              const cancelBtn = sr?.querySelector('[data-kit-file-picker-cancel="true"]');
              const cancelHit = hitTestCenter(cancelBtn, sr);
              return {
                hostTheme: host?.getAttribute('data-theme'),
                dialogAlpha: dialogBg ? dialogBg.a : 0,
                cancelContrast: measureContrast(cancelBtn, fallbackBg).ratio,
                cancelHitOk: Boolean(cancelHit.ok && cancelHit.topHitClass.includes('kit-file-picker-host') && cancelHit.shadowHitInsideEl),
              };
            `
            ),
            scenario.fallbackBg
          );
          assert.equal(openPickerAudit.hostTheme, scenario.expectedTheme, `${scenario.name}: Open File Picker data-theme`);
          assert.equal(openPickerAudit.dialogAlpha, 1, `${scenario.name}: Open File Picker must be strictly opaque`);
          assert.ok(openPickerAudit.cancelContrast >= 4.5, `${scenario.name}: Open File Picker Cancel contrast < 4.5`);
          assert.equal(openPickerAudit.cancelHitOk, true, `${scenario.name}: elementFromPoint must hit Open File Picker Cancel`);
          await page.keyboard.press('Escape');
          await appFrame.waitForFunction(
            () => !document.querySelector('.kit-file-picker-host')?.shadowRoot?.querySelector('dialog[open]')
          );

          // 5. Wave 8 AiRefineBar (faithfulness, Cancel, Accept/Reject preview bar contrast + elementFromPoint occlusion)
          await frame.locator('#ai-refine-toggle-btn').click();
          await frame.locator('#ai-refine-bar').waitFor({ state: 'visible' });
          await frame.locator('#ai-refine-faithfulness').selectOption('creative');
          await frame.locator('#ai-refine-prompt').fill('__slow_cancel__');
          await frame.locator('#btn-ai-refine-generate').click();
          await frame.locator('#btn-ai-refine-cancel').waitFor({ state: 'visible' });

          const cancelAudit = await appFrame.evaluate(
            new Function(
              'fallbackBg',
              `
              ${helperFnsSource}
              const cancelBtn = document.getElementById('btn-ai-refine-cancel');
              const faithSel = document.getElementById('ai-refine-faithfulness');
              return {
                cancelContrast: measureContrast(cancelBtn, fallbackBg).ratio,
                faithContrast: measureContrast(faithSel, fallbackBg).ratio,
                cancelHitOk: hitTestCenter(cancelBtn, document).topHitInsideEl,
              };
            `
            ),
            scenario.fallbackBg
          );
          assert.ok(cancelAudit.cancelContrast >= 4.5, `${scenario.name}: AiRefine Cancel contrast ${cancelAudit.cancelContrast.toFixed(2)}:1 < 4.5`);
          assert.ok(cancelAudit.faithContrast >= 4.5, `${scenario.name}: AiRefine faithfulness contrast ${cancelAudit.faithContrast.toFixed(2)}:1 < 4.5`);
          assert.equal(cancelAudit.cancelHitOk, true, `${scenario.name}: elementFromPoint must hit #btn-ai-refine-cancel unoccluded`);

          await frame.locator('#btn-ai-refine-cancel').click();
          await frame.locator('#btn-ai-refine-cancel').waitFor({ state: 'hidden' });

          // Trigger completed refine -> inline Accept/Reject preview bar
          await frame.locator('#ai-refine-faithfulness').selectOption('strict');
          await frame.locator('#ai-refine-prompt').fill('Crisp cel shading');
          await frame.locator('#btn-ai-refine-generate').click();
          await frame.locator('#ai-refine-preview-bar').waitFor({ state: 'visible' });

          // Park mouse away from Refine button so its hover tooltip dismisses cleanly before hit-testing Accept/Reject
          await page.mouse.move(10, 400);
          await page.waitForTimeout(80);

          const previewAudit = await appFrame.evaluate(
            new Function(
              'fallbackBg',
              `
              ${helperFnsSource}
              const label = document.getElementById('ai-refine-preview-label');
              const acceptBtn = document.getElementById('btn-ai-refine-accept');
              const rejectBtn = document.getElementById('btn-ai-refine-reject');
              return {
                labelContrast: measureContrast(label, fallbackBg).ratio,
                acceptContrast: measureContrast(acceptBtn, fallbackBg).ratio,
                rejectContrast: measureContrast(rejectBtn, fallbackBg).ratio,
                acceptHitOk: hitTestCenter(acceptBtn, document).topHitInsideEl,
                rejectHitOk: hitTestCenter(rejectBtn, document).topHitInsideEl,
              };
            `
            ),
            scenario.fallbackBg
          );
          assert.ok(previewAudit.labelContrast >= 4.5, `${scenario.name}: Preview label contrast ${previewAudit.labelContrast.toFixed(2)}:1 < 4.5`);
          assert.ok(previewAudit.acceptContrast >= 4.5, `${scenario.name}: Preview Accept contrast ${previewAudit.acceptContrast.toFixed(2)}:1 < 4.5`);
          assert.ok(previewAudit.rejectContrast >= 4.5, `${scenario.name}: Preview Reject contrast ${previewAudit.rejectContrast.toFixed(2)}:1 < 4.5`);
          assert.equal(previewAudit.acceptHitOk, true, `${scenario.name}: elementFromPoint must hit #btn-ai-refine-accept unoccluded`);
          assert.equal(previewAudit.rejectHitOk, true, `${scenario.name}: elementFromPoint must hit #btn-ai-refine-reject unoccluded`);
          await frame.locator('#btn-ai-refine-reject').click();
          await frame.locator('#ai-refine-preview-bar').waitFor({ state: 'hidden' });

          // 6. Three stacked error toasts above Zone 4 #agent-dock + bidirectional elementFromPoint occlusion guard
          for (let i = 1; i <= 3; i++) {
            await page.evaluate((msg) => {
              document.getElementById('app-frame').contentWindow.postMessage(
                {
                  jsonrpc: '2.0',
                  method: 'ui/notifications/tool-result',
                  params: { isError: true, content: [{ type: 'text', text: msg }] },
                },
                '*'
              );
            }, `${scenario.name} error ${i}: Action failed. Open Configure App AI in Settings (⌘,) and try again.`);
          }
          await appFrame.waitForFunction(
            () => (document.querySelector('.kit-toast-host')?.shadowRoot?.querySelectorAll('.kit-toast-danger')?.length ?? 0) === 3,
            undefined,
            { timeout: 5000 }
          );

          const toastOcclusionAudit = await appFrame.evaluate(
            new Function(
              'fallbackBg',
              `
              ${helperFnsSource}
              const host = document.querySelector('.kit-toast-host');
              const sr = host?.shadowRoot;
              const cards = Array.from(sr?.querySelectorAll('.kit-toast-danger') || []);
              const dock = document.getElementById('agent-dock');
              const dockRect = dock.getBoundingClientRect();
              const attachBtn = document.getElementById('dock-attach-btn');
              const sendBtn = document.getElementById('dock-send-btn');
              const inputEl = document.getElementById('agent-dock-input');
              const cardStats = cards.map((card) => {
                const bg = parseRgba(getComputedStyle(card).backgroundColor);
                const dismissBtn = card.querySelector('.kit-toast-dismiss');
                const dismissHit = hitTestCenter(dismissBtn, sr);
                return {
                  bottom: card.getBoundingClientRect().bottom,
                  bgAlpha: bg ? bg.a : 0,
                  textContrast: measureContrast(card, fallbackBg).ratio,
                  dismissContrast: measureContrast(dismissBtn, fallbackBg).ratio,
                  dismissHitOk: Boolean(dismissHit.ok && dismissHit.topHitClass.includes('kit-toast-host') && dismissHit.shadowHitInsideEl),
                };
              });
              return {
                hostTheme: host?.getAttribute('data-theme'),
                count: cards.length,
                dockTop: dockRect.top,
                maxToastBottom: Math.max(...cardStats.map((s) => s.bottom)),
                minAlpha: Math.min(...cardStats.map((s) => s.bgAlpha)),
                minTextContrast: Math.min(...cardStats.map((s) => s.textContrast)),
                minDismissContrast: Math.min(...cardStats.map((s) => s.dismissContrast)),
                allDismissHitsOk: cardStats.every((s) => s.dismissHitOk),
                dockAttachHitOk: hitTestCenter(attachBtn, document).topHitInsideEl,
                dockSendHitOk: hitTestCenter(sendBtn, document).topHitInsideEl,
                dockInputHitOk: hitTestCenter(inputEl, document).topHitInsideEl,
              };
            `
            ),
            scenario.fallbackBg
          );

          assert.equal(toastOcclusionAudit.hostTheme, scenario.expectedTheme, `${scenario.name}: Toast host data-theme`);
          assert.equal(toastOcclusionAudit.count, 3);
          assert.equal(toastOcclusionAudit.minAlpha, 1, `${scenario.name}: Error toasts must be strictly opaque`);
          assert.ok(toastOcclusionAudit.minTextContrast >= 4.5, `${scenario.name}: Toast text contrast ${toastOcclusionAudit.minTextContrast.toFixed(2)}:1 < 4.5`);
          assert.ok(toastOcclusionAudit.minDismissContrast >= 3.0, `${scenario.name}: Toast dismiss icon contrast ${toastOcclusionAudit.minDismissContrast.toFixed(2)}:1 < 3.0`);
          assert.ok(
            toastOcclusionAudit.maxToastBottom <= toastOcclusionAudit.dockTop + 1,
            `${scenario.name}: Stacked toasts overlapped #agent-dock (${toastOcclusionAudit.maxToastBottom} > ${toastOcclusionAudit.dockTop})`
          );
          assert.equal(toastOcclusionAudit.allDismissHitsOk, true, `${scenario.name}: elementFromPoint must hit every stacked toast dismiss button`);
          assert.equal(toastOcclusionAudit.dockAttachHitOk, true, `${scenario.name}: elementFromPoint must hit Zone 4 #dock-attach-btn unoccluded by toasts`);
          assert.equal(toastOcclusionAudit.dockSendHitOk, true, `${scenario.name}: elementFromPoint must hit Zone 4 #dock-send-btn unoccluded by toasts`);
          assert.equal(toastOcclusionAudit.dockInputHitOk, true, `${scenario.name}: elementFromPoint must hit Zone 4 #agent-dock-input unoccluded by toasts`);
          assert.deepEqual(consoleErrors, [], `${scenario.name}: unexpected console/page errors: ${consoleErrors.join('; ')}`);

          summaryLines.push(
            `${scenario.name}: Settings(Save=${settingsAudit.saveContrast.toFixed(1)}:1,Cancel=${settingsAudit.cancelContrast.toFixed(1)}:1,a=${settingsAudit.dialogAlpha}) NewDrawer(Btn=${newDrawerAudit.primaryBtnContrast.toFixed(1)}:1) ResizeDrawer(Btn=${resizeDrawerAudit.resizeContrast.toFixed(1)}:1) FilePicker(Save=${filePickerAudit.saveContrast.toFixed(1)}:1,a=${filePickerAudit.dialogAlpha}) AiRefine(Cancel=${cancelAudit.cancelContrast.toFixed(1)}:1,Accept=${previewAudit.acceptContrast.toFixed(1)}:1) Toasts(3x=${toastOcclusionAudit.minTextContrast.toFixed(1)}:1,bottom=${Math.round(toastOcclusionAudit.maxToastBottom)}<=dock=${Math.round(toastOcclusionAudit.dockTop)},hitTest=PASS)`
          );
        } finally {
          await hostServer.close();
        }
      }

      console.log(`[TB-0145 Interactive QA Matrix]\n  ${summaryLines.join('\n  ')}`);
    } finally {
      await browser.close();
    }
  });

  test('T-0337: Spacebar inserts spaces across Text tool, Layer rename, and Agent Dock without breaking canvas pan', async (t) => {
    const requireBrowser = process.env.REQUIRE_BROWSER === '1';
    const detected = await detectHeadlessBrowser();
    if (detected.kind !== 'playwright' || !detected.executablePath) {
      if (requireBrowser) {
        assert.fail('REQUIRE_BROWSER=1 is set, but Playwright or Chromium executable is unavailable.');
      }
      t.skip('Playwright Chromium executable not found in this environment');
      return;
    }

    const hostServer = await startMockHostServer({ configured: true, theme: 'light' });
    const pw = await import(detected.packageName || 'playwright-core');
    const browser = await pw.chromium.launch({
      headless: true,
      executablePath: detected.executablePath,
    });

    try {
      const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
      const page = await context.newPage();
      const consoleErrors = [];
      page.on('pageerror', (err) => consoleErrors.push(err.message));

      await page.goto(hostServer.url, { waitUntil: 'networkidle' });
      const appFrame = page.frame({ url: /\/app\.html$/ });
      assert.ok(appFrame, 'Paint Studio iframe must mount');
      await appFrame.waitForSelector('#canvas-viewport-container canvas', { timeout: 10000 });

      // 1. Text tool: type multi-word text with spaces and verify it renders onto the canvas with a space gap
      await appFrame.click('button[data-tool="text"]');
      const overlayBox = await appFrame.locator('#canvas-viewport-container canvas').last().boundingBox();
      assert.ok(overlayBox, 'Overlay canvas bounding box must be available');
      await page.mouse.click(overlayBox.x + 120, overlayBox.y + 120);

      await appFrame.waitForFunction(
        () =>
          Boolean(document.getElementById('engine-floating-text-host')?.shadowRoot?.getElementById('engine-text-input')) &&
          document.activeElement?.id === 'engine-floating-text-host',
        undefined,
        { timeout: 5000 }
      );

      await page.keyboard.type('Hi   There', { delay: 15 });

      const textInputState = await appFrame.evaluate(() => {
        const host = document.getElementById('engine-floating-text-host');
        const input = host?.shadowRoot?.getElementById('engine-text-input');
        const overlay = document.querySelector('#canvas-viewport-container canvas:last-of-type');
        return {
          value: input?.value ?? null,
          overlayCursor: overlay?.style?.cursor ?? '',
        };
      });
      assert.equal(textInputState.value, 'Hi   There', 'Text tool input must accept spaces normally');
      assert.notEqual(textInputState.overlayCursor, 'grab', 'Pressing Space in Text tool must not activate canvas pan');

      await page.keyboard.press('Enter');
      await appFrame.waitForFunction(
        () => !document.getElementById('engine-floating-text-host'),
        undefined,
        { timeout: 5000 }
      );

      // Verify rendered pixels on main canvas contain two ink clusters separated by a blank space gap
      const gapCheck = await appFrame.evaluate(() => {
        const mainCanvas = document.querySelector('#canvas-viewport-container canvas');
        const ctx = mainCanvas.getContext('2d');
        const { width, height } = mainCanvas;
        const img = ctx.getImageData(0, 0, width, height).data;
        const inkColumns = new Uint8Array(width);
        for (let x = 0; x < width; x++) {
          for (let y = 0; y < height; y++) {
            const idx = (y * width + x) * 4;
            if (img[idx] < 245 || img[idx + 1] < 245 || img[idx + 2] < 245) {
              inkColumns[x] = 1;
              break;
            }
          }
        }
        let firstInk = -1;
        let lastInk = -1;
        for (let x = 0; x < width; x++) {
          if (inkColumns[x]) {
            if (firstInk === -1) firstInk = x;
            lastInk = x;
          }
        }
        let maxBlankRun = 0;
        let currentBlankRun = 0;
        for (let x = firstInk; x <= lastInk; x++) {
          if (!inkColumns[x]) {
            currentBlankRun += 1;
            if (currentBlankRun > maxBlankRun) maxBlankRun = currentBlankRun;
          } else {
            currentBlankRun = 0;
          }
        }
        return { firstInk, lastInk, maxBlankRun };
      });
      assert.ok(gapCheck.firstInk >= 0 && gapCheck.lastInk > gapCheck.firstInk, 'Multi-word text must render on canvas');
      assert.ok(gapCheck.maxBlankRun >= 8, `Rendered text must preserve visible space gap between words (got ${gapCheck.maxBlankRun}px)`);

      // 2. Layers panel: double-click both active and inactive layer names, rename with spaces
      await appFrame.click('#layers-toggle-btn');
      await appFrame.waitForSelector('#btn-add-layer', { timeout: 5000 });
      await appFrame.click('#btn-add-layer');
      await appFrame.waitForFunction(
        () => document.querySelectorAll('#layers-stack-list .layer-item').length === 2,
        undefined,
        { timeout: 5000 }
      );

      // Double-click active (top) layer name
      await appFrame.locator('#layers-stack-list .layer-item.active .layer-name').dblclick();
      await appFrame.waitForSelector('.layer-rename-input', { timeout: 5000 });
      await page.keyboard.type('Top Sketch Layer', { delay: 10 });
      await page.keyboard.press('Enter');
      await appFrame.waitForFunction(
        () => Array.from(document.querySelectorAll('.layer-name')).some((el) => el.textContent === 'Top Sketch Layer'),
        undefined,
        { timeout: 5000 }
      );

      // Double-click inactive (bottom) layer name — must not tear down row before 2nd click
      await appFrame.locator('#layers-stack-list .layer-item:not(.active) .layer-name').dblclick();
      await appFrame.waitForSelector('.layer-rename-input', { timeout: 5000 });
      await page.keyboard.type('Base Canvas Layer', { delay: 10 });
      await page.keyboard.press('Enter');
      await appFrame.waitForFunction(
        () => Array.from(document.querySelectorAll('.layer-name')).some((el) => el.textContent === 'Base Canvas Layer'),
        undefined,
        { timeout: 5000 }
      );

      // Close layers drawer
      await appFrame.click('#btn-close-layers');

      // 3. Agent Dock input: typing spaces inserts spaces cleanly
      const dockInput = appFrame.locator('#agent-dock-input');
      await dockInput.click();
      await page.keyboard.type('Make the sky warmer', { delay: 10 });
      assert.equal(await dockInput.inputValue(), 'Make the sky warmer', 'Agent Dock input must accept spaces');

      // 4. Blur input and hold Space: canvas pan activates and restores on release
      await appFrame.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
      });
      await appFrame.click('button[data-tool="brush"]');
      await page.keyboard.down('Space');
      const panActiveCursor = await appFrame.evaluate(() => {
        const container = document.getElementById('canvas-viewport-container');
        const overlay = container?.querySelector('canvas:last-of-type');
        return { containerCursor: container?.style.cursor ?? '', overlayCursor: overlay?.style.cursor ?? '' };
      });
      assert.equal(panActiveCursor.containerCursor, 'grab', 'Holding Space unfocused must activate pan cursor on container');
      assert.equal(panActiveCursor.overlayCursor, 'grab', 'Holding Space unfocused must activate pan cursor on overlay');

      await page.keyboard.up('Space');
      const panReleasedCursor = await appFrame.evaluate(() => {
        const container = document.getElementById('canvas-viewport-container');
        const overlay = container?.querySelector('canvas:last-of-type');
        return { containerCursor: container?.style.cursor ?? '', overlayCursor: overlay?.style.cursor ?? '' };
      });
      assert.equal(panReleasedCursor.containerCursor, 'default', 'Releasing Space must restore container cursor');
      assert.notEqual(panReleasedCursor.overlayCursor, 'grab', 'Releasing Space must restore tool cursor on overlay');

      assert.deepEqual(consoleErrors, [], `Unexpected page errors: ${consoleErrors.join('; ')}`);
    } finally {
      if (browser) await browser.close();
      await hostServer.close();
    }
  });

  test('T-0386: Folder Switcher Browse... switches workspace via server state and surfaces validation errors', async (t) => {
    const requireBrowser = process.env.REQUIRE_BROWSER === '1';
    const detected = await detectHeadlessBrowser();
    if (detected.kind !== 'playwright' || !detected.executablePath) {
      if (requireBrowser) {
        assert.fail('REQUIRE_BROWSER=1 is set, but Playwright or Chromium executable is unavailable.');
      }
      t.skip('Playwright Chromium executable not found in this environment');
      return;
    }

    const hostServer = await startMockHostServer({
      configured: true,
      theme: 'light',
      workspace: '',
      worktreesByPath: {
        '/Users/smoke-user/art-project': {
          kind: 'linked',
          repo: 'art-project',
          branch: 'feat/brush',
        },
      },
      rejectWorkspaces: ['/Users/smoke-user/blocked-folder'],
      listFilesDirs: {
        '/Users/smoke-user': {
          currentDir: '/Users/smoke-user',
          parentDir: null,
          entries: [
            { name: 'art-project', path: '/Users/smoke-user/art-project', kind: 'dir', ext: '', size: 0, modifiedTime: 0 },
            { name: 'blocked-folder', path: '/Users/smoke-user/blocked-folder', kind: 'dir', ext: '', size: 0, modifiedTime: 0 },
          ],
        },
        '/Users/smoke-user/art-project': {
          currentDir: '/Users/smoke-user/art-project',
          parentDir: '/Users/smoke-user',
          entries: [],
        },
        '/Users/smoke-user/blocked-folder': {
          currentDir: '/Users/smoke-user/blocked-folder',
          parentDir: '/Users/smoke-user',
          entries: [],
        },
      },
    });
    const pw = await import(detected.packageName || 'playwright-core');
    const browser = await pw.chromium.launch({
      headless: true,
      executablePath: detected.executablePath,
    });

    try {
      const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
      const page = await context.newPage();
      const consoleErrors = [];
      page.on('pageerror', (err) => consoleErrors.push(err.message));

      await page.goto(hostServer.url, { waitUntil: 'networkidle' });
      const appFrame = page.frame({ url: /\/app\.html$/ });
      assert.ok(appFrame, 'Paint Studio iframe must mount');
      await appFrame.waitForSelector('.kit-folder-pill', { timeout: 10000 });

      // 1. Open Folder Switcher -> click Browse... -> navigate to /Users/smoke-user/art-project -> confirm
      await appFrame.locator('.kit-folder-pill').click();
      await appFrame.locator('.kit-folder-browse-btn').click();
      await appFrame.locator('dialog[open] .kit-file-picker-item[data-path="/Users/smoke-user/art-project"]').click();
      await appFrame.locator('dialog[open] [data-kit-file-picker-confirm="true"]').click();

      // Verify workspace actually switched via paint_studio_get_state and persisted to recent folders
      await page.waitForFunction(
        () => (window.__recordedGetStateCalls || []).includes('/Users/smoke-user/art-project'),
        undefined,
        { timeout: 5000 }
      );
      await page.waitForFunction(
        () => (window.__recordedSavePrefsCalls || []).some((c) => c.addRecentFolder === '/Users/smoke-user/art-project'),
        undefined,
        { timeout: 5000 }
      );

      const pillAfterSwitch = await appFrame.evaluate(() => {
        const pill = document.querySelector('.kit-folder-pill');
        return {
          text: pill?.textContent?.trim() || '',
          folderPath: pill?.getAttribute('data-folder-path') || '',
        };
      });
      assert.equal(pillAfterSwitch.folderPath, '/Users/smoke-user/art-project');
      assert.equal(pillAfterSwitch.text, 'art-project · feat/brush', 'Pill must reflect resolved worktree metadata from switchToFolder');

      // 2. Browse to a rejected folder -> verify validation error toast surfaces cleanly and active folder is preserved
      await appFrame.locator('.kit-folder-pill').click();
      await appFrame.locator('.kit-folder-browse-btn').click();
      // Folder picker starts at current workspace (/Users/smoke-user/art-project); go up to /Users/smoke-user via parent/up button or breadcrumb
      await appFrame.locator('dialog[open] .kit-file-picker-up, dialog[open] [data-kit-file-picker-up], dialog[open] button:has-text("Up")').first().click();
      await appFrame.locator('dialog[open] .kit-file-picker-item[data-path="/Users/smoke-user/blocked-folder"]').click();
      await appFrame.locator('dialog[open] [data-kit-file-picker-confirm="true"]').click();

      await appFrame.waitForFunction(
        () => {
          const text = document.body.innerText || '';
          return text.includes('Folder is outside your home directory.');
        },
        undefined,
        { timeout: 5000 }
      );

      const pillAfterError = await appFrame.evaluate(() => {
        const pill = document.querySelector('.kit-folder-pill');
        return {
          text: pill?.textContent?.trim() || '',
          folderPath: pill?.getAttribute('data-folder-path') || '',
        };
      });
      assert.equal(pillAfterError.folderPath, '/Users/smoke-user/art-project', 'Rejected Browse folder must not overwrite active workspace');
      assert.equal(pillAfterError.text, 'art-project · feat/brush');

      assert.deepEqual(consoleErrors, [], `Unexpected page errors: ${consoleErrors.join('; ')}`);
    } finally {
      if (browser) await browser.close();
      await hostServer.close();
    }
  });
});
