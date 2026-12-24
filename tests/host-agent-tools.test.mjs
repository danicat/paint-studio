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
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { createPaintStudioMcpServer } from '../server/index.mjs';
import { installHermeticProcessEnv } from './helpers/hermetic-env.mjs';

const UI_CLIENT_CAPABILITIES = {
  extensions: {
    'io.modelcontextprotocol/ui': {
      mimeTypes: [RESOURCE_MIME_TYPE],
    },
  },
};

const EXPECTED_MODEL_VISIBLE_TOOLS = [
  'add_layer',
  'compose_layers',
  'create_canvas',
  'delete_layer',
  'draw_shapes',
  'draw_svg',
  'edit_region',
  'export_image',
  'get_canvas',
  'get_settings',
  'open_paint_studio',
  'refine_layer',
  'resize_canvas',
  'save_document',
  'undo_redo',
  'update_layer',
  'update_settings',
];

const EXCLUDED_UI_ONLY_TOOLS = [
  'pan',
  'zoom',
  'fit',
  'eyedropper',
  'pen',
  'brush',
  'eraser',
  'select',
];

function makeSolidPng(width, height, r, g, b, a = 255) {
  const png = new PNG({ width, height });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = r;
    png.data[i + 1] = g;
    png.data[i + 2] = b;
    png.data[i + 3] = a;
  }
  return PNG.sync.write(png);
}

async function connectPair(serverOptions = {}, clientCapabilities = {}) {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-host-home-'));
  const restoreEnv = installHermeticProcessEnv({ fakeHome });
  try {
    const serverCtx = await createPaintStudioMcpServer(serverOptions);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client(
      { name: 'paint-studio-phase2-test', version: '1.0.0' },
      { capabilities: clientCapabilities }
    );
    await Promise.all([
      serverCtx.mcpServer.connect(serverTransport),
      client.connect(clientTransport),
    ]);
    return {
      serverCtx,
      client,
      fakeHome,
      async close() {
        await client.close().catch(() => {});
        await serverCtx.close().catch(() => {});
        restoreEnv();
        fs.rmSync(fakeHome, { recursive: true, force: true });
      },
    };
  } catch (err) {
    restoreEnv();
    fs.rmSync(fakeHome, { recursive: true, force: true });
    throw err;
  }
}

