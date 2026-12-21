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

import type { McpUiHostContext } from '@modelcontextprotocol/ext-apps';
import logoSvg from '../../assets/logo.svg?raw';
import type { CanvasEngine } from '../engine/CanvasEngine.ts';
import { SelectionTool } from '../engine/tools/SelectionTool.ts';
import {
  getActiveWorkspace,
  getActiveWorktree,
  getHostContext,
  requestDisplayMode,
} from '../utils/api.ts';
import { loadBlobOrFileIntoEngine } from '../utils/imageIO.ts';
import { importPsdFile } from '../utils/psd.ts';
import { installToolbarFocusgroupFallback, upgradeToolbarTooltips } from './a11y.ts';
import { CanvasDrawer, type CanvasBackgroundFill } from './CanvasDrawer.ts';
import { FilesModal } from './FilesModal.ts';
import { ICONS } from './icons.ts';
import { shouldIgnoreCanvasShortcut } from './Modal.ts';
import { NotificationManager } from './Notification.ts';
import {
  closeSaveExportDrawer,
  isSaveExportDrawerOpen,
  openSaveExportModal,
  type SaveExportState,
  type SaveFormat,
} from './SaveExportModal.ts';

export type StageDrawerName = 'layers' | 'new' | 'resize' | 'files' | 'save';

export interface HeaderOptions {
  onDocumentReset?: () => void;
  onOpenSettings?: () => void;
  onNewCanvas?: (width: number, height: number, background: CanvasBackgroundFill) => void;
  onResizeCanvas?: (width: number, height: number) => void;
  onResizeDrawerVisibilityChange?: (open: boolean) => void;
  onFileTracked?: (info: { path: string | null; name: string | null; mtimeMs?: number | null }) => void;
  onFileSaved?: () => void;
  mountConnectWorkspace?: (container: HTMLElement) => () => void;
  workspaceBindElement?: HTMLElement | null;
}

/**
 * Zone 1: Compact Single-Row Top Bar (40px).
 *
 * Left: Logo SVG + wordmark (hidden <480px) + inline-renameable filename pill + Bind button (+ linked worktree icon button).
 * Right: Icon-only toolbar [Undo, Redo | New, Open, Save, Layers, Fullscreen?, Settings].
 * Coordinates exclusive inline Zone 3 drawers (new / resize / files / save / layers) with zero popups.
 */
export class Header {
  private engine: CanvasEngine;
  private container: HTMLElement;
  private canvasDrawer: CanvasDrawer;
  private filesDrawer: FilesModal;
  private saveExportState: SaveExportState = {
    currentDirectory: '',
    lastSaveBasename: '',
    lastFormat: 'psd',
  };
  private currentDocumentName: string | null = null;
  private lastWorkspace = '';
  private onDocumentReset: (() => void) | null = null;
  private onOpenSettings: (() => void) | null = null;
  private onResizeDrawerVisibilityChange: ((open: boolean) => void) | null = null;
  private onFileTracked: HeaderOptions['onFileTracked'] | null = null;
  private onFileSaved: (() => void) | null = null;
  private mountConnectWorkspace: HeaderOptions['mountConnectWorkspace'] | null = null;
  private workspaceBindElement: HTMLElement | null = null;
  private isEditingDocumentName = false;
  private isFullscreen = false;
  private activeDrawer: StageDrawerName | null = null;

