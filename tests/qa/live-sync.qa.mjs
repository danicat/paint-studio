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
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { detectHeadlessBrowser } from '@danicat/mcp-app-kit-ui/smoke';
import { createPaintStudioMcpServer } from '../../server/index.mjs';
import { installHermeticProcessEnv } from '../helpers/hermetic-env.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DIST_HTML = path.resolve(__dirname, '../../dist/index.html');

const UI_CLIENT_CAPABILITIES = {
  extensions: {
    'io.modelcontextprotocol/ui': {
      mimeTypes: [RESOURCE_MIME_TYPE],
    },
  },
};

async function connectPair(serverOptions = {}, clientCapabilities = {}) {
  const restoreEnv = installHermeticProcessEnv();
  try {
    const serverCtx = await createPaintStudioMcpServer(serverOptions);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client(
      { name: 'paint-studio-live-sync-qa', version: '1.0.0' },
      { capabilities: clientCapabilities }
    );
    await Promise.all([
      serverCtx.mcpServer.connect(serverTransport),
      client.connect(clientTransport),
    ]);
    return {
      serverCtx,
      client,
      async close() {
        await client.close().catch(() => {});
        await serverCtx.close().catch(() => {});
        restoreEnv();
      },
    };
  } catch (err) {
    restoreEnv();
    throw err;
  }
}

