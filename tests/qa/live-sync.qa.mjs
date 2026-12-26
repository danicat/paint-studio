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
    };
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

    const hostServer = http.createServer((req, res) => {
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
window.addEventListener('message', (event) => {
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

      // Open Settings and assert NO static "Saved" badge appears before any edit
      await appFrame.locator('#settings-btn').click();
      await appFrame.waitForFunction(
        () => Boolean(document.querySelector('.kit-settings-host')?.shadowRoot?.querySelector('dialog')?.open),
        undefined,
        { timeout: 5000 }
      );
      const initialSaveStatusHidden = await appFrame.evaluate(() => {
        const sr = document.querySelector('.kit-settings-host')?.shadowRoot;
        const statusEl = sr?.querySelector('#settings-save-status');
        return Boolean(statusEl && statusEl.hidden);
      });
      assert.equal(initialSaveStatusHidden, true, 'Settings must NOT show static "Saved" badge before any edit');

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
