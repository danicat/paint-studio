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
import { formatErrorMessage, getAuthSettings, setAuthSettings } from '../utils/api.ts';
import { ICONS } from './icons.ts';

export type AuthBackend = 'gemini_enterprise' | 'gemini_api' | 'none';

export interface AuthStatusInfo {
  configured: boolean;
  backend: AuthBackend;
  source: string;
  project: string;
  location: string;
  detail: string;
}

export interface AuthSettingsState {
  env_path: string;
  env_exists: boolean;
  auth: AuthStatusInfo;
  model?: string;
}

export interface AuthSetupCallbacks {
  onConfigureEnterprise: (input: {
    project: string;
    location: string;
  }) => Promise<AuthSettingsState>;
  onRefreshAuth: (
    expectedBackend: 'gemini_enterprise' | 'gemini_api'
  ) => Promise<AuthSettingsState>;
  onContinue: (settings: AuthSettingsState) => void;
  onClose?: () => void;
}

export interface AuthSetupOpenOptions {
  dismissible?: boolean;
}

type StatusTone = 'none' | 'info' | 'ok' | 'error';

const API_KEY_SNIPPET = 'GOOGLE_GENAI_USE_ENTERPRISE=false\nGEMINI_API_KEY=your-api-key';

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback for sandboxed iframes
    }
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    textarea.style.top = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = document.execCommand('copy');
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
}

/**
 * Centered 2-tab "Configure AI support" screen.
 *
 * Enforces orthogonal single-purpose controls:
 * - Tab 1 (Enterprise / ADC): Save -> Test -> Continue
 * - Tab 2 (API Key): Copy path -> Refresh -> Continue (zero secret inputs in the iframe)
 *
 * Guards `authSetupOpen = true` at the start of Save, Test, and Refresh so
 * transitioning to green never auto-closes before the user clicks Continue.
 */
export class AuthSetupScreen {
  private container: HTMLElement;
  private callbacks: AuthSetupCallbacks;
  private authSetupOpen = false;
  private dismissible = false;
  private activeTab: 'gemini_enterprise' | 'gemini_api' = 'gemini_enterprise';
  private enterpriseVerified = false;
  private apiKeyVerified = false;
  private busy = false;
  private copyResetTimer: ReturnType<typeof setTimeout> | null = null;

  private closeBtn: HTMLButtonElement | null = null;
  private enterpriseTabBtn: HTMLButtonElement | null = null;
  private apiKeyTabBtn: HTMLButtonElement | null = null;
  private enterprisePanel: HTMLElement | null = null;
  private apiKeyPanel: HTMLElement | null = null;

  private projectInput: HTMLInputElement | null = null;
  private locationInput: HTMLInputElement | null = null;
  private enterpriseStatusEl: HTMLElement | null = null;
  private saveBtn: HTMLButtonElement | null = null;
  private testBtn: HTMLButtonElement | null = null;
  private enterpriseContinueBtn: HTMLButtonElement | null = null;

  private envPathEl: HTMLElement | null = null;
  private copyPathBtn: HTMLButtonElement | null = null;
  private snippetEl: HTMLElement | null = null;
  private apiKeyStatusEl: HTMLElement | null = null;
  private refreshBtn: HTMLButtonElement | null = null;
  private apiKeyContinueBtn: HTMLButtonElement | null = null;

  private boundKeyDown: (e: KeyboardEvent) => void;

  constructor(container: HTMLElement, callbacks: AuthSetupCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
    this.boundKeyDown = (e: KeyboardEvent) => this.handleKeyDown(e);

    this.render();
    this.bindEvents();
  }

