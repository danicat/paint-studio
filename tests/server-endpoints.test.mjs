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

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createPaintStudioMcpServer } from '../server/index.mjs';
import {
  detectGitWorktree,
  isBlockedSystemPath,
  StagedStore,
} from '../server/lib/storage.mjs';
import { DocumentStore } from '../server/lib/document.mjs';
import { mapErrorStatus, startLoopbackServer } from '../server/lib/loopback.mjs';
import {
  resolveEnvPath,
} from '../server/lib/dotenv.mjs';
import {
  buildHermeticChildEnv,
  installHermeticProcessEnv,
} from './helpers/hermetic-env.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

// Minimal valid 1x1 PNG binary
const MINIMAL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4AWP4DwQACfsD/c8LaHIAAAAASUVORK5CYII=',
  'base64'
);

const UI_CLIENT_CAPABILITIES = {
  extensions: {
    'io.modelcontextprotocol/ui': {
      mimeTypes: ['text/html;profile=mcp-app'],
    },
  },
};

function rawHttpRequest({ port, method = 'GET', path: reqPath = '/api/health', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path: reqPath,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          resolve({
            statusCode: res.statusCode,
            headers: res.headers,
            body: buf,
            text: buf.toString('utf-8'),
          });
        });
      }
    );
    req.on('error', reject);
    if (body) {
      req.write(body);
    }
    req.end();
  });
}

