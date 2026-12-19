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

import logoSvg from '../../assets/logo.svg?raw';
import {
  callAppGetSettings,
  callSavePreferences,
  getAppState,
  getAuthSettings,
  getUserThemePreference,
  setUserThemePreference,
  type AuthSettingsState,
  type CanvasPreset,
  type ThemePreference,
} from '../utils/api.ts';
import { ICONS } from './icons.ts';
import { NotificationManager } from './Notification.ts';

export interface SettingsDialogOptions {
  onOpenConfigureAi: () => void | Promise<void>;
}

const CANVAS_PRESETS: Array<{ value: CanvasPreset; label: string }> = [
  { value: '800x600', label: '800 × 600' },
  { value: '1024x768', label: '1024 × 768' },
  { value: '1280x720', label: '1280 × 720 (16:9)' },
  { value: '1024x1024', label: '1024 × 1024' },
  { value: '1920x1080', label: '1920 × 1080' },
];

function isPointInsideRect(x: number, y: number, rect: DOMRect): boolean {
  return (
    rect.top <= y &&
    y <= rect.top + rect.height &&
    rect.left <= x &&
    x <= rect.left + rect.width
  );
}

/**
 * Sole sanctioned `<dialog closedby="any">` popup in Paint Studio.
 *
 * Covers:
 * - AI Authentication summary card + "Configure AI support" action
 * - Canvas defaults (default new canvas size)
 * - Appearance (Theme override: Follow Host | Light | Dark)
 */
export class SettingsDialog {
  private dialog: HTMLDialogElement | null = null;
  private options: SettingsDialogOptions;

  constructor(options: SettingsDialogOptions) {
    this.options = options;
  }

