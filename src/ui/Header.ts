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
import {
  createFilePickerDialog,
  type FilePickerDialogHandle,
  type FilePickerMode,
} from '@danicat/mcp-app-kit-ui/file-picker';
import logoSvg from '../../assets/logo.svg?raw';
import type { CanvasEngine } from '../engine/CanvasEngine.ts';
import { SelectionTool } from '../engine/tools/SelectionTool.ts';
import {
  callListFiles,
  callSavePreferences,
  getActiveWorkspace,
  getActiveWorktree,
  getEffectiveBrowseRoot,
  getHostContext,
  openFileBinary,
  requestDisplayMode,
  saveFileBinary,
  type SaveFormat,
} from '../utils/api.ts';
import { encodeArtworkBytes, loadBlobOrFileIntoEngine } from '../utils/imageIO.ts';
import { importPsdFile, parsePsd } from '../utils/psd.ts';
import { installToolbarFocusgroupFallback } from './a11y.ts';
import { CanvasDrawer, type CanvasBackgroundFill } from './CanvasDrawer.ts';
import { ICONS } from './icons.ts';
import { getDefaultModalStack, shouldIgnoreCanvasShortcut } from './Modal.ts';
import { NotificationManager } from './Notification.ts';

export type StageDrawerName = 'layers' | 'new' | 'resize';

export interface SaveExportState {
  currentDirectory: string;
  lastSaveBasename: string;
  lastFormat?: SaveFormat | null;
}

export interface HeaderOptions {
  onDocumentReset?: () => void;
  onOpenSettings?: () => void;
  onNewCanvas?: (width: number, height: number, background: CanvasBackgroundFill) => void;
  onResizeCanvas?: (width: number, height: number) => void;
  onResizeDrawerVisibilityChange?: (open: boolean) => void;
  onFileTracked?: (info: { path: string | null; name: string | null; mtimeMs?: number | null }) => void;
  onFileSaved?: () => void;
  folderSwitcherElement?: HTMLElement | null;
}

function resolveSaveFormatAndName(
  rawFileName: string,
  fallbackFormat: SaveFormat
): { filename: string; format: SaveFormat } {
  const trimmed = rawFileName.trim();
  const extMatch = /\.([a-zA-Z0-9]+)$/.exec(trimmed);
  if (!extMatch) {
    return {
      filename: `${trimmed}.${fallbackFormat}`,
      format: fallbackFormat,
    };
  }
  const ext = extMatch[1].toLowerCase();
  if (ext === 'psd') return { filename: trimmed, format: 'psd' };
  if (ext === 'png') return { filename: trimmed, format: 'png' };
  if (ext === 'jpg' || ext === 'jpeg') return { filename: trimmed, format: 'jpg' };
  if (ext === 'webp') return { filename: trimmed, format: 'webp' };
  throw new Error(
    `Unsupported file extension ".${ext}". Supported save formats: .psd, .png, .jpg, .webp.`
  );
}

/**
 * Zone 1: Compact Single-Row Top Bar (40px).
 *
 * Left: Logo SVG + inline-renameable bare filename pill + direct Folder Switcher (+ linked worktree branch icon).
 * Right: Icon-only toolbar [Undo, Redo | New, Open, Save, Layers, Fullscreen?, Settings].
 * Coordinates exclusive inline Zone 3 drawers (new / resize / layers) and shared ModalStack File/Folder Picker.
 */
export class Header {
  private engine: CanvasEngine;
  private container: HTMLElement;
  private canvasDrawer: CanvasDrawer;
  private filePicker: FilePickerDialogHandle;
  private folderPicker: FilePickerDialogHandle;
  private pendingFolderResolve: ((folderPath: string | null) => void) | null = null;
  private activePickerMode: FilePickerMode | null = null;
  private pendingSaveFormat: SaveFormat = 'psd';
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
  private folderSwitcherElement: HTMLElement | null = null;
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
    this.folderSwitcherElement = options.folderSwitcherElement ?? null;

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

