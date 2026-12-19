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
import { formatErrorMessage } from '../utils/api.ts';
import { ICONS } from './icons.ts';

export interface ConnectWorkspaceCallbacks {
  onConnect: () => Promise<void>;
}

export interface ConnectWorkspaceShowOptions {
  canSendMessage: boolean;
  error?: string;
}

/**
 * Centered Zone 3 card shown when Paint Studio is opened without an explicit
 * workspace binding (for example from a manual side-pane launch).
 */
export class ConnectWorkspaceView {
  private container: HTMLElement;
  private callbacks: ConnectWorkspaceCallbacks;
  private canSendMessage = false;
  private connecting = false;
  private hasError = false;

  private descEl: HTMLElement | null = null;
  private errorEl: HTMLElement | null = null;
  private connectBtn: HTMLButtonElement | null = null;
  private connectBtnLabel: HTMLElement | null = null;
  private fallbackHintEl: HTMLElement | null = null;

  constructor(container: HTMLElement, callbacks: ConnectWorkspaceCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    this.render();
    this.bindEvents();
  }

  private render(): void {
    const connectLogoSvg = logoSvg.replaceAll('ps-sticker-halo', 'ps-sticker-halo-connect');

    this.container.setAttribute('role', 'region');
    this.container.setAttribute('aria-labelledby', 'connect-workspace-title');

    this.container.innerHTML = `
      <div class="connect-workspace-card">
        <span class="connect-workspace-logo">${connectLogoSvg}</span>
        <h2 id="connect-workspace-title" class="connect-workspace-title">Connect Workspace</h2>
        <p id="connect-workspace-desc" class="connect-workspace-desc">
          Connect Paint Studio to this chat's active workspace to open and save project files.
        </p>
        <div
          id="connect-workspace-error"
          class="connect-workspace-error"
          role="alert"
          hidden
        ></div>
        <button
          type="button"
          id="connect-workspace-btn"
          class="btn btn-primary connect-workspace-btn"
        >${ICONS.link}<span id="connect-workspace-btn-label">Connect Workspace</span></button>
        <p id="connect-workspace-fallback" class="connect-workspace-hint" hidden>
          Ask your assistant in chat to open Paint Studio for a workspace folder.
        </p>
      </div>
    `;

    this.descEl = this.container.querySelector('#connect-workspace-desc');
    this.errorEl = this.container.querySelector('#connect-workspace-error');
    this.connectBtn = this.container.querySelector('#connect-workspace-btn');
    this.connectBtnLabel = this.container.querySelector('#connect-workspace-btn-label');
    this.fallbackHintEl = this.container.querySelector('#connect-workspace-fallback');
  }

  private bindEvents(): void {
    this.connectBtn?.addEventListener('click', () => {
      void this.handleConnect();
    });
  }

  public setCanSendMessage(canSendMessage: boolean): void {
    this.canSendMessage = Boolean(canSendMessage);

    if (this.descEl) {
      this.descEl.textContent = this.canSendMessage
        ? "Connect Paint Studio to this chat's active workspace to open and save project files."
        : 'Paint Studio is not linked to a workspace folder yet.';
    }

    if (this.connectBtn) {
      this.connectBtn.hidden = !this.canSendMessage;
    }
    if (this.fallbackHintEl) {
      this.fallbackHintEl.hidden = this.canSendMessage;
    }

    this.syncButton();
  }

  public show(options: ConnectWorkspaceShowOptions): void {
    const alreadyVisible = this.isVisible();
    this.setCanSendMessage(options.canSendMessage);

    if (alreadyVisible) {
      if (options.error !== undefined) {
        this.setError(options.error);
      }
      return;
    }

    this.connecting = false;
    this.setError(options.error ?? null);
    this.syncButton();
    this.container.hidden = false;

    if (this.canSendMessage && typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        if (!this.container.hidden && !this.connecting) {
          this.connectBtn?.focus();
        }
      });
    }
  }

  public hide(): void {
    this.connecting = false;
    this.hasError = false;
    this.setError(null);
    this.container.hidden = true;
  }

  public isVisible(): boolean {
    return !this.container.hidden;
  }

  public setConnecting(connecting: boolean): void {
    this.connecting = connecting;
    if (connecting) {
      this.hasError = false;
      if (this.errorEl) {
        this.errorEl.textContent = '';
        this.errorEl.hidden = true;
      }
    }
    this.syncButton();
  }

  public setError(message: string | null): void {
    const trimmed = message?.trim() ?? '';
    this.hasError = Boolean(trimmed);
    if (this.hasError) {
      this.connecting = false;
    }
    if (this.errorEl) {
      this.errorEl.textContent = trimmed;
      this.errorEl.hidden = !this.hasError;
    }
    this.syncButton();
  }

  private syncButton(): void {
    if (!this.connectBtn || !this.connectBtnLabel) return;
    this.connectBtn.disabled = this.connecting;
    if (this.connecting) {
      this.connectBtnLabel.textContent = 'Connecting...';
    } else if (this.hasError) {
      this.connectBtnLabel.textContent = 'Retry';
    } else {
      this.connectBtnLabel.textContent = 'Connect Workspace';
    }
  }

  private async handleConnect(): Promise<void> {
    if (!this.canSendMessage || this.connecting) return;

    this.setConnecting(true);
    try {
      await this.callbacks.onConnect();
      if (!this.container.hidden && this.connecting) {
        this.setConnecting(false);
      }
    } catch (err) {
      this.setError(
        formatErrorMessage(
          err,
          'Could not connect to the workspace. Click Retry or open Paint Studio from chat.'
        )
      );
    }
  }
}

export function createConnectWorkspaceView(
  container: HTMLElement,
  callbacks: ConnectWorkspaceCallbacks
): ConnectWorkspaceView {
  return new ConnectWorkspaceView(container, callbacks);
}
