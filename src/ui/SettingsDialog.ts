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
  createSettingsDialog,
  type SettingsDialogHandle,
} from '@danicat/mcp-app-kit-ui/settings-dialog';
import logoSvg from '../../assets/logo.svg?raw';
import {
  callAppGetSettings,
  callSavePreferences,
  getAppState,
  getAuthSettings,
  getUserThemePreference,
  setUserThemePreference,
  toAuthStatusSnapshot,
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

/**
 * Sole sanctioned `<dialog closedby="any">` popup in Paint Studio, powered by
 * `@danicat/mcp-app-kit-ui/settings-dialog`.
 *
 * Covers:
 * - AI Authentication summary card + "Configure AI support" action
 * - Canvas defaults (default new canvas size)
 * - Appearance (Theme override: Follow Host | Light | Dark)
 */
export class SettingsDialog {
  private readonly handle: SettingsDialogHandle;
  private readonly options: SettingsDialogOptions;
  private readonly presetSelect: HTMLSelectElement;
  private readonly themeButtons: HTMLButtonElement[];
  private readonly statusText: HTMLElement;
  private readonly shortcutHandler: (e: KeyboardEvent) => void;

  constructor(options: SettingsDialogOptions) {
    this.options = options;

    this.handle = createSettingsDialog({
      title: 'Paint Studio Settings',
      titleId: 'settings-dialog-title',
      mountParent: document.getElementById('app-root') ?? document.body,
      bindShortcut: false,
      onOpen: () => {
        this.syncOnOpen();
      },
    });
    this.handle.dialog.id = 'paint-studio-settings-dialog';

    this.shortcutHandler = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key !== ',') return;
      // Never raise Settings over the mandatory first-launch Auth Gate or error overlays
      if (
        document.querySelector(
          '#auth-setup-root:not([hidden]), .kit-auth-setup:not([hidden]), .modal-overlay'
        )
      ) {
        return;
      }
      e.preventDefault();
      if (this.handle.dialog.open) {
        this.close();
      } else {
        this.open();
      }
    };
    window.addEventListener('keydown', this.shortcutHandler);

    // Brand header with Cat-Verse logo (deduplicated filter ID)
    const headerEl = this.handle.dialog.querySelector('.kit-settings-header');
    const titleEl = this.handle.dialog.querySelector('.kit-settings-title');
    if (headerEl && titleEl) {
      const titleWrap = document.createElement('div');
      titleWrap.className = 'settings-title-wrap';
      const logoSpan = document.createElement('span');
      logoSpan.className = 'brand-logo';
      logoSpan.innerHTML = logoSvg.replaceAll(
        'ps-sticker-halo',
        'ps-sticker-halo-settings'
      );
      titleWrap.appendChild(logoSpan);
      titleWrap.appendChild(titleEl);
      headerEl.prepend(titleWrap);
    }

    // AI Authentication card (mounted at top of body by kit)
    this.handle.renderAIAuthCard(toAuthStatusSnapshot(getAuthSettings()), () => {
      void this.options.onOpenConfigureAi();
    });

    // Canvas defaults card
    const canvasCard = document.createElement('section');
    canvasCard.className = 'kit-settings-card';
    canvasCard.setAttribute('aria-label', 'Canvas settings');
    canvasCard.innerHTML = `
      <div class="kit-settings-card-header">
        <h3 class="kit-settings-card-title">Canvas</h3>
      </div>
      <label class="settings-row">
        <span>Default new canvas size</span>
        <select id="settings-canvas-preset" class="select-box settings-preset-select">
          ${CANVAS_PRESETS.map((p) => `<option value="${p.value}">${p.label}</option>`).join('')}
        </select>
      </label>
    `;
    this.handle.body.appendChild(canvasCard);

    // Appearance card
    const appearanceCard = document.createElement('section');
    appearanceCard.className = 'kit-settings-card';
    appearanceCard.setAttribute('aria-label', 'Appearance settings');
    appearanceCard.innerHTML = `
      <div class="kit-settings-card-header">
        <h3 class="kit-settings-card-title">Appearance</h3>
      </div>
      <div class="settings-row">
        <span>Theme</span>
        <div class="seg-control" role="group" aria-label="Theme preference">
          <button type="button" class="seg-btn" data-theme-pref="host" aria-pressed="true">Follow Host</button>
          <button type="button" class="seg-btn" data-theme-pref="light" aria-pressed="false">Light</button>
          <button type="button" class="seg-btn" data-theme-pref="dark" aria-pressed="false">Dark</button>
        </div>
      </div>
    `;
    this.handle.body.appendChild(appearanceCard);

    // Compact footer with save confirmation & Done button
    const footer = document.createElement('footer');
    footer.className = 'settings-footer';
    footer.innerHTML = `
      <span id="settings-save-status" class="settings-save-status">
        ${ICONS.check}
        <span id="settings-save-status-text">Saved</span>
      </span>
      <button type="button" id="settings-done-btn" class="kit-btn kit-btn-primary">Done</button>
    `;
    this.handle.dialog.querySelector('.kit-settings-shell')?.appendChild(footer);

    this.presetSelect = canvasCard.querySelector('#settings-canvas-preset') as HTMLSelectElement;
    this.themeButtons = Array.from(
      appearanceCard.querySelectorAll<HTMLButtonElement>('[data-theme-pref]')
    );
    this.statusText = footer.querySelector('#settings-save-status-text') as HTMLElement;

    const persistPatch = async (
      patch: Parameters<typeof callSavePreferences>[0],
      savedLabel: string
    ) => {
      try {
        await callSavePreferences(patch);
        this.statusText.textContent = savedLabel;
      } catch (err: unknown) {
        NotificationManager.error(
          'Failed to Save Setting',
          err instanceof Error ? err.message : String(err)
        );
      }
    };

    this.presetSelect.addEventListener('change', () => {
      const val = this.presetSelect.value as CanvasPreset;
      void persistPatch({ canvasPreset: val }, 'Saved');
    });

    for (const btn of this.themeButtons) {
      btn.addEventListener('click', () => {
        const pref = btn.dataset.themePref as ThemePreference;
        this.syncThemeButtons(pref);
        setUserThemePreference(pref);
        void persistPatch({ theme: pref }, 'Saved');
      });
    }

    footer.querySelector('#settings-done-btn')?.addEventListener('click', () => {
      this.close();
    });
  }

  private syncThemeButtons(activeTheme: ThemePreference): void {
    for (const btn of this.themeButtons) {
      btn.setAttribute('aria-pressed', String(btn.dataset.themePref === activeTheme));
    }
  }

  private syncOnOpen(): void {
    const prefs = getAppState()?.preferences;
    const activeTheme: ThemePreference = prefs?.theme ?? getUserThemePreference();
    const activePreset: CanvasPreset = prefs?.canvasPreset ?? '800x600';

    this.presetSelect.value = activePreset;
    this.syncThemeButtons(activeTheme);
    this.statusText.textContent = 'Saved';

    const onConfigure = () => {
      void this.options.onOpenConfigureAi();
    };
    this.handle.renderAIAuthCard(toAuthStatusSnapshot(getAuthSettings()), onConfigure);

    // Refresh AI authentication status live from ${PLUGIN_DATA}/.env
    void callAppGetSettings()
      .then((fresh) => {
        if (this.handle.dialog.open) {
          this.handle.renderAIAuthCard(toAuthStatusSnapshot(fresh), onConfigure);
        }
      })
      .catch(() => {});
  }

  public open(): void {
    this.handle.open();
  }

  public close(): void {
    this.handle.close();
  }

  public destroy(): void {
    window.removeEventListener('keydown', this.shortcutHandler);
    this.handle.destroy();
  }
}