  constructor(engine: CanvasEngine, container: HTMLElement, options: HeaderOptions = {}) {
    this.engine = engine;
    this.container = container;
    this.onDocumentReset = options.onDocumentReset ?? null;
    this.onOpenSettings = options.onOpenSettings ?? null;
    this.onResizeDrawerVisibilityChange = options.onResizeDrawerVisibilityChange ?? null;
    this.onFileTracked = options.onFileTracked ?? null;
    this.onFileSaved = options.onFileSaved ?? null;
    this.mountConnectWorkspace = options.mountConnectWorkspace ?? null;
    this.workspaceBindElement = options.workspaceBindElement ?? null;

    this.render();

    this.canvasDrawer = new CanvasDrawer({
      engine,
      onNewCanvas: (w, h, background) => {
        if (options.onNewCanvas) {
          options.onNewCanvas(w, h, background);
        } else {
          this.engine.resizeDocument(w, h);
          this.engine.initDefaultDocument(background);
          this.engine.fitToViewport();
          this.setCurrentDocumentName(null);
          this.onFileTracked?.({ path: null, name: null, mtimeMs: null });
          this.notifyDocumentReset();
        }
      },
      onResizeCanvas: (w, h) => {
        if (options.onResizeCanvas) {
          options.onResizeCanvas(w, h);
        } else {
          this.engine.resizeDocument(w, h);
          this.engine.fitToViewport();
        }
      },
      onVisibilityChange: (open, mode) => {
        if (!open && (this.activeDrawer === 'new' || this.activeDrawer === 'resize')) {
          this.activeDrawer = null;
        } else if (open) {
          this.activeDrawer = mode;
        }
        this.onResizeDrawerVisibilityChange?.(open && mode === 'resize');
        this.syncDrawerButtons();
      },
    });

    this.filesDrawer = new FilesModal(engine, {
      onPickLocalFile: () => {
        const input = this.container.querySelector('#hidden-open-any-input') as HTMLInputElement | null;
        input?.click();
      },
      mountConnectWorkspace: this.mountConnectWorkspace ?? undefined,
      onFileOpened: (filename, filePath, mtimeMs) => {
        this.setCurrentDocumentName(filename);
        this.onFileTracked?.({
          path: filePath ?? null,
          name: filename,
          mtimeMs: mtimeMs ?? null,
        });
        this.notifyDocumentReset();
        this.syncDrawerButtons();
      },
      onVisibilityChange: (open) => {
        if (!open && this.activeDrawer === 'files') {
          this.activeDrawer = null;
        } else if (open) {
          this.activeDrawer = 'files';
        }
        this.syncDrawerButtons();
      },
    });

    this.bindEvents();

    this.engine.addHistoryChangeListener(() => {
      this.syncHistoryButtons();
    });
    this.syncWorkspaceControls();
    this.syncHistoryButtons();
    this.syncHostContext(getHostContext());

    const actionsToolbar = this.container.querySelector('.header-actions') as HTMLElement | null;
    if (actionsToolbar) {
      installToolbarFocusgroupFallback(actionsToolbar);
    }
    upgradeToolbarTooltips(this.container);
  }

  private isWorkspaceBound(): boolean {
    return Boolean(getActiveWorkspace());
  }

  private notifyDocumentReset(): void {
    this.onDocumentReset?.();
  }

  public refreshWorkspaceHeader(): void {
    const workspace = getActiveWorkspace();
    const bound = Boolean(workspace);
    const workspaceChanged = workspace !== this.lastWorkspace;

    if (workspace && workspaceChanged) {
      this.saveExportState.currentDirectory = workspace;
    } else if (!bound) {
      this.saveExportState.currentDirectory = '';
    }
    this.lastWorkspace = workspace;

    this.syncWorkspaceControls();
    this.syncHistoryButtons();

    // Seamlessly switch an open Files or Save drawer from Connect Workspace to the bound workspace
    if (bound && workspaceChanged) {
      if (this.activeDrawer === 'files' && this.filesDrawer.isOpen()) {
        this.filesDrawer.open();
      } else if (this.activeDrawer === 'save' && isSaveExportDrawerOpen()) {
        this.setDrawer('save');
      }
    }
  }

  private getBareDocumentName(): string {
    if (!this.currentDocumentName) return 'Untitled';
    return this.currentDocumentName.split(/[\\/]/).pop() || this.currentDocumentName;
  }