    this.filePicker = createFilePickerDialog({
      mode: 'open',
      workspaceBound: this.isWorkspaceBound(),
      workspaceLabel: this.getWorkspaceDisplayLabel(),
      modalStack: getDefaultModalStack(),
      listDirectory: async (dirPath) => {
        const res = await callListFiles(dirPath || undefined);
        return {
          currentDir: res.currentDir,
          parentDir: res.parentDir,
          rootLabel: res.isHomeScope ? 'Home ($HOME)' : this.getWorkspaceDisplayLabel(),
          entries: res.entries.map((entry) => ({
            name: entry.name,
            path: entry.path,
            kind: entry.kind === 'dir' ? 'directory' : 'file',
            size: entry.size,
            modifiedAt:
              entry.modifiedTime > 0 ? new Date(entry.modifiedTime).toISOString() : undefined,
          })),
        };
      },
      onConfirm: async (targetPath, meta) => {
        if (meta.mode === 'open') {
          const filename = meta.fileName || targetPath.split(/[\\/]/).pop() || targetPath;
          const lower = filename.toLowerCase();
          NotificationManager.info(`Opening "${filename}"...`);
          const res = await openFileBinary(targetPath);
          if (lower.endsWith('.psd')) {
            const buffer = await res.arrayBuffer();
            parsePsd(buffer, this.engine);
            this.engine.fitToViewport();
            NotificationManager.success(
              `Opened PSD "${filename}" (${this.engine.layers.length} layers)`
            );
          } else {
            const blob = await res.blob();
            const { width, height } = await loadBlobOrFileIntoEngine(this.engine, blob, filename, {
              asNewLayer: false,
              fitToViewport: true,
            });
            NotificationManager.success(`Opened "${filename}" (${width}×${height})`);
          }
          this.setCurrentDocumentName(filename);
          this.onFileTracked?.({ path: targetPath, name: filename, mtimeMs: Date.now() });
          this.notifyDocumentReset();
          void callSavePreferences({ addRecentFile: targetPath }).catch(() => {});
          return { message: `Opened ${filename}` };
        }

        const rawName = meta.fileName || targetPath.split(/[\\/]/).pop() || '';
        const { filename: finalFilename, format } = resolveSaveFormatAndName(
          rawName,
          this.pendingSaveFormat
        );
        const directory = (meta.dir || getEffectiveBrowseRoot() || '').trim();
        if (!directory) {
          throw new Error('Choose a destination folder first.');
        }

        const { blob, mimeType } = await encodeArtworkBytes(this.engine, format);
        const result = await saveFileBinary(blob, {
          directory,
          filename: finalFilename,
          mimeType,
        });

        const savedBase = finalFilename.replace(/\.(psd|png|jpg|jpeg|webp)$/i, '');
        this.saveExportState.currentDirectory = directory;
        this.saveExportState.lastSaveBasename = savedBase;
        this.saveExportState.lastFormat = format;
        this.pendingSaveFormat = format;

        void callSavePreferences({
          lastSaveBasename: savedBase,
          lastFormat: format,
        }).catch(() => {});

        this.setCurrentDocumentName(finalFilename);
        this.onFileTracked?.({ path: result.path, name: finalFilename, mtimeMs: Date.now() });
        this.onFileSaved?.();
        this.notifyDocumentReset();
        NotificationManager.success(`Saved to ${result.path}`);
        return {
          savedPath: result.path,
          message: `Saved ${finalFilename}`,
        };
      },
      onClose: () => {
        this.activePickerMode = null;
        this.syncDrawerButtons();
      },
    });

