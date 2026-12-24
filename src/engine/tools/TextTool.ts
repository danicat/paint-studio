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

import { syncHostThemeAttribute } from '@danicat/mcp-app-kit-ui/theme';
import { BaseTool, type Point } from './BaseTool.ts';
import type { CanvasEngine } from '../CanvasEngine.ts';
import { ICONS } from '../../ui/icons.ts';

const TEXT_TOOL_SHADOW_CSS = `
:host {
  position: absolute;
  z-index: 40;
  display: block;
}
.ps-floating-text-box {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 6px;
  border-radius: 7px;
  background-color: var(--ui-surface-highest, var(--ui-surface, #ffffff));
  border: 2px solid var(--ui-accent, #4f46e5);
  box-shadow: var(--ui-shadow-md, 0 4px 12px rgba(0, 0, 0, 0.24));
  font-family: var(--ui-font-sans, system-ui, -apple-system, sans-serif);
}
.ps-floating-text-input {
  border: none;
  outline: none;
  background: transparent;
  color: var(--ui-text-primary, var(--ui-text, #0f172a));
  font-family: inherit;
  font-size: 13px;
  width: 160px;
}
.ps-floating-text-input::placeholder {
  color: var(--ui-text-muted, #64748b);
}
.ps-floating-text-commit {
  padding: 3px 8px;
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  border-radius: 5px;
  background-color: var(--ui-accent, #4f46e5);
  color: var(--ui-on-accent, var(--ui-accent-fg, #ffffff));
  border: none;
  cursor: pointer;
  line-height: 1.3;
}
.ps-floating-text-commit:hover {
  background-color: var(--ui-accent-hover, var(--ui-accent, #4338ca));
}
.ps-floating-text-commit:focus-visible,
.ps-floating-text-cancel:focus-visible {
  outline: 2px solid var(--ui-accent, #4f46e5);
  outline-offset: 1px;
}
.ps-floating-text-cancel {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 2px 5px;
  border-radius: 5px;
  background-color: transparent;
  color: var(--ui-text-secondary, #475569);
  border: none;
  cursor: pointer;
}
.ps-floating-text-cancel:hover {
  color: var(--ui-text-primary, #0f172a);
}
`;