  public open(): void {
    this.close();

    const state = getAppState();
    const prefs = state?.preferences;
    const initialSettings = getAuthSettings();

    const activeTheme: ThemePreference = prefs?.theme ?? getUserThemePreference();
    const activePreset: CanvasPreset = prefs?.canvasPreset ?? '800x600';

    const dialog = document.createElement('dialog');
    dialog.id = 'paint-studio-settings-dialog';
    dialog.className = 'settings-dialog';
    dialog.setAttribute('closedby', 'any');
    dialog.setAttribute('aria-labelledby', 'settings-dialog-title');

    const dialogLogoSvg = logoSvg.replaceAll('ps-sticker-halo', 'ps-sticker-halo-settings');

    dialog.innerHTML = `
      <div class="settings-header">
        <div class="settings-title-wrap">
          <span class="brand-logo">${dialogLogoSvg}</span>
          <h2 id="settings-dialog-title" style="font-size:14px;font-weight:600;margin:0;">Paint Studio Settings</h2>
        </div>
        <button type="button" id="settings-close-btn" class="icon-btn" title="Close (Esc)" aria-label="Close settings">
          ${ICONS.close}
        </button>
      </div>

      <div class="settings-body">
        <section class="settings-section" aria-label="AI Authentication">
          <div class="settings-section-title">AI Authentication</div>
          <div class="settings-auth-card">
            <div class="settings-auth-card-header">
              <span>Gemini</span>
              <span id="settings-auth-pill" class="auth-status-pill"></span>
            </div>
            <p id="settings-auth-detail" class="settings-auth-detail"></p>
            <div class="settings-auth-actions">
              <button type="button" id="settings-configure-ai-btn" class="btn btn-xs btn-outline">Configure AI support</button>
            </div>
          </div>
        </section>

        <section class="settings-section" aria-label="Canvas settings">
          <div class="settings-section-title">Canvas</div>

          <label class="settings-row">
            <span>Default new canvas size</span>
            <select id="settings-canvas-preset" class="select-box" style="font-family:var(--ui-font-mono);font-size:11px;">
              ${CANVAS_PRESETS.map((p) => `<option value="${p.value}">${p.label}</option>`).join('')}
            </select>
          </label>
        </section>

        <section class="settings-section" aria-label="Appearance settings">
          <div class="settings-section-title">Appearance</div>
          <div class="settings-row">
            <span>Theme</span>
            <div class="seg-control" role="group" aria-label="Theme preference">
              <button type="button" class="seg-btn" data-theme-pref="host" aria-pressed="${activeTheme === 'host'}">Follow Host</button>
              <button type="button" class="seg-btn" data-theme-pref="light" aria-pressed="${activeTheme === 'light'}">Light</button>
              <button type="button" class="seg-btn" data-theme-pref="dark" aria-pressed="${activeTheme === 'dark'}">Dark</button>
            </div>
          </div>
        </section>
      </div>

      <div class="settings-footer">
        <span id="settings-save-status" class="settings-save-status">
          ${ICONS.check}
          <span id="settings-save-status-text">Saved</span>
        </span>
        <button type="button" id="settings-done-btn" class="btn btn-sm btn-primary">Done</button>
      </div>
    `;

    document.body.appendChild(dialog);
    this.dialog = dialog;

    const authPill = dialog.querySelector('#settings-auth-pill') as HTMLElement;
    const authDetail = dialog.querySelector('#settings-auth-detail') as HTMLElement;
    const configureAiBtn = dialog.querySelector('#settings-configure-ai-btn') as HTMLButtonElement;
    const presetSelect = dialog.querySelector('#settings-canvas-preset') as HTMLSelectElement;
    const statusText = dialog.querySelector('#settings-save-status-text') as HTMLElement;

    const renderAuthStatus = (settings: AuthSettingsState | null | undefined) => {
      authPill.classList.remove('is-ok', 'is-warn', 'is-error');
      if (!settings) {
        authPill.textContent = 'Checking...';
        authDetail.textContent = '';
        return;
      }
      if (settings.auth.configured && settings.auth.backend === 'gemini_enterprise') {
        authPill.classList.add('is-ok');
        authPill.textContent = 'Enterprise / ADC';
      } else if (settings.auth.configured && settings.auth.backend === 'gemini_api') {
        authPill.classList.add('is-ok');
        authPill.textContent = 'API Key';
      } else {
        authPill.classList.add('is-warn');
        authPill.textContent = 'Not configured';
      }
      authDetail.textContent = settings.auth.detail || '';
    };

    renderAuthStatus(initialSettings);
    presetSelect.value = activePreset;

    // Refresh AI authentication status live from ${PLUGIN_DATA}/.env
    void callAppGetSettings()
      .then((fresh) => {
        if (this.dialog === dialog) {
          renderAuthStatus(fresh);
        }
      })
      .catch(() => {});

    const setSavedStatus = (label: string) => {
      statusText.textContent = label;
    };

    const persistPatch = async (
      patch: Parameters<typeof callSavePreferences>[0],
      savedLabel: string
    ) => {
      try {
        await callSavePreferences(patch);
        setSavedStatus(savedLabel);
      } catch (err: unknown) {
        NotificationManager.error(
          'Failed to Save Setting',
          err instanceof Error ? err.message : String(err)
        );
      }
    };

    presetSelect.addEventListener('change', () => {
      const val = presetSelect.value as CanvasPreset;
      void persistPatch({ canvasPreset: val }, 'Saved');
    });

    dialog.querySelectorAll<HTMLButtonElement>('[data-theme-pref]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pref = btn.dataset.themePref as ThemePreference;
        dialog.querySelectorAll<HTMLButtonElement>('[data-theme-pref]').forEach((b) => {
          b.setAttribute('aria-pressed', String(b === btn));
        });
        setUserThemePreference(pref);
        void persistPatch({ theme: pref }, 'Saved');
      });
    });

    const finalizeClose = () => {
      if (this.dialog === dialog) {
        this.dialog = null;
      }
      if (dialog.open) {
        dialog.close();
      }
      dialog.remove();
    };

    configureAiBtn.addEventListener('click', () => {
      finalizeClose();
      void this.options.onOpenConfigureAi();
    });

    dialog.querySelector('#settings-close-btn')?.addEventListener('click', finalizeClose);
    dialog.querySelector('#settings-done-btn')?.addEventListener('click', finalizeClose);
    dialog.addEventListener('close', finalizeClose);

    // Safe light-dismiss fallback for browsers without native closedby="any"
    if (typeof HTMLDialogElement !== 'undefined' && !('closedBy' in HTMLDialogElement.prototype)) {
      let backdropPointerDown = false;
      dialog.addEventListener('pointerdown', (event) => {
        if (event.target !== dialog) {
          backdropPointerDown = false;
          return;
        }
        backdropPointerDown = !isPointInsideRect(
          event.clientX,
          event.clientY,
          dialog.getBoundingClientRect()
        );
      });
      dialog.addEventListener('pointerup', (event) => {
        const startedOnBackdrop = backdropPointerDown;
        backdropPointerDown = false;
        if (!startedOnBackdrop || event.target !== dialog) return;
        if (!isPointInsideRect(event.clientX, event.clientY, dialog.getBoundingClientRect())) {
          finalizeClose();
        }
      });
    }

    dialog.showModal();
  }

  public close(): void {
    if (this.dialog) {
      const d = this.dialog;
      this.dialog = null;
      if (d.open) d.close();
      d.remove();
    }
  }
}
