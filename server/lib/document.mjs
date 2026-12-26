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

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { initializeCanvas, readPsd, writePsdUint8Array } from 'ag-psd';
import {
  MAX_CANVAS_DIM,
  blitOver,
  compositeLayers,
  createSolidRgba,
  cropRgba,
  decodeImage,
  detectBufferFormat,
  encodeImage,
  eraseRegionRgba,
  mapBlendModeToPsd,
  mapPsdToBlendMode,
  normalizeBlendMode,
  normalizeRegion,
  rasterizeSvg,
  renderShapeOpsOntoLayer,
  resizeRgba,
  samplePixelsFromRgba,
  transformRgba,
} from './raster.mjs';
import { createAppError } from './storage.mjs';

// Pure-JS ag-psd initialization (zero native node-canvas dependency)
let agPsdInitialized = false;
function ensureAgPsd() {
  if (agPsdInitialized) return;
  initializeCanvas(
    (w, h) => ({
      width: w,
      height: h,
      getContext: () => ({
        createImageData: (cw, ch) => ({
          width: cw,
          height: ch,
          data: new Uint8ClampedArray(cw * ch * 4),
        }),
      }),
    }),
    (w, h) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(w * h * 4),
    })
  );
  agPsdInitialized = true;
}

const MAX_HISTORY_ENTRIES = 30;
const MAX_LAYERS = 64;
export const UNBOUND_STORE_KEY = 'unbound';
export const DEFAULT_MAX_DOCUMENT_STORES = 16;

function makeId(prefix = 'layer') {
  return `${prefix}_${crypto.randomBytes(4).toString('hex')}`;
}

function validateDims(width, height) {
  const w = Math.round(Number(width));
  const h = Math.round(Number(height));
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 1 || h < 1 || w > MAX_CANVAS_DIM || h > MAX_CANVAS_DIM) {
    throw createAppError(
      `Invalid canvas dimensions ${width}x${height}: must be integers between 1 and ${MAX_CANVAS_DIM}.`,
      400
    );
  }
  return { width: w, height: h };
}

function cloneLayer(layer) {
  return {
    id: layer.id,
    name: layer.name,
    visible: layer.visible,
    opacity: layer.opacity,
    blendMode: layer.blendMode,
    locked: layer.locked,
    rgba: new Uint8ClampedArray(layer.rgba),
  };
}

function flattenPsdNodes(nodes, parentHidden = false, depth = 0) {
  if (depth > 16) {
    throw createAppError('PSD layer group nesting exceeds maximum depth of 16.', 400);
  }
  const flat = [];
  for (const node of nodes) {
    const hidden = parentHidden || Boolean(node.hidden);
    if (Array.isArray(node.children) && node.children.length > 0) {
      flat.push(...flattenPsdNodes(node.children, hidden, depth + 1));
    } else if (!Array.isArray(node.children)) {
      flat.push(hidden && !node.hidden ? { ...node, hidden: true } : node);
    }
    if (flat.length > MAX_LAYERS) {
      throw createAppError(`PSD layer count exceeds maximum supported limit of ${MAX_LAYERS} layers.`, 400);
    }
  }
  return flat;
}

/**
 * Server-owned canonical multi-layer document store with atomic undo/redo
 * and instant live revision notifications for bidirectional side-pane sync.
 */
export class DocumentStore {
  constructor() {
    ensureAgPsd();
    this.documentId = makeId('doc');
    this.revision = 0;
    this.lastChangeSource = 'init';
    this.name = 'Untitled';
    this.activeFilePath = null;
    this.workspace = '';
    this.width = 800;
    this.height = 600;
    this.dirty = false;
    this.layers = [];
    this.activeLayerId = '';
    this.undoStack = [];
    this.redoStack = [];
    this.waiters = new Set();

    this._initBlank(800, 600, 'white', 'Untitled');
  }

  _initBlank(width, height, background = 'white', name = 'Untitled') {
    const dims = validateDims(width, height);
    this.width = dims.width;
    this.height = dims.height;
    this.name = typeof name === 'string' && name.trim() ? name.trim().slice(0, 128) : 'Untitled';
    const baseLayer = {
      id: makeId('layer'),
      name: 'Layer 1',
      visible: true,
      opacity: 1,
      blendMode: 'source-over',
      locked: false,
      rgba:
        background === 'transparent'
          ? createSolidRgba(dims.width, dims.height, 0, 0, 0, 0)
          : createSolidRgba(dims.width, dims.height, 255, 255, 255, 255),
    };
    this.layers = [baseLayer];
    this.activeLayerId = baseLayer.id;
    this.undoStack = [];
    this.redoStack = [];
    this.dirty = false;
  }

  _captureSnapshot() {
    return {
      width: this.width,
      height: this.height,
      activeLayerId: this.activeLayerId,
      layers: this.layers.map(cloneLayer),
    };
  }

  _restoreSnapshot(snap) {
    this.width = snap.width;
    this.height = snap.height;
    this.layers = snap.layers.map(cloneLayer);
    this.activeLayerId =
      this.layers.some((l) => l.id === snap.activeLayerId)
        ? snap.activeLayerId
        : this.layers[this.layers.length - 1]?.id || '';
  }

  _pushUndo() {
    this.undoStack.push(this._captureSnapshot());
    if (this.undoStack.length > MAX_HISTORY_ENTRIES) {
      this.undoStack.shift();
    }
    this.redoStack = [];
  }

  _notify(source = 'mcp') {
    this.revision++;
    this.lastChangeSource = source;
    const summary = this.getMetadata();
    for (const waiter of [...this.waiters]) {
      if (this.revision > waiter.since) {
        this.waiters.delete(waiter);
        waiter.resolve(summary);
      }
    }
    return summary;
  }

