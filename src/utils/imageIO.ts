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

import type { CanvasEngine } from '../engine/CanvasEngine.ts';
import type { SelectionRect } from '../engine/tools/SelectionTool.ts';
import { serializePsd } from './psd.ts';

export const PLAIN_TEXT_ENVELOPE_FORBIDDEN_RE = /^###|\*\*|```|`/m;

export type AgentEnvelopeIntent = 'attach' | 'send';

export interface FormatArtworkEnvelopeOptions {
  filePath: string;
  resourceUri?: string;
  workspace?: string | null;
  comment?: string;
  width?: number;
  height?: number;
  isSelection?: boolean;
  intent?: AgentEnvelopeIntent;
  worktree?: { kind: 'primary' | 'linked'; repo: string; branch: string } | null;
}

export function formatToMimeType(format: 'psd' | 'png' | 'jpg' | 'webp'): string {
  switch (format) {
    case 'psd':
      return 'image/vnd.adobe.photoshop';
    case 'jpg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    case 'png':
    default:
      return 'image/png';
  }
}

export function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType = 'image/png',
  quality = 0.95
): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error(`Failed to encode canvas as ${mimeType}.`));
          return;
        }
        resolve(blob);
      },
      mimeType,
      quality
    );
  });
}

export function getSelectionCompositeCanvas(
  engine: CanvasEngine,
  rect: SelectionRect
): { canvas: HTMLCanvasElement; width: number; height: number } {
  const sx = Math.max(0, Math.min(engine.width - 1, Math.round(rect.x)));
  const sy = Math.max(0, Math.min(engine.height - 1, Math.round(rect.y)));
  const sw = Math.max(1, Math.min(engine.width - sx, Math.round(rect.width)));
  const sh = Math.max(1, Math.min(engine.height - sy, Math.round(rect.height)));

  const comp = engine.getCompositeCanvas();
  const cropped = document.createElement('canvas');
  cropped.width = sw;
  cropped.height = sh;
  const ctx = cropped.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to create 2D context for cropped selection.');
  }
  ctx.drawImage(comp, sx, sy, sw, sh, 0, 0, sw, sh);
  return { canvas: cropped, width: sw, height: sh };
}

export async function encodeArtworkBytes(
  engine: CanvasEngine,
  format: 'psd' | 'png' | 'jpg' | 'webp'
): Promise<{ blob: Blob; mimeType: string }> {
  const mimeType = formatToMimeType(format);
  if (format === 'psd') {
    const buffer = serializePsd(engine);
    return {
      blob: new Blob([buffer], { type: mimeType }),
      mimeType,
    };
  }
  const comp = engine.getCompositeCanvas();
  const blob = await canvasToBlob(comp, mimeType, 0.95);
  return { blob, mimeType };
}

export function decodeImageElement(
  src: string,
  errorMessage: string
): Promise<HTMLImageElement> {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(errorMessage));
    image.src = src;
  });
}