  private stripKnownExtension(name: string): string {
    return name.replace(/\.(psd|png|jpg|jpeg|webp)$/i, '').trim() || name;
  }

  private sanitizeDocumentName(raw: string): string {
    return raw
      .replace(/[\x00-\x1f]/g, '')
      .replace(/[\\/]+/g, '-')
      .trim()
      .slice(0, 120);
  }

  private startInlineRename(): void {
    if (this.isEditingDocumentName) return;
    const pill = this.container.querySelector('#active-file-pill') as HTMLButtonElement | null;
    const input = this.container.querySelector('#active-file-rename-input') as HTMLInputElement | null;
    if (!pill || !input) return;

    this.isEditingDocumentName = true;
    const current = this.getBareDocumentName();
    input.value = current;
    pill.hidden = true;
    input.hidden = false;
    input.focus();
    input.select();
  }

  private finishInlineRename(commit: boolean): void {
    if (!this.isEditingDocumentName) return;
    const pill = this.container.querySelector('#active-file-pill') as HTMLButtonElement | null;
    const input = this.container.querySelector('#active-file-rename-input') as HTMLInputElement | null;
    this.isEditingDocumentName = false;

    if (commit && input) {
      const cleaned = this.sanitizeDocumentName(input.value);
      if (cleaned) {
        const unchangedDefault = this.currentDocumentName === null && cleaned === 'Untitled';
        if (!unchangedDefault) {
          this.currentDocumentName = cleaned;
          this.saveExportState.lastSaveBasename = this.stripKnownExtension(cleaned);
        }
      }
    }

    if (input) {
      input.hidden = true;
    }
    if (pill) {
      pill.hidden = false;
    }
    this.syncWorkspaceControls();
  }

  private syncWorkspaceControls(): void {
    const bound = this.isWorkspaceBound();
    const pill = this.container.querySelector('#active-file-pill') as HTMLButtonElement | null;
    const worktreeBtn = this.container.querySelector('#worktree-branch-btn') as HTMLButtonElement | null;

    if (pill) {
      const bareName = this.getBareDocumentName();
      pill.textContent = bareName;
      pill.title = `Click to rename "${bareName}"`;
      pill.setAttribute('aria-label', `Rename document: ${bareName}`);
    }

    if (worktreeBtn) {
      const wt = getActiveWorktree();
      if (bound && wt && wt.kind === 'linked' && wt.branch) {
        const tip = `${wt.repo} · ${wt.branch}`;
        worktreeBtn.hidden = false;
        worktreeBtn.setAttribute('data-tip', tip);
        worktreeBtn.setAttribute('aria-label', `Worktree: ${tip}`);
        worktreeBtn.innerHTML = ICONS.gitBranch;

        const existingTipId = worktreeBtn.getAttribute('interestfor');
        if (existingTipId) {
          const tipEl = document.getElementById(existingTipId);
          const labelEl = tipEl?.querySelector('.studio-hint-label');
          if (labelEl) {
            labelEl.textContent = tip;
          }
        } else {
          worktreeBtn.title = tip;
          const headerLeft = this.container.querySelector('.header-left');
          if (headerLeft) {
            upgradeToolbarTooltips(headerLeft);
          }
        }
      } else {
        worktreeBtn.hidden = true;
      }
    }
  }

  public setCurrentDocumentName(name: string | null): void {
    this.currentDocumentName = name ? name.trim() || null : null;
    if (this.currentDocumentName) {
      const bare = this.getBareDocumentName();
      this.saveExportState.lastSaveBasename = this.stripKnownExtension(bare);
    }
    this.syncWorkspaceControls();
  }

  public getCurrentDocumentName(): string | null {
    return this.currentDocumentName || this.saveExportState.lastSaveBasename || null;
  }

