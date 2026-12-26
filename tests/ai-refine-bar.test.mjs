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

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transpileTsToDataUrl } from './helpers/ts-loader.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function flushAsync() {
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setImmediate(r));
  }
}

function createFakeBarDom() {
  const byId = new Map();
  const presetBtns = [];

  function makeEl(tag, id = '') {
    const attrs = new Map();
    const listeners = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      id,
      value: '',
      hidden: false,
      disabled: false,
      textContent: '',
      innerHTML: '',
      style: {},
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.get(k) ?? null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatchEvent(ev) {
        const type = typeof ev === 'string' ? ev : ev.type;
        const event = typeof ev === 'string' ? { type, target: el, preventDefault() {} } : ev;
        for (const fn of listeners.get(type) || []) {
          fn(event);
        }
      },
      click() {
        if (el.disabled) return;
        el.dispatchEvent({ type: 'click', target: el, preventDefault() {} });
      },
      focus() {},
      querySelector(sel) {
        if (sel.startsWith('#')) return byId.get(sel.slice(1)) ?? null;
        return null;
      },
      querySelectorAll(sel) {
        if (sel === '.ai-preset-btn') return presetBtns;
        return [];
      },
    };
    if (id) byId.set(id, el);
    return el;
  }

  const bar = makeEl('div', 'ai-refine-bar');
  const promptInput = makeEl('input', 'ai-refine-prompt');
  const faithfulnessSelect = makeEl('select', 'ai-refine-faithfulness');
  faithfulnessSelect.value = 'strict';
  const generateBtn = makeEl('button', 'btn-ai-refine-generate');
  generateBtn.innerHTML = '<span>Refine</span>';
  const cancelBtn = makeEl('button', 'btn-ai-refine-cancel');
  cancelBtn.hidden = true;
  const closeBtn = makeEl('button', 'btn-ai-refine-close');
  const previewBar = makeEl('div', 'ai-refine-preview-bar');
  previewBar.hidden = true;
  const previewLabel = makeEl('span', 'ai-refine-preview-label');
  const acceptBtn = makeEl('button', 'btn-ai-refine-accept');
  const rejectBtn = makeEl('button', 'btn-ai-refine-reject');

  for (const preset of ['polish', 'watercolor', '2d-anime']) {
    const b = makeEl('button');
    b.setAttribute('data-ai-preset', preset);
    presetBtns.push(b);
  }

  return {
    bar,
    promptInput,
    faithfulnessSelect,
    generateBtn,
    cancelBtn,
    closeBtn,
    previewBar,
    previewLabel,
    acceptBtn,
    rejectBtn,
    presetBtns,
    byId,
  };
}

