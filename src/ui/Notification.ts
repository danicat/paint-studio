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
  createToastRegion,
  type ToastRegionHandle,
  type ToastTone,
} from '@danicat/mcp-app-kit-ui/feedback';
import { formatPathWithSlashBreaks } from '@danicat/mcp-app-kit-ui/file-picker';
import { announceStudioStatus } from './a11y.ts';
import { ICONS } from './icons.ts';

export interface FileNotFoundOptions {
  displayName: string;
  filePath: string;
  onOpenBlankCanvas: () => void;
}

export class NotificationManager {
  private static toastRegion: ToastRegionHandle | null = null;
  private static toastRegionDoc: Document | null = null;

  private static getToastRegion(): ToastRegionHandle | null {
    if (typeof document === 'undefined' || typeof document.createElementNS !== 'function') {
      return null;
    }
    if (!this.toastRegion || this.toastRegionDoc !== document) {
      this.toastRegion?.destroy();
      this.toastRegion = createToastRegion({
        document,
        ariaLabel: 'Notifications',
      });
      this.toastRegionDoc = document;
    }
    return this.toastRegion;
  }

  public static show(
    message: string,
    type: 'info' | 'success' | 'error' = 'info',
    duration = 4000,
    detail?: string
  ): void {
    const tone: ToastTone = type === 'error' ? 'danger' : type;
    const region = this.getToastRegion();
    if (region) {
      region.show({
        tone,
        title: detail ? message : undefined,
        message: detail || message,
        durationMs: type === 'error' ? 0 : duration,
      });
    }
    announceStudioStatus(detail ? `${message}: ${detail}` : message);
  }

  public static error(message: string, detail?: string): void {
    console.error('[NotificationManager Error]', message, detail || '');
    this.show(message, 'error', 0, detail);
  }

  public static success(message: string): void {
    this.show(message, 'success', 3500);
  }

  public static info(message: string, duration = 3000): void {
    this.show(message, 'info', duration);
  }

  public static clearToasts(): void {
    this.toastRegion?.clear();
  }

  public static fileNotFound(options: FileNotFoundOptions): void {
    console.warn('[Paint Studio] File not found:', options.filePath);

    this.clearToasts();

    document.getElementById('fatal-error-overlay')?.remove();
    document.getElementById('file-not-found-overlay')?.remove();

    const overlay = document.createElement('div');
    overlay.id = 'file-not-found-overlay';
    overlay.className = 'modal-overlay file-not-found-overlay';
    overlay.setAttribute('role', 'alertdialog');
    overlay.setAttribute('aria-modal', 'true');

    const card = document.createElement('div');
    card.className = 'file-not-found-card';

    const iconEl = document.createElement('div');
    iconEl.className = 'file-not-found-icon';
    iconEl.innerHTML = ICONS.fileMissing;

    const headingEl = document.createElement('h2');
    headingEl.className = 'file-not-found-title';
    headingEl.textContent = 'File Not Found';

    const descEl = document.createElement('p');
    descEl.className = 'file-not-found-desc';
    descEl.textContent = `"${options.displayName}" no longer exists at this location. It may have been moved, renamed, or cleaned up after a temporary task.`;

    const pathEl = document.createElement('pre');
    pathEl.className = 'file-not-found-path';
    if (typeof document.createTextNode === 'function') {
      pathEl.appendChild(formatPathWithSlashBreaks(options.filePath, document));
    } else {
      pathEl.textContent = options.filePath;
    }

    const actionsEl = document.createElement('div');
    actionsEl.className = 'file-not-found-actions';

    const blankBtn = document.createElement('button');
    blankBtn.id = 'file-not-found-blank-btn';
    blankBtn.type = 'button';
    blankBtn.className = 'btn btn-primary';
    blankBtn.textContent = 'Open Blank Canvas';

    let dismissed = false;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        openBlank();
      }
    };

    const openBlank = () => {
      if (dismissed) return;
      dismissed = true;
      window.removeEventListener('keydown', onKeyDown);
      overlay.remove();
      options.onOpenBlankCanvas();
    };

    blankBtn.addEventListener('click', openBlank);
    window.addEventListener('keydown', onKeyDown);

    actionsEl.appendChild(blankBtn);
    card.appendChild(iconEl);
    card.appendChild(headingEl);
    card.appendChild(descEl);
    card.appendChild(pathEl);
    card.appendChild(actionsEl);
    overlay.appendChild(card);

    document.body.appendChild(overlay);
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => blankBtn.focus());
    }
  }

  public static fatal(title: string, error: unknown, context?: string): void {
    console.error('[FATAL]', title, error, context ?? '');

    this.clearToasts();

    document.getElementById('fatal-error-overlay')?.remove();
    document.getElementById('file-not-found-overlay')?.remove();

    const overlay = document.createElement('div');
    overlay.id = 'fatal-error-overlay';
    overlay.className = 'modal-overlay fatal-error-overlay';
    overlay.setAttribute('role', 'alertdialog');
    overlay.setAttribute('aria-modal', 'true');

    const errorMessage =
      error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    const errorStack = error instanceof Error && error.stack ? error.stack : '';

    const iconEl = document.createElement('div');
    iconEl.className = 'fatal-error-icon';
    iconEl.innerHTML = ICONS.alertOctagon;

    const headingEl = document.createElement('h2');
    headingEl.className = 'fatal-error-title';
    headingEl.textContent = title;

    const descEl = document.createElement('p');
    descEl.className = 'fatal-error-desc';
    descEl.textContent = 'Paint Studio stopped to protect your work.';

    overlay.appendChild(iconEl);
    overlay.appendChild(headingEl);
    overlay.appendChild(descEl);

    if (context) {
      const contextEl = document.createElement('div');
      contextEl.className = 'fatal-error-context';
      contextEl.textContent = `Context: ${context}`;
      overlay.appendChild(contextEl);
    }

    const preEl = document.createElement('pre');
    preEl.className = 'fatal-error-pre';
    const normalizedStack =
      errorStack && errorStack.startsWith(errorMessage)
        ? errorStack.slice(errorMessage.length).replace(/^\r?\n/, '')
        : errorStack;
    const detailLines = [
      context ? `[Context] ${context}` : '',
      errorMessage,
      normalizedStack && normalizedStack !== errorMessage ? normalizedStack : '',
    ].filter(Boolean);
    preEl.textContent = detailLines.join('\n\n');
    overlay.appendChild(preEl);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cleanup();
      }
    };

    const cleanup = () => {
      window.removeEventListener('keydown', onKeyDown);
      overlay.remove();
    };

    window.addEventListener('keydown', onKeyDown);

    const actionsEl = document.createElement('div');
    actionsEl.className = 'fatal-error-actions';

    const reloadBtn = document.createElement('button');
    reloadBtn.type = 'button';
    reloadBtn.className = 'btn fatal-reload-btn';
    reloadBtn.textContent = 'Reload Application';
    reloadBtn.addEventListener('click', () => {
      window.location.reload();
    });

    const dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'btn btn-outline';
    dismissBtn.textContent = 'Dismiss (Esc)';
    dismissBtn.addEventListener('click', () => {
      cleanup();
    });

    actionsEl.appendChild(reloadBtn);
    actionsEl.appendChild(dismissBtn);
    overlay.appendChild(actionsEl);

    document.body.appendChild(overlay);
  }
}
