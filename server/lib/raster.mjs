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

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';
import { initWasm as initResvgWasm, Resvg } from '@resvg/resvg-wasm';
import encodeWebp, { init as initWebpEnc } from '@jsquash/webp/encode.js';
import decodeWebp, { init as initWebpDec } from '@jsquash/webp/decode.js';
import { createAppError } from './storage.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const MAX_CANVAS_DIM = 8192;

const CANONICAL_BLEND_MODES = new Set([
  'source-over',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'color-dodge',
  'color-burn',
  'hard-light',
  'soft-light',
  'difference',
  'exclusion',
  'lighter',
]);

export function normalizeBlendMode(mode) {
  if (!mode || typeof mode !== 'string') return 'source-over';
  const norm = mode.toLowerCase().trim().replace(/\s+/g, '-');
  if (norm === 'normal' || norm === 'pass' || norm === 'pass-through' || norm === 'passthrough') {
    return 'source-over';
  }
  if (norm === 'linear-dodge' || norm === 'lineardodge') return 'lighter';
  if (norm === 'colordodge') return 'color-dodge';
  if (norm === 'colorburn') return 'color-burn';
  if (norm === 'hardlight') return 'hard-light';
  if (norm === 'softlight') return 'soft-light';
  if (CANONICAL_BLEND_MODES.has(norm)) return norm;
  throw createAppError(
    `Unsupported blendMode "${mode}". Supported blend modes: normal, multiply, screen, overlay, darken, lighten, color-dodge, color-burn, hard-light, soft-light, difference, exclusion, lighter.`,
    400
  );
}

export function mapBlendModeToPsd(mode) {
  const norm = normalizeBlendMode(mode);
  switch (norm) {
    case 'source-over':
      return 'normal';
    case 'color-dodge':
      return 'color dodge';
    case 'color-burn':
      return 'color burn';
    case 'hard-light':
      return 'hard light';
    case 'soft-light':
      return 'soft light';
    case 'lighter':
      return 'linear dodge';
    default:
      return norm;
  }
}

export function mapPsdToBlendMode(mode) {
  if (!mode) return 'source-over';
  try {
    return normalizeBlendMode(String(mode));
  } catch {
    return 'source-over';
  }
}

function resolveRuntimeAssetPath(runtimeFilename, nodeModulesRelPath) {
  const candidates = [
    path.join(__dirname, 'runtime', runtimeFilename),
    path.resolve(__dirname, '..', 'dist', 'runtime', runtimeFilename),
    path.resolve(__dirname, '..', '..', 'dist', 'runtime', runtimeFilename),
    path.resolve(__dirname, '..', nodeModulesRelPath),
    path.resolve(__dirname, '..', '..', nodeModulesRelPath),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw createAppError(
    `Required runtime asset "${runtimeFilename}" was not found. Run "npm run build" or reinstall Paint Studio.`,
    500
  );
}

let resvgReadyPromise = null;
let cachedFontBuffers = null;

async function ensureResvg() {
  if (!resvgReadyPromise) {
    resvgReadyPromise = (async () => {
      const wasmPath = resolveRuntimeAssetPath(
        'resvg.wasm',
        'node_modules/@resvg/resvg-wasm/index_bg.wasm'
      );
      const wasmBytes = fs.readFileSync(wasmPath);
      await initResvgWasm(wasmBytes);

      const regularFontPath = resolveRuntimeAssetPath(
        'DejaVuSans.ttf',
        'node_modules/dejavu-fonts-ttf/ttf/DejaVuSans.ttf'
      );
      const boldFontPath = resolveRuntimeAssetPath(
        'DejaVuSans-Bold.ttf',
        'node_modules/dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf'
      );
      cachedFontBuffers = [
        new Uint8Array(fs.readFileSync(regularFontPath)),
        new Uint8Array(fs.readFileSync(boldFontPath)),
      ];
    })().catch((err) => {
      resvgReadyPromise = null;
      throw err;
    });
  }
  await resvgReadyPromise;
  return cachedFontBuffers;
}

let webpReadyPromise = null;

async function ensureWebp() {
  if (!webpReadyPromise) {
    webpReadyPromise = (async () => {
      const encPath = resolveRuntimeAssetPath(
        'webp_enc.wasm',
        'node_modules/@jsquash/webp/codec/enc/webp_enc.wasm'
      );
      const decPath = resolveRuntimeAssetPath(
        'webp_dec.wasm',
        'node_modules/@jsquash/webp/codec/dec/webp_dec.wasm'
      );
      const [encMod, decMod] = await Promise.all([
        WebAssembly.compile(fs.readFileSync(encPath)),
        WebAssembly.compile(fs.readFileSync(decPath)),
      ]);
      await Promise.all([initWebpEnc(encMod), initWebpDec(decMod)]);
    })().catch((err) => {
      webpReadyPromise = null;
      throw err;
    });
  }
  await webpReadyPromise;
}

export function createSolidRgba(width, height, r = 0, g = 0, b = 0, a = 0) {
  const buf = new Uint8ClampedArray(width * height * 4);
  if (r !== 0 || g !== 0 || b !== 0 || a !== 0) {
    for (let i = 0; i < buf.length; i += 4) {
      buf[i] = r;
      buf[i + 1] = g;
      buf[i + 2] = b;
      buf[i + 3] = a;
    }
  }
  return buf;
}

export function parseCssColor(raw, opacityOverride = 1) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw createAppError('Color must be a non-empty string.', 400);
  }
  const s = raw.trim().toLowerCase();
  const named = {
    black: [0, 0, 0, 255],
    white: [255, 255, 255, 255],
    red: [255, 0, 0, 255],
    green: [0, 128, 0, 255],
    blue: [0, 0, 255, 255],
    yellow: [255, 255, 0, 255],
    cyan: [0, 255, 255, 255],
    magenta: [255, 0, 255, 255],
    orange: [255, 165, 0, 255],
    purple: [128, 0, 128, 255],
    gray: [128, 128, 128, 255],
    grey: [128, 128, 128, 255],
    transparent: [0, 0, 0, 0],
  };
  let rgba = null;
  if (named[s]) {
    rgba = [...named[s]];
  } else if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) : 255;
      if ([r, g, b, a].every(Number.isFinite)) rgba = [r, g, b, a];
    } else if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) : 255;
      if ([r, g, b, a].every(Number.isFinite)) rgba = [r, g, b, a];
    }
  } else {
    const rgbMatch = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*([0-9.]+))?\s*\)$/.exec(
      s
    );
    if (rgbMatch) {
      const r = Math.min(255, Number(rgbMatch[1]));
      const g = Math.min(255, Number(rgbMatch[2]));
      const b = Math.min(255, Number(rgbMatch[3]));
      const a =
        rgbMatch[4] !== undefined
          ? Math.max(0, Math.min(255, Math.round(Number(rgbMatch[4]) * 255)))
          : 255;
      rgba = [r, g, b, a];
    }
  }
  if (!rgba) {
    throw createAppError(`Unsupported color format "${raw}". Use #RGB, #RRGGBB, #RRGGBBAA, rgb(), or rgba().`, 400);
  }
  const op = Number.isFinite(opacityOverride) ? Math.max(0, Math.min(1, opacityOverride)) : 1;
  rgba[3] = Math.round(rgba[3] * op);
  return rgba;
}

