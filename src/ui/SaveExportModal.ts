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
  callSavePreferences,
  downloadViaHostOrBrowser,
  getActiveWorkspace,
  saveFileBinary,
} from '../utils/api.ts';
import { encodeArtworkBytes } from '../utils/imageIO.ts';
import { mountFolderPicker } from './FolderPicker.ts';
import { ICONS } from './icons.ts';
import { NotificationManager } from './Notification.ts';

export type SaveFormat = 'psd' | 'png' | 'jpg' | 'webp';

export interface SaveExportState {
  currentDirectory: string;
  lastSaveBasename: string;
  lastFormat?: SaveFormat | null;
}

export function triggerBlobBrowserDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}

let activeEscHandler: ((e: KeyboardEvent) => void) | null = null;
let activeConnectUnmount: (() => void) | null = null;

export function closeSaveExportDrawer(onVisibilityChange?: (open: boolean) => void): void {
  if (activeEscHandler) {
    window.removeEventListener('keydown', activeEscHandler);
    activeEscHandler = null;
  }
  if (activeConnectUnmount) {
    activeConnectUnmount();
    activeConnectUnmount = null;
  }
  const drawer = document.getElementById('save-drawer');
  if (drawer && !drawer.hidden) {
    drawer.hidden = true;
    onVisibilityChange?.(false);
  }
}

export function isSaveExportDrawerOpen(): boolean {
  const drawer = document.getElementById('save-drawer');
  return Boolean(drawer && !drawer.hidden);
}

/**
 * Inline Zone 3 Save drawer with workspace-confined folder picker.
 */