  public applySavedDefaults(defaults: {
    lastSaveBasename?: string | null;
    lastFormat?: SaveFormat | null;
  }): void {
    if (!this.saveExportState.lastSaveBasename && defaults.lastSaveBasename) {
      this.saveExportState.lastSaveBasename = defaults.lastSaveBasename;
    }
    if (
      defaults.lastFormat === 'psd' ||
      defaults.lastFormat === 'png' ||
      defaults.lastFormat === 'jpg' ||
      defaults.lastFormat === 'webp'
    ) {
      this.saveExportState.lastFormat = defaults.lastFormat;
    }
  }

  public closeAllDrawers(): void {
    this.setDrawer(null);
  }

  public toggleResizeDrawer(): void {
    this.toggleDrawer('resize');
  }

  public setDrawer(next: StageDrawerName | null, saveFormat?: SaveFormat): void {
    const resolvedFormat: SaveFormat = saveFormat ?? this.saveExportState.lastFormat ?? 'psd';
    const layersEl = document.getElementById('layers-container');

    if (next !== 'new' && next !== 'resize' && this.canvasDrawer.isOpen()) {
      this.canvasDrawer.close();
    }
    if (next !== 'files' && this.filesDrawer.isOpen()) {
      this.filesDrawer.close();
    }
    if (next !== 'save' && isSaveExportDrawerOpen()) {
      closeSaveExportDrawer();
    }
    if (next !== 'layers' && layersEl && !layersEl.hidden) {
      layersEl.hidden = true;
    }

    this.activeDrawer = next;

    if (next === 'layers' && layersEl) {
      layersEl.hidden = false;
    } else if (next === 'new') {
      this.canvasDrawer.open('new');
    } else if (next === 'resize') {
      this.canvasDrawer.open('resize');
    } else if (next === 'files') {
      this.filesDrawer.open();
    } else if (next === 'save') {
      openSaveExportModal({
        engine: this.engine,
        initialFormat: resolvedFormat,
        state: this.saveExportState,
        onSaved: (filename, filePath, mtimeMs) => {
          this.setCurrentDocumentName(filename);
          this.onFileTracked?.({ path: filePath, name: filename, mtimeMs });
          this.onFileSaved?.();
          this.notifyDocumentReset();
        },
        onVisibilityChange: (open) => {
          if (!open && this.activeDrawer === 'save') {
            this.activeDrawer = null;
          } else if (open) {
            this.activeDrawer = 'save';
          }
          this.syncDrawerButtons();
        },
      });
    }

    this.onResizeDrawerVisibilityChange?.(this.activeDrawer === 'resize');
    this.syncDrawerButtons();
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        this.engine.fitToViewport();
      });
    });
  }

  private toggleDrawer(drawer: StageDrawerName, saveFormat?: SaveFormat): void {
    if (this.activeDrawer === drawer) {
      this.setDrawer(null);
    } else {
      this.setDrawer(drawer, saveFormat);
    }
  }

  private syncDrawerButtons(): void {
    const newBtn = this.container.querySelector('#new-canvas-btn');
    const openBtn = this.container.querySelector('#open-file-btn');
    const saveBtn = this.container.querySelector('#save-psd-btn');
    const layersBtn = this.container.querySelector('#layers-toggle-btn');

    newBtn?.setAttribute('aria-pressed', String(this.activeDrawer === 'new'));
    openBtn?.setAttribute('aria-pressed', String(this.activeDrawer === 'files'));
    saveBtn?.setAttribute('aria-pressed', String(this.activeDrawer === 'save'));
    layersBtn?.setAttribute('aria-pressed', String(this.activeDrawer === 'layers'));
  }

  private syncHistoryButtons(): void {
    const undoBtn = this.container.querySelector('#undo-btn') as HTMLButtonElement | null;
    const redoBtn = this.container.querySelector('#redo-btn') as HTMLButtonElement | null;
    const canUndo = this.engine.history.canUndo();
    const canRedo = this.engine.history.canRedo();

    if (undoBtn) {
      undoBtn.disabled = false;
      undoBtn.setAttribute('aria-disabled', String(!canUndo));
    }
    if (redoBtn) {
      redoBtn.disabled = false;
      redoBtn.setAttribute('aria-disabled', String(!canRedo));
    }
  }

  public syncHostContext(ctx?: McpUiHostContext | null): void {
    const hostCtx = ctx ?? getHostContext();
    const fullscreenBtn = this.container.querySelector('#fullscreen-btn') as HTMLButtonElement | null;
    if (!fullscreenBtn) return;

    const available = hostCtx?.availableDisplayModes ?? getHostContext()?.availableDisplayModes ?? [];
    const canFullscreen = available.includes('fullscreen');
    fullscreenBtn.style.display = canFullscreen ? '' : 'none';

    const displayMode = hostCtx?.displayMode ?? getHostContext()?.displayMode;
    this.isFullscreen = displayMode === 'fullscreen';
    fullscreenBtn.setAttribute('aria-pressed', String(this.isFullscreen));
    const label = this.isFullscreen ? 'Exit Fullscreen' : 'Enter Fullscreen';
    fullscreenBtn.setAttribute('aria-label', label);
    fullscreenBtn.setAttribute('data-tip', label);
    fullscreenBtn.innerHTML = this.isFullscreen ? ICONS.compress : ICONS.expand;
    document.getElementById('app-root')?.classList.toggle('display-mode-fullscreen', this.isFullscreen);
  }

  private render(): void {
    this.container.innerHTML = `
      <div class="header-left">
        <div class="app-brand" title="Paint Studio">
          <div class="brand-logo">${logoSvg}</div>
          <span class="app-title">Paint Studio</span>
        </div>
        <span class="active-file-slot">
          <button
            type="button"
            id="active-file-pill"
            class="active-file-pill"
            title="Click to rename &quot;Untitled&quot;"
            aria-label="Rename document: Untitled"
          >Untitled</button>
          <input
            type="text"
            id="active-file-rename-input"
            class="active-file-rename-input"
            aria-label="Document name"
            spellcheck="false"
            maxlength="120"
            hidden
          />
        </span>
        <span id="workspace-bind-slot" class="workspace-bind-slot"></span>
        <button
          type="button"
          id="worktree-branch-btn"
          class="worktree-branch-btn"
          data-axis="block-end"
          hidden
        ></button>

        <input type="file" id="hidden-open-any-input" accept="image/*,.psd,application/octet-stream" style="display: none;">
        <input type="file" id="hidden-import-layer-input" accept="image/*" style="display: none;">
      </div>

      <div class="header-actions" role="toolbar" focusgroup="toolbar wrap" aria-label="Canvas actions">
        <button
          type="button"
          id="undo-btn"
          class="icon-btn"
          title="Undo (⌘Z)"
          aria-label="Undo"
          aria-disabled="true"
          data-tip="Undo"
          data-kbd="⌘Z"
          data-axis="block-end"
        >${ICONS.undo}</button>
        <button
          type="button"
          id="redo-btn"
          class="icon-btn"
          title="Redo (⇧⌘Z)"
          aria-label="Redo"
          aria-disabled="true"
          data-tip="Redo"
          data-kbd="⇧⌘Z"
          data-axis="block-end"
        >${ICONS.redo}</button>

        <span class="h-sep" aria-hidden="true"></span>

        <button
          type="button"
          id="new-canvas-btn"
          class="icon-btn"
          title="New Canvas (⌘N)"
          aria-label="New Canvas"
          aria-pressed="false"
          data-tip="New Canvas"
          data-kbd="⌘N"
          data-axis="block-end"
        >${ICONS.filePlus}</button>
        <button
          type="button"
          id="open-file-btn"
          class="icon-btn"
          title="Open File (⌘O)"
          aria-label="Open File"
          aria-pressed="false"
          data-tip="Open File"
          data-kbd="⌘O"
          data-axis="block-end"
        >${ICONS.folder}</button>
        <button
          type="button"
          id="save-psd-btn"
          class="icon-btn"
          title="Save (⌘S)"
          aria-label="Save"
          aria-pressed="false"
          data-tip="Save"
          data-kbd="⌘S"
          data-axis="block-end"
        >${ICONS.save}</button>
        <button
          type="button"
          id="layers-toggle-btn"
          class="icon-btn"
          title="Layers"
          aria-label="Layers"
          aria-pressed="false"
          data-tip="Layers"
          data-axis="block-end"
        >${ICONS.layers}</button>
        <button
          type="button"
          id="fullscreen-btn"
          class="icon-btn"
          title="Enter Fullscreen"
          aria-label="Enter Fullscreen"
          aria-pressed="false"
          data-tip="Enter Fullscreen"
          data-axis="block-end"
          style="display: none;"
        >${ICONS.expand}</button>
        <button
          type="button"
          id="settings-btn"
          class="icon-btn"
          title="Settings (⌘,)"
          aria-label="Settings"
          data-tip="Settings"
          data-kbd="⌘,"
          data-axis="block-end"
        >${ICONS.settings}</button>
      </div>
    `;
    if (this.workspaceBindElement) {
      const slot = this.container.querySelector('#workspace-bind-slot');
      slot?.replaceChildren(this.workspaceBindElement);
    }
  }

  private bindEvents(): void {
    const filePill = this.container.querySelector('#active-file-pill') as HTMLButtonElement | null;
    const renameInput = this.container.querySelector('#active-file-rename-input') as HTMLInputElement | null;

    filePill?.addEventListener('click', () => {
      this.startInlineRename();
    });

    renameInput?.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        this.finishInlineRename(true);
        filePill?.focus();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.finishInlineRename(false);
        filePill?.focus();
      }
    });

    renameInput?.addEventListener('blur', () => {
      this.finishInlineRename(true);
    });

    this.container.querySelector('#undo-btn')?.addEventListener('click', () => {
      if (this.engine.history.canUndo()) {
        this.engine.undo();
      }
    });
    this.container.querySelector('#redo-btn')?.addEventListener('click', () => {
      if (this.engine.history.canRedo()) {
        this.engine.redo();
      }
    });

    this.container.querySelector('#worktree-branch-btn')?.addEventListener('click', () => {
      if (this.isWorkspaceBound()) {
        this.setDrawer('files');
      }
    });

    this.container.querySelector('#new-canvas-btn')?.addEventListener('click', () => {
      this.toggleDrawer('new');
    });
    this.container.querySelector('#open-file-btn')?.addEventListener('click', () => {
      this.toggleDrawer('files');
    });
    this.container.querySelector('#save-psd-btn')?.addEventListener('click', () => {
      this.toggleDrawer('save');
    });
    this.container.querySelector('#layers-toggle-btn')?.addEventListener('click', () => {
      this.toggleDrawer('layers');
    });
    this.container.querySelector('#settings-btn')?.addEventListener('click', () => {
      this.onOpenSettings?.();
    });

    const fullscreenBtn = this.container.querySelector('#fullscreen-btn') as HTMLButtonElement | null;
    fullscreenBtn?.addEventListener('click', async () => {
      if (fullscreenBtn.disabled) return;
      const targetMode = this.isFullscreen ? 'inline' : 'fullscreen';
      fullscreenBtn.disabled = true;
      try {
        const actualMode = await requestDisplayMode(targetMode);
        this.syncHostContext({
          ...getHostContext(),
          displayMode: actualMode,
        });
        requestAnimationFrame(() => {
          this.engine.fitToViewport();
        });
      } catch (err: unknown) {
        NotificationManager.error(
          'Display Mode Error',
          err instanceof Error ? err.message : String(err)
        );
      } finally {
        fullscreenBtn.disabled = false;
      }
    });

    const openAnyInput = this.container.querySelector('#hidden-open-any-input') as HTMLInputElement | null;
    const importLayerInput = this.container.querySelector('#hidden-import-layer-input') as HTMLInputElement | null;

    openAnyInput?.addEventListener('change', async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      try {
        if (file.name.toLowerCase().endsWith('.psd')) {
          await importPsdFile(file, this.engine);
          this.setCurrentDocumentName(file.name);
          this.onFileTracked?.({ path: null, name: file.name, mtimeMs: null });
          this.notifyDocumentReset();
          this.closeAllDrawers();
          NotificationManager.success(`Opened PSD "${file.name}" (${this.engine.layers.length} layers)`);
        } else {
          await this.handleImageUpload(file, false);
          this.closeAllDrawers();
        }
      } catch (err: unknown) {
        NotificationManager.error('Failed to Open File', err instanceof Error ? err.message : String(err));
      } finally {
        openAnyInput.value = '';
      }
    });

    importLayerInput?.addEventListener('change', (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (file) {
        void this.handleImageUpload(file, true);
        importLayerInput.value = '';
      }
    });

    const clearActiveLayer = () => {
      const active = this.engine.getActiveLayer();
      if (!active) return;
      if (active.locked) {
        NotificationManager.info(`Layer "${active.name}" is locked.`);
        return;
      }
      active.clear();
      this.engine.render();
      this.engine.commitHistory();
      NotificationManager.info(`Cleared active layer "${active.name}"`);
    };

    window.addEventListener('keydown', (e: KeyboardEvent) => {
      const isCmdOrCtrl = (e.metaKey || e.ctrlKey) && !e.altKey;

      if (e.key === 'Escape' && this.activeDrawer === 'layers') {
        if (!shouldIgnoreCanvasShortcut(e)) {
          e.preventDefault();
          this.setDrawer(null);
        }
        return;
      }

      if (shouldIgnoreCanvasShortcut(e)) return;

      const key = e.key.toLowerCase();
      if (isCmdOrCtrl) {
        if (key === 's' && !e.shiftKey) {
          e.preventDefault();
          this.setDrawer('save');
        } else if (key === 'e' && e.shiftKey) {
          e.preventDefault();
          this.setDrawer('save', 'png');
        } else if (key === 'o' && !e.shiftKey) {
          e.preventDefault();
          this.setDrawer('files');
        } else if (key === 'n' && !e.shiftKey) {
          e.preventDefault();
          this.setDrawer('new');
        } else if (key === 'i' && e.shiftKey) {
          e.preventDefault();
          importLayerInput?.click();
        } else if (key === '0') {
          e.preventDefault();
          this.engine.resetZoom();
        } else if (key === '9') {
          e.preventDefault();
          this.engine.fitToViewport();
        }
        return;
      }

      if (
        !e.altKey &&
        !e.metaKey &&
        !e.ctrlKey &&
        (e.key === 'Backspace' || e.key === 'Delete') &&
        !(this.engine.activeTool instanceof SelectionTool)
      ) {
        e.preventDefault();
        clearActiveLayer();
      }
    });
  }

  private async handleImageUpload(file: File, asNewLayer: boolean): Promise<void> {
    try {
      const { width, height } = await loadBlobOrFileIntoEngine(
        this.engine,
        file,
        file.name,
        { asNewLayer, fitToViewport: !asNewLayer }
      );
      if (!asNewLayer) {
        this.setCurrentDocumentName(file.name);
        this.onFileTracked?.({ path: null, name: file.name, mtimeMs: null });
        this.notifyDocumentReset();
      }
      NotificationManager.success(
        asNewLayer
          ? `Imported "${file.name}" as layer`
          : `Opened "${file.name}" (${width}×${height})`
      );
    } catch (err: unknown) {
      NotificationManager.error('Image Load Failed', err instanceof Error ? err.message : String(err));
    }
  }
}