function blendChannel(mode, bg, fg) {
  switch (mode) {
    case 'multiply':
      return bg * fg;
    case 'screen':
      return 1 - (1 - bg) * (1 - fg);
    case 'overlay':
      return bg < 0.5 ? 2 * bg * fg : 1 - 2 * (1 - bg) * (1 - fg);
    case 'darken':
      return Math.min(bg, fg);
    case 'lighten':
      return Math.max(bg, fg);
    case 'color-dodge':
      return fg >= 1 ? 1 : Math.min(1, bg / (1 - fg));
    case 'color-burn':
      return fg <= 0 ? 0 : 1 - Math.min(1, (1 - bg) / fg);
    case 'hard-light':
      return fg < 0.5 ? 2 * bg * fg : 1 - 2 * (1 - bg) * (1 - fg);
    case 'soft-light':
      return fg < 0.5
        ? bg - (1 - 2 * fg) * bg * (1 - bg)
        : bg + (2 * fg - 1) * (Math.sqrt(bg) - bg);
    case 'difference':
      return Math.abs(bg - fg);
    case 'exclusion':
      return bg + fg - 2 * bg * fg;
    case 'lighter':
      return Math.min(1, bg + fg);
    case 'source-over':
    default:
      return fg;
  }
}

/**
 * Alpha-blends `src` (srcW x srcH) onto `dst` (dstW x dstH) at offset (dx, dy).
 */
export function blitOver(
  dst,
  dstW,
  dstH,
  src,
  srcW,
  srcH,
  dx = 0,
  dy = 0,
  opacity = 1,
  blendMode = 'source-over'
) {
  const mode = normalizeBlendMode(blendMode);
  const op = Math.max(0, Math.min(1, Number.isFinite(opacity) ? opacity : 1));
  if (op <= 0) return;

  const offX = Math.round(dx);
  const offY = Math.round(dy);
  const startX = Math.max(0, -offX);
  const startY = Math.max(0, -offY);
  const endX = Math.min(srcW, dstW - offX);
  const endY = Math.min(srcH, dstH - offY);
  if (startX >= endX || startY >= endY) return;

  for (let sy = startY; sy < endY; sy++) {
    const ty = sy + offY;
    for (let sx = startX; sx < endX; sx++) {
      const si = (sy * srcW + sx) * 4;
      const sa = (src[si + 3] / 255) * op;
      if (sa <= 0) continue;

      const ti = (ty * dstW + (sx + offX)) * 4;
      const da = dst[ti + 3] / 255;

      const sr = src[si] / 255;
      const sg = src[si + 1] / 255;
      const sb = src[si + 2] / 255;

      if (mode === 'source-over' && (sa >= 1 || da <= 0)) {
        dst[ti] = Math.round(sr * 255);
        dst[ti + 1] = Math.round(sg * 255);
        dst[ti + 2] = Math.round(sb * 255);
        dst[ti + 3] = Math.round(sa * 255);
        continue;
      }

      const dr = dst[ti] / 255;
      const dg = dst[ti + 1] / 255;
      const db = dst[ti + 2] / 255;

      const outA = mode === 'lighter' ? Math.min(1, sa + da) : sa + da * (1 - sa);
      if (outA <= 0) continue;

      let outR;
      let outG;
      let outB;
      if (mode === 'source-over') {
        outR = (sr * sa + dr * da * (1 - sa)) / outA;
        outG = (sg * sa + dg * da * (1 - sa)) / outA;
        outB = (sb * sa + db * da * (1 - sa)) / outA;
      } else if (mode === 'lighter') {
        outR = Math.min(1, (sr * sa + dr * da) / outA);
        outG = Math.min(1, (sg * sa + dg * da) / outA);
        outB = Math.min(1, (sb * sa + db * da) / outA);
      } else {
        const br = blendChannel(mode, dr, sr);
        const bg = blendChannel(mode, dg, sg);
        const bb = blendChannel(mode, db, sb);
        outR = ((1 - da) * sr * sa + (1 - sa) * dr * da + sa * da * br) / outA;
        outG = ((1 - da) * sg * sa + (1 - sa) * dg * da + sa * da * bg) / outA;
        outB = ((1 - da) * sb * sa + (1 - sa) * db * da + sa * da * bb) / outA;
      }

      dst[ti] = Math.round(Math.max(0, Math.min(1, outR)) * 255);
      dst[ti + 1] = Math.round(Math.max(0, Math.min(1, outG)) * 255);
      dst[ti + 2] = Math.round(Math.max(0, Math.min(1, outB)) * 255);
      dst[ti + 3] = Math.round(Math.max(0, Math.min(1, outA)) * 255);
    }
  }
}

export function normalizeRegion(region, maxW, maxH) {
  if (!region) {
    return { x: 0, y: 0, w: maxW, h: maxH };
  }
  const x = Math.round(Number(region.x));
  const y = Math.round(Number(region.y));
  const w = Math.round(Number(region.w));
  const h = Math.round(Number(region.h));
  if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) {
    throw createAppError('Invalid region: x, y, w, h must be finite numbers with w > 0 and h > 0.', 400);
  }
  const clampedX = Math.max(0, Math.min(maxW - 1, x));
  const clampedY = Math.max(0, Math.min(maxH - 1, y));
  const clampedW = Math.max(1, Math.min(maxW - clampedX, w - (clampedX - x)));
  const clampedH = Math.max(1, Math.min(maxH - clampedY, h - (clampedY - y)));
  return { x: clampedX, y: clampedY, w: clampedW, h: clampedH };
}

export function cropRgba(src, srcW, srcH, region) {
  const r = normalizeRegion(region, srcW, srcH);
  const out = new Uint8ClampedArray(r.w * r.h * 4);
  for (let row = 0; row < r.h; row++) {
    const srcStart = ((r.y + row) * srcW + r.x) * 4;
    const dstStart = row * r.w * 4;
    out.set(src.subarray(srcStart, srcStart + r.w * 4), dstStart);
  }
  return { rgba: out, width: r.w, height: r.h, region: r };
}

export function eraseRegionRgba(rgba, width, height, region) {
  const r = normalizeRegion(region, width, height);
  for (let y = r.y; y < r.y + r.h; y++) {
    const start = (y * width + r.x) * 4;
    rgba.fill(0, start, start + r.w * 4);
  }
  return r;
}

export function compositeLayers(layers, width, height, options = {}) {
  const out = new Uint8ClampedArray(width * height * 4);
  const filterSet =
    Array.isArray(options.layerIds) && options.layerIds.length > 0
      ? new Set(options.layerIds)
      : null;

  for (const layer of layers) {
    if (filterSet) {
      if (!filterSet.has(layer.id)) continue;
    } else if (!layer.visible) {
      continue;
    }
    blitOver(out, width, height, layer.rgba, width, height, 0, 0, layer.opacity, layer.blendMode);
  }

  if (options.region) {
    return cropRgba(out, width, height, options.region);
  }
  return { rgba: out, width, height };
}