    this.folderPicker = createFilePickerDialog({
      mode: 'folder',
      title: 'Select Folder',
      workspaceBound: false,
      modalStack: getDefaultModalStack(),
      autoCloseOnConfirm: true,
      listDirectory: async (dirPath) => {
        const res = await callListFiles(dirPath || undefined, { homeScope: true });
        return {
          currentDir: res.currentDir,
          parentDir: res.parentDir,
          rootLabel: 'Home ($HOME)',
          entries: res.entries
            .filter((entry) => entry.kind === 'dir')
            .map((entry) => ({
              name: entry.name,
              path: entry.path,
              kind: 'directory' as const,
              modifiedAt:
                entry.modifiedTime > 0 ? new Date(entry.modifiedTime).toISOString() : undefined,
            })),
        };
      },
      onConfirm: async (targetPath, meta) => {
        const selected = (targetPath || meta.dir || '').trim();
        const resolve = this.pendingFolderResolve;
        this.pendingFolderResolve = null;
        resolve?.(selected || null);
      },
      onCancel: () => {
        const resolve = this.pendingFolderResolve;
        this.pendingFolderResolve = null;
        resolve?.(null);
      },
      onClose: () => {
        const resolve = this.pendingFolderResolve;
        this.pendingFolderResolve = null;
        resolve?.(null);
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
  }

  private getWorkspaceDisplayLabel(): string {
    const repo = getActiveWorktree()?.repo?.trim();
    if (repo) return repo;
    const ws = getActiveWorkspace().replace(/[\\/]+$/, '');
    if (!ws) return '';
    return ws.split(/[\\/]/).pop() || ws;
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
    this.filePicker.setWorkspaceBound(bound, this.getWorkspaceDisplayLabel());

    this.syncWorkspaceControls();
    this.syncHistoryButtons();

    // Refresh an open File Picker when the workspace binds or changes
    if (bound && workspaceChanged && this.filePicker.isOpen() && this.activePickerMode) {
      void this.openFilePicker(this.activePickerMode);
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
      pill.setAttribute('data-kit-tooltip', `Click to rename "${bareName}"`);
      pill.setAttribute('data-kit-tooltip-placement', 'bottom');
      pill.setAttribute('aria-label', `Rename document: ${bareName}`);
    }

    if (worktreeBtn) {
      const wt = getActiveWorktree();
      if (bound && wt && wt.kind === 'linked' && wt.branch) {
        const tip = `${wt.repo} · ${wt.branch}`;
        worktreeBtn.hidden = false;
        worktreeBtn.setAttribute('data-kit-tooltip', tip);
        worktreeBtn.setAttribute('data-kit-tooltip-placement', 'bottom');
        worktreeBtn.setAttribute('aria-label', `Worktree: ${tip}`);
        worktreeBtn.innerHTML = ICONS.gitBranch;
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
    if (this.filePicker.isOpen()) {
      this.filePicker.close();
    }
    if (this.folderPicker.isOpen()) {
      this.folderPicker.close();
    }
  }

  public openFolderPicker(): Promise<string | null> {
    this.setDrawer(null);
    if (this.filePicker.isOpen()) {
      this.filePicker.close();
    }
    return new Promise<string | null>((resolve) => {
      if (this.pendingFolderResolve) {
        this.pendingFolderResolve(null);
      }
      this.pendingFolderResolve = resolve;
      void this.folderPicker
        .open({
          mode: 'folder',
          title: 'Select Folder',
          initialDir: getActiveWorkspace() || null,
        })
        .catch(() => {
          const done = this.pendingFolderResolve;
          this.pendingFolderResolve = null;
          done?.(null);
        });
    });
  }

  public toggleResizeDrawer(): void {
    this.toggleDrawer('resize');
  }

  public async openFilePicker(mode: FilePickerMode, saveFormat?: SaveFormat): Promise<void> {
    this.setDrawer(null);
    const resolvedFormat: SaveFormat = saveFormat ?? this.saveExportState.lastFormat ?? 'psd';
    this.pendingSaveFormat = resolvedFormat;
    this.activePickerMode = mode;
    this.filePicker.setWorkspaceBound(this.isWorkspaceBound(), this.getWorkspaceDisplayLabel());
    this.syncDrawerButtons();

    const browseRoot = getEffectiveBrowseRoot();
    const initialDir =
      this.saveExportState.currentDirectory &&
      browseRoot &&
      (this.saveExportState.currentDirectory === browseRoot ||
        this.saveExportState.currentDirectory.startsWith(`${browseRoot}/`) ||
        this.saveExportState.currentDirectory.startsWith(`${browseRoot}\\`))
        ? this.saveExportState.currentDirectory
        : browseRoot || null;

    if (mode === 'open') {
      await this.filePicker.open({
        mode: 'open',
        title: 'Open File',
        initialDir: getActiveWorkspace() || null,
      });
    } else {
      const baseName =
        this.saveExportState.lastSaveBasename ||
        this.stripKnownExtension(this.getBareDocumentName()) ||
        `artwork-${Date.now()}`;
      await this.filePicker.open({
        mode,
        title: mode === 'export' ? 'Export Artwork' : 'Save Artwork',
        initialDir,
        defaultFileName: `${baseName}.${resolvedFormat}`,
      });
    }
  }

  public setDrawer(next: StageDrawerName | null): void {
    const layersEl = document.getElementById('layers-container');

    if (next !== 'new' && next !== 'resize' && this.canvasDrawer.isOpen()) {
      this.canvasDrawer.close();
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
    }

    this.onResizeDrawerVisibilityChange?.(this.activeDrawer === 'resize');
    this.syncDrawerButtons();
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        this.engine.fitToViewport();
      });
    });
  }

  private toggleDrawer(drawer: StageDrawerName): void {
    if (this.activeDrawer === drawer) {
      this.setDrawer(null);
    } else {
      this.setDrawer(drawer);
    }
  }

  private syncDrawerButtons(): void {
    const newBtn = this.container.querySelector('#new-canvas-btn');
    const openBtn = this.container.querySelector('#open-file-btn');
    const saveBtn = this.container.querySelector('#save-psd-btn');
    const layersBtn = this.container.querySelector('#layers-toggle-btn');

    newBtn?.setAttribute('aria-pressed', String(this.activeDrawer === 'new'));
    openBtn?.setAttribute('aria-pressed', String(this.activePickerMode === 'open'));
    saveBtn?.setAttribute(
      'aria-pressed',
      String(this.activePickerMode === 'save' || this.activePickerMode === 'export')
    );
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
    fullscreenBtn.setAttribute('data-kit-tooltip', label);
    fullscreenBtn.innerHTML = this.isFullscreen ? ICONS.compress : ICONS.expand;
    document.getElementById('app-root')?.classList.toggle('display-mode-fullscreen', this.isFullscreen);
  }

