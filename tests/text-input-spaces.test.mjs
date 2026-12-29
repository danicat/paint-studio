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

function createMockCanvas(width = 400, height = 300) {
  let w = width;
  let h = height;
  const ctx = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    lineWidth: 1,
    font: '24px sans-serif',
    textBaseline: 'top',
    save() {},
    restore() {},
    fillRect() {},
    clearRect() {},
    drawImage() {},
    fillText() {},
    getImageData(_x, _y, sw, sh) {
      return { width: sw, height: sh, data: new Uint8ClampedArray(sw * sh * 4) };
    },
    putImageData() {},
  };

  return {
    tagName: 'CANVAS',
    className: '',
    style: { transform: '', transformOrigin: '', cursor: '' },
    get width() {
      return w;
    },
    set width(val) {
      w = val;
    },
    get height() {
      return h;
    },
    set height(val) {
      h = val;
    },
    getContext() {
      return ctx;
    },
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: w, height: h }),
  };
}

function createMockEnv() {
  const windowListeners = new Map();

  class FakeInput {
    constructor() {
      this.tagName = 'INPUT';
    }
  }
  class FakeTextArea {
    constructor() {
      this.tagName = 'TEXTAREA';
    }
  }
  class FakeSelect {
    constructor() {
      this.tagName = 'SELECT';
    }
  }

  const makeEl = (tag) => {
    const upper = tag.toUpperCase();
    if (upper === 'CANVAS') return createMockCanvas(400, 300);
    const el =
      upper === 'INPUT'
        ? new FakeInput()
        : upper === 'TEXTAREA'
        ? new FakeTextArea()
        : upper === 'SELECT'
        ? new FakeSelect()
        : { tagName: upper };
    const children = [];
    Object.assign(el, {
      id: '',
      className: '',
      style: { cssText: '', display: '', position: '', cursor: '' },
      children,
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      setAttribute() {},
      getAttribute: () => null,
      appendChild(c) {
        children.push(c);
        return c;
      },
      remove() {},
      addEventListener() {},
      removeEventListener() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 300 }),
    });
    return el;
  };

  const body = makeEl('body');
  const doc = {
    body,
    hidden: false,
    activeElement: body,
    createElement: makeEl,
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    addEventListener() {},
    removeEventListener() {},
  };

  const win = {
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      windowListeners.get(type)?.delete(fn);
    },
    dispatchEvent(type, ev) {
      const fns = windowListeners.get(type);
      if (fns) {
        for (const fn of [...fns]) fn(ev);
      }
    },
    innerWidth: 1024,
    innerHeight: 768,
  };

  return {
    win,
    doc,
    FakeInput,
    FakeTextArea,
    FakeSelect,
    makeEl,
  };
}

