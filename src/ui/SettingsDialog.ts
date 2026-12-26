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
  createModelSelector,
  type ModelSelectorHandle,
  type ModelSelectorSnapshot,
  type ModelTestResult,
} from '@danicat/mcp-app-kit-ui/model-picker';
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
import {
  createToolbarLayoutSetting,
  type ToolbarLayout,
  type ToolbarLayoutSettingHandle,
  type ToolbarLayoutSnapshot,
} from '@danicat/mcp-app-kit-ui/toolbar';
import logoSvg from '../../assets/logo.svg?raw';
import {
  AI_MODEL_PRESETS,
  DEFAULT_AI_MODEL,
  DEFAULT_PAINT_STUDIO_PREFERENCES,
  callAppGetSettings,
  callSavePreferences,
  callTestModel,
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
} from '../utils/api.ts';
import { ICONS } from './icons.ts';
import { getDefaultModalStack } from './Modal.ts';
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

type TieredSettingKey = 'canvasPreset' | 'theme' | 'toolbarLayout' | 'refineModel';
type ManualOverrideKey = 'canvasPreset' | 'theme';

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
  private readonly modelSelector: ModelSelectorHandle;
  private readonly toolbarLayoutSetting: ToolbarLayoutSettingHandle;
  private readonly presetSelect: HTMLSelectElement;
  private readonly themeButtons: HTMLButtonElement[];
  private readonly overrideSlots: Record<ManualOverrideKey, HTMLElement>;
  private readonly statusContainer: HTMLElement;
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
      modalStack: getDefaultModalStack(),
      scopes: {
        workspaceBound: Boolean(initialWorkspace),
        workspaceLabel: workspaceDisplayLabel(initialWorkspace),
        initialScope: 'global',
        onScopeChange: (scope) => {
          this.modelSelector.setScope(scope);
          this.toolbarLayoutSetting.setScope(scope);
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
        #settings-done-btn {
          margin-left: auto;
        }
      `;
      this.handle.shadowRoot.appendChild(shadowStyle);
    }

    this.shortcutHandler = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key !== ',') return;
      // Never raise Settings over active App AI Auth, File Picker, Bind lock, or error overlays
      const otherDialogOpen = Array.from(
        document.querySelectorAll('.kit-auth-dialog-host, .kit-file-picker-host, .kit-modal-host')
      ).some((host) => Boolean(host.shadowRoot?.querySelector('dialog[open]')));
      if (
        otherDialogOpen ||
        document.querySelector(
          '.kit-auth-host:not([hidden]), .kit-auth-setup:not([hidden]), .kit-bind-overlay-host:not([hidden]), [data-kit-bind-locked="true"], .modal-overlay, .ps-overlay-host'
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

    // Shared App AI Model Picker (@danicat/mcp-app-kit-ui/model-picker)
    this.modelSelector = createModelSelector({
      title: 'App AI Model',
      description: 'Used by Gemini Refine. Pick a preset or enter any custom Gemini model ID.',
      defaultModel: DEFAULT_AI_MODEL,
      presets: AI_MODEL_PRESETS,
      scope: this.handle.getScope(),
      snapshot: this.buildModelSnapshot(),
      onSave: async (modelId, scope) => {
        await this.updateTieredSetting('refineModel', modelId, scope);
      },
      onTest: async (modelId): Promise<ModelTestResult> => {
        return await this.runLiveModelTest(modelId);
      },
      onResetWorkspaceOverride: async () => {
        await this.resetWorkspaceKey('refineModel');
      },
    });
    this.handle.body.appendChild(this.modelSelector.element);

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

    // Appearance card (Theme + shared kit Tool bar layout setting)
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
            <button type="button" class="seg-btn" data-theme-pref="host" aria-pressed="true">System</button>
            <button type="button" class="seg-btn" data-theme-pref="light" aria-pressed="false">Light</button>
            <button type="button" class="seg-btn" data-theme-pref="dark" aria-pressed="false">Dark</button>
          </div>
        </div>
        <div id="settings-override-theme" class="settings-override-slot"></div>
      </div>
    `;

    this.toolbarLayoutSetting = createToolbarLayoutSetting({
      label: 'Tool bar layout',
      bare: true,
      defaultLayout: 'wrap',
      scope: this.handle.getScope(),
      snapshot: this.buildToolbarLayoutSnapshot(),
      onChange: async (layout: ToolbarLayout, scope: SettingsScope) => {
        await this.updateTieredSetting('toolbarLayout', layout, scope);
      },
      onResetWorkspaceOverride: async () => {
        await this.resetWorkspaceKey('toolbarLayout');
      },
    });
    appearanceCard.appendChild(this.toolbarLayoutSetting.element);
    this.handle.body.appendChild(appearanceCard);

    // Compact footer with save confirmation (hidden until an edit occurs) & Done button
    const footer = document.createElement('footer');
    footer.className = 'settings-footer';
    footer.innerHTML = `
      <span id="settings-save-status" class="settings-save-status" hidden>
        ${ICONS.check}
        <span id="settings-save-status-text"></span>
      </span>
      <button type="button" id="settings-done-btn" class="kit-btn kit-btn-primary">Done</button>
    `;
    this.handle.dialog.querySelector('.kit-settings-shell')?.appendChild(footer);

    this.presetSelect = canvasCard.querySelector('#settings-canvas-preset') as HTMLSelectElement;
    this.themeButtons = Array.from(
      appearanceCard.querySelectorAll<HTMLButtonElement>('[data-theme-pref]')
    );
    this.overrideSlots = {
      canvasPreset: canvasCard.querySelector('#settings-override-canvasPreset') as HTMLElement,
      theme: appearanceCard.querySelector('#settings-override-theme') as HTMLElement,
    };
    this.statusContainer = footer.querySelector('#settings-save-status') as HTMLElement;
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

    footer.querySelector('#settings-done-btn')?.addEventListener('click', () => {
      this.close();
    });
  }

  private buildModelSnapshot(): ModelSelectorSnapshot {
    const defaultModel =
      (typeof this.snapshot.defaults?.refineModel === 'string' &&
        this.snapshot.defaults.refineModel.trim()) ||
      getAuthSettings()?.model?.trim() ||
      DEFAULT_AI_MODEL;
    const rawGlobal = this.snapshot.global.refineModel ?? this.snapshot.global.aiModel;
    const rawWorkspace = this.snapshot.workspace.refineModel ?? this.snapshot.workspace.aiModel;
    return {
      globalModel:
        typeof rawGlobal === 'string' && rawGlobal.trim() ? rawGlobal.trim() : undefined,
      workspaceModel:
        typeof rawWorkspace === 'string' && rawWorkspace.trim() ? rawWorkspace.trim() : undefined,
      workspaceOverridden:
        this.snapshot.workspaceBound &&
        (isWorkspaceOverridden(this.snapshot, 'refineModel') ||
          isWorkspaceOverridden(this.snapshot, 'aiModel')),
      workspaceBound: this.snapshot.workspaceBound,
      defaultModel,
    };
  }

  private buildToolbarLayoutSnapshot(): ToolbarLayoutSnapshot {
    return {
      globalLayout: this.snapshot.global.toolbarLayout,
      workspaceLayout: this.snapshot.workspace.toolbarLayout,
      workspaceOverridden:
        this.snapshot.workspaceBound && isWorkspaceOverridden(this.snapshot, 'toolbarLayout'),
      workspaceBound: this.snapshot.workspaceBound,
      defaultLayout: 'wrap',
    };
  }

  private async runLiveModelTest(modelId: string): Promise<ModelTestResult> {
    if (typeof window === 'undefined' || window.parent === window) {
      return {
        ok: false,
        message: 'Live model probing requires an active MCP host connection.',
      };
    }
    return await callTestModel(modelId);
  }

  private applyEffectiveUiPreferences(effective: PaintStudioPreferences): void {
    const theme = effective.theme ?? 'host';
    setUserThemePreference(theme);
    const layout = effective.toolbarLayout ?? 'wrap';
    setToolbarLayoutMode(layout);
  }

  private async updateTieredSetting<K extends TieredSettingKey>(
    key: K,
    value: PaintStudioPreferences[K],
    explicitScope?: SettingsScope
  ): Promise<void> {
    const scope: SettingsScope = explicitScope ?? this.handle.getScope();
    this.snapshot = applySettingsPatch(this.snapshot, scope, { [key]: value });
    setPreferencesSnapshot(this.snapshot);
    this.applyEffectiveUiPreferences(this.snapshot.effective);
    this.renderForActiveScope();

    const savedLabel = scope === 'workspace' ? 'Saved for workspace' : 'Saved';
    if (typeof window === 'undefined' || window.parent === window) {
      this.statusText.textContent = savedLabel;
      this.statusContainer.hidden = false;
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
      this.statusContainer.hidden = false;
    } catch (err: unknown) {
      NotificationManager.error(
        'Failed to Save Setting',
        err instanceof Error ? err.message : String(err)
      );
      throw err;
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
      this.statusContainer.hidden = false;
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
      this.statusContainer.hidden = false;
    } catch (err: unknown) {
      NotificationManager.error(
        'Failed to Reset Setting',
        err instanceof Error ? err.message : String(err)
      );
      throw err;
    }
  }

  private syncThemeButtons(activeTheme: ThemePreference): void {
    for (const btn of this.themeButtons) {
      btn.setAttribute('aria-pressed', String(btn.dataset.themePref === activeTheme));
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

    this.presetSelect.value = activePreset;
    this.syncThemeButtons(activeTheme);

    this.modelSelector.setScope(scope);
    this.modelSelector.setSnapshot(this.buildModelSnapshot());

    this.toolbarLayoutSetting.setScope(scope);
    this.toolbarLayoutSetting.setSnapshot(this.buildToolbarLayoutSnapshot());
    if (!this.snapshot.global.toolbarLayout && !this.snapshot.workspace.toolbarLayout) {
      this.toolbarLayoutSetting.setLayout(getToolbarLayoutMode());
    }

    for (const key of ['canvasPreset', 'theme'] as ManualOverrideKey[]) {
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
    this.statusText.textContent = '';
    this.statusContainer.hidden = true;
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

  public syncFromExternalUpdate(): void {
    const ws = getActiveWorkspace();
    const latestSnapshot = getPreferencesSnapshot();
    this.snapshot = resolveEffectiveSettings<PaintStudioPreferences>(
      latestSnapshot.defaults ?? DEFAULT_PAINT_STUDIO_PREFERENCES,
      latestSnapshot.global,
      ws ? latestSnapshot.workspace : {},
      {
        workspaceBound: Boolean(ws),
        globalPath: latestSnapshot.globalPath,
        workspacePath: ws ? latestSnapshot.workspacePath : '',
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
    this.modelSelector.destroy();
    this.toolbarLayoutSetting.destroy();
    this.handle.destroy();
  }
}
