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
import { syncHostThemeAttribute } from '@danicat/mcp-app-kit-ui/theme';
import { announceStudioStatus } from './a11y.ts';
import { ICONS } from './icons.ts';

const NOTIFICATION_OVERLAY_SHADOW_CSS = `
:host {
  position: fixed;
  inset: 0;
  z-index: 10000;
  display: block;
}
:host(.ps-fatal-overlay-host) {
  z-index: 1000000;
}
.modal-overlay {
  position: fixed;
  inset: 0;
  background: var(--ui-backdrop, rgba(15, 23, 42, 0.56));
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  font-family: var(--ui-font-sans, system-ui, -apple-system, sans-serif);
  color: var(--ui-text-primary, var(--ui-text, #0f172a));
}
.file-not-found-card {
  width: min(400px, calc(100% - 24px));
  padding: 20px;
  border-radius: var(--ui-radius-lg, 12px);
  border: 1px solid var(--ui-outline, #cbd5e1);
  background: var(--ui-surface-highest, var(--ui-card-bg, #ffffff));
  box-shadow: var(--ui-shadow-lg, 0 8px 24px rgba(0, 0, 0, 0.28));
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 10px;
}
.file-not-found-icon {
  width: 40px;
  height: 40px;
  border-radius: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--ui-surface-container, var(--ui-surface, #f4f6f9));
  border: 1px solid var(--ui-outline-subtle, #e2e8f0);
  color: var(--ui-text-secondary, #475569);
}
.file-not-found-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: var(--ui-text-primary, var(--ui-text, #0f172a));
}
.file-not-found-desc {
  margin: 0;
  font-size: 12px;
  color: var(--ui-text-secondary, #475569);
  line-height: 1.45;
}
.file-not-found-path {
  margin: 0;
  width: 100%;
  box-sizing: border-box;
  padding: 8px;
  border-radius: 7px;
  border: 1px solid var(--ui-outline-subtle, #e2e8f0);
  background: var(--ui-bg, #ffffff);
  color: var(--ui-text-muted, #64748b);
  font-family: var(--ui-font-mono, ui-monospace, monospace);
  font-size: 11px;
  text-align: left;
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 84px;
  overflow-y: auto;
  user-select: text;
}
.file-not-found-actions,
.fatal-error-actions {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 8px;
}
.fatal-error-overlay {
  flex-direction: column;
  text-align: center;
  background: var(--ui-bg, #ffffff);
  color: var(--ui-text-primary, var(--ui-text, #0f172a));
}
.fatal-error-icon {
  color: var(--ui-danger, #b91c1c);
  margin-bottom: 10px;
}
.fatal-error-title {
  margin: 0 0 6px;
  font-size: 18px;
  font-weight: 700;
  color: var(--ui-danger, #b91c1c);
}
.fatal-error-desc {
  margin: 0 0 12px;
  font-size: 13px;
  color: var(--ui-text-secondary, #475569);
  max-width: 460px;
}
.fatal-error-context {
  font-size: 12px;
  color: var(--ui-danger, #b91c1c);
  font-weight: 600;
  margin-bottom: 10px;
}
.fatal-error-details {
  width: min(560px, 92%);
  margin: 0 0 14px;
  text-align: left;
}
.fatal-error-summary {
  cursor: pointer;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-secondary, #475569);
  user-select: none;
  padding: 4px 2px;
}
.fatal-error-summary:focus-visible {
  outline: 2px solid var(--ui-accent, #4f46e5);
  outline-offset: 2px;
  border-radius: 4px;
}
.fatal-error-pre {
  margin: 6px 0 0;
  background: var(--ui-surface-container, var(--ui-surface, #f4f6f9));
  border: 1px solid var(--ui-danger-border, #fecaca);
  color: var(--ui-danger, #b91c1c);
  padding: 10px 12px;
  border-radius: 8px;
  font-family: var(--ui-font-mono, ui-monospace, monospace);
  font-size: 11px;
  max-height: 180px;
  overflow: auto;
  text-align: left;
  white-space: pre-wrap;
  word-break: break-word;
  user-select: text;
}
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  padding: 7px 12px;
  border-radius: 7px;
  border: 1px solid var(--ui-outline, #cbd5e1);
  background-color: var(--ui-card-bg, #ffffff);
  color: var(--ui-text-primary, var(--ui-text, #0f172a));
  cursor: pointer;
  line-height: 1.2;
}
.btn:focus-visible {
  outline: 2px solid var(--ui-accent, #4f46e5);
  outline-offset: 1px;
}
.btn-primary {
  background-color: var(--ui-accent, #4f46e5);
  border-color: transparent;
  color: var(--ui-on-accent, var(--ui-accent-fg, #ffffff));
  font-weight: 600;
}
.btn-outline {
  background: transparent;
  border-color: var(--ui-outline, #cbd5e1);
  color: var(--ui-text-primary, var(--ui-text, #0f172a));
}
.fatal-reload-btn {
  background: var(--ui-danger, #b91c1c);
  color: var(--ui-on-accent, var(--ui-accent-fg, #ffffff));
  border-color: var(--ui-danger-hover, #991b1b);
  font-weight: 600;
}
`;

