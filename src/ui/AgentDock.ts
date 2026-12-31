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
import type { CanvasEngine } from '../engine/CanvasEngine.ts';
import type { SelectionRect } from '../engine/tools/SelectionTool.ts';
import {
  attachToModelContext,
  clearModelContext,
  formatErrorMessage,
  getActiveWorkspace,
  getActiveWorktree,
  getHostCapabilities,
  sendChatMessage,
  stageBinary,
  type ChatAttachmentItem,
  type WorktreeInfo,
} from '../utils/api.ts';
import {
  canvasToBlob,
  formatAgentArtworkMessage,
  formatAgentMultiLayerMessage,
  getSelectionCompositeCanvas,
  makeLayerStagedFilename,
  makeStagedCanvasFilename,
  type StagedLayerRef,
} from '../utils/imageIO.ts';
import { ICONS } from './icons.ts';
import { isImeComposing } from './Modal.ts';
import { NotificationManager } from './Notification.ts';
import { announceStudioStatus } from './a11y.ts';

export type AgentDockTarget = 'canvas' | 'selection' | 'layers';

export interface AgentDockDeps {
  getCapabilities?: () => ReturnType<typeof getHostCapabilities>;
  stagePng?: typeof stageBinary;
  sendMessage?: typeof sendChatMessage;
  attachContext?: typeof attachToModelContext;
  clearContext?: typeof clearModelContext;
  getDocumentName?: () => string | null;
  getWorkspace?: () => string;
  getWorktree?: () => WorktreeInfo | null;
}

/**
 * Zone 4: Unified Bottom Agent Dock (Host AI handoff).
 *
 * Strict handoff rules:
 * - Supports full Canvas PNG, cropped Selection PNG, or multi-layer PNG batch via `[Layers]` pill.
 * - Attach (`updateModelContext`) queues passive context + shows Attached Banner.
 * - Clear calls `updateModelContext({ content: [] })` and hides the banner.
 * - Send (`sendMessage`) fires an immediate Host AI turn and NEVER calls
 *   `updateModelContext`, preserving any previously attached pills.
 */
const DOCK_POPOVER_SHADOW_CSS = `
:host {
  position: absolute;
  bottom: calc(100% + 6px);
  left: 10px;
  z-index: 60;
  width: min(296px, calc(100% - 20px));
  display: block;
}
:host([hidden]) {
  display: none !important;
}
.dock-layers-popover {
  max-height: 240px;
  display: flex;
  flex-direction: column;
  border-radius: 10px;
  border: 1px solid var(--ui-outline, #cbd5e1);
  background-color: var(--ui-surface-highest, var(--ui-card-bg, #ffffff));
  color: var(--ui-text-primary, var(--ui-text, #0f172a));
  box-shadow: var(--ui-shadow-lg, 0 8px 24px rgba(0, 0, 0, 0.28));
  overflow: hidden;
  font-family: var(--ui-font-sans, system-ui, -apple-system, sans-serif);
}
.dock-layers-popover[hidden] {
  display: none !important;
}
.dock-layers-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 7px 10px;
  border-bottom: 1px solid var(--ui-outline-subtle, #e2e8f0);
  background-color: var(--ui-surface, #f4f6f9);
}
.dock-layers-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--ui-text-secondary, #475569);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dock-layers-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 24px;
  padding: 0 7px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--ui-text-secondary, #475569);
  font-family: inherit;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}
.btn:hover {
  background-color: var(--ui-surface-high, #e6eaf0);
  color: var(--ui-text-primary, #0f172a);
}
.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 4px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--ui-icon-fg, var(--ui-text-secondary, #475569));
  cursor: pointer;
}
.icon-btn:hover {
  background-color: var(--ui-surface-high, #e6eaf0);
  color: var(--ui-text-primary, #0f172a);
}
.btn:focus-visible,
.icon-btn:focus-visible,
.dock-layer-checkbox:focus-visible {
  outline: 2px solid var(--ui-accent, #4f46e5);
  outline-offset: 1px;
}
.dock-layers-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px;
  overflow-y: auto;
  min-height: 0;
}
.dock-layer-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 6px;
  border-radius: 6px;
  cursor: pointer;
  font-size: 12px;
  color: var(--ui-text-primary, var(--ui-text, #0f172a));
}
.dock-layer-row:hover {
  background-color: var(--ui-surface, #f4f6f9);
}
.dock-layer-checkbox {
  margin: 0;
  flex-shrink: 0;
  cursor: pointer;
  accent-color: var(--ui-accent, #4f46e5);
}
.dock-layer-thumb {
  width: 24px;
  height: 18px;
  border-radius: 3px;
  border: 1px solid var(--ui-outline-subtle, #e2e8f0);
  background-color: #ffffff;
  background-image:
    linear-gradient(45deg, #d4d8df 25%, transparent 25%),
    linear-gradient(-45deg, #d4d8df 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, #d4d8df 75%),
    linear-gradient(-45deg, transparent 75%, #d4d8df 75%);
  background-size: 8px 8px;
  background-position: 0 0, 0 4px, 4px -4px, -4px 0;
  flex-shrink: 0;
}
.dock-layer-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dock-layer-hidden-badge {
  font-size: 10px;
  font-weight: 600;
  color: var(--ui-text-secondary, #475569);
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--ui-surface-subtle, #ebeef3);
  border: 1px solid var(--ui-outline-subtle, #e2e8f0);
  flex-shrink: 0;
}
`;