  private render(): void {
    const authLogoSvg = logoSvg.replaceAll('ps-sticker-halo', 'ps-sticker-halo-auth');

    this.container.setAttribute('role', 'dialog');
    this.container.setAttribute('aria-modal', 'true');
    this.container.setAttribute('aria-labelledby', 'auth-setup-title');

    this.container.innerHTML = `
      <div class="auth-setup-card">
        <div class="auth-setup-header">
          <div class="auth-setup-brand">
            <span class="auth-setup-logo">${authLogoSvg}</span>
            <div class="auth-setup-heading-group">
              <h1 id="auth-setup-title" class="auth-setup-title">Configure AI support</h1>
              <p class="auth-setup-subtitle">Connect Paint Studio to Gemini for image refinement.</p>
            </div>
          </div>
          <button
            type="button"
            id="auth-setup-close-btn"
            class="icon-btn auth-setup-close"
            title="Close (Esc)"
            aria-label="Close AI setup"
            hidden
          >${ICONS.close}</button>
        </div>

        <div class="auth-tabs" role="tablist" aria-label="AI authentication method">
          <button
            type="button"
            id="auth-tab-enterprise"
            class="auth-tab"
            role="tab"
            aria-selected="true"
            aria-controls="auth-panel-enterprise"
          >Enterprise / ADC</button>
          <button
            type="button"
            id="auth-tab-api-key"
            class="auth-tab"
            role="tab"
            aria-selected="false"
            aria-controls="auth-panel-api-key"
          >API Key</button>
        </div>

        <div
          id="auth-panel-enterprise"
          class="auth-panel"
          role="tabpanel"
          aria-labelledby="auth-tab-enterprise"
        >
          <p class="auth-panel-intro">
            Use your signed-in Google Cloud Application Default Credentials with a project ID and location.
          </p>

          <label class="auth-field" for="auth-project-input">
            <span class="auth-field-label">Google Cloud Project ID</span>
            <input
              type="text"
              id="auth-project-input"
              class="input-text"
              placeholder="my-gcp-project"
              autocomplete="off"
              spellcheck="false"
            />
          </label>

          <label class="auth-field" for="auth-location-input">
            <span class="auth-field-label">Location</span>
            <input
              type="text"
              id="auth-location-input"
              class="input-text"
              placeholder="global"
              autocomplete="off"
              spellcheck="false"
            />
          </label>

          <div
            id="auth-enterprise-status"
            class="auth-status"
            role="status"
            aria-live="polite"
            hidden
          ></div>

          <div class="auth-actions">
            <button type="button" id="auth-enterprise-save-btn" class="btn btn-sm">Save</button>
            <button type="button" id="auth-enterprise-test-btn" class="btn btn-sm">Test</button>
            <button
              type="button"
              id="auth-enterprise-continue-btn"
              class="btn btn-sm btn-primary auth-continue-btn"
              disabled
            >Continue</button>
          </div>
        </div>

        <div
          id="auth-panel-api-key"
          class="auth-panel"
          role="tabpanel"
          aria-labelledby="auth-tab-api-key"
          hidden
        >
          <p class="auth-panel-intro">
            Add your Gemini API key to the credentials file below, save it, then click Refresh.
          </p>

          <div class="auth-field">
            <span class="auth-field-label">Credentials file</span>
            <div class="auth-env-row">
              <code id="auth-env-path" class="auth-env-path"></code>
              <button
                type="button"
                id="auth-copy-path-btn"
                class="btn btn-xs auth-copy-btn"
                aria-label="Copy credentials file path"
              >${ICONS.copy}<span>Copy path</span></button>
            </div>
          </div>

          <div class="auth-field">
            <span class="auth-field-label">File contents</span>
            <pre id="auth-env-snippet" class="auth-snippet"></pre>
          </div>

          <div
            id="auth-apikey-status"
            class="auth-status"
            role="status"
            aria-live="polite"
            hidden
          ></div>

          <div class="auth-actions">
            <button type="button" id="auth-apikey-refresh-btn" class="btn btn-sm">Refresh</button>
            <button
              type="button"
              id="auth-apikey-continue-btn"
              class="btn btn-sm btn-primary auth-continue-btn"
              disabled
            >Continue</button>
          </div>
        </div>
      </div>
    `;

    this.closeBtn = this.container.querySelector('#auth-setup-close-btn');
    this.enterpriseTabBtn = this.container.querySelector('#auth-tab-enterprise');
    this.apiKeyTabBtn = this.container.querySelector('#auth-tab-api-key');
    this.enterprisePanel = this.container.querySelector('#auth-panel-enterprise');
    this.apiKeyPanel = this.container.querySelector('#auth-panel-api-key');

    this.projectInput = this.container.querySelector('#auth-project-input');
    this.locationInput = this.container.querySelector('#auth-location-input');
    this.enterpriseStatusEl = this.container.querySelector('#auth-enterprise-status');
    this.saveBtn = this.container.querySelector('#auth-enterprise-save-btn');
    this.testBtn = this.container.querySelector('#auth-enterprise-test-btn');
    this.enterpriseContinueBtn = this.container.querySelector('#auth-enterprise-continue-btn');

    this.envPathEl = this.container.querySelector('#auth-env-path');
    this.copyPathBtn = this.container.querySelector('#auth-copy-path-btn');
    this.snippetEl = this.container.querySelector('#auth-env-snippet');
    this.apiKeyStatusEl = this.container.querySelector('#auth-apikey-status');
    this.refreshBtn = this.container.querySelector('#auth-apikey-refresh-btn');
    this.apiKeyContinueBtn = this.container.querySelector('#auth-apikey-continue-btn');

    if (this.snippetEl) {
      this.snippetEl.textContent = API_KEY_SNIPPET;
    }
  }