function createShadowOverlayHost(
  hostId: string,
  extraClass = ''
): { host: HTMLDivElement; mountRoot: HTMLElement | ShadowRoot; detachTheme: () => void } {
  const host = document.createElement('div');
  host.id = hostId;
  host.className = extraClass ? `ps-overlay-host ${extraClass}` : 'ps-overlay-host';
  let mountRoot: HTMLElement | ShadowRoot = host;
  if (typeof host.attachShadow === 'function') {
    const shadow = host.attachShadow({ mode: 'open' });
    const styleEl = document.createElement('style');
    styleEl.textContent = NOTIFICATION_OVERLAY_SHADOW_CSS;
    shadow.appendChild(styleEl);
    mountRoot = shadow;
  }
  const detachTheme = syncHostThemeAttribute(host, document);
  return { host, mountRoot, detachTheme };
}

export interface FileNotFoundOptions {
  displayName: string;
  filePath: string;
  onOpenBlankCanvas: () => void;
}

export class NotificationManager {
  private static toastRegion: ToastRegionHandle | null = null;
  private static toastRegionDoc: Document | null = null;
  private static dockObserver: ResizeObserver | null = null;

  private static computeAgentDockClearancePx(): number {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') {
      return 0;
    }
    const dock = document.getElementById('agent-dock');
    if (!dock || dock.hidden) {
      return 0;
    }
    if (typeof dock.getBoundingClientRect !== 'function') {
      return 0;
    }
    const rect = dock.getBoundingClientRect();
    if (!rect || !Number.isFinite(rect.height) || rect.height <= 0) {
      return 0;
    }
    return Math.ceil(rect.height) + 8;
  }

  public static syncToastBottomOffset(): void {
    if (!this.toastRegion) return;
    this.toastRegion.setBottomOffset(this.computeAgentDockClearancePx());
  }

  private static observeAgentDock(): void {
    this.dockObserver?.disconnect();
    this.dockObserver = null;
    if (typeof ResizeObserver !== 'function' || typeof document === 'undefined') {
      return;
    }
    const dock = document.getElementById?.('agent-dock');
    if (!dock) return;
    try {
      const observer = new ResizeObserver(() => {
        this.syncToastBottomOffset();
      });
      observer.observe(dock);
      this.dockObserver = observer;
    } catch {
      // Non-DOM mock element in unit tests
    }
  }

  private static getToastRegion(): ToastRegionHandle | null {
    if (typeof document === 'undefined' || typeof document.createElementNS !== 'function') {
      return null;
    }
    if (!this.toastRegion || this.toastRegionDoc !== document) {
      this.dockObserver?.disconnect();
      this.dockObserver = null;
      this.toastRegion?.destroy();
      this.toastRegion = createToastRegion({
        document,
        ariaLabel: 'Notifications',
        bottomOffsetPx: this.computeAgentDockClearancePx(),
        maxVisible: 3,
      });
      this.toastRegionDoc = document;
      this.observeAgentDock();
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
      region.setBottomOffset(this.computeAgentDockClearancePx());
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

    document.getElementById('fatal-error-overlay-host')?.remove();
    document.getElementById('file-not-found-overlay-host')?.remove();
    document.getElementById('fatal-error-overlay')?.remove();
    document.getElementById('file-not-found-overlay')?.remove();

    const { host, mountRoot, detachTheme } = createShadowOverlayHost('file-not-found-overlay-host');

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
      detachTheme();
      host.remove();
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
    mountRoot.appendChild(overlay);

    document.body.appendChild(host);
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => blankBtn.focus());
    }
  }

  public static fatal(title: string, error: unknown, context?: string): void {
    console.error('[FATAL]', title, error, context ?? '');

    this.clearToasts();

    document.getElementById('fatal-error-overlay-host')?.remove();
    document.getElementById('file-not-found-overlay-host')?.remove();
    document.getElementById('fatal-error-overlay')?.remove();
    document.getElementById('file-not-found-overlay')?.remove();

    const { host, mountRoot, detachTheme } = createShadowOverlayHost(
      'fatal-error-overlay-host',
      'ps-fatal-overlay-host'
    );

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
    descEl.textContent =
      'Paint Studio stopped to protect your work. Reload Paint Studio to recover your session.';

    overlay.appendChild(iconEl);
    overlay.appendChild(headingEl);
    overlay.appendChild(descEl);

    if (context) {
      const contextEl = document.createElement('div');
      contextEl.className = 'fatal-error-context';
      contextEl.textContent = `Context: ${context}`;
      overlay.appendChild(contextEl);
    }

    const detailsEl = document.createElement('details');
    detailsEl.className = 'fatal-error-details';
    const summaryEl = document.createElement('summary');
    summaryEl.className = 'fatal-error-summary';
    summaryEl.textContent = 'Technical details';
    detailsEl.appendChild(summaryEl);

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
    detailsEl.appendChild(preEl);
    overlay.appendChild(detailsEl);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cleanup();
      }
    };

    const cleanup = () => {
      window.removeEventListener('keydown', onKeyDown);
      detachTheme();
      host.remove();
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
    mountRoot.appendChild(overlay);

    document.body.appendChild(host);
  }
}