  waitForRevision(sinceRevision, timeoutMs = 15000, signal = null) {
    const since = Number.isFinite(Number(sinceRevision)) ? Number(sinceRevision) : 0;
    if (this.revision > since) {
      return Promise.resolve({ changed: true, document: this.getMetadata() });
    }
    const clampedTimeout = Math.max(200, Math.min(25000, Math.round(timeoutMs)));
    return new Promise((resolve) => {
      let timer = null;
      const waiter = {
        since,
        resolve: (doc) => {
          cleanup();
          resolve({ changed: true, document: doc });
        },
        cancel: () => {
          cleanup();
          resolve({ changed: false, document: this.getMetadata() });
        },
      };
      const onAbort = () => {
        cleanup();
        resolve({ changed: false, document: this.getMetadata() });
      };
      const cleanup = () => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        this.waiters.delete(waiter);
        if (signal) {
          signal.removeEventListener('abort', onAbort);
        }
      };
      this.waiters.add(waiter);
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      timer = setTimeout(() => {
        cleanup();
        resolve({ changed: false, document: this.getMetadata() });
      }, clampedTimeout);
      timer.unref?.();
    });
  }

  setWorkspace(workspaceDir) {
    this.workspace = typeof workspaceDir === 'string' ? workspaceDir.trim() : '';
  }

  dispose() {
    for (const waiter of [...this.waiters]) {
      this.waiters.delete(waiter);
      waiter.cancel?.();
    }
  }

  getMetadata() {
    return {
      documentId: this.documentId,
      revision: this.revision,
      source: this.lastChangeSource,
      name: this.name,
      width: this.width,
      height: this.height,
      activeFilePath: this.activeFilePath,
      workspace: this.workspace,
      dirty: this.dirty,
      activeLayerId: this.activeLayerId,
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      undoDepth: this.undoStack.length,
      redoDepth: this.redoStack.length,
      layers: this.layers.map((layer, index) => ({
        id: layer.id,
        name: layer.name,
        index,
        visible: layer.visible,
        opacity: layer.opacity,
        blendMode: layer.blendMode,
        locked: layer.locked,
      })),
    };
  }

  _findLayerIndex(layerId) {
    if (!layerId) {
      const activeIdx = this.layers.findIndex((l) => l.id === this.activeLayerId);
      return activeIdx >= 0 ? activeIdx : this.layers.length - 1;
    }
    const idx = this.layers.findIndex((l) => l.id === layerId);
    if (idx === -1) {
      throw createAppError(`Layer not found: "${layerId}".`, 404);
    }
    return idx;
  }

  _requireUnlockedLayer(layer) {
    if (layer.locked) {
      throw createAppError(
        `Layer "${layer.name}" (${layer.id}) is locked and cannot be edited. Unlock it first with update_layer({ layerId: "${layer.id}", locked: false }).`,
        400
      );
    }
  }

  createCanvas({ width = 800, height = 600, background = 'white', name = 'Untitled' } = {}) {
    if (background !== 'white' && background !== 'transparent') {
      throw createAppError(`Invalid background "${background}": expected "white" or "transparent".`, 400);
    }
    this.documentId = makeId('doc');
    this.activeFilePath = null;
    this._initBlank(width, height, background, name);
    return this._notify('mcp');
  }

  resizeCanvas({ width, height, mode = 'crop', anchor = 'top-left' } = {}) {
    const dims = validateDims(width, height);
    if (mode !== 'crop' && mode !== 'scale') {
      throw createAppError(`Invalid resize mode "${mode}": expected "crop" or "scale".`, 400);
    }
    const validAnchors = new Set([
      'top-left',
      'top',
      'top-right',
      'left',
      'center',
      'right',
      'bottom-left',
      'bottom',
      'bottom-right',
    ]);
    if (!validAnchors.has(anchor)) {
      throw createAppError(`Invalid resize anchor "${anchor}".`, 400);
    }
    if (dims.width === this.width && dims.height === this.height) {
      return this.getMetadata();
    }
    this._pushUndo();
    for (const layer of this.layers) {
      layer.rgba = resizeRgba(layer.rgba, this.width, this.height, dims.width, dims.height, {
        mode,
        anchor,
      });
    }
    this.width = dims.width;
    this.height = dims.height;
    this.dirty = true;
    return this._notify('mcp');
  }

  async addLayer({
    name,
    index,
    imageBuffer,
    imageExt = '',
    opacity = 1,
    blendMode = 'source-over',
    visible = true,
    x,
    y,
    fit = 'crop',
  } = {}) {
    if (this.layers.length >= MAX_LAYERS) {
      throw createAppError(`Cannot add layer: maximum limit of ${MAX_LAYERS} layers reached.`, 400);
    }
    const validFits = new Set(['crop', 'center', 'contain', 'cover', 'expand_canvas']);
    const normFit = typeof fit === 'string' && fit.trim() ? fit.trim().toLowerCase() : 'crop';
    if (!validFits.has(normFit)) {
      throw createAppError(
        `Invalid add_layer fit "${fit}". Expected crop, center, contain, cover, or expand_canvas.`,
        400
      );
    }
    const hasX = x !== undefined && x !== null;
    const hasY = y !== undefined && y !== null;
    const explicitX = hasX ? Math.round(Number(x)) : 0;
    const explicitY = hasY ? Math.round(Number(y)) : 0;
    if ((hasX && !Number.isFinite(explicitX)) || (hasY && !Number.isFinite(explicitY))) {
      throw createAppError('add_layer x and y must be finite numbers.', 400);
    }

    const normBlend = normalizeBlendMode(blendMode);
    const normOpacity = Math.max(0, Math.min(1, Number.isFinite(Number(opacity)) ? Number(opacity) : 1));
    const layerName =
      typeof name === 'string' && name.trim()
        ? name.trim().slice(0, 128)
        : `Layer ${this.layers.length + 1}`;

    let decoded = null;
    let nextWidth = this.width;
    let nextHeight = this.height;
    let placeX = explicitX;
    let placeY = explicitY;
    let sourceRgba = null;
    let sourceW = 0;
    let sourceH = 0;

    if (imageBuffer) {
      decoded = await decodeImage(imageBuffer, imageExt, {
        width: this.width,
        height: this.height,
      });
      const imgW = decoded.width;
      const imgH = decoded.height;

      if (normFit === 'expand_canvas') {
        if (hasX || hasY) {
          placeX = hasX ? explicitX : 0;
          placeY = hasY ? explicitY : 0;
          nextWidth = Math.max(this.width, placeX + imgW);
          nextHeight = Math.max(this.height, placeY + imgH);
        } else {
          nextWidth = Math.max(this.width, imgW);
          nextHeight = Math.max(this.height, imgH);
          placeX = Math.max(0, Math.round((nextWidth - imgW) / 2));
          placeY = Math.max(0, Math.round((nextHeight - imgH) / 2));
        }
        const validated = validateDims(nextWidth, nextHeight);
        nextWidth = validated.width;
        nextHeight = validated.height;
        sourceRgba = decoded.rgba;
        sourceW = imgW;
        sourceH = imgH;
      } else if (normFit === 'crop') {
        placeX = hasX ? explicitX : 0;
        placeY = hasY ? explicitY : 0;
        sourceRgba = decoded.rgba;
        sourceW = imgW;
        sourceH = imgH;
      } else if (normFit === 'center') {
        placeX = hasX ? explicitX : Math.round((this.width - imgW) / 2);
        placeY = hasY ? explicitY : Math.round((this.height - imgH) / 2);
        sourceRgba = decoded.rgba;
        sourceW = imgW;
        sourceH = imgH;
      } else if (normFit === 'contain' || normFit === 'cover') {
        const scale =
          normFit === 'contain'
            ? Math.min(this.width / imgW, this.height / imgH)
            : Math.max(this.width / imgW, this.height / imgH);
        const scaledW = Math.max(1, Math.round(imgW * scale));
        const scaledH = Math.max(1, Math.round(imgH * scale));
        sourceRgba =
          scaledW === imgW && scaledH === imgH
            ? decoded.rgba
            : resizeRgba(decoded.rgba, imgW, imgH, scaledW, scaledH, { mode: 'scale' });
        sourceW = scaledW;
        sourceH = scaledH;
        placeX = hasX ? explicitX : Math.round((this.width - scaledW) / 2);
        placeY = hasY ? explicitY : Math.round((this.height - scaledH) / 2);
      }
    }

    this._pushUndo();
    if (nextWidth !== this.width || nextHeight !== this.height) {
      // Keep every existing layer anchored at (0, 0) without stretching
      for (const existing of this.layers) {
        existing.rgba = resizeRgba(existing.rgba, this.width, this.height, nextWidth, nextHeight, {
          mode: 'crop',
          anchor: 'top-left',
        });
      }
      this.width = nextWidth;
      this.height = nextHeight;
    }

    const rgba = createSolidRgba(this.width, this.height, 0, 0, 0, 0);
    if (sourceRgba) {
      blitOver(rgba, this.width, this.height, sourceRgba, sourceW, sourceH, placeX, placeY, 1, 'source-over');
    }

    const newLayer = {
      id: makeId('layer'),
      name: layerName,
      visible: Boolean(visible),
      opacity: normOpacity,
      blendMode: normBlend,
      locked: false,
      rgba,
    };

    const insertIdx =
      typeof index === 'number' && Number.isInteger(index)
        ? Math.max(0, Math.min(this.layers.length, index))
        : this.layers.length;
    this.layers.splice(insertIdx, 0, newLayer);
    this.activeLayerId = newLayer.id;
    this.dirty = true;
    const doc = this._notify('mcp');
    return {
      layer: doc.layers.find((l) => l.id === newLayer.id),
      placement: decoded
        ? { x: placeX, y: placeY, width: sourceW, height: sourceH, fit: normFit }
        : null,
      document: doc,
    };
  }

  updateLayer({ layerId, name, visible, opacity, blendMode, locked, orderIndex, active } = {}) {
    if (!layerId) {
      throw createAppError('update_layer requires "layerId".', 400);
    }
    const idx = this._findLayerIndex(layerId);
    const layer = this.layers[idx];

    const normBlend = blendMode !== undefined ? normalizeBlendMode(blendMode) : undefined;
    if (opacity !== undefined && (!Number.isFinite(Number(opacity)) || Number(opacity) < 0 || Number(opacity) > 1)) {
      throw createAppError('opacity must be a number between 0 and 1.', 400);
    }

    this._pushUndo();
    if (typeof name === 'string' && name.trim()) {
      layer.name = name.trim().slice(0, 128);
    }
    if (typeof visible === 'boolean') {
      layer.visible = visible;
    }
    if (opacity !== undefined) {
      layer.opacity = Math.max(0, Math.min(1, Number(opacity)));
    }
    if (normBlend !== undefined) {
      layer.blendMode = normBlend;
    }
    if (typeof locked === 'boolean') {
      layer.locked = locked;
    }
    if (typeof orderIndex === 'number' && Number.isInteger(orderIndex)) {
      const targetIdx = Math.max(0, Math.min(this.layers.length - 1, orderIndex));
      if (targetIdx !== idx) {
        const [moved] = this.layers.splice(idx, 1);
        this.layers.splice(targetIdx, 0, moved);
      }
    }
    if (active === true) {
      this.activeLayerId = layer.id;
    }

    this.dirty = true;
    const doc = this._notify('mcp');
    return {
      layer: doc.layers.find((l) => l.id === layer.id),
      activeLayerId: doc.activeLayerId,
      document: doc,
    };
  }

  deleteLayer(layerId) {
    if (!layerId) {
      throw createAppError('delete_layer requires "layerId".', 400);
    }
    if (this.layers.length <= 1) {
      throw createAppError('Cannot delete the last remaining layer.', 400);
    }
    const idx = this._findLayerIndex(layerId);
    const [removed] = [this.layers[idx]];
    this._pushUndo();
    this.layers.splice(idx, 1);
    if (this.activeLayerId === removed.id) {
      const fallback = this.layers[Math.min(idx, this.layers.length - 1)];
      this.activeLayerId = fallback?.id || '';
    }
    this.dirty = true;
    return {
      deletedLayerId: removed.id,
      document: this._notify('mcp'),
    };
  }

  composeLayers({
    action,
    layerId,
    layerIds,
    name,
    dx = 0,
    dy = 0,
    scaleX = 1,
    scaleY = 1,
    rotateDeg = 0,
    flipX = false,
    flipY = false,
  } = {}) {
    if (!['duplicate', 'merge', 'flatten', 'clear', 'transform'].includes(action)) {
      throw createAppError(
        `Invalid compose_layers action "${action}". Expected duplicate, merge, flatten, clear, or transform.`,
        400
      );
    }

    if (action === 'duplicate') {
      if (this.layers.length >= MAX_LAYERS) {
        throw createAppError(`Cannot duplicate layer: maximum limit of ${MAX_LAYERS} layers reached.`, 400);
      }
      const idx = this._findLayerIndex(layerId);
      const src = this.layers[idx];
      this._pushUndo();
      const copy = {
        ...cloneLayer(src),
        id: makeId('layer'),
        name:
          typeof name === 'string' && name.trim()
            ? name.trim().slice(0, 128)
            : `${src.name} Copy`,
      };
      this.layers.splice(idx + 1, 0, copy);
      this.activeLayerId = copy.id;
      this.dirty = true;
      const doc = this._notify('mcp');
      return { layer: doc.layers.find((l) => l.id === copy.id), document: doc };
    }

    if (action === 'clear') {
      const idx = this._findLayerIndex(layerId);
      const target = this.layers[idx];
      this._requireUnlockedLayer(target);
      this._pushUndo();
      target.rgba.fill(0);
      this.dirty = true;
      const doc = this._notify('mcp');
      return { layer: doc.layers.find((l) => l.id === target.id), document: doc };
    }

    if (action === 'transform') {
      const idx = this._findLayerIndex(layerId);
      const target = this.layers[idx];
      this._requireUnlockedLayer(target);
      this._pushUndo();
      target.rgba = transformRgba(target.rgba, this.width, this.height, {
        dx,
        dy,
        scaleX,
        scaleY,
        rotateDeg,
        flipX,
        flipY,
      });
      this.dirty = true;
      const doc = this._notify('mcp');
      return { layer: doc.layers.find((l) => l.id === target.id), document: doc };
    }

    if (action === 'flatten') {
      this._pushUndo();
      const { rgba } = compositeLayers(this.layers, this.width, this.height);
      const flatLayer = {
        id: makeId('layer'),
        name: typeof name === 'string' && name.trim() ? name.trim().slice(0, 128) : 'Flattened',
        visible: true,
        opacity: 1,
        blendMode: 'source-over',
        locked: false,
        rgba,
      };
      this.layers = [flatLayer];
      this.activeLayerId = flatLayer.id;
      this.dirty = true;
      const doc = this._notify('mcp');
      return { layer: doc.layers[0], document: doc };
    }

    // action === 'merge'
    let idsToMerge;
    if (Array.isArray(layerIds) && layerIds.length >= 2) {
      idsToMerge = layerIds;
      for (const id of idsToMerge) {
        this._findLayerIndex(id); // validate all exist
      }
    } else {
      const topIdx = this._findLayerIndex(layerId);
      if (topIdx <= 0) {
        throw createAppError('Cannot merge down: layer is already at the bottom of the stack.', 400);
      }
      idsToMerge = [this.layers[topIdx - 1].id, this.layers[topIdx].id];
    }

    const idSet = new Set(idsToMerge);
    const ordered = this.layers.filter((l) => idSet.has(l.id));
    if (ordered.length < 2) {
      throw createAppError('merge requires at least 2 distinct layers.', 400);
    }

    this._pushUndo();
    const { rgba } = compositeLayers(ordered, this.width, this.height, {
      layerIds: ordered.map((l) => l.id),
    });
    const baseIdx = this.layers.findIndex((l) => idSet.has(l.id));
    const mergedLayer = {
      id: ordered[0].id,
      name:
        typeof name === 'string' && name.trim()
          ? name.trim().slice(0, 128)
          : ordered[ordered.length - 1].name,
      visible: true,
      opacity: 1,
      blendMode: 'source-over',
      locked: false,
      rgba,
    };

    const remaining = this.layers.filter((l) => !idSet.has(l.id));
    remaining.splice(baseIdx, 0, mergedLayer);
    this.layers = remaining;
    this.activeLayerId = mergedLayer.id;
    this.dirty = true;
    const doc = this._notify('mcp');
    return { layer: doc.layers.find((l) => l.id === mergedLayer.id), document: doc };
  }

  async drawSvg({ svg, layerId, layerName, region } = {}) {
    const r = region ? normalizeRegion(region, this.width, this.height) : null;
    const targetW = r ? r.w : this.width;
    const targetH = r ? r.h : this.height;
    const rendered = await rasterizeSvg(svg, targetW, targetH);

    let targetLayer;
    let createNew = false;
    if (layerId) {
      const idx = this._findLayerIndex(layerId);
      targetLayer = this.layers[idx];
      this._requireUnlockedLayer(targetLayer);
    } else {
      if (this.layers.length >= MAX_LAYERS) {
        throw createAppError(`Cannot create SVG layer: maximum limit of ${MAX_LAYERS} layers reached.`, 400);
      }
      createNew = true;
    }

    this._pushUndo();
    if (createNew) {
      targetLayer = {
        id: makeId('layer'),
        name:
          typeof layerName === 'string' && layerName.trim()
            ? layerName.trim().slice(0, 128)
            : 'SVG Layer',
        visible: true,
        opacity: 1,
        blendMode: 'source-over',
        locked: false,
        rgba: createSolidRgba(this.width, this.height, 0, 0, 0, 0),
      };
      this.layers.push(targetLayer);
      this.activeLayerId = targetLayer.id;
    }

    blitOver(
      targetLayer.rgba,
      this.width,
      this.height,
      rendered.rgba,
      rendered.width,
      rendered.height,
      r ? r.x : 0,
      r ? r.y : 0,
      1,
      'source-over'
    );
    this.dirty = true;
    const doc = this._notify('mcp');
    return {
      layer: doc.layers.find((l) => l.id === targetLayer.id),
      document: doc,
    };
  }

  async drawShapes({ ops, layerId, layerName } = {}) {
    if (!Array.isArray(ops) || ops.length === 0) {
      throw createAppError('draw_shapes requires a non-empty "ops" array.', 400);
    }

    let createNew = false;
    let existingIdx = -1;
    if (layerId) {
      existingIdx = this._findLayerIndex(layerId);
      this._requireUnlockedLayer(this.layers[existingIdx]);
    } else if (typeof layerName === 'string' && layerName.trim()) {
      if (this.layers.length >= MAX_LAYERS) {
        throw createAppError(`Cannot create shapes layer: maximum limit of ${MAX_LAYERS} layers reached.`, 400);
      }
      createNew = true;
    } else {
      existingIdx = this._findLayerIndex(null);
      this._requireUnlockedLayer(this.layers[existingIdx]);
    }

    // Render onto a cloned working buffer first so invalid ops never corrupt state or undo stack
    const workingRgba = createNew
      ? createSolidRgba(this.width, this.height, 0, 0, 0, 0)
      : new Uint8ClampedArray(this.layers[existingIdx].rgba);

    await renderShapeOpsOntoLayer(workingRgba, this.width, this.height, ops);

    this._pushUndo();
    let targetLayer;
    if (createNew) {
      targetLayer = {
        id: makeId('layer'),
        name: layerName.trim().slice(0, 128),
        visible: true,
        opacity: 1,
        blendMode: 'source-over',
        locked: false,
        rgba: workingRgba,
      };
      this.layers.push(targetLayer);
      this.activeLayerId = targetLayer.id;
    } else {
      targetLayer = this.layers[existingIdx];
      targetLayer.rgba = workingRgba;
    }

    this.dirty = true;
    const doc = this._notify('mcp');
    return {
      layer: doc.layers.find((l) => l.id === targetLayer.id),
      opsCount: ops.length,
      document: doc,
    };
  }

  samplePixels({ points = null, layerId = null, region = null } = {}) {
    let sourceRgba;
    let resolvedLayerId = null;
    if (typeof layerId === 'string' && layerId.trim()) {
      const idx = this._findLayerIndex(layerId.trim());
      sourceRgba = this.layers[idx].rgba;
      resolvedLayerId = this.layers[idx].id;
    } else {
      sourceRgba = compositeLayers(this.layers, this.width, this.height).rgba;
    }

    const { samples, regionSummary } = samplePixelsFromRgba(sourceRgba, this.width, this.height, {
      points,
      region,
    });
    const out = {
      width: this.width,
      height: this.height,
      scope: resolvedLayerId ? 'layer' : 'composite',
      layerId: resolvedLayerId,
      samples,
    };
    if (regionSummary) {
      out.region = regionSummary;
    }
    return out;
  }

  editRegion({
    action,
    layerId,
    region,
    targetLayerId,
    targetLayerName,
    destX,
    destY,
  } = {}) {
    if (!['erase', 'copy_to_layer', 'cut_to_layer', 'move'].includes(action)) {
      throw createAppError(
        `Invalid edit_region action "${action}". Expected erase, copy_to_layer, cut_to_layer, or move.`,
        400
      );
    }
    if (!layerId) {
      throw createAppError('edit_region requires "layerId".', 400);
    }
    if (!region) {
      throw createAppError('edit_region requires "region: { x, y, w, h }".', 400);
    }

    const srcIdx = this._findLayerIndex(layerId);
    const srcLayer = this.layers[srcIdx];
    const r = normalizeRegion(region, this.width, this.height);

    if (action === 'erase') {
      this._requireUnlockedLayer(srcLayer);
      this._pushUndo();
      eraseRegionRgba(srcLayer.rgba, this.width, this.height, r);
      this.dirty = true;
      const doc = this._notify('mcp');
      return { region: r, layer: doc.layers.find((l) => l.id === srcLayer.id), document: doc };
    }

    if (action === 'move') {
      this._requireUnlockedLayer(srcLayer);
      const placeX =
        destX !== undefined && destX !== null && Number.isFinite(Number(destX))
          ? Math.round(Number(destX))
          : r.x;
      const placeY =
        destY !== undefined && destY !== null && Number.isFinite(Number(destY))
          ? Math.round(Number(destY))
          : r.y;
      // Copy source rect first, erase source rect second, blit to (placeX, placeY) third
      // so same-layer overlapping moves never wipe moved pixels.
      const cropped = cropRgba(srcLayer.rgba, this.width, this.height, r);
      this._pushUndo();
      eraseRegionRgba(srcLayer.rgba, this.width, this.height, r);
      blitOver(
        srcLayer.rgba,
        this.width,
        this.height,
        cropped.rgba,
        cropped.width,
        cropped.height,
        placeX,
        placeY,
        1,
        'source-over'
      );
      this.dirty = true;
      const doc = this._notify('mcp');
      return {
        region: r,
        dest: { x: placeX, y: placeY },
        layer: doc.layers.find((l) => l.id === srcLayer.id),
        document: doc,
      };
    }

    if (action === 'cut_to_layer') {
      this._requireUnlockedLayer(srcLayer);
    }

    let dstIdx = -1;
    let createNew = false;
    if (targetLayerId) {
      dstIdx = this._findLayerIndex(targetLayerId);
      this._requireUnlockedLayer(this.layers[dstIdx]);
    } else {
      if (this.layers.length >= MAX_LAYERS) {
        throw createAppError(`Cannot create target layer: maximum limit of ${MAX_LAYERS} layers reached.`, 400);
      }
      createNew = true;
    }

    const cropped = cropRgba(srcLayer.rgba, this.width, this.height, r);
    const placeX =
      destX !== undefined && destX !== null && Number.isFinite(Number(destX))
        ? Math.round(Number(destX))
        : r.x;
    const placeY =
      destY !== undefined && destY !== null && Number.isFinite(Number(destY))
        ? Math.round(Number(destY))
        : r.y;

    this._pushUndo();
    let dstLayer;
    if (createNew) {
      dstLayer = {
        id: makeId('layer'),
        name:
          typeof targetLayerName === 'string' && targetLayerName.trim()
            ? targetLayerName.trim().slice(0, 128)
            : `${srcLayer.name} Region`,
        visible: true,
        opacity: 1,
        blendMode: 'source-over',
        locked: false,
        rgba: createSolidRgba(this.width, this.height, 0, 0, 0, 0),
      };
      this.layers.push(dstLayer);
      this.activeLayerId = dstLayer.id;
    } else {
      dstLayer = this.layers[dstIdx];
    }

    if (action === 'cut_to_layer') {
      eraseRegionRgba(srcLayer.rgba, this.width, this.height, r);
    }

    blitOver(
      dstLayer.rgba,
      this.width,
      this.height,
      cropped.rgba,
      cropped.width,
      cropped.height,
      placeX,
      placeY,
      1,
      'source-over'
    );

    this.dirty = true;
    const doc = this._notify('mcp');
    return {
      region: r,
      layer: doc.layers.find((l) => l.id === dstLayer.id),
      document: doc,
    };
  }

  async addRefinedTopLayer(imageBuffer, mimeType, { label = 'AI Refined', region = null } = {}) {
    if (this.layers.length >= MAX_LAYERS) {
      throw createAppError(`Cannot add refined layer: maximum limit of ${MAX_LAYERS} layers reached.`, 400);
    }
    const hintExt =
      mimeType === 'image/jpeg' ? '.jpg' : mimeType === 'image/webp' ? '.webp' : '.png';
    const decoded = await decodeImage(imageBuffer, hintExt);
    const r = region ? normalizeRegion(region, this.width, this.height) : null;
    const targetW = r ? r.w : this.width;
    const targetH = r ? r.h : this.height;
    const scaled =
      decoded.width === targetW && decoded.height === targetH
        ? decoded.rgba
        : resizeRgba(decoded.rgba, decoded.width, decoded.height, targetW, targetH, {
            mode: 'scale',
          });

    const layerRgba = createSolidRgba(this.width, this.height, 0, 0, 0, 0);
    blitOver(
      layerRgba,
      this.width,
      this.height,
      scaled,
      targetW,
      targetH,
      r ? r.x : 0,
      r ? r.y : 0,
      1,
      'source-over'
    );

    this._pushUndo();
    const newLayer = {
      id: makeId('layer'),
      name: String(label || 'AI Refined').trim().slice(0, 128),
      visible: true,
      opacity: 1,
      blendMode: 'source-over',
      locked: false,
      rgba: layerRgba,
    };
    this.layers.push(newLayer);
    this.activeLayerId = newLayer.id;
    this.dirty = true;
    const doc = this._notify('mcp');
    return {
      layer: doc.layers.find((l) => l.id === newLayer.id),
      document: doc,
    };
  }

  undoRedo({ action, steps = 1 } = {}) {
    if (action !== 'undo' && action !== 'redo') {
      throw createAppError(`Invalid undo_redo action "${action}": expected "undo" or "redo".`, 400);
    }
    const count = Math.max(1, Math.min(MAX_HISTORY_ENTRIES, Math.round(Number(steps) || 1)));
    let applied = 0;

    if (action === 'undo') {
      if (this.undoStack.length === 0) {
        throw createAppError('Nothing to undo.', 400);
      }
      while (applied < count && this.undoStack.length > 0) {
        this.redoStack.push(this._captureSnapshot());
        const prev = this.undoStack.pop();
        this._restoreSnapshot(prev);
        applied++;
      }
    } else {
      if (this.redoStack.length === 0) {
        throw createAppError('Nothing to redo.', 400);
      }
      while (applied < count && this.redoStack.length > 0) {
        this.undoStack.push(this._captureSnapshot());
        const next = this.redoStack.pop();
        this._restoreSnapshot(next);
        applied++;
      }
    }

    this.dirty = true;
    return {
      action,
      stepsApplied: applied,
      document: this._notify('mcp'),
    };
  }

  serializeToPsd() {
    ensureAgPsd();
    if (!Array.isArray(this.layers) || this.layers.length === 0) {
      throw createAppError('Invalid document state: cannot serialize PSD with zero layers.', 422);
    }
    const expectedBytes = this.width * this.height * 4;
    for (const layer of this.layers) {
      if (!layer?.rgba || layer.rgba.byteLength !== expectedBytes) {
        throw createAppError(
          `Invalid layer buffer for "${layer?.name || layer?.id || 'unknown'}": expected ${expectedBytes} RGBA bytes.`,
          422
        );
      }
    }
    const composite = compositeLayers(this.layers, this.width, this.height);
    const children = this.layers.map((layer) => ({
      name: layer.name,
      left: 0,
      top: 0,
      right: this.width,
      bottom: this.height,
      opacity: Math.max(0, Math.min(1, layer.opacity)),
      hidden: !layer.visible,
      blendMode: mapBlendModeToPsd(layer.blendMode),
      protected: layer.locked
        ? { transparency: true, composite: true, position: true }
        : undefined,
      imageData: {
        width: this.width,
        height: this.height,
        data: layer.rgba,
      },
    }));

    const psd = {
      width: this.width,
      height: this.height,
      channels: 4,
      bitsPerChannel: 8,
      colorMode: 3,
      imageData: {
        width: this.width,
        height: this.height,
        data: composite.rgba,
      },
      children,
    };

    try {
      const bytes = writePsdUint8Array(psd);
      return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    } catch (err) {
      throw createAppError(
        `Invalid PSD serialization state: ${err?.message || 'failed to encode PSD'}`,
        422
      );
    }
  }

  async exportBytes({ format = 'png', layerIds = null, region = null, quality = 90 } = {}) {
    const fmt = String(format || 'png').toLowerCase().trim();
    if (fmt === 'psd') {
      if (layerIds || region) {
        throw createAppError('PSD export saves the full multi-layer canvas and does not support layerIds/region slicing.', 400);
      }
      const buffer = this.serializeToPsd();
      return {
        buffer,
        mimeType: 'image/vnd.adobe.photoshop',
        ext: '.psd',
        format: 'psd',
        width: this.width,
        height: this.height,
      };
    }

    if (Array.isArray(layerIds) && layerIds.length > 0) {
      for (const id of layerIds) {
        this._findLayerIndex(id);
      }
    }
    const comp = compositeLayers(this.layers, this.width, this.height, { layerIds, region });
    const encoded = await encodeImage(comp.rgba, comp.width, comp.height, fmt, quality);
    return {
      ...encoded,
      width: comp.width,
      height: comp.height,
    };
  }

  loadFromPsdBuffer(
    buffer,
    { name, activeFilePath = null, dirty = false, layerIds = null, source = 'mcp', pushUndo = false } = {}
  ) {
    ensureAgPsd();
    if ((!Buffer.isBuffer(buffer) && !(buffer instanceof Uint8Array)) || buffer.byteLength < 26) {
      throw createAppError('Invalid PSD payload: buffer is empty or truncated.', 400);
    }
    let psd;
    try {
      psd = readPsd(buffer, {
        useImageData: true,
        skipCompositeImageData: false,
        skipLayerImageData: false,
        skipThumbnail: true,
      });
    } catch (err) {
      throw createAppError(
        `Invalid PSD payload: ${err?.message || 'failed to parse PSD header or layer data.'}`,
        400
      );
    }
    if (!psd || typeof psd !== 'object') {
      throw createAppError('Invalid PSD payload: parser returned an empty result.', 400);
    }
    const dims = validateDims(psd.width, psd.height);
    const flatNodes =
      Array.isArray(psd.children) && psd.children.length > 0 ? flattenPsdNodes(psd.children) : [];

    const nextLayers = [];
    if (flatNodes.length > 0) {
      for (let i = 0; i < flatNodes.length; i++) {
        const node = flatNodes[i];
        const rgba = createSolidRgba(dims.width, dims.height, 0, 0, 0, 0);
        if (node.imageData?.data) {
          const nw = node.imageData.width || dims.width;
          const nh = node.imageData.height || dims.height;
          blitOver(
            rgba,
            dims.width,
            dims.height,
            new Uint8ClampedArray(node.imageData.data),
            nw,
            nh,
            node.left ?? 0,
            node.top ?? 0,
            1,
            'source-over'
          );
        }
        const preferredId =
          Array.isArray(layerIds) && typeof layerIds[i] === 'string' && layerIds[i].trim()
            ? layerIds[i].trim()
            : makeId('layer');
        nextLayers.push({
          id: preferredId,
          name: (node.name && node.name.trim()) || `Layer ${i + 1}`,
          visible: node.hidden !== true,
          opacity: typeof node.opacity === 'number' ? Math.max(0, Math.min(1, node.opacity)) : 1,
          blendMode: mapPsdToBlendMode(node.blendMode),
          locked: Boolean(
            node.protected?.transparency || node.protected?.composite || node.protected?.position
          ),
          rgba,
        });
      }
    } else if (psd.imageData?.data) {
      const rgba = createSolidRgba(dims.width, dims.height, 0, 0, 0, 0);
      blitOver(
        rgba,
        dims.width,
        dims.height,
        new Uint8ClampedArray(psd.imageData.data),
        psd.imageData.width || dims.width,
        psd.imageData.height || dims.height,
        0,
        0,
        1,
        'source-over'
      );
      nextLayers.push({
        id: (Array.isArray(layerIds) && layerIds[0]) || makeId('layer'),
        name: 'Background',
        visible: true,
        opacity: 1,
        blendMode: 'source-over',
        locked: false,
        rgba,
      });
    } else {
      throw createAppError('Invalid PSD: contains neither layers nor composite image data.', 400);
    }

    if (pushUndo) {
      this._pushUndo();
    }
    this.width = dims.width;
    this.height = dims.height;
    this.layers = nextLayers;
    this.activeLayerId = nextLayers[nextLayers.length - 1]?.id || '';
    if (name !== undefined) {
      this.name = String(name || 'Untitled').trim().slice(0, 128) || 'Untitled';
    }
    if (activeFilePath !== undefined) {
      this.activeFilePath = activeFilePath;
    }
    this.dirty = Boolean(dirty);
    if (source !== 'ui') {
      this.documentId = makeId('doc');
      this.undoStack = [];
      this.redoStack = [];
    }
    return this._notify(source);
  }

  async loadFromFilePath(filePath, { asLayer = false } = {}) {
    const buffer = fs.readFileSync(filePath);
    const filename = path.basename(filePath);
    const ext = path.extname(filename).toLowerCase();
    const fmt = detectBufferFormat(buffer, ext);

    if (fmt === 'psd') {
      if (asLayer) {
        throw createAppError('PSD files cannot be inserted as a single layer; open them as a document.', 400);
      }
      return this.loadFromPsdBuffer(buffer, {
        name: filename,
        activeFilePath: filePath,
        dirty: false,
        source: 'mcp',
      });
    }

    if (asLayer) {
      const added = await this.addLayer({
        name: filename.replace(/\.[^.]+$/, '') || 'Layer',
        imageBuffer: buffer,
        imageExt: ext,
      });
      return added.document;
    }

    const decoded = await decodeImage(buffer, ext);
    const dims = validateDims(decoded.width, decoded.height);
    this.documentId = makeId('doc');
    this.width = dims.width;
    this.height = dims.height;
    this.name = filename;
    this.activeFilePath = filePath;
    const baseLayer = {
      id: makeId('layer'),
      name: filename.replace(/\.[^.]+$/, '') || 'Layer 1',
      visible: true,
      opacity: 1,
      blendMode: 'source-over',
      locked: false,
      rgba: decoded.rgba,
    };
    this.layers = [baseLayer];
    this.activeLayerId = baseLayer.id;
    this.undoStack = [];
    this.redoStack = [];
    this.dirty = false;
    return this._notify('mcp');
  }

  syncFromUiPsd(buffer, { name, activeFilePath, dirty = true, layerIds = null, activeLayerId = '' } = {}) {
    const meta = this.loadFromPsdBuffer(buffer, {
      name: name ?? this.name,
      activeFilePath: activeFilePath !== undefined ? activeFilePath : this.activeFilePath,
      dirty,
      layerIds,
      source: 'ui',
      pushUndo: true,
    });
    if (activeLayerId && this.layers.some((l) => l.id === activeLayerId)) {
      this.activeLayerId = activeLayerId;
    }
    return {
      ...meta,
      activeLayerId: this.activeLayerId,
    };
  }

  renameDocument(rawName) {
    if (typeof rawName !== 'string' || !rawName.trim()) {
      throw createAppError('Document name must be a non-empty string.', 400);
    }
    const cleaned = rawName.trim().slice(0, 128);
    if (cleaned === this.name) {
      return this.getMetadata();
    }
    this.name = cleaned;
    return this._notify('mcp');
  }

  markSaved(filePath, filename) {
    this.dirty = false;
    this.activeFilePath = filePath;
    if (filename) {
      this.name = filename;
    }
    return this._notify('mcp');
  }
}