describe('Playwright QA: Live Bidirectional MCP <-> Side-Pane Sync', () => {
  test('MCP draw_shapes updates open side pane live, human brush stroke syncs back to server, and undo_redo reflects live', async (t) => {
    const requireBrowser = process.env.REQUIRE_BROWSER === '1';
    const detected = await detectHeadlessBrowser();
    if (detected.kind !== 'playwright' || !detected.executablePath) {
      if (requireBrowser) {
        assert.fail('REQUIRE_BROWSER=1 is set, but Playwright or Chromium executable is unavailable.');
      }
      t.skip('Playwright Chromium executable not found in this environment');
      return;
    }

    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-p2-livesync-'));
    const dataDir = path.join(tempRoot, 'data');
    const workspaceDir = path.join(tempRoot, 'ws');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(workspaceDir, { recursive: true });

    const stubGemini = {
      model: 'gemini-nano-banana-3',
      getSettings: () => ({
        env_path: path.join(dataDir, '.env'),
        env_exists: false,
        auth: { configured: false, backend: 'none', source: 'none', project: '', location: '', detail: '' },
        model: 'gemini-nano-banana-3',
      }),
      testModel: async (modelId) => {
        const trimmed = String(modelId || '').trim();
        if (!trimmed || trimmed.includes('bad') || trimmed.includes('404')) {
          return { ok: false, model: trimmed, message: `Model "${trimmed}" was not found (HTTP 404).` };
        }
        return { ok: true, model: trimmed, latencyMs: 42, message: `Verified ${trimmed} (42 ms).` };
      },
    };
    let failNextGlobalSave = false;
    const pair = await connectPair(
      { dataDir, appHtmlPath: DIST_HTML, geminiService: stubGemini },
      UI_CLIENT_CAPABILITIES
    );

    const stateRes = await pair.client.callTool({
      name: 'paint_studio_get_state',
      arguments: { workspace: workspaceDir },
    });
    assert.ok(!stateRes.isError);
    const liveState = stateRes.structuredContent;
    const appHtml = fs.readFileSync(DIST_HTML, 'utf-8');

    const hostServer = http.createServer(async (req, res) => {
      if (req.method === 'POST' && req.url === '/mcp-tool') {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        try {
          const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (
            failNextGlobalSave &&
            payload.name === 'paint_studio_save_preferences' &&
            payload.arguments?.scope === 'global'
          ) {
            failNextGlobalSave = false;
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(
              JSON.stringify({
                isError: true,
                content: [{ type: 'text', text: 'Simulated global settings write failure.' }],
              })
            );
            return;
          }
          const toolResult = await pair.client.callTool({
            name: payload.name,
            arguments: payload.arguments || {},
          });
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify(toolResult));
        } catch (err) {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ isError: true, content: [{ type: 'text', text: String(err?.message || err) }] }));
        }
        return;
      }
      if (req.url === '/app.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(appHtml);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!DOCTYPE html>
<html><head><style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;display:block;overflow:hidden;}</style></head>
<body><iframe id="app-frame" src="/app.html"></iframe>
<script>
const frame = document.getElementById('app-frame');
const initialState = ${JSON.stringify(liveState)};
window.addEventListener('message', async (event) => {
  const msg = event.data;
  if (!msg || msg.jsonrpc !== '2.0' || msg.id === undefined) return;
  const reply = (result) => frame.contentWindow.postMessage({ jsonrpc: '2.0', id: msg.id, result }, '*');
  if (msg.method === 'ui/initialize') {
    reply({
      protocolVersion: '2026-01-26',
      hostInfo: { name: 'live-sync-host', version: '1.0.0' },
      hostCapabilities: { message: { text: {} }, updateModelContext: { text: {} }, serverTools: {} },
      hostContext: { theme: 'light', displayMode: 'inline', availableDisplayModes: ['inline'] },
    });
  } else if (msg.method === 'tools/call' && msg.params?.name === 'paint_studio_get_state') {
    reply({ content: [{ type: 'text', text: 'ok' }], structuredContent: initialState });
  } else if (msg.method === 'tools/call') {
    const resp = await fetch('/mcp-tool', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: msg.params?.name, arguments: msg.params?.arguments || {} }),
    });
    reply(await resp.json());
  } else if (msg.method === 'ui/update-model-context') {
    reply({});
  } else {
    reply({ content: [{ type: 'text', text: 'ok' }], structuredContent: {} });
  }
});
</script></body></html>`);
    });

    await new Promise((resolve) => hostServer.listen(0, '127.0.0.1', resolve));
    const hostPort = hostServer.address().port;
    const pw = await import(detected.packageName || 'playwright-core');
    const browser = await pw.chromium.launch({
      headless: true,
      executablePath: detected.executablePath,
    });

    try {
      const videoDir = process.env.VIDEO_DIR?.trim() || '';
      const context = await browser.newContext({
        viewport: { width: 720, height: 800 },
        ...(videoDir ? { recordVideo: { dir: videoDir, size: { width: 720, height: 800 } } } : {}),
      });
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${hostPort}/`, { waitUntil: 'load' });
      const frameHandle = await page.locator('#app-frame').elementHandle();
      const appFrame = await frameHandle.contentFrame();
      assert.ok(appFrame);

      await appFrame.waitForFunction(() => Boolean(document.querySelector('.canvas-main')), undefined, {
        timeout: 5000,
      });

      await page.waitForTimeout(250);

      // 1. Agent calls create_canvas + draw_shapes scoped to workspaceDir -> side pane MUST update LIVE!
      await pair.client.callTool({
        name: 'create_canvas',
        arguments: { workspace: workspaceDir, width: 320, height: 240, background: 'white', name: 'live-coop' },
      });
      await pair.client.callTool({
        name: 'draw_shapes',
        arguments: {
          workspace: workspaceDir,
          layerName: 'Agent Red Box',
          ops: [{ type: 'rect', x: 20, y: 20, width: 120, height: 120, fill: '#FF0000' }],
        },
      });

      await appFrame.waitForFunction(
        () => {
          const canvas = document.querySelector('.canvas-main');
          if (!canvas || canvas.width !== 320 || canvas.height !== 240) return false;
          const ctx = canvas.getContext('2d');
          const px = ctx?.getImageData(60, 60, 1, 1).data;
          return Boolean(px && px[0] > 240 && px[1] < 15 && px[2] < 15 && px[3] === 255);
        },
        undefined,
        { timeout: 5000 }
      );
      assert.equal(await appFrame.locator('#active-file-pill').textContent(), 'live-coop');

      // 2. Human adds a layer via UI + draws a stroke -> server canonical DocumentStore MUST reflect it!
      const revBeforeHuman = (
        await pair.client.callTool({ name: 'get_canvas', arguments: { workspace: workspaceDir } })
      ).structuredContent.revision;
      await appFrame.locator('#layers-toggle-btn').click();
      await appFrame.locator('#btn-add-layer').click();
      await appFrame.locator('#layers-toggle-btn').click();

      const canvasBox = await appFrame.locator('.canvas-overlay').boundingBox();
      assert.ok(canvasBox && canvasBox.width > 20);
      await page.mouse.move(canvasBox.x + canvasBox.width * 0.75, canvasBox.y + canvasBox.height * 0.5);
      await page.mouse.down();
      await page.mouse.move(canvasBox.x + canvasBox.width * 0.85, canvasBox.y + canvasBox.height * 0.7, {
        steps: 6,
      });
      await page.mouse.up();

      let syncedDoc = null;
      for (let i = 0; i < 30; i++) {
        const res = await pair.client.callTool({ name: 'get_canvas', arguments: { workspace: workspaceDir } });
        if (res.structuredContent.revision > revBeforeHuman && res.structuredContent.layers.length >= 3) {
          syncedDoc = res.structuredContent;
          break;
        }
        await page.waitForTimeout(100);
      }
      assert.ok(syncedDoc, 'Expected human layer + stroke in side pane to sync back to server DocumentStore');
      assert.equal(syncedDoc.layers.length, 3);

      // 3. Agent calls update_layer({ active: true }) -> open Layer Panel highlights the chosen layer LIVE!
      const baseLayerId = syncedDoc.layers[0].id;
      await appFrame.locator('#layers-toggle-btn').click();
      await pair.client.callTool({
        name: 'update_layer',
        arguments: { workspace: workspaceDir, layerId: baseLayerId, active: true },
      });
      await appFrame.waitForFunction(
        () => {
          const activeRow = document.querySelector('.layer-item.active');
          return Boolean(activeRow && activeRow.textContent?.includes('Layer 1'));
        },
        undefined,
        { timeout: 5000 }
      );
      await appFrame.locator('#layers-toggle-btn').click();

      // 4. Agent calls undo_redo({ action: 'undo' }) -> side pane reflects undo LIVE!
      await pair.client.callTool({
        name: 'undo_redo',
        arguments: { workspace: workspaceDir, action: 'undo', steps: 1 },
      });
      await appFrame.waitForFunction(
        () => {
          const pill = document.querySelector('#dock-chip-canvas');
          return Boolean(pill && pill.textContent?.includes('320×240'));
        },
        undefined,
        { timeout: 5000 }
      );

      // 5. TB-0119: manage_document(rename) updates Zone 1 pill LIVE, Settings has no static "Saved" badge before edit,
      //    and update_settings pushes live theme/toolbarLayout changes over /api/doc/wait without manual reload!
      await pair.client.callTool({
        name: 'manage_document',
        arguments: { workspace: workspaceDir, action: 'rename', name: 'Renamed Live Doc' },
      });
      await appFrame.waitForFunction(
        () => document.getElementById('active-file-pill')?.textContent?.trim() === 'Renamed Live Doc',
        undefined,
        { timeout: 5000 }
      );

      // Open Settings and assert Pattern A transactional footer (Save disabled while clean, zero legacy status/Done chrome)
      await appFrame.locator('#settings-btn').click();
      await appFrame.waitForFunction(
        () => Boolean(document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog')?.open),
        undefined,
        { timeout: 5000 }
      );
      const initialFooterState = await appFrame.evaluate(() => {
        const sr = document.querySelector('.kit-settings-host')?.shadowRoot;
        const saveBtn = sr?.querySelector('button[data-kit-settings-action="save"]');
        const cancelBtn = sr?.querySelector('button[data-kit-settings-action="cancel"]');
        return {
          saveDisabled: Boolean(saveBtn?.disabled),
          cancelEnabled: Boolean(cancelBtn && !cancelBtn.disabled),
          hasLegacyStatus: Boolean(sr?.querySelector('#settings-save-status')),
          hasLegacyDone: Boolean(sr?.querySelector('#settings-done-btn')),
        };
      });
      assert.equal(initialFooterState.saveDisabled, true, 'Settings Save button must start disabled before any edit');
      assert.equal(initialFooterState.cancelEnabled, true, 'Settings Cancel button must be enabled');
      assert.equal(initialFooterState.hasLegacyStatus, false, 'Legacy #settings-save-status must be retired');
      assert.equal(initialFooterState.hasLegacyDone, false, 'Legacy #settings-done-btn must be retired');

      // Call update_settings while side pane & Settings modal are open -> theme + toolbarLayout update LIVE!
      await pair.client.callTool({
        name: 'update_settings',
        arguments: {
          scope: 'global',
          workspace: workspaceDir,
          theme: 'dark',
          toolbarLayout: 'scroll',
          canvasPreset: '1280x720',
        },
      });
      await appFrame.waitForFunction(
        () =>
          document.documentElement.dataset.theme === 'dark' &&
          document.getElementById('app-root')?.dataset.toolbarLayout === 'scroll',
        undefined,
        { timeout: 5000 }
      );
      // Updating canvasPreset default must NEVER wipe an already-open document's dimensions/pixels
      assert.equal(
        await appFrame.evaluate(() => {
          const c = document.querySelector('.canvas-main');
          return c ? `${c.width}x${c.height}` : '';
        }),
        '320x240',
        'Live canvasPreset update must NOT wipe or resize an already-loaded document'
      );

      // Verify two-tier workspace override + Reset to General inside transactional Settings dialog
      await appFrame.evaluate(() => {
        document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('[data-kit-settings-scope="workspace"]')?.click();
      });
      await appFrame.locator('[data-theme-pref="light"]').click();
      await appFrame.waitForFunction(() => document.documentElement.dataset.theme === 'light', undefined, { timeout: 5000 });
      await appFrame.evaluate(() => {
        document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('button[data-kit-settings-action="save"]')?.click();
      });
      await appFrame.waitForFunction(
        () => !document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog[open]'),
        undefined,
        { timeout: 5000 }
      );
      assert.equal(await appFrame.evaluate(() => document.documentElement.dataset.theme), 'light');

      // Re-open Settings, verify workspace override indicator renders, reset to General, and Save atomically
      await appFrame.locator('#settings-btn').click();
      await appFrame.waitForFunction(
        () => Boolean(document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog[open]')),
        undefined,
        { timeout: 5000 }
      );
      const resetThemeBtn = appFrame.locator('#settings-override-theme button');
      await resetThemeBtn.waitFor({ state: 'visible', timeout: 5000 });
      await resetThemeBtn.click();
      await appFrame.waitForFunction(() => document.documentElement.dataset.theme === 'dark', undefined, { timeout: 5000 });
      await appFrame.evaluate(() => {
        document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('button[data-kit-settings-action="save"]')?.click();
      });
      await appFrame.waitForFunction(
        () => !document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog[open]'),
        undefined,
        { timeout: 5000 }
      );
      assert.equal(await appFrame.evaluate(() => document.documentElement.dataset.theme), 'dark');

      // === Two-tier transactional Settings edge cases (APP-0179 audit) ===
      const openSettings = async () => {
        await appFrame.locator('#settings-btn').click();
        await appFrame.waitForFunction(
          () => Boolean(document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog[open]')),
          undefined,
          { timeout: 5000 }
        );
      };
      const clickShadowBtn = async (selector) => {
        await appFrame.evaluate((sel) => {
          document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector(sel)?.click();
        }, selector);
      };
      const readSaveAndPrompt = async () =>
        await appFrame.evaluate(() => {
          const sr = document.querySelector('.kit-settings-host')?.shadowRoot;
          const dialog = sr?.querySelector('dialog');
          const saveBtn = sr?.querySelector('button[data-kit-settings-action="save"]');
          const prompt = sr?.querySelector('[data-kit-settings-discard-prompt="true"]');
          const errorEl = sr?.querySelector('[data-kit-settings-error="true"]');
          return {
            open: Boolean(dialog?.open),
            saveDisabled: Boolean(saveBtn?.disabled),
            promptVisible: Boolean(prompt && !prompt.hidden),
            errorVisible: Boolean(errorEl && !errorEl.hidden),
            errorText: errorEl?.textContent?.trim() || '',
          };
        });

      // Edge 1: Staging a workspace override (when none persisted) + clicking Reset to General returns cleanly non-dirty
      await openSettings();
      await clickShadowBtn('[data-kit-settings-scope="workspace"]');
      await appFrame.locator('[data-theme-pref="light"]').click();
      assert.equal((await readSaveAndPrompt()).saveDisabled, false, 'Staging workspace theme override must enable Save');
      await appFrame.locator('#settings-override-theme button').click();
      assert.equal((await readSaveAndPrompt()).saveDisabled, true, 'Resetting an unpersisted workspace override must disable Save');
      assert.equal(await appFrame.evaluate(() => document.documentElement.dataset.theme), 'dark');
      await clickShadowBtn('button[data-kit-settings-action="cancel"]');
      await appFrame.waitForFunction(
        () => !document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog[open]'),
        undefined,
        { timeout: 5000 }
      );

      // Edge 2a: Re-selecting original Tool bar layout in This Workspace disables Save AND clears stale override badge
      const readToolbarOverrideState = async () =>
        await appFrame.evaluate(() => {
          const sr = document.querySelector('.kit-settings-host')?.shadowRoot;
          const saveDisabled = Boolean(sr?.querySelector('button[data-kit-settings-action="save"]')?.disabled);
          const overrideRow = document.querySelector('[data-kit-toolbar-setting] .kit-settings-override-row');
          const resetBtn = document.querySelector('[data-kit-toolbar-setting] .kit-settings-reset-btn');
          const rowRect = overrideRow?.getBoundingClientRect();
          const btnRect = resetBtn?.getBoundingClientRect();
          return {
            saveDisabled,
            rowPresent: Boolean(overrideRow && resetBtn),
            overrideVisible: Boolean(
              overrideRow &&
              !overrideRow.hidden &&
              rowRect &&
              rowRect.height > 0 &&
              btnRect &&
              btnRect.width > 0
            ),
          };
        });
      await openSettings();
      await clickShadowBtn('[data-kit-settings-scope="workspace"]');
      await appFrame.locator('[data-layout-option="wrap"]').click();
      const toolbarStaged = await readToolbarOverrideState();
      assert.equal(toolbarStaged.saveDisabled, false, 'Staging workspace Tool bar layout override must enable Save');
      assert.equal(toolbarStaged.rowPresent, true, 'Toolbar override indicator element must exist in DOM');
      assert.equal(toolbarStaged.overrideVisible, true, 'Staging workspace Tool bar layout override must show override badge');
      await appFrame.locator('[data-layout-option="scroll"]').click();
      const toolbarReverted = await readToolbarOverrideState();
      assert.equal(toolbarReverted.saveDisabled, true, 'Re-selecting inherited Tool bar layout in workspace must disable Save');
      assert.equal(toolbarReverted.overrideVisible, false, 'Re-selecting inherited Tool bar layout must clear stale workspace override badge');

      // Edge 2b: Re-selecting original persisted workspace value after clicking Reset to General disables Save cleanly
      await appFrame.locator('[data-theme-pref="light"]').click();
      await clickShadowBtn('button[data-kit-settings-action="save"]');
      await appFrame.waitForFunction(
        () => !document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog[open]'),
        undefined,
        { timeout: 5000 }
      );
      await openSettings();
      await clickShadowBtn('[data-kit-settings-scope="workspace"]');
      await appFrame.locator('#settings-override-theme button').click();
      assert.equal((await readSaveAndPrompt()).saveDisabled, false, 'Resetting persisted workspace override must enable Save');
      await appFrame.locator('[data-theme-pref="light"]').click();
      assert.equal((await readSaveAndPrompt()).saveDisabled, true, 'Re-selecting persisted workspace theme after Reset must disable Save');
      await clickShadowBtn('button[data-kit-settings-action="cancel"]');
      await appFrame.waitForFunction(
        () => !document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog[open]'),
        undefined,
        { timeout: 5000 }
      );

      // Edge 3: On General tab, Reset to General + changing General theme keeps BOTH staged and previews new General theme
      await openSettings();
      await clickShadowBtn('[data-kit-settings-scope="global"]');
      await appFrame.locator('#settings-override-theme button').click();
      await appFrame.waitForFunction(() => document.documentElement.dataset.theme === 'dark', undefined, { timeout: 5000 });
      await appFrame.locator('[data-theme-pref="host"]').click();
      await appFrame.waitForFunction(
        () => document.documentElement.dataset.theme === 'light',
        undefined,
        { timeout: 5000 }
      );
      const themeOverrideHiddenAfterGeneralEdit = await appFrame.evaluate(() => {
        const row = document.querySelector('#settings-override-theme .kit-settings-override-row');
        return Boolean(row && row.hidden);
      });
      assert.equal(
        themeOverrideHiddenAfterGeneralEdit,
        true,
        'Editing General theme after Reset to General must keep workspace override indicator hidden'
      );
      await clickShadowBtn('button[data-kit-settings-action="save"]');
      await appFrame.waitForFunction(
        () => !document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog[open]'),
        undefined,
        { timeout: 5000 }
      );
      assert.equal(await appFrame.evaluate(() => document.documentElement.dataset.theme), 'light');
      const settingsAfterEdge3 = await pair.client.callTool({
        name: 'get_settings',
        arguments: { workspace: workspaceDir },
      });
      assert.equal(
        settingsAfterEdge3.structuredContent?.workspace?.theme,
        undefined,
        'Workspace theme override must be cleared on disk after General Reset + Save'
      );
      assert.equal(
        settingsAfterEdge3.structuredContent?.global?.theme,
        'host',
        'Global theme must be persisted as host after General Reset + edit + Save'
      );

      // Edge 4: Sibling edits (canvasPreset/theme/toolbarLayout) preserve a modified & tested modelSelector draft
      await openSettings();
      await appFrame.locator('.kit-model-input').fill('gemini-nano-banana-2.1');
      await appFrame.locator('[data-kit-model-action="test"]').click();
      await appFrame.waitForFunction(
        () => Boolean(document.querySelector('[data-kit-model-status]')?.className.includes('kit-status-success')),
        undefined,
        { timeout: 5000 }
      );
      await appFrame.locator('#settings-canvas-preset').selectOption('1024x1024');
      await appFrame.locator('[data-theme-pref="dark"]').click();
      await appFrame.locator('[data-layout-option="wrap"]').click();
      assert.equal(await appFrame.locator('.kit-model-input').inputValue(), 'gemini-nano-banana-2.1', 'Sibling edits must preserve modified model draft');
      assert.equal((await readSaveAndPrompt()).saveDisabled, false, 'Save must remain enabled after sibling edits alongside verified model');
      await clickShadowBtn('button[data-kit-settings-action="cancel"]');
      await clickShadowBtn('button[data-kit-settings-discard-action="discard"]');
      await appFrame.waitForFunction(
        () => !document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog[open]'),
        undefined,
        { timeout: 5000 }
      );

      // Edge 5: Failed Save keeps dialog open with .kit-settings-error, and partial-failure rollback reflects committed workspace reset
      await pair.client.callTool({
        name: 'update_settings',
        arguments: { scope: 'workspace', workspace: workspaceDir, theme: 'dark' },
      });
      await appFrame.waitForFunction(() => document.documentElement.dataset.theme === 'dark', undefined, { timeout: 5000 });
      await openSettings();
      await clickShadowBtn('[data-kit-settings-scope="global"]');
      await appFrame.locator('#settings-override-theme button').click();
      await appFrame.locator('#settings-canvas-preset').selectOption('1920x1080');
      failNextGlobalSave = true;
      await clickShadowBtn('button[data-kit-settings-action="save"]');
      await appFrame.waitForFunction(() => {
        const errEl = document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('[data-kit-settings-error="true"]');
        return Boolean(errEl && !errEl.hidden && errEl.textContent?.includes('Simulated global settings write failure'));
      }, undefined, { timeout: 5000 });
      const failedState = await readSaveAndPrompt();
      assert.equal(failedState.open, true, 'Failed Save must keep Settings dialog open');
      assert.equal(failedState.errorVisible, true, 'Failed Save must show .kit-settings-error banner');
      await clickShadowBtn('button[data-kit-settings-action="cancel"]');
      await clickShadowBtn('button[data-kit-settings-discard-action="discard"]');
      await appFrame.waitForFunction(
        () => !document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog[open]'),
        undefined,
        { timeout: 5000 }
      );
      assert.equal(
        await appFrame.evaluate(() => document.documentElement.dataset.theme),
        'light',
        'Discard after partial save failure must preserve committed workspace reset (light) and roll back failed global edit'
      );

      // Edge 6: Theme preview revert under active Dark workspace override AND after external update_settings while Settings is open
      await pair.client.callTool({
        name: 'update_settings',
        arguments: { scope: 'workspace', workspace: workspaceDir, theme: 'dark' },
      });
      await appFrame.waitForFunction(() => document.documentElement.dataset.theme === 'dark', undefined, { timeout: 5000 });
      await openSettings();
      await clickShadowBtn('[data-kit-settings-scope="workspace"]');
      await appFrame.locator('[data-theme-pref="light"]').click();
      await appFrame.waitForFunction(() => document.documentElement.dataset.theme === 'light', undefined, { timeout: 5000 });
      await clickShadowBtn('button[data-kit-settings-action="cancel"]');
      await clickShadowBtn('button[data-kit-settings-discard-action="discard"]');
      await appFrame.waitForFunction(
        () => !document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog[open]') && document.documentElement.dataset.theme === 'dark',
        undefined,
        { timeout: 5000 }
      );

      // Now open under Dark workspace override, preview Light (dirty), receive external update_settings -> Light, then Discard -> stays Light!
      await openSettings();
      await clickShadowBtn('[data-kit-settings-scope="workspace"]');
      await appFrame.locator('[data-theme-pref="light"]').click();
      await pair.client.callTool({
        name: 'update_settings',
        arguments: { scope: 'workspace', workspace: workspaceDir, theme: 'light' },
      });
      // Give /api/doc/wait poll a beat to deliver the updated settingsRevision to the open side pane
      await page.waitForTimeout(350);
      await clickShadowBtn('button[data-kit-settings-action="cancel"]');
      await clickShadowBtn('button[data-kit-settings-discard-action="discard"]');
      await appFrame.waitForFunction(
        () => !document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog[open]') && document.documentElement.dataset.theme === 'light',
        undefined,
        { timeout: 5000 }
      );

      await context.close();
    } finally {
      await browser.close();
      hostServer.closeAllConnections?.();
      await new Promise((resolve) => hostServer.close(resolve));
      await pair.close();
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
