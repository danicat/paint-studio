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

import { createAppError } from './storage.mjs';

export const MIN_BIND_TOKEN_LEN = 24;
export const MAX_BIND_TOKEN_LEN = 64;
const BIND_TOKEN_RE = /^[A-Za-z0-9_-]{24,64}$/;
const MIN_WAIT_TIMEOUT_MS = 500;
const MAX_WAIT_TIMEOUT_MS = 15_000;
const DEFAULT_WAIT_TIMEOUT_MS = 12_000;

export const DEFAULT_BIND_REJECT_REASON =
  'No active workspace is attached to this conversation. Open a project folder or continue in unbound mode.';

export function isValidBindToken(token) {
  return typeof token === 'string' && BIND_TOKEN_RE.test(token);
}

export class WorkspaceBindStore {
  constructor({ ttlMs = 60_000, maxSlots = 64 } = {}) {
    this.ttlMs = typeof ttlMs === 'number' && ttlMs > 0 ? ttlMs : 60_000;
    this.maxSlots = typeof maxSlots === 'number' && maxSlots > 0 ? Math.floor(maxSlots) : 64;
    this.fulfilled = new Map();
    this.waiters = new Map();
  }

  _evictExpired(now = Date.now()) {
    for (const [token, entry] of this.fulfilled.entries()) {
      if (entry.expiresAt <= now) {
        this.fulfilled.delete(token);
      }
    }
  }

  _evictEarliestExpiring() {
    let earliestToken = null;
    let earliestTime = Infinity;
    for (const [token, entry] of this.fulfilled.entries()) {
      if (entry.expiresAt < earliestTime) {
        earliestTime = entry.expiresAt;
        earliestToken = token;
      }
    }
    if (earliestToken !== null) {
      this.fulfilled.delete(earliestToken);
    }
  }

  fulfill(token, payload) {
    if (!isValidBindToken(token)) {
      throw createAppError(
        'Invalid bind_token: must be 24 to 64 URL-safe characters ([A-Za-z0-9_-]).',
        400
      );
    }

    const now = Date.now();
    this._evictExpired(now);

    const pending = this.waiters.get(token);
    if (pending) {
      this.waiters.delete(token);
      clearTimeout(pending.timer);
      pending.resolve({ bound: true, rejected: false, reason: null, payload });
      return { delivered: true };
    }

    if (!this.fulfilled.has(token) && this.fulfilled.size >= this.maxSlots) {
      this._evictEarliestExpiring();
    }

    this.fulfilled.set(token, {
      rejected: false,
      reason: null,
      payload,
      expiresAt: now + this.ttlMs,
    });
    return { delivered: false };
  }

  reject(token, reason = DEFAULT_BIND_REJECT_REASON) {
    if (!isValidBindToken(token)) {
      throw createAppError(
        'Invalid bind_token: must be 24 to 64 URL-safe characters ([A-Za-z0-9_-]).',
        400
      );
    }

    const normalizedReason =
      typeof reason === 'string' && reason.trim()
        ? reason.trim().slice(0, 500)
        : DEFAULT_BIND_REJECT_REASON;

    const now = Date.now();
    this._evictExpired(now);

    const pending = this.waiters.get(token);
    if (pending) {
      this.waiters.delete(token);
      clearTimeout(pending.timer);
      pending.resolve({
        bound: false,
        rejected: true,
        reason: normalizedReason,
        payload: null,
      });
      return { delivered: true };
    }

    if (!this.fulfilled.has(token) && this.fulfilled.size >= this.maxSlots) {
      this._evictEarliestExpiring();
    }

    this.fulfilled.set(token, {
      rejected: true,
      reason: normalizedReason,
      payload: null,
      expiresAt: now + this.ttlMs,
    });
    return { delivered: false };
  }

  wait(token, timeoutMs = DEFAULT_WAIT_TIMEOUT_MS) {
    if (!isValidBindToken(token)) {
      throw createAppError(
        'Invalid bind_token: must be 24 to 64 URL-safe characters ([A-Za-z0-9_-]).',
        400
      );
    }

    const rawTimeout =
      typeof timeoutMs === 'number' && Number.isFinite(timeoutMs)
        ? timeoutMs
        : DEFAULT_WAIT_TIMEOUT_MS;
    const clampedTimeout = Math.max(
      MIN_WAIT_TIMEOUT_MS,
      Math.min(MAX_WAIT_TIMEOUT_MS, Math.round(rawTimeout))
    );

    const now = Date.now();
    this._evictExpired(now);

    const existing = this.fulfilled.get(token);
    if (existing) {
      this.fulfilled.delete(token);
      if (existing.expiresAt > now) {
        if (existing.rejected) {
          return Promise.resolve({
            bound: false,
            rejected: true,
            reason: existing.reason,
            payload: null,
          });
        }
        return Promise.resolve({
          bound: true,
          rejected: false,
          reason: null,
          payload: existing.payload,
        });
      }
    }

    const priorWaiter = this.waiters.get(token);
    if (priorWaiter) {
      this.waiters.delete(token);
      clearTimeout(priorWaiter.timer);
      priorWaiter.resolve({ bound: false, rejected: false, reason: null, payload: null });
    }

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiters.delete(token);
        resolve({ bound: false, rejected: false, reason: null, payload: null });
      }, clampedTimeout);
      this.waiters.set(token, { resolve, timer });
    });
  }

  clear() {
    for (const waiter of this.waiters.values()) {
      clearTimeout(waiter.timer);
      waiter.resolve({ bound: false, rejected: false, reason: null, payload: null });
    }
    this.waiters.clear();
    this.fulfilled.clear();
  }
}
