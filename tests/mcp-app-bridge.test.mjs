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
    await new Promise((r) => setImmediate(r));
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

    // Text-only updateModelContext ({ text: {} }) omits unsupported resource_link and sets chip label metadata
    let ctxParams = null;
    await apiMod.attachToModelContext({
      text: 'Notes',
      chipLabel: 'Paint Studio · Canvas 800×600 PNG',
      chipDescription: 'Reference canvas',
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
    assert.equal(
      ctxParams.content[0]._meta?.['com.google.antigravity/ui']?.label,
      'Paint Studio · Canvas 800×600 PNG'
    );
    assert.equal(
      ctxParams.content[0]._meta?.['com.google.antigravity/ui']?.description,
      'Reference canvas'
    );

    // Multimodal updateModelContext ({ resourceLink: {}, image: {} }) includes both + title + group metadata
    await apiMod.attachToModelContext({
      chipLabel: 'Paint Studio · Canvas 800×600 PNG',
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
    assert.equal(ctxParams.content[0].title, 'Paint Studio · Canvas 800×600 PNG');
    assert.equal(
      ctxParams.content[0]._meta?.['com.google.antigravity/ui']?.group?.label,
      'Paint Studio · Canvas 800×600 PNG'
    );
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

  test('iframe-memory canonical store, bind tokens, auth snapshot mapping, and path helpers', async () => {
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

    // toAuthStatusSnapshot maps snake_case server payload to kit camelCase snapshot
    assert.deepEqual(apiMod.toAuthStatusSnapshot(initialAuth), {
      configured: false,
      backend: 'none',
      envPath: '/tmp/.env',
      envExists: true,
      source: 'none',
      project: '',
      location: 'global',
      detail: 'Not configured',
    });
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
    let notifyDispatched;
    const dispatched = new Promise((resolve) => {
      notifyDispatched = resolve;
    });
    const pendingBind = apiMod.callWaitWorkspaceBind('bind-tok-2', 12_000, {
      signal: inFlightAc.signal,
      app: {
        callServerTool: (_params, opts) => {
          observedSignal = opts?.signal ?? null;
          notifyDispatched();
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

    await dispatched;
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

  test('setUserThemePreference and applyHostContext isolate explicit Light/Dark overrides from host variables and css', () => {
    const prevDocument = globalThis.document;
    const attrs = new Map();
    const styleProps = new Map();
    const headChildren = [];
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
    const makeStyleEl = () => {
      const elAttrs = new Map();
      const el = {
        tagName: 'STYLE',
        textContent: '',
        setAttribute: (k, v) => elAttrs.set(k, String(v)),
        getAttribute: (k) => elAttrs.get(k) ?? null,
        hasAttribute: (k) => elAttrs.has(k),
        remove: () => {
          const idx = headChildren.indexOf(el);
          if (idx !== -1) headChildren.splice(idx, 1);
        },
      };
      return el;
    };
    globalThis.document = {
      documentElement: rootEl,
      head: {
        appendChild: (child) => {
          headChildren.push(child);
          return child;
        },
        querySelector: (sel) => {
          if (sel === 'style[data-kit-host-fonts]') {
            return headChildren.find((c) => c.hasAttribute('data-kit-host-fonts')) ?? null;
          }
          return null;
        },
      },
      createElement: () => makeStyleEl(),
    };

    try {
      apiMod.setUserThemePreference('host');
      apiMod.applyHostContext({
        theme: 'light',
        styles: {
          variables: { '--color-background-primary': '#ffffff', '--color-text-primary': '#111111' },
          css: { fonts: '@font-face { font-family: "HostLightFont"; src: local("Arial"); }' },
        },
      });
      assert.equal(attrs.get('data-theme'), 'light');
      assert.equal(rootEl.dataset.themeSource, 'host');
      assert.equal(styleProps.get('--color-background-primary'), '#ffffff');
      assert.ok(
        globalThis.document.head.querySelector('style[data-kit-host-fonts]'),
        'Expected host fonts style tag in System (host) mode'
      );

      // Explicit user dark override strips host variables AND host CSS/font tags
      apiMod.setUserThemePreference('dark');
      assert.equal(attrs.get('data-theme'), 'dark');
      assert.equal(rootEl.dataset.themeSource, 'user');
      assert.equal(styleProps.get('--color-background-primary'), undefined);
      assert.equal(
        globalThis.document.head.querySelector('style[data-kit-host-fonts]'),
        null,
        'Explicit Dark override must strip host-injected style[data-kit-host-fonts]'
      );

      // Subsequent host update with light variables + css must be ignored while in explicit Dark mode
      apiMod.applyHostContext({
        theme: 'light',
        styles: {
          variables: { '--color-background-primary': '#fefefe' },
          css: { fonts: '@font-face { font-family: "HostLightFont2"; src: local("Arial"); }' },
        },
      });
      assert.equal(attrs.get('data-theme'), 'dark');
      assert.equal(rootEl.dataset.themeSource, 'user');
      assert.equal(styleProps.get('--color-background-primary'), undefined);
      assert.equal(globalThis.document.head.querySelector('style[data-kit-host-fonts]'), null);

      // Restoring System (host) reapplies last host theme, variables, and css
      apiMod.setUserThemePreference('host');
      assert.equal(attrs.get('data-theme'), 'light');
      assert.equal(rootEl.dataset.themeSource, 'host');
      assert.equal(styleProps.get('--color-background-primary'), '#fefefe');
      assert.ok(
        globalThis.document.head.querySelector('style[data-kit-host-fonts]')?.textContent.includes('HostLightFont2'),
        'Expected host css fonts restored when switching back to System (host)'
      );
    } finally {
      globalThis.document = prevDocument;
    }
  });
});