  private render(): void {
    this.container.innerHTML = `
      <div class="header-left">
        <div class="app-brand" data-kit-tooltip="Paint Studio" data-kit-tooltip-placement="bottom">
          <div class="brand-logo">${logoSvg}</div>
        </div>
        <span class="active-file-slot">
          <button
            type="button"
            id="active-file-pill"
            class="active-file-pill"
            data-kit-tooltip="Click to rename &quot;Untitled&quot;"
            data-kit-tooltip-placement="bottom"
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
        <span id="folder-switcher-slot" class="folder-switcher-slot"></span>
        <button
          type="button"
          id="worktree-branch-btn"
          class="worktree-branch-btn"
          data-kit-tooltip-placement="bottom"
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
          aria-label="Undo"
          aria-disabled="true"
          data-kit-tooltip="Undo"
          data-kit-tooltip-kbd="⌘Z"
          data-kit-tooltip-placement="bottom"
        >${ICONS.undo}</button>
        <button
          type="button"
          id="redo-btn"
          class="icon-btn"
          aria-label="Redo"
          aria-disabled="true"
          data-kit-tooltip="Redo"
          data-kit-tooltip-kbd="⇧⌘Z"
          data-kit-tooltip-placement="bottom"
        >${ICONS.redo}</button>

        <span class="h-sep" aria-hidden="true"></span>

        <button
          type="button"
          id="new-canvas-btn"
          class="icon-btn"
          aria-label="New Canvas"
          aria-pressed="false"
          data-kit-tooltip="New Canvas"
          data-kit-tooltip-kbd="⌘N"
          data-kit-tooltip-placement="bottom"
        >${ICONS.filePlus}</button>
        <button
          type="button"
          id="open-file-btn"
          class="icon-btn"
          aria-label="Open File"
          aria-pressed="false"
          data-kit-tooltip="Open File"
          data-kit-tooltip-kbd="⌘O"
          data-kit-tooltip-placement="bottom"
        >${ICONS.folder}</button>
        <button
          type="button"
          id="save-psd-btn"
          class="icon-btn"
          aria-label="Save"
          aria-pressed="false"
          data-kit-tooltip="Save"
          data-kit-tooltip-kbd="⌘S"
          data-kit-tooltip-placement="bottom"
        >${ICONS.save}</button>
        <button
          type="button"
          id="layers-toggle-btn"
          class="icon-btn"
          aria-label="Layers"
          aria-pressed="false"
          data-kit-tooltip="Layers"
          data-kit-tooltip-placement="bottom"
        >${ICONS.layers}</button>
        <button
          type="button"
          id="fullscreen-btn"
          class="icon-btn"
          aria-label="Enter Fullscreen"
          aria-pressed="false"
          data-kit-tooltip="Enter Fullscreen"
          data-kit-tooltip-placement="bottom"
          style="display: none;"
        >${ICONS.expand}</button>
        <button
          type="button"
          id="settings-btn"
          class="icon-btn"
          aria-label="Settings"
          data-kit-tooltip="Settings"
          data-kit-tooltip-kbd="⌘,"
          data-kit-tooltip-placement="bottom"
        >${ICONS.settings}</button>
      </div>
    `;
    if (this.folderSwitcherElement) {
      const slot = this.container.querySelector('#folder-switcher-slot');
      slot?.replaceChildren(this.folderSwitcherElement);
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
        void this.openFilePicker('open');
      }
    });

    this.container.querySelector('#new-canvas-btn')?.addEventListener('click', () => {
      this.toggleDrawer('new');
    });
    this.container.querySelector('#open-file-btn')?.addEventListener('click', () => {
      void this.openFilePicker('open');
    });
    this.container.querySelector('#save-psd-btn')?.addEventListener('click', () => {
      void this.openFilePicker('save');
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
        NotificationManager.info(
          `Layer "${active.name}" is locked. Unlock it in the Layers panel before clearing it.`
        );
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
          void this.openFilePicker('save');
        } else if (key === 'e' && e.shiftKey) {
          e.preventDefault();
          void this.openFilePicker('save', 'png');
        } else if (key === 'o' && !e.shiftKey) {
          e.preventDefault();
          void this.openFilePicker('open');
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