export function resizeRgba(src, oldW, oldH, newW, newH, { mode = 'crop', anchor = 'top-left' } = {}) {
  const dst = new Uint8ClampedArray(newW * newH * 4);
  if (mode === 'scale') {
    const scaleX = oldW / newW;
    const scaleY = oldH / newH;
    for (let y = 0; y < newH; y++) {
      const sy = (y + 0.5) * scaleY - 0.5;
      const y0 = Math.max(0, Math.min(oldH - 1, Math.floor(sy)));
      const y1 = Math.max(0, Math.min(oldH - 1, y0 + 1));
      const fy = Math.max(0, Math.min(1, sy - y0));
      for (let x = 0; x < newW; x++) {
        const sx = (x + 0.5) * scaleX - 0.5;
        const x0 = Math.max(0, Math.min(oldW - 1, Math.floor(sx)));
        const x1 = Math.max(0, Math.min(oldW - 1, x0 + 1));
        const fx = Math.max(0, Math.min(1, sx - x0));

        const i00 = (y0 * oldW + x0) * 4;
        const i10 = (y0 * oldW + x1) * 4;
        const i01 = (y1 * oldW + x0) * 4;
        const i11 = (y1 * oldW + x1) * 4;
        const di = (y * newW + x) * 4;

        for (let c = 0; c < 4; c++) {
          const top = src[i00 + c] * (1 - fx) + src[i10 + c] * fx;
          const bot = src[i01 + c] * (1 - fx) + src[i11 + c] * fx;
          dst[di + c] = Math.round(top * (1 - fy) + bot * fy);
        }
      }
    }
    return dst;
  }

  let offX = 0;
  let offY = 0;
  if (anchor.includes('right')) offX = newW - oldW;
  else if (anchor === 'top' || anchor === 'center' || anchor === 'bottom') {
    offX = Math.round((newW - oldW) / 2);
  }
  if (anchor.includes('bottom')) offY = newH - oldH;
  else if (anchor === 'left' || anchor === 'center' || anchor === 'right') {
    offY = Math.round((newH - oldH) / 2);
  }

  const startX = Math.max(0, -offX);
  const startY = Math.max(0, -offY);
  const endX = Math.min(oldW, newW - offX);
  const endY = Math.min(oldH, newH - offY);
  for (let sy = startY; sy < endY; sy++) {
    const ty = sy + offY;
    const srcStart = (sy * oldW + startX) * 4;
    const dstStart = (ty * newW + (startX + offX)) * 4;
    dst.set(src.subarray(srcStart, srcStart + (endX - startX) * 4), dstStart);
  }
  return dst;
}

export function transformRgba(
  src,
  width,
  height,
  { dx = 0, dy = 0, scaleX = 1, scaleY = 1, rotateDeg = 0, flipX = false, flipY = false } = {}
) {
  const sx = (flipX ? -1 : 1) * (Number.isFinite(scaleX) && scaleX !== 0 ? scaleX : 1);
  const sy = (flipY ? -1 : 1) * (Number.isFinite(scaleY) && scaleY !== 0 ? scaleY : 1);
  const rad = ((Number.isFinite(rotateDeg) ? rotateDeg : 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = width / 2;
  const cy = height / 2;
  const tx = Number.isFinite(dx) ? dx : 0;
  const ty = Number.isFinite(dy) ? dy : 0;

  const dst = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // Inverse transform from destination pixel to source pixel around center
      const px = x + 0.5 - cx - tx;
      const py = y + 0.5 - cy - ty;
      const rx = px * cos + py * sin;
      const ry = -px * sin + py * cos;
      const u = rx / sx + cx - 0.5;
      const v = ry / sy + cy - 0.5;

      if (u < -0.5 || v < -0.5 || u > width - 0.5 || v > height - 0.5) continue;
      const x0 = Math.max(0, Math.min(width - 1, Math.floor(u)));
      const y0 = Math.max(0, Math.min(height - 1, Math.floor(v)));
      const x1 = Math.max(0, Math.min(width - 1, x0 + 1));
      const y1 = Math.max(0, Math.min(height - 1, y0 + 1));
      const fx = Math.max(0, Math.min(1, u - x0));
      const fy = Math.max(0, Math.min(1, v - y0));

      const i00 = (y0 * width + x0) * 4;
      const i10 = (y0 * width + x1) * 4;
      const i01 = (y1 * width + x0) * 4;
      const i11 = (y1 * width + x1) * 4;
      const di = (y * width + x) * 4;

      for (let c = 0; c < 4; c++) {
        const top = src[i00 + c] * (1 - fx) + src[i10 + c] * fx;
        const bot = src[i01 + c] * (1 - fx) + src[i11 + c] * fx;
        dst[di + c] = Math.round(top * (1 - fy) + bot * fy);
      }
    }
  }
  return dst;
}

export function scanlineFloodFillRgba(
  rgba,
  width,
  height,
  startX,
  startY,
  fillColor,
  tolerance = 24,
  opacity = 1
) {
  const sx = Math.floor(startX);
  const sy = Math.floor(startY);
  if (sx < 0 || sy < 0 || sx >= width || sy >= height) return false;

  const [fr, fg, fb, fa] = parseCssColor(fillColor, opacity);
  if (fa <= 0) return false;

  const startIdx = (sy * width + sx) * 4;
  const tr = rgba[startIdx];
  const tg = rgba[startIdx + 1];
  const tb = rgba[startIdx + 2];
  const ta = rgba[startIdx + 3];

  if (fa >= 255 && tr === fr && tg === fg && tb === fb && ta === 255) {
    return false;
  }

  const tol = Math.max(0, Math.min(255, Math.round(tolerance)));
  const matches = (idx) => {
    const a = rgba[idx + 3];
    if (ta === 0 && a === 0) return true;
    return (
      Math.abs(rgba[idx] - tr) <= tol &&
      Math.abs(rgba[idx + 1] - tg) <= tol &&
      Math.abs(rgba[idx + 2] - tb) <= tol &&
      Math.abs(a - ta) <= tol
    );
  };

  const visited = new Uint8Array(width * height);
  const stack = [[sx, sy]];
  let changed = false;
  const srcA = fa / 255;
  const invSrcA = 1 - srcA;

  while (stack.length > 0) {
    const [cx, cy] = stack.pop();
    let x = cx;
    while (x >= 0 && !visited[cy * width + x] && matches((cy * width + x) * 4)) {
      x--;
    }
    x++;
    let spanAbove = false;
    let spanBelow = false;
    while (x < width && !visited[cy * width + x] && matches((cy * width + x) * 4)) {
      const pIdx = cy * width + x;
      visited[pIdx] = 1;
      const idx = pIdx * 4;

      if (fa >= 255) {
        if (rgba[idx] !== fr || rgba[idx + 1] !== fg || rgba[idx + 2] !== fb || rgba[idx + 3] !== 255) {
          rgba[idx] = fr;
          rgba[idx + 1] = fg;
          rgba[idx + 2] = fb;
          rgba[idx + 3] = 255;
          changed = true;
        }
      } else {
        const dstA = rgba[idx + 3] / 255;
        const outA = srcA + dstA * invSrcA;
        if (outA > 0) {
          const outR = Math.round((fr * srcA + rgba[idx] * dstA * invSrcA) / outA);
          const outG = Math.round((fg * srcA + rgba[idx + 1] * dstA * invSrcA) / outA);
          const outB = Math.round((fb * srcA + rgba[idx + 2] * dstA * invSrcA) / outA);
          const outAlpha = Math.round(outA * 255);
          if (
            rgba[idx] !== outR ||
            rgba[idx + 1] !== outG ||
            rgba[idx + 2] !== outB ||
            rgba[idx + 3] !== outAlpha
          ) {
            rgba[idx] = outR;
            rgba[idx + 1] = outG;
            rgba[idx + 2] = outB;
            rgba[idx + 3] = outAlpha;
            changed = true;
          }
        }
      }

      if (cy > 0) {
        const up = (cy - 1) * width + x;
        const upMatch = !visited[up] && matches(up * 4);
        if (!spanAbove && upMatch) {
          stack.push([x, cy - 1]);
          spanAbove = true;
        } else if (spanAbove && !upMatch) {
          spanAbove = false;
        }
      }
      if (cy < height - 1) {
        const dn = (cy + 1) * width + x;
        const dnMatch = !visited[dn] && matches(dn * 4);
        if (!spanBelow && dnMatch) {
          stack.push([x, cy + 1]);
          spanBelow = true;
        } else if (spanBelow && !dnMatch) {
          spanBelow = false;
        }
      }
      x++;
    }
  }
  return changed;
}