export function openSaveExportModal(options: {
  engine: CanvasEngine;
  initialFormat: SaveFormat;
  state: SaveExportState;
  onSaved?: (filename: string, filePath: string, mtimeMs: number) => void;
  onVisibilityChange?: (open: boolean) => void;
  mountConnectWorkspace?: (container: HTMLElement) => () => void;
}): void {
  const drawer = document.getElementById('save-drawer');
  if (!drawer) return;

  if (activeConnectUnmount) {
    activeConnectUnmount();
    activeConnectUnmount = null;
  }

  const { engine, initialFormat, state, onSaved, onVisibilityChange, mountConnectWorkspace } = options;
  let currentFormat: SaveFormat = initialFormat;
  const workspace = getActiveWorkspace();
  const baseName = state.lastSaveBasename || `artwork-${Date.now()}`;
  const initialDir =
    state.currentDirectory &&
    workspace &&
    (state.currentDirectory === workspace ||
      state.currentDirectory.startsWith(`${workspace}/`) ||
      state.currentDirectory.startsWith(`${workspace}\\`))
      ? state.currentDirectory
      : workspace;

  const close = () => closeSaveExportDrawer(onVisibilityChange);

  drawer.innerHTML = `
    <div class="drawer-header">
      <div class="drawer-title-wrap">
        ${ICONS.save}
        <span id="save-drawer-title">Save</span>
      </div>
      <button type="button" id="save-drawer-close" class="icon-btn" title="Close (Esc)" aria-label="Close save drawer">
        ${ICONS.close}
      </button>
    </div>
    <div class="drawer-body">
      <form id="save-drawer-form" style="display:flex;flex-direction:column;gap:10px;">
        <div style="display:flex;flex-direction:column;gap:5px;">
          <span style="font-size:11px;font-weight:600;color:var(--ui-text-secondary);">Format</span>
          <div style="display:flex;gap:4px;flex-wrap:wrap;" id="save-format-pills" role="group" aria-label="File format">
            <button type="button" class="btn btn-xs btn-outline save-format-btn" data-format="psd" aria-pressed="${currentFormat === 'psd'}">PSD</button>
            <button type="button" class="btn btn-xs btn-outline save-format-btn" data-format="png" aria-pressed="${currentFormat === 'png'}">PNG</button>
            <button type="button" class="btn btn-xs btn-outline save-format-btn" data-format="jpg" aria-pressed="${currentFormat === 'jpg'}">JPEG</button>
            <button type="button" class="btn btn-xs btn-outline save-format-btn" data-format="webp" aria-pressed="${currentFormat === 'webp'}">WebP</button>
          </div>
        </div>

        <div style="display:flex;flex-direction:column;gap:5px;">
          <span style="font-size:11px;font-weight:600;color:var(--ui-text-secondary);">Folder</span>
          <div id="save-folder-picker"></div>
        </div>

        <div style="display:flex;flex-direction:column;gap:5px;">
          <span style="font-size:11px;font-weight:600;color:var(--ui-text-secondary);">Filename</span>
          <input type="text" id="save-filename-input" class="input-text" spellcheck="false" aria-label="Filename" />
        </div>

        <div id="save-fullpath-preview" class="save-fullpath-preview"></div>

        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-top:2px;">
          <button type="button" id="save-browser-download-btn" class="btn btn-sm btn-outline" title="Download copy">
            ${ICONS.download}
            <span>Download</span>
          </button>
          <button type="submit" id="save-confirm-btn" class="btn btn-sm btn-primary">Save</button>
        </div>
      </form>
    </div>
  `;

  drawer.hidden = false;
  onVisibilityChange?.(true);

  if (activeEscHandler) {
    window.removeEventListener('keydown', activeEscHandler);
  }
  activeEscHandler = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && isSaveExportDrawerOpen()) {
      e.preventDefault();
      close();
    }
  };
  window.addEventListener('keydown', activeEscHandler);

  drawer.querySelector('#save-drawer-close')?.addEventListener('click', close);

  const form = drawer.querySelector('#save-drawer-form') as HTMLFormElement;
  const folderPickerHost = drawer.querySelector('#save-folder-picker') as HTMLElement;
  const filenameInput = drawer.querySelector('#save-filename-input') as HTMLInputElement;
  const previewEl = drawer.querySelector('#save-fullpath-preview') as HTMLElement;
  const confirmBtn = drawer.querySelector('#save-confirm-btn') as HTMLButtonElement;
  const browserDownloadBtn = drawer.querySelector('#save-browser-download-btn') as HTMLButtonElement;
  const formatBtns = drawer.querySelectorAll<HTMLButtonElement>('.save-format-btn');

  filenameInput.value = `${baseName}.${currentFormat}`;
  filenameInput.placeholder = `artwork.${currentFormat}`;

  const ensureExtension = (name: string, fmt: string): string => {
    const stripped =
      name.trim().replace(/\.(psd|png|jpg|jpeg|webp)$/i, '') || `artwork-${Date.now()}`;
    return `${stripped}.${fmt}`;
  };

  let folderPicker: ReturnType<typeof mountFolderPicker> | null = null;

  const updatePreview = () => {
    const fn = ensureExtension(filenameInput.value, currentFormat);
    if (!workspace) {
      previewEl.textContent = `Connect a workspace to save "${fn}" to disk, or click Download.`;
      return;
    }
    const dir = (folderPicker?.getValue() || initialDir).trim().replace(/\/+$/, '') || '.';
    previewEl.textContent = `${dir}/${fn}`;
  };

  if (workspace) {
    folderPicker = mountFolderPicker({
      container: folderPickerHost,
      initialDir,
      onChange: () => {
        updatePreview();
      },
    });
    confirmBtn.disabled = false;
  } else {
    confirmBtn.disabled = true;
    confirmBtn.title = 'Connect a workspace to save directly to disk';
    folderPickerHost.textContent = '';
    if (mountConnectWorkspace) {
      const host = document.createElement('div');
      host.className = 'drawer-connect-host';
      folderPickerHost.appendChild(host);
      activeConnectUnmount = mountConnectWorkspace(host);
    } else {
      const msg = document.createElement('div');
      msg.className = 'files-status';
      msg.textContent = 'Connect a workspace from chat to save directly to disk.';
      folderPickerHost.appendChild(msg);
    }
  }

  updatePreview();

  formatBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const fmt = btn.getAttribute('data-format') as SaveFormat | null;
      if (!fmt) return;
      currentFormat = fmt;
      formatBtns.forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
      filenameInput.value = ensureExtension(filenameInput.value, currentFormat);
      filenameInput.placeholder = `artwork.${currentFormat}`;
      updatePreview();
    });
  });

  filenameInput.addEventListener('input', updatePreview);

  const handleFilesystemSave = async () => {
    if (confirmBtn.disabled) return;
    const directory = folderPicker?.getValue().trim() || '';
    const finalFilename = ensureExtension(filenameInput.value, currentFormat);
    if (!directory) {
      NotificationManager.error('Missing Folder', 'Choose a destination folder first.');
      return;
    }

    confirmBtn.disabled = true;
    const origText = confirmBtn.textContent;
    confirmBtn.textContent = 'Saving...';

    try {
      const { blob, mimeType } = await encodeArtworkBytes(engine, currentFormat);
      const result = await saveFileBinary(blob, {
        directory,
        filename: finalFilename,
        mimeType,
      });

      const savedBase = finalFilename.replace(/\.(psd|png|jpg|jpeg|webp)$/i, '');
      state.currentDirectory = directory;
      state.lastSaveBasename = savedBase;
      state.lastFormat = currentFormat;

      void callSavePreferences({
        lastSaveBasename: savedBase,
        lastFormat: currentFormat,
      }).catch(() => {});

      onSaved?.(finalFilename, result.path, Date.now());

      NotificationManager.success(`Saved to ${result.path}`);
      close();
    } catch (err: unknown) {
      console.error('[SaveDrawer] Save failed:', err);
      NotificationManager.error(
        'Save Failed',
        err instanceof Error ? err.message : String(err)
      );
    } finally {
      confirmBtn.disabled = false;
      confirmBtn.textContent = origText;
    }
  };

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    void handleFilesystemSave();
  });

  browserDownloadBtn.addEventListener('click', async () => {
    if (browserDownloadBtn.disabled) return;
    const finalFilename = ensureExtension(filenameInput.value, currentFormat);
    browserDownloadBtn.disabled = true;
    try {
      const { blob, mimeType } = await encodeArtworkBytes(engine, currentFormat);
      const via = await downloadViaHostOrBrowser({
        blob,
        filename: finalFilename,
        mimeType,
        triggerBrowserFallback: () => {
          triggerBlobBrowserDownload(blob, finalFilename);
        },
      });
      if (via === 'cancelled') {
        NotificationManager.info('Download cancelled');
        return;
      }
      NotificationManager.success(`Downloaded "${finalFilename}"`);
      close();
    } catch (err: unknown) {
      NotificationManager.error(
        'Download Failed',
        err instanceof Error ? err.message : String(err)
      );
    } finally {
      browserDownloadBtn.disabled = false;
    }
  });

  filenameInput.focus();
  const dotIndex = filenameInput.value.lastIndexOf('.');
  if (dotIndex > 0) {
    filenameInput.setSelectionRange(0, dotIndex);
  } else {
    filenameInput.select();
  }
}
