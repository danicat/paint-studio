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

import { getDefaultModalStack, ModalStack } from '@danicat/mcp-app-kit-ui/modal';

export { getDefaultModalStack, ModalStack };

export function isImeComposing(e: KeyboardEvent): boolean {
  return e.isComposing || e.keyCode === 229;
}

export function isOverlayBlocking(): boolean {
  if (getDefaultModalStack().size() > 0) {
    return true;
  }
  if (typeof document === 'undefined') return false;
  if (
    document.querySelector(
      'dialog[open], .modal-overlay, .ps-overlay-host, #auth-setup-root:not([hidden]), #connect-workspace-view:not([hidden]), .kit-auth-setup:not([hidden]), .kit-auth-host:not([hidden]), .kit-bind-overlay-host:not([hidden]), [data-kit-bind-locked="true"]'
    )
  ) {
    return true;
  }
  if (typeof document.querySelectorAll === 'function') {
    const dialogHosts = document.querySelectorAll(
      '.kit-settings-host, .kit-auth-dialog-host, .kit-file-picker-host, .kit-modal-host'
    );
    for (const host of dialogHosts) {
      if (host.shadowRoot?.querySelector('dialog[open]')) {
        return true;
      }
    }
  }
  return false;
}

function unwrapShadowTarget(
  target: EventTarget | null | undefined
): EventTarget | null | undefined {
  let current = target as (HTMLElement & { shadowRoot?: ShadowRoot | null }) | null | undefined;
  while (current && typeof current === 'object' && current.shadowRoot?.activeElement) {
    current = current.shadowRoot.activeElement as HTMLElement & { shadowRoot?: ShadowRoot | null };
  }
  return current;
}

export function isEditableElement(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as HTMLElement;
  if (
    (typeof HTMLInputElement !== 'undefined' && el instanceof HTMLInputElement) ||
    (typeof HTMLTextAreaElement !== 'undefined' && el instanceof HTMLTextAreaElement) ||
    (typeof HTMLSelectElement !== 'undefined' && el instanceof HTMLSelectElement) ||
    Boolean(el.isContentEditable)
  ) {
    return true;
  }
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export function shouldIgnoreCanvasShortcut(e: KeyboardEvent): boolean {
  const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
  const targets: Array<EventTarget | null | undefined> = [
    path[0],
    e.target,
    unwrapShadowTarget(e.target),
  ];
  for (const target of targets) {
    if (isEditableElement(target)) {
      return true;
    }
  }

  return isOverlayBlocking();
}