export class AgentDock {
  private engine: CanvasEngine;
  private container: HTMLElement;
  private deps: AgentDockDeps;

  private activeTarget: AgentDockTarget = 'canvas';
  private activeSelection: SelectionRect | null = null;
  private selectedLayerIds = new Set<string>();
  private layersPopoverOpen = false;
  private attachedLabel: string | null = null;
  private isSubmitting = false;

  private attachedBannerEl: HTMLElement | null = null;
  private attachedLabelEl: HTMLElement | null = null;
  private trayEl: HTMLElement | null = null;
  private layersPopoverHostEl: HTMLElement | null = null;
  private layersPopoverEl: HTMLElement | null = null;
  private inputEl: HTMLTextAreaElement | null = null;
  private attachBtn: HTMLButtonElement | null = null;
  private sendBtn: HTMLButtonElement | null = null;
  private thumbCanvas: HTMLCanvasElement | null = null;

  constructor(engine: CanvasEngine, container: HTMLElement, deps: AgentDockDeps = {}) {
    this.engine = engine;
    this.container = container;
    this.deps = deps;

    this.render();
    this.bindEvents();
    this.syncCapabilities();
    this.refreshChips();
  }

  private render(): void {
    this.container.innerHTML = `
      <div id="dock-layers-popover-host" class="ps-dock-popover-host" hidden></div>

      <div id="dock-attached-banner" class="attached-banner" hidden>
        <div class="attached-banner-info">
          <span class="attached-banner-icon">${ICONS.attach}</span>
          <span id="dock-attached-label" class="attached-banner-label">Attached to next chat message</span>
        </div>
        <button type="button" id="dock-clear-attached-btn" class="btn btn-xs btn-outline">Clear</button>
      </div>

      <div id="dock-context-tray" class="dock-context-tray" role="toolbar" aria-label="Staged agent context"></div>

      <div class="dock-composer-row">
        <label for="agent-dock-input" class="visually-hidden">Note for Host AI</label>
        <textarea
          id="agent-dock-input"
          class="dock-textarea"
          rows="1"
          placeholder="Add a note for the agent... (⌘↵ sends)"
        ></textarea>
        <button
          type="button"
          id="dock-attach-btn"
          class="btn-dock-attach"
          aria-label="Attach to next chat message (⇧⌘↵)"
          data-kit-tooltip="Attach to next turn"
          data-kit-tooltip-kbd="⇧⌘↵"
          data-kit-tooltip-placement="top"
        >
          ${ICONS.attach}
          <span>Attach</span>
        </button>
        <button
          type="button"
          id="dock-send-btn"
          class="btn-dock-send"
          aria-label="Send to Host AI (⌘↵)"
          data-kit-tooltip="Send to Host AI"
          data-kit-tooltip-kbd="⌘↵"
          data-kit-tooltip-placement="top"
        >
          <span>Send</span>
          ${ICONS.sendUp}
        </button>
      </div>
    `;

    this.layersPopoverHostEl = this.container.querySelector('#dock-layers-popover-host');
    if (this.layersPopoverHostEl) {
      let mountRoot: HTMLElement | ShadowRoot = this.layersPopoverHostEl;
      if (typeof this.layersPopoverHostEl.attachShadow === 'function') {
        const shadow = this.layersPopoverHostEl.attachShadow({ mode: 'open' });
        const styleEl = document.createElement('style');
        styleEl.textContent = DOCK_POPOVER_SHADOW_CSS;
        shadow.appendChild(styleEl);
        mountRoot = shadow;
        syncHostThemeAttribute(this.layersPopoverHostEl, document);
      }
      const popover = document.createElement('div');
      popover.id = 'dock-layers-popover';
      popover.className = 'dock-layers-popover';
      popover.setAttribute('role', 'dialog');
      popover.setAttribute('aria-label', 'Select layers to send');
      popover.hidden = true;
      mountRoot.appendChild(popover);
      this.layersPopoverEl = popover;
    } else {
      this.layersPopoverEl = null;
    }
    this.attachedBannerEl = this.container.querySelector('#dock-attached-banner');
    this.attachedLabelEl = this.container.querySelector('#dock-attached-label');
    this.trayEl = this.container.querySelector('#dock-context-tray');
    this.inputEl = this.container.querySelector('#agent-dock-input');
    this.attachBtn = this.container.querySelector('#dock-attach-btn');
    this.sendBtn = this.container.querySelector('#dock-send-btn');
  }

