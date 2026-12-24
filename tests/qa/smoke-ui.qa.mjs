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
import { detectHeadlessBrowser, runSmokeChecks } from '@danicat/mcp-app-kit-ui/smoke';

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
  const rejectBindReason = options.rejectBindReason ?? '';
  const unsavedDraft = options.unsavedDraft ?? null;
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
    if (msg.method === 'tools/call') {
      const name = msg.params?.name;
      if (name === 'paint_studio_get_state') {
        reply({
          content: [{ type: 'text', text: 'ok' }],
          structuredContent: {
            transfer: { origin: ${JSON.stringify(boundOrigin)}, token: 'smoke-test-token-0123456789abcdef' },
            workspace: ${JSON.stringify(workspace)},
            homeDir: '/Users/smoke-user',
            worktree: ${JSON.stringify(worktree)},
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
              aiModel: 'gemini-nano-banana-3',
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
                aiModel: 'gemini-nano-banana-3',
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
                aiModel: 'gemini-nano-banana-3',
                recentFiles: [],
              },
              overrides: [],
              workspaceBound: ${JSON.stringify(Boolean(workspace))},
              globalPath: '/tmp/paint-studio-smoke/preferences.json',
              workspacePath: ${JSON.stringify(workspace ? `${workspace}/.paint-studio/settings.json` : '')},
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
      if (name === 'paint_studio_wait_workspace_bind') {
        setTimeout(() => {
          if (${JSON.stringify(Boolean(rejectBindReason))}) {
            reply({
              content: [{ type: 'text', text: 'rejected' }],
              structuredContent: {
                status: 'rejected',
                bound: false,
                rejected: true,
                reason: ${JSON.stringify(rejectBindReason)},
                payload: null,
              },
            });
          } else {
            reply({
              content: [{ type: 'text', text: 'pending' }],
              structuredContent: { status: 'pending', bound: false, rejected: false, reason: null, payload: null },
            });
          }
        }, ${rejectBindReason ? 60 : 400});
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
      if (name === 'paint_studio_save_preferences') {
        const args = msg.params?.arguments || {};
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
          aiModel: args.aiModel || 'gemini-nano-banana-3',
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
                aiModel: 'gemini-nano-banana-3',
                recentFiles: [],
              },
              global: {
                theme: nextEff.theme,
                canvasPreset: nextEff.canvasPreset,
                toolbarLayout: nextEff.toolbarLayout,
                ...(args.aiModel ? { aiModel: args.aiModel } : {}),
              },
              workspace: {},
              effective: nextEff,
              overrides: [],
              workspaceBound: ${JSON.stringify(Boolean(workspace))},
              globalPath: '/tmp/paint-studio-smoke/preferences.json',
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

describe('Kit UI Bundle Smoke Audit (@danicat/mcp-app-kit-ui/smoke)', () => {
  test('dist/index.html passes single-pass kit HTML/CSS audit and headless checks with zero errors or warnings', async () => {
    assert.equal(
      fs.existsSync(DIST_HTML),
      true,
      `Expected built single-file UI bundle at ${DIST_HTML}. Run "npm run build" first.`
    );

    const requireBrowser = process.env.REQUIRE_BROWSER === '1';
    const screenshotsDir = process.env.SCREENSHOTS_DIR?.trim() || undefined;
    const report = await runSmokeChecks(DIST_HTML, {
      requireBrowser,
      requireSettingsDialog: true,
      screenshotsDir,
      screenshotPrefix: 'paint-studio',
      interactions: [
        {
          name: 'Open New Canvas drawer when unbound',
          click: '#new-canvas-btn',
          expectVisible: '#canvas-drawer',
          expectText: 'New Canvas',
        },
        {
          name: 'Close New Canvas drawer when unbound',
          click: '#new-canvas-btn',
          expectHidden: '#canvas-drawer',
        },
        {
          name: 'Open Resize Canvas drawer from left tool sidebar',
          click: '#tool-resize-canvas',
          expectVisible: '#canvas-drawer',
          expectText: 'Resize Canvas',
        },
        {
          name: 'Close Resize Canvas drawer from left tool sidebar',
          click: '#tool-resize-canvas',
          expectHidden: '#canvas-drawer',
        },
        {
          name: 'Open Layers drawer when unbound',
          click: '#layers-toggle-btn',
          expectVisible: '#layers-container',
        },
        {
          name: 'Collapse Layers drawer when unbound',
          click: '#layers-toggle-btn',
          expectHidden: '#layers-container',
        },
        {
          name: 'Open Settings dialog and verify App AI Model Picker + Tool bar layout',
          click: '#settings-btn',
          expectVisible: '.kit-model-picker',
          expectText: 'App AI Model',
        },
        {
          name: 'Close Settings dialog via Done button',
          click: '#settings-done-btn',
          expectHidden: '.kit-settings-dialog',
        },
      ],
    });

    const formattedIssues = report.audit.issues
      .map((i) => `[${i.severity}] ${i.code}: ${i.message}${i.detail ? ` (${i.detail})` : ''}`)
      .join('\n');

    assert.equal(
      report.audit.issues.filter((i) => i.severity === 'error').length,
      0,
      `Expected zero audit errors, got:\n${formattedIssues}`
    );
    assert.equal(
      report.audit.issues.length,
      0,
      `Expected zero audit warnings/issues, got:\n${formattedIssues}`
    );
    assert.equal(report.audit.ok, true);
    if (requireBrowser) {
      assert.equal(
        report.browser.status,
        'passed',
        `Expected fail-closed browser smoke pass, got status=${report.browser.status}: ${report.browser.details.join('; ')}`
      );
    }
    assert.equal(
      report.ok,
      true,
      `Expected smoke check ok=true (browser=${report.browser.status}: ${report.browser.details.join('; ')})`
    );
  });

  test('unbound interactive Chromium QA: white canvas, New/Transparent, Resize sidebar, Header order, Cut/Copy icons, Wrap/Scroll, Layers pill, $HOME Save, Lazy Auth, and Bind lock', async (t) => {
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
          const bindBtn = document.querySelector('.kit-bind-btn');
          return Boolean(bindBtn && !bindBtn.disabled);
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

      // Settings modal: Two-Tier scope switcher + Shared App AI Model Picker (presets, live Test, zero-fallback error, Save) + Kit Tool bar layout
      await frame.locator('#settings-btn').click();
      await appFrame.waitForFunction(() => {
        const d = document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog');
        return Boolean(d && d.open);
      });
      const scopeCheck = await appFrame.evaluate(() => {
        const sr = document.querySelector('.kit-settings-host')?.shadowRoot;
        const generalBtn = sr?.querySelector('[data-kit-settings-scope="global"]');
        const workspaceBtn = sr?.querySelector('[data-kit-settings-scope="workspace"]');
        return {
          generalText: generalBtn?.textContent?.trim(),
          workspaceText: workspaceBtn?.textContent?.trim(),
          workspaceDisabledWhenUnbound: Boolean(workspaceBtn?.disabled),
        };
      });
      assert.equal(scopeCheck.generalText, 'General');
      assert.equal(scopeCheck.workspaceText, 'This Workspace');
      assert.equal(scopeCheck.workspaceDisabledWhenUnbound, true);

      // Model Picker defaults to gemini-nano-banana-3, presets work, live Test + Save work
      assert.equal(await frame.locator('.kit-model-input').inputValue(), 'gemini-nano-banana-3');
      await frame.locator('[data-model-id="gemini-nano-banana-2.1"]').click();
      assert.equal(await frame.locator('.kit-model-input').inputValue(), 'gemini-nano-banana-2.1');
      await frame.locator('[data-kit-model-action="test"]').click();
      await appFrame.waitForFunction(() => {
        const st = document.querySelector('[data-kit-model-status]');
        return Boolean(st && !st.hidden && st.textContent?.includes('gemini-nano-banana-2.1'));
      });
      // Zero-fallback failure on non-existent model ID
      await frame.locator('.kit-model-input').fill('bad-model-404');
      await frame.locator('[data-kit-model-action="test"]').click();
      await appFrame.waitForFunction(() => {
        const st = document.querySelector('[data-kit-model-status]');
        return Boolean(st && st.className.includes('kit-status-error') && st.textContent?.includes('bad-model-404'));
      });
      // Select Nano Banana 3 and Save
      await frame.locator('[data-model-id="gemini-nano-banana-3"]').click();
      await frame.locator('[data-kit-model-action="save"]').click();
      await appFrame.waitForFunction(() => {
        const st = document.querySelector('[data-kit-model-status]');
        return Boolean(st && st.className.includes('kit-status-success'));
      });

      // Kit Responsive Toolbar layout toggle (Wrap | Scroll)
      await frame.locator('[data-layout-option="scroll"]').click();
      assert.deepEqual(
        await appFrame.evaluate(() => ({
          rootAttr: document.getElementById('app-root')?.dataset.toolbarLayout,
          kitAttr: document.querySelector('.kit-toolbar.property-bar-inner')?.getAttribute('data-layout'),
        })),
        { rootAttr: 'scroll', kitAttr: 'scroll' }
      );
      await frame.locator('[data-layout-option="wrap"]').click();
      assert.deepEqual(
        await appFrame.evaluate(() => ({
          rootAttr: document.getElementById('app-root')?.dataset.toolbarLayout,
          kitAttr: document.querySelector('.kit-toolbar.property-bar-inner')?.getAttribute('data-layout'),
        })),
        { rootAttr: 'wrap', kitAttr: 'wrap' }
      );
      await page.keyboard.press('Escape');

      // Zone 1 Bind to Workspace lock + Cancel
      await frame.locator('.kit-bind-btn').click();
      const locked = await appFrame.evaluate(() => Boolean(document.getElementById('app-root')?.inert));
      assert.equal(locked, true);
      await appFrame.evaluate(() => {
        document.querySelector('.kit-bind-overlay-host')?.shadowRoot?.querySelector('button')?.click();
      });
      const unlocked = await appFrame.evaluate(() => Boolean(document.getElementById('app-root')?.inert));
      assert.equal(unlocked, false);

      assert.deepEqual(runtimeErrors, [], `Expected zero runtime errors, got: ${runtimeErrors.join('; ')}`);
      await context.close();
    } finally {
      await browser.close();
      await hostServer.close();
    }
  });

  test('lazy App AI auth (#7) and bind rejection (#5): unconfigured launch opens blank canvas, Gemini Refine opens Shadow-DOM auth dialog, and bind_error unlocks UI inline', async (t) => {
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
      rejectBindReason: 'No active workspace is attached to this conversation.',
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
        () => {
          const bindBtn = document.querySelector('.kit-bind-btn');
          return Boolean(bindBtn && !bindBtn.disabled);
        },
        { timeout: 5000 }
      );

      // #7: Must NOT block first launch on App AI auth!
      const authOpenOnBoot = await appFrame.evaluate(() =>
        Boolean(document.querySelector('.kit-auth-dialog-host')?.shadowRoot?.querySelector('dialog')?.open)
      );
      assert.equal(authOpenOnBoot, false);

      // Built-In Zone 1 Notice Slot: non-intrusive kit inline notice banner auto-mounts right below .kit-zone-header
      await frame.locator('.kit-notice-banner-slot .kit-notice-banner').waitFor({ state: 'visible' });
      const noticeSlotNextToHeader = await appFrame.evaluate(() => {
        const header = document.querySelector('.kit-zone-header');
        return Boolean(header?.nextElementSibling?.classList.contains('kit-notice-banner-slot'));
      });
      assert.equal(noticeSlotNextToHeader, true, 'Expected built-in Zone 1 notice slot immediately after .kit-zone-header');
      assert.match(await frame.locator('.kit-notice-banner-slot .kit-notice-banner').textContent(), /cat-sketch/);
      assert.equal(await frame.locator('.kit-notice-banner-slot button:has-text("Open draft")').isVisible(), true);
      assert.equal(await frame.locator('.kit-notice-banner-slot button:has-text("Dismiss")').isVisible(), true);

      // Clicking Gemini Refine lazily opens Shadow-DOM Configure AI support modal with dismiss allowed
      await frame.locator('#ai-refine-toggle-btn').click();
      await appFrame.waitForFunction(() =>
        Boolean(document.querySelector('.kit-auth-dialog-host')?.shadowRoot?.querySelector('dialog')?.open)
      );
      await page.keyboard.press('Escape');
      await appFrame.waitForFunction(
        () => !document.querySelector('.kit-auth-dialog-host')?.shadowRoot?.querySelector('dialog')?.open
      );

      // #5: Agent-callable bind rejection unlocks UI immediately and displays inline rejection notice in built-in Zone 1 Notice Slot
      await frame.locator('.kit-bind-btn').click();
      await appFrame.waitForFunction(
        () => {
          const slot = document.querySelector('.kit-notice-banner-slot');
          const appRoot = document.getElementById('app-root');
          return Boolean(
            slot &&
              slot.textContent?.includes('No active workspace is attached to this conversation.') &&
              !appRoot?.inert
          );
        },
        { timeout: 5000 }
      );
    } finally {
      await browser.close();
      await hostServer.close();
    }
  });

  test('linked Git worktree Zone 1 layout at 380px width: bare document name + branch icon with repo · branch tooltip and zero duplicate workspace pill', async (t) => {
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
          const btn = document.getElementById('worktree-branch-btn');
          return Boolean(btn && !btn.hidden);
        },
        undefined,
        { timeout: 5000 }
      );

      const layout = await appFrame.evaluate(() => {
        const header = document.getElementById('header-bar');
        const pill = document.getElementById('active-file-pill');
        const bindSlot = document.getElementById('workspace-bind-slot');
        const kitPill = document.querySelector('.kit-bind-pill');
        const wtBtn = document.getElementById('worktree-branch-btn');
        const settingsBtn = document.getElementById('settings-btn');
        const headerRect = header?.getBoundingClientRect();
        const wtRect = wtBtn?.getBoundingClientRect();
        const settingsRect = settingsBtn?.getBoundingClientRect();
        const bindSlotStyle = bindSlot ? getComputedStyle(bindSlot) : null;
        const kitPillRect = kitPill ? kitPill.getBoundingClientRect() : null;
        return {
          docName: pill?.textContent?.trim() || '',
          bindSlotHidden: Boolean(bindSlot?.hidden),
          bindSlotDisplay: bindSlotStyle?.display || '',
          kitPillVisible: Boolean(kitPillRect && kitPillRect.width > 0 && kitPillRect.height > 0),
          wtVisible: Boolean(wtRect && wtRect.width > 0 && wtRect.height > 0),
          wtTooltip: wtBtn?.getAttribute('data-kit-tooltip') || '',
          wtHasSvg: Boolean(wtBtn?.querySelector('svg')),
          headerOverflowX: header ? header.scrollWidth > header.clientWidth : true,
          settingsClipped: Boolean(headerRect && settingsRect && settingsRect.right > headerRect.right + 1),
        };
      });

      assert.equal(layout.docName, 'Untitled');
      assert.equal(layout.bindSlotHidden, true, 'Bound Zone 1 header must hide #workspace-bind-slot');
      assert.equal(layout.bindSlotDisplay, 'none', '#workspace-bind-slot[hidden] must compute to display: none');
      assert.equal(layout.kitPillVisible, false, 'Duplicate .kit-bind-pill must NOT be visible on linked worktrees');
      assert.equal(layout.wtVisible, true, '#worktree-branch-btn must be visible on linked worktrees');
      assert.equal(layout.wtTooltip, 'paint-studio · feat/isolation');
      assert.equal(layout.wtHasSvg, true, '#worktree-branch-btn must render monochrome branch SVG');
      assert.equal(layout.headerOverflowX, false, 'Zone 1 header must not overflow horizontally at 380px');
      assert.equal(layout.settingsClipped, false, 'Settings button must not clip past right edge at 380px');
    } finally {
      await browser.close();
      await hostServer.close();
    }
  });
});