/**
 * Bounded per-workspace registry of canonical DocumentStore instances keyed by
 * validated canonical workspace path (or "unbound" when no workspace is bound).
 */
export class DocumentStoreRegistry {
  constructor({ maxStores = DEFAULT_MAX_DOCUMENT_STORES, initialUnboundStore = null } = {}) {
    this.maxStores = Math.max(2, Math.floor(Number(maxStores) || DEFAULT_MAX_DOCUMENT_STORES));
    this.stores = new Map();
    if (initialUnboundStore) {
      this.stores.set(UNBOUND_STORE_KEY, initialUnboundStore);
    }
  }

  normalizeKey(workspaceDir = '') {
    const trimmed = typeof workspaceDir === 'string' ? workspaceDir.trim() : '';
    return trimmed || UNBOUND_STORE_KEY;
  }

  has(workspaceDir = '') {
    return this.stores.has(this.normalizeKey(workspaceDir));
  }

  get(workspaceDir = '') {
    const key = this.normalizeKey(workspaceDir);
    const existing = this.stores.get(key);
    if (existing) {
      // Refresh LRU recency
      this.stores.delete(key);
      this.stores.set(key, existing);
      return existing;
    }

    const store = new DocumentStore();
    if (key !== UNBOUND_STORE_KEY) {
      store.setWorkspace(key);
    }
    this.stores.set(key, store);
    this._evictIfNeeded();
    return store;
  }

  _evictIfNeeded() {
    while (this.stores.size > this.maxStores) {
      let victimKey = null;
      for (const candidateKey of this.stores.keys()) {
        if (candidateKey !== UNBOUND_STORE_KEY) {
          victimKey = candidateKey;
          break;
        }
      }
      if (victimKey === null) {
        victimKey = this.stores.keys().next().value;
      }
      if (victimKey === undefined) break;
      const victim = this.stores.get(victimKey);
      this.stores.delete(victimKey);
      victim?.dispose();
    }
  }

  keys() {
    return Array.from(this.stores.keys());
  }

  get size() {
    return this.stores.size;
  }

  disposeAll() {
    for (const store of this.stores.values()) {
      store.dispose();
    }
    this.stores.clear();
  }
}
