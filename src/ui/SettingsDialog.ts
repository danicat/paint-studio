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
  applySettingsPatch,
  getScopedSettingValue,
  isWorkspaceOverridden,
  resetWorkspaceOverrideKey,
  resolveEffectiveSettings,
  type SettingsScope,
  type TwoTierSettingsSnapshot,
} from '@danicat/mcp-app-kit-ui/settings';
import {
  createSettingsDialog,
  renderWorkspaceOverrideIndicator,
  type SettingsDialogHandle,
} from '@danicat/mcp-app-kit-ui/settings-dialog';
import logoSvg from '../../assets/logo.svg?raw';
import {
  DEFAULT_PAINT_STUDIO_PREFERENCES,
  callAppGetSettings,
  callSavePreferences,
  getActiveWorkspace,
  getActiveWorktree,
  getAuthSettings,
  getPreferencesSnapshot,
  getToolbarLayoutMode,
  getUserThemePreference,
  setPreferencesSnapshot,
  setToolbarLayoutMode,
  setUserThemePreference,
  toAuthStatusSnapshot,
  type CanvasPreset,
  type PaintStudioPreferences,
  type ThemePreference,
  type ToolbarLayoutMode,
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

type TieredSettingKey = 'canvasPreset' | 'theme' | 'toolbarLayout';

function workspaceDisplayLabel(workspacePath: string): string {
  const repo = getActiveWorktree()?.repo?.trim();
  if (repo) return repo;
  const trimmed = workspacePath.replace(/[\\/]+$/, '');
  if (!trimmed) return '';
  const segments = trimmed.split(/[\\/]/);
  return segments[segments.length - 1] || trimmed;
}

/**
 * Sole sanctioned `<dialog closedby="any">` Settings modal in Paint Studio,
 * powered by `@danicat/mcp-app-kit-ui/settings-dialog` and two-tier
 * `@danicat/mcp-app-kit-ui/settings` (`General` + `This Workspace`).
 */
export class SettingsDialog {
  private readonly handle: SettingsDialogHandle;
  private readonly options: SettingsDialogOptions;
  private readonly presetSelect: HTMLSelectElement;
  private readonly themeButtons: HTMLButtonElement[];
  private readonly toolbarLayoutButtons: HTMLButtonElement[];
  private readonly overrideSlots: Record<TieredSettingKey, HTMLElement>;
  private readonly statusText: HTMLElement;
  private readonly shortcutHandler: (e: KeyboardEvent) => void;
  private snapshot: TwoTierSettingsSnapshot<PaintStudioPreferences>;

  constructor(options: SettingsDialogOptions) {
    this.options = options;
    this.snapshot = getPreferencesSnapshot();

    const initialWorkspace = getActiveWorkspace();
    this.handle = createSettingsDialog({
      title: 'Paint Studio Settings',
      titleId: 'settings-dialog-title',
      bindShortcut: false,
      scopes: {
        workspaceBound: Boolean(initialWorkspace),
        workspaceLabel: workspaceDisplayLabel(initialWorkspace),
        initialScope: 'global',
        onScopeChange: () => {
          this.renderForActiveScope();
        },
      },
      onOpen: () => {
        this.syncOnOpen();
      },
    });
    this.handle.dialog.id = 'paint-studio-settings-dialog';

    // Shadow-DOM styles for Paint Studio's header brand mark and sticky footer inside the dialog shell
    if (this.handle.shadowRoot) {
      const shadowStyle = document.createElement('style');
      shadowStyle.textContent = `
        .settings-title-wrap {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          min-width: 0;
        }
        .brand-logo {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 24px;
          height: 24px;
          border-radius: 6px;
          flex-shrink: 0;
          overflow: visible;
        }
        .brand-logo svg {
          width: 22px;
          height: 22px;
          display: block;
          overflow: visible;
        }
        .settings-footer {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 12px 20px;
          background-color: var(--ui-surface);
          border-top: var(--ui-border-width) solid var(--ui-border-subtle);
          flex-shrink: 0;
          font-family: var(--ui-font-sans);
          font-size: 12px;
          color: var(--ui-text-secondary);
        }
        .settings-save-status {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          color: var(--ui-text-secondary);
          min-width: 0;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .settings-save-status svg {
          width: 14px;
          height: 14px;
          flex-shrink: 0;
        }
      `;
      this.handle.shadowRoot.appendChild(shadowStyle);
    }

    this.shortcutHandler = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key !== ',') return;
      // Never raise Settings over active App AI Auth, Bind lock, or error overlays
      const authHostOpen = Array.from(document.querySelectorAll('.kit-auth-dialog-host')).some(
        (host) => Boolean(host.shadowRoot?.querySelector('dialog[open]'))
      );
      if (
        authHostOpen ||
        document.querySelector(
          '.kit-auth-host:not([hidden]), .kit-auth-setup:not([hidden]), .kit-bind-overlay-host:not([hidden]), [data-kit-bind-locked="true"], .modal-overlay'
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

    // App AI authentication card (mounted at top of body by kit)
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
      <div class="settings-row-group">
        <label class="settings-row">
          <span>Default new canvas size</span>
          <select id="settings-canvas-preset" class="select-box settings-preset-select">
            ${CANVAS_PRESETS.map((p) => `<option value="${p.value}">${p.label}</option>`).join('')}
          </select>
        </label>
        <div id="settings-override-canvasPreset" class="settings-override-slot"></div>
      </div>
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
      <div class="settings-row-group">
        <div class="settings-row">
          <span>Theme</span>
          <div class="seg-control" role="group" aria-label="Theme preference">
            <button type="button" class="seg-btn" data-theme-pref="host" aria-pressed="true">Follow Host</button>
            <button type="button" class="seg-btn" data-theme-pref="light" aria-pressed="false">Light</button>
            <button type="button" class="seg-btn" data-theme-pref="dark" aria-pressed="false">Dark</button>
          </div>
        </div>
        <div id="settings-override-theme" class="settings-override-slot"></div>
      </div>
      <div class="settings-row-group">
        <div class="settings-row">
          <span>Tool options bar</span>
          <div class="seg-control" role="group" aria-label="Tool options bar layout">
            <button type="button" class="seg-btn" data-toolbar-layout="wrap" aria-pressed="true">Wrap</button>
            <button type="button" class="seg-btn" data-toolbar-layout="scroll" aria-pressed="false">Scroll</button>
          </div>
        </div>
        <div id="settings-override-toolbarLayout" class="settings-override-slot"></div>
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
    this.toolbarLayoutButtons = Array.from(
      appearanceCard.querySelectorAll<HTMLButtonElement>('[data-toolbar-layout]')
    );
    this.overrideSlots = {
      canvasPreset: canvasCard.querySelector('#settings-override-canvasPreset') as HTMLElement,
      theme: appearanceCard.querySelector('#settings-override-theme') as HTMLElement,
      toolbarLayout: appearanceCard.querySelector('#settings-override-toolbarLayout') as HTMLElement,
    };
    this.statusText = footer.querySelector('#settings-save-status-text') as HTMLElement;

    this.presetSelect.addEventListener('change', () => {
      const val = this.presetSelect.value as CanvasPreset;
      void this.updateTieredSetting('canvasPreset', val);
    });

    for (const btn of this.themeButtons) {
      btn.addEventListener('click', () => {
        const pref = btn.dataset.themePref as ThemePreference;
        void this.updateTieredSetting('theme', pref);
      });
    }

    for (const btn of this.toolbarLayoutButtons) {
      btn.addEventListener('click', () => {
        const layout = btn.dataset.toolbarLayout as ToolbarLayoutMode;
        void this.updateTieredSetting('toolbarLayout', layout);
      });
    }

    footer.querySelector('#settings-done-btn')?.addEventListener('click', () => {
      this.close();
    });
  }

  private applyEffectiveUiPreferences(effective: PaintStudioPreferences): void {
    const theme = effective.theme ?? 'host';
    setUserThemePreference(theme);
    const layout = effective.toolbarLayout ?? 'wrap';
    setToolbarLayoutMode(layout);
  }

  private async updateTieredSetting<K extends TieredSettingKey>(
    key: K,
    value: PaintStudioPreferences[K]
  ): Promise<void> {
    const scope: SettingsScope = this.handle.getScope();
    this.snapshot = applySettingsPatch(this.snapshot, scope, { [key]: value });
    setPreferencesSnapshot(this.snapshot);
    this.applyEffectiveUiPreferences(this.snapshot.effective);
    this.renderForActiveScope();

    const savedLabel = scope === 'workspace' ? 'Saved for workspace' : 'Saved';
    if (typeof window === 'undefined' || window.parent === window) {
      this.statusText.textContent = savedLabel;
      return;
    }

    try {
      await callSavePreferences(
        { [key]: value },
        {
          scope,
          workspace: getActiveWorkspace() || undefined,
        }
      );
      this.snapshot = getPreferencesSnapshot();
      this.applyEffectiveUiPreferences(this.snapshot.effective);
      this.renderForActiveScope();
      this.statusText.textContent = savedLabel;
    } catch (err: unknown) {
      NotificationManager.error(
        'Failed to Save Setting',
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  private async resetWorkspaceKey(key: TieredSettingKey): Promise<void> {
    if (!this.snapshot.workspaceBound) return;
    this.snapshot = resetWorkspaceOverrideKey(this.snapshot, key);
    setPreferencesSnapshot(this.snapshot);
    this.applyEffectiveUiPreferences(this.snapshot.effective);
    this.renderForActiveScope();

    if (typeof window === 'undefined' || window.parent === window) {
      this.statusText.textContent = 'Reset to General';
      return;
    }

    try {
      await callSavePreferences(
        { [key]: null },
        {
          scope: 'workspace',
          workspace: getActiveWorkspace() || undefined,
        }
      );
      this.snapshot = getPreferencesSnapshot();
      this.applyEffectiveUiPreferences(this.snapshot.effective);
      this.renderForActiveScope();
      this.statusText.textContent = 'Reset to General';
    } catch (err: unknown) {
      NotificationManager.error(
        'Failed to Reset Setting',
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  private syncThemeButtons(activeTheme: ThemePreference): void {
    for (const btn of this.themeButtons) {
      btn.setAttribute('aria-pressed', String(btn.dataset.themePref === activeTheme));
    }
  }

  private syncToolbarLayoutButtons(activeLayout: ToolbarLayoutMode): void {
    for (const btn of this.toolbarLayoutButtons) {
      btn.setAttribute('aria-pressed', String(btn.dataset.toolbarLayout === activeLayout));
    }
  }

  private renderForActiveScope(): void {
    const scope = this.handle.getScope();
    const activePreset =
      (getScopedSettingValue(this.snapshot, scope, 'canvasPreset') as CanvasPreset | undefined) ??
      '800x600';
    const activeTheme =
      (getScopedSettingValue(this.snapshot, scope, 'theme') as ThemePreference | undefined) ??
      getUserThemePreference();
    const activeLayout =
      (getScopedSettingValue(this.snapshot, scope, 'toolbarLayout') as
        | ToolbarLayoutMode
        | undefined) ?? getToolbarLayoutMode();

    this.presetSelect.value = activePreset;
    this.syncThemeButtons(activeTheme);
    this.syncToolbarLayoutButtons(activeLayout);

    for (const key of ['canvasPreset', 'theme', 'toolbarLayout'] as TieredSettingKey[]) {
      const slot = this.overrideSlots[key];
      const overridden = this.snapshot.workspaceBound && isWorkspaceOverridden(this.snapshot, key);
      const indicator = renderWorkspaceOverrideIndicator(overridden, () => {
        void this.resetWorkspaceKey(key);
      });
      slot.replaceChildren(indicator);
    }
  }

  private syncOnOpen(): void {
    const ws = getActiveWorkspace();
    this.handle.setWorkspaceBound(Boolean(ws), workspaceDisplayLabel(ws));

    const latestSnapshot = getPreferencesSnapshot();
    this.snapshot = resolveEffectiveSettings<PaintStudioPreferences>(
      DEFAULT_PAINT_STUDIO_PREFERENCES,
      latestSnapshot.global,
      latestSnapshot.workspace,
      {
        workspaceBound: Boolean(ws),
        globalPath: latestSnapshot.globalPath,
        workspacePath: latestSnapshot.workspacePath,
      }
    );

    this.renderForActiveScope();
    this.statusText.textContent = 'Saved';
    this.refreshAuthCard();

    // Refresh App AI authentication status live from ${PLUGIN_DATA}/.env when connected to an MCP host
    if (typeof window !== 'undefined' && window.parent !== window) {
      void callAppGetSettings()
        .then((fresh) => {
          if (this.handle.dialog.open) {
            this.handle.renderAIAuthCard(toAuthStatusSnapshot(fresh), () => {
              void this.options.onOpenConfigureAi();
            });
          }
        })
        .catch(() => {});
    }
  }

  public setWorkspaceBound(bound: boolean, workspaceLabel?: string): void {
    const label = workspaceLabel ?? workspaceDisplayLabel(getActiveWorkspace());
    this.handle.setWorkspaceBound(bound, label);
    const latestSnapshot = getPreferencesSnapshot();
    this.snapshot = resolveEffectiveSettings<PaintStudioPreferences>(
      DEFAULT_PAINT_STUDIO_PREFERENCES,
      latestSnapshot.global,
      bound ? latestSnapshot.workspace : {},
      {
        workspaceBound: bound,
        globalPath: latestSnapshot.globalPath,
        workspacePath: bound ? latestSnapshot.workspacePath : '',
      }
    );
    if (this.handle.dialog.open) {
      this.renderForActiveScope();
    }
  }

  public refreshAuthCard(): void {
    this.handle.renderAIAuthCard(toAuthStatusSnapshot(getAuthSettings()), () => {
      void this.options.onOpenConfigureAi();
    });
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
