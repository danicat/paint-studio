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
import {
  callListFiles,
  callSavePreferences,
  formatWorkspaceRelativePath,
  getActiveWorkspace,
  getAppState,
  openFileBinary,
  openStagedBinary,
  type BrowseEntry,
  type StagedFileInfo,
} from '../utils/api.ts';
import { loadBlobOrFileIntoEngine } from '../utils/imageIO.ts';
import { parsePsd } from '../utils/psd.ts';
import { ICONS } from './icons.ts';
import { NotificationManager } from './Notification.ts';

/**
 * Inline Zone 3 Open File drawer strictly confined to the pinned workspace
 * and staged artwork. Never blocks the canvas or Zone 4 Agent Dock.
 */
export class FilesModal {
  private engine: CanvasEngine;
  private drawerEl: HTMLElement | null = null;
  private currentDir = '';
  private parentDir: string | null = null;
  private viewMode: 'files' | 'staged' = 'files';
  private staged: StagedFileInfo[] = [];
  private onPickLocalFile: (() => void) | null = null;
  private onFileOpened: ((filename: string, filePath?: string, mtimeMs?: number) => void) | null =
    null;
  private onVisibilityChange: ((open: boolean) => void) | null = null;
  private mountConnectWorkspace: ((container: HTMLElement) => () => void) | null = null;
  private unmountConnect: (() => void) | null = null;
  private onEscKey: ((e: KeyboardEvent) => void) | null = null;

  constructor(
    engine: CanvasEngine,
    options: {
      container?: HTMLElement | null;
      onPickLocalFile?: () => void;
      onFileOpened?: (filename: string, filePath?: string, mtimeMs?: number) => void;
      onVisibilityChange?: (open: boolean) => void;
      mountConnectWorkspace?: (container: HTMLElement) => () => void;
    } = {}
  ) {
    this.engine = engine;
    this.drawerEl = options.container ?? document.getElementById('files-drawer');
    this.onPickLocalFile = options.onPickLocalFile ?? null;
    this.onFileOpened = options.onFileOpened ?? null;
    this.onVisibilityChange = options.onVisibilityChange ?? null;
    this.mountConnectWorkspace = options.mountConnectWorkspace ?? null;
  }

  public isOpen(): boolean {
    return Boolean(this.drawerEl && !this.drawerEl.hidden);
  }