describe('Phase 2 Host Agent 17-Tool Surface: Headless Multi-Step Workflows', () => {
  test('exposes exact 17 model-visible tools and excludes UI-only tools', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-p2-list-'));
    const pair = await connectPair({ dataDir: tempDir }, {});
    try {
      const { tools } = await pair.client.listTools();
      const modelVisible = tools
        .filter((t) => {
          const vis = t._meta?.ui?.visibility;
          return !Array.isArray(vis) || vis.includes('model');
        })
        .map((t) => t.name)
        .sort();

      assert.deepEqual(modelVisible, EXPECTED_MODEL_VISIBLE_TOOLS);
      for (const excluded of EXCLUDED_UI_ONLY_TOOLS) {
        assert.equal(
          tools.some((t) => t.name === excluded),
          false,
          `UI-only tool "${excluded}" must NOT be exposed as an MCP tool`
        );
      }
    } finally {
      await pair.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('full headless workflow: create_canvas -> draw_svg -> draw_shapes -> layer ops -> compose_layers -> edit_region -> refine_layer -> export_image (png/jpeg/webp/psd) -> undo_redo -> resize_canvas -> save_document -> non-secret settings', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-p2-headless-'));
    const dataDir = path.join(tempRoot, 'data');
    const workspaceDir = path.join(tempRoot, 'workspace');
    const outsideDir = path.join(tempRoot, 'outside');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    const refinedPng = makeSolidPng(320, 240, 20, 180, 90, 255);
    const refineCalls = [];
    const mockGemini = {
      model: 'gemini-nano-banana-3',
      getSettings: () => ({
        env_path: path.join(dataDir, '.env'),
        env_exists: true,
        auth: {
          configured: true,
          backend: 'gemini_enterprise',
          source: 'plugin_env',
          project: 'test-proj',
          location: 'global',
          detail: 'Connected.',
        },
        model: 'gemini-nano-banana-3',
      }),
      async refineImage(params) {
        refineCalls.push({
          preset: params.preset,
          prompt: params.prompt,
          faithfulness: params.faithfulness,
          model: params.model,
        });
        return {
          image: refinedPng.toString('base64'),
          mimeType: 'image/png',
        };
      },
    };

    // Connect as a HEADLESS non-UI Host Agent (no io.modelcontextprotocol/ui capability!)
    const pair = await connectPair(
      { dataDir, geminiService: mockGemini },
      {}
    );

    try {
      // 1. Bind workspace via open_paint_studio
      const openRes = await pair.client.callTool({
        name: 'open_paint_studio',
        arguments: { workspace: workspaceDir },
      });
      assert.ok(!openRes.isError);

      // 2. create_canvas (320x240 white) scoped to workspaceDir
      const created = await pair.client.callTool({
        name: 'create_canvas',
        arguments: { workspace: workspaceDir, width: 320, height: 240, background: 'white', name: 'hero-cat' },
      });
      assert.ok(!created.isError);
      assert.equal(created.structuredContent.width, 320);
      assert.equal(created.structuredContent.height, 240);
      assert.equal(created.structuredContent.layers.length, 1);
      const baseLayerId = created.structuredContent.layers[0].id;

      // Cannot delete the last remaining layer
      const failDeleteLast = await pair.client.callTool({
        name: 'delete_layer',
        arguments: { workspace: workspaceDir, layerId: baseLayerId },
      });
      assert.equal(failDeleteLast.isError, true);
      assert.match(failDeleteLast.content[0].text, /last remaining layer/i);

      // 3. draw_svg: rejects unsafe SVG (<script>, event handlers, external URLs, foreignObject)
      for (const badSvg of [
        '<svg><script>alert(1)</script></svg>',
        '<svg><rect onclick="evil()" width="10" height="10"/></svg>',
        '<svg><image href="https://evil.example/a.png"/></svg>',
        '<svg><foreignObject><div>x</div></foreignObject></svg>',
      ]) {
        const badRes = await pair.client.callTool({
          name: 'draw_svg',
          arguments: { workspace: workspaceDir, svg: badSvg },
        });
        assert.equal(badRes.isError, true, `Unsafe SVG must be rejected: ${badSvg}`);
      }

      // Valid SVG with rect + text (verifies bundled DejaVuSans font renders in resvg-wasm)
      const svgRes = await pair.client.callTool({
        name: 'draw_svg',
        arguments: {
          workspace: workspaceDir,
          layerName: 'Vector Badge',
          svg: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><rect x="10" y="10" width="100" height="80" rx="8" fill="#2563EB"/><text x="20" y="60" font-size="24" fill="#FFFFFF">CAT</text></svg>',
        },
      });
      assert.ok(!svgRes.isError, svgRes.content?.[0]?.text);
      const svgLayerId = svgRes.structuredContent.layer.id;
      assert.equal(svgRes.structuredContent.document.layers.length, 2);

      // 4. draw_shapes: batched rect + ellipse + line + arrow + text + fill as ONE atomic undo step
      const shapesRes = await pair.client.callTool({
        name: 'draw_shapes',
        arguments: {
          workspace: workspaceDir,
          layerName: 'Shapes',
          ops: [
            { type: 'rect', x: 140, y: 20, width: 140, height: 100, stroke: '#111827', strokeWidth: 4, fill: '#FFFFFF' },
            { type: 'fill', x: 180, y: 60, color: '#F59E0B', tolerance: 16 },
            { type: 'ellipse', cx: 210, cy: 180, rx: 40, ry: 25, fill: '#10B981' },
            { type: 'line', x1: 10, y1: 140, x2: 110, y2: 140, stroke: '#EF4444', strokeWidth: 4 },
            { type: 'arrow', x1: 10, y1: 180, x2: 120, y2: 180, stroke: '#7C3AED', strokeWidth: 3 },
            { type: 'text', x: 150, y: 225, text: 'OK', fill: '#111827', fontSize: 20, fontWeight: 'bold' },
          ],
        },
      });
      assert.ok(!shapesRes.isError, shapesRes.content?.[0]?.text);
      const shapesLayerId = shapesRes.structuredContent.layer.id;
      assert.equal(shapesRes.structuredContent.opsCount, 6);

      // Verify flood fill painted pixel (180, 60) amber (#F59E0B = 245, 158, 11)
      const exportBeforeRefine = await pair.client.callTool({
        name: 'export_image',
        arguments: { workspace: workspaceDir, format: 'png', layerIds: [shapesLayerId] },
      });
      assert.ok(!exportBeforeRefine.isError);
      const shapesPng = PNG.sync.read(fs.readFileSync(exportBeforeRefine.structuredContent.filePath));
      const idxFill = (60 * shapesPng.width + 180) * 4;
      assert.equal(shapesPng.data[idxFill], 245);
      assert.equal(shapesPng.data[idxFill + 1], 158);
      assert.equal(shapesPng.data[idxFill + 2], 11);

      // 5. add_layer + update_layer + delete_layer
      const added = await pair.client.callTool({
        name: 'add_layer',
        arguments: { workspace: workspaceDir, name: 'Temp Layer', opacity: 0.5, blendMode: 'multiply' },
      });
      assert.ok(!added.isError);
      const tempLayerId = added.structuredContent.layer.id;
      assert.equal(added.structuredContent.layer.blendMode, 'multiply');

      const updated = await pair.client.callTool({
        name: 'update_layer',
        arguments: { workspace: workspaceDir, layerId: tempLayerId, name: 'Renamed Layer', visible: false, opacity: 0.8 },
      });
      assert.ok(!updated.isError);
      assert.equal(updated.structuredContent.layer.name, 'Renamed Layer');
      assert.equal(updated.structuredContent.layer.visible, false);

      const deleted = await pair.client.callTool({
        name: 'delete_layer',
        arguments: { workspace: workspaceDir, layerId: tempLayerId },
      });
      assert.ok(!deleted.isError);
      assert.equal(deleted.structuredContent.deletedLayerId, tempLayerId);

      // 6. compose_layers: duplicate -> transform -> merge -> clear
      const dup = await pair.client.callTool({
        name: 'compose_layers',
        arguments: { workspace: workspaceDir, action: 'duplicate', layerId: svgLayerId, name: 'Badge Copy' },
      });
      assert.ok(!dup.isError);
      const dupId = dup.structuredContent.layer.id;

      const xform = await pair.client.callTool({
        name: 'compose_layers',
        arguments: { workspace: workspaceDir, action: 'transform', layerId: dupId, dx: 20, dy: 10, flipX: true },
      });
      assert.ok(!xform.isError);

      const merged = await pair.client.callTool({
        name: 'compose_layers',
        arguments: { workspace: workspaceDir, action: 'merge', layerIds: [svgLayerId, dupId], name: 'Merged Badge' },
      });
      assert.ok(!merged.isError);
      const mergedId = merged.structuredContent.layer.id;

      // 7. edit_region: copy_to_layer + cut_to_layer + erase
      const copied = await pair.client.callTool({
        name: 'edit_region',
        arguments: {
          workspace: workspaceDir,
          action: 'copy_to_layer',
          layerId: mergedId,
          region: { x: 10, y: 10, w: 60, h: 60 },
          targetLayerName: 'Copied Patch',
          destX: 200,
          destY: 140,
        },
      });
      assert.ok(!copied.isError);
      const copiedLayerId = copied.structuredContent.layer.id;

      const erased = await pair.client.callTool({
        name: 'edit_region',
        arguments: {
          workspace: workspaceDir,
          action: 'erase',
          layerId: copiedLayerId,
          region: { x: 200, y: 140, w: 30, h: 30 },
        },
      });
      assert.ok(!erased.isError);

      // 8. Non-secret settings (get_settings / update_settings): never expose credentials
      const setModelRes = await pair.client.callTool({
        name: 'update_settings',
        arguments: {
          scope: 'workspace',
          workspace: workspaceDir,
          refineModel: 'gemini-nano-banana-2.1',
          theme: 'dark',
          toolbarLayout: 'scroll',
        },
      });
      assert.ok(!setModelRes.isError);
      assert.equal(setModelRes.structuredContent.effective.refineModel, 'gemini-nano-banana-2.1');
      assert.equal(setModelRes.structuredContent.effective.theme, 'dark');
      assert.equal(setModelRes.structuredContent.effective.toolbarLayout, 'scroll');

      const getSettingsRes = await pair.client.callTool({
        name: 'get_settings',
        arguments: { scope: 'effective', workspace: workspaceDir },
      });
      assert.ok(!getSettingsRes.isError);
      const settingsJson = JSON.stringify(getSettingsRes.structuredContent);
      assert.equal(settingsJson.includes('env_path'), false);
      assert.equal(settingsJson.includes('apiKey'), false);
      assert.equal(settingsJson.includes('GEMINI_API_KEY'), false);
      assert.equal(getSettingsRes.structuredContent.settings.refineModel, 'gemini-nano-banana-2.1');

      // 9. refine_layer: uses workspace refineModel and writes to a NEW top layer
      const layersBeforeRefine = (
        await pair.client.callTool({ name: 'get_canvas', arguments: { workspace: workspaceDir } })
      ).structuredContent.layers.length;
      const refineRes = await pair.client.callTool({
        name: 'refine_layer',
        arguments: {
          workspace: workspaceDir,
          preset: 'watercolor',
          prompt: 'soft pastel strokes',
          faithfulness: 'balanced',
        },
      });
      assert.ok(!refineRes.isError, refineRes.content?.[0]?.text);
      assert.equal(refineRes.structuredContent.model, 'gemini-nano-banana-2.1');
      assert.equal(refineRes.structuredContent.document.layers.length, layersBeforeRefine + 1);
      assert.equal(refineCalls[0].model, 'gemini-nano-banana-2.1');
      assert.equal(refineCalls[0].faithfulness, 'balanced');
      assert.ok(fs.existsSync(refineRes.structuredContent.staged.filePath));

      // 10. export_image across png, jpeg, webp, psd + region crop
      for (const fmt of ['png', 'jpeg', 'webp', 'psd']) {
        const exp = await pair.client.callTool({
          name: 'export_image',
          arguments: {
            workspace: workspaceDir,
            format: fmt,
            ...(fmt !== 'psd' ? { region: { x: 0, y: 0, w: 120, h: 90 } } : {}),
          },
        });
        assert.ok(!exp.isError, `export_image ${fmt} failed: ${exp.content?.[0]?.text}`);
        assert.ok(fs.existsSync(exp.structuredContent.filePath));
        assert.ok(exp.structuredContent.resourceUri.startsWith('paint-studio://staged/'));
        const bytes = fs.readFileSync(exp.structuredContent.filePath);
        if (fmt === 'png') assert.equal(bytes[0], 0x89);
        if (fmt === 'jpeg') assert.equal(bytes[0], 0xff);
        if (fmt === 'webp') assert.equal(bytes.toString('ascii', 8, 12), 'WEBP');
        if (fmt === 'psd') assert.equal(bytes.toString('ascii', 0, 4), '8BPS');
      }

      // 11. undo_redo: undo 2 steps, then redo 1 step
      const countBeforeUndo = (
        await pair.client.callTool({ name: 'get_canvas', arguments: { workspace: workspaceDir } })
      ).structuredContent.layers.length;
      const undoRes = await pair.client.callTool({
        name: 'undo_redo',
        arguments: { workspace: workspaceDir, action: 'undo', steps: 2 },
      });
      assert.ok(!undoRes.isError);
      assert.equal(undoRes.structuredContent.stepsApplied, 2);
      assert.equal(undoRes.structuredContent.document.layers.length, countBeforeUndo - 1);

      const redoRes = await pair.client.callTool({
        name: 'undo_redo',
        arguments: { workspace: workspaceDir, action: 'redo', steps: 1 },
      });
      assert.ok(!redoRes.isError);
      assert.equal(redoRes.structuredContent.stepsApplied, 1);

      // 12. resize_canvas (crop + scale)
      const resized = await pair.client.callTool({
        name: 'resize_canvas',
        arguments: { workspace: workspaceDir, width: 400, height: 300, mode: 'crop', anchor: 'center' },
      });
      assert.ok(!resized.isError);
      assert.equal(resized.structuredContent.width, 400);
      assert.equal(resized.structuredContent.height, 300);

      // 13. save_document: workspace-contained PSD + clears dirty + rejects outside escape
      const escapeSave = await pair.client.callTool({
        name: 'save_document',
        arguments: { workspace: workspaceDir, path: path.join(outsideDir, 'escape.psd') },
      });
      assert.equal(escapeSave.isError, true, 'save_document must reject paths outside workspace');

      const savedPsd = await pair.client.callTool({
        name: 'save_document',
        arguments: { workspace: workspaceDir, directory: 'out', filename: 'hero-cat.psd', format: 'psd' },
      });
      assert.ok(!savedPsd.isError, savedPsd.content?.[0]?.text);
      assert.ok(fs.existsSync(savedPsd.structuredContent.path));
      assert.equal(savedPsd.structuredContent.document.dirty, false);
      assert.equal(
        fs.readFileSync(savedPsd.structuredContent.path).subarray(0, 4).toString('ascii'),
        '8BPS'
      );

      // Unsaved-draft guard on open_paint_studio: edit -> re-call open_paint_studio on same target -> keeps dirty edits
      await pair.client.callTool({
        name: 'add_layer',
        arguments: { workspace: workspaceDir, name: 'Unsaved Top Layer' },
      });
      const countDirty = (
        await pair.client.callTool({ name: 'get_canvas', arguments: { workspace: workspaceDir } })
      ).structuredContent.layers.length;
      const reopenSame = await pair.client.callTool({
        name: 'open_paint_studio',
        arguments: { workspace: workspaceDir, target: 'out/hero-cat.psd' },
      });
      assert.ok(!reopenSame.isError);
      assert.equal(
        reopenSame.structuredContent.document.layers.length,
        countDirty,
        'open_paint_studio must not clobber dirty unsaved edits to the same active file'
      );
    } finally {
      await pair.close();
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test('isolates concurrent workspaces (primary repo, linked worktree, and unbound) on one MCP server with bounded LRU eviction', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-ws-isolation-'));
    const dataDir = path.join(tempRoot, 'data');
    const primaryRepo = path.join(tempRoot, 'repo-main');
    const linkedWorktree = path.join(tempRoot, 'repo-wt-feat');
    const thirdWorkspace = path.join(tempRoot, 'repo-third');
    const primaryGitDir = path.join(primaryRepo, '.git');
    const wtGitDir = path.join(primaryGitDir, 'worktrees', 'feat-isolation');

    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(wtGitDir, { recursive: true });
    fs.mkdirSync(linkedWorktree, { recursive: true });
    fs.mkdirSync(thirdWorkspace, { recursive: true });
    fs.writeFileSync(path.join(primaryGitDir, 'HEAD'), 'ref: refs/heads/main\n', 'utf-8');
    fs.writeFileSync(path.join(wtGitDir, 'HEAD'), 'ref: refs/heads/feat/isolation\n', 'utf-8');
    fs.writeFileSync(path.join(wtGitDir, 'commondir'), '../..\n', 'utf-8');
    fs.writeFileSync(path.join(linkedWorktree, '.git'), `gitdir: ${wtGitDir}\n`, 'utf-8');

    // Bounded registry cap of 3 (unbound + 2 workspaces) to also test LRU eviction
    const pair = await connectPair({ dataDir, maxDocumentStores: 3 }, UI_CLIENT_CAPABILITIES);
    try {
      // 1. Open unbound with explicit 1024x1024 dimensions
      const openUnbound = await pair.client.callTool({
        name: 'open_paint_studio',
        arguments: { width: 1024, height: 1024 },
      });
      assert.ok(!openUnbound.isError);
      assert.equal(openUnbound.structuredContent.document.width, 1024);
      assert.equal(openUnbound.structuredContent.document.height, 1024);

      // 2. Create distinct canvases in primary repo and linked Git worktree
      const openPrimary = await pair.client.callTool({
        name: 'open_paint_studio',
        arguments: { workspace: primaryRepo },
      });
      assert.ok(!openPrimary.isError);
      assert.equal(openPrimary.structuredContent.worktree?.kind, 'primary');

      const openWt = await pair.client.callTool({
        name: 'open_paint_studio',
        arguments: { workspace: linkedWorktree },
      });
      assert.ok(!openWt.isError);
      assert.equal(openWt.structuredContent.worktree?.kind, 'linked');
      assert.equal(openWt.structuredContent.worktree?.branch, 'feat/isolation');

      await pair.client.callTool({
        name: 'create_canvas',
        arguments: { workspace: primaryRepo, width: 400, height: 300, name: 'primary-doc' },
      });
      await pair.client.callTool({
        name: 'add_layer',
        arguments: { workspace: primaryRepo, name: 'Primary Layer A' },
      });
      await pair.client.callTool({
        name: 'add_layer',
        arguments: { workspace: primaryRepo, name: 'Primary Layer B' },
      });

      await pair.client.callTool({
        name: 'create_canvas',
        arguments: { workspace: linkedWorktree, width: 640, height: 480, name: 'worktree-doc' },
      });
      await pair.client.callTool({
        name: 'add_layer',
        arguments: { workspace: linkedWorktree, name: 'Worktree Only Layer' },
      });

      // Undo inside linked worktree must NOT touch primary repo or unbound
      const wtUndo = await pair.client.callTool({
        name: 'undo_redo',
        arguments: { workspace: linkedWorktree, action: 'undo', steps: 1 },
      });
      assert.ok(!wtUndo.isError);
      assert.equal(wtUndo.structuredContent.document.layers.length, 1);

      // Verify all 3 scopes remain 100% isolated via get_canvas
      const primaryMeta = (
        await pair.client.callTool({ name: 'get_canvas', arguments: { workspace: primaryRepo } })
      ).structuredContent;
      const wtMeta = (
        await pair.client.callTool({ name: 'get_canvas', arguments: { workspace: linkedWorktree } })
      ).structuredContent;
      const unboundMeta = (
        await pair.client.callTool({ name: 'get_canvas', arguments: {} })
      ).structuredContent;

      assert.equal(primaryMeta.name, 'primary-doc');
      assert.equal(primaryMeta.width, 400);
      assert.equal(primaryMeta.height, 300);
      assert.equal(primaryMeta.layers.length, 3);
      assert.equal(primaryMeta.undoDepth, 2);

      assert.equal(wtMeta.name, 'worktree-doc');
      assert.equal(wtMeta.width, 640);
      assert.equal(wtMeta.height, 480);
      assert.equal(wtMeta.layers.length, 1);
      assert.equal(wtMeta.redoDepth, 1);

      assert.equal(unboundMeta.width, 1024);
      assert.equal(unboundMeta.height, 1024);
      assert.equal(unboundMeta.layers.length, 1);

      // Verify loopback /api/doc/snapshot scopes by workspace query/header too
      const { origin, token } = pair.serverCtx.loopback;
      const snapPrimary = await fetch(
        `${origin}/api/doc/snapshot?workspace=${encodeURIComponent(primaryRepo)}`,
        { headers: { 'X-Paint-Studio-Token': token } }
      );
      assert.equal(snapPrimary.status, 200);
      assert.equal(decodeURIComponent(snapPrimary.headers.get('X-Doc-Name') || ''), 'primary-doc');

      const snapWt = await fetch(
        `${origin}/api/doc/snapshot?workspace=${encodeURIComponent(linkedWorktree)}`,
        { headers: { 'X-Paint-Studio-Token': token } }
      );
      assert.equal(snapWt.status, 200);
      assert.equal(decodeURIComponent(snapWt.headers.get('X-Doc-Name') || ''), 'worktree-doc');

      const snapUnbound = await fetch(`${origin}/api/doc/snapshot`, {
        headers: { 'X-Paint-Studio-Token': token },
      });
      assert.equal(snapUnbound.status, 200);
      assert.equal(decodeURIComponent(snapUnbound.headers.get('X-Doc-Name') || ''), 'Untitled');

      // Touching a 3rd workspace evicts the oldest non-unbound store (primaryRepo) while keeping registry bounded at 3
      await pair.client.callTool({
        name: 'create_canvas',
        arguments: { workspace: thirdWorkspace, width: 200, height: 200, name: 'third-doc' },
      });
      assert.equal(pair.serverCtx.documentRegistry.size, 3);
      assert.equal(pair.serverCtx.documentRegistry.has(''), true, 'unbound store should be retained');
      assert.equal(
        pair.serverCtx.documentRegistry.has(fs.realpathSync(primaryRepo)),
        false,
        'oldest workspace store should be evicted when registry exceeds maxDocumentStores'
      );
    } finally {
      await pair.close();
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