function normalizeStrokePoints(points, opType) {
  if (!Array.isArray(points) || points.length === 0) {
    throw createAppError(`${opType} op requires a non-empty "points" array.`, 400);
  }
  const out = [];
  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    const x = Number(pt?.x);
    const y = Number(pt?.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw createAppError(`${opType} op point[${i}] must have finite numeric x and y.`, 400);
    }
    out.push({ x, y });
  }
  return out;
}

function stampAntiAliasedCapsule(mask, width, height, x0, y0, x1, y1, radius) {
  const pad = Math.ceil(radius + 1.5);
  const minX = Math.max(0, Math.floor(Math.min(x0, x1) - pad));
  const maxX = Math.min(width - 1, Math.ceil(Math.max(x0, x1) + pad));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1) - pad));
  const maxY = Math.min(height - 1, Math.ceil(Math.max(y0, y1) + pad));
  if (minX > maxX || minY > maxY) return;

  const dx = x1 - x0;
  const dy = y1 - y0;
  const lenSq = dx * dx + dy * dy;

  for (let py = minY; py <= maxY; py++) {
    const cy = py + 0.5;
    const rowOff = py * width;
    for (let px = minX; px <= maxX; px++) {
      const cx = px + 0.5;
      let t = 0;
      if (lenSq > 1e-8) {
        t = ((cx - x0) * dx + (cy - y0) * dy) / lenSq;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
      }
      const nearX = x0 + t * dx;
      const nearY = y0 + t * dy;
      const dist = Math.hypot(cx - nearX, cy - nearY);
      const cov = radius + 0.5 - dist;
      if (cov <= 0) continue;
      const covByte = cov >= 1 ? 255 : Math.round(cov * 255);
      const idx = rowOff + px;
      if (covByte > mask[idx]) {
        mask[idx] = covByte;
      }
    }
  }
}

function buildRoundStrokeMask(width, height, points, radius, { smoothMidpoint = true } = {}) {
  const mask = new Uint8Array(width * height);
  if (points.length === 1) {
    stampAntiAliasedCapsule(mask, width, height, points[0].x, points[0].y, points[0].x, points[0].y, radius);
    return mask;
  }
  if (!smoothMidpoint || points.length === 2) {
    for (let i = 0; i < points.length - 1; i++) {
      stampAntiAliasedCapsule(
        mask,
        width,
        height,
        points[i].x,
        points[i].y,
        points[i + 1].x,
        points[i + 1].y,
        radius
      );
    }
    return mask;
  }

  // Quadratic midpoint smoothing matching BrushTool.ts
  let curX = points[0].x;
  let curY = points[0].y;
  for (let i = 1; i < points.length - 1; i++) {
    const ctrlX = points[i].x;
    const ctrlY = points[i].y;
    const midX = (ctrlX + points[i + 1].x) / 2;
    const midY = (ctrlY + points[i + 1].y) / 2;
    const approxLen = Math.hypot(ctrlX - curX, ctrlY - curY) + Math.hypot(midX - ctrlX, midY - ctrlY);
    const steps = Math.max(2, Math.min(256, Math.ceil(approxLen / 1.5)));
    let prevX = curX;
    let prevY = curY;
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const mt = 1 - t;
      const qx = mt * mt * curX + 2 * mt * t * ctrlX + t * t * midX;
      const qy = mt * mt * curY + 2 * mt * t * ctrlY + t * t * midY;
      stampAntiAliasedCapsule(mask, width, height, prevX, prevY, qx, qy, radius);
      prevX = qx;
      prevY = qy;
    }
    curX = midX;
    curY = midY;
  }
  const last = points[points.length - 1];
  stampAntiAliasedCapsule(mask, width, height, curX, curY, last.x, last.y, radius);
  return mask;
}

function compositeMaskSourceOver(rgba, mask, r, g, b, strokeOpacity) {
  if (strokeOpacity <= 0) return;
  for (let p = 0; p < mask.length; p++) {
    const cov = mask[p];
    if (cov === 0) continue;
    const sa = (cov / 255) * strokeOpacity;
    if (sa <= 0) continue;
    const idx = p * 4;
    const da = rgba[idx + 3] / 255;
    if (sa >= 1 || da <= 0) {
      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = Math.round(sa * 255);
      continue;
    }
    const invSa = 1 - sa;
    const outA = sa + da * invSa;
    if (outA <= 0) continue;
    rgba[idx] = Math.round((r * sa + rgba[idx] * da * invSa) / outA);
    rgba[idx + 1] = Math.round((g * sa + rgba[idx + 1] * da * invSa) / outA);
    rgba[idx + 2] = Math.round((b * sa + rgba[idx + 2] * da * invSa) / outA);
    rgba[idx + 3] = Math.round(outA * 255);
  }
}

export function renderBrushStrokeRgba(rgba, width, height, op) {
  const points = normalizeStrokePoints(op.points, 'brush');
  const color = op.color || op.stroke || '#1F2937';
  const [r, g, b, baseA] = parseCssColor(color, 1);
  const opAlpha = Number.isFinite(Number(op.opacity)) ? Math.max(0, Math.min(1, Number(op.opacity))) : 1;
  const strokeOpacity = (baseA / 255) * opAlpha;
  if (strokeOpacity <= 0) return;

  const rawSize = op.size ?? op.strokeWidth ?? 8;
  const size = Number.isFinite(Number(rawSize)) && Number(rawSize) > 0 ? Number(rawSize) : 8;
  const radius = Math.max(0.5, size / 2);
  const mask = buildRoundStrokeMask(width, height, points, radius, { smoothMidpoint: true });
  compositeMaskSourceOver(rgba, mask, r, g, b, strokeOpacity);
}