  private bindEvents(): void {
    this.closeBtn?.addEventListener('click', () => {
      if (!this.dismissible || this.busy) return;
      this.close();
      this.callbacks.onClose?.();
    });

    this.enterpriseTabBtn?.addEventListener('click', () => {
      this.selectTab('gemini_enterprise');
    });

    this.apiKeyTabBtn?.addEventListener('click', () => {
      this.selectTab('gemini_api');
    });

    const onTabKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const next =
          this.activeTab === 'gemini_enterprise' ? 'gemini_api' : 'gemini_enterprise';
        this.selectTab(next);
        (next === 'gemini_enterprise' ? this.enterpriseTabBtn : this.apiKeyTabBtn)?.focus();
      }
    };
    this.enterpriseTabBtn?.addEventListener('keydown', onTabKeyDown);
    this.apiKeyTabBtn?.addEventListener('keydown', onTabKeyDown);

    const onEnterpriseInput = () => {
      if (this.enterpriseVerified) {
        this.enterpriseVerified = false;
        this.syncControls();
      }
    };
    this.projectInput?.addEventListener('input', onEnterpriseInput);
    this.locationInput?.addEventListener('input', onEnterpriseInput);

    this.saveBtn?.addEventListener('click', () => {
      void this.handleSaveEnterprise();
    });

    this.testBtn?.addEventListener('click', () => {
      void this.handleVerifyBackend('gemini_enterprise');
    });

    this.enterpriseContinueBtn?.addEventListener('click', () => {
      this.handleContinue('gemini_enterprise');
    });

    this.copyPathBtn?.addEventListener('click', () => {
      void this.handleCopyPath();
    });

    this.refreshBtn?.addEventListener('click', () => {
      void this.handleVerifyBackend('gemini_api');
    });

    this.apiKeyContinueBtn?.addEventListener('click', () => {
      this.handleContinue('gemini_api');
    });
  }

  public open(settings: AuthSettingsState, options: AuthSetupOpenOptions = {}): void {
    setAuthSettings(settings);
    this.dismissible = Boolean(options.dismissible);
    this.authSetupOpen = true;
    this.busy = false;
    this.enterpriseVerified = false;
    this.apiKeyVerified = false;

    if (this.closeBtn) {
      this.closeBtn.hidden = !this.dismissible;
    }

    if (this.projectInput) {
      this.projectInput.value = settings.auth.project || '';
    }
    if (this.locationInput) {
      this.locationInput.value = settings.auth.location || 'global';
    }
    this.syncEnvPath(settings);

    this.setStatus(this.enterpriseStatusEl, '', 'none');
    this.setStatus(this.apiKeyStatusEl, '', 'none');

    const initialTab: 'gemini_enterprise' | 'gemini_api' =
      settings.auth.backend === 'gemini_api' ? 'gemini_api' : 'gemini_enterprise';
    this.selectTab(initialTab);
    this.syncControls();

    this.container.hidden = false;
    window.removeEventListener('keydown', this.boundKeyDown, true);
    window.addEventListener('keydown', this.boundKeyDown, true);

    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        if (!this.authSetupOpen) return;
        if (initialTab === 'gemini_enterprise') {
          this.projectInput?.focus();
        } else {
          this.copyPathBtn?.focus();
        }
      });
    }
  }

  public close(): void {
    this.authSetupOpen = false;
    this.busy = false;
    this.container.hidden = true;
    window.removeEventListener('keydown', this.boundKeyDown, true);
    if (this.copyResetTimer !== null) {
      clearTimeout(this.copyResetTimer);
      this.copyResetTimer = null;
      this.resetCopyButton();
    }
  }

  public isOpen(): boolean {
    return this.authSetupOpen;
  }

  public updateSettings(settings: AuthSettingsState): void {
    setAuthSettings(settings);
    this.syncEnvPath(settings);

    // Never auto-close or overwrite active inputs while the setup screen is open.
    if (!this.authSetupOpen) {
      if (this.projectInput) {
        this.projectInput.value = settings.auth.project || '';
      }
      if (this.locationInput) {
        this.locationInput.value = settings.auth.location || 'global';
      }
    }
  }

  public destroy(): void {
    this.close();
    this.container.textContent = '';
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (!this.authSetupOpen) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (this.dismissible && !this.busy) {
        this.close();
        this.callbacks.onClose?.();
      }
    }
  }

  private selectTab(tab: 'gemini_enterprise' | 'gemini_api'): void {
    this.activeTab = tab;
    const isEnterprise = tab === 'gemini_enterprise';

    this.enterpriseTabBtn?.setAttribute('aria-selected', String(isEnterprise));
    this.enterpriseTabBtn?.setAttribute('tabindex', isEnterprise ? '0' : '-1');
    this.apiKeyTabBtn?.setAttribute('aria-selected', String(!isEnterprise));
    this.apiKeyTabBtn?.setAttribute('tabindex', isEnterprise ? '-1' : '0');

    if (this.enterprisePanel) {
      this.enterprisePanel.hidden = !isEnterprise;
    }
    if (this.apiKeyPanel) {
      this.apiKeyPanel.hidden = isEnterprise;
    }
  }

  private syncEnvPath(settings: AuthSettingsState): void {
    if (this.envPathEl) {
      this.envPathEl.textContent = settings.env_path || '';
    }
  }

  private syncControls(): void {
    if (this.saveBtn) this.saveBtn.disabled = this.busy;
    if (this.testBtn) this.testBtn.disabled = this.busy;
    if (this.enterpriseContinueBtn) {
      this.enterpriseContinueBtn.disabled = this.busy || !this.enterpriseVerified;
    }
    if (this.refreshBtn) this.refreshBtn.disabled = this.busy;
    if (this.apiKeyContinueBtn) {
      this.apiKeyContinueBtn.disabled = this.busy || !this.apiKeyVerified;
    }
    if (this.closeBtn) {
      this.closeBtn.disabled = this.busy;
    }
  }

  private setStatus(el: HTMLElement | null, message: string, tone: StatusTone): void {
    if (!el) return;
    el.classList.remove('is-info', 'is-ok', 'is-error');
    if (tone === 'none' || !message) {
      el.textContent = '';
      el.hidden = true;
      return;
    }
    el.classList.add(`is-${tone}`);
    el.textContent = message;
    el.hidden = false;
  }

  private async handleSaveEnterprise(): Promise<void> {
    this.authSetupOpen = true;
    if (this.busy) return;

    const project = (this.projectInput?.value ?? '').trim();
    const location = (this.locationInput?.value ?? '').trim() || 'global';

    if (!project) {
      this.setStatus(
        this.enterpriseStatusEl,
        'Enter a Google Cloud project ID before saving.',
        'error'
      );
      this.projectInput?.focus();
      return;
    }

    if (this.locationInput) {
      this.locationInput.value = location;
    }

    this.busy = true;
    this.enterpriseVerified = false;
    this.syncControls();
    this.setStatus(this.enterpriseStatusEl, 'Saving settings...', 'info');

    try {
      const updated = await this.callbacks.onConfigureEnterprise({ project, location });
      setAuthSettings(updated);
      this.syncEnvPath(updated);
      this.setStatus(
        this.enterpriseStatusEl,
        'Settings saved. Click Test to verify your connection.',
        'info'
      );
    } catch (err) {
      this.setStatus(
        this.enterpriseStatusEl,
        formatErrorMessage(err, 'Could not save Enterprise settings.'),
        'error'
      );
    } finally {
      this.busy = false;
      this.syncControls();
    }
  }

  private async handleVerifyBackend(
    backend: 'gemini_enterprise' | 'gemini_api'
  ): Promise<void> {
    this.authSetupOpen = true;
    if (this.busy) return;

    const isEnterprise = backend === 'gemini_enterprise';
    const statusEl = isEnterprise ? this.enterpriseStatusEl : this.apiKeyStatusEl;

    this.busy = true;
    if (isEnterprise) {
      this.enterpriseVerified = false;
    } else {
      this.apiKeyVerified = false;
    }
    this.syncControls();
    this.setStatus(
      statusEl,
      isEnterprise ? 'Testing connection...' : 'Checking credentials file...',
      'info'
    );

    try {
      const updated = await this.callbacks.onRefreshAuth(backend);
      setAuthSettings(updated);
      this.syncEnvPath(updated);

      if (updated.auth.configured && updated.auth.backend === backend) {
        if (isEnterprise) {
          this.enterpriseVerified = true;
        } else {
          this.apiKeyVerified = true;
        }
        this.setStatus(
          statusEl,
          updated.auth.detail ||
            (isEnterprise
              ? 'Connection verified. Click Continue when ready.'
              : 'API key verified. Click Continue when ready.'),
          'ok'
        );
      } else {
        if (isEnterprise) {
          this.enterpriseVerified = false;
        } else {
          this.apiKeyVerified = false;
        }
        this.setStatus(
          statusEl,
          updated.auth.detail ||
            (isEnterprise
              ? 'Save a Google Cloud project ID first, then test again.'
              : 'No API key found in the credentials file yet.'),
          'error'
        );
      }
    } catch (err) {
      if (isEnterprise) {
        this.enterpriseVerified = false;
      } else {
        this.apiKeyVerified = false;
      }
      this.setStatus(
        statusEl,
        formatErrorMessage(
          err,
          isEnterprise ? 'Connection test failed.' : 'Could not verify the API key.'
        ),
        'error'
      );
    } finally {
      this.busy = false;
      this.syncControls();
    }
  }

  private async handleCopyPath(): Promise<void> {
    const envPath = getAuthSettings()?.env_path || this.envPathEl?.textContent || '';
    const copied = await copyTextToClipboard(envPath);

    if (!copied) {
      this.setStatus(
        this.apiKeyStatusEl,
        'Could not copy path automatically. Select and copy the path shown above.',
        'error'
      );
      return;
    }

    if (this.copyPathBtn) {
      this.copyPathBtn.innerHTML = `${ICONS.check}<span>Copied</span>`;
    }
    if (this.copyResetTimer !== null) {
      clearTimeout(this.copyResetTimer);
    }
    this.copyResetTimer = setTimeout(() => {
      this.copyResetTimer = null;
      this.resetCopyButton();
    }, 1800);
  }

  private resetCopyButton(): void {
    if (this.copyPathBtn) {
      this.copyPathBtn.innerHTML = `${ICONS.copy}<span>Copy path</span>`;
    }
  }

  private handleContinue(tab: 'gemini_enterprise' | 'gemini_api'): void {
    const settings = getAuthSettings();
    if (this.busy || !settings) return;
    const verified =
      tab === 'gemini_enterprise' ? this.enterpriseVerified : this.apiKeyVerified;
    if (!verified) return;

    this.close();
    this.callbacks.onContinue(settings);
  }
}

export function createAuthSetupScreen(
  container: HTMLElement,
  callbacks: AuthSetupCallbacks
): AuthSetupScreen {
  return new AuthSetupScreen(container, callbacks);
}
