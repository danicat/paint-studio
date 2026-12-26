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
  'manage_document',
  'open_paint_studio',
  'refine_layer',
  'resize_canvas',
  'sample_pixels',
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

describe('Phase 2 Host Agent 19-Tool Surface: Headless Multi-Step Workflows', () => {
  test('exposes exact 19 model-visible tools and excludes UI-only tools', async () => {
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

  test('TB-0118: draw_shapes brush, pencil, erase_stroke, and opacity-aware fill in one atomic undo step', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-tb0118-draw-'));
    const pair = await connectPair({ dataDir: tempDir }, {});
    try {
      await pair.client.callTool({
        name: 'create_canvas',
        arguments: { width: 120, height: 100, background: 'white', name: 'stroke-test' },
      });

      // Test opacity-aware fill over white background (red @ 0.5 -> #FF8080, alpha 255)
      const baseLayerId = (await pair.client.callTool({ name: 'get_canvas', arguments: {} }))
        .structuredContent.layers[0].id;
      const fillRes = await pair.client.callTool({
        name: 'draw_shapes',
        arguments: {
          layerId: baseLayerId,
          ops: [{ type: 'fill', x: 5, y: 5, color: '#FF0000', opacity: 0.5, tolerance: 10 }],
        },
      });
      assert.ok(!fillRes.isError);
      const fillSample = (
        await pair.client.callTool({
          name: 'sample_pixels',
          arguments: { points: [{ x: 10, y: 10 }] },
        })
      ).structuredContent.samples[0];
      assert.equal(fillSample.rgba[0], 255);
      assert.ok(fillSample.rgba[1] >= 126 && fillSample.rgba[1] <= 129, `expected ~128 G, got ${fillSample.rgba[1]}`);
      assert.ok(fillSample.rgba[2] >= 126 && fillSample.rgba[2] <= 129, `expected ~128 B, got ${fillSample.rgba[2]}`);
      assert.equal(fillSample.rgba[3], 255);

      // Single atomic draw_shapes call with brush + pencil + erase_stroke on a fresh layer
      const undoBefore = (await pair.client.callTool({ name: 'get_canvas', arguments: {} }))
        .structuredContent.undoDepth;
      const strokeRes = await pair.client.callTool({
        name: 'draw_shapes',
        arguments: {
          layerName: 'Strokes',
          ops: [
            // Smooth quadratic midpoint brush curve (blue, semi-transparent 0.5)
            {
              type: 'brush',
              color: '#0000FF',
              size: 10,
              opacity: 0.5,
              points: [
                { x: 15, y: 20 },
                { x: 55, y: 60 },
                { x: 95, y: 20 },
              ],
            },
            // Hard-edged integer-snapped Bresenham 1px green diagonal pencil line
            {
              type: 'pencil',
              color: '#00FF00',
              size: 1,
              opacity: 1,
              points: [
                { x: 10.7, y: 80.3 },
                { x: 30.2, y: 90.9 },
              ],
            },
            // Solid orange block then round destination-out erase_stroke cutting through its center
            { type: 'rect', x: 70, y: 60, width: 40, height: 30, fill: '#FF8800' },
            {
              type: 'erase_stroke',
              size: 10,
              opacity: 1,
              points: [
                { x: 78, y: 75 },
                { x: 102, y: 75 },
              ],
            },
          ],
        },
      });
      assert.ok(!strokeRes.isError);
      const strokesLayerId = strokeRes.structuredContent.layer.id;
      assert.equal(strokeRes.structuredContent.document.undoDepth, undoBefore + 1);

      // Verify single-layer samples on Strokes layer
      const layerSamples = (
        await pair.client.callTool({
          name: 'sample_pixels',
          arguments: {
            layerId: strokesLayerId,
            points: [
              { x: 15, y: 20 }, // brush start: blue with ~0.5 alpha (no double-blending!)
              { x: 10, y: 80 }, // pencil start (integer snapped from 10.7, 80.3): pure #00FF00 alpha=255
              { x: 30, y: 90 }, // pencil end: pure #00FF00 alpha=255
              { x: 90, y: 75 }, // inside erase_stroke path: erased to alpha=0
              { x: 72, y: 62 }, // orange rect corner untouched by erase_stroke: opaque #FF8800
            ],
          },
        })
      ).structuredContent.samples;

      assert.equal(layerSamples[0].hex, '#0000FF');
      assert.ok(layerSamples[0].rgba[3] >= 125 && layerSamples[0].rgba[3] <= 130, `expected single-pass ~128 alpha, got ${layerSamples[0].rgba[3]}`);
      assert.equal(layerSamples[1].hex, '#00FF00');
      assert.equal(layerSamples[1].rgba[3], 255);
      assert.equal(layerSamples[2].hex, '#00FF00');
      assert.equal(layerSamples[2].rgba[3], 255);
      assert.equal(layerSamples[3].rgba[3], 0, 'erase_stroke must clear pixels to transparent');
      assert.equal(layerSamples[4].hex, '#FF8800');
      assert.equal(layerSamples[4].rgba[3], 255);

      // Verify anti-aliasing exists on brush edge (fractional alpha between 1..254)
      const strokesBuf = pair.serverCtx.documentStore.layers.find((l) => l.id === strokesLayerId).rgba;
      let hasAntiAliasedEdge = false;
      for (let y = 10; y < 55; y++) {
        for (let x = 10; x < 105; x++) {
          const a = strokesBuf[(y * 120 + x) * 4 + 3];
          if (a > 0 && a < 120) {
            hasAntiAliasedEdge = true;
            break;
          }
        }
        if (hasAntiAliasedEdge) break;
      }
      assert.equal(hasAntiAliasedEdge, true, 'brush stroke must produce smooth anti-aliased edge coverage');

      // Verify pencil stroke has strictly hard-edged binary alpha (only 0 or 255 around y=78..93, x=8..33)
      for (let y = 78; y <= 93; y++) {
        for (let x = 8; x <= 33; x++) {
          const a = strokesBuf[(y * 120 + x) * 4 + 3];
          assert.ok(a === 0 || a === 255, `pencil pixel (${x},${y}) must be hard-edged, got alpha=${a}`);
        }
      }

      // One atomic undo removes the entire batched draw_shapes call
      const undoRes = await pair.client.callTool({
        name: 'undo_redo',
        arguments: { action: 'undo', steps: 1 },
      });
      assert.ok(!undoRes.isError);
      assert.equal(undoRes.structuredContent.document.layers.length, 1);
    } finally {
      await pair.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('TB-0118: sample_pixels composite, single-layer, region bounding box & dominant/average hex without staging files', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-tb0118-sample-'));
    const pair = await connectPair({ dataDir: tempDir }, {});
    try {
      await pair.client.callTool({
        name: 'create_canvas',
        arguments: { width: 100, height: 80, background: 'transparent', name: 'sample-doc' },
      });
      const baseId = (await pair.client.callTool({ name: 'get_canvas', arguments: {} }))
        .structuredContent.layers[0].id;
      await pair.client.callTool({
        name: 'draw_shapes',
        arguments: {
          layerId: baseId,
          ops: [{ type: 'rect', x: 0, y: 0, width: 100, height: 80, fill: '#102030' }],
        },
      });
      const topLayerRes = await pair.client.callTool({
        name: 'draw_shapes',
        arguments: {
          layerName: 'Sprite',
          ops: [
            { type: 'rect', x: 20, y: 15, width: 20, height: 10, fill: '#E11D48' },
            { type: 'rect', x: 40, y: 15, width: 5, height: 10, fill: '#3B82F6' },
          ],
        },
      });
      const topId = topLayerRes.structuredContent.layer.id;
      const revBefore = topLayerRes.structuredContent.document.revision;
      const stagedBefore = pair.serverCtx.stagedStore.list().length;

      // Composite + region query
      const compRes = await pair.client.callTool({
        name: 'sample_pixels',
        arguments: {
          points: [
            { x: 5, y: 5 },
            { x: 25, y: 20 },
          ],
        },
      });
      assert.ok(!compRes.isError);
      assert.equal(compRes.structuredContent.scope, 'composite');
      assert.equal(compRes.structuredContent.samples[0].hex, '#102030');
      assert.equal(compRes.structuredContent.samples[1].hex, '#E11D48');
      assert.deepEqual(compRes.structuredContent.samples[1].rgba, [225, 29, 72, 255]);
      assert.equal(compRes.structuredContent.samples[1].alpha, 1);

      // Single-layer + region bounding box & dominant/average hex
      const layerRes = await pair.client.callTool({
        name: 'sample_pixels',
        arguments: {
          layerId: topId,
          points: [
            { x: 5, y: 5 },
            { x: 42, y: 20 },
          ],
          region: { x: 10, y: 10, w: 50, h: 30 },
        },
      });
      assert.ok(!layerRes.isError);
      assert.equal(layerRes.structuredContent.scope, 'layer');
      assert.equal(layerRes.structuredContent.samples[0].alpha, 0);
      assert.equal(layerRes.structuredContent.samples[1].hex, '#3B82F6');
      assert.deepEqual(layerRes.structuredContent.region.boundingBox, { x: 20, y: 15, w: 25, h: 10 });
      assert.equal(layerRes.structuredContent.region.dominantHex, '#E11D48');
      assert.ok(typeof layerRes.structuredContent.region.averageHex === 'string');

      // Strictly read-only: zero revision bump, zero PNGs staged
      const metaAfter = (await pair.client.callTool({ name: 'get_canvas', arguments: {} }))
        .structuredContent;
      assert.equal(metaAfter.revision, revBefore);
      assert.equal(pair.serverCtx.stagedStore.list().length, stagedBefore);

      // Out-of-bounds point fails fast with error
      const oobRes = await pair.client.callTool({
        name: 'sample_pixels',
        arguments: { points: [{ x: 150, y: 10 }] },
      });
      assert.equal(oobRes.isError, true);
    } finally {
      await pair.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('TB-0118: edit_region(action: "move") moves overlapping same-layer regions cleanly without wiping pixels', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-tb0118-move-'));
    const pair = await connectPair({ dataDir: tempDir }, {});
    try {
      await pair.client.callTool({
        name: 'create_canvas',
        arguments: { width: 100, height: 100, background: 'transparent', name: 'move-doc' },
      });
      const layerId = (await pair.client.callTool({ name: 'get_canvas', arguments: {} }))
        .structuredContent.layers[0].id;
      await pair.client.callTool({
        name: 'draw_shapes',
        arguments: {
          layerId,
          ops: [
            { type: 'rect', x: 10, y: 10, width: 20, height: 30, fill: '#EF4444' },
            { type: 'rect', x: 30, y: 10, width: 20, height: 30, fill: '#10B981' },
          ],
        },
      });

      // Move 40x30 rect from (10,10) to (25,20) — heavily overlaps original (25..50, 20..40)!
      const moveRes = await pair.client.callTool({
        name: 'edit_region',
        arguments: {
          action: 'move',
          layerId,
          region: { x: 10, y: 10, w: 40, h: 30 },
          destX: 25,
          destY: 20,
        },
      });
      assert.ok(!moveRes.isError);
      assert.deepEqual(moveRes.structuredContent.dest, { x: 25, y: 20 });

      const samples = (
        await pair.client.callTool({
          name: 'sample_pixels',
          arguments: {
            layerId,
            points: [
              { x: 12, y: 12 }, // old non-overlapping source -> erased (alpha 0)
              { x: 30, y: 25 }, // overlapping region: moved left half (red #EF4444) MUST NOT be wiped!
              { x: 48, y: 25 }, // overlapping region: moved right half (green #10B981) MUST NOT be wiped!
              { x: 60, y: 45 }, // new non-overlapping destination: moved right half (green #10B981)
            ],
          },
        })
      ).structuredContent.samples;

      assert.equal(samples[0].alpha, 0, 'original non-overlapping area must be erased');
      assert.equal(samples[1].hex, '#EF4444', 'overlapping moved left half must remain intact');
      assert.equal(samples[1].alpha, 1);
      assert.equal(samples[2].hex, '#10B981', 'overlapping moved right half must remain intact');
      assert.equal(samples[2].alpha, 1);
      assert.equal(samples[3].hex, '#10B981', 'non-overlapping destination must contain moved pixels');
      assert.equal(samples[3].alpha, 1);

      // Single undo restores exact pre-move pixels
      await pair.client.callTool({ name: 'undo_redo', arguments: { action: 'undo', steps: 1 } });
      const restored = (
        await pair.client.callTool({
          name: 'sample_pixels',
          arguments: { layerId, points: [{ x: 12, y: 12 }, { x: 60, y: 45 }] },
        })
      ).structuredContent.samples;
      assert.equal(restored[0].hex, '#EF4444');
      assert.equal(restored[1].alpha, 0);
    } finally {
      await pair.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('TB-0118: add_layer (x, y, fit modes including expand_canvas anchored at 0,0) and update_layer(active: true)', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-tb0118-place-'));
    const dataDir = path.join(tempRoot, 'data');
    const wsDir = path.join(tempRoot, 'ws');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(wsDir, { recursive: true });
    const smallPngPath = path.join(wsDir, 'small-20x10.png');
    const bigPngPath = path.join(wsDir, 'big-160x120.png');
    fs.writeFileSync(smallPngPath, makeSolidPng(20, 10, 0, 128, 255, 255));
    fs.writeFileSync(bigPngPath, makeSolidPng(160, 120, 240, 180, 20, 255));

    const pair = await connectPair({ dataDir }, {});
    try {
      await pair.client.callTool({
        name: 'create_canvas',
        arguments: { workspace: wsDir, width: 100, height: 80, background: 'white', name: 'place-doc' },
      });
      const baseLayerId = (
        await pair.client.callTool({ name: 'get_canvas', arguments: { workspace: wsDir } })
      ).structuredContent.layers[0].id;
      // Draw a red anchor marker at (4, 4, 12x12) on Layer 1 to verify expand_canvas never stretches/shifts it
      await pair.client.callTool({
        name: 'draw_shapes',
        arguments: {
          workspace: wsDir,
          layerId: baseLayerId,
          ops: [{ type: 'rect', x: 4, y: 4, width: 12, height: 12, fill: '#DC2626' }],
        },
      });

      // 1. Explicit (x, y) placement with fit="crop"
      const placedRes = await pair.client.callTool({
        name: 'add_layer',
        arguments: { workspace: wsDir, name: 'Placed', imagePath: smallPngPath, x: 30, y: 25, fit: 'crop' },
      });
      assert.ok(!placedRes.isError);
      const placedLayerId = placedRes.structuredContent.layer.id;
      const placedSamples = (
        await pair.client.callTool({
          name: 'sample_pixels',
          arguments: {
            workspace: wsDir,
            layerId: placedLayerId,
            points: [
              { x: 29, y: 25 },
              { x: 35, y: 30 },
              { x: 50, y: 30 },
            ],
          },
        })
      ).structuredContent.samples;
      assert.equal(placedSamples[0].alpha, 0);
      assert.equal(placedSamples[1].hex, '#0080FF');
      assert.equal(placedSamples[2].alpha, 0);

      // 2. fit="center" centers 20x10 inside 100x80 -> x=40, y=35
      const centerRes = await pair.client.callTool({
        name: 'add_layer',
        arguments: { workspace: wsDir, name: 'Centered', imagePath: smallPngPath, fit: 'center' },
      });
      assert.ok(!centerRes.isError);
      assert.deepEqual(centerRes.structuredContent.placement, { x: 40, y: 35, width: 20, height: 10, fit: 'center' });

      // 3. fit="contain" scales 20x10 (2:1 aspect) into 100x80 -> 100x50 centered at (0, 15)
      const containRes = await pair.client.callTool({
        name: 'add_layer',
        arguments: { workspace: wsDir, name: 'Contained', imagePath: smallPngPath, fit: 'contain' },
      });
      assert.ok(!containRes.isError);
      assert.deepEqual(containRes.structuredContent.placement, { x: 0, y: 15, width: 100, height: 50, fit: 'contain' });

      // 4. fit="cover" scales 20x10 (2:1 aspect) to cover 100x80 -> 160x80 centered at (-30, 0)
      const coverRes = await pair.client.callTool({
        name: 'add_layer',
        arguments: { workspace: wsDir, name: 'Covered', imagePath: smallPngPath, fit: 'cover' },
      });
      assert.ok(!coverRes.isError);
      assert.deepEqual(coverRes.structuredContent.placement, { x: -30, y: 0, width: 160, height: 80, fit: 'cover' });

      // 5. fit="expand_canvas" expands 100x80 -> 160x120 while keeping Layer 1 marker anchored at (4,4,12x12)!
      const expandRes = await pair.client.callTool({
        name: 'add_layer',
        arguments: { workspace: wsDir, name: 'Expanded', imagePath: bigPngPath, fit: 'expand_canvas' },
      });
      assert.ok(!expandRes.isError);
      assert.equal(expandRes.structuredContent.document.width, 160);
      assert.equal(expandRes.structuredContent.document.height, 120);

      const baseAfterExpand = (
        await pair.client.callTool({
          name: 'sample_pixels',
          arguments: {
            workspace: wsDir,
            layerId: baseLayerId,
            points: [
              { x: 10, y: 10 }, // red anchor still at (4..15, 4..15)
              { x: 17, y: 10 }, // NOT stretched past x=16 -> still white background
              { x: 140, y: 100 }, // expanded area on old layer -> transparent
            ],
          },
        })
      ).structuredContent.samples;
      assert.equal(baseAfterExpand[0].hex, '#DC2626');
      assert.equal(baseAfterExpand[1].hex, '#FFFFFF');
      assert.equal(baseAfterExpand[2].alpha, 0);

      // Single undo restores canvas back to 100x80!
      const undoExpand = await pair.client.callTool({
        name: 'undo_redo',
        arguments: { workspace: wsDir, action: 'undo', steps: 1 },
      });
      assert.equal(undoExpand.structuredContent.document.width, 100);
      assert.equal(undoExpand.structuredContent.document.height, 80);

      // 6. update_layer(active: true) switches activeLayerId and undo restores previous activeLayerId
      const prevActiveId = (
        await pair.client.callTool({ name: 'get_canvas', arguments: { workspace: wsDir } })
      ).structuredContent.activeLayerId;
      assert.notEqual(prevActiveId, baseLayerId);

      const activateRes = await pair.client.callTool({
        name: 'update_layer',
        arguments: { workspace: wsDir, layerId: baseLayerId, active: true },
      });
      assert.ok(!activateRes.isError);
      assert.equal(activateRes.structuredContent.activeLayerId, baseLayerId);
      assert.equal(activateRes.structuredContent.document.activeLayerId, baseLayerId);

      const undoActivate = await pair.client.callTool({
        name: 'undo_redo',
        arguments: { workspace: wsDir, action: 'undo', steps: 1 },
      });
      assert.equal(undoActivate.structuredContent.document.activeLayerId, prevActiveId);
    } finally {
      await pair.close();
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test('TB-0119: manage_document (open .gif/.png, rename, list_files, restore_draft, discard_draft), secret-free readiness/test_model, .env MODEL sync, and settings.json isolation', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-tb0119-'));
    const dataDir = path.join(tempRoot, 'data');
    const wsDir = path.join(tempRoot, 'ws');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(wsDir, { recursive: true });

    // Seed a legacy preferences.json that MUST be strictly ignored (zero legacy fallback!)
    fs.writeFileSync(
      path.join(dataDir, 'preferences.json'),
      JSON.stringify({ theme: 'light', refineModel: 'legacy-should-be-ignored' }),
      'utf-8'
    );

    // Seed .env with a MODEL override + API key (secret must NEVER leak in tool responses)
    fs.writeFileSync(
      path.join(dataDir, '.env'),
      'GEMINI_API_KEY=AIzaSyTB0119SuperSecretKeyValue123456\nMODEL=gemini-3.1-flash-lite-image\n',
      { mode: 0o600 }
    );

    // Create a valid 2x2 GIF89a image:
    // Palette: [0]=red (#FF0000), [1]=green (#00FF00), [2]=blue (#0000FF), [3]=transparent
    // Pixels: (0,0)=red, (1,0)=green, (0,1)=blue, (1,1)=transparent
    const sampleGif = Buffer.from([
      0x47, 0x49, 0x46, 0x38, 0x39, 0x61, // GIF89a
      0x02, 0x00, 0x02, 0x00,             // width=2, height=2
      0x91, 0x00, 0x00,                   // GCT flag=1, size=4 colors
      0xff, 0x00, 0x00,                   // color 0: red
      0x00, 0xff, 0x00,                   // color 1: green
      0x00, 0x00, 0xff,                   // color 2: blue
      0x00, 0x00, 0x00,                   // color 3: transparent
      0x21, 0xf9, 0x04, 0x01, 0x00, 0x00, 0x03, 0x00, // GCE: transparent index = 3
      0x2c, 0x00, 0x00, 0x00, 0x00, 0x02, 0x00, 0x02, 0x00, 0x00, // Image Descriptor 2x2
      0x02,                               // LZW min code size = 2
      0x03,                               // 3 data bytes
      // Codes (LSB-first): clear(4,3b), 0(3b), 1(3b->next=7), 2(3b->next=8,codeSize=4), 3(4b), eoi(5,4b)
      // byte0=0b01_000_100=0x44, byte1=0b0011_010_0=0x34, byte2=0b0000_0101=0x05
      0x44, 0x34, 0x05,
      0x00,                               // block terminator
      0x3b,                               // GIF trailer
    ]);
    fs.writeFileSync(path.join(wsDir, 'sprite.gif'), sampleGif);
    fs.writeFileSync(path.join(wsDir, 'banner.png'), makeSolidPng(32, 16, 12, 34, 56, 255));

    const probedModels = [];
    const pair = await connectPair(
      {
        dataDir,
        modelProbe: async (modelId) => {
          probedModels.push(modelId);
          if (modelId === 'bad-model') {
            const err = new Error('Model not found');
            err.status = 404;
            throw err;
          }
          return { name: `models/${modelId}` };
        },
      },
      {}
    );

    try {
      // 1. Verify legacy preferences.json is IGNORED and .env MODEL is reconciled in get_settings & get_canvas
      const initialSettings = await pair.client.callTool({
        name: 'get_settings',
        arguments: { workspace: wsDir },
      });
      assert.ok(!initialSettings.isError);
      assert.equal(initialSettings.structuredContent.effective.theme, 'host', 'must ignore legacy preferences.json');
      assert.equal(
        initialSettings.structuredContent.effective.refineModel,
        'gemini-3.1-flash-lite-image',
        'must reflect .env MODEL override consistently with refine_layer'
      );
      assert.equal(initialSettings.structuredContent.envModel, 'gemini-3.1-flash-lite-image');
      assert.equal(initialSettings.structuredContent.auth.configured, true);
      assert.equal(initialSettings.structuredContent.auth.backend, 'gemini_api');
      assert.equal(initialSettings.structuredContent.globalPath, path.join(dataDir, 'settings.json'));
      assert.equal(
        JSON.stringify(initialSettings.structuredContent).includes('AIzaSyTB0119SuperSecretKeyValue123456'),
        false,
        'API secret must NEVER appear in get_settings output'
      );

      // Updating theme must persist ONLY to settings.json and MUST NOT shadow .env MODEL!
      const updateThemeRes = await pair.client.callTool({
        name: 'update_settings',
        arguments: { scope: 'global', workspace: wsDir, theme: 'dark', toolbarLayout: 'scroll' },
      });
      assert.ok(!updateThemeRes.isError);
      assert.equal(fs.existsSync(path.join(dataDir, 'settings.json')), true);
      assert.equal(
        updateThemeRes.structuredContent.effective.refineModel,
        'gemini-3.1-flash-lite-image',
        'updating theme must NOT stamp default refineModel and mask .env MODEL'
      );
      assert.ok(updateThemeRes.structuredContent.settingsRevision >= 1);

      // 2. Secret-free test_model probe on get_settings
      const probeOk = await pair.client.callTool({
        name: 'get_settings',
        arguments: { action: 'test_model', workspace: wsDir },
      });
      assert.ok(!probeOk.isError);
      assert.equal(probeOk.structuredContent.ok, true);
      assert.equal(probeOk.structuredContent.model, 'gemini-3.1-flash-lite-image');
      assert.deepEqual(probedModels, ['gemini-3.1-flash-lite-image']);
      assert.equal(
        JSON.stringify(probeOk.structuredContent).includes('AIzaSyTB0119SuperSecretKeyValue123456'),
        false
      );

      const probeBad = await pair.client.callTool({
        name: 'get_settings',
        arguments: { action: 'test_model', workspace: wsDir, model: 'bad-model' },
      });
      assert.equal(probeBad.isError, true);

      // 3. manage_document: list_files inside workspace
      const listRes = await pair.client.callTool({
        name: 'manage_document',
        arguments: { workspace: wsDir, action: 'list_files' },
      });
      assert.ok(!listRes.isError);
      const listedNames = listRes.structuredContent.entries.map((e) => e.name).sort();
      assert.deepEqual(listedNames, ['banner.png', 'sprite.gif']);

      // 4. manage_document: open .gif -> exact 2x2 RGBA pixels decoded natively!
      const openGifRes = await pair.client.callTool({
        name: 'manage_document',
        arguments: { workspace: wsDir, action: 'open', path: 'sprite.gif' },
      });
      assert.ok(!openGifRes.isError);
      assert.equal(openGifRes.structuredContent.document.width, 2);
      assert.equal(openGifRes.structuredContent.document.height, 2);
      assert.equal(openGifRes.structuredContent.document.name, 'sprite.gif');

      const gifPixels = (
        await pair.client.callTool({
          name: 'sample_pixels',
          arguments: {
            workspace: wsDir,
            points: [
              { x: 0, y: 0 },
              { x: 1, y: 0 },
              { x: 0, y: 1 },
              { x: 1, y: 1 },
            ],
          },
        })
      ).structuredContent.samples;
      assert.equal(gifPixels[0].hex, '#FF0000');
      assert.equal(gifPixels[1].hex, '#00FF00');
      assert.equal(gifPixels[2].hex, '#0000FF');
      assert.equal(gifPixels[3].alpha, 0, 'GIF transparent color index must decode to alpha=0');

      // 5. manage_document: rename active document
      const renameRes = await pair.client.callTool({
        name: 'manage_document',
        arguments: { workspace: wsDir, action: 'rename', name: 'Hero Sprite' },
      });
      assert.ok(!renameRes.isError);
      assert.equal(renameRes.structuredContent.document.name, 'Hero Sprite');

      // 6. Seed a scoped workspace unsaved draft -> verify get_canvas reports unsavedDraft + auth + uiDefaults
      const draftStore = pair.serverCtx.draftStore;
      const psdBuf = pair.serverCtx.documentRegistry.get(fs.realpathSync(wsDir)).serializeToPsd();
      draftStore.write(psdBuf, { documentName: 'Recovered Sketch', width: 2, height: 2, layerCount: 1 }, wsDir);

      const canvasMeta = (
        await pair.client.callTool({ name: 'get_canvas', arguments: { workspace: wsDir } })
      ).structuredContent;
      assert.equal(canvasMeta.auth.configured, true);
      assert.equal(canvasMeta.auth.backend, 'gemini_api');
      assert.equal(canvasMeta.unsavedDraft?.documentName, 'Recovered Sketch');
      assert.equal(canvasMeta.uiDefaults.theme, 'dark');
      assert.equal(canvasMeta.uiDefaults.toolbarLayout, 'scroll');
      assert.equal(canvasMeta.uiDefaults.refineModel, 'gemini-3.1-flash-lite-image');

      // 7. manage_document: restore_draft -> loads draft into canonical document; then discard_draft clears it
      await pair.client.callTool({
        name: 'create_canvas',
        arguments: { workspace: wsDir, width: 64, height: 64, name: 'Blank' },
      });
      const restoreRes = await pair.client.callTool({
        name: 'manage_document',
        arguments: { workspace: wsDir, action: 'restore_draft' },
      });
      assert.ok(!restoreRes.isError);
      assert.equal(restoreRes.structuredContent.document.name, 'Recovered Sketch');
      assert.equal(restoreRes.structuredContent.document.width, 2);
      assert.equal(restoreRes.structuredContent.document.dirty, true);

      const discardRes = await pair.client.callTool({
        name: 'manage_document',
        arguments: { workspace: wsDir, action: 'discard_draft' },
      });
      assert.ok(!discardRes.isError);
      assert.equal(discardRes.structuredContent.removed, true);
      const afterDiscardCanvas = (
        await pair.client.callTool({ name: 'get_canvas', arguments: { workspace: wsDir } })
      ).structuredContent;
      assert.equal(afterDiscardCanvas.unsavedDraft, null);
    } finally {
      await pair.close();
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
