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
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transpileTsToDataUrl } from './helpers/ts-loader.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function flushAsync() {
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setImmediate(r));
  }
}

function createMockDom() {
  const elementsById = new Map();

  function createElement(tagName) {
    const attributes = new Map();
    const listeners = new Map();
    const classes = new Set();
    const children = [];
    let id = '';
    let className = '';
    let value = '';
    let textContent = '';
    let innerHTML = '';
    let hidden = false;
    let parentNode = null;

    const el = {
      tagName: tagName.toUpperCase(),
      style: { cssText: '', display: '' },
      dataset: {},
      disabled: false,
      width: 0,
      height: 0,
      type: '',
      title: '',
      get hidden() {
        return hidden;
      },
      set hidden(v) {
        hidden = Boolean(v);
      },
      get id() {
        return id;
      },
      set id(val) {
        if (id) elementsById.delete(id);
        id = String(val || '');
        if (id) elementsById.set(id, el);
      },
      get className() {
        return className;
      },
      set className(val) {
        className = String(val || '');
        classes.clear();
        for (const cls of className.split(/\s+/).filter(Boolean)) classes.add(cls);
      },
      classList: {
        add: (...names) => names.forEach((n) => classes.add(n)),
        remove: (...names) => names.forEach((n) => classes.delete(n)),
        toggle: (name, force) => {
          const next = force !== undefined ? Boolean(force) : !classes.has(name);
          if (next) classes.add(name);
          else classes.delete(name);
          return next;
        },
        contains: (name) => classes.has(name),
      },
      get value() {
        return value;
      },
      set value(v) {
        value = String(v ?? '');
      },
      get textContent() {
        return textContent;
      },
      set textContent(v) {
        textContent = String(v ?? '');
        if (textContent === '') {
          for (const child of children) {
            if (child.id) elementsById.delete(child.id);
          }
          children.length = 0;
        }
      },
      get innerHTML() {
        return innerHTML;
      },
      set innerHTML(v) {
        innerHTML = String(v ?? '');
      },
      get children() {
        return children;
      },
      setAttribute: (k, v) => {
        if (k === 'id') el.id = v;
        attributes.set(k, String(v));
      },
      getAttribute: (k) => (attributes.has(k) ? attributes.get(k) : null),
      removeAttribute: (k) => {
        attributes.delete(k);
      },
      appendChild: (child) => {
        child.parentNode = el;
        children.push(child);
        return child;
      },
      remove: () => {
        if (el.id) elementsById.delete(el.id);
        if (parentNode && Array.isArray(parentNode.children)) {
          const idx = parentNode.children.indexOf(el);
          if (idx >= 0) parentNode.children.splice(idx, 1);
        }
        parentNode = null;
      },
      addEventListener: (type, fn) => {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatchEvent: (event) => {
        const type = typeof event === 'string' ? event : event.type;
        const ev = typeof event === 'string' ? { type, target: el, preventDefault() {} } : event;
        if (!ev.target) ev.target = el;
        for (const fn of listeners.get(type) || []) {
          fn(ev);
        }
        return true;
      },
      click: () => {
        if (el.disabled) return;
        el.dispatchEvent({ type: 'click', target: el, preventDefault() {} });
      },
      querySelector: (selector) => {
        if (selector.startsWith('#')) {
          return elementsById.get(selector.slice(1)) || null;
        }
        return null;
      },
      querySelectorAll: () => [],
      getContext: () => ({
        clearRect: () => {},
        drawImage: () => {},
      }),
      toBlob: (cb, mime = 'image/png') => {
        cb(new Blob([new Uint8Array([137, 80, 78, 71])], { type: mime }));
      },
    };
    return el;
  }

  // Build the AgentDock container with pre-wired elements when innerHTML is assigned
  function createDockContainer() {
    const container = createElement('footer');
    container.id = 'agent-dock';

    const banner = createElement('div');
    banner.id = 'dock-attached-banner';
    banner.hidden = true;
    const bannerLabel = createElement('span');
    bannerLabel.id = 'dock-attached-label';
    const clearBtn = createElement('button');
    clearBtn.id = 'dock-clear-attached-btn';
    const tray = createElement('div');
    tray.id = 'dock-context-tray';
    const input = createElement('textarea');
    input.id = 'agent-dock-input';
    const attachBtn = createElement('button');
    attachBtn.id = 'dock-attach-btn';
    const sendBtn = createElement('button');
    sendBtn.id = 'dock-send-btn';

    container.appendChild(banner);
    banner.appendChild(bannerLabel);
    banner.appendChild(clearBtn);
    container.appendChild(tray);
    container.appendChild(input);
    container.appendChild(attachBtn);
    container.appendChild(sendBtn);

    return {
      container,
      banner,
      bannerLabel,
      clearBtn,
      tray,
      input,
      attachBtn,
      sendBtn,
    };
  }

  const body = createElement('body');
  const statusRegion = createElement('div');
  statusRegion.id = 'studio-live-status';
  body.appendChild(statusRegion);

  const document = {
    body,
    documentElement: createElement('html'),
    createElement,
    getElementById: (id) => elementsById.get(id) || null,
    querySelector: (sel) => (sel.startsWith('#') ? elementsById.get(sel.slice(1)) || null : null),
    querySelectorAll: () => [],
  };

  return { document, body, createDockContainer, createElement };
}

describe('Agent Wire Envelope & Zone 4 Unified AgentDock', () => {
  let formatAgentArtworkMessage;
  let formatAgentMultiLayerMessage;
  let assertPlainTextEnvelope;
  let PLAIN_TEXT_ENVELOPE_FORBIDDEN_RE;
  let makeStagedCanvasFilename;
  let AgentDock;
  let originalGlobals;

  before(async () => {
    originalGlobals = {
      window: globalThis.window,
      document: globalThis.document,
      navigator: globalThis.navigator,
      HTMLElement: globalThis.HTMLElement,
      HTMLInputElement: globalThis.HTMLInputElement,
      HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
      HTMLSelectElement: globalThis.HTMLSelectElement,
      HTMLDialogElement: globalThis.HTMLDialogElement,
    };

    const dom = createMockDom();
    globalThis.document = dom.document;
    globalThis.HTMLElement = class {};
    globalThis.HTMLInputElement = class {};
    globalThis.HTMLTextAreaElement = class {};
    globalThis.HTMLSelectElement = class {};
    globalThis.HTMLDialogElement = class {};
    Object.defineProperty(globalThis, 'navigator', {
      value: { platform: 'MacIntel' },
      configurable: true,
    });
    globalThis.window = {
      location: { search: '', protocol: 'https:', href: 'https://example.invalid/' },
      addEventListener: () => {},
      removeEventListener: () => {},
      getComputedStyle: () => ({ display: 'flex' }),
    };

    const imageIOMod = await import(
      transpileTsToDataUrl(path.resolve(__dirname, '../src/utils/imageIO.ts'))
    );
    const dockMod = await import(
      transpileTsToDataUrl(path.resolve(__dirname, '../src/ui/AgentDock.ts'))
    );

    formatAgentArtworkMessage = imageIOMod.formatAgentArtworkMessage;
    formatAgentMultiLayerMessage = imageIOMod.formatAgentMultiLayerMessage;
    assertPlainTextEnvelope = imageIOMod.assertPlainTextEnvelope;
    PLAIN_TEXT_ENVELOPE_FORBIDDEN_RE = imageIOMod.PLAIN_TEXT_ENVELOPE_FORBIDDEN_RE;
    makeStagedCanvasFilename = imageIOMod.makeStagedCanvasFilename;
    AgentDock = dockMod.AgentDock;
  });

  after(() => {
    globalThis.window = originalGlobals.window;
    globalThis.document = originalGlobals.document;
    globalThis.HTMLElement = originalGlobals.HTMLElement;
    globalThis.HTMLInputElement = originalGlobals.HTMLInputElement;
    globalThis.HTMLTextAreaElement = originalGlobals.HTMLTextAreaElement;
    globalThis.HTMLSelectElement = originalGlobals.HTMLSelectElement;
    globalThis.HTMLDialogElement = originalGlobals.HTMLDialogElement;
    if (originalGlobals.navigator !== undefined) {
      Object.defineProperty(globalThis, 'navigator', {
        value: originalGlobals.navigator,
        configurable: true,
      });
    }
  });

  test('formatAgentArtworkMessage and formatAgentMultiLayerMessage emit distinct Attach vs Send plain-text envelopes with canonical single pointers', () => {
    const withNote = formatAgentArtworkMessage({
      filePath: '/data/staged/art.png',
      resourceUri: 'paint-studio://staged/art.png',
      comment: 'Make the hat blue',
      width: 800,
      height: 600,
      isSelection: false,
      intent: 'send',
    });
    assert.equal(
      withNote,
      '[Paint Studio · Request]\nMake the hat blue\n\nFile: /data/staged/art.png\nTarget: Canvas 800x600 PNG (flattened visible layers)'
    );
    assert.equal(withNote.includes('Resource:'), false, 'Never mix File: and Resource: for the same staged binary');
    assert.equal(PLAIN_TEXT_ENVELOPE_FORBIDDEN_RE.test(withNote), false);
    assertPlainTextEnvelope(withNote);

    const attachWithSameNote = formatAgentArtworkMessage({
      filePath: '/data/staged/art.png',
      resourceUri: 'paint-studio://staged/art.png',
      comment: 'Make the hat blue',
      width: 800,
      height: 600,
      isSelection: false,
      intent: 'attach',
    });
    assert.equal(
      attachWithSameNote,
      '[Paint Studio · Context]\nFile: /data/staged/art.png\nTarget: Canvas 800x600 PNG (flattened visible layers)\nContext: Make the hat blue'
    );
    assert.notEqual(attachWithSameNote, withNote, 'Attach and Send must never emit identical text payloads');
    assertPlainTextEnvelope(attachWithSameNote);

    // Scratch-only fallback emits Resource: when no local filePath is present
    const scratchOnly = formatAgentArtworkMessage({
      filePath: '',
      resourceUri: 'paint-studio://scratch/draft-1',
      width: 800,
      height: 600,
      intent: 'attach',
    });
    assert.equal(
      scratchOnly,
      '[Paint Studio · Context]\nResource: paint-studio://scratch/draft-1\nTarget: Canvas 800x600 PNG (flattened visible layers)\nContext: Active Paint Studio canvas attached for reference.'
    );
    assert.equal(scratchOnly.includes('File:'), false);

    const attachWithoutNote = formatAgentArtworkMessage({
      filePath: '/data/staged/art.png',
      resourceUri: 'paint-studio://staged/art.png',
      comment: '   ',
      width: 1024,
      height: 768,
      intent: 'attach',
    });
    assert.equal(
      attachWithoutNote,
      '[Paint Studio · Context]\nFile: /data/staged/art.png\nTarget: Canvas 1024x768 PNG (flattened visible layers)\nContext: Active Paint Studio canvas attached for reference.'
    );
    assertPlainTextEnvelope(attachWithoutNote);

    const selectionMsg = formatAgentArtworkMessage({
      filePath: '/data/staged/crop.png',
      resourceUri: 'paint-studio://staged/crop.png',
      comment: 'Tighten this spacing',
      width: 320,
      height: 180,
      isSelection: true,
      intent: 'send',
    });
    assert.equal(
      selectionMsg,
      '[Paint Studio · Request]\nTighten this spacing\n\nFile: /data/staged/crop.png\nTarget: Selection 320x180 PNG (cropped marquee)'
    );
    assertPlainTextEnvelope(selectionMsg);

    // Linked worktree places Workspace: and Worktree: <branch> (linked) immediately after File:; primary omits Worktree:
    const linkedWorktreeMsg = formatAgentArtworkMessage({
      filePath: '/data/staged/art.png',
      resourceUri: 'paint-studio://staged/art.png',
      workspace: '/Users/dev/worktrees/feat-v023',
      comment: 'Review branch sketch',
      width: 800,
      height: 600,
      intent: 'send',
      worktree: { kind: 'linked', repo: 'paint-studio', branch: 'feat/v023' },
    });
    assert.equal(
      linkedWorktreeMsg,
      '[Paint Studio · Request]\nReview branch sketch\n\nFile: /data/staged/art.png\nWorkspace: /Users/dev/worktrees/feat-v023\nWorktree: feat/v023 (linked)\nTarget: Canvas 800x600 PNG (flattened visible layers)'
    );
    assertPlainTextEnvelope(linkedWorktreeMsg);

    const primaryWorktreeMsg = formatAgentArtworkMessage({
      filePath: '/data/staged/art.png',
      resourceUri: 'paint-studio://staged/art.png',
      width: 800,
      height: 600,
      worktree: { kind: 'primary', repo: 'paint-studio', branch: 'main' },
    });
    assert.equal(primaryWorktreeMsg.includes('Worktree:'), false);
    assertPlainTextEnvelope(primaryWorktreeMsg);

    // Multi-layer envelopes use canonical single File: pointer + Worktree/Target/Context labels and stay distinct
    const multiSend = formatAgentMultiLayerMessage({
      layers: [
        { layerName: 'Lineart', filePath: '/data/staged/l1.png', resourceUri: 'paint-studio://staged/l1.png', width: 800, height: 600 },
        { layerName: 'Color', filePath: '/data/staged/l2.png', resourceUri: 'paint-studio://staged/l2.png', width: 800, height: 600 },
      ],
      comment: 'Clean up overlap',
      intent: 'send',
      worktree: { kind: 'linked', repo: 'paint-studio', branch: 'feat/v023' },
    });
    assert.equal(
      multiSend,
      '[Paint Studio · Request]\nClean up overlap\n\nFile: /data/staged/l1.png\nWorktree: feat/v023 (linked)\nTarget: Layer "Lineart" (800x600 PNG)\nFile: /data/staged/l2.png\nTarget: Layer "Color" (800x600 PNG)'
    );
    const multiAttach = formatAgentMultiLayerMessage({
      layers: [
        { layerName: 'Lineart', filePath: '/data/staged/l1.png', resourceUri: 'paint-studio://staged/l1.png', width: 800, height: 600 },
        { layerName: 'Color', filePath: '/data/staged/l2.png', resourceUri: 'paint-studio://staged/l2.png', width: 800, height: 600 },
      ],
      comment: 'Clean up overlap',
      intent: 'attach',
      worktree: { kind: 'linked', repo: 'paint-studio', branch: 'feat/v023' },
    });
    assert.equal(
      multiAttach,
      '[Paint Studio · Context]\nFile: /data/staged/l1.png\nWorktree: feat/v023 (linked)\nTarget: Layer "Lineart" (800x600 PNG)\nFile: /data/staged/l2.png\nTarget: Layer "Color" (800x600 PNG)\nContext: Clean up overlap'
    );
    assert.notEqual(multiAttach, multiSend);
    assert.equal(multiSend.includes('Layer:'), false, 'Multi-layer envelope must use canonical Target: label');
    assert.equal(multiSend.includes('Resource:'), false, 'Never mix File: and Resource: in multi-layer envelope');
    assertPlainTextEnvelope(multiSend);
    assertPlainTextEnvelope(multiAttach);

    // Reject markdown formatting tokens explicitly
    for (const bad of ['### Heading\nBody', '**bold** text', '```png\ncode\n```', 'inline `code`']) {
      assert.equal(PLAIN_TEXT_ENVELOPE_FORBIDDEN_RE.test(bad), true);
      assert.throws(() => assertPlainTextEnvelope(bad), /disallowed raw markdown/i);
    }

    assert.equal(makeStagedCanvasFilename('hero sprite.psd'), 'hero-sprite.png');
    assert.equal(
      makeStagedCanvasFilename(null, new Date(2026, 0, 1, 9, 5, 42)),
      'sketch-090542.png'
    );
  });

  test('AgentDock enforces Send/Attach isolation, Attached Banner + Clear, IME-safe shortcuts, and capability gating', async () => {
    const dom = createMockDom();
    globalThis.document = dom.document;
    const dockEls = dom.createDockContainer();

    const selectionListeners = [];
    let currentSelection = null;
    const compositeCanvas = dom.createElement('canvas');
    compositeCanvas.width = 800;
    compositeCanvas.height = 600;

    const fakeEngine = {
      width: 800,
      height: 600,
      displayCanvas: compositeCanvas,
      getCompositeCanvas: () => compositeCanvas,
      getActiveSelection: () => currentSelection,
      addHistoryChangeListener: () => {},
      addLayerChangeListener: () => {},
      addSelectionChangeListener: (fn) => selectionListeners.push(fn),
    };

    const calls = { send: [], attach: [], clear: 0 };
    let currentCaps = { message: { text: {} }, updateModelContext: { text: {}, resourceLink: {} } };
    let currentWorktree = { kind: 'linked', repo: 'paint-studio', branch: 'feat/v023' };

    const dock = new AgentDock(fakeEngine, dockEls.container, {
      getCapabilities: () => currentCaps,
      getDocumentName: () => 'hero-wireframe.psd',
      getWorktree: () => currentWorktree,
      stagePng: async (_blob, filename) => ({
        stagedId: 's1',
        resourceUri: `paint-studio://staged/${filename}`,
        filePath: `/plugin-data/staged/${filename}`,
        filename,
        mimeType: 'image/png',
        size: 128,
      }),
      sendMessage: async (text, opts) => {
        calls.send.push({ text, opts });
      },
      attachContext: async (opts) => {
        calls.attach.push(opts);
      },
      clearContext: async () => {
        calls.clear += 1;
      },
    });

    // Context tray should render live Canvas chip and no Selection chip yet
    assert.ok(dom.document.getElementById('dock-chip-canvas'));
    assert.equal(dom.document.getElementById('dock-chip-selection'), null);
    assert.equal(dockEls.banner.hidden, true);

    // 1. Send MUST call sendMessage and NEVER call attachContext (updateModelContext)
    dockEls.input.value = 'Adjust sidebar padding';
    dockEls.sendBtn.click();
    await flushAsync();

    assert.equal(calls.send.length, 1);
    assert.equal(calls.attach.length, 0, 'Send must NEVER call updateModelContext');
    assert.match(calls.send[0].text, /^\[Paint Studio · Request\]/);
    assert.match(calls.send[0].text, /Adjust sidebar padding/);
    assert.match(calls.send[0].text, /File: .+\nWorktree: feat\/v023 \(linked\)\nTarget:/);
    assert.equal(calls.send[0].text.includes('Resource:'), false, 'Send envelope must emit File: only for staged PNG');
    assert.match(calls.send[0].text, /Target: Canvas 800x600 PNG \(flattened visible layers\)/);
    assertPlainTextEnvelope(calls.send[0].text);
    assert.equal(dockEls.input.value, '');
    assert.equal(dockEls.banner.hidden, true);

    // Primary worktree omits Worktree line
    currentWorktree = { kind: 'primary', repo: 'paint-studio', branch: 'main' };

    // 2. Attach MUST call attachContext with distinct passive text + chipLabel, show Attached Banner, and NOT call sendMessage
    dockEls.input.value = 'Keep this for my next prompt';
    dockEls.attachBtn.click();
    await flushAsync();

    assert.equal(calls.attach.length, 1);
    assert.equal(calls.send.length, 1, 'Attach must NOT fire sendMessage');
    assert.match(calls.attach[0].text, /^\[Paint Studio · Context\]/);
    assert.match(calls.attach[0].text, /Context: Keep this for my next prompt/);
    assert.equal(calls.attach[0].chipLabel, 'Paint Studio · Canvas 800×600 PNG');
    assert.notEqual(calls.attach[0].text, calls.send[0].text);
    assert.equal(calls.attach[0].text.includes('Worktree:'), false);
    assertPlainTextEnvelope(calls.attach[0].text);
    assert.equal(dockEls.banner.hidden, false, 'Attached Banner must appear after Attach');
    assert.match(dockEls.bannerLabel.textContent, /Canvas 800×600 PNG/);

    // 3. Clear button calls clearContext and hides Attached Banner
    dockEls.clearBtn.click();
    await flushAsync();
    assert.equal(calls.clear, 1);
    assert.equal(dockEls.banner.hidden, true);

    // 4. IME composition blocks Cmd+Enter; non-composing Cmd+Enter sends; Shift+Cmd+Enter attaches
    dockEls.input.value = 'IME test';
    for (const ime of [
      { isComposing: true, keyCode: 13 },
      { isComposing: false, keyCode: 229 },
    ]) {
      dockEls.input.dispatchEvent({
        type: 'keydown',
        key: 'Enter',
        metaKey: true,
        shiftKey: false,
        ...ime,
        preventDefault() {},
      });
    }
    await flushAsync();
    assert.equal(calls.send.length, 1, 'IME composing must not submit');

    dockEls.input.dispatchEvent({
      type: 'keydown',
      key: 'Enter',
      metaKey: true,
      shiftKey: true,
      isComposing: false,
      keyCode: 13,
      preventDefault() {},
    });
    await flushAsync();
    assert.equal(calls.attach.length, 2, 'Shift+Cmd+Enter must attach');

    // 5. Selection chip appears when marquee is active
    currentSelection = { x: 10, y: 10, width: 200, height: 120 };
    selectionListeners.forEach((fn) => fn(currentSelection));
    assert.ok(dom.document.getElementById('dock-chip-selection'));

    // 6. Strict capability gating
    currentCaps = { updateModelContext: { text: {} } };
    dock.syncCapabilities();
    assert.equal(dockEls.container.hidden, false);
    assert.equal(dockEls.attachBtn.hidden, false);
    assert.equal(dockEls.sendBtn.hidden, true);

    currentCaps = {};
    dock.syncCapabilities();
    assert.equal(dockEls.container.hidden, true, 'Dock hides completely when host has neither capability');
  });
});
