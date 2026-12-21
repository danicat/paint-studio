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
const DIST_HTML = path.resolve(__dirname, '../dist/index.html');

/**
 * Serves a tiny real parent-iframe MCP Apps host harness over 127.0.0.1 so
 * Paint Studio's real PostMessageTransport handshakes cleanly in UNBOUND mode.
 */
async function startMockHostServer(options = {}) {
  const configured = options.configured ?? true;
  const theme = options.theme ?? 'light';
  const workspace = options.workspace ?? '';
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
            worktree: ${JSON.stringify(workspace ? { kind: 'primary', repo: 'demo-repo', branch: 'main' } : null)},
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
      if (name === 'paint_studio_save_preferences') {
        reply({
          content: [{ type: 'text', text: 'ok' }],
          structuredContent: {
            preferences: {
              lastSaveBasename: null,
              lastFormat: 'psd',
              brushSize: null,
              brushOpacity: null,
              primaryColor: null,
              secondaryColor: null,
              theme: msg.params?.arguments?.theme || 'host',
              canvasPreset: msg.params?.arguments?.canvasPreset || '800x600',
              toolbarLayout: msg.params?.arguments?.toolbarLayout || 'wrap',
              recentFiles: [],
            },
          },
        });
        return;
      }
      if (name === 'paint_studio_save_preferences') {
        reply({
          content: [{ type: 'text', text: 'ok' }],
          structuredContent: {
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
              recentFiles: [],
              ...(msg.params?.arguments || {}),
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
    const report = await runSmokeChecks(DIST_HTML, {
      requireBrowser,
      requireSettingsDialog: true,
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
          name: 'Open Files drawer when unbound',
          click: '#open-file-btn',
          expectVisible: '#files-drawer',
        },
        {
          name: 'Open Save drawer when unbound',
          click: '#save-psd-btn',
          expectVisible: '#save-drawer',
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

      // #3: Header action order is New · Open · Save · Layers · Settings
      const headerOrder = await appFrame.evaluate(() =>
        Array.from(document.querySelectorAll('.header-actions > button'))
          .filter((b) => getComputedStyle(b).display !== 'none')
          .map((b) => b.id)
      );
      assert.deepEqual(headerOrder, [
        'undo-btn',
        'redo-btn',
        'new-canvas-btn',
        'open-file-btn',
        'save-psd-btn',
        'layers-toggle-btn',
        'settings-btn',
      ]);

      // #6: Gemini Refine tooltip drops misleading "Local"
      const refineTip = await appFrame.evaluate(() => {
        const btn = document.getElementById('ai-refine-toggle-btn');
        return {
          aria: btn?.getAttribute('aria-label'),
          tip: btn?.getAttribute('data-tip'),
        };
      });
      assert.equal(refineTip.aria, 'Gemini Refine (R)');
      assert.equal(refineTip.tip, 'Gemini Refine');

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
        const cutRect = cut.getBoundingClientRect();
        const copyRect = copy.getBoundingClientRect();
        const barRect = bar.getBoundingClientRect();
        return {
          cutHasSvg: Boolean(cut.querySelector('svg')),
          copyHasSvg: Boolean(copy.querySelector('svg')),
          copyWidth: copyRect.width,
          copyNotClipped: copyRect.right <= barRect.right + 1,
          cutWidth: cutRect.width,
        };
      });
      assert.ok(selectionUiCheck?.cutHasSvg, 'Expected Cut button SVG icon');
      assert.ok(selectionUiCheck?.copyHasSvg, 'Expected Copy button SVG icon');
      assert.ok(selectionUiCheck.copyWidth >= 40, `Expected full Copy button width, got ${selectionUiCheck.copyWidth}`);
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

      // #13 & #14: Save drawer has NO <a download> button, Save is enabled in $HOME when unbound
      await frame.locator('#save-psd-btn').click();
      assert.equal(await frame.locator('#save-drawer').isVisible(), true);
      assert.equal(await frame.locator('#save-filename-input').inputValue(), 'cat-hero.psd');
      assert.equal(await frame.locator('#save-browser-download-btn').count(), 0);
      assert.equal(await frame.locator('#save-confirm-btn').isDisabled(), false);
      assert.match(await frame.locator('.folder-picker-path').textContent(), /^~\//);
      await page.keyboard.press('Escape');
      assert.equal(await frame.locator('#save-drawer').isVisible(), false);

      // #9 & #10: Settings modal Two-Tier scope switcher (General / This Workspace) + Wrap/Scroll preference + Escape dismiss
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
      await frame.locator('[data-toolbar-layout="scroll"]').click();
      assert.equal(
        await appFrame.evaluate(() => document.getElementById('app-root')?.dataset.toolbarLayout),
        'scroll'
      );
      await frame.locator('[data-toolbar-layout="wrap"]').click();
      assert.equal(
        await appFrame.evaluate(() => document.getElementById('app-root')?.dataset.toolbarLayout),
        'wrap'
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

      // UX-2: Non-intrusive kit inline notice banner renders with Open draft + Dismiss (canvas stays blank white)
      await frame.locator('#draft-recovery-banner .kit-notice-banner').waitFor({ state: 'visible' });
      assert.match(await frame.locator('#draft-recovery-banner .kit-notice-banner').textContent(), /cat-sketch/);
      assert.equal(await frame.locator('#draft-recovery-banner button:has-text("Open draft")').isVisible(), true);
      assert.equal(await frame.locator('#draft-recovery-banner button:has-text("Dismiss")').isVisible(), true);

      // Clicking Gemini Refine lazily opens Shadow-DOM Configure AI support modal with dismiss allowed
      await frame.locator('#ai-refine-toggle-btn').click();
      await appFrame.waitForFunction(() =>
        Boolean(document.querySelector('.kit-auth-dialog-host')?.shadowRoot?.querySelector('dialog')?.open)
      );
      await page.keyboard.press('Escape');
      await appFrame.waitForFunction(
        () => !document.querySelector('.kit-auth-dialog-host')?.shadowRoot?.querySelector('dialog')?.open
      );

      // #5: Agent-callable bind rejection unlocks UI immediately and displays inline rejection notice
      await frame.locator('.kit-bind-btn').click();
      await appFrame.waitForFunction(
        () => {
          const slot = document.getElementById('bind-error-slot');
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
});