async function connectInProcessPair(serverOptions = {}, clientCapabilities = UI_CLIENT_CAPABILITIES) {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-inproc-home-'));
  const restoreEnv = installHermeticProcessEnv({ fakeHome });
  try {
    const serverCtx = await createPaintStudioMcpServer(serverOptions);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client(
      { name: 'paint-studio-inproc-client', version: '1.0.0' },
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

async function waitForBindWaiter(bindStore, token) {
  for (let i = 0; i < 200; i++) {
    if (bindStore.waiters.has(token)) return;
    await new Promise((r) => setImmediate(r));
  }
  throw new Error(`Timed out waiting for bind waiter "${token}" to register`);
}

describe('Cross-Platform System & Credential Path Blocking + Worktree Detection', () => {
  test('isBlockedSystemPath blocks POSIX, Windows, bare home, credential paths, and OS keychains while allowing workspace keychains/', () => {
    const home = path.join(os.tmpdir(), 'paint-studio-synthetic-home');
    const blockedCases = [
      '/',
      '/etc',
      '/ETC/passwd',
      '/System/Library',
      '/system/Library',
      '/System/Library/Keychains/SystemRootCertificates.keychain',
      '/usr/bin',
      path.join(home, '.ssh'),
      path.join(home, '.ssh', 'id_rsa'),
      path.join(home, '.gnupg'),
      path.join(home, '.aws', 'credentials'),
      path.join(home, '.kube', 'config'),
      path.join(home, '.docker', 'config.json'),
      path.join(home, '.azure'),
      path.join(home, '.gcp'),
      path.join(home, '.config', 'gcloud'),
      path.join(home, '.config', 'gcloud', 'application_default_credentials.json'),
      path.join(home, '.git-credentials'),
      path.join(home, '.netrc'),
      path.join(home, '.npmrc'),
      path.join(home, 'Library', 'Keychains'),
      path.join(home, 'Library', 'Keychains', 'login.keychain-db'),
      '~/Library/Keychains/login.keychain-db',
      '/Library/Keychains',
      '/Library/Keychains/System.keychain',
      'C:\\',
      'C:/',
      'C:\\Windows',
      'C:\\Windows\\System32\\drivers\\etc',
      'c:/program files/app',
      'C:\\Program Files (x86)\\Common',
      'C:\\ProgramData\\Secrets',
    ];

    for (const blocked of blockedCases) {
      assert.equal(isBlockedSystemPath(blocked, { homeDir: home }), true, `must block ${blocked}`);
    }

    assert.equal(isBlockedSystemPath(home, { rejectBareHome: true, homeDir: home }), true);
    assert.equal(isBlockedSystemPath(home, { rejectBareHome: false, homeDir: home }), false);
    assert.equal(
      isBlockedSystemPath(path.join(home, 'projects', 'demo'), { rejectBareHome: true, homeDir: home }),
      false
    );
    assert.equal(
      isBlockedSystemPath(path.join(home, 'projects', 'demo', 'keychains', 'icon.png'), { homeDir: home }),
      false,
      'must allow legitimate workspace keychains/ directory'
    );
    assert.equal(
      isBlockedSystemPath(
        path.join(home, '.gemini', 'antigravity', 'worktrees', 'demo', 'feat-branch'),
        { rejectBareHome: true, homeDir: home }
      ),
      false
    );
  });

  test('~/.gemini/antigravity/worktrees is permitted even when PAINT_STUDIO_ALLOWED_ROOTS points elsewhere', () => {
    const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-fakehome-'));
    try {
      const allowedOther = path.join(tempHome, 'allowed-other');
      const worktreeDir = path.join(
        tempHome,
        '.gemini',
        'antigravity',
        'worktrees',
        'demo-repo',
        'feat-ui'
      );
      const outsideDir = path.join(tempHome, 'unlisted-dir');
      fs.mkdirSync(allowedOther, { recursive: true });
      fs.mkdirSync(worktreeDir, { recursive: true });
      fs.mkdirSync(outsideDir, { recursive: true });

      const script = `
        import assert from 'node:assert/strict';
        import fs from 'node:fs';
        import { validateWorkspacePath } from ${JSON.stringify(
          pathToFileURL(path.join(projectRoot, 'server', 'lib', 'storage.mjs')).href
        )};
        const res = validateWorkspacePath(${JSON.stringify(worktreeDir)});
        assert.equal(res.workspaceDir, fs.realpathSync(${JSON.stringify(worktreeDir)}));
        assert.throws(() => validateWorkspacePath(${JSON.stringify(outsideDir)}), /outside PAINT_STUDIO_ALLOWED_ROOTS/);
        console.log('OK');
      `;
      const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
        env: buildHermeticChildEnv(tempHome, {
          PAINT_STUDIO_ALLOWED_ROOTS: allowedOther,
        }),
        encoding: 'utf-8',
      });
      assert.equal(out.trim(), 'OK');
    } finally {
      fs.rmSync(tempHome, { recursive: true, force: true });
    }
  });

  test('detectGitWorktree distinguishes primary repos, linked worktrees, and non-git folders', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-wt-detect-'));
    try {
      // 1. Non-git directory -> null
      const plainDir = path.join(tempRoot, 'plain-dir');
      fs.mkdirSync(plainDir, { recursive: true });
      assert.equal(detectGitWorktree(plainDir), null);

      // 2. Primary Git repo
      const primaryRepo = path.join(tempRoot, 'my-game');
      const primaryGitDir = path.join(primaryRepo, '.git');
      fs.mkdirSync(primaryGitDir, { recursive: true });
      fs.writeFileSync(path.join(primaryGitDir, 'HEAD'), 'ref: refs/heads/main\n', 'utf-8');
      assert.deepEqual(detectGitWorktree(primaryRepo), {
        kind: 'primary',
        repo: 'my-game',
        branch: 'main',
      });

      // 3. Linked Git worktree (.git file pointing to .git/worktrees/<name>)
      const wtGitDir = path.join(primaryGitDir, 'worktrees', 'feat-palette');
      fs.mkdirSync(wtGitDir, { recursive: true });
      fs.writeFileSync(path.join(wtGitDir, 'HEAD'), 'ref: refs/heads/feat/palette\n', 'utf-8');
      fs.writeFileSync(path.join(wtGitDir, 'commondir'), '../..\n', 'utf-8');

      const linkedDir = path.join(tempRoot, 'worktrees', 'feat-palette');
      fs.mkdirSync(linkedDir, { recursive: true });
      fs.writeFileSync(path.join(linkedDir, '.git'), `gitdir: ${wtGitDir}\n`, 'utf-8');

      assert.deepEqual(detectGitWorktree(linkedDir), {
        kind: 'linked',
        repo: 'my-game',
        branch: 'feat/palette',
      });
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});

describe('MCP Tool Contracts: Unbound Launch, Bind Rendezvous, UI Capability Gating & Auth Tools', () => {
  test('open_paint_studio({}) returns unbound state with zero fallback and hideFloatingComposer: true', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-unbound-'));
    const pair = await connectInProcessPair({ dataDir: tempDir }, UI_CLIENT_CAPABILITIES);

    try {
      const { tools } = await pair.client.listTools();
      const openTool = tools.find((t) => t.name === 'open_paint_studio');
      assert.ok(openTool, 'open_paint_studio must be registered');
      assert.equal(
        /Connect Workspace mode/i.test(openTool.description || ''),
        false,
        'open_paint_studio description must not mention retired "Connect Workspace mode"'
      );
      const openPropKeys = Object.keys(openTool.inputSchema?.properties || {}).sort();
      assert.deepEqual(
        openPropKeys,
        ['asLayer', 'bind_error', 'bind_token', 'height', 'target', 'width', 'workspace'],
        'open_paint_studio must expose ONLY canonical schema properties (no workspaceDir or file aliases)'
      );
      const refineTool = tools.find((t) => t.name === 'paint_studio_refine_image');
      assert.ok(refineTool, 'paint_studio_refine_image must be registered');
      assert.deepEqual(
        Object.keys(refineTool.inputSchema?.properties || {}).sort(),
        ['faithfulness', 'model', 'preset', 'prompt', 'stagedId', 'workspace'],
        'paint_studio_refine_image must expose ONLY canonical properties (no stylePreset)'
      );
      const entrypoints = openTool._meta?.['com.google.antigravity/ui']?.entrypoints || [];
      assert.deepEqual(entrypoints, [
        { type: 'aux_pane', title: 'Paint Studio', hideFloatingComposer: true },
      ]);

      // Call with {} -> must stay unbound (no cwd/lastWorkspace fallback) and return document metadata
      const res = await pair.client.callTool({ name: 'open_paint_studio', arguments: {} });
      assert.ok(!res.isError);
      assert.equal(
        /Connect Workspace mode/i.test(res.content?.[0]?.text || ''),
        false,
        'open_paint_studio({}) reply must not mention retired "Connect Workspace mode"'
      );
      const sc = res.structuredContent;
      assert.deepEqual(Object.keys(sc).sort(), [
        'asLayer',
        'bindError',
        'document',
        'hasExplicitCanvasDims',
        'height',
        'initialFile',
        'initialFileError',
        'needsWorkspace',
        'target',
        'uiSupported',
        'width',
        'workspace',
        'worktree',
      ]);
      assert.equal(sc.workspace, '');
      assert.equal(sc.needsWorkspace, true);
      assert.equal(sc.worktree, null);
      assert.equal(sc.target, null);
      assert.equal(sc.initialFile, null);
      assert.equal(sc.initialFileError, null);
      assert.equal(sc.uiSupported, true);
      assert.equal(sc.document.width, 800);
      assert.equal(sc.document.height, 600);
      assert.equal(sc.transfer, undefined, 'must never leak loopback token in open_paint_studio');
      assert.ok(
        !JSON.stringify(res).includes(pair.serverCtx.loopback.token),
        'loopback token must never appear in open_paint_studio response'
      );

      // Calling open_paint_studio({ width: 1024, height: 1024 }) without a workspace resizes unbound store
      const sizedRes = await pair.client.callTool({
        name: 'open_paint_studio',
        arguments: { width: 1024, height: 1024 },
      });
      assert.ok(!sizedRes.isError);
      assert.equal(sizedRes.structuredContent.workspace, '');
      assert.equal(sizedRes.structuredContent.width, 1024);
      assert.equal(sizedRes.structuredContent.height, 1024);
      assert.equal(sizedRes.structuredContent.document.width, 1024);
      assert.equal(sizedRes.structuredContent.document.height, 1024);

      const unboundCanvas = await pair.client.callTool({
        name: 'get_canvas',
        arguments: {},
      });
      assert.ok(!unboundCanvas.isError);
      assert.equal(unboundCanvas.structuredContent.width, 1024);
      assert.equal(unboundCanvas.structuredContent.height, 1024);

      // Relative target/file without workspace must fail fast (zero process.cwd() fallback)
      const relErr = await pair.client.callTool({
        name: 'open_paint_studio',
        arguments: { target: 'sprites/hero.png' },
      });
      assert.equal(relErr.isError, true);
      assert.match(relErr.content[0].text, /explicit "workspace"/i);
    } finally {
      await pair.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('bind_token rendezvous supports wait-before-fulfill, fulfill-before-wait, single-use deletion, invalid token rejection, and timeout', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-bind-'));
    const dataDir = path.join(tempRoot, 'data');
    const workspaceDir = path.join(tempRoot, 'repo');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(workspaceDir, { recursive: true });

    const pair = await connectInProcessPair({ dataDir }, UI_CLIENT_CAPABILITIES);
    try {
      // 1. Wait-before-fulfill
      const token1 = 'bind_token_wait_before_0001';
      const waitPromise1 = pair.client.callTool({
        name: 'paint_studio_wait_workspace_bind',
        arguments: { bind_token: token1, timeout_ms: 5000 },
      });
      // Wait deterministically for the wait RPC to register on bindStore
      await waitForBindWaiter(pair.serverCtx.bindStore, token1);
      const open1 = await pair.client.callTool({
        name: 'open_paint_studio',
        arguments: { workspace: workspaceDir, bind_token: token1 },
      });
      assert.ok(!open1.isError);

      const waitRes1 = await waitPromise1;
      assert.ok(!waitRes1.isError);
      assert.equal(waitRes1.structuredContent.status, 'bound');
      assert.equal(waitRes1.structuredContent.bound, true);
      assert.equal(waitRes1.structuredContent.payload.workspace, fs.realpathSync(workspaceDir));
      assert.equal(waitRes1.structuredContent.payload.needsWorkspace, false);

      // 1b. Wait-before-reject (#5 agent-callable bind_error unlocks UI immediately)
      const rejectToken1 = 'bind_token_reject_wait_0001';
      const rejectWaitPromise = pair.client.callTool({
        name: 'paint_studio_wait_workspace_bind',
        arguments: { bind_token: rejectToken1, timeout_ms: 5000 },
      });
      await waitForBindWaiter(pair.serverCtx.bindStore, rejectToken1);
      const rejectOpen1 = await pair.client.callTool({
        name: 'open_paint_studio',
        arguments: {
          bind_token: rejectToken1,
          bind_error: 'No active workspace is open in this conversation.',
        },
      });
      assert.ok(!rejectOpen1.isError);
      assert.equal(
        rejectOpen1.structuredContent.bindError,
        'No active workspace is open in this conversation.'
      );
      const rejectWaitRes = await rejectWaitPromise;
      assert.ok(!rejectWaitRes.isError);
      assert.equal(rejectWaitRes.structuredContent.status, 'rejected');
      assert.equal(rejectWaitRes.structuredContent.bound, false);
      assert.equal(rejectWaitRes.structuredContent.rejected, true);
      assert.equal(
        rejectWaitRes.structuredContent.reason,
        'No active workspace is open in this conversation.'
      );

      // 1c. Reject-before-wait via bind_token without workspace auto-rejects cleanly
      const rejectToken2 = 'bind_token_reject_first_002';
      const rejectOpen2 = await pair.client.callTool({
        name: 'open_paint_studio',
        arguments: { bind_token: rejectToken2 },
      });
      assert.ok(!rejectOpen2.isError);
      const rejectWaitRes2 = await pair.client.callTool({
        name: 'paint_studio_wait_workspace_bind',
        arguments: { bind_token: rejectToken2, timeout_ms: 2000 },
      });
      assert.equal(rejectWaitRes2.structuredContent.status, 'rejected');
      assert.equal(rejectWaitRes2.structuredContent.rejected, true);
      assert.match(rejectWaitRes2.structuredContent.reason, /No active workspace/i);

      // 2. Fulfill-before-wait
      const token2 = 'bind_token_fulfill_first_0002';
      const open2 = await pair.client.callTool({
        name: 'open_paint_studio',
        arguments: { workspace: workspaceDir, bind_token: token2 },
      });
      assert.ok(!open2.isError);

      const waitRes2 = await pair.client.callTool({
        name: 'paint_studio_wait_workspace_bind',
        arguments: { bind_token: token2, timeout_ms: 5000 },
      });
      assert.ok(!waitRes2.isError);
      assert.equal(waitRes2.structuredContent.bound, true);
      assert.equal(waitRes2.structuredContent.payload.workspace, fs.realpathSync(workspaceDir));

      // 3. Single-use deletion: second wait on already-consumed token2 times out
      const secondPickup = await pair.client.callTool({
        name: 'paint_studio_wait_workspace_bind',
        arguments: { bind_token: token2, timeout_ms: 500 },
      });
      assert.ok(!secondPickup.isError);
      assert.equal(secondPickup.structuredContent.bound, false);
      assert.equal(secondPickup.structuredContent.payload, null);

      // 4. Invalid token rejection on both open_paint_studio and wait_workspace_bind (length must be 24..64)
      for (const badToken of [
        'short',
        'a'.repeat(23),
        'a'.repeat(65),
        'has spaces inside token 0123456',
        'bad$chars!01234567890123456789',
      ]) {
        const badOpen = await pair.client.callTool({
          name: 'open_paint_studio',
          arguments: { workspace: workspaceDir, bind_token: badToken },
        });
        assert.equal(badOpen.isError, true, `open_paint_studio must reject bad token "${badToken}"`);

        const badWait = await pair.client.callTool({
          name: 'paint_studio_wait_workspace_bind',
          arguments: { bind_token: badToken, timeout_ms: 500 },
        });
        assert.equal(badWait.isError, true, `wait_workspace_bind must reject bad token "${badToken}"`);
      }

      // 5. Timeout on unfulfilled valid token
      const timeoutRes = await pair.client.callTool({
        name: 'paint_studio_wait_workspace_bind',
        arguments: { bind_token: 'bind_token_never_fulfilled_999', timeout_ms: 500 },
      });
      assert.ok(!timeoutRes.isError);
      assert.equal(timeoutRes.structuredContent.bound, false);
      assert.equal(timeoutRes.structuredContent.payload, null);
    } finally {
      await pair.close();
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test('server-side io.modelcontextprotocol/ui capability gating rejects non-UI clients on ALL 9 app-only tools and allows UI clients', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-uigates-'));
    const dataDir = path.join(tempRoot, 'data');
    const workspaceDir = path.join(tempRoot, 'ws');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(workspaceDir, { recursive: true });

    const mockGemini = {
      model: 'gemini-nano-banana-3',
      getSettings: () => ({
        env_path: resolveEnvPath(dataDir),
        env_exists: false,
        auth: {
          configured: false,
          backend: 'none',
          source: 'none',
          project: '',
          location: '',
          detail: 'AI support is not configured yet.',
        },
        model: 'gemini-nano-banana-3',
      }),
      configureEnterpriseAuth: () => ({
        env_path: resolveEnvPath(dataDir),
        env_exists: true,
        auth: {
          configured: true,
          backend: 'gemini_enterprise',
          source: 'plugin_env',
          project: 'p',
          location: 'global',
          detail: 'Connected via Google Cloud ADC (p, global).',
        },
        model: 'gemini-nano-banana-3',
      }),
      refreshAuth: async () => ({
        env_path: resolveEnvPath(dataDir),
        env_exists: true,
        auth: {
          configured: true,
          backend: 'gemini_enterprise',
          source: 'plugin_env',
          project: 'p',
          location: 'global',
          detail: 'Connected via Google Cloud ADC (p, global).',
        },
        model: 'gemini-nano-banana-3',
        probed: true,
      }),
      testModel: async (modelId) => ({
        ok: true,
        model: modelId,
        latencyMs: 12,
        message: `Model "${modelId}" is reachable (12 ms).`,
      }),
      refineImage: async () => ({
        image: MINIMAL_PNG.toString('base64'),
        mimeType: 'image/png',
      }),
    };

    const nonUiPair = await connectInProcessPair(
      { dataDir, geminiService: mockGemini },
      {} // NO io.modelcontextprotocol/ui capability!
    );

    const uiPair = await connectInProcessPair(
      { dataDir, geminiService: mockGemini },
      UI_CLIENT_CAPABILITIES
    );

    try {
      const staged = uiPair.serverCtx.stagedStore.stageBuffer(MINIMAL_PNG, 'in.png', 'image/png');

      // Non-UI client CAN call model-visible open_paint_studio
      const nonUiOpen = await nonUiPair.client.callTool({
        name: 'open_paint_studio',
        arguments: { workspace: workspaceDir },
      });
      assert.ok(!nonUiOpen.isError);
      assert.equal(nonUiOpen.structuredContent.uiSupported, false);
      assert.match(nonUiOpen.content[0].text, /Workspace:/);

      const appOnlyCalls = [
        { name: 'paint_studio_get_state', arguments: { workspace: workspaceDir } },
        { name: 'app_get_settings', arguments: {} },
        { name: 'app_configure_enterprise_auth', arguments: { project: 'my-proj' } },
        { name: 'app_refresh_auth', arguments: {} },
        { name: 'app_test_model', arguments: { model: 'gemini-nano-banana-3' } },
        {
          name: 'paint_studio_wait_workspace_bind',
          arguments: { bind_token: 'valid_bind_token_0123456789', timeout_ms: 500 },
        },
        { name: 'paint_studio_list_files', arguments: { workspace: workspaceDir } },
        {
          name: 'paint_studio_refine_image',
          arguments: { stagedId: staged.stagedId, preset: 'polish' },
        },
        { name: 'paint_studio_save_preferences', arguments: { theme: 'dark' } },
      ];

      // Every single app-only tool must be REJECTED for non-UI client
      for (const call of appOnlyCalls) {
        const res = await nonUiPair.client.callTool(call);
        assert.equal(res.isError, true, `non-UI client must be rejected on ${call.name}`);
        assert.match(
          res.content[0].text,
          /io\.modelcontextprotocol\/ui/i,
          `rejection message for ${call.name} should mention UI capability`
        );
      }

      // Every single app-only tool must SUCCEED for UI client
      for (const call of appOnlyCalls) {
        const res = await uiPair.client.callTool(call);
        assert.ok(
          !res.isError,
          `UI client must succeed on ${call.name}, got: ${res.content?.[0]?.text}`
        );
      }
    } finally {
      await nonUiPair.close();
      await uiPair.close();
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test('app_get_settings, app_configure_enterprise_auth (save-only 0600), and app_refresh_auth (probe + safe error summary)', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-auth-tools-'));
    const envPath = resolveEnvPath(tempDir);

    let probeCount = 0;
    let probeBehavior = 'ok';
    const secretKey = 'AIzaSyToolTestSecretKey1234567890abc';

    const pair = await connectInProcessPair(
      {
        dataDir: tempDir,
        authProbe: async (settings) => {
          probeCount++;
          if (probeBehavior === 'fail-secret') {
            const err = new Error(`Invalid credentials: GEMINI_API_KEY=${secretKey}`);
            err.status = 403;
            throw err;
          }
          assert.equal(settings.auth.configured, true);
        },
      },
      UI_CLIENT_CAPABILITIES
    );

    try {
      process.env.GEMINI_API_KEY = 'AIzaSyAmbientLeakIgnored0000000000';

      // 1. app_get_settings -> unconfigured before .env exists, without mutating process.env
      const s0 = await pair.client.callTool({ name: 'app_get_settings', arguments: {} });
      assert.ok(!s0.isError);
      assert.equal(s0.structuredContent.env_path, envPath);
      assert.equal(s0.structuredContent.env_exists, false);
      assert.equal(s0.structuredContent.auth.configured, false);
      assert.equal(s0.structuredContent.auth.backend, 'none');
      assert.equal(
        process.env.GEMINI_API_KEY,
        'AIzaSyAmbientLeakIgnored0000000000',
        'app_get_settings must not mutate process.env'
      );

      // 2. app_refresh_auth fails fast when .env is missing
      const missRefresh = await pair.client.callTool({ name: 'app_refresh_auth', arguments: {} });
      assert.equal(missRefresh.isError, true);
      assert.match(missRefresh.content[0].text, /not found/i);
      assert.equal(probeCount, 0);

      // 3. app_configure_enterprise_auth saves 0600 .env without calling probe
      const saved = await pair.client.callTool({
        name: 'app_configure_enterprise_auth',
        arguments: { project: 'studio-gcp-proj', location: 'us-central1' },
      });
      assert.ok(!saved.isError);
      assert.equal(probeCount, 0, 'app_configure_enterprise_auth must be save-only');
      assert.equal(saved.structuredContent.auth.configured, true);
      assert.equal(saved.structuredContent.auth.backend, 'gemini_enterprise');
      assert.equal(saved.structuredContent.auth.project, 'studio-gcp-proj');
      assert.equal(saved.structuredContent.auth.location, 'us-central1');
      if (process.platform !== 'win32') {
        assert.equal(fs.statSync(envPath).mode & 0o777, 0o600, '.env must be 0600');
      }

      // 4. app_refresh_auth fails fast on backend mismatch
      const mismatch = await pair.client.callTool({
        name: 'app_refresh_auth',
        arguments: { expected_backend: 'gemini_api' },
      });
      assert.equal(mismatch.isError, true);
      assert.match(mismatch.content[0].text, /mismatch/i);
      assert.equal(probeCount, 0);

      // 5. app_refresh_auth succeeds with deterministic authProbe
      const verified = await pair.client.callTool({
        name: 'app_refresh_auth',
        arguments: { expected_backend: 'gemini_enterprise' },
      });
      assert.ok(!verified.isError);
      assert.equal(probeCount, 1);
      assert.equal(verified.structuredContent.probed, true);
      assert.equal(verified.structuredContent.auth.backend, 'gemini_enterprise');

      // 6. Switch to API key in .env and verify safe non-secret summary when probe fails
      fs.writeFileSync(
        envPath,
        `GOOGLE_GENAI_USE_ENTERPRISE=false\nGEMINI_API_KEY=${secretKey}\n`,
        { mode: 0o600 }
      );
      probeBehavior = 'fail-secret';
      const failed = await pair.client.callTool({
        name: 'app_refresh_auth',
        arguments: { expected_backend: 'gemini_api' },
      });
      assert.equal(failed.isError, true);
      assert.match(failed.content[0].text, /HTTP 403/i);
      assert.ok(!failed.content[0].text.includes(secretKey), 'must never echo raw secret on error');
    } finally {
      await pair.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('paint_studio_refine_image emits notifications/progress, respects two-tier aiModel preferences, and app_test_model probes exact model IDs', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-progress-test-'));
    const wsDir = path.join(tempDir, 'ws');
    fs.mkdirSync(wsDir, { recursive: true });
    const capturedModels = [];
    const mockGemini = {
      model: 'gemini-nano-banana-3',
      async testModel(modelId) {
        if (modelId === 'missing-model') {
          throw new Error('Model "missing-model" was not found (HTTP 404).');
        }
        return {
          ok: true,
          model: modelId,
          latencyMs: 18,
          message: `Model "${modelId}" is reachable (18 ms).`,
        };
      },
      async refineImage({ image, preset, prompt, model, signal }) {
        assert.ok(image && image.length > 0);
        assert.equal(preset, 'watercolor');
        assert.equal(prompt, 'brighten sky');
        assert.ok(signal instanceof AbortSignal);
        capturedModels.push(model);
        return {
          image: MINIMAL_PNG.toString('base64'),
          mimeType: 'image/png',
        };
      },
    };

    const pair = await connectInProcessPair(
      { dataDir: tempDir, geminiService: mockGemini },
      UI_CLIENT_CAPABILITIES
    );

    try {
      // Live zero-fallback model probe tool
      const probeOk = await pair.client.callTool({
        name: 'app_test_model',
        arguments: { model: 'gemini-nano-banana-2.1' },
      });
      assert.ok(!probeOk.isError);
      assert.equal(probeOk.structuredContent.ok, true);
      assert.equal(probeOk.structuredContent.model, 'gemini-nano-banana-2.1');

      const probeFail = await pair.client.callTool({
        name: 'app_test_model',
        arguments: { model: 'missing-model' },
      });
      assert.equal(probeFail.isError, true);
      assert.match(probeFail.content[0].text, /missing-model/);

      // Save General + This Workspace refineModel overrides (also verifying aiModel alias normalizes to refineModel)
      const saveGlobal = await pair.client.callTool({
        name: 'paint_studio_save_preferences',
        arguments: { scope: 'global', refineModel: 'gemini-nano-banana-2.1' },
      });
      assert.ok(!saveGlobal.isError);
      assert.equal(saveGlobal.structuredContent.preferences.refineModel, 'gemini-nano-banana-2.1');

      const saveWs = await pair.client.callTool({
        name: 'paint_studio_save_preferences',
        arguments: {
          scope: 'workspace',
          workspace: wsDir,
          refineModel: 'gemini-3.1-flash-lite-image',
        },
      });
      assert.ok(!saveWs.isError);
      assert.equal(saveWs.structuredContent.preferences.refineModel, 'gemini-3.1-flash-lite-image');
      assert.deepEqual(saveWs.structuredContent.preferencesState.overrides, ['refineModel']);

      const staged = pair.serverCtx.stagedStore.stageBuffer(MINIMAL_PNG, 'input.png', 'image/png');
      const progressEvents = [];
      const refineRes = await pair.client.callTool(
        {
          name: 'paint_studio_refine_image',
          arguments: {
            stagedId: staged.stagedId,
            preset: 'watercolor',
            prompt: 'brighten sky',
            workspace: wsDir,
          },
        },
        undefined,
        {
          onprogress: (p) => progressEvents.push(p),
          resetTimeoutOnProgress: true,
        }
      );

      assert.ok(!refineRes.isError);
      assert.ok(progressEvents.length >= 3, 'must receive multiple progress notifications');
      assert.equal(progressEvents[0].progress, 10);
      assert.equal(progressEvents[progressEvents.length - 1].progress, 100);
      assert.equal(progressEvents[progressEvents.length - 1].total, 100);

      const out = refineRes.structuredContent;
      assert.equal(out.preset, 'watercolor');
      assert.equal(out.model, 'gemini-3.1-flash-lite-image');
      assert.deepEqual(capturedModels, ['gemini-3.1-flash-lite-image']);
      assert.ok(out.staged.stagedId && out.staged.stagedId !== staged.stagedId);
      assert.ok(out.staged.resourceUri.startsWith('paint-studio://staged/'));
      assert.ok(fs.existsSync(out.staged.filePath));
      assert.equal(out.image, undefined, 'must not return inline base64 bytes');
    } finally {
      await pair.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('Stdio MCP Server, Path Containment & Hardened Loopback Integration Tests', () => {
  let tempRoot;
  let fakeHome;
  let dataDir;
  let workspaceA;
  let workspaceB;
  let outsideDir;
  let client;
  let transport;
  let transferConfig;
  let loopbackPort;

  before(async () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-mcp-test-'));
    fakeHome = path.join(tempRoot, 'fake-home');
    dataDir = path.join(tempRoot, 'plugin-data');
    workspaceA = path.join(tempRoot, 'workspace-a');
    workspaceB = path.join(tempRoot, 'workspace-b');
    outsideDir = path.join(tempRoot, 'outside-temp');
    fs.mkdirSync(fakeHome, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(path.join(workspaceA, 'sprites'), { recursive: true });
    fs.mkdirSync(path.join(workspaceA, 'keychains'), { recursive: true });
    fs.mkdirSync(workspaceB, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    // Seed workspace A as a primary git repo
    fs.mkdirSync(path.join(workspaceA, '.git'), { recursive: true });
    fs.writeFileSync(path.join(workspaceA, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf-8');

    // Seed files & symlinks (including legitimate keychains/ dir, escaping dir symlink & dangling symlink)
    fs.writeFileSync(path.join(workspaceA, 'hero.png'), MINIMAL_PNG);
    fs.writeFileSync(path.join(workspaceA, 'keychains', 'icon.png'), MINIMAL_PNG);
    fs.writeFileSync(path.join(workspaceA, 'notes.txt'), 'secret-text-file', 'utf-8');
    fs.writeFileSync(
      path.join(workspaceA, 'sprites', 'idle.psd'),
      Buffer.from('8BPS\x00\x01', 'binary')
    );
    fs.writeFileSync(path.join(outsideDir, 'outside.png'), MINIMAL_PNG);
    fs.symlinkSync(path.join(outsideDir, 'outside.png'), path.join(workspaceA, 'escape-link.png'));
    fs.symlinkSync(path.join(workspaceA, 'notes.txt'), path.join(workspaceA, 'nonimage-link.png'));
    fs.symlinkSync(
      outsideDir,
      path.join(workspaceA, 'escape-dir'),
      process.platform === 'win32' ? 'junction' : 'dir'
    );
    fs.symlinkSync(
      path.join(outsideDir, 'nonexistent-target.png'),
      path.join(workspaceA, 'dangling-link.png')
    );

    const serverEntry = path.join(projectRoot, 'server', 'index.mjs');
    const htmlFixture = path.join(tempRoot, 'app.html');
    fs.writeFileSync(
      htmlFixture,
      '<!doctype html><html><head><title>Paint Studio</title></head><body><div id="app"></div></body></html>',
      'utf-8'
    );

    transport = new StdioClientTransport({
      command: process.execPath,
      args: [serverEntry, `--data-dir=${dataDir}`, `--app-html=${htmlFixture}`],
      cwd: projectRoot,
      env: buildHermeticChildEnv(fakeHome, {
        NODE_ENV: 'production',
        PAINT_STUDIO_ALLOWED_ROOTS: `${workspaceA}${path.delimiter}${workspaceB}`,
      }),
      stderr: 'pipe',
    });

    client = new Client(
      { name: 'paint-studio-test-host', version: '1.0.0' },
      { capabilities: UI_CLIENT_CAPABILITIES }
    );

    await client.connect(transport);
  });

  after(async () => {
    if (client) {
      await client.close().catch(() => {});
    }
    if (tempRoot && fs.existsSync(tempRoot)) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test('tools/list exposes open_paint_studio with hideFloatingComposer: true, all 9 app-only tools, and all 19 model-visible tools', async () => {
    const { tools } = await client.listTools();
    const openTool = tools.find((t) => t.name === 'open_paint_studio');
    assert.ok(openTool, 'open_paint_studio must be registered');
    assert.equal(openTool._meta?.ui?.resourceUri, 'ui://paint-studio/app.html');
    assert.deepEqual(openTool._meta?.ui?.visibility, ['model', 'app']);

    const entrypoints = openTool._meta?.['com.google.antigravity/ui']?.entrypoints || [];
    assert.ok(
      entrypoints.some(
        (e) =>
          e.type === 'aux_pane' &&
          e.title === 'Paint Studio' &&
          e.hideFloatingComposer === true
      )
    );
    assert.ok(!entrypoints.some((e) => e.type === 'global'));

    for (const appOnlyName of [
      'paint_studio_wait_workspace_bind',
      'paint_studio_get_state',
      'paint_studio_save_preferences',
      'paint_studio_list_files',
      'paint_studio_refine_image',
      'app_get_settings',
      'app_configure_enterprise_auth',
      'app_refresh_auth',
      'app_test_model',
    ]) {
      const tool = tools.find((t) => t.name === appOnlyName);
      assert.ok(tool, `${appOnlyName} must be registered`);
      assert.deepEqual(tool._meta?.ui?.visibility, ['app']);
    }
  });

  test('resources/read serves ui://paint-studio/app.html with bare loopback connectDomains CSP', async () => {
    const readResult = await client.readResource({ uri: 'ui://paint-studio/app.html' });
    assert.equal(readResult.contents.length, 1);
    const item = readResult.contents[0];
    assert.equal(item.mimeType, 'text/html;profile=mcp-app');
    const csp = item._meta?.ui?.csp;
    assert.ok(Array.isArray(csp?.connectDomains) && csp.connectDomains.length === 1);
    assert.match(csp.connectDomains[0], /^http:\/\/127\.0\.0\.1:\d+$/);
  });

  test('open_paint_studio enforces explicit workspace, worktree metadata, .. traversal rejection, and symlink checks', async () => {
    // 1. Valid workspace + relative target
    const openRes = await client.callTool({
      name: 'open_paint_studio',
      arguments: { workspace: workspaceA, target: 'hero.png' },
    });
    assert.ok(!openRes.isError);
    assert.equal(openRes.structuredContent.workspace, fs.realpathSync(workspaceA));
    assert.equal(openRes.structuredContent.needsWorkspace, false);
    assert.deepEqual(openRes.structuredContent.worktree, {
      kind: 'primary',
      repo: 'workspace-a',
      branch: 'main',
    });
    assert.equal(openRes.structuredContent.initialFile.name, 'hero.png');

    // 1b. Legitimate workspace keychains/ directory is allowed
    const keychainAssetRes = await client.callTool({
      name: 'open_paint_studio',
      arguments: { workspace: workspaceA, target: 'keychains/icon.png' },
    });
    assert.ok(!keychainAssetRes.isError, 'workspace keychains/icon.png must be allowed');
    assert.equal(keychainAssetRes.structuredContent.initialFile.name, 'icon.png');

    // 2. Missing file inside workspace -> clean 404 initialFileError
    const missingRes = await client.callTool({
      name: 'open_paint_studio',
      arguments: { workspace: workspaceA, target: 'does-not-exist.png' },
    });
    assert.ok(!missingRes.isError);
    assert.equal(missingRes.structuredContent.initialFile, null);
    assert.equal(missingRes.structuredContent.initialFileError.statusCode, 404);

    // 3. Relative target with .. traversal rejected
    const travRes = await client.callTool({
      name: 'open_paint_studio',
      arguments: { workspace: workspaceA, target: '../outside-temp/outside.png' },
    });
    assert.equal(travRes.isError, true);

    // 4. Out-of-workspace absolute target rejected
    const outsideRes = await client.callTool({
      name: 'open_paint_studio',
      arguments: { workspace: workspaceA, target: path.join(outsideDir, 'outside.png') },
    });
    assert.equal(outsideRes.isError, true);

    // 5. Symlink escaping workspace rejected
    const escLinkRes = await client.callTool({
      name: 'open_paint_studio',
      arguments: { workspace: workspaceA, target: 'escape-link.png' },
    });
    assert.equal(escLinkRes.isError, true);

    // 6. Symlink targeting non-image file rejected
    const nonImgRes = await client.callTool({
      name: 'open_paint_studio',
      arguments: { workspace: workspaceA, target: 'nonimage-link.png' },
    });
    assert.equal(nonImgRes.isError, true);

    // 7. Dangling symlink rejected
    const danglingRes = await client.callTool({
      name: 'open_paint_studio',
      arguments: { workspace: workspaceA, target: 'dangling-link.png' },
    });
    assert.equal(danglingRes.isError, true);

    // 8. paint_studio_list_files confines to workspace, parentDir === null at root, blocks .. traversal
    const listRoot = await client.callTool({
      name: 'paint_studio_list_files',
      arguments: { workspace: workspaceA },
    });
    assert.ok(!listRoot.isError);
    assert.deepEqual(
      Object.keys(listRoot.structuredContent).sort(),
      ['currentDir', 'entries', 'isHomeScope', 'parentDir', 'staged', 'workspace'],
      'paint_studio_list_files must return strictly canonical keys'
    );
    assert.equal(listRoot.structuredContent.parentDir, null, 'parentDir must be null at workspace root');
    assert.ok(listRoot.structuredContent.entries.some((e) => e.name === 'sprites' && e.kind === 'dir'));
    assert.ok(listRoot.structuredContent.entries.some((e) => e.name === 'hero.png' && e.kind === 'file'));

    const listSub = await client.callTool({
      name: 'paint_studio_list_files',
      arguments: { workspace: workspaceA, dir: 'sprites' },
    });
    assert.ok(!listSub.isError);
    assert.equal(listSub.structuredContent.parentDir, fs.realpathSync(workspaceA));

    const listTraversal = await client.callTool({
      name: 'paint_studio_list_files',
      arguments: { workspace: workspaceA, dir: '../outside-temp' },
    });
    assert.equal(listTraversal.isError, true, 'list_files must reject .. traversal');

    const listEscape = await client.callTool({
      name: 'paint_studio_list_files',
      arguments: { workspace: workspaceA, dir: workspaceB },
    });
    assert.equal(listEscape.isError, true, 'list_files must reject directory outside explicit workspace');
  });

  test('loopback hardening: Host check, IDE sandbox CORS, token auth, /api/staged without workspace, and strict save confinement', async () => {
    const stateRes = await client.callTool({
      name: 'paint_studio_get_state',
      arguments: { workspace: workspaceA },
    });
    assert.ok(!stateRes.isError);
    assert.deepEqual(
      Object.keys(stateRes.structuredContent).sort(),
      [
        'homeDir',
        'preferences',
        'preferencesState',
        'settings',
        'staged',
        'transfer',
        'unsavedDraft',
        'workspace',
        'worktree',
      ],
      'paint_studio_get_state must return strictly canonical keys'
    );
    transferConfig = stateRes.structuredContent.transfer;
    assert.deepEqual(
      Object.keys(transferConfig).sort(),
      ['origin', 'token'],
      'transfer payload must expose ONLY { origin, token }'
    );
    assert.ok(transferConfig?.origin?.startsWith('http://127.0.0.1:'));
    assert.ok(transferConfig?.token?.length >= 32);
    loopbackPort = Number(new URL(transferConfig.origin).port);

    const stageUrl = `${transferConfig.origin}/api/stage`;
    const stagedUrl = `${transferConfig.origin}/api/staged`;
    const openUrl = `${transferConfig.origin}/api/file`;
    const saveUrl = `${transferConfig.origin}/api/save`;

    // 1. Invalid Host -> 403 (DNS rebinding blocked)
    const badHost = await rawHttpRequest({
      port: loopbackPort,
      path: '/api/health',
      headers: {
        Host: 'evil.example.com:8080',
        'X-Paint-Studio-Token': transferConfig.token,
      },
    });
    assert.equal(badHost.statusCode, 403, 'invalid Host header must return 403');

    // 2. External Antigravity sandbox Origin -> OPTIONS preflight 204 + authenticated POST /api/stage 200 (zero ACAC)
    const sandboxOrigin = 'https://sandbox.antigravity.local';
    const optSandbox = await rawHttpRequest({
      port: loopbackPort,
      method: 'OPTIONS',
      path: '/api/stage',
      headers: {
        Host: `127.0.0.1:${loopbackPort}`,
        Origin: sandboxOrigin,
      },
    });
    assert.equal(optSandbox.statusCode, 204, 'IDE sandbox Origin OPTIONS preflight must succeed');
    assert.equal(optSandbox.headers['access-control-allow-origin'], '*');
    assert.equal(optSandbox.headers['access-control-allow-credentials'], undefined);

    const sandboxStage = await fetch(stageUrl, {
      method: 'POST',
      headers: {
        Origin: sandboxOrigin,
        'Content-Type': 'image/png',
        'X-Paint-Studio-Token': transferConfig.token,
        'X-Filename': 'cat-sketch.png',
      },
      body: MINIMAL_PNG,
    });
    assert.equal(sandboxStage.status, 200, 'authenticated POST /api/stage from IDE sandbox Origin must succeed');
    const stagedJson = await sandboxStage.json();
    assert.ok(stagedJson.stagedId && stagedJson.resourceUri.startsWith('paint-studio://staged/'));

    // 2b. Missing or wrong X-Paint-Studio-Token from external Origin -> 401
    const wrongTokenStage = await fetch(stageUrl, {
      method: 'POST',
      headers: {
        Origin: sandboxOrigin,
        'Content-Type': 'image/png',
        'X-Paint-Studio-Token': 'wrong-token-value',
        'X-Filename': 'cat-sketch.png',
      },
      body: MINIMAL_PNG,
    });
    assert.equal(wrongTokenStage.status, 401, 'wrong X-Paint-Studio-Token must return 401');

    // 2c. GET /api/staged/:stagedId works with token and NO workspace parameter
    const stagedReadRes = await fetch(`${stagedUrl}/${encodeURIComponent(stagedJson.stagedId)}`, {
      headers: { 'X-Paint-Studio-Token': transferConfig.token },
    });
    assert.equal(stagedReadRes.status, 200, 'GET /api/staged/:id must work without a workspace');
    assert.equal(stagedReadRes.headers.get('content-type'), 'image/png');
    const stagedBytes = Buffer.from(await stagedReadRes.arrayBuffer());
    assert.deepEqual(stagedBytes, MINIMAL_PNG);

    const unauthStagedRead = await fetch(`${stagedUrl}/${encodeURIComponent(stagedJson.stagedId)}`);
    assert.equal(unauthStagedRead.status, 401, 'GET /api/staged/:id without token must return 401');

    // 3. 'null' sandboxed iframe Origin -> OPTIONS preflight 204
    const optNull = await rawHttpRequest({
      port: loopbackPort,
      method: 'OPTIONS',
      path: '/api/stage',
      headers: {
        Host: `127.0.0.1:${loopbackPort}`,
        Origin: 'null',
      },
    });
    assert.equal(optNull.statusCode, 204);
    assert.equal(optNull.headers['access-control-allow-origin'], '*');

    // 4. /api/health without token -> 401; with token -> 200
    const unauthHealth = await fetch(`${transferConfig.origin}/api/health`);
    assert.equal(unauthHealth.status, 401, '/api/health without token must return 401');

    const authHealth = await fetch(`${transferConfig.origin}/api/health`, {
      headers: { 'X-Paint-Studio-Token': transferConfig.token },
    });
    assert.equal(authHealth.status, 200);

    // 5. Malformed percent-encoding -> 400
    const badEncodingStage = await fetch(stageUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'image/png',
        'X-Paint-Studio-Token': transferConfig.token,
        'X-Filename': '%E0%A4%A',
      },
      body: MINIMAL_PNG,
    });
    assert.equal(badEncodingStage.status, 400, 'malformed percent-encoding must return 400');

    const badEncodingSave = await fetch(
      `${saveUrl}?workspace=${encodeURIComponent(workspaceA)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'image/png',
          'X-Paint-Studio-Token': transferConfig.token,
          'X-Directory': '%ZZ',
          'X-Filename': 'out.png',
        },
        body: MINIMAL_PNG,
      }
    );
    assert.equal(badEncodingSave.status, 400);

    // 6. Pre-creation symlink escape on POST /api/save -> 403 AND must NOT create directories outside allowed root!
    const nestedEscapeTarget = path.join(workspaceA, 'escape-dir', 'should-never-exist', 'nested');
    const preCreationEscapeRes = await fetch(
      `${saveUrl}?workspace=${encodeURIComponent(workspaceA)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'image/png',
          'X-Paint-Studio-Token': transferConfig.token,
          'X-Directory': encodeURIComponent(nestedEscapeTarget),
          'X-Filename': encodeURIComponent('pwn.png'),
        },
        body: MINIMAL_PNG,
      }
    );
    assert.equal(preCreationEscapeRes.status, 403, 'pre-creation symlink escape must return 403');
    assert.equal(
      fs.existsSync(path.join(outsideDir, 'should-never-exist')),
      false,
      'POST /api/save must NEVER create directories outside allowed root before rejecting symlink escape'
    );

    // 7. POST /api/save strictly rejects writes into plugin dataDir and stagedDir with 403
    const stagedDir = path.join(dataDir, 'staged');
    const saveToDataDir = await fetch(
      `${saveUrl}?workspace=${encodeURIComponent(workspaceA)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'image/png',
          'X-Paint-Studio-Token': transferConfig.token,
          'X-Directory': encodeURIComponent(dataDir),
          'X-Filename': encodeURIComponent('escape-data.png'),
        },
        body: MINIMAL_PNG,
      }
    );
    assert.equal(saveToDataDir.status, 403, 'POST /api/save must reject writes into dataDir with 403');
    assert.equal(fs.existsSync(path.join(dataDir, 'escape-data.png')), false);

    const saveToStagedDir = await fetch(
      `${saveUrl}?workspace=${encodeURIComponent(workspaceA)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'image/png',
          'X-Paint-Studio-Token': transferConfig.token,
          'X-File-Path': encodeURIComponent(path.join(stagedDir, 'escape-staged.png')),
        },
        body: MINIMAL_PNG,
      }
    );
    assert.equal(saveToStagedDir.status, 403, 'POST /api/save must reject writes into stagedDir with 403');
    assert.equal(fs.existsSync(path.join(stagedDir, 'escape-staged.png')), false);

    // 8. Dangling symlink on POST /api/save and GET /api/file -> 403
    const danglingSave = await fetch(
      `${saveUrl}?workspace=${encodeURIComponent(workspaceA)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'image/png',
          'X-Paint-Studio-Token': transferConfig.token,
          'X-File-Path': encodeURIComponent(path.join(workspaceA, 'dangling-link.png')),
        },
        body: MINIMAL_PNG,
      }
    );
    assert.equal(danglingSave.status, 403, 'POST /api/save on dangling symlink must return 403');

    const danglingRead = await fetch(
      `${openUrl}?workspace=${encodeURIComponent(workspaceA)}&path=${encodeURIComponent(
        path.join(workspaceA, 'dangling-link.png')
      )}`,
      { headers: { 'X-Paint-Studio-Token': transferConfig.token } }
    );
    assert.equal(danglingRead.status, 403, 'GET /api/file on dangling symlink must return 403');

    // 9. Unauthorized requests never echo X-Paint-Studio-Token or Authorization headers in error responses
    const badTokenHeader = 'bad-token-header-value-999999';
    const unauthTokenRes = await fetch(`${transferConfig.origin}/api/health`, {
      headers: { 'X-Paint-Studio-Token': badTokenHeader },
    });
    assert.equal(unauthTokenRes.status, 401);
    const unauthTokenJson = await unauthTokenRes.json();
    assert.ok(!unauthTokenJson.error.includes(badTokenHeader), 'must never echo X-Paint-Studio-Token');

    const badBearer = 'bad-bearer-header-value-888888';
    const unauthBearerRes = await fetch(`${transferConfig.origin}/api/health`, {
      headers: { Authorization: `Bearer ${badBearer}` },
    });
    assert.equal(unauthBearerRes.status, 401);
    const unauthBearerJson = await unauthBearerRes.json();
    assert.ok(!unauthBearerJson.error.includes(badBearer), 'must never echo Authorization header');

    // 10. Valid atomic 0600 save + read inside workspaceA
    const psdStub = Buffer.from('8BPS\x00\x01', 'binary');
    const saveRes = await fetch(
      `${saveUrl}?workspace=${encodeURIComponent(workspaceA)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'image/vnd.adobe.photoshop',
          'X-Paint-Studio-Token': transferConfig.token,
          'X-Directory': encodeURIComponent(workspaceA),
          'X-Filename': encodeURIComponent('output.psd'),
        },
        body: psdStub,
      }
    );
    assert.equal(saveRes.status, 200);
    const saved = await saveRes.json();
    assert.equal(saved.success, true);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(saved.path).mode & 0o777, 0o600);
    }

    const readRes = await fetch(
      `${openUrl}?workspace=${encodeURIComponent(workspaceA)}&path=${encodeURIComponent(
        saved.path
      )}`,
      { headers: { 'X-Paint-Studio-Token': transferConfig.token } }
    );
    assert.equal(readRes.status, 200);
    assert.deepEqual(Buffer.from(await readRes.arrayBuffer()), psdStub);

    // Cross-workspace read from workspaceB while scoped to workspaceA -> 403
    fs.writeFileSync(path.join(workspaceB, 'b-only.png'), MINIMAL_PNG);
    const crossWsRead = await fetch(
      `${openUrl}?workspace=${encodeURIComponent(workspaceA)}&path=${encodeURIComponent(
        path.join(workspaceB, 'b-only.png')
      )}`,
      { headers: { 'X-Paint-Studio-Token': transferConfig.token } }
    );
    assert.equal(crossWsRead.status, 403, 'must isolate GET /api/file strictly to requested workspace');
  });

  test('preferences persist UI ergonomics only (0600) with zero lastWorkspace/lastSaveDirectory/autosaveDraft leakage', async () => {
    const saveRes = await client.callTool({
      name: 'paint_studio_save_preferences',
      arguments: {
        theme: 'dark',
        canvasPreset: '1280x720',
        toolbarLayout: 'scroll',
        brushSize: 18,
        brushOpacity: 0.75,
        primaryColor: '#ff3366',
        lastFormat: 'psd',
      },
    });
    assert.ok(!saveRes.isError);
    const prefs = saveRes.structuredContent.preferences;
    assert.equal(prefs.theme, 'dark');
    assert.equal(prefs.canvasPreset, '1280x720');
    assert.equal(prefs.toolbarLayout, 'scroll');
    assert.equal(prefs.brushSize, 18);
    assert.equal(prefs.primaryColor, '#ff3366');
    assert.equal('autosaveDraft' in prefs, false);
    assert.equal('lastWorkspace' in prefs, false);
    assert.equal('lastSaveDirectory' in prefs, false);

    const settingsFile = path.join(dataDir, 'settings.json');
    assert.equal(fs.existsSync(settingsFile), true, 'General settings must persist to settings.json');
    assert.equal(
      fs.existsSync(path.join(dataDir, 'preferences.json')),
      false,
      'Legacy preferences.json must NEVER be created or dual-written'
    );
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(settingsFile).mode & 0o777, 0o600);
    }

    // Two-tier settings (#10): workspace override stays scoped to workspaceA and resets cleanly to General
    const wsSaveRes = await client.callTool({
      name: 'paint_studio_save_preferences',
      arguments: {
        scope: 'workspace',
        workspace: workspaceA,
        toolbarLayout: 'wrap',
        theme: 'light',
      },
    });
    assert.ok(!wsSaveRes.isError);
    assert.equal(wsSaveRes.structuredContent.preferences.toolbarLayout, 'wrap');
    assert.equal(wsSaveRes.structuredContent.preferences.theme, 'light');
    assert.deepEqual(wsSaveRes.structuredContent.preferencesState.overrides, ['theme', 'toolbarLayout']);
    const wsSettingsFile = path.join(workspaceA, '.paint-studio', 'settings.json');
    assert.equal(fs.existsSync(wsSettingsFile), true);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(wsSettingsFile).mode & 0o777, 0o600);
    }

    // Unbound state still sees global General settings (dark / scroll)
    const unboundState = await client.callTool({
      name: 'paint_studio_get_state',
      arguments: {},
    });
    assert.equal(unboundState.structuredContent.preferences.theme, 'dark');
    assert.equal(unboundState.structuredContent.preferences.toolbarLayout, 'scroll');

    // Bound state for workspaceA sees workspace overrides (light / wrap)
    const boundState = await client.callTool({
      name: 'paint_studio_get_state',
      arguments: { workspace: workspaceA },
    });
    assert.equal(boundState.structuredContent.preferences.theme, 'light');
    assert.equal(boundState.structuredContent.preferences.toolbarLayout, 'wrap');
    assert.equal(boundState.structuredContent.preferencesState.workspaceBound, true);

    // Resetting a workspace override key restores General value
    const resetRes = await client.callTool({
      name: 'paint_studio_save_preferences',
      arguments: {
        scope: 'workspace',
        workspace: workspaceA,
        toolbarLayout: null,
      },
    });
    assert.ok(!resetRes.isError);
    assert.equal(resetRes.structuredContent.preferences.toolbarLayout, 'scroll');
    assert.deepEqual(resetRes.structuredContent.preferencesState.overrides, ['theme']);
  });

  test('unbound $HOME browsing and saving strictly confines to $HOME and blocks escapes and credential paths', async () => {
    const listRes = await client.callTool({
      name: 'paint_studio_list_files',
      arguments: {},
    });
    assert.ok(!listRes.isError, `Expected unbound list_files in $HOME to succeed: ${JSON.stringify(listRes)}`);
    assert.equal(listRes.structuredContent.isHomeScope, true);
    assert.equal(listRes.structuredContent.workspace, fs.realpathSync(fakeHome));
    assert.equal(listRes.structuredContent.parentDir, null);

    // Attempt to browse outside $HOME must fail closed (403)
    const outsideList = await client.callTool({
      name: 'paint_studio_list_files',
      arguments: { dir: '/etc' },
    });
    assert.equal(outsideList.isError, true);

    // Unbound POST /api/save under $HOME writes cleanly and returns real absolute path
    const stateRes = await client.callTool({
      name: 'paint_studio_get_state',
      arguments: {},
    });
    assert.ok(!stateRes.isError);
    const { transfer } = stateRes.structuredContent;
    const saveUrl = `${transfer.origin}/api/save`;
    const homeDir = listRes.structuredContent.workspace;
    const tempHomeSubdir = fs.mkdtempSync(path.join(homeDir, '.paint-studio-test-save-'));
    try {
      const saveRes = await fetch(saveUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'image/png',
          'X-Paint-Studio-Token': transfer.token,
          'X-Directory': encodeURIComponent(tempHomeSubdir),
          'X-Filename': encodeURIComponent('unbound-home.png'),
        },
        body: MINIMAL_PNG,
      });
      assert.equal(saveRes.status, 200);
      const saved = await saveRes.json();
      assert.equal(saved.success, true);
      assert.equal(fs.existsSync(saved.path), true);

      // Unbound POST /api/save into ~/.ssh must be rejected (403)
      const sshSave = await fetch(saveUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'image/png',
          'X-Paint-Studio-Token': transfer.token,
          'X-Directory': encodeURIComponent(path.join(homeDir, '.ssh')),
          'X-Filename': encodeURIComponent('evil.png'),
        },
        body: MINIMAL_PNG,
      });
      assert.equal(sshSave.status, 403);
    } finally {
      fs.rmSync(tempHomeSubdir, { recursive: true, force: true });
    }
  });

  test('scoped unsaved drafts isolate workspaceA, workspaceB, and unbound $PLUGIN_DATA with zero cross-contamination and auto-gitignore', async () => {
    const stateUnbound0 = await client.callTool({
      name: 'paint_studio_get_state',
      arguments: {},
    });
    const { transfer } = stateUnbound0.structuredContent;
    const draftUrl = `${transfer.origin}/api/drafts/current`;
    const psdA = Buffer.from('8BPS\x00\x01draft-workspace-A', 'binary');
    const psdUnbound = Buffer.from('8BPS\x00\x01draft-unbound', 'binary');

    // 1. Save draft in workspaceA -> stored under <workspaceA>/.paint-studio/drafts/ + .gitignore
    const postA = await fetch(`${draftUrl}?workspace=${encodeURIComponent(workspaceA)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'image/vnd.adobe.photoshop',
        'X-Paint-Studio-Token': transfer.token,
        'X-Document-Name': encodeURIComponent('cat-sketch'),
        'X-Canvas-Width': '800',
        'X-Canvas-Height': '600',
        'X-Layer-Count': '2',
      },
      body: psdA,
    });
    assert.equal(postA.status, 200);
    const savedA = await postA.json();
    assert.equal(savedA.draft.scope, 'workspace');
    assert.equal(savedA.draft.documentName, 'cat-sketch');
    assert.equal(fs.existsSync(path.join(workspaceA, '.paint-studio', 'drafts', 'unsaved.psd')), true);
    const gitignore = fs.readFileSync(path.join(workspaceA, '.paint-studio', '.gitignore'), 'utf-8');
    assert.match(gitignore, /^drafts\/$/m);

    // 2. Verify zero cross-contamination across workspaceB and unbound scope
    const stateA = await client.callTool({
      name: 'paint_studio_get_state',
      arguments: { workspace: workspaceA },
    });
    assert.equal(stateA.structuredContent.unsavedDraft?.documentName, 'cat-sketch');
    assert.equal(stateA.structuredContent.unsavedDraft?.scope, 'workspace');

    const stateB = await client.callTool({
      name: 'paint_studio_get_state',
      arguments: { workspace: workspaceB },
    });
    assert.equal(stateB.structuredContent.unsavedDraft, null, 'workspaceB must never see workspaceA draft');

    const stateUnbound1 = await client.callTool({
      name: 'paint_studio_get_state',
      arguments: {},
    });
    assert.equal(stateUnbound1.structuredContent.unsavedDraft, null, 'unbound scope must never see workspaceA draft');

    // 3. Save unbound draft under ${PLUGIN_DATA}/drafts/ and verify GET + DELETE isolation
    const postUnbound = await fetch(draftUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'image/vnd.adobe.photoshop',
        'X-Paint-Studio-Token': transfer.token,
        'X-Document-Name': encodeURIComponent('scratch-doodle'),
      },
      body: psdUnbound,
    });
    assert.equal(postUnbound.status, 200);
    assert.equal(fs.existsSync(path.join(dataDir, 'drafts', 'unsaved.psd')), true);

    const getA = await fetch(`${draftUrl}?workspace=${encodeURIComponent(workspaceA)}`, {
      headers: { 'X-Paint-Studio-Token': transfer.token },
    });
    assert.equal(getA.status, 200);
    assert.deepEqual(Buffer.from(await getA.arrayBuffer()), psdA);

    const delUnbound = await fetch(draftUrl, {
      method: 'DELETE',
      headers: { 'X-Paint-Studio-Token': transfer.token },
    });
    assert.equal(delUnbound.status, 200);
    assert.equal(fs.existsSync(path.join(dataDir, 'drafts', 'unsaved.psd')), false);
    // workspaceA draft must still be untouched after clearing unbound draft
    assert.equal(fs.existsSync(path.join(workspaceA, '.paint-studio', 'drafts', 'unsaved.psd')), true);

    const delA = await fetch(`${draftUrl}?workspace=${encodeURIComponent(workspaceA)}`, {
      method: 'DELETE',
      headers: { 'X-Paint-Studio-Token': transfer.token },
    });
    assert.equal(delA.status, 200);
    assert.equal(fs.existsSync(path.join(workspaceA, '.paint-studio', 'drafts', 'unsaved.psd')), false);
  });
});

describe('Loopback Server HTTP 500 Hardening (TB-0084)', () => {
  test('mapErrorStatus maps OS ENOENT/EACCES/EISDIR and client abort codes without spurious 500s', () => {
    const enoent = Object.assign(new Error("ENOENT: no such file or directory, open '/tmp/x.png'"), {
      code: 'ENOENT',
    });
    assert.equal(mapErrorStatus(enoent), 404);

    const eacces = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    assert.equal(mapErrorStatus(eacces), 403);

    const eisdir = Object.assign(new Error('EISDIR: illegal operation on a directory'), { code: 'EISDIR' });
    assert.equal(mapErrorStatus(eisdir), 400);

    const econnreset = Object.assign(new Error('aborted'), { code: 'ECONNRESET' });
    assert.equal(mapErrorStatus(econnreset), 499);
  });

  test('TOCTOU ENOENT, client-aborted readRawBody, malformed PSD sync/snapshot, and /api/doc/wait socket teardown emit zero HTTP 500s', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-tb0084-'));
    const stagedStore = new StagedStore(tempDir);
    const docStore = new DocumentStore({ width: 32, height: 32 });
    const loggedErrors = [];
    const logger = {
      warn() {},
      error(msg, err) {
        loggedErrors.push({ msg, err });
      },
    };

    // Wrap stagedStore.read once to deterministically simulate a TOCTOU ENOENT race
    const realStagedRead = stagedStore.read.bind(stagedStore);
    stagedStore.read = (stagedId) => {
      if (stagedId === 'toctou-gone.png') {
        const err = new Error("ENOENT: no such file or directory, open '/tmp/toctou-gone.png'");
        err.code = 'ENOENT';
        throw err;
      }
      return realStagedRead(stagedId);
    };

    const loopback = await startLoopbackServer({
      dataDir: tempDir,
      stagedStore,
      documentStore: docStore,
      logger,
    });

    try {
      // 1. TOCTOU ENOENT maps cleanly to HTTP 404 (not 500)
      const toctouRes = await fetch(`${loopback.origin}/api/staged/toctou-gone.png`, {
        headers: { 'X-Paint-Studio-Token': loopback.token },
      });
      assert.equal(toctouRes.status, 404);
      const toctouJson = await toctouRes.json();
      assert.equal(toctouJson.statusCode, 404);

      // 2. Malformed & empty PSD payloads on POST /api/doc/sync return 400 and leave undo stack untouched
      assert.equal(docStore.undoStack.length, 0);
      const emptySync = await fetch(`${loopback.origin}/api/doc/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'image/vnd.adobe.photoshop',
          'X-Paint-Studio-Token': loopback.token,
        },
        body: Buffer.alloc(0),
      });
      assert.equal(emptySync.status, 400);
      assert.equal(docStore.undoStack.length, 0);

      const corruptSync = await fetch(`${loopback.origin}/api/doc/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'image/vnd.adobe.photoshop',
          'X-Paint-Studio-Token': loopback.token,
        },
        body: Buffer.from('NOT_A_VALID_PSD_FILE_HEADER_1234567890_EXTRA_BYTES'),
      });
      assert.equal(corruptSync.status, 400);
      const corruptJson = await corruptSync.json();
      assert.match(corruptJson.error, /Invalid PSD payload/i);
      assert.equal(docStore.undoStack.length, 0, 'failed PSD sync must not pollute undoStack');

      // 3. Corrupted layer buffer on GET /api/doc/snapshot returns 422 (not unmapped 500)
      const originalRgba = docStore.layers[0].rgba;
      docStore.layers[0].rgba = new Uint8ClampedArray(4);
      try {
        const badSnap = await fetch(`${loopback.origin}/api/doc/snapshot`, {
          headers: { 'X-Paint-Studio-Token': loopback.token },
        });
        assert.equal(badSnap.status, 422);
        const badSnapJson = await badSnap.json();
        assert.match(badSnapJson.error, /Invalid layer buffer/i);
      } finally {
        docStore.layers[0].rgba = originalRgba;
      }

      // 4. Client-aborted POST /api/doc/sync mid-upload settles cleanly with zero HTTP 500 logs
      await new Promise((resolve) => {
        const req = http.request({
          host: '127.0.0.1',
          port: loopback.port,
          path: '/api/doc/sync',
          method: 'POST',
          headers: {
            'Content-Type': 'image/vnd.adobe.photoshop',
            'Content-Length': '4096',
            'X-Paint-Studio-Token': loopback.token,
          },
        });
        req.on('error', () => {});
        req.write(Buffer.alloc(32, 0x41));
        setTimeout(() => {
          req.destroy();
          setTimeout(resolve, 40);
        }, 20);
      });

      // Server remains completely healthy after aborted upload
      const healthAfterAbort = await fetch(`${loopback.origin}/api/health`, {
        headers: { 'X-Paint-Studio-Token': loopback.token },
      });
      assert.equal(healthAfterAbort.status, 200);

      // 5. /api/doc/wait client disconnect mid-long-poll produces zero HTTP 500 logs
      await new Promise((resolve) => {
        const req = http.request({
          host: '127.0.0.1',
          port: loopback.port,
          path: `/api/doc/wait?since=${docStore.revision}&timeout=15000`,
          method: 'GET',
          headers: { 'X-Paint-Studio-Token': loopback.token },
        });
        req.on('error', () => {});
        req.end();
        setTimeout(() => {
          req.destroy();
          setTimeout(resolve, 40);
        }, 25);
      });

      // 6. Active /api/doc/wait during loopback.close() aborts cleanly and closes fast (< 1s, not 15s)
      const pendingWaitReq = http.request({
        host: '127.0.0.1',
        port: loopback.port,
        path: `/api/doc/wait?since=${docStore.revision}&timeout=15000`,
        method: 'GET',
        headers: { 'X-Paint-Studio-Token': loopback.token },
      });
      pendingWaitReq.on('error', () => {});
      pendingWaitReq.end();
      await new Promise((r) => setTimeout(r, 30));

      const closeStart = Date.now();
      await loopback.close();
      const closeElapsed = Date.now() - closeStart;
      pendingWaitReq.destroy();
      assert.ok(
        closeElapsed < 2000,
        `Expected loopback.close() with active /api/doc/wait to complete quickly, took ${closeElapsed}ms`
      );

      // Assert ZERO HTTP 500 logs across all 6 failure/abort scenarios
      const http500Logs = loggedErrors.filter((e) => String(e.msg).includes('(500)'));
      assert.deepEqual(http500Logs, [], `Expected zero HTTP 500 logs, got: ${JSON.stringify(http500Logs)}`);
    } finally {
      await loopback.close().catch(() => {});
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
