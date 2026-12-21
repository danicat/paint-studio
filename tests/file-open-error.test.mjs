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

function createMockDom() {
  const elementsById = new Map();
  const windowListeners = new Map();

  function createElement(tagName) {
    const attributes = new Map();
    const listeners = new Map();
    const classes = new Set();
    const children = [];
    let id = '';
    let className = '';
    let textContent = '';
    let innerHTML = '';

    const el = {
      tagName: tagName.toUpperCase(),
      type: '',
      href: '',
      style: {},
      children,
      focused: false,
      classList: {
        add(...names) {
          for (const n of names) classes.add(n);
        },
        remove(...names) {
          for (const n of names) classes.delete(n);
        },
        contains(name) {
          return classes.has(name);
        },
      },
      get id() {
        return id;
      },
      set id(val) {
        if (id) elementsById.delete(id);
        id = String(val);
        if (id) elementsById.set(id, el);
      },
      get className() {
        return className;
      },
      set className(val) {
        className = String(val);
      },
      get textContent() {
        if (children.length > 0 && !textContent) {
          return children.map((c) => c.textContent).join('');
        }
        return textContent;
      },
      set textContent(val) {
        textContent = String(val ?? '');
        if (textContent === '') {
          children.length = 0;
        }
      },
      get innerHTML() {
        return innerHTML;
      },
      set innerHTML(val) {
        innerHTML = String(val ?? '');
      },
      setAttribute(name, value) {
        attributes.set(name, String(value));
      },
      getAttribute(name) {
        return attributes.get(name) ?? null;
      },
      appendChild(child) {
        children.push(child);
        return child;
      },
      remove() {
        if (id) elementsById.delete(id);
        const idx = body.children.indexOf(el);
        if (idx !== -1) body.children.splice(idx, 1);
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx !== -1) list.splice(idx, 1);
      },
      dispatchEvent(event) {
        for (const fn of [...(listeners.get(event.type) || [])]) {
          fn(event);
        }
      },
      click() {
        el.dispatchEvent({ type: 'click', preventDefault() {} });
      },
      focus() {
        el.focused = true;
      },
      findAllText() {
        const parts = [];
        if (textContent) parts.push(textContent);
        for (const child of children) {
          parts.push(child.findAllText());
        }
        return parts.join('\n');
      },
    };
    return el;
  }

  const body = createElement('body');

  const documentMock = {
    body,
    createElement,
    getElementById(id) {
      return elementsById.get(id) ?? null;
    },
  };

  const windowMock = {
    location: {
      href: 'https://example.invalid/',
      protocol: 'https:',
      hostname: 'example.invalid',
      search: '',
    },
    innerWidth: 500,
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = windowListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    },
    dispatchEvent(event) {
      for (const fn of [...(windowListeners.get(event.type) || [])]) {
        fn(event);
      }
    },
  };
  windowMock.self = windowMock;
  windowMock.top = windowMock;

  return { documentMock, windowMock, elementsById };
}