export async function loadBlobOrFileIntoEngine(
  engine: CanvasEngine,
  source: Blob,
  displayName: string,
  options: { asNewLayer?: boolean; fitToViewport?: boolean } = {}
): Promise<{ width: number; height: number }> {
  const objectUrl = URL.createObjectURL(source);
  try {
    const img = await decodeImageElement(
      objectUrl,
      `Failed to decode image "${displayName}". The file may be corrupted or in an unsupported format.`
    );

    if (options.asNewLayer) {
      engine.addLayerWithImage(displayName, img, { atTop: false });
    } else {
      engine.resizeDocument(img.naturalWidth, img.naturalHeight);
      engine.initDefaultDocument();
      const active = engine.getActiveLayer();
      if (active) {
        active.ctx.drawImage(img, 0, 0);
        active.markDirty();
        engine.history.clear();
        engine.commitHistory();
        engine.render();
      }
      if (options.fitToViewport) {
        engine.fitToViewport();
      }
    }

    return { width: img.naturalWidth, height: img.naturalHeight };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function makeStagedCanvasFilename(activeDocumentName?: string | null, now = new Date()): string {
  const rawBase = activeDocumentName
    ? activeDocumentName.replace(/\.(psd|png|jpe?g|webp|svg|gif)$/i, '').trim()
    : '';
  const safeBase = rawBase.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  if (safeBase) {
    return `${safeBase}.png`;
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `sketch-${stamp}.png`;
}

export function assertPlainTextEnvelope(envelope: string): void {
  if (PLAIN_TEXT_ENVELOPE_FORBIDDEN_RE.test(envelope)) {
    throw new Error(
      `Agent wire envelope contains disallowed raw Markdown syntax: ${envelope}`
    );
  }
}

/**
 * Emit the canonical plain-text Antigravity Studio UI agent wire envelope.
 *
 * Follows one canonical pointer per staged binary (`File: <absStagedPath>`,
 * falling back to `Resource:` only when no local file path is available) and
 * distinct formats by intent so Attach (`ui/update-model-context`) and Send
 * (`ui/message`) never share identical text payloads:
 *
 * Send (`intent: 'send'`, default):
 *   [Paint Studio · Request]
 *   <User note verbatim, omitted if empty>
 *
 *   File: <absStagedPath>
 *   Workspace: <activeFolder>         # omitted when no project folder is open
 *   Worktree: <branch> (linked)       # omitted on primary checkout
 *   Target: Canvas <W>x<H> PNG (flattened visible layers)
 *
 * Attach (`intent: 'attach'`):
 *   [Paint Studio · Context]
 *   File: <absStagedPath>
 *   Workspace: <activeFolder>         # omitted when no project folder is open
 *   Worktree: <branch> (linked)       # omitted on primary checkout
 *   Target: Canvas <W>x<H> PNG (flattened visible layers)
 *   Context: <User note or passive reference summary>
 */
export function formatAgentArtworkMessage(
  filenameOrOptions: string | FormatArtworkEnvelopeOptions,
  artifactPath?: string,
  comment?: string,
  resourceUri?: string,
  dims?: { width?: number; height?: number; isSelection?: boolean }
): string {
  const opts: FormatArtworkEnvelopeOptions =
    typeof filenameOrOptions === 'string'
      ? {
          filePath: artifactPath || '',
          comment,
          resourceUri,
          width: dims?.width,
          height: dims?.height,
          isSelection: dims?.isSelection,
        }
      : filenameOrOptions;

  const intent: AgentEnvelopeIntent = opts.intent === 'attach' ? 'attach' : 'send';
  const trimmedNote = opts.comment?.trim();
  const targetPrefix = opts.isSelection ? 'Selection' : 'Canvas';
  const scopeLabel = opts.isSelection ? 'cropped marquee' : 'flattened visible layers';

  const trimmedFile = opts.filePath?.trim();
  const trimmedUri = opts.resourceUri?.trim();
  const trimmedWorkspace = opts.workspace?.trim();
  const refLines: string[] = [];
  // One canonical pointer per item: never mix File: and Resource: for the same staged binary
  if (trimmedFile) {
    refLines.push(`File: ${trimmedFile}`);
  } else if (trimmedUri) {
    refLines.push(`Resource: ${trimmedUri}`);
  }
  if (trimmedWorkspace) {
    refLines.push(`Workspace: ${trimmedWorkspace}`);
  }
  if (opts.worktree?.kind === 'linked' && opts.worktree.branch.trim()) {
    refLines.push(`Worktree: ${opts.worktree.branch.trim()} (linked)`);
  }
  if (
    typeof opts.width === 'number' &&
    typeof opts.height === 'number' &&
    Number.isFinite(opts.width) &&
    Number.isFinite(opts.height) &&
    opts.width > 0 &&
    opts.height > 0
  ) {
    refLines.push(
      `Target: ${targetPrefix} ${Math.round(opts.width)}x${Math.round(opts.height)} PNG (${scopeLabel})`
    );
  } else {
    refLines.push(`Target: ${targetPrefix} PNG (${scopeLabel})`);
  }

  if (intent === 'attach') {
    const defaultContext = opts.isSelection
      ? 'Active Paint Studio selection attached for reference.'
      : 'Active Paint Studio canvas attached for reference.';
    refLines.push(`Context: ${trimmedNote || defaultContext}`);
    return `[Paint Studio · Context]\n${refLines.join('\n')}`;
  }

  const headerLines = ['[Paint Studio · Request]'];
  if (trimmedNote) {
    headerLines.push(trimmedNote);
  }
  return `${headerLines.join('\n')}\n\n${refLines.join('\n')}`;
}

export function makeLayerStagedFilename(
  activeDocumentName: string | null | undefined,
  layerName: string,
  index: number
): string {
  const rawDoc = activeDocumentName
    ? activeDocumentName.replace(/\.(psd|png|jpe?g|webp|svg|gif)$/i, '').trim()
    : 'sketch';
  const safeDoc = rawDoc.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'sketch';
  const safeLayer =
    layerName
      .trim()
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24) || `layer-${index + 1}`;
  return `${safeDoc}-${safeLayer}.png`;
}

export interface StagedLayerRef {
  layerName: string;
  filePath: string;
  resourceUri?: string;
  width: number;
  height: number;
}

export function formatAgentMultiLayerMessage(options: {
  layers: StagedLayerRef[];
  workspace?: string | null;
  comment?: string;
  intent?: AgentEnvelopeIntent;
  worktree?: { kind: 'primary' | 'linked'; repo: string; branch: string } | null;
}): string {
  const intent: AgentEnvelopeIntent = options.intent === 'attach' ? 'attach' : 'send';
  const count = options.layers.length;
  const trimmedNote = options.comment?.trim();
  const trimmedWorkspace = options.workspace?.trim() || '';
  const linkedBranch =
    options.worktree?.kind === 'linked' && options.worktree.branch.trim()
      ? options.worktree.branch.trim()
      : '';

  const refLines: string[] = [];
  for (let i = 0; i < options.layers.length; i++) {
    const item = options.layers[i];
    const trimmedFile = item.filePath?.trim();
    const trimmedUri = item.resourceUri?.trim();
    // One canonical pointer per item: never mix File: and Resource:
    if (trimmedFile) {
      refLines.push(`File: ${trimmedFile}`);
    } else if (trimmedUri) {
      refLines.push(`Resource: ${trimmedUri}`);
    }
    if (i === 0 && trimmedWorkspace) {
      refLines.push(`Workspace: ${trimmedWorkspace}`);
    }
    if (i === 0 && linkedBranch) {
      refLines.push(`Worktree: ${linkedBranch} (linked)`);
    }
    refLines.push(
      `Target: Layer "${item.layerName}" (${Math.round(item.width)}x${Math.round(item.height)} PNG)`
    );
  }
  if (options.layers.length === 0) {
    if (trimmedWorkspace) {
      refLines.push(`Workspace: ${trimmedWorkspace}`);
    }
    if (linkedBranch) {
      refLines.push(`Worktree: ${linkedBranch} (linked)`);
    }
  }

  if (intent === 'attach') {
    const layerSummary = `${count} layer${count === 1 ? '' : 's'}`;
    refLines.push(
      `Context: ${trimmedNote || `Selected Paint Studio layers (${layerSummary}) attached for reference.`}`
    );
    return `[Paint Studio · Context]\n${refLines.join('\n')}`;
  }

  const headerLines = ['[Paint Studio · Request]'];
  if (trimmedNote) {
    headerLines.push(trimmedNote);
  }
  return `${headerLines.join('\n')}\n\n${refLines.join('\n')}`;
}