  private bindEvents(): void {
    this.container.querySelector('#dock-clear-attached-btn')?.addEventListener('click', () => {
      void this.handleClearAttached();
    });

    this.attachBtn?.addEventListener('click', () => {
      void this.handleAction('attach');
    });

    this.sendBtn?.addEventListener('click', () => {
      void this.handleAction('send');
    });

    this.inputEl?.addEventListener('keydown', (e: KeyboardEvent) => {
      const isMod = (e.metaKey || e.ctrlKey) && !e.altKey;
      if (isMod && e.key === 'Enter') {
        e.preventDefault();
        if (isImeComposing(e)) return;
        const caps = (this.deps.getCapabilities ?? getHostCapabilities)();
        if (e.shiftKey && caps?.updateModelContext) {
          void this.handleAction('attach');
        } else if (caps?.message) {
          void this.handleAction('send');
        } else if (caps?.updateModelContext) {
          void this.handleAction('attach');
        }
      }
    });

    // Light-dismiss layers popover on outside click or Escape (Shadow-DOM composedPath safe)
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('pointerdown', (e) => {
        if (!this.layersPopoverOpen) return;
        const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
        const target = e.target as Node | null;
        if (
          this.layersPopoverHostEl &&
          (path.includes(this.layersPopoverHostEl) ||
            (target && this.layersPopoverHostEl.contains(target)))
        ) {
          return;
        }
        if (this.layersPopoverEl && (path.includes(this.layersPopoverEl) || (target && this.layersPopoverEl.contains(target)))) {
          return;
        }
        const layersChip = this.trayEl?.querySelector('#dock-chip-layers');
        if (layersChip && (path.includes(layersChip) || (target && layersChip.contains(target)))) {
          return;
        }
        this.closeLayersPopover();
      });
    }

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key === 'Escape' && this.layersPopoverOpen) {
          e.preventDefault();
          e.stopPropagation();
          this.closeLayersPopover();
        }
      });
    }

    this.engine.addHistoryChangeListener(() => {
      this.refreshChips();
    });
    this.engine.addLayerChangeListener(() => {
      this.pruneSelectedLayers();
      this.refreshChips();
      if (this.layersPopoverOpen) {
        this.renderLayersPopover();
      }
    });
    this.engine.addSelectionChangeListener((rect) => {
      this.activeSelection = rect && rect.width >= 2 && rect.height >= 2 ? { ...rect } : null;
      if (!this.activeSelection && this.activeTarget === 'selection') {
        this.activeTarget = this.selectedLayerIds.size > 0 ? 'layers' : 'canvas';
      }
      this.refreshChips();
    });
  }

  private pruneSelectedLayers(): void {
    const layers = Array.isArray(this.engine.layers) ? this.engine.layers : [];
    const validIds = new Set(layers.map((l) => l.id));
    for (const id of [...this.selectedLayerIds]) {
      if (!validIds.has(id)) {
        this.selectedLayerIds.delete(id);
      }
    }
    if (this.selectedLayerIds.size === 0 && this.activeTarget === 'layers') {
      this.activeTarget = 'canvas';
    }
  }

  private closeLayersPopover(): void {
    this.layersPopoverOpen = false;
    if (this.layersPopoverHostEl) {
      this.layersPopoverHostEl.hidden = true;
    }
    if (this.layersPopoverEl) {
      this.layersPopoverEl.hidden = true;
    }
    this.refreshChips();
  }

  private toggleLayersPopover(): void {
    this.layersPopoverOpen = !this.layersPopoverOpen;
    if (this.layersPopoverHostEl) {
      this.layersPopoverHostEl.hidden = !this.layersPopoverOpen;
    }
    if (this.layersPopoverEl) {
      this.layersPopoverEl.hidden = !this.layersPopoverOpen;
    }
    if (this.layersPopoverOpen) {
      this.renderLayersPopover();
    }
    this.refreshChips();
  }

  private renderLayersPopover(): void {
    if (!this.layersPopoverEl) return;
    this.pruneSelectedLayers();
    const layers = this.engine.layers;
    this.layersPopoverEl.textContent = '';

    const header = document.createElement('div');
    header.className = 'dock-layers-header';

    const title = document.createElement('span');
    title.className = 'dock-layers-title';
    title.textContent = `Send individual layers (${this.selectedLayerIds.size}/${layers.length})`;
    header.appendChild(title);

    const actions = document.createElement('div');
    actions.className = 'dock-layers-actions';

    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = 'btn btn-xs btn-ghost';
    allBtn.textContent = 'All';
    allBtn.addEventListener('click', () => {
      for (const layer of this.engine.layers) {
        this.selectedLayerIds.add(layer.id);
      }
      if (this.selectedLayerIds.size > 0) {
        this.activeTarget = 'layers';
      }
      this.renderLayersPopover();
      this.refreshChips();
    });

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'btn btn-xs btn-ghost';
    clearBtn.textContent = 'Clear';
    clearBtn.addEventListener('click', () => {
      this.selectedLayerIds.clear();
      if (this.activeTarget === 'layers') {
        this.activeTarget = 'canvas';
      }
      this.renderLayersPopover();
      this.refreshChips();
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'icon-btn';
    closeBtn.setAttribute('aria-label', 'Close layers picker');
    closeBtn.innerHTML = ICONS.close;
    closeBtn.addEventListener('click', () => {
      this.closeLayersPopover();
    });

    actions.appendChild(allBtn);
    actions.appendChild(clearBtn);
    actions.appendChild(closeBtn);
    header.appendChild(actions);
    this.layersPopoverEl.appendChild(header);

    const list = document.createElement('div');
    list.className = 'dock-layers-list';

    // Top-to-bottom visual order (matching LayerPanel)
    for (let i = layers.length - 1; i >= 0; i--) {
      const layer = layers[i];
      const row = document.createElement('label');
      row.className = 'dock-layer-row';

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'dock-layer-checkbox';
      cb.checked = this.selectedLayerIds.has(layer.id);
      cb.setAttribute('data-layer-id', layer.id);
      cb.addEventListener('change', () => {
        if (cb.checked) {
          this.selectedLayerIds.add(layer.id);
          this.activeTarget = 'layers';
        } else {
          this.selectedLayerIds.delete(layer.id);
          if (this.selectedLayerIds.size === 0 && this.activeTarget === 'layers') {
            this.activeTarget = 'canvas';
          }
        }
        title.textContent = `Send individual layers (${this.selectedLayerIds.size}/${this.engine.layers.length})`;
        this.refreshChips();
      });

      const thumb = document.createElement('canvas');
      thumb.className = 'dock-layer-thumb';
      thumb.width = 24;
      thumb.height = 18;
      const tCtx = thumb.getContext?.('2d');
      if (tCtx && layer.canvas) {
        try {
          tCtx.clearRect(0, 0, thumb.width, thumb.height);
          tCtx.drawImage(layer.canvas, 0, 0, thumb.width, thumb.height);
        } catch {
          // Skip in mock DOMs
        }
      }

      const nameSpan = document.createElement('span');
      nameSpan.className = 'dock-layer-name';
      nameSpan.textContent = layer.name;

      row.appendChild(cb);
      row.appendChild(thumb);
      row.appendChild(nameSpan);

      if (!layer.visible) {
        const hiddenBadge = document.createElement('span');
        hiddenBadge.className = 'dock-layer-hidden-badge';
        hiddenBadge.textContent = 'Hidden';
        row.appendChild(hiddenBadge);
      }

      list.appendChild(row);
    }

    this.layersPopoverEl.appendChild(list);
  }

  public syncCapabilities(): void {
    const caps = (this.deps.getCapabilities ?? getHostCapabilities)();
    const canSend = Boolean(caps?.message);
    const canAttach = Boolean(caps?.updateModelContext);

    if (!canSend && !canAttach) {
      this.container.hidden = true;
      return;
    }

    this.container.hidden = false;
    if (this.attachBtn) {
      this.attachBtn.hidden = !canAttach;
      this.attachBtn.style.display = canAttach ? '' : 'none';
    }
    if (this.sendBtn) {
      this.sendBtn.hidden = !canSend;
      this.sendBtn.style.display = canSend ? '' : 'none';
    }
  }

  public refreshChips(): void {
    if (!this.trayEl) return;
    this.pruneSelectedLayers();
    this.trayEl.textContent = '';

    // 1. Live Canvas chip with 20x14 live thumbnail
    const canvasChip = document.createElement('button');
    canvasChip.type = 'button';
    canvasChip.id = 'dock-chip-canvas';
    canvasChip.className = 'm3-chip';
    canvasChip.setAttribute('aria-pressed', String(this.activeTarget === 'canvas'));
    canvasChip.setAttribute('data-kit-tooltip', 'Stage full composite canvas PNG');
    canvasChip.setAttribute('data-kit-tooltip-placement', 'top');

    const thumb = document.createElement('canvas');
    thumb.className = 'dock-chip-thumb';
    thumb.width = 20;
    thumb.height = 14;
    this.thumbCanvas = thumb;
    this.drawChipThumbnail(thumb);

    const canvasLabel = document.createElement('span');
    canvasLabel.textContent = `Canvas ${this.engine.width}×${this.engine.height} PNG`;
    canvasChip.appendChild(thumb);
    canvasChip.appendChild(canvasLabel);
    canvasChip.addEventListener('click', () => {
      this.activeTarget = 'canvas';
      this.closeLayersPopover();
    });
    this.trayEl.appendChild(canvasChip);

    // 2. Compact [Layers] multi-layer picker chip
    const layersChip = document.createElement('button');
    layersChip.type = 'button';
    layersChip.id = 'dock-chip-layers';
    layersChip.className = 'm3-chip';
    const selectedCount = this.selectedLayerIds.size;
    layersChip.setAttribute(
      'aria-pressed',
      String(this.activeTarget === 'layers' && selectedCount > 0)
    );
    layersChip.setAttribute('aria-expanded', String(this.layersPopoverOpen));
    layersChip.setAttribute('aria-controls', 'dock-layers-popover');
    layersChip.setAttribute('data-kit-tooltip', 'Select individual layers to attach or send together');
    layersChip.setAttribute('data-kit-tooltip-placement', 'top');
    layersChip.innerHTML = ICONS.layers;
    const layersLabel = document.createElement('span');
    layersLabel.textContent = selectedCount > 0 ? `Layers (${selectedCount})` : 'Layers';
    layersChip.appendChild(layersLabel);
    layersChip.addEventListener('click', () => {
      this.toggleLayersPopover();
    });
    this.trayEl.appendChild(layersChip);

    // 3. Optional Selection chip (only when an active marquee exists)
    const sel = this.activeSelection ?? this.engine.getActiveSelection();
    if (sel && sel.width >= 2 && sel.height >= 2) {
      const selChip = document.createElement('button');
      selChip.type = 'button';
      selChip.id = 'dock-chip-selection';
      selChip.className = 'm3-chip';
      selChip.setAttribute('aria-pressed', String(this.activeTarget === 'selection'));
      selChip.setAttribute('data-kit-tooltip', 'Stage cropped marquee selection PNG');
      selChip.setAttribute('data-kit-tooltip-placement', 'top');
      selChip.innerHTML = ICONS.marquee;
      const selLabel = document.createElement('span');
      selLabel.textContent = `Selection ${Math.round(sel.width)}×${Math.round(sel.height)} PNG`;
      selChip.appendChild(selLabel);
      selChip.addEventListener('click', () => {
        this.activeTarget = this.activeTarget === 'selection' ? 'canvas' : 'selection';
        this.closeLayersPopover();
      });
      this.trayEl.appendChild(selChip);
    }
  }

  private drawChipThumbnail(thumb: HTMLCanvasElement): void {
    const ctx = thumb.getContext?.('2d');
    if (!ctx || !this.engine.displayCanvas) return;
    try {
      ctx.clearRect(0, 0, thumb.width, thumb.height);
      ctx.drawImage(this.engine.displayCanvas, 0, 0, thumb.width, thumb.height);
    } catch {
      // Skip thumbnail draw in mock/headless test DOMs without real 2D canvas
    }
  }

  private renderAttachedBanner(): void {
    if (!this.attachedBannerEl || !this.attachedLabelEl) return;
    if (this.attachedLabel) {
      this.attachedBannerEl.hidden = false;
      this.attachedLabelEl.textContent = `Attached to next chat message · ${this.attachedLabel}`;
    } else {
      this.attachedBannerEl.hidden = true;
    }
    NotificationManager.syncToastBottomOffset();
  }

  private async handleClearAttached(): Promise<void> {
    try {
      const clearFn = this.deps.clearContext ?? clearModelContext;
      await clearFn();
      this.attachedLabel = null;
      this.renderAttachedBanner();
      announceStudioStatus('Cleared attached chat context.');
    } catch (err: unknown) {
      NotificationManager.error(
        'Clear Context Failed',
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  public async handleAction(action: 'send' | 'attach'): Promise<void> {
    if (this.isSubmitting) return;
    const caps = (this.deps.getCapabilities ?? getHostCapabilities)();
    if (action === 'send' && !caps?.message) return;
    if (action === 'attach' && !caps?.updateModelContext) return;

    this.isSubmitting = true;
    this.setButtonsDisabled(true);
    this.closeLayersPopover();

    try {
      const note = this.inputEl?.value.trim() || undefined;
      const docName = this.deps.getDocumentName?.() ?? null;
      const workspace = (this.deps.getWorkspace ?? getActiveWorkspace)();
      const worktree = (this.deps.getWorktree ?? getActiveWorktree)();
      const stageFn = this.deps.stagePng ?? stageBinary;

      // Multi-layer batch mode when layers are explicitly selected
      if (this.activeTarget === 'layers' && this.selectedLayerIds.size > 0) {
        const chosenLayers = this.engine.layers.filter((l) => this.selectedLayerIds.has(l.id));
        if (chosenLayers.length > 0) {
          const stagedRefs: StagedLayerRef[] = [];
          const attachmentItems: ChatAttachmentItem[] = [];

          for (let i = 0; i < chosenLayers.length; i++) {
            const layer = chosenLayers[i];
            const filename = makeLayerStagedFilename(docName, layer.name, i);
            const pngBlob = await canvasToBlob(layer.canvas, 'image/png');
            const staged = await stageFn(pngBlob, filename, 'image/png');
            stagedRefs.push({
              layerName: layer.name,
              filePath: staged.filePath,
              resourceUri: staged.resourceUri,
              width: layer.canvas.width,
              height: layer.canvas.height,
            });
            attachmentItems.push({
              imageBlob: pngBlob,
              mimeType: staged.mimeType,
              resourceLink: {
                uri: staged.resourceUri,
                name: staged.filename,
                mimeType: staged.mimeType,
                description: `Paint Studio Layer "${layer.name}" PNG (${layer.canvas.width}x${layer.canvas.height})`,
              },
            });
          }

          const envelope = formatAgentMultiLayerMessage({
            layers: stagedRefs,
            workspace,
            comment: note,
            intent: action,
            worktree,
          });

          const countLabel = `${chosenLayers.length} layer${chosenLayers.length === 1 ? '' : 's'}`;
          const chipLabel = `Paint Studio · ${countLabel} PNG`;
          const chipDescription =
            note || `Selected Paint Studio layers (${countLabel}) attached for reference.`;
          if (action === 'attach') {
            const attachFn = this.deps.attachContext ?? attachToModelContext;
            await attachFn({
              text: envelope,
              chipLabel,
              chipDescription,
              items: attachmentItems.map((item, idx) => ({
                ...item,
                resourceLink: item.resourceLink
                  ? {
                      ...item.resourceLink,
                      title: `Layer "${chosenLayers[idx]?.name || idx + 1}" PNG`,
                    }
                  : undefined,
              })),
            });
            this.attachedLabel = `${countLabel} PNG`;
            this.renderAttachedBanner();
            if (this.inputEl) this.inputEl.value = '';
            NotificationManager.success(`Attached ${countLabel} to next message.`);
          } else {
            const sendFn = this.deps.sendMessage ?? sendChatMessage;
            await sendFn(envelope, { items: attachmentItems });
            if (this.inputEl) this.inputEl.value = '';
            NotificationManager.success(`Sent ${countLabel} to chat.`);
          }
          return;
        }
      }

      const activeSel =
        this.activeTarget === 'selection'
          ? (this.activeSelection ?? this.engine.getActiveSelection())
          : null;
      const isSelection = Boolean(activeSel && activeSel.width >= 2 && activeSel.height >= 2);

      let exportCanvas: HTMLCanvasElement;
      let width: number;
      let height: number;
      if (isSelection && activeSel) {
        const cropped = getSelectionCompositeCanvas(this.engine, activeSel);
        exportCanvas = cropped.canvas;
        width = cropped.width;
        height = cropped.height;
      } else {
        exportCanvas = this.engine.getCompositeCanvas();
        width = this.engine.width;
        height = this.engine.height;
      }

      const pngFilename = makeStagedCanvasFilename(
        isSelection && docName ? `${docName}-selection` : docName
      );
      const pngBlob = await canvasToBlob(exportCanvas, 'image/png');
      const staged = await stageFn(pngBlob, pngFilename, 'image/png');

      const envelope = formatAgentArtworkMessage({
        filePath: staged.filePath,
        resourceUri: staged.resourceUri,
        workspace,
        comment: note,
        width,
        height,
        isSelection,
        intent: action,
        worktree,
      });

      const description = `Paint Studio ${isSelection ? 'Selection' : 'Canvas'} PNG (${width}x${height})`;
      const shortTarget = isSelection
        ? `Selection ${width}×${height} PNG`
        : `Canvas ${width}×${height} PNG`;
      const chipLabel = `Paint Studio · ${shortTarget}`;

      if (action === 'attach') {
        const attachFn = this.deps.attachContext ?? attachToModelContext;
        await attachFn({
          text: envelope,
          chipLabel,
          chipDescription: note || description,
          resourceUri: staged.resourceUri,
          name: staged.filename,
          mimeType: staged.mimeType,
          description,
          imageBlob: pngBlob,
        });
        this.attachedLabel = shortTarget;
        this.renderAttachedBanner();
        if (this.inputEl) this.inputEl.value = '';
        NotificationManager.success(`Attached "${staged.filename}" to next message.`);
      } else {
        // CRITICAL: Send NEVER calls updateModelContext so existing attached pills stay intact
        const sendFn = this.deps.sendMessage ?? sendChatMessage;
        await sendFn(envelope, {
          imageBlob: pngBlob,
          mimeType: staged.mimeType,
          resourceLink: {
            uri: staged.resourceUri,
            name: staged.filename,
            mimeType: staged.mimeType,
            description,
          },
        });
        if (this.inputEl) this.inputEl.value = '';
        NotificationManager.success(`Sent "${staged.filename}" to chat.`);
      }

      if (this.thumbCanvas) {
        this.drawChipThumbnail(this.thumbCanvas);
      }
    } catch (err: unknown) {
      const actionLabel = action === 'send' ? 'send artwork to chat' : 'attach artwork to context';
      NotificationManager.error(
        action === 'send' ? 'Send Failed' : 'Attach Failed',
        formatErrorMessage(err, `Could not ${actionLabel}. Reload Paint Studio and try again.`)
      );
    } finally {
      this.isSubmitting = false;
      this.setButtonsDisabled(false);
    }
  }

  private setButtonsDisabled(disabled: boolean): void {
    if (this.attachBtn) this.attachBtn.disabled = disabled;
    if (this.sendBtn) this.sendBtn.disabled = disabled;
  }
}