describe('Zone 2 AiRefineBar (faithfulness, Cancel, Accept/Reject preview)', () => {
  let mountAiRefineBar;
  let originalGlobals;

  before(async () => {
    originalGlobals = {
      document: globalThis.document,
      window: globalThis.window,
      URL: globalThis.URL,
      requestAnimationFrame: globalThis.requestAnimationFrame,
    };

    const statusEl = { textContent: '' };
    globalThis.document = {
      getElementById: (id) => (id === 'studio-live-status' ? statusEl : null),
      createElement: () => ({ style: {}, setAttribute() {}, appendChild() {}, remove() {} }),
      body: { appendChild() {} },
    };
    globalThis.window = {
      addEventListener() {},
      removeEventListener() {},
    };
    globalThis.requestAnimationFrame = (cb) => {
      cb(0);
      return 1;
    };

    const mod = await import(
      transpileTsToDataUrl(path.resolve(__dirname, '../src/ui/AiRefineBar.ts'))
    );
    mountAiRefineBar = mod.mountAiRefineBar;
  });

  after(() => {
    globalThis.document = originalGlobals.document;
    globalThis.window = originalGlobals.window;
    globalThis.URL = originalGlobals.URL;
    globalThis.requestAnimationFrame = originalGlobals.requestAnimationFrame;
  });

  function createFakeEngine() {
    let nextId = 2;
    const baseLayer = { id: 'layer-1', name: 'Background' };
    const engine = {
      layers: [baseLayer],
      activeLayerIndex: 0,
      getActiveLayer() {
        return engine.layers[engine.activeLayerIndex] || null;
      },
      getCompositeCanvas() {
        return {
          toBlob(cb, mime = 'image/png') {
            cb(new Blob([new Uint8Array([137, 80, 78, 71])], { type: mime }));
          },
        };
      },
      addLayerWithImage(name) {
        const layer = { id: `layer-${nextId++}`, name };
        engine.layers.push(layer);
        engine.activeLayerIndex = engine.layers.length - 1;
        return layer;
      },
      deleteLayer(idx) {
        engine.layers.splice(idx, 1);
        engine.activeLayerIndex = Math.max(0, Math.min(engine.activeLayerIndex, engine.layers.length - 1));
      },
      render() {},
    };
    return engine;
  }

  test('forwards faithfulness, supports mid-flight Cancel via AbortController, and cleanly handles Reject then Accept', async () => {
    const dom = createFakeBarDom();
    const engine = createFakeEngine();
    const refineCalls = [];
    let acceptedCount = 0;

    let pendingResolve = null;
    let pendingReject = null;

    const prevCreateObjUrl = URL.createObjectURL;
    const prevRevokeObjUrl = URL.revokeObjectURL;
    URL.createObjectURL = () => 'blob:fake-refined';
    URL.revokeObjectURL = () => {};

    try {
      mountAiRefineBar(dom.bar, engine, {
        onAccepted: () => {
          acceptedCount += 1;
        },
        stageFn: async () => ({
          stagedId: 'stage-in-1',
          resourceUri: 'paint-studio://staged/stage-in-1',
          filePath: '/tmp/stage-in-1.png',
          filename: 'ai-input.png',
          mimeType: 'image/png',
          size: 4,
        }),
        refineFn: (stagedId, preset, prompt, opts) => {
          refineCalls.push({ stagedId, preset, prompt, faithfulness: opts?.faithfulness, signal: opts?.signal });
          return new Promise((resolve, reject) => {
            pendingResolve = resolve;
            pendingReject = reject;
            opts?.signal?.addEventListener('abort', () => {
              const abortErr = new Error('Refinement cancelled.');
              abortErr.name = 'AbortError';
              reject(abortErr);
            });
          });
        },
        decodeImageFn: async () => ({ naturalWidth: 800, naturalHeight: 600 }),
      });

      // 1. Start refine with faithfulness = creative -> Cancel mid-flight -> zero layers added
      dom.faithfulnessSelect.value = 'creative';
      dom.promptInput.value = 'Soft ink wash';
      dom.generateBtn.click();
      await flushAsync();

      assert.equal(refineCalls.length, 1);
      assert.equal(refineCalls[0].faithfulness, 'creative');
      assert.equal(refineCalls[0].preset, 'polish');
      assert.equal(dom.cancelBtn.hidden, false, 'Cancel button must be visible while refining');
      assert.equal(dom.generateBtn.disabled, true);

      dom.cancelBtn.click();
      await flushAsync();

      assert.equal(refineCalls[0].signal.aborted, true, 'Cancel button must abort the active request signal');
      assert.equal(dom.cancelBtn.hidden, true, 'Cancel button must hide after cancellation');
      assert.equal(engine.layers.length, 1, 'Cancelled refine must not add any layer');
      assert.equal(dom.previewBar.hidden, true, 'Preview bar must stay hidden after cancel');

      // 2. Complete refine with faithfulness = balanced -> Preview bar shows -> Reject reverts cleanly
      dom.faithfulnessSelect.value = 'balanced';
      dom.presetBtns[1].click(); // watercolor
      await flushAsync();

      assert.equal(refineCalls.length, 2);
      assert.equal(refineCalls[1].preset, 'watercolor');
      assert.equal(refineCalls[1].faithfulness, 'balanced');

      pendingResolve(new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }));
      await flushAsync();

      assert.equal(engine.layers.length, 2, 'Refined preview layer should be added on top');
      assert.equal(dom.previewBar.hidden, false, 'Inline Accept/Reject preview bar must appear on completion');

      dom.rejectBtn.click();
      assert.equal(engine.layers.length, 1, 'Reject must remove preview layer and restore previous canvas');
      assert.equal(engine.activeLayerIndex, 0, 'Reject must restore previous active layer index');
      assert.equal(dom.previewBar.hidden, true, 'Preview bar must hide after Reject');
      assert.equal(acceptedCount, 0);

      // 3. Complete refine with faithfulness = strict -> Accept commits layer & triggers onAccepted
      dom.faithfulnessSelect.value = 'strict';
      dom.promptInput.value = 'Crisp outlines';
      dom.generateBtn.click();
      await flushAsync();

      pendingResolve(new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }));
      await flushAsync();

      assert.equal(engine.layers.length, 2);
      assert.equal(dom.previewBar.hidden, false);

      dom.acceptBtn.click();
      assert.equal(engine.layers.length, 2, 'Accept must keep the refined layer');
      assert.equal(dom.previewBar.hidden, true, 'Preview bar must hide after Accept');
      assert.equal(dom.promptInput.value, '', 'Accept must clear prompt input');
      assert.equal(acceptedCount, 1, 'Accept must trigger eager onAccepted callback');
    } finally {
      URL.createObjectURL = prevCreateObjUrl;
      URL.revokeObjectURL = prevRevokeObjUrl;
    }
  });
});