export class TextTool extends BaseTool {
  public fontSize = 24;
  public fontFamily = 'system-ui, -apple-system, sans-serif';
  public isEditing = false;
  private hostElement: HTMLDivElement | null = null;
  private detachThemeSync: (() => void) | null = null;
  private inputElement: HTMLInputElement | null = null;
  private textPt: Point | null = null;
  private focusTimerId: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    super('text', 'Text Tool', 'text');
  }

  onPointerDown(engine: CanvasEngine, pt: Point): void {
    // If an input box is already active at another location, commit existing text first
    if (this.isEditing) {
      this.commitText(engine);
    }

    const layer = this.getWritableActiveLayer(engine);
    if (!layer) return;

    this.createInput(engine, pt);
  }

  onPointerMove(): void {}
  onPointerUp(): void {}

  private createInput(engine: CanvasEngine, pt: Point): void {
    this.removeInputDOM();

    this.isEditing = true;
    this.textPt = { x: pt.x, y: pt.y };

    const overlayRect = engine.overlayCanvas.getBoundingClientRect();
    const containerRect = engine.container.getBoundingClientRect();

    const screenX = overlayRect.left + pt.x * engine.zoom;
    const screenY = overlayRect.top + pt.y * engine.zoom;

    let relX = screenX - containerRect.left;
    let relY = screenY - containerRect.top;

    if (containerRect.width > 250) {
      relX = Math.max(8, Math.min(relX, containerRect.width - 240));
    }
    if (containerRect.height > 50) {
      relY = Math.max(8, Math.min(relY, containerRect.height - 40));
    }

    const host = document.createElement('div');
    host.id = 'engine-floating-text-host';
    host.className = 'ps-text-overlay-host';
    host.style.position = 'absolute';
    host.style.left = `${relX}px`;
    host.style.top = `${relY}px`;
    host.style.zIndex = '1000';

    let mountRoot: HTMLElement | ShadowRoot = host;
    if (typeof host.attachShadow === 'function') {
      const shadow = host.attachShadow({ mode: 'open' });
      const styleEl = document.createElement('style');
      styleEl.textContent = TEXT_TOOL_SHADOW_CSS;
      shadow.appendChild(styleEl);
      mountRoot = shadow;
    }
    this.detachThemeSync = syncHostThemeAttribute(host, document);

    const box = document.createElement('div');
    box.id = 'engine-floating-text-box';
    box.className = 'ps-floating-text-box';

    const input = document.createElement('input');
    input.id = 'engine-text-input';
    input.type = 'text';
    input.className = 'ps-floating-text-input';
    input.placeholder = 'Type text, press Enter';
    input.setAttribute('aria-label', 'Canvas text');

    const commitBtn = document.createElement('button');
    commitBtn.id = 'engine-text-commit-btn';
    commitBtn.type = 'button';
    commitBtn.className = 'ps-floating-text-commit';
    commitBtn.textContent = 'Add';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'ps-floating-text-cancel';
    cancelBtn.setAttribute('aria-label', 'Cancel text');
    cancelBtn.innerHTML = ICONS.close;

    box.appendChild(input);
    box.appendChild(commitBtn);
    box.appendChild(cancelBtn);
    mountRoot.appendChild(box);
    engine.container.appendChild(host);

    this.hostElement = host;
    this.inputElement = input;
    input.focus({ preventScroll: true });

    if (this.focusTimerId !== null) {
      clearTimeout(this.focusTimerId);
    }
    this.focusTimerId = setTimeout(() => {
      this.focusTimerId = null;
      if (this.isEditing && this.inputElement) {
        this.inputElement.focus({ preventScroll: true });
      }
    }, 10);

    commitBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.commitText(engine);
    });

    cancelBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.cancelText();
    });

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.commitText(engine);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.cancelText();
      }
    });

    box.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
    });
    box.addEventListener('mousedown', (e) => {
      e.stopPropagation();
    });
  }

  public commitText(engine: CanvasEngine): void {
    if (!this.isEditing) return;

    const text = this.inputElement ? this.inputElement.value.trim() : '';
    const pt = this.textPt;

    this.removeInputDOM();

    if (!text || !pt) return;

    const layer = this.getWritableActiveLayer(engine);
    if (!layer) return;

    const ctx = layer.ctx;
    ctx.save();
    ctx.globalAlpha = Math.min(1.0, Math.max(0.01, engine.brushOpacity));
    ctx.fillStyle = engine.primaryColor;
    ctx.font = `${Math.max(8, this.fontSize)}px ${this.fontFamily}`;
    ctx.textBaseline = 'top';
    ctx.fillText(text, pt.x, pt.y);
    ctx.restore();
    layer.markDirty();

    engine.render();
    engine.commitHistory();
  }

  public cancelText(): void {
    this.removeInputDOM();
  }

  private removeInputDOM(): void {
    if (this.focusTimerId !== null) {
      clearTimeout(this.focusTimerId);
      this.focusTimerId = null;
    }
    if (this.detachThemeSync) {
      this.detachThemeSync();
      this.detachThemeSync = null;
    }
    this.isEditing = false;
    this.textPt = null;
    if (this.hostElement) {
      this.hostElement.remove();
      this.hostElement = null;
    }
    document.getElementById('engine-floating-text-host')?.remove();
    document.getElementById('engine-floating-text-box')?.remove();
    this.inputElement = null;
  }

  deactivate(engine: CanvasEngine): void {
    if (this.isEditing) {
      this.commitText(engine);
    } else {
      this.removeInputDOM();
    }
  }
}