describe('Text input Spacebar and Shadow DOM shortcut handling', () => {
  const saved = {};
  let env;
  let CanvasEngine;
  let shouldIgnoreCanvasShortcut;
  let SelectionTool;
  let installClipboardAndDropHandlers;

  before(async () => {
    for (const key of [
      'window',
      'document',
      'HTMLInputElement',
      'HTMLTextAreaElement',
      'HTMLSelectElement',
      'ResizeObserver',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'navigator',
    ]) {
      saved[key] = globalThis[key];
    }

    env = createMockEnv();
    globalThis.window = env.win;
    globalThis.document = env.doc;
    globalThis.HTMLInputElement = env.FakeInput;
    globalThis.HTMLTextAreaElement = env.FakeTextArea;
    globalThis.HTMLSelectElement = env.FakeSelect;
    globalThis.ResizeObserver = undefined;
    globalThis.requestAnimationFrame = (cb) => {
      cb(0);
      return 1;
    };
    globalThis.cancelAnimationFrame = () => {};
    Object.defineProperty(globalThis, 'navigator', {
      value: { platform: 'MacIntel' },
      configurable: true,
      writable: true,
    });

    const engineMod = await import(
      transpileTsToDataUrl(path.resolve(__dirname, '../src/engine/CanvasEngine.ts'))
    );
    const modalMod = await import(
      transpileTsToDataUrl(path.resolve(__dirname, '../src/ui/Modal.ts'))
    );
    const selectionMod = await import(
      transpileTsToDataUrl(path.resolve(__dirname, '../src/engine/tools/SelectionTool.ts'))
    );
    const clipMod = await import(
      transpileTsToDataUrl(path.resolve(__dirname, '../src/utils/clipboard.ts'))
    );

    CanvasEngine = engineMod.CanvasEngine;
    shouldIgnoreCanvasShortcut = modalMod.shouldIgnoreCanvasShortcut;
    SelectionTool = selectionMod.SelectionTool;
    installClipboardAndDropHandlers = clipMod.installClipboardAndDropHandlers;
  });

  after(() => {
    for (const [key, val] of Object.entries(saved)) {
      if (val === undefined) {
        delete globalThis[key];
      } else if (key === 'navigator') {
        Object.defineProperty(globalThis, key, {
          value: val,
          configurable: true,
          writable: true,
        });
      } else {
        globalThis[key] = val;
      }
    }
  });

  test('shouldIgnoreCanvasShortcut detects Shadow DOM inputs via composedPath and shadowRoot.activeElement', () => {
    const shadowInput = new env.FakeInput();
    const shadowHost = {
      tagName: 'DIV',
      id: 'engine-floating-text-host',
      shadowRoot: { activeElement: shadowInput },
    };

    const eventWithPath = {
      code: 'Space',
      key: ' ',
      target: shadowHost,
      composedPath: () => [shadowInput, shadowHost, env.doc.body, env.win],
    };
    assert.equal(shouldIgnoreCanvasShortcut(eventWithPath), true);

    const eventWithoutPath = {
      code: 'Space',
      key: ' ',
      target: shadowHost,
    };
    assert.equal(shouldIgnoreCanvasShortcut(eventWithoutPath), true);

    const canvasEvent = {
      code: 'Space',
      key: ' ',
      target: env.doc.body,
      composedPath: () => [env.doc.body, env.win],
    };
    assert.equal(shouldIgnoreCanvasShortcut(canvasEvent), false);
  });

  test('CanvasEngine allows Space in Shadow DOM and regular text fields, while preserving canvas pan when unfocused', () => {
    const container = env.makeEl('div');
    const engine = new CanvasEngine(container, 400, 300);

    // 1. Space inside Shadow DOM floating text input (retargeted e.target is shadow host <div>)
    const shadowInput = new env.FakeInput();
    const shadowHost = {
      tagName: 'DIV',
      id: 'engine-floating-text-host',
      shadowRoot: { activeElement: shadowInput },
    };
    let prevented = false;
    env.win.dispatchEvent('keydown', {
      code: 'Space',
      key: ' ',
      target: shadowHost,
      composedPath: () => [shadowInput, shadowHost],
      preventDefault() {
        prevented = true;
      },
    });
    assert.equal(prevented, false, 'Space inside Shadow DOM text input must not be prevented');
    assert.equal(engine.isSpacePressed, false, 'Space inside Shadow DOM text input must not trigger pan');

    // 2. Space inside regular <textarea> and contentEditable
    const textarea = new env.FakeTextArea();
    env.win.dispatchEvent('keydown', {
      code: 'Space',
      key: ' ',
      target: textarea,
      composedPath: () => [textarea],
      preventDefault() {
        prevented = true;
      },
    });
    assert.equal(prevented, false, 'Space inside textarea must not be prevented');
    assert.equal(engine.isSpacePressed, false);

    const editableDiv = { tagName: 'DIV', isContentEditable: true };
    env.win.dispatchEvent('keydown', {
      code: 'Space',
      key: ' ',
      target: editableDiv,
      composedPath: () => [editableDiv],
      preventDefault() {
        prevented = true;
      },
    });
    assert.equal(prevented, false, 'Space inside contentEditable must not be prevented');
    assert.equal(engine.isSpacePressed, false);

    // 3. Space with no editable field focused still triggers canvas pan and releases cleanly
    env.win.dispatchEvent('keydown', {
      code: 'Space',
      key: ' ',
      target: env.doc.body,
      composedPath: () => [env.doc.body],
      preventDefault() {
        prevented = true;
      },
    });
    assert.equal(prevented, true, 'Space outside text inputs should trigger canvas pan');
    assert.equal(engine.isSpacePressed, true);
    assert.equal(engine.overlayCanvas.style.cursor, 'grab');

    env.win.dispatchEvent('keyup', {
      code: 'Space',
      key: ' ',
      target: env.doc.body,
    });
    assert.equal(engine.isSpacePressed, false);
    assert.equal(engine.overlayCanvas.style.cursor, engine.activeTool.cursor);
  });

  test('CanvasEngine.setActiveLayerIndex is a no-op when selecting the already-active layer', () => {
    const container = env.makeEl('div');
    const engine = new CanvasEngine(container, 400, 300);
    engine.addLayer('Layer 2');

    let notifications = 0;
    engine.addLayerChangeListener(() => {
      notifications += 1;
    });

    const currentIdx = engine.activeLayerIndex;
    engine.setActiveLayerIndex(currentIdx);
    assert.equal(notifications, 0, 'Selecting already-active layer must not trigger redundant re-renders');

    engine.setActiveLayerIndex(0);
    assert.equal(notifications, 1, 'Selecting a different layer should notify listeners once');
  });

  test('clipboard paste lets plain-text paste pass through to Shadow DOM text inputs', () => {
    const container = env.makeEl('div');
    const engine = new CanvasEngine(container, 400, 300);
    SelectionTool.clipboardData = { width: 10, height: 10, data: new Uint8ClampedArray(400) };
    SelectionTool.internalClipboardActive = true;

    const controller = installClipboardAndDropHandlers({ engine });
    try {
      const shadowInput = new env.FakeInput();
      const shadowHost = {
        tagName: 'DIV',
        id: 'engine-floating-text-host',
        shadowRoot: { activeElement: shadowInput },
      };

      let prevented = false;
      env.win.dispatchEvent('paste', {
        target: shadowHost,
        composedPath: () => [shadowInput, shadowHost],
        clipboardData: {
          items: [],
          files: [],
          getData(type) {
            return type === 'text/plain' ? 'hello world' : '';
          },
        },
        preventDefault() {
          prevented = true;
        },
      });

      assert.equal(
        prevented,
        false,
        'Plain-text paste inside Shadow DOM text input must not be hijacked by canvas paste'
      );
    } finally {
      controller.dispose();
      SelectionTool.clipboardData = null;
      SelectionTool.internalClipboardActive = false;
    }
  });
});
