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

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transpileTsToDataUrl } from './helpers/ts-loader.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe('MCP App Bridge Utilities: RPC Queue, Chunked Base64, Downloads & Modalities', () => {
  let apiMod;

  before(async () => {
    apiMod = await import(
      transpileTsToDataUrl(path.resolve(__dirname, '../src/utils/api.ts'))
    );
  });

  test('createRpcConcurrencyQueue enforces 3-slot cap, rejects queued aborts immediately, and holds in-flight slots until settlement', async () => {
    const queue = apiMod.createRpcConcurrencyQueue(3);
    const deferreds = [];
    const makeDeferred = () => {
      let resolve;
      let reject;
      const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
      });
      const d = { promise, resolve, reject };
      deferreds.push(d);
      return d;
    };

    const started = [];
    const p1 = queue.enqueue(() => {
      started.push(1);
      return makeDeferred().promise;
    });
    const inFlightAbort = new AbortController();
    const p2 = queue.enqueue(
      () => {
        started.push(2);
        return makeDeferred().promise;
      },
      inFlightAbort.signal
    );
    const p3 = queue.enqueue(() => {
      started.push(3);
      return makeDeferred().promise;
    });

    // Queued item that will be aborted while waiting
    const queuedAbort = new AbortController();
    const pAbortedQueued = queue.enqueue(
      () => {
        started.push(99);
        return Promise.resolve('never');
      },
      queuedAbort.signal
    );

    const p4 = queue.enqueue(() => {
      started.push(4);
      return Promise.resolve('four');
    });

    assert.deepEqual(started, [1, 2, 3]);
    assert.equal(queue.inFlight, 3);
    assert.equal(queue.queued, 2);

    // Abort queued task while waiting -> rejects immediately and never starts
    queuedAbort.abort();
    await assert.rejects(pAbortedQueued, { name: 'AbortError' });
    assert.equal(queue.queued, 1);

    // Pre-aborted signal rejects without entering queue
    const preAborted = new AbortController();
    preAborted.abort();
    await assert.rejects(
      queue.enqueue(() => Promise.resolve('nope'), preAborted.signal),
      { name: 'AbortError' }
    );

    // Aborting an in-flight call's signal MUST NOT release its slot before underlying promise settles
    inFlightAbort.abort();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(queue.inFlight, 3);
    assert.deepEqual(started, [1, 2, 3], '4th call must wait until an in-flight promise settles');

    // Settling task 2 releases its slot and starts task 4
    deferreds[1].reject(new Error('aborted on transport'));
    await assert.rejects(p2, /aborted on transport/);
    assert.equal(await p4, 'four');
    assert.deepEqual(started, [1, 2, 3, 4]);

    deferreds[0].resolve('one');
    deferreds[2].resolve('three');
    assert.equal(await p1, 'one');
    assert.equal(await p3, 'three');
    assert.equal(queue.inFlight, 0);
    assert.equal(queue.queued, 0);
  });

  test('uint8ArrayToBase64 cleanly encodes multi-chunk (>64 KiB) payloads', () => {
    const bytes = new Uint8Array(70_000);
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = i & 0xff;
    }
    const encoded = apiMod.uint8ArrayToBase64(bytes);
    const decoded = Buffer.from(encoded, 'base64');
    assert.equal(decoded.length, bytes.length);
    assert.deepEqual(Uint8Array.from(decoded), bytes);
  });

  test('downloadViaHostOrBrowser respects user cancellation, uses resource_link over 512 KiB, and falls back once when unsupported', async () => {
    const smallBlob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' });
    let fallbackCalls = 0;

    // 1. User cancelled (isError: true) must NOT trigger browser fallback
    const cancelledResult = await apiMod.downloadViaHostOrBrowser({
      blob: smallBlob,
      filename: 'art.png',
      mimeType: 'image/png',
      triggerBrowserFallback: () => {
        fallbackCalls++;
      },
      app: {
        getHostCapabilities: () => ({ downloadFile: {} }),
        downloadFile: async () => ({ isError: true }),
      },
    });
    assert.equal(cancelledResult, 'cancelled');
    assert.equal(fallbackCalls, 0, 'cancelled host download must NOT fall through to browser download');

    // 2. Small blob uses embedded resource via host
    let capturedDownloadParams = null;
    const hostSmallResult = await apiMod.downloadViaHostOrBrowser({
      blob: smallBlob,
      filename: 'art.png',
      mimeType: 'image/png',
      triggerBrowserFallback: () => {
        fallbackCalls++;
      },
      app: {
        getHostCapabilities: () => ({ downloadFile: {} }),
        downloadFile: async (params) => {
          capturedDownloadParams = params;
          return {};
        },
      },
    });
    assert.equal(hostSmallResult, 'host');
    assert.equal(fallbackCalls, 0);
    assert.equal(capturedDownloadParams.contents[0].type, 'resource');
    assert.equal(capturedDownloadParams.contents[0].resource.blob, Buffer.from([1, 2, 3, 4]).toString('base64'));

    // 3. Large blob (>512 KiB) stages via resource_link
    const largeBlob = new Blob([new Uint8Array(600 * 1024)], { type: 'image/vnd.adobe.photoshop' });
    let stagedCount = 0;
    const hostLargeResult = await apiMod.downloadViaHostOrBrowser({
      blob: largeBlob,
      filename: 'big.psd',
      mimeType: 'image/vnd.adobe.photoshop',
      triggerBrowserFallback: () => {
        fallbackCalls++;
      },
      stageForLink: async () => {
        stagedCount++;
        return { resourceUri: 'paint-studio://staged/big.psd' };
      },
      app: {
        getHostCapabilities: () => ({ downloadFile: {} }),
        downloadFile: async (params) => {
          capturedDownloadParams = params;
          return {};
        },
      },
    });
    assert.equal(hostLargeResult, 'host');
    assert.equal(stagedCount, 1);
    assert.equal(capturedDownloadParams.contents[0].type, 'resource_link');
    assert.equal(capturedDownloadParams.contents[0].uri, 'paint-studio://staged/big.psd');

    // 4. Unsupported host triggers browser fallback exactly once
    const browserResult = await apiMod.downloadViaHostOrBrowser({
      blob: smallBlob,
      filename: 'art.png',
      mimeType: 'image/png',
      triggerBrowserFallback: () => {
        fallbackCalls++;
      },
      app: {
        getHostCapabilities: () => ({}),
        downloadFile: async () => ({}),
      },
    });
    assert.equal(browserResult, 'browser');
    assert.equal(fallbackCalls, 1);
  });

  test('sendChatMessage and attachToModelContext adapt cleanly to per-modality capabilities', async () => {
    const tinyPng = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });

    // Text-only host: sendChatMessage sends only text
    let sentMsg = null;
    await apiMod.sendChatMessage('Look\n\nFile: /a.png\nResource: paint-studio://staged/a.png', {
      imageBlob: tinyPng,
      mimeType: 'image/png',
      app: {
        getHostCapabilities: () => ({ message: { text: {} } }),
        sendMessage: async (p) => {
          sentMsg = p;
          return {};
        },
      },
    });
    assert.equal(sentMsg.content.length, 1);
    assert.equal(sentMsg.content[0].type, 'text');

    // Multimodal host advertising message.image: sends text + image
    await apiMod.sendChatMessage('Look\n\nFile: /a.png\nResource: paint-studio://staged/a.png', {
      imageBlob: tinyPng,
      mimeType: 'image/png',
      app: {
        getHostCapabilities: () => ({ message: { text: {}, image: {} } }),
        sendMessage: async (p) => {
          sentMsg = p;
          return {};
        },
      },
    });
    assert.equal(sentMsg.content.length, 2);
    assert.equal(sentMsg.content[0].type, 'text');
    assert.equal(sentMsg.content[1].type, 'image');
    assert.equal(sentMsg.content[1].mimeType, 'image/png');

    // Text-only updateModelContext ({ text: {} }) omits unsupported resource_link
    let ctxParams = null;
    await apiMod.attachToModelContext({
      text: 'Notes',
      resourceUri: 'paint-studio://staged/a.png',
      name: 'a.png',
      mimeType: 'image/png',
      imageBlob: tinyPng,
      app: {
        getHostCapabilities: () => ({ updateModelContext: { text: {} } }),
        updateModelContext: async (p) => {
          ctxParams = p;
          return {};
        },
      },
    });
    assert.equal(ctxParams.content.length, 1);
    assert.equal(ctxParams.content[0].type, 'text');

    // Multimodal updateModelContext ({ resourceLink: {}, image: {} }) includes both
    await apiMod.attachToModelContext({
      resourceUri: 'paint-studio://staged/a.png',
      name: 'a.png',
      mimeType: 'image/png',
      imageBlob: tinyPng,
      app: {
        getHostCapabilities: () => ({ updateModelContext: { resourceLink: {}, image: {} } }),
        updateModelContext: async (p) => {
          ctxParams = p;
          return {};
        },
      },
    });
    assert.equal(ctxParams.content.length, 2);
    assert.equal(ctxParams.content[0].type, 'resource_link');
    assert.equal(ctxParams.content[1].type, 'image');

    // attachToModelContext and clearModelContext must throw when host returns isError: true
    await assert.rejects(
      apiMod.attachToModelContext({
        text: 'Notes',
        resourceUri: 'paint-studio://staged/a.png',
        name: 'a.png',
        mimeType: 'image/png',
        app: {
          getHostCapabilities: () => ({ updateModelContext: { text: {} } }),
          updateModelContext: async () => ({ isError: true }),
        },
      }),
      /attach context/i
    );

    await assert.rejects(
      apiMod.clearModelContext({
        getHostCapabilities: () => ({ updateModelContext: { text: {} } }),
        updateModelContext: async () => ({ isError: true }),
      }),
      /clear attached chat context/i
    );
  });

  test('iframe-memory canonical store, bind tokens, helpers, and zero draft/legacy exports', async () => {
    // generateBindToken produces 32 URL-safe chars
    const t1 = apiMod.generateBindToken();
    const t2 = apiMod.generateBindToken();
    assert.match(t1, /^[A-Za-z0-9_-]{32}$/);
    assert.match(t2, /^[A-Za-z0-9_-]{32}$/);
    assert.notEqual(t1, t2);

    // Starts unbound and formats $HOME scope cleanly without requiring a workspace
    apiMod.setActiveWorkspaceState('', null);
    assert.equal(apiMod.getActiveWorkspace(), '');
    assert.equal(apiMod.getActiveWorktree(), null);
    assert.equal(
      apiMod.formatWorkspaceRelativePath('/Users/example/Desktop', '/Users/example', true),
      '~/Desktop'
    );
    assert.equal(
      apiMod.formatWorkspaceRelativePath('/Users/example', '/Users/example', true),
      '~/'
    );

    // extractWorkspaceFromPayload reads canonical workspace only (ignores legacy workspaceDir)
    assert.equal(apiMod.extractWorkspaceFromPayload({ workspace: ' /repo/wt-a ' }), '/repo/wt-a');
    assert.equal(apiMod.extractWorkspaceFromPayload({ workspaceDir: '/legacy/path' }), '');

    // Single canonical store synchronizes setAppState, setActiveWorkspaceState, and setAuthSettings
    const initialAuth = {
      env_path: '/tmp/.env',
      env_exists: true,
      auth: {
        configured: false,
        backend: 'none',
        source: 'none',
        project: '',
        location: 'global',
        detail: 'Not configured',
      },
    };
    apiMod.setAppState({
      transfer: {
        origin: 'http://127.0.0.1:4321',
        token: 'tok-123',
        stageUrl: 'http://127.0.0.1:4321/api/stage',
        openUrl: 'http://127.0.0.1:4321/api/file',
        saveUrl: 'http://127.0.0.1:4321/api/save',
      },
      workspace: '',
      worktree: null,
      staged: [],
      settings: initialAuth,
    });
    assert.deepEqual(apiMod.getAuthSettings(), initialAuth);
    assert.deepEqual(apiMod.getAppState().settings, initialAuth);

    const verifiedAuth = {
      ...initialAuth,
      auth: {
        ...initialAuth.auth,
        configured: true,
        backend: 'gemini_api',
        detail: 'API key ready',
      },
    };
    apiMod.setAuthSettings(verifiedAuth);
    assert.deepEqual(apiMod.getAuthSettings(), verifiedAuth);
    assert.deepEqual(apiMod.getAppState().settings, verifiedAuth);

    // Pinning workspace + linked worktree updates both direct getters and canonical appState
    const wt = {
      kind: 'linked',
      repo: 'paint-studio',
      branch: 'feat/v023',
    };
    apiMod.setActiveWorkspaceState('/repo/wt-feature', wt);
    assert.equal(apiMod.getActiveWorkspace(), '/repo/wt-feature');
    assert.deepEqual(apiMod.getActiveWorktree(), wt);
    assert.equal(apiMod.getAppState().workspace, '/repo/wt-feature');
    assert.deepEqual(apiMod.getAppState().worktree, wt);

    // Clearing workspace clears worktree too across the canonical store
    apiMod.setActiveWorkspaceState('', null);
    assert.equal(apiMod.getActiveWorkspace(), '');
    assert.equal(apiMod.getActiveWorktree(), null);
    assert.equal(apiMod.getAppState().workspace, '');
    assert.equal(apiMod.getAppState().worktree, null);

    // Shared helper checks
    assert.equal(apiMod.formatErrorMessage(new Error('  boom  '), 'fallback'), 'boom');
    assert.equal(apiMod.formatErrorMessage('  oops  ', 'fallback'), 'oops');
    assert.equal(apiMod.formatErrorMessage(null, 'fallback'), 'fallback');
    assert.equal(apiMod.formatWorkspaceRelativePath('/a/b/repo', '/a/b/repo'), 'repo/');
    assert.equal(
      apiMod.formatWorkspaceRelativePath('/a/b/repo/src/img', '/a/b/repo'),
      'repo/src/img'
    );
    assert.equal(apiMod.formatWorkspaceRelativePath('', '/a/b/repo'), 'Home (~/)');

    // Removed draft & legacy exports must be absent
    assert.equal(apiMod.saveDraftBinary, undefined);
    assert.equal(apiMod.loadDraftBinary, undefined);
    assert.equal(apiMod.clearDraftBinary, undefined);
    assert.equal(apiMod.ensureAppState, undefined);
    assert.equal(apiMod.callSetWorkspace, undefined);
    assert.equal(apiMod.getStudioMode, undefined);
  });

  test('callWaitWorkspaceBind aborts immediately via AbortSignal (pre-aborted and in-flight)', async () => {
    // 1. Pre-aborted signal rejects without invoking callServerTool
    const preAborted = new AbortController();
    preAborted.abort();
    let called = 0;
    await assert.rejects(
      apiMod.callWaitWorkspaceBind('bind-tok-1', 12_000, {
        signal: preAborted.signal,
        app: {
          callServerTool: async () => {
            called++;
            return { structuredContent: { bound: false, payload: null } };
          },
        },
      }),
      { name: 'AbortError' }
    );
    assert.equal(called, 0);

    // 2. Direct AbortSignal overload also rejects when aborted before dispatch
    await assert.rejects(
      apiMod.callWaitWorkspaceBind('bind-tok-direct', 12_000, preAborted.signal),
      { name: 'AbortError' }
    );

    // 3. In-flight abort cancels immediately via forwarded signal
    const inFlightAc = new AbortController();
    let observedSignal = null;
    const pendingBind = apiMod.callWaitWorkspaceBind('bind-tok-2', 12_000, {
      signal: inFlightAc.signal,
      app: {
        callServerTool: (_params, opts) => {
          observedSignal = opts?.signal ?? null;
          return new Promise((_resolve, reject) => {
            opts?.signal?.addEventListener(
              'abort',
              () => {
                const err = new Error('Bind wait cancelled');
                err.name = 'AbortError';
                reject(err);
              },
              { once: true }
            );
          });
        },
      },
    });

    await new Promise((r) => setTimeout(r, 5));
    assert.equal(observedSignal, inFlightAc.signal);
    inFlightAc.abort();
    await assert.rejects(pendingBind, { name: 'AbortError' });

    // 4. Subsequent normal bind succeeds cleanly (slot freed)
    const boundRes = await apiMod.callWaitWorkspaceBind('bind-tok-3', 12_000, {
      app: {
        callServerTool: async () => ({
          structuredContent: {
            bound: true,
            payload: { workspace: '/repo/bound', needsWorkspace: false },
          },
        }),
      },
    });
    assert.equal(boundRes.bound, true);
    assert.equal(boundRes.payload?.workspace, '/repo/bound');
  });

  test('Kit bind view preserves connecting/error state across capability updates and cancels wait on notifyExternalBound', async () => {
    const { createConnectWorkspaceView, formatConnectMessage } = await import(
      '@danicat/mcp-app-kit-ui/bind'
    );

    function createMiniEl(tag) {
      const attrs = new Map();
      const listeners = new Map();
      const children = [];
      let parentNode = null;
      const el = {
        tagName: tag.toUpperCase(),
        className: '',
        type: '',
        hidden: false,
        disabled: false,
        textContent: '',
        children,
        get parentNode() {
          return parentNode;
        },
        set parentNode(p) {
          parentNode = p;
        },
        setAttribute(k, v) {
          attrs.set(k, String(v));
        },
        getAttribute(k) {
          return attrs.get(k) ?? null;
        },
        appendChild(child) {
          child.parentNode = el;
          children.push(child);
          return child;
        },
        remove() {
          if (parentNode) {
            const idx = parentNode.children.indexOf(el);
            if (idx !== -1) parentNode.children.splice(idx, 1);
            parentNode = null;
          }
        },
        addEventListener(type, fn) {
          if (!listeners.has(type)) listeners.set(type, []);
          listeners.get(type).push(fn);
        },
        click() {
          if (el.disabled) return;
          for (const fn of listeners.get('click') || []) {
            fn({ type: 'click', target: el });
          }
        },
      };
      return el;
    }

    const mockDoc = {
      createElement: (tag) => createMiniEl(tag),
      createElementNS: (_ns, tag) => createMiniEl(tag),
    };

    const findByClass = (root, cls) => {
      if (root.className.split(/\s+/).includes(cls)) return root;
      for (const child of root.children) {
        const hit = findByClass(child, cls);
        if (hit) return hit;
      }
      return null;
    };

    const sentEnvelopes = [];
    const boundPayloads = [];
    let observedWaitSignal = null;

    const handle = createConnectWorkspaceView({
      appName: 'Paint Studio',
      entrypointTool: 'open_paint_studio',
      canSendMessage: true,
      document: mockDoc,
      sendMessage: async (text) => {
        sentEnvelopes.push(text);
      },
      callWaitTool: async (_params, signal) => {
        observedWaitSignal = signal;
        return new Promise((_resolve, reject) => {
          signal.addEventListener(
            'abort',
            () => {
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            },
            { once: true }
          );
        });
      },
      onBound: (payload) => {
        boundPayloads.push(payload);
      },
    });

    const btn = findByClass(handle.element, 'kit-btn-primary');
    assert.ok(btn);
    assert.equal(handle.getState(), 'idle');
    assert.equal(btn.textContent, 'Connect Workspace');

    // Click triggers message envelope + sequential wait burst
    btn.click();
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(handle.getState(), 'connecting');
    assert.equal(btn.disabled, true);
    assert.equal(btn.textContent, 'Connecting...');
    assert.equal(sentEnvelopes.length, 1);
    assert.match(sentEnvelopes[0], /^\[Paint Studio · Connect Workspace\]/);
    assert.match(sentEnvelopes[0], /open_paint_studio/);
    assert.ok(observedWaitSignal);
    assert.equal(observedWaitSignal.aborted, false);

    // hostcontextchanged capability refresh preserves connecting state
    handle.setCanSendMessage(true);
    assert.equal(handle.getState(), 'connecting');
    assert.equal(btn.disabled, true);

    // Native ontoolresult arriving first aborts active wait and delivers bound once
    handle.notifyExternalBound({ workspace: '/repo/native-bound' });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(observedWaitSignal.aborted, true);
    assert.equal(handle.getState(), 'bound');
    assert.deepEqual(boundPayloads, [{ workspace: '/repo/native-bound' }]);

    // Verify canonical envelope helper with kit token (including bind_error guidance from kit v0.2.1)
    const tok = apiMod.generateBindToken();
    assert.equal(
      formatConnectMessage('Paint Studio', 'open_paint_studio', tok),
      `[Paint Studio · Connect Workspace]\nOpen this conversation's active workspace in Paint Studio by calling open_paint_studio with the active workspace path and bind_token "${tok}". If this conversation has no active workspace, call open_paint_studio with bind_token "${tok}" and bind_error "<reason>" instead of guessing a path.`
    );

    handle.destroy();
  });

  test('Kit AuthSetupController with toAuthStatusSnapshot enforces anti-auto-close guard and Continue gating', async () => {
    const { AuthSetupController } = await import('@danicat/mcp-app-kit-ui/auth-setup');

    const initialSettings = {
      env_path: '/plugin-data/.env',
      env_exists: false,
      auth: {
        configured: false,
        backend: 'none',
        source: 'none',
        project: '',
        location: 'global',
        detail: 'Not configured',
      },
    };
    const snapshot = apiMod.toAuthStatusSnapshot(initialSettings);
    assert.deepEqual(snapshot, {
      configured: false,
      backend: 'none',
      envPath: '/plugin-data/.env',
      envExists: false,
      source: 'none',
      project: '',
      location: 'global',
      detail: 'Not configured',
    });

    let continued = 0;
    const controller = new AuthSetupController({
      status: snapshot,
      open: true,
      allowDismiss: false,
      bridge: {
        configureEnterpriseAuth: async ({ project, location }) => ({
          status: {
            ...snapshot,
            configured: false,
            backend: 'gemini_enterprise',
            project,
            location,
            detail: 'Saved',
          },
        }),
        refreshAuth: async ({ expected_backend }) => ({
          ok: true,
          status: {
            ...snapshot,
            configured: true,
            backend: expected_backend,
            project: 'demo-proj',
            location: 'global',
            detail: 'Verified',
          },
        }),
      },
      onContinue: () => {
        continued++;
      },
    });

    // Save alone never enables Continue or closes the screen
    controller.setEnterpriseFields({ project: 'demo-proj', location: 'global' });
    await controller.saveEnterprise();
    assert.equal(controller.getSnapshot().authSetupOpen, true);
    assert.equal(controller.canContinue(), false);
    assert.equal(controller.continueSetup(), false);

    // Background status update turning configured=true must NEVER auto-close
    controller.receiveStatusUpdate({
      ...snapshot,
      configured: true,
      backend: 'gemini_enterprise',
      project: 'demo-proj',
      location: 'us-central1',
    });
    assert.equal(controller.getSnapshot().authSetupOpen, true);

    // Test passes -> enables Continue, still waits for explicit click
    await controller.testEnterprise();
    assert.equal(controller.getSnapshot().authSetupOpen, true);
    assert.equal(controller.canContinue(), true);
    assert.equal(continued, 0);

    // Explicit Continue closes screen and triggers callback
    assert.equal(controller.continueSetup(), true);
    assert.equal(controller.getSnapshot().authSetupOpen, false);
    assert.equal(continued, 1);
  });

  test('setUserThemePreference and applyHostContext layer user overrides cleanly over @danicat/mcp-app-kit-ui/theme', () => {
    const prevDocument = globalThis.document;
    const attrs = new Map();
    const styleProps = new Map();
    const rootEl = {
      dataset: {},
      style: {
        colorScheme: '',
        setProperty: (k, v) => styleProps.set(k, v),
        removeProperty: (k) => styleProps.delete(k),
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k) ?? null,
      removeAttribute: (k) => attrs.delete(k),
    };
    globalThis.document = { documentElement: rootEl };

    try {
      apiMod.setUserThemePreference('host');
      apiMod.applyHostContext({
        theme: 'dark',
        styles: { variables: { '--color-background-primary': '#10141c' } },
      });
      assert.equal(attrs.get('data-theme'), 'dark');
      assert.equal(rootEl.dataset.themeSource, 'host');
      assert.equal(styleProps.get('--color-background-primary'), '#10141c');

      // Explicit user light override persists even when host sends dark update
      apiMod.setUserThemePreference('light');
      assert.equal(attrs.get('data-theme'), 'light');
      assert.equal(rootEl.dataset.themeSource, 'user');

      apiMod.applyHostContext({ theme: 'dark' });
      assert.equal(attrs.get('data-theme'), 'light');
      assert.equal(rootEl.dataset.themeSource, 'user');

      // Restoring Follow Host reapplies last host theme
      apiMod.setUserThemePreference('host');
      assert.equal(attrs.get('data-theme'), 'dark');
      assert.equal(rootEl.dataset.themeSource, 'host');
    } finally {
      globalThis.document = prevDocument;
    }
  });
});