export function renderPencilStrokeRgba(rgba, width, height, op) {
  const rawPoints = normalizeStrokePoints(op.points, 'pencil');
  const color = op.color || op.stroke || '#1F2937';
  const [r, g, b, baseA] = parseCssColor(color, 1);
  const opAlpha = Number.isFinite(Number(op.opacity)) ? Math.max(0, Math.min(1, Number(op.opacity))) : 1;
  const strokeOpacity = (baseA / 255) * opAlpha;
  if (strokeOpacity <= 0) return;

  const rawSize = op.size ?? op.strokeWidth ?? 1;
  const size = Math.max(1, Math.round(Number.isFinite(Number(rawSize)) && Number(rawSize) > 0 ? Number(rawSize) : 1));
  const offset = Math.floor(size / 2);
  const mask = new Uint8Array(width * height);

  const stampSquare = (cx, cy) => {
    const x0 = Math.max(0, cx - offset);
    const y0 = Math.max(0, cy - offset);
    const x1 = Math.min(width - 1, cx - offset + size - 1);
    const y1 = Math.min(height - 1, cy - offset + size - 1);
    for (let y = y0; y <= y1; y++) {
      const row = y * width;
      for (let x = x0; x <= x1; x++) {
        mask[row + x] = 255;
      }
    }
  };

  const snapped = rawPoints.map((p) => ({ x: Math.floor(p.x), y: Math.floor(p.y) }));
  stampSquare(snapped[0].x, snapped[0].y);

  for (let i = 0; i < snapped.length - 1; i++) {
    let x0 = snapped[i].x;
    let y0 = snapped[i].y;
    const x1 = snapped[i + 1].x;
    const y1 = snapped[i + 1].y;
    const dx = Math.abs(x1 - x0);
    const dy = Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx - dy;

    while (true) {
      stampSquare(x0, y0);
      if (x0 === x1 && y0 === y1) break;
      const e2 = err * 2;
      if (e2 > -dy) {
        err -= dy;
        x0 += sx;
      }
      if (e2 < dx) {
        err += dx;
        y0 += sy;
      }
    }
  }

  compositeMaskSourceOver(rgba, mask, r, g, b, strokeOpacity);
}

export function renderEraseStrokeRgba(rgba, width, height, op) {
  const points = normalizeStrokePoints(op.points, 'erase_stroke');
  const opAlpha = Number.isFinite(Number(op.opacity)) ? Math.max(0, Math.min(1, Number(op.opacity))) : 1;
  if (opAlpha <= 0) return;

  const rawSize = op.size ?? op.strokeWidth ?? 20;
  const size = Number.isFinite(Number(rawSize)) && Number(rawSize) > 0 ? Number(rawSize) : 20;
  const radius = Math.max(0.5, size / 2);
  const mask = buildRoundStrokeMask(width, height, points, radius, { smoothMidpoint: false });

  for (let p = 0; p < mask.length; p++) {
    const cov = mask[p];
    if (cov === 0) continue;
    const eraseA = (cov / 255) * opAlpha;
    if (eraseA <= 0) continue;
    const idx = p * 4;
    const dstA = rgba[idx + 3];
    if (dstA === 0) continue;
    const nextA = Math.round(dstA * (1 - eraseA));
    if (nextA <= 0) {
      rgba[idx] = 0;
      rgba[idx + 1] = 0;
      rgba[idx + 2] = 0;
      rgba[idx + 3] = 0;
    } else {
      rgba[idx + 3] = nextA;
    }
  }
}

function rgbToHex(r, g, b) {
  return (
    '#' +
    r.toString(16).padStart(2, '0') +
    g.toString(16).padStart(2, '0') +
    b.toString(16).padStart(2, '0')
  ).toUpperCase();
}

export function samplePixelsFromRgba(rgba, width, height, { points = null, region = null } = {}) {
  const hasPoints = Array.isArray(points) && points.length > 0;
  const hasRegion = Boolean(region);
  if (!hasPoints && !hasRegion) {
    throw createAppError('sample_pixels requires at least one point in "points" or a "region".', 400);
  }
  if (hasPoints && points.length > 32) {
    throw createAppError('sample_pixels accepts at most 32 points per call.', 400);
  }

  const samples = [];
  if (hasPoints) {
    for (let i = 0; i < points.length; i++) {
      const pt = points[i];
      const rx = Number(pt?.x);
      const ry = Number(pt?.y);
      if (!Number.isFinite(rx) || !Number.isFinite(ry)) {
        throw createAppError(`Invalid sample point at index ${i}: x and y must be finite numbers.`, 400);
      }
      const px = Math.floor(rx);
      const py = Math.floor(ry);
      if (px < 0 || py < 0 || px >= width || py >= height) {
        throw createAppError(
          `Sample point (${rx}, ${ry}) is outside canvas bounds (${width}x${height}).`,
          400
        );
      }
      const idx = (py * width + px) * 4;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];
      const a = rgba[idx + 3];
      samples.push({
        x: px,
        y: py,
        hex: rgbToHex(r, g, b),
        rgba: [r, g, b, a],
        alpha: a === 0 ? 0 : a === 255 ? 1 : Number((a / 255).toFixed(4)),
      });
    }
  }

  let regionSummary = null;
  if (hasRegion) {
    const r = normalizeRegion(region, width, height);
    let minX = r.x + r.w;
    let minY = r.y + r.h;
    let maxX = -1;
    let maxY = -1;
    let nonTransparentCount = 0;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let sumA = 0;
    const colorCounts = new Map();

    for (let y = r.y; y < r.y + r.h; y++) {
      const row = y * width;
      for (let x = r.x; x < r.x + r.w; x++) {
        const idx = (row + x) * 4;
        const a = rgba[idx + 3];
        if (a === 0) continue;
        nonTransparentCount++;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        const cr = rgba[idx];
        const cg = rgba[idx + 1];
        const cb = rgba[idx + 2];
        sumR += cr;
        sumG += cg;
        sumB += cb;
        sumA += a;
        const key = (cr << 16) | (cg << 8) | cb;
        colorCounts.set(key, (colorCounts.get(key) || 0) + 1);
      }
    }

    let dominantHex = null;
    let dominantCount = 0;
    for (const [key, count] of colorCounts.entries()) {
      if (count > dominantCount) {
        dominantCount = count;
        dominantHex = rgbToHex((key >> 16) & 255, (key >> 8) & 255, key & 255);
      }
    }

    const avgR = nonTransparentCount > 0 ? Math.round(sumR / nonTransparentCount) : null;
    const avgG = nonTransparentCount > 0 ? Math.round(sumG / nonTransparentCount) : null;
    const avgB = nonTransparentCount > 0 ? Math.round(sumB / nonTransparentCount) : null;
    const avgA = nonTransparentCount > 0 ? Math.round(sumA / nonTransparentCount) : null;

    regionSummary = {
      region: r,
      totalPixels: r.w * r.h,
      nonTransparentPixels: nonTransparentCount,
      boundingBox:
        nonTransparentCount > 0
          ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 }
          : null,
      dominantHex,
      averageHex: nonTransparentCount > 0 ? rgbToHex(avgR, avgG, avgB) : null,
      averageRgba: nonTransparentCount > 0 ? [avgR, avgG, avgB, avgA] : null,
    };
  }

  return { samples, regionSummary };
}