describe('File-open error parsing, plain-English error guards, and 404 overlay', () => {
  let apiMod;
  let NotificationManager;
  let dom;

  before(async () => {
    dom = createMockDom();
    globalThis.document = dom.documentMock;
    globalThis.window = dom.windowMock;
    globalThis.requestAnimationFrame = (cb) => {
      cb(0);
      return 1;
    };

    const apiUrl = transpileTsToDataUrl(path.resolve(__dirname, '../src/utils/api.ts'));
    apiMod = await import(apiUrl);

    const notifUrl = transpileTsToDataUrl(path.resolve(__dirname, '../src/ui/Notification.ts'));
    const notifMod = await import(notifUrl);
    NotificationManager = notifMod.NotificationManager;
  });

  test('parseApiErrorMessage extracts clean error strings from JSON and plain text', () => {
    const jsonErr = JSON.stringify({
      error: 'File not found: "/Users/petruzalek/workspace/logo.svg.png"',
      statusCode: 404,
    });
    assert.equal(
      apiMod.parseApiErrorMessage(jsonErr, 404, 'Not Found'),
      'File not found: "/Users/petruzalek/workspace/logo.svg.png"'
    );
    assert.equal(apiMod.parseApiErrorMessage('Plain text failure', 500, 'Error'), 'Plain text failure');
    assert.equal(apiMod.parseApiErrorMessage('   ', 404, 'Not Found'), 'HTTP 404: Not Found');
  });

  test('getTransferConfig throws plain-English startup error with zero implementation leaks', () => {
    assert.equal(apiMod.getStudioMode, undefined);
    assert.equal(apiMod.callSetWorkspace, undefined);
    assert.equal(apiMod.saveDraftBinary, undefined);
    assert.equal(apiMod.loadDraftBinary, undefined);
    assert.equal(apiMod.clearDraftBinary, undefined);
    assert.equal(apiMod.ensureAppState, undefined);
    assert.throws(
      () => apiMod.getTransferConfig(),
      (err) => {
        assert.match(err.message, /still starting up/i);
        assert.equal(/loopback transfer channel|app state bootstrap/i.test(err.message), false);
        return true;
      }
    );
  });

  test('isOverlayBlocking and shouldIgnoreCanvasShortcut block behind auth, connect, dialog[open], and .modal-overlay gates', async () => {
    const modalMod = await import(
      transpileTsToDataUrl(path.resolve(__dirname, '../src/ui/Modal.ts'))
    );

    const prevInput = globalThis.HTMLInputElement;
    const prevTextarea = globalThis.HTMLTextAreaElement;
    const prevSelect = globalThis.HTMLSelectElement;
    const prevQuerySelector = dom.documentMock.querySelector;
    globalThis.HTMLInputElement = class {};
    globalThis.HTMLTextAreaElement = class {};
    globalThis.HTMLSelectElement = class {};

    let activeGate = null;
    dom.documentMock.querySelector = (selector) => {
      if (!activeGate) return null;
      const parts = selector.split(',').map((s) => s.trim());
      return parts.includes(activeGate) ? { tagName: 'DIV' } : null;
    };

    try {
      const spaceEvent = { target: { isContentEditable: false }, code: 'Space', key: ' ' };

      assert.equal(modalMod.isOverlayBlocking(), false);
      assert.equal(modalMod.shouldIgnoreCanvasShortcut(spaceEvent), false);

      for (const gate of [
        '#auth-setup-root:not([hidden])',
        '#connect-workspace-view:not([hidden])',
        '.kit-auth-setup:not([hidden])',
        '.kit-auth-host:not([hidden])',
        '.kit-bind-overlay-host:not([hidden])',
        '[data-kit-bind-locked="true"]',
        'dialog[open]',
        '.modal-overlay',
      ]) {
        activeGate = gate;
        assert.equal(modalMod.isOverlayBlocking(), true, `Expected isOverlayBlocking() true for ${gate}`);
        assert.equal(
          modalMod.shouldIgnoreCanvasShortcut(spaceEvent),
          true,
          `Expected shouldIgnoreCanvasShortcut() true for ${gate}`
        );
      }

      activeGate = null;
      assert.equal(modalMod.isOverlayBlocking(), false);

      // Shadow-DOM open <dialog> inside .kit-settings-host or .kit-auth-dialog-host must also block canvas shortcuts
      const prevQuerySelectorAll = dom.documentMock.querySelectorAll;
      dom.documentMock.querySelectorAll = (selector) =>
        selector.includes('.kit-settings-host')
          ? [{ shadowRoot: { querySelector: (s) => (s === 'dialog[open]' ? { open: true } : null) } }]
          : [];
      try {
        assert.equal(modalMod.isOverlayBlocking(), true);
        assert.equal(modalMod.shouldIgnoreCanvasShortcut(spaceEvent), true);
      } finally {
        dom.documentMock.querySelectorAll = prevQuerySelectorAll;
      }
    } finally {
      dom.documentMock.querySelector = prevQuerySelector;
      globalThis.HTMLInputElement = prevInput;
      globalThis.HTMLTextAreaElement = prevTextarea;
      globalThis.HTMLSelectElement = prevSelect;
    }
  });

  test('fetchLoopback (from @danicat/mcp-app-kit-ui/loopback) produces actionable LoopbackFetchError diagnostics', async () => {
    await assert.rejects(
      () =>
        apiMod.fetchLoopback('http://127.0.0.1:62565/api/stage', {
          method: 'POST',
          action: 'Upload "cat-sketch.png"',
          fetchImpl: async () => {
            throw new TypeError('Failed to fetch');
          },
        }),
      (err) => {
        assert.equal(err instanceof apiMod.LoopbackFetchError, true);
        assert.notEqual(err.message.trim(), 'Failed to fetch');
        assert.match(err.message, /Upload "cat-sketch\.png" failed/i);
        assert.match(err.message, /re-open|reconnect|local loopback server/i);
        return true;
      }
    );

    await assert.rejects(
      () =>
        apiMod.fetchLoopback('http://127.0.0.1:62565/api/stage', {
          method: 'POST',
          token: 'test-token',
          action: 'Upload "cat-sketch.png"',
          fetchImpl: async (_url, init) => {
            const headers = new Headers(init?.headers);
            assert.equal(headers.get('Authorization'), 'Bearer test-token');
            return new Response(
              JSON.stringify({ error: 'Unauthorized: missing or invalid authentication token.' }),
              { status: 401, statusText: 'Unauthorized' }
            );
          },
        }),
      (err) => {
        assert.equal(err instanceof apiMod.LoopbackFetchError, true);
        assert.equal(err.status, 401);
        assert.equal(err.causeKind, 'auth');
        assert.match(err.message, /Upload "cat-sketch\.png" failed/i);
        assert.match(err.message, /token/i);
        return true;
      }
    );

    await assert.rejects(
      () =>
        apiMod.fetchLoopback('http://127.0.0.1:62565/api/save', {
          method: 'POST',
          action: 'Save "cat-sketch.png"',
          fetchImpl: async () =>
            new Response(JSON.stringify({ error: 'Access denied' }), {
              status: 403,
              statusText: 'Forbidden',
            }),
        }),
      (err) => {
        assert.equal(err instanceof apiMod.LoopbackFetchError, true);
        assert.equal(err.status, 403);
        assert.equal(err.causeKind, 'auth');
        assert.match(err.message, /Save "cat-sketch\.png" failed/i);
        assert.match(err.message, /workspace|session token/i);
        return true;
      }
    );
  });

  test('NotificationManager.fileNotFound renders dedicated 404 card and invokes onOpenBlankCanvas once', () => {
    NotificationManager.info('Opening "logo.svg.png"...');

    let blankCount = 0;
    const missingPath = '/tmp/missing/logo.svg.png';
    NotificationManager.fileNotFound({
      displayName: 'logo.svg.png',
      filePath: missingPath,
      onOpenBlankCanvas: () => {
        blankCount++;
      },
    });

    const overlay = dom.documentMock.getElementById('file-not-found-overlay');
    assert.ok(overlay, 'Expected #file-not-found-overlay to be mounted');
    assert.equal(dom.documentMock.getElementById('fatal-error-overlay'), null);

    const renderedText = overlay.findAllText();
    assert.ok(renderedText.includes('File Not Found'));
    assert.ok(renderedText.includes(missingPath));
    assert.ok(!renderedText.toLowerCase().includes('data corruption'));
    assert.ok(!renderedText.includes('Reload Application'));

    const blankBtn = dom.documentMock.getElementById('file-not-found-blank-btn');
    assert.ok(blankBtn, 'Expected Open Blank Canvas button');
    assert.equal(blankBtn.focused, true);

    blankBtn.click();
    assert.equal(blankCount, 1);
    assert.equal(dom.documentMock.getElementById('file-not-found-overlay'), null);

    NotificationManager.fileNotFound({
      displayName: 'logo.svg.png',
      filePath: missingPath,
      onOpenBlankCanvas: () => {
        blankCount++;
      },
    });
    dom.windowMock.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
    dom.windowMock.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
    assert.equal(blankCount, 2);
    assert.equal(dom.documentMock.getElementById('file-not-found-overlay'), null);
  });
});
