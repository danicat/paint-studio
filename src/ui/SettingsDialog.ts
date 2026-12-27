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
  DEFAULT_AI_MODEL,
  DEFAULT_PAINT_STUDIO_PREFERENCES,
  callAppGetSettings,
  callSavePreferences,
  callTestModel,
  getActiveWorkspace,
  getActiveWorktree,
  getAuthSettings,
  getPreferencesSnapshot,
  getUserThemePreference,
  setPreferencesSnapshot,
  setToolbarLayoutMode,
  setUserThemePreference,
  toAuthStatusSnapshot,
  type CanvasPreset,
  type PaintStudioPreferences,
  type PreferencePatch,
  type ThemePreference,
} from '../utils/api.ts';
import { getDefaultModalStack } from './Modal.ts';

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
type KitThemePreference = 'system' | 'light' | 'dark';

function toKitTheme(pref: ThemePreference): KitThemePreference {
  return pref === 'host' ? 'system' : pref;
}

function fromKitTheme(pref: KitThemePreference): ThemePreference {
  return pref === 'system' ? 'host' : pref;
}

function workspaceDisplayLabel(workspacePath: string): string {
  const repo = getActiveWorktree()?.repo?.trim();
  if (repo) return repo;
  const trimmed = workspacePath.replace(/[\\/]+$/, '');
  if (!trimmed) return '';
  const segments = trimmed.split(/[\\/]/);
  return segments[segments.length - 1] || trimmed;
}