const UNSAFE_SVG_PATTERNS = [
  { re: /<\s*script\b/i, reason: '<script> elements are forbidden' },
  { re: /<\s*foreignObject\b/i, reason: '<foreignObject> elements are forbidden' },
  { re: /<\s*iframe\b/i, reason: '<iframe> elements are forbidden' },
  { re: /\bon[a-z]+\s*=/i, reason: 'inline event handlers (on*=) are forbidden' },
  { re: /javascript\s*:/i, reason: 'javascript: URLs are forbidden' },
  { re: /<!\s*(?:DOCTYPE|ENTITY)\b/i, reason: 'DOCTYPE and ENTITY declarations are forbidden' },
  {
    re: /(?:xlink:)?href\s*=\s*["']\s*(?:https?:|file:|ftp:|\/\/)/i,
    reason: 'external network or file href references are forbidden',
  },
  {
    re: /url\(\s*["']?\s*(?:https?:|file:|ftp:|\/\/)/i,
    reason: 'external CSS url() references are forbidden',
  },
];

export function sanitizeSvg(rawSvg, width, height) {
  if (typeof rawSvg !== 'string' || !rawSvg.trim()) {
    throw createAppError('Invalid SVG: must be a non-empty SVG markup string.', 400);
  }
  if (rawSvg.length > 2 * 1024 * 1024) {
    throw createAppError('SVG payload exceeds 2 MiB limit.', 413);
  }

  const trimmed = rawSvg.trim();
  for (const check of UNSAFE_SVG_PATTERNS) {
    if (check.re.test(trimmed)) {
      throw createAppError(`Unsafe SVG rejected: ${check.reason}.`, 400);
    }
  }

  if (/^<\s*svg\b/i.test(trimmed)) {
    // Ensure xmlns is present so resvg parses cleanly
    if (!/\bxmlns\s*=/i.test(trimmed)) {
      return trimmed.replace(/^<\s*svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
    }
    return trimmed;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${trimmed}</svg>`;
}

export async function rasterizeSvg(rawSvg, targetWidth, targetHeight) {
  const fontBuffers = await ensureResvg();
  const safeSvg = sanitizeSvg(rawSvg, targetWidth, targetHeight);
  let rendered;
  try {
    const resvg = new Resvg(safeSvg, {
      fitTo: { mode: 'width', value: Math.max(1, Math.round(targetWidth)) },
      font: {
        fontBuffers,
        loadSystemFonts: false,
        defaultFontFamily: 'DejaVu Sans',
        sansSerifFamily: 'DejaVu Sans',
      },
    });
    rendered = resvg.render();
  } catch (err) {
    throw createAppError(`Failed to rasterize SVG: ${err?.message || String(err)}`, 400);
  }

  const rawRgba = new Uint8ClampedArray(rendered.pixels);
  if (rendered.width === targetWidth && rendered.height === targetHeight) {
    return { rgba: rawRgba, width: targetWidth, height: targetHeight };
  }
  const fitted = new Uint8ClampedArray(targetWidth * targetHeight * 4);
  blitOver(fitted, targetWidth, targetHeight, rawRgba, rendered.width, rendered.height, 0, 0, 1, 'source-over');
  return { rgba: fitted, width: targetWidth, height: targetHeight };
}

function escapeXmlAttr(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function shapeOpToSvgElement(op) {
  const opacityAttr =
    typeof op.opacity === 'number' && Number.isFinite(op.opacity)
      ? ` opacity="${Math.max(0, Math.min(1, op.opacity))}"`
      : '';
  const strokeWidth =
    typeof op.strokeWidth === 'number' && Number.isFinite(op.strokeWidth) ? op.strokeWidth : 2;

  switch (op.type) {
    case 'rect': {
      const fill = op.fill ? escapeXmlAttr(op.fill) : 'none';
      const stroke = op.stroke ? escapeXmlAttr(op.stroke) : 'none';
      const rxAttr = typeof op.rx === 'number' ? ` rx="${op.rx}"` : '';
      const ryAttr = typeof op.ry === 'number' ? ` ry="${op.ry}"` : '';
      return `<rect x="${op.x}" y="${op.y}" width="${op.width}" height="${op.height}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"${rxAttr}${ryAttr}${opacityAttr} />`;
    }
    case 'ellipse': {
      const cx =
        typeof op.cx === 'number'
          ? op.cx
          : typeof op.x === 'number' && typeof op.width === 'number'
            ? op.x + op.width / 2
            : 0;
      const cy =
        typeof op.cy === 'number'
          ? op.cy
          : typeof op.y === 'number' && typeof op.height === 'number'
            ? op.y + op.height / 2
            : 0;
      const rx =
        typeof op.rx === 'number'
          ? op.rx
          : typeof op.width === 'number'
            ? Math.abs(op.width) / 2
            : 10;
      const ry =
        typeof op.ry === 'number'
          ? op.ry
          : typeof op.height === 'number'
            ? Math.abs(op.height) / 2
            : rx;
      const fill = op.fill ? escapeXmlAttr(op.fill) : 'none';
      const stroke = op.stroke ? escapeXmlAttr(op.stroke) : 'none';
      return `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"${opacityAttr} />`;
    }
    case 'line': {
      const stroke = escapeXmlAttr(op.stroke || op.color || '#1F2937');
      const cap = escapeXmlAttr(op.lineCap || 'round');
      return `<line x1="${op.x1}" y1="${op.y1}" x2="${op.x2}" y2="${op.y2}" stroke="${stroke}" stroke-width="${strokeWidth}" stroke-linecap="${cap}"${opacityAttr} />`;
    }
    case 'arrow': {
      const stroke = escapeXmlAttr(op.stroke || op.color || '#1F2937');
      const headSize =
        typeof op.headSize === 'number' && op.headSize > 0
          ? op.headSize
          : Math.max(10, strokeWidth * 3.5);
      const angle = Math.atan2(op.y2 - op.y1, op.x2 - op.x1);
      const xA = op.x2 - headSize * Math.cos(angle - Math.PI / 6);
      const yA = op.y2 - headSize * Math.sin(angle - Math.PI / 6);
      const xB = op.x2 - headSize * Math.cos(angle + Math.PI / 6);
      const yB = op.y2 - headSize * Math.sin(angle + Math.PI / 6);
      return `<g${opacityAttr}><line x1="${op.x1}" y1="${op.y1}" x2="${op.x2}" y2="${op.y2}" stroke="${stroke}" stroke-width="${strokeWidth}" stroke-linecap="round" /><polygon points="${op.x2},${op.y2} ${xA.toFixed(2)},${yA.toFixed(2)} ${xB.toFixed(2)},${yB.toFixed(2)}" fill="${stroke}" /></g>`;
    }
    case 'text': {
      const fill = escapeXmlAttr(op.fill || op.color || '#1F2937');
      const fontSize = typeof op.fontSize === 'number' && op.fontSize > 0 ? op.fontSize : 24;
      const fontWeight = escapeXmlAttr(op.fontWeight || 'normal');
      const fontFamily = escapeXmlAttr(op.fontFamily || 'DejaVu Sans');
      const anchor = escapeXmlAttr(op.textAnchor || 'start');
      const textContent = escapeXmlAttr(op.text || '');
      return `<text x="${op.x}" y="${op.y}" fill="${fill}" font-size="${fontSize}" font-weight="${fontWeight}" font-family="${fontFamily}" text-anchor="${anchor}"${opacityAttr}>${textContent}</text>`;
    }
    default:
      throw createAppError(`Unsupported shape op type "${String(op.type)}".`, 400);
  }
}

export async function renderShapeOpsOntoLayer(layerRgba, width, height, ops) {
  if (!Array.isArray(ops) || ops.length === 0) {
    throw createAppError('draw_shapes requires a non-empty "ops" array.', 400);
  }
  let svgBatch = [];
  const flushSvgBatch = async () => {
    if (svgBatch.length === 0) return;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${svgBatch.join('')}</svg>`;
    svgBatch = [];
    const { rgba } = await rasterizeSvg(svg, width, height);
    blitOver(layerRgba, width, height, rgba, width, height, 0, 0, 1, 'source-over');
  };

  for (const op of ops) {
    if (!op || typeof op !== 'object') {
      throw createAppError('Each shape op must be an object.', 400);
    }
    if (op.type === 'fill') {
      await flushSvgBatch();
      const color = op.color || op.fill;
      if (!color) {
        throw createAppError('fill op requires a "color" (or "fill") property.', 400);
      }
      scanlineFloodFillRgba(
        layerRgba,
        width,
        height,
        Number(op.x ?? 0),
        Number(op.y ?? 0),
        color,
        typeof op.tolerance === 'number' ? op.tolerance : 24,
        typeof op.opacity === 'number' ? op.opacity : 1
      );
    } else if (op.type === 'brush') {
      await flushSvgBatch();
      renderBrushStrokeRgba(layerRgba, width, height, op);
    } else if (op.type === 'pencil') {
      await flushSvgBatch();
      renderPencilStrokeRgba(layerRgba, width, height, op);
    } else if (op.type === 'erase_stroke') {
      await flushSvgBatch();
      renderEraseStrokeRgba(layerRgba, width, height, op);
    } else {
      svgBatch.push(shapeOpToSvgElement(op));
    }
  }
  await flushSvgBatch();
}

export async function encodeImage(rgba, width, height, rawFormat = 'png', quality = 90) {
  const fmt = String(rawFormat || 'png').toLowerCase().trim();
  if (fmt === 'png') {
    const png = new PNG({ width, height });
    png.data = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength);
    const buffer = PNG.sync.write(png);
    return { buffer, mimeType: 'image/png', ext: '.png', format: 'png' };
  }
  if (fmt === 'jpg' || fmt === 'jpeg') {
    // Composite over white background for JPEG (no alpha channel)
    const flat = new Uint8Array(width * height * 4);
    for (let i = 0; i < rgba.length; i += 4) {
      const a = rgba[i + 3] / 255;
      flat[i] = Math.round(rgba[i] * a + 255 * (1 - a));
      flat[i + 1] = Math.round(rgba[i + 1] * a + 255 * (1 - a));
      flat[i + 2] = Math.round(rgba[i + 2] * a + 255 * (1 - a));
      flat[i + 3] = 255;
    }
    const q = Math.max(1, Math.min(100, Math.round(Number.isFinite(quality) ? quality : 90)));
    const encoded = jpeg.encode({ width, height, data: flat }, q);
    return { buffer: Buffer.from(encoded.data), mimeType: 'image/jpeg', ext: '.jpg', format: 'jpg' };
  }
  if (fmt === 'webp') {
    await ensureWebp();
    const q = Math.max(1, Math.min(100, Math.round(Number.isFinite(quality) ? quality : 90)));
    const ab = await encodeWebp(
      { width, height, data: new Uint8ClampedArray(rgba) },
      { quality: q }
    );
    return { buffer: Buffer.from(ab), mimeType: 'image/webp', ext: '.webp', format: 'webp' };
  }
  throw createAppError(`Unsupported raster export format "${rawFormat}". Expected png, jpeg, or webp.`, 400);
}

export function decodeGif(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 13) {
    throw createAppError('Invalid GIF: file is too short.', 400);
  }
  const header = buf.toString('ascii', 0, 6);
  if (header !== 'GIF87a' && header !== 'GIF89a') {
    throw createAppError('Invalid GIF: missing GIF87a/GIF89a header.', 400);
  }
  const width = buf.readUInt16LE(6);
  const height = buf.readUInt16LE(8);
  if (width < 1 || height < 1 || width > MAX_CANVAS_DIM || height > MAX_CANVAS_DIM) {
    throw createAppError(`Invalid GIF dimensions ${width}x${height}.`, 400);
  }

  const packed = buf[10];
  const hasGct = (packed & 0x80) !== 0;
  const gctSize = 1 << ((packed & 0x07) + 1);
  let pos = 13;
  let globalColorTable = null;
  if (hasGct) {
    const byteLen = gctSize * 3;
    if (pos + byteLen > buf.length) {
      throw createAppError('Invalid GIF: truncated global color table.', 400);
    }
    globalColorTable = buf.subarray(pos, pos + byteLen);
    pos += byteLen;
  }

  const skipSubBlocks = () => {
    while (pos < buf.length) {
      const len = buf[pos++];
      if (len === 0) break;
      pos = Math.min(buf.length, pos + len);
    }
  };

  let transparentIndex = -1;
  while (pos < buf.length) {
    const intro = buf[pos++];
    if (intro === 0x3b) {
      break; // Trailer
    }
    if (intro === 0x21) {
      if (pos >= buf.length) break;
      const label = buf[pos++];
      if (label === 0xf9 && pos < buf.length) {
        const blockSize = buf[pos++];
        if (blockSize >= 4 && pos + blockSize <= buf.length) {
          const gcePacked = buf[pos];
          const hasTransparency = (gcePacked & 0x01) !== 0;
          transparentIndex = hasTransparency ? buf[pos + 3] : -1;
          pos += blockSize;
          if (pos < buf.length && buf[pos] === 0) pos++;
        } else {
          pos += Math.min(blockSize, buf.length - pos);
          skipSubBlocks();
        }
      } else {
        skipSubBlocks();
      }
      continue;
    }

    if (intro === 0x2c) {
      if (pos + 9 > buf.length) {
        throw createAppError('Invalid GIF: truncated image descriptor.', 400);
      }
      const left = buf.readUInt16LE(pos);
      const top = buf.readUInt16LE(pos + 2);
      const frameW = buf.readUInt16LE(pos + 4);
      const frameH = buf.readUInt16LE(pos + 6);
      const imgPacked = buf[pos + 8];
      pos += 9;

      const hasLct = (imgPacked & 0x80) !== 0;
      const interlaced = (imgPacked & 0x40) !== 0;
      const lctSize = 1 << ((imgPacked & 0x07) + 1);
      let colorTable = globalColorTable;
      if (hasLct) {
        const byteLen = lctSize * 3;
        if (pos + byteLen > buf.length) {
          throw createAppError('Invalid GIF: truncated local color table.', 400);
        }
        colorTable = buf.subarray(pos, pos + byteLen);
        pos += byteLen;
      }
      if (!colorTable) {
        throw createAppError('Invalid GIF: missing color table for image frame.', 400);
      }
      if (pos >= buf.length) {
        throw createAppError('Invalid GIF: missing LZW minimum code size.', 400);
      }
      const minCodeSize = buf[pos++];
      if (minCodeSize < 2 || minCodeSize > 11) {
        throw createAppError(`Invalid GIF: unsupported LZW minimum code size ${minCodeSize}.`, 400);
      }

      // Concatenate LZW sub-blocks
      const lzwChunks = [];
      let totalLzw = 0;
      while (pos < buf.length) {
        const blockLen = buf[pos++];
        if (blockLen === 0) break;
        const end = Math.min(buf.length, pos + blockLen);
        lzwChunks.push(buf.subarray(pos, end));
        totalLzw += end - pos;
        pos = end;
      }
      const lzwData = Buffer.concat(lzwChunks, totalLzw);

      // LZW decompress
      const clearCode = 1 << minCodeSize;
      const eoiCode = clearCode + 1;
      const pixelCount = frameW * frameH;
      const indices = new Uint8Array(pixelCount);
      let outPos = 0;

      const prefix = new Int32Array(4096);
      const suffix = new Uint8Array(4096);
      const stack = new Uint8Array(4096);

      let codeSize = minCodeSize + 1;
      let nextCode = eoiCode + 1;
      let codeMask = (1 << codeSize) - 1;
      let oldCode = -1;
      let firstChar = 0;
      let bitBuf = 0;
      let bitCount = 0;
      let bytePos = 0;

      const readCode = () => {
        while (bitCount < codeSize && bytePos < lzwData.length) {
          bitBuf |= lzwData[bytePos++] << bitCount;
          bitCount += 8;
        }
        if (bitCount < codeSize) return -1;
        const code = bitBuf & codeMask;
        bitBuf >>= codeSize;
        bitCount -= codeSize;
        return code;
      };

      while (outPos < pixelCount) {
        const code = readCode();
        if (code < 0 || code === eoiCode) break;
        if (code === clearCode) {
          codeSize = minCodeSize + 1;
          nextCode = eoiCode + 1;
          codeMask = (1 << codeSize) - 1;
          oldCode = -1;
          continue;
        }
        if (oldCode === -1) {
          if (code < clearCode) {
            indices[outPos++] = code;
            firstChar = code;
            oldCode = code;
          }
          continue;
        }

        let inCode = code;
        let stackPos = 0;
        if (code >= nextCode) {
          if (code > nextCode) break;
          stack[stackPos++] = firstChar;
          inCode = oldCode;
        }
        while (inCode >= clearCode && stackPos < 4096) {
          stack[stackPos++] = suffix[inCode];
          inCode = prefix[inCode];
        }
        firstChar = inCode & 0xff;
        if (stackPos < 4096) {
          stack[stackPos++] = firstChar;
        }
        while (stackPos > 0 && outPos < pixelCount) {
          indices[outPos++] = stack[--stackPos];
        }

        if (nextCode < 4096) {
          prefix[nextCode] = oldCode;
          suffix[nextCode] = firstChar;
          nextCode++;
          if (nextCode > codeMask && codeSize < 12) {
            codeSize++;
            codeMask = (1 << codeSize) - 1;
          }
        }
        oldCode = code;
      }

      // Render first frame onto full logical canvas RGBA
      const rgba = createSolidRgba(width, height, 0, 0, 0, 0);
      const passes = interlaced
        ? [
            [0, 8],
            [4, 8],
            [2, 4],
            [1, 2],
          ]
        : [[0, 1]];

      let srcRow = 0;
      for (const [startY, stepY] of passes) {
        for (let fy = startY; fy < frameH; fy += stepY) {
          const ty = top + fy;
          if (ty >= 0 && ty < height) {
            for (let fx = 0; fx < frameW; fx++) {
              const tx = left + fx;
              if (tx < 0 || tx >= width) continue;
              const ci = indices[srcRow * frameW + fx];
              if (ci === transparentIndex) continue;
              const cOff = ci * 3;
              if (cOff + 2 >= colorTable.length) continue;
              const dOff = (ty * width + tx) * 4;
              rgba[dOff] = colorTable[cOff];
              rgba[dOff + 1] = colorTable[cOff + 1];
              rgba[dOff + 2] = colorTable[cOff + 2];
              rgba[dOff + 3] = 255;
            }
          }
          srcRow++;
        }
      }

      return {
        rgba,
        width,
        height,
        mimeType: 'image/gif',
        format: 'gif',
      };
    }
  }

  throw createAppError('Invalid GIF: no image frame found.', 400);
}

export function detectBufferFormat(buf, hintExt = '') {
  if (!Buffer.isBuffer(buf) || buf.length < 4) {
    throw createAppError('Invalid or empty image buffer.', 400);
  }
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return 'png';
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    return 'jpg';
  }
  if (
    buf.length >= 12 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'webp';
  }
  if (buf.length >= 6) {
    const gifSig = buf.toString('ascii', 0, 6);
    if (gifSig === 'GIF87a' || gifSig === 'GIF89a') {
      return 'gif';
    }
  }
  if (buf.toString('ascii', 0, 4) === '8BPS') {
    return 'psd';
  }
  const head = buf.subarray(0, 256).toString('utf-8').trim();
  if (hintExt === '.svg' || head.startsWith('<svg') || head.startsWith('<?xml')) {
    return 'svg';
  }
  throw createAppError('Unsupported image format. Supported formats: PNG, JPEG, WebP, GIF, PSD, SVG.', 400);
}

export async function decodeImage(buf, hintExt = '', targetSize = null) {
  const fmt = detectBufferFormat(buf, hintExt);
  if (fmt === 'png') {
    const decoded = PNG.sync.read(buf);
    return {
      rgba: new Uint8ClampedArray(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength),
      width: decoded.width,
      height: decoded.height,
      mimeType: 'image/png',
      format: 'png',
    };
  }
  if (fmt === 'jpg') {
    const decoded = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true });
    return {
      rgba: new Uint8ClampedArray(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength),
      width: decoded.width,
      height: decoded.height,
      mimeType: 'image/jpeg',
      format: 'jpg',
    };
  }
  if (fmt === 'webp') {
    await ensureWebp();
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const decoded = await decodeWebp(ab);
    return {
      rgba: new Uint8ClampedArray(decoded.data),
      width: decoded.width,
      height: decoded.height,
      mimeType: 'image/webp',
      format: 'webp',
    };
  }
  if (fmt === 'gif') {
    return decodeGif(buf);
  }
  if (fmt === 'svg') {
    const w = targetSize?.width || 800;
    const h = targetSize?.height || 600;
    const rendered = await rasterizeSvg(buf.toString('utf-8'), w, h);
    return {
      ...rendered,
      mimeType: 'image/svg+xml',
      format: 'svg',
    };
  }
  throw createAppError(`Cannot decode "${fmt}" as a single raster image.`, 400);
}