  public open(initialDir?: string): void {
    const drawer = this.drawerEl ?? document.getElementById('files-drawer');
    if (!drawer) return;
    this.drawerEl = drawer;
    this.viewMode = 'files';

    drawer.innerHTML = `
      <div class="drawer-header">
        <div class="drawer-title-wrap">
          ${ICONS.folder}
          <span>Open File</span>
        </div>
        <button type="button" id="files-drawer-close" class="icon-btn" title="Close (Esc)" aria-label="Close files drawer">
          ${ICONS.close}
        </button>
      </div>
      <div class="drawer-body">
        <div class="files-quick-bar">
          <div id="files-view-tabs" class="files-quick-pills" role="group" aria-label="File source">
            <button type="button" id="files-tab-workspace" class="btn btn-xs btn-outline active" aria-pressed="true">Files</button>
            <button type="button" id="files-tab-staged" class="btn btn-xs btn-outline" aria-pressed="false">Staged</button>
          </div>
          <button type="button" id="files-local-picker-btn" class="btn btn-xs btn-outline">Local...</button>
        </div>

        <div id="files-nav-bar" class="files-path-bar">
          <button type="button" id="files-up-btn" class="btn btn-xs btn-outline" title="Parent folder" disabled>Up</button>
          <span id="files-current-path" class="folder-picker-path"></span>
        </div>

        <div id="files-list-container" class="files-list">
          <div class="files-status">Loading files...</div>
        </div>
      </div>
    `;

    drawer.hidden = false;
    this.onVisibilityChange?.(true);

    drawer.querySelector('#files-drawer-close')?.addEventListener('click', () => this.close());

    drawer.querySelector('#files-local-picker-btn')?.addEventListener('click', () => {
      this.close();
      this.onPickLocalFile?.();
    });

    drawer.querySelector('#files-tab-workspace')?.addEventListener('click', () => {
      this.viewMode = 'files';
      this.syncTabs();
      void this.loadDirectory(getActiveWorkspace() || undefined);
    });

    drawer.querySelector('#files-tab-staged')?.addEventListener('click', () => {
      this.viewMode = 'staged';
      this.cleanupConnectView();
      this.syncTabs();
      if (this.staged.length === 0) {
        this.staged = getAppState()?.staged ?? [];
      }
      this.renderStagedEntries();
    });

    drawer.querySelector('#files-up-btn')?.addEventListener('click', () => {
      if (this.parentDir) {
        void this.loadDirectory(this.parentDir);
      }
    });

    this.unbindEsc();
    this.onEscKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && this.isOpen()) {
        e.preventDefault();
        this.close();
      }
    };
    window.addEventListener('keydown', this.onEscKey);

    this.syncTabs();
    void this.loadDirectory(initialDir);
  }

  public close(): void {
    this.unbindEsc();
    this.cleanupConnectView();
    if (this.drawerEl && !this.drawerEl.hidden) {
      this.drawerEl.hidden = true;
      this.onVisibilityChange?.(false);
    }
  }

  private cleanupConnectView(): void {
    if (this.unmountConnect) {
      this.unmountConnect();
      this.unmountConnect = null;
    }
  }

  private unbindEsc(): void {
    if (this.onEscKey) {
      window.removeEventListener('keydown', this.onEscKey);
      this.onEscKey = null;
    }
  }

  private syncTabs(): void {
    const filesTab = this.drawerEl?.querySelector('#files-tab-workspace');
    const stagedTab = this.drawerEl?.querySelector('#files-tab-staged');
    const navBar = this.drawerEl?.querySelector('#files-nav-bar') as HTMLElement | null;

    const showingFiles = this.viewMode === 'files';
    filesTab?.classList.toggle('active', showingFiles);
    filesTab?.setAttribute('aria-pressed', String(showingFiles));
    stagedTab?.classList.toggle('active', !showingFiles);
    stagedTab?.setAttribute('aria-pressed', String(!showingFiles));
    if (navBar) {
      navBar.hidden = !showingFiles || !getActiveWorkspace();
    }
  }

  private async loadDirectory(directory?: string): Promise<void> {
    const listEl = this.drawerEl?.querySelector('#files-list-container') as HTMLElement | null;
    const pathEl = this.drawerEl?.querySelector('#files-current-path') as HTMLElement | null;
    const upBtn = this.drawerEl?.querySelector('#files-up-btn') as HTMLButtonElement | null;
    if (!listEl) return;

    this.cleanupConnectView();

    if (!getActiveWorkspace()) {
      this.staged = getAppState()?.staged ?? this.staged;
      this.syncTabs();
      listEl.textContent = '';
      if (this.mountConnectWorkspace) {
        const host = document.createElement('div');
        host.className = 'drawer-connect-host';
        listEl.appendChild(host);
        this.unmountConnect = this.mountConnectWorkspace(host);
      } else {
        const msg = document.createElement('div');
        msg.className = 'files-status';
        msg.textContent = 'Connect a workspace from chat to browse project files, or use Staged / Local.';
        listEl.appendChild(msg);
      }
      return;
    }

    this.syncTabs();
    listEl.innerHTML = '<div class="files-status">Loading files...</div>';

    try {
      const res = await callListFiles(directory);
      this.currentDir = res.currentDir;
      this.parentDir = res.parentDir;
      this.staged = res.staged;

      if (pathEl) {
        pathEl.textContent = formatWorkspaceRelativePath(this.currentDir, res.workspace);
        pathEl.title = this.currentDir;
      }
      if (upBtn) {
        upBtn.disabled = this.parentDir === null;
      }

      if (this.viewMode === 'staged') {
        this.renderStagedEntries();
      } else {
        this.renderEntries(listEl, res.entries);
      }
    } catch (err: unknown) {
      listEl.textContent = '';
      const errEl = document.createElement('div');
      errEl.className = 'files-error';
      errEl.textContent = err instanceof Error ? err.message : String(err);
      listEl.appendChild(errEl);
    }
  }

  private renderStagedEntries(): void {
    const listEl = this.drawerEl?.querySelector('#files-list-container') as HTMLElement | null;
    if (!listEl) return;

    const stagedByPath = new Map<string, string>();
    const entries: BrowseEntry[] = this.staged.map((item) => {
      const dotIdx = item.filename.lastIndexOf('.');
      const ext = dotIdx >= 0 ? item.filename.slice(dotIdx).toLowerCase() : '.png';
      stagedByPath.set(item.filePath, item.stagedId);
      return {
        name: item.filename,
        path: item.filePath,
        kind: 'file',
        ext,
        size: item.size,
        modifiedTime: item.modifiedTime ?? 0,
      };
    });

    if (entries.length === 0) {
      listEl.textContent = '';
      const emptyEl = document.createElement('div');
      emptyEl.className = 'files-status';
      emptyEl.textContent = 'No staged images yet.';
      listEl.appendChild(emptyEl);
      return;
    }

    this.renderEntries(listEl, entries, stagedByPath);
  }

  private renderEntries(
    listEl: HTMLElement,
    entries: BrowseEntry[],
    stagedByPath?: Map<string, string>
  ): void {
    listEl.textContent = '';
    if (entries.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'files-status';
      emptyEl.textContent = 'No folders or supported image files here.';
      listEl.appendChild(emptyEl);
      return;
    }

    for (const entry of entries) {
      const row = document.createElement('div');
      row.className = 'file-item';

      const iconBox = document.createElement('div');
      iconBox.className = 'file-item-thumb';
      const badge = document.createElement('span');
      if (entry.kind === 'dir') {
        badge.className = 'dir-badge';
        badge.textContent = 'DIR';
      } else if (entry.ext === '.psd') {
        badge.className = 'psd-badge';
        badge.textContent = 'PSD';
      } else {
        badge.className = 'img-badge';
        badge.textContent = entry.ext.replace('.', '').toUpperCase();
      }
      iconBox.appendChild(badge);

      const info = document.createElement('div');
      info.className = 'file-item-info';

      const nameEl = document.createElement('div');
      nameEl.className = 'file-item-name';
      nameEl.textContent = entry.name;
      nameEl.title = entry.path;

      const metaEl = document.createElement('div');
      metaEl.className = 'file-item-meta';
      metaEl.textContent =
        entry.kind === 'dir' ? 'Folder' : this.formatSize(entry.size);

      info.appendChild(nameEl);
      info.appendChild(metaEl);

      const actions = document.createElement('div');
      actions.className = 'file-item-actions';

      if (entry.kind === 'dir') {
        const openDirBtn = document.createElement('button');
        openDirBtn.type = 'button';
        openDirBtn.className = 'btn btn-xs btn-outline';
        openDirBtn.textContent = 'Open';
        openDirBtn.addEventListener('click', () => {
          void this.loadDirectory(entry.path);
        });
        actions.appendChild(openDirBtn);
      } else {
        const stagedId = stagedByPath?.get(entry.path);
        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'btn btn-xs btn-outline';
        openBtn.textContent = 'Open';
        openBtn.addEventListener('click', () => {
          void this.openFile(entry, false, stagedId);
        });
        actions.appendChild(openBtn);

        if (entry.ext !== '.psd') {
          const layerBtn = document.createElement('button');
          layerBtn.type = 'button';
          layerBtn.className = 'btn btn-xs btn-outline';
          layerBtn.textContent = '+L';
          layerBtn.title = 'Insert as layer';
          layerBtn.setAttribute('aria-label', `Insert ${entry.name} as layer`);
          layerBtn.addEventListener('click', () => {
            void this.openFile(entry, true, stagedId);
          });
          actions.appendChild(layerBtn);
        }
      }

      row.appendChild(iconBox);
      row.appendChild(info);
      row.appendChild(actions);
      listEl.appendChild(row);
    }
  }

  private async openFile(entry: BrowseEntry, asNewLayer: boolean, stagedId?: string): Promise<void> {
    try {
      NotificationManager.info(`Opening "${entry.name}"...`);
      const res = stagedId ? await openStagedBinary(stagedId) : await openFileBinary(entry.path);
      if (entry.ext === '.psd') {
        const buffer = await res.arrayBuffer();
        parsePsd(buffer, this.engine);
        this.engine.fitToViewport();
        NotificationManager.success(`Opened PSD "${entry.name}" (${this.engine.layers.length} layers)`);
      } else {
        const blob = await res.blob();
        const { width, height } = await loadBlobOrFileIntoEngine(this.engine, blob, entry.name, {
          asNewLayer,
          fitToViewport: !asNewLayer,
        });
        NotificationManager.success(
          asNewLayer
            ? `Inserted "${entry.name}" as layer`
            : `Opened "${entry.name}" (${width}×${height})`
        );
      }
      if (!asNewLayer) {
        this.onFileOpened?.(entry.name, entry.path, entry.modifiedTime || Date.now());
      }
      void callSavePreferences({ addRecentFile: entry.path }).catch(() => {});
      this.close();
    } catch (err: unknown) {
      NotificationManager.error(
        'Open File Failed',
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  private formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
}
