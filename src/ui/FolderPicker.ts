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

import {
  callListFiles,
  formatWorkspaceRelativePath,
  getActiveWorkspace,
  getEffectiveBrowseRoot,
  type BrowseEntry,
} from '../utils/api.ts';
import { ICONS } from './icons.ts';

export interface FolderPickerOptions {
  container: HTMLElement;
  initialDir?: string | null;
  onChange: (folderPath: string) => void;
}

export interface FolderPickerController {
  getValue: () => string;
  setValue: (dir: string) => void;
}

/**
 * Workspace-confined subfolder picker built on `paint_studio_list_files`.
 * Strictly browses subfolders inside the active workspace (no multi-root
 * hopping and no raw path text inputs).
 */
export function mountFolderPicker(options: FolderPickerOptions): FolderPickerController {
  const { container, onChange } = options;
  const browseRoot = getEffectiveBrowseRoot();
  let selectedDir = (options.initialDir || browseRoot || '').trim();
  if (
    browseRoot &&
    selectedDir &&
    selectedDir !== '~' &&
    selectedDir !== browseRoot &&
    !selectedDir.startsWith(`${browseRoot}/`) &&
    !selectedDir.startsWith(`${browseRoot}\\`)
  ) {
    selectedDir = browseRoot;
  }
  let browsingDir = selectedDir;
  let parentDir: string | null = null;
  let browserOpen = false;

  container.classList.add('folder-picker');
  container.innerHTML = `
    <div class="folder-picker-current">
      <span class="folder-picker-path"></span>
      <button type="button" class="btn btn-xs btn-outline folder-picker-browse-btn">Browse</button>
    </div>
    <div class="folder-picker-browser" hidden>
      <div class="folder-picker-nav">
        <button type="button" class="btn btn-xs btn-outline folder-picker-up-btn" disabled>Up</button>
        <span class="folder-picker-browsing-path"></span>
        <button type="button" class="btn btn-xs btn-primary folder-picker-select-btn">Use Folder</button>
      </div>
      <div class="folder-picker-list"></div>
    </div>
  `;

  const pathEl = container.querySelector('.folder-picker-path') as HTMLElement;
  const browseBtn = container.querySelector('.folder-picker-browse-btn') as HTMLButtonElement;
  const browserEl = container.querySelector('.folder-picker-browser') as HTMLElement;
  const upBtn = container.querySelector('.folder-picker-up-btn') as HTMLButtonElement;
  const browsingPathEl = container.querySelector('.folder-picker-browsing-path') as HTMLElement;
  const selectBtn = container.querySelector('.folder-picker-select-btn') as HTMLButtonElement;
  const listEl = container.querySelector('.folder-picker-list') as HTMLElement;

  const syncSelectedDisplay = () => {
    const activeRoot = getEffectiveBrowseRoot();
    const isHomeScope = !getActiveWorkspace();
    pathEl.textContent = formatWorkspaceRelativePath(selectedDir, activeRoot, isHomeScope);
    pathEl.title = selectedDir || 'Home (~/)';
    browseBtn.disabled = false;
  };

  const applySelection = (nextDir: string, notify = true) => {
    selectedDir = nextDir.trim();
    browsingDir = selectedDir;
    syncSelectedDisplay();
    if (notify && selectedDir) {
      onChange(selectedDir);
    }
  };

  const loadFolderContents = async (targetDir?: string) => {
    listEl.textContent = '';
    const loading = document.createElement('div');
    loading.className = 'folder-picker-empty';
    loading.textContent = 'Loading folders...';
    listEl.appendChild(loading);

    try {
      const res = await callListFiles(targetDir || undefined);
      browsingDir = res.currentDir;
      parentDir = res.parentDir;
      browsingPathEl.textContent = formatWorkspaceRelativePath(
        browsingDir,
        res.workspace,
        Boolean(res.isHomeScope)
      );
      browsingPathEl.title = browsingDir;
      upBtn.disabled = parentDir === null;

      const dirs: BrowseEntry[] = res.entries.filter((e) => e.kind === 'dir');
      listEl.textContent = '';
      if (dirs.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'folder-picker-empty';
        empty.textContent = 'No subfolders here.';
        listEl.appendChild(empty);
        return;
      }

      for (const entry of dirs) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'folder-picker-row';
        row.title = entry.path;

        const iconSpan = document.createElement('span');
        iconSpan.className = 'folder-picker-row-icon';
        iconSpan.innerHTML = ICONS.folder;

        const nameSpan = document.createElement('span');
        nameSpan.className = 'folder-picker-row-name';
        nameSpan.textContent = entry.name;

        const arrowSpan = document.createElement('span');
        arrowSpan.className = 'folder-picker-row-arrow';
        arrowSpan.innerHTML = ICONS.chevronRight;

        row.appendChild(iconSpan);
        row.appendChild(nameSpan);
        row.appendChild(arrowSpan);

        row.addEventListener('click', () => {
          void loadFolderContents(entry.path);
        });
        listEl.appendChild(row);
      }
    } catch (err: unknown) {
      listEl.textContent = '';
      const errEl = document.createElement('div');
      errEl.className = 'folder-picker-empty';
      errEl.textContent = err instanceof Error ? err.message : 'Unable to browse folder.';
      listEl.appendChild(errEl);
    }
  };

  browseBtn.addEventListener('click', () => {
    browserOpen = !browserOpen;
    browserEl.hidden = !browserOpen;
    browseBtn.setAttribute('aria-pressed', String(browserOpen));
    browseBtn.textContent = browserOpen ? 'Hide' : 'Browse';
    if (browserOpen) {
      const target = selectedDir && selectedDir !== '~' ? selectedDir : undefined;
      void loadFolderContents(target || (browsingDir !== '~' ? browsingDir : undefined));
    }
  });

  upBtn.addEventListener('click', () => {
    if (parentDir) {
      void loadFolderContents(parentDir);
    }
  });

  selectBtn.addEventListener('click', () => {
    if (browsingDir) {
      applySelection(browsingDir, true);
      browserOpen = false;
      browserEl.hidden = true;
      browseBtn.setAttribute('aria-pressed', 'false');
      browseBtn.textContent = 'Browse';
    }
  });

  syncSelectedDisplay();

  return {
    getValue: () => selectedDir,
    setValue: (dir: string) => applySelection(dir, false),
  };
}