/**
 * Sole sanctioned transactional Settings modal in Paint Studio, powered by
 * `@danicat/mcp-app-kit-ui/settings-dialog` (Pattern A Save/Cancel footer,
 * unsaved-changes guard, live theme preview revert) and two-tier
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
  private readonly shortcutHandler: (e: KeyboardEvent) => void;
  private snapshot: TwoTierSettingsSnapshot<PaintStudioPreferences>;
  private draftPatch: Partial<PaintStudioPreferences> = {};
  private draftResets = new Set<TieredSettingKey>();

  constructor(options: SettingsDialogOptions) {
    this.options = options;
    this.snapshot = getPreferencesSnapshot();

    const initialWorkspace = getActiveWorkspace();
    this.handle = createSettingsDialog({
      title: 'Paint Studio Settings',
      titleId: 'settings-dialog-title',
      bindShortcut: false,
      modalStack: getDefaultModalStack(),
      transactional: true,
      saveLabel: 'Save',
      cancelLabel: 'Cancel',
      closeOnSave: true,
      themePreview: {
        getCurrent: () => toKitTheme(getUserThemePreference()),
        apply: (pref) => {
          setUserThemePreference(fromKitTheme(pref));
        },
      },
      onSave: async () => {
        await this.commitPendingChanges();
      },
      onDiscard: () => {
        this.discardPendingChanges();
      },
      scopes: {
        workspaceBound: Boolean(initialWorkspace),
        workspaceLabel: workspaceDisplayLabel(initialWorkspace),
        initialScope: 'global',
        onScopeChange: () => {
          this.draftPatch = {};
          this.draftResets.clear();
          this.renderForActiveScope();
        },
      },
      onOpen: () => {
        this.syncOnOpen();
      },
      onClose: () => {
        this.applyEffectiveUiPreferences(this.snapshot.effective);
      },
    });
    this.handle.dialog.id = 'paint-studio-settings-dialog';

    // Shadow-DOM styles for Paint Studio's header brand mark inside the shared kit shell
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
        this.handle.requestClose();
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

    // Shared App AI Model Picker in transactional form mode (preset-free, gated by live Test)
    this.modelSelector = createModelSelector({
      mode: 'form',
      title: 'App AI Model',
      description: 'Used by Gemini Refine. Enter any Gemini model ID and test it before saving.',
      defaultModel: DEFAULT_AI_MODEL,
      scope: this.handle.getScope(),
      snapshot: this.buildModelSnapshot(),
      onTest: async (modelId): Promise<ModelTestResult> => {
        return await this.runLiveModelTest(modelId);
      },
      onChange: (_modelId, state) => {
        if (state.dirty && this.handle.getScope() === 'workspace') {
          this.draftResets.delete('refineModel');
        }
        this.syncDraftState();
      },
      onResetWorkspaceOverride: () => {
        this.stageResetWorkspaceKey('refineModel');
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
      onChange: (layout: ToolbarLayout) => {
        this.stageSetting('toolbarLayout', layout);
      },
      onResetWorkspaceOverride: () => {
        this.stageResetWorkspaceKey('toolbarLayout');
      },
    });
    appearanceCard.appendChild(this.toolbarLayoutSetting.element);
    this.handle.body.appendChild(appearanceCard);

    this.presetSelect = canvasCard.querySelector('#settings-canvas-preset') as HTMLSelectElement;
    this.themeButtons = Array.from(
      appearanceCard.querySelectorAll<HTMLButtonElement>('[data-theme-pref]')
    );
    this.overrideSlots = {
      canvasPreset: canvasCard.querySelector('#settings-override-canvasPreset') as HTMLElement,
      theme: appearanceCard.querySelector('#settings-override-theme') as HTMLElement,
    };

    this.presetSelect.addEventListener('change', () => {
      const val = this.presetSelect.value as CanvasPreset;
      this.stageSetting('canvasPreset', val);
    });

    for (const btn of this.themeButtons) {
      btn.addEventListener('click', () => {
        const pref = btn.dataset.themePref as ThemePreference;
        this.stageSetting('theme', pref);
      });
    }
  }

  private hasPersistedWorkspaceOverride(key: TieredSettingKey): boolean {
    if (!this.snapshot.workspaceBound) return false;
    if (key === 'refineModel') {
      return (
        isWorkspaceOverridden(this.snapshot, 'refineModel') ||
        isWorkspaceOverridden(this.snapshot, 'aiModel')
      );
    }
    return isWorkspaceOverridden(this.snapshot, key);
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
      workspaceOverridden: this.hasPersistedWorkspaceOverride('refineModel'),
      workspaceBound: this.snapshot.workspaceBound,
      defaultModel,
    };
  }

  private buildToolbarLayoutSnapshot(
    snap: TwoTierSettingsSnapshot<PaintStudioPreferences> = this.snapshot
  ): ToolbarLayoutSnapshot {
    return {
      globalLayout: snap.global.toolbarLayout,
      workspaceLayout: snap.workspace.toolbarLayout,
      workspaceOverridden:
        snap.workspaceBound && isWorkspaceOverridden(snap, 'toolbarLayout'),
      workspaceBound: snap.workspaceBound,
      defaultLayout: 'wrap',
    };
  }

  private buildDraftSnapshot(): TwoTierSettingsSnapshot<PaintStudioPreferences> {
    let next = this.snapshot;
    for (const key of this.draftResets) {
      next = resetWorkspaceOverrideKey(next, key);
      if (key === 'refineModel') {
        next = resetWorkspaceOverrideKey(next, 'aiModel');
      }
    }
    const scope = this.handle.getScope();
    const patch: Partial<PaintStudioPreferences> = { ...this.draftPatch };
    if (this.modelSelector.isDirty()) {
      const modelId = this.modelSelector.getModelId();
      if (modelId) {
        patch.refineModel = modelId;
      }
    }
    if (Object.keys(patch).length > 0) {
      next = applySettingsPatch(next, scope, patch);
    }
    return next;
  }

  private async runLiveModelTest(modelId: string): Promise<ModelTestResult> {
    if (typeof window === 'undefined' || window.parent === window) {
      return {
        ok: false,
        message: 'Live model testing requires an active MCP host connection.',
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

  private getScopedBaselineValue<K extends 'canvasPreset' | 'theme' | 'toolbarLayout'>(
    key: K,
    scope: SettingsScope
  ): PaintStudioPreferences[K] {
    return (
      (getScopedSettingValue(this.snapshot, scope, key) as PaintStudioPreferences[K]) ??
      DEFAULT_PAINT_STUDIO_PREFERENCES[key]
    );
  }

  private stageSetting<K extends 'canvasPreset' | 'theme' | 'toolbarLayout'>(
    key: K,
    value: PaintStudioPreferences[K]
  ): void {
    const scope = this.handle.getScope();
    if (scope === 'workspace') {
      this.draftResets.delete(key);
    }
    const baseline = this.getScopedBaselineValue(key, scope);
    if (value === baseline) {
      delete this.draftPatch[key];
    } else {
      this.draftPatch[key] = value;
    }

    const draft = this.buildDraftSnapshot();
    if (key === 'theme') {
      const previewPref = draft.effective.theme ?? 'host';
      this.handle.previewTheme(toKitTheme(previewPref));
    } else if (key === 'toolbarLayout') {
      setToolbarLayoutMode(draft.effective.toolbarLayout ?? 'wrap');
    }

    this.renderControlsFromDraft(draft);
    this.syncDraftState();
  }

  private stageResetWorkspaceKey(key: TieredSettingKey): void {
    if (!this.snapshot.workspaceBound) return;
    if (this.handle.getScope() === 'workspace') {
      delete this.draftPatch[key];
    }
    if (this.hasPersistedWorkspaceOverride(key)) {
      this.draftResets.add(key);
    } else {
      this.draftResets.delete(key);
    }

    const draft = this.buildDraftSnapshot();
    if (key === 'theme') {
      this.handle.previewTheme(toKitTheme(draft.effective.theme ?? 'host'));
    } else if (key === 'toolbarLayout') {
      setToolbarLayoutMode(draft.effective.toolbarLayout ?? 'wrap');
    }

    this.renderControlsFromDraft(draft);
    this.syncDraftState();
  }

  private syncDraftState(): void {
    const modelDirty = this.modelSelector.isDirty();
    const hasDraftEdits =
      Object.keys(this.draftPatch).length > 0 || this.draftResets.size > 0 || modelDirty;
    this.handle.setDirty(hasDraftEdits);

    if (!this.modelSelector.canSave()) {
      const reason = !this.modelSelector.isValid()
        ? 'Enter a valid model ID before saving.'
        : 'Select Test to verify this model before saving.';
      this.handle.setSaveDisabled(true, reason);
    } else {
      this.handle.setSaveDisabled(false);
    }
  }

  private async commitPendingChanges(): Promise<void> {
    const scope = this.handle.getScope();
    const activePatch: PreferencePatch = { ...this.draftPatch };
    const modelDirty = this.modelSelector.isDirty();
    const nextModelId = this.modelSelector.getModelId();
    if (modelDirty) {
      if (!this.modelSelector.canSave()) {
        throw new Error('Select Test to verify this model before saving.');
      }
      activePatch.refineModel = nextModelId;
    }

    const resetKeys = Array.from(this.draftResets);
    if (Object.keys(activePatch).length === 0 && resetKeys.length === 0) {
      return;
    }

    if (typeof window === 'undefined' || window.parent === window) {
      let next = this.snapshot;
      for (const key of resetKeys) {
        next = resetWorkspaceOverrideKey(next, key);
      }
      if (Object.keys(activePatch).length > 0) {
        next = applySettingsPatch(next, scope, activePatch as Partial<PaintStudioPreferences>);
      }
      this.snapshot = next;
      setPreferencesSnapshot(this.snapshot);
      this.draftPatch = {};
      this.draftResets.clear();
      if (modelDirty) {
        this.modelSelector.markSaved(nextModelId);
      }
      this.applyEffectiveUiPreferences(this.snapshot.effective);
      this.renderForActiveScope();
      return;
    }

    const workspace = getActiveWorkspace() || undefined;
    if (scope === 'workspace') {
      const combined: PreferencePatch = {};
      for (const key of resetKeys) {
        combined[key] = null;
      }
      Object.assign(combined, activePatch);
      await callSavePreferences(combined, { scope: 'workspace', workspace });
    } else {
      if (resetKeys.length > 0 && this.snapshot.workspaceBound) {
        const resetPatch: PreferencePatch = {};
        for (const key of resetKeys) {
          resetPatch[key] = null;
        }
        await callSavePreferences(resetPatch, { scope: 'workspace', workspace });
        this.snapshot = getPreferencesSnapshot();
        this.draftResets.clear();
      }
      if (Object.keys(activePatch).length > 0) {
        await callSavePreferences(activePatch, { scope: 'global', workspace });
      }
    }

    this.snapshot = getPreferencesSnapshot();
    this.draftPatch = {};
    this.draftResets.clear();
    if (modelDirty) {
      this.modelSelector.markSaved(nextModelId);
    }
    this.applyEffectiveUiPreferences(this.snapshot.effective);
    this.renderForActiveScope();
  }

  private discardPendingChanges(): void {
    this.draftPatch = {};
    this.draftResets.clear();
    this.modelSelector.revert();
    this.applyEffectiveUiPreferences(this.snapshot.effective);
    this.renderForActiveScope();
  }

  private syncThemeButtons(activeTheme: ThemePreference): void {
    for (const btn of this.themeButtons) {
      btn.setAttribute('aria-pressed', String(btn.dataset.themePref === activeTheme));
    }
  }

  private renderControlsFromDraft(
    draft: TwoTierSettingsSnapshot<PaintStudioPreferences> = this.buildDraftSnapshot()
  ): void {
    const scope = this.handle.getScope();
    const activePreset =
      (getScopedSettingValue(draft, scope, 'canvasPreset') as CanvasPreset | undefined) ??
      '800x600';
    const activeTheme =
      (getScopedSettingValue(draft, scope, 'theme') as ThemePreference | undefined) ??
      getUserThemePreference();

    this.presetSelect.value = activePreset;
    this.syncThemeButtons(activeTheme);
    this.toolbarLayoutSetting.setSnapshot(this.buildToolbarLayoutSnapshot(draft));

    for (const key of ['canvasPreset', 'theme'] as ManualOverrideKey[]) {
      const slot = this.overrideSlots[key];
      const overridden = draft.workspaceBound && isWorkspaceOverridden(draft, key);
      const indicator = renderWorkspaceOverrideIndicator(overridden, () => {
        this.stageResetWorkspaceKey(key);
      });
      slot.replaceChildren(indicator);
    }
  }

  private renderForActiveScope(): void {
    const scope = this.handle.getScope();
    this.modelSelector.setScope(scope);
    this.modelSelector.setSnapshot(this.buildModelSnapshot());

    this.toolbarLayoutSetting.setScope(scope);
    this.renderControlsFromDraft(this.snapshot);
    this.syncDraftState();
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

    this.draftPatch = {};
    this.draftResets.clear();
    this.renderForActiveScope();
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
    if (this.handle.dialog.open && !this.handle.isDirty()) {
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
    if (this.handle.dialog.open && !this.handle.isDirty()) {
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
