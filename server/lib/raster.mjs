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

export function scanlineFloodFillRgba(rgba, width, height, startX, startY, fillColor, tolerance = 24) {
  const sx = Math.floor(startX);
  const sy = Math.floor(startY);
  if (sx < 0 || sy < 0 || sx >= width || sy >= height) return false;

  const [fr, fg, fb, fa] = parseCssColor(fillColor);
  const startIdx = (sy * width + sx) * 4;
  const tr = rgba[startIdx];
  const tg = rgba[startIdx + 1];
  const tb = rgba[startIdx + 2];
  const ta = rgba[startIdx + 3];

  if (tr === fr && tg === fg && tb === fb && ta === fa) {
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
      rgba[idx] = fr;
      rgba[idx + 1] = fg;
      rgba[idx + 2] = fb;
      rgba[idx + 3] = fa;
      changed = true;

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
        typeof op.tolerance === 'number' ? op.tolerance : 24
      );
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
  if (buf.toString('ascii', 0, 4) === '8BPS') {
    return 'psd';
  }
  const head = buf.subarray(0, 256).toString('utf-8').trim();
  if (hintExt === '.svg' || head.startsWith('<svg') || head.startsWith('<?xml')) {
    return 'svg';
  }
  throw createAppError('Unsupported image format. Supported formats: PNG, JPEG, WebP, PSD, SVG.', 400);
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
