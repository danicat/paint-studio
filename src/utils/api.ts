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
  App,
  type McpUiDisplayMode,
  type McpUiHostCapabilities,
  type McpUiHostContext,
  type McpUiMessageRequest,
  type McpUiToolCancelledNotification,
  type McpUiToolInputNotification,
  type McpUiToolResultNotification,
  type McpUiUpdateModelContextRequest,
} from '@modelcontextprotocol/ext-apps';
import type { AuthBackend, AuthStatusSnapshot } from '@danicat/mcp-app-kit-ui/auth-setup';
import { generateBindToken, isScratchWorkspacePath } from '@danicat/mcp-app-kit-ui/bind';
import {
  fetchLoopback,
  LoopbackFetchError,
  type LoopbackFetchOptions,
} from '@danicat/mcp-app-kit-ui/loopback';
import type { ModelPreset, ModelTestResult } from '@danicat/mcp-app-kit-ui/model-picker';
import {
  resolveEffectiveSettings,
  type SettingsScope,
  type TwoTierSettingsSnapshot,
} from '@danicat/mcp-app-kit-ui/settings';
import {
  applyHostContext as applyKitHostContext,
  applyTheme,
  clearHostThemeVariables,
  type HostStyleVariables,
} from '@danicat/mcp-app-kit-ui/theme';
import type { ToolbarLayout } from '@danicat/mcp-app-kit-ui/toolbar';

export { fetchLoopback, generateBindToken, isScratchWorkspacePath, LoopbackFetchError };
export type {
  AuthBackend,
  AuthStatusSnapshot,
  LoopbackFetchOptions,
  ModelPreset,
  ModelTestResult,
  SettingsScope,
  ToolbarLayout,
  TwoTierSettingsSnapshot,
};

export type SaveFormat = 'psd' | 'png' | 'jpg' | 'webp';

export const DEFAULT_AI_MODEL = 'gemini-nano-banana-3';

export const AI_MODEL_PRESETS: readonly ModelPreset[] = Object.freeze([
  {
    id: 'gemini-nano-banana-3',
    label: 'Nano Banana 3',
    description: 'Default refinement model (Gemini 4)',
  },
  {
    id: 'gemini-nano-banana-2.1',
    label: 'Nano Banana 2.1',
    description: 'High-quality Gemini image refinement',
  },
  {
    id: 'gemini-3.1-flash-lite-image',
    label: 'Nano Banana 2 Lite',
    description: 'Fast lightweight image refinement',
  },
]);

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

export function toAuthStatusSnapshot(
  settings?: AuthSettingsState | null
): AuthStatusSnapshot {
  if (!settings?.auth) {
    return {
      configured: false,
      backend: 'none',
      envPath: settings?.env_path ?? '',
      envExists: Boolean(settings?.env_exists),
      source: 'none',
      project: '',
      location: 'global',
      detail: '',
    };
  }
  return {
    configured: Boolean(settings.auth.configured),
    backend: settings.auth.backend,
    envPath: settings.env_path || '',
    envExists: Boolean(settings.env_exists),
    source: settings.auth.source || '',
    project: settings.auth.project || '',
    location: settings.auth.location || 'global',
    detail: settings.auth.detail || '',
  };
}

export type ServerToolRequestOptions = Parameters<App['callServerTool']>[1];
export type ToolProgressCallback = NonNullable<
  NonNullable<ServerToolRequestOptions>['onprogress']
>;

export const MAX_INLINE_BINARY_BYTES = 512 * 1024;
export const MAX_CONCURRENT_SERVER_RPCS = 3;

export interface WorktreeInfo {
  kind: 'primary' | 'linked';
  repo: string;
  branch: string;
}

export interface TransferConfig {
  origin: string;
  token: string;
  stageUrl: string;
  stagedUrl: string;
  openUrl: string;
  saveUrl: string;
  draftUrl: string;
  docWaitUrl: string;
  docSnapshotUrl: string;
  docSyncUrl: string;
}

export interface CanonicalDocumentSnapshot {
  buffer: ArrayBuffer;
  revision: number;
  documentId: string;
  name: string;
  dirty: boolean;
  activeFilePath: string | null;
  activeLayerId: string;
  source: string;
  layerIds: string[];
}

export interface CanonicalDocumentWaitResult {
  changed: boolean;
  document: {
    documentId: string;
    revision: number;
    source: string;
    name: string;
    width: number;
    height: number;
    dirty: boolean;
    activeFilePath: string | null;
    activeLayerId: string;
  };
  settingsChanged?: boolean;
  settingsRevision?: number;
  preferences?: PaintStudioPreferences;
  preferencesState?: TwoTierSettingsSnapshot<PaintStudioPreferences>;
}

export interface UnsavedDraftInfo {
  scope: 'workspace' | 'unbound';
  documentName: string;
  updatedAt: number;
  width?: number;
  height?: number;
  layerCount?: number;
  size: number;
}

export type ThemePreference = 'host' | 'light' | 'dark';
export type CanvasPreset = '800x600' | '1024x768' | '1280x720' | '1024x1024' | '1920x1080';
export type ToolbarLayoutMode = ToolbarLayout;

export interface PaintStudioPreferences {
  lastSaveBasename: string | null;
  lastFormat: SaveFormat | null;
  brushSize: number | null;
  brushOpacity: number | null;
  primaryColor: string | null;
  secondaryColor: string | null;
  theme?: ThemePreference;
  canvasPreset?: CanvasPreset;
  toolbarLayout?: ToolbarLayoutMode;
  refineModel?: string;
  aiModel?: string;
  recentFiles: string[];
  [key: string]: unknown;
}

export const DEFAULT_PAINT_STUDIO_PREFERENCES: PaintStudioPreferences = {
  lastSaveBasename: null,
  lastFormat: null,
  brushSize: null,
  brushOpacity: null,
  primaryColor: null,
  secondaryColor: null,
  theme: 'host',
  canvasPreset: '800x600',
  toolbarLayout: 'wrap',
  refineModel: DEFAULT_AI_MODEL,
  recentFiles: [],
};

export interface InitialFileSpec {
  path: string;
  name: string;
  ext: string;
  size: number;
  mtimeMs?: number;
  asLayer?: boolean;
}

export interface InitialFileError {
  statusCode: number;
  filePath: string;
  displayName: string;
  message: string;
}

export interface StagedFileInfo {
  stagedId: string;
  resourceUri: string;
  filePath: string;
  filename: string;
  mimeType: string;
  size: number;
  modifiedTime?: number;
}

export interface BrowseEntry {
  name: string;
  path: string;
  kind: 'dir' | 'file';
  ext: string;
  size: number;
  modifiedTime: number;
}

export interface ListFilesResult {
  workspace: string;
  isHomeScope?: boolean;
  currentDir: string;
  parentDir: string | null;
  entries: BrowseEntry[];
  staged: StagedFileInfo[];
}

/**
 * Lightweight handle returned by model-visible `open_paint_studio`.
 * Never carries loopback transfer credentials.
 */
export interface PaintStudioOpenPayload {
  workspace?: string;
  needsWorkspace?: boolean;
  bindError?: string | null;
  worktree?: WorktreeInfo | null;
  target?: string | null;
  initialFile?: InitialFileSpec | null;
  initialFileError?: InitialFileError | null;
  asLayer?: boolean;
  width?: number;
  height?: number;
  hasExplicitCanvasDims?: boolean;
  uiSupported?: boolean;
}

/**
 * Full app-only state returned by `paint_studio_get_state` (`visibility: ["app"]`).
 */
export interface PaintStudioStatePayload {
  transfer: TransferConfig;
  workspace: string;
  homeDir?: string;
  worktree: WorktreeInfo | null;
  preferences?: PaintStudioPreferences;
  preferencesState?: TwoTierSettingsSnapshot<PaintStudioPreferences>;
  settingsRevision?: number;
  staged: StagedFileInfo[];
  unsavedDraft?: UnsavedDraftInfo | null;
  settings: AuthSettingsState | null;
}

export interface WaitWorkspaceBindResponse {
  status: 'bound' | 'rejected' | 'pending';
  bound: boolean;
  rejected: boolean;
  reason: string | null;
  payload: PaintStudioOpenPayload | null;
}

export class FileOpenError extends Error {
  public readonly statusCode: number;
  public readonly filePath: string;
  public readonly displayName: string;

  constructor(statusCode: number, filePath: string, displayName: string, detail: string) {
    super(`Could not open "${displayName}": ${detail}`);
    this.name = 'FileOpenError';
    this.statusCode = statusCode;
    this.filePath = filePath;
    this.displayName = displayName;
  }
}

export interface RpcConcurrencyQueue {
  readonly inFlight: number;
  readonly queued: number;
  enqueue<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T>;
}

function createAbortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) {
    return signal.reason;
  }
  const err = new Error('The operation was cancelled.');
  err.name = 'AbortError';
  return err;
}

/**
 * Abort-safe concurrency queue limiting in-flight MCP `tools/call` RPCs
 * (staying under Antigravity's 4-in-flight cap) while holding slots until
 * underlying promises settle even if a request aborts mid-flight.
 */
export function createRpcConcurrencyQueue(
  maxConcurrent = MAX_CONCURRENT_SERVER_RPCS
): RpcConcurrencyQueue {
  const limit = Math.max(1, Math.floor(maxConcurrent));
  let activeCount = 0;
  const queue: Array<{ run: () => void }> = [];

  const pump = () => {
    while (activeCount < limit && queue.length > 0) {
      const next = queue.shift()!;
      next.run();
    }
  };

  return {
    get inFlight() {
      return activeCount;
    },
    get queued() {
      return queue.length;
    },
    enqueue<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
      if (signal?.aborted) {
        return Promise.reject(createAbortError(signal));
      }

      return new Promise<T>((resolve, reject) => {
        let started = false;
        let settled = false;

        const cleanupAbort = () => {
          if (signal) {
            signal.removeEventListener('abort', onAbortWhileQueued);
          }
        };

        const onAbortWhileQueued = () => {
          if (started || settled) return;
          settled = true;
          const idx = queue.indexOf(entry);
          if (idx !== -1) {
            queue.splice(idx, 1);
          }
          cleanupAbort();
          reject(createAbortError(signal));
        };

        const entry = {
          run: () => {
            if (settled) return;
            started = true;
            cleanupAbort();
            if (signal?.aborted) {
              settled = true;
              reject(createAbortError(signal));
              pump();
              return;
            }
            activeCount++;
            let taskPromise: Promise<T>;
            try {
              taskPromise = Promise.resolve(task());
            } catch (err) {
              settled = true;
              activeCount--;
              pump();
              reject(err);
              return;
            }
            taskPromise.then(
              (value) => {
                settled = true;
                activeCount--;
                pump();
                resolve(value);
              },
              (err) => {
                settled = true;
                activeCount--;
                pump();
                reject(err);
              }
            );
          },
        };

        if (signal) {
          signal.addEventListener('abort', onAbortWhileQueued, { once: true });
        }

        if (activeCount < limit) {
          entry.run();
        } else {
          queue.push(entry);
        }
      });
    },
  };
}

/**
 * Encode raw binary bytes to base64 using 32 KiB chunks to avoid call-stack
 * limits and quadratic string concatenation.
 */
export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const CHUNK_SIZE = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.byteLength; i += CHUNK_SIZE) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.byteLength));
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

export function formatErrorMessage(err: unknown, fallback = 'Request failed.'): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message.trim();
  }
  if (typeof err === 'string' && err.trim()) {
    return err.trim();
  }
  return fallback;
}

export function formatWorkspaceRelativePath(
  dir: string,
  workspace: string,
  isHomeScope = false
): string {
  if (!dir) return isHomeScope ? '~/' : 'Home (~/)';
  const normalizedWs = workspace.replace(/[\\/]+$/, '');
  const normalizedPath = dir.replace(/[\\/]+$/, '');
  const homeMatch =
    isHomeScope ||
    (!appStore.workspace && Boolean(appStore.homeDir) && normalizedWs === appStore.homeDir.replace(/[\\/]+$/, ''));
  const rootLabel = homeMatch
    ? '~'
    : normalizedWs.split(/[\\/]/).filter(Boolean).pop() || normalizedWs;
  if (normalizedWs && normalizedPath === normalizedWs) {
    return `${rootLabel}/`;
  }
  if (
    normalizedWs &&
    (normalizedPath.startsWith(`${normalizedWs}/`) ||
      normalizedPath.startsWith(`${normalizedWs}\\`))
  ) {
    const rel = normalizedPath.slice(normalizedWs.length + 1);
    return `${rootLabel}/${rel}`;
  }
  const parts = normalizedPath.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 2) return dir;
  return `…/${parts.slice(-2).join('/')}`;
}

const isStrictAppMode = Boolean(
  (typeof import.meta !== 'undefined' &&
    (import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV) ||
    (globalThis as unknown as { process?: { env?: { NODE_ENV?: string } } }).process?.env
      ?.NODE_ENV === 'test'
);

declare const __APP_VERSION__: string | undefined;
const APP_VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0-dev';

export const mcpApp = new App(
  { name: 'Paint Studio', version: APP_VERSION },
  { availableDisplayModes: ['inline', 'fullscreen'] },
  { autoResize: true, strict: isStrictAppMode }
);

const serverRpcQueue = createRpcConcurrencyQueue(MAX_CONCURRENT_SERVER_RPCS);

// Single canonical iframe-memory store (zero duplicate workspace/auth mirrors)
interface CanonicalAppStore {
  state: PaintStudioStatePayload | null;
  workspace: string;
  homeDir: string;
  worktree: WorktreeInfo | null;
  settings: AuthSettingsState | null;
}

const appStore: CanonicalAppStore = {
  state: null,
  workspace: '',
  homeDir: '',
  worktree: null,
  settings: null,
};

let pendingStateFetch: Promise<PaintStudioStatePayload> | null = null;

let userThemePreference: ThemePreference = 'host';
let userToolbarLayout: ToolbarLayoutMode = 'wrap';
const toolbarLayoutListeners = new Set<(mode: ToolbarLayoutMode) => void>();
let lastHostTheme: 'light' | 'dark' | null = null;
let lastHostStyleVariables: HostStyleVariables | null = null;
let lastHostCss: NonNullable<McpUiHostContext['styles']>['css'] | null = null;
const appliedHostStyleKeys = new Set<string>();

function clearHostInlineStyleVariables(): void {
  if (typeof document === 'undefined' || !document.documentElement) return;
  for (const key of appliedHostStyleKeys) {
    document.documentElement.style.removeProperty(key);
  }
  appliedHostStyleKeys.clear();
  clearHostThemeVariables(document.documentElement);
}

function recordHostStyleVariables(variables?: HostStyleVariables | null): void {
  if (!variables) return;
  for (const [key, value] of Object.entries(variables)) {
    if (key.startsWith('--') && typeof value === 'string' && value.length > 0) {
      appliedHostStyleKeys.add(key);
    }
  }
}

export function getActiveWorkspace(): string {
  return appStore.workspace;
}

export function getActiveHomeDir(): string {
  return appStore.homeDir;
}

export function getEffectiveBrowseRoot(): string {
  return appStore.workspace || appStore.homeDir;
}

export function getToolbarLayoutMode(): ToolbarLayoutMode {
  return userToolbarLayout;
}

export function onToolbarLayoutChange(listener: (mode: ToolbarLayoutMode) => void): () => void {
  toolbarLayoutListeners.add(listener);
  return () => {
    toolbarLayoutListeners.delete(listener);
  };
}

export function setToolbarLayoutMode(mode: ToolbarLayoutMode): void {
  userToolbarLayout = mode === 'scroll' ? 'scroll' : 'wrap';
  if (typeof document !== 'undefined') {
    const appRoot = document.getElementById('app-root');
    if (appRoot) {
      appRoot.dataset.toolbarLayout = userToolbarLayout;
    }
  }
  for (const listener of toolbarLayoutListeners) {
    listener(userToolbarLayout);
  }
}

export function getPreferencesSnapshot(): TwoTierSettingsSnapshot<PaintStudioPreferences> {
  const existing = appStore.state?.preferencesState;
  if (existing) {
    return existing;
  }
  const prefs = appStore.state?.preferences;
  return resolveEffectiveSettings<PaintStudioPreferences>(
    DEFAULT_PAINT_STUDIO_PREFERENCES,
    prefs ? { ...prefs } : {},
    {},
    { workspaceBound: Boolean(appStore.workspace) }
  );
}

export function setPreferencesSnapshot(
  snapshot: TwoTierSettingsSnapshot<PaintStudioPreferences>
): void {
  if (appStore.state) {
    setAppState({
      ...appStore.state,
      preferences: snapshot.effective,
      preferencesState: snapshot,
    });
  }
}

export function getActiveWorktree(): WorktreeInfo | null {
  return appStore.worktree;
}

export function getAuthSettings(): AuthSettingsState | null {
  return appStore.settings;
}

export function setAuthSettings(settings: AuthSettingsState | null): void {
  appStore.settings = settings;
  if (appStore.state) {
    setAppState({
      ...appStore.state,
      settings,
    });
  }
}

function sanitizeBoundWorkspacePath(raw: string | null | undefined): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed || isScratchWorkspacePath(trimmed)) {
    return '';
  }
  return trimmed;
}

export function setActiveWorkspaceState(
  workspace: string | null | undefined,
  worktree: WorktreeInfo | null = null
): void {
  const sanitized = sanitizeBoundWorkspacePath(workspace);
  appStore.workspace = sanitized;
  appStore.worktree = sanitized ? worktree : null;

  if (appStore.state) {
    setAppState({
      ...appStore.state,
      workspace: appStore.workspace,
      worktree: appStore.worktree,
    });
  }
}

export function extractWorkspaceFromPayload(
  payload?: { workspace?: string | null } | null
): string {
  return sanitizeBoundWorkspacePath(payload?.workspace);
}

export function getUserThemePreference(): ThemePreference {
  return userThemePreference;
}

export function setUserThemePreference(theme: ThemePreference): void {
  userThemePreference = theme;
  if (typeof document === 'undefined' || !document.documentElement) return;
  if (theme === 'host') {
    document.documentElement.dataset.themeSource = 'host';
    const hostTheme = lastHostTheme ?? mcpApp.getHostContext()?.theme;
    const hostVars = lastHostStyleVariables ?? mcpApp.getHostContext()?.styles?.variables;
    const hostCss = lastHostCss ?? mcpApp.getHostContext()?.styles?.css;
    if (hostTheme === 'light' || hostTheme === 'dark') {
      applyKitHostContext({
        theme: hostTheme,
        styles: hostVars || hostCss ? { variables: hostVars, css: hostCss } : undefined,
      });
      recordHostStyleVariables(hostVars);
    } else {
      document.documentElement.removeAttribute('data-theme');
      document.documentElement.style.colorScheme = 'light dark';
      if (hostVars || hostCss) {
        applyKitHostContext({
          styles: { variables: hostVars, css: hostCss },
        });
        recordHostStyleVariables(hostVars);
      }
    }
  } else {
    document.documentElement.dataset.themeSource = 'user';
    // Strip host inline CSS variables and host <style> tags so Light/Dark overrides stay isolated
    clearHostInlineStyleVariables();
    applyTheme(theme);
  }
}

export function callServerToolQueued(
  params: Parameters<App['callServerTool']>[0],
  options?: ServerToolRequestOptions
): ReturnType<App['callServerTool']> {
  return serverRpcQueue.enqueue(
    () => mcpApp.callServerTool(params, options),
    options?.signal
  );
}

export function applyHostContext(ctx?: McpUiHostContext | null): void {
  if (!ctx) return;
  if (ctx.theme === 'light' || ctx.theme === 'dark') {
    lastHostTheme = ctx.theme;
  }
  if (ctx.styles?.variables) {
    lastHostStyleVariables = { ...ctx.styles.variables };
  }
  if (ctx.styles?.css) {
    lastHostCss = { ...ctx.styles.css };
  }
  const effectiveTheme =
    userThemePreference === 'host' ? ctx.theme : userThemePreference;
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.dataset.themeSource =
      userThemePreference === 'host' ? 'host' : 'user';
  }
  if (userThemePreference === 'host') {
    applyKitHostContext({
      theme: effectiveTheme,
      styles: ctx.styles,
    });
    recordHostStyleVariables(ctx.styles?.variables);
  } else {
    // Explicit Light/Dark override: ignore both ctx.styles.variables and ctx.styles.css
    clearHostInlineStyleVariables();
    applyKitHostContext({
      theme: effectiveTheme,
    });
  }
}

export async function initMcpApp(handlers: {
  onToolInput?: (params: McpUiToolInputNotification['params']) => void;
  onToolResult?: (params: McpUiToolResultNotification['params']) => void;
  onToolCancelled?: (params: McpUiToolCancelledNotification['params']) => void;
  onHostContextChanged?: (params: McpUiHostContext) => void;
  onTeardown?: () => void | Promise<void>;
}): Promise<boolean> {
  // When opened directly as a top-level document (no parent MCP host iframe),
  // skip PostMessageTransport handshake so the standalone blank canvas renders cleanly.
  if (typeof window !== 'undefined' && window.parent === window) {
    return false;
  }

  // Register all v2 event listeners and teardown handler BEFORE connect()
  mcpApp.addEventListener('toolinput', (params) => {
    handlers.onToolInput?.(params);
  });

  mcpApp.addEventListener('toolresult', (params) => {
    handlers.onToolResult?.(params);
  });

  mcpApp.addEventListener('toolcancelled', (params) => {
    handlers.onToolCancelled?.(params);
  });

  mcpApp.addEventListener('hostcontextchanged', (ctx) => {
    applyHostContext(ctx);
    handlers.onHostContextChanged?.(ctx);
  });

  mcpApp.onteardown = async () => {
    try {
      await handlers.onTeardown?.();
    } catch (err) {
      console.warn('[Paint Studio] Teardown flush failed:', err);
    }
    return {};
  };

  await mcpApp.connect();
  applyHostContext(mcpApp.getHostContext());
  return true;
}

export function getHostCapabilities(): McpUiHostCapabilities | undefined {
  return mcpApp.getHostCapabilities();
}

export function getHostContext(): McpUiHostContext | undefined {
  return mcpApp.getHostContext();
}

export async function requestDisplayMode(mode: McpUiDisplayMode): Promise<McpUiDisplayMode> {
  const result = await mcpApp.requestDisplayMode({ mode });
  return result.mode;
}

export function setAppState(next: PaintStudioStatePayload): void {
  const workspace = sanitizeBoundWorkspacePath(next.workspace);
  const homeDir =
    typeof next.homeDir === 'string' && next.homeDir.trim()
      ? next.homeDir.trim()
      : appStore.homeDir;
  const worktree = workspace ? (next.worktree ?? null) : null;
  const settings = next.settings !== undefined ? next.settings : appStore.settings;

  appStore.workspace = workspace;
  appStore.homeDir = homeDir;
  appStore.worktree = worktree;
  appStore.settings = settings;

  const synced: PaintStudioStatePayload = {
    ...next,
    workspace,
    homeDir,
    worktree,
    settings,
  };
  appStore.state = synced;
}

export function getAppState(): PaintStudioStatePayload | null {
  return appStore.state;
}

function normalizeTransferConfig(raw: { origin?: string; token?: string } | undefined): TransferConfig {
  const origin = typeof raw?.origin === 'string' ? raw.origin.replace(/\/+$/, '') : '';
  const token = typeof raw?.token === 'string' ? raw.token : '';
  if (!origin || !token) {
    throw new Error('Paint Studio could not connect to its local file service. Reopen Paint Studio and try again.');
  }
  return {
    origin,
    token,
    stageUrl: `${origin}/api/stage`,
    stagedUrl: `${origin}/api/staged`,
    openUrl: `${origin}/api/file`,
    saveUrl: `${origin}/api/save`,
    draftUrl: `${origin}/api/drafts/current`,
    docWaitUrl: `${origin}/api/doc/wait`,
    docSnapshotUrl: `${origin}/api/doc/snapshot`,
    docSyncUrl: `${origin}/api/doc/sync`,
  };
}

export function getTransferConfig(): TransferConfig {
  if (!appStore.state?.transfer?.token || !appStore.state?.transfer?.stageUrl) {
    throw new Error('Paint Studio is still starting up. Wait a moment and try again.');
  }
  return appStore.state.transfer;
}

async function resolveTransferConfig(workspace?: string): Promise<TransferConfig> {
  if (appStore.state?.transfer?.token && appStore.state?.transfer?.stageUrl) {
    return appStore.state.transfer;
  }
  if (!pendingStateFetch) {
    pendingStateFetch = callGetState(workspace).finally(() => {
      pendingStateFetch = null;
    });
  }
  const state = await pendingStateFetch;
  return state.transfer;
}

export function parseApiErrorMessage(bodyText: string, status: number, statusText = ''): string {
  const trimmed = bodyText.trim();
  if (trimmed) {
    try {
      const parsed = JSON.parse(trimmed) as { error?: unknown };
      if (parsed && typeof parsed === 'object' && typeof parsed.error === 'string' && parsed.error.trim()) {
        return parsed.error.trim();
      }
    } catch {
      // Plain text body
    }
    return trimmed;
  }
  return `HTTP ${status}${statusText ? `: ${statusText}` : ''}`;
}

function extractToolTextError(result: { content?: Array<{ type: string; text?: string }> }): string {
  const textPart = result.content?.find((c) => c.type === 'text' && typeof c.text === 'string');
  return textPart?.text || 'The action could not be completed. Try again.';
}

function appendWorkspaceQuery(baseUrl: string, workspace: string): string {
  const sep = baseUrl.includes('?') ? '&' : '?';
  return `${baseUrl}${sep}workspace=${encodeURIComponent(workspace)}`;
}

export async function callAppGetSettings(
  options?: ServerToolRequestOptions
): Promise<AuthSettingsState> {
  const res = await callServerToolQueued(
    {
      name: 'app_get_settings',
      arguments: {},
    },
    options
  );
  if (res.isError) {
    throw new Error(extractToolTextError(res));
  }
  const structured = res.structuredContent as unknown as AuthSettingsState | undefined;
  if (!structured?.auth) {
    throw new Error('Could not load AI authentication settings. Reopen Paint Studio and try again.');
  }
  setAuthSettings(structured);
  return structured;
}

export async function callConfigureEnterpriseAuth(
  input: { project: string; location: string },
  options?: ServerToolRequestOptions
): Promise<AuthSettingsState> {
  const res = await callServerToolQueued(
    {
      name: 'app_configure_enterprise_auth',
      arguments: {
        project: input.project,
        location: input.location,
      },
    },
    options
  );
  if (res.isError) {
    throw new Error(extractToolTextError(res));
  }
  const structured = res.structuredContent as unknown as AuthSettingsState | undefined;
  if (!structured?.auth) {
    throw new Error('Could not save Enterprise authentication settings. Try again.');
  }
  setAuthSettings(structured);
  return structured;
}

export async function callRefreshAuth(
  expectedBackend: 'gemini_enterprise' | 'gemini_api' | '',
  options?: ServerToolRequestOptions
): Promise<AuthSettingsState> {
  const res = await callServerToolQueued(
    {
      name: 'app_refresh_auth',
      arguments: expectedBackend ? { expected_backend: expectedBackend } : {},
    },
    {
      ...options,
      timeout: options?.timeout ?? 25_000,
    }
  );
  if (res.isError) {
    throw new Error(extractToolTextError(res));
  }
  const structured = res.structuredContent as unknown as AuthSettingsState | undefined;
  if (!structured?.auth) {
    throw new Error('Could not verify AI authentication. Try again.');
  }
  setAuthSettings(structured);
  return structured;
}

export async function callTestModel(
  model: string,
  options?: ServerToolRequestOptions
): Promise<ModelTestResult> {
  const trimmed = model.trim();
  const res = await callServerToolQueued(
    {
      name: 'app_test_model',
      arguments: { model: trimmed },
    },
    {
      ...options,
      timeout: options?.timeout ?? 25_000,
    }
  );
  if (res.isError) {
    return {
      ok: false,
      message: extractToolTextError(res),
    };
  }
  const structured = res.structuredContent as
    | { ok?: boolean; model?: string; latencyMs?: number; message?: string }
    | undefined;
  return {
    ok: Boolean(structured?.ok ?? true),
    latencyMs: typeof structured?.latencyMs === 'number' ? structured.latencyMs : undefined,
    message:
      typeof structured?.message === 'string' && structured.message.trim()
        ? structured.message.trim()
        : `Model "${trimmed}" is reachable.`,
  };
}

export async function callWaitWorkspaceBind(
  bindToken: string,
  timeoutMs = 12_000,
  signalOrOptions?:
    | AbortSignal
    | (ServerToolRequestOptions & { app?: Pick<App, 'callServerTool'> })
): Promise<WaitWorkspaceBindResponse> {
  const rawOptions: ServerToolRequestOptions & { app?: Pick<App, 'callServerTool'> } =
    signalOrOptions && 'aborted' in signalOrOptions
      ? { signal: signalOrOptions }
      : { ...(signalOrOptions ?? {}) };
  const { app: appClient, ...requestOptions } = rawOptions;
  const clampedTimeoutMs = Math.max(500, Math.min(15_000, Math.round(timeoutMs)));
  const mergedOptions: ServerToolRequestOptions = {
    ...requestOptions,
    timeout: requestOptions.timeout ?? Math.max(clampedTimeoutMs + 10_000, 25_000),
  };
  const params = {
    name: 'paint_studio_wait_workspace_bind',
    arguments: {
      bind_token: bindToken,
      timeout_ms: clampedTimeoutMs,
    },
  };
  const res = appClient
    ? await serverRpcQueue.enqueue(
        () => appClient.callServerTool(params, mergedOptions),
        mergedOptions.signal
      )
    : await callServerToolQueued(params, mergedOptions);
  if (res.isError) {
    throw new Error(extractToolTextError(res));
  }
  const structured = res.structuredContent as unknown as
    | {
        status?: 'bound' | 'rejected' | 'pending';
        bound?: boolean;
        rejected?: boolean;
        reason?: string | null;
        payload?: PaintStudioOpenPayload | null;
      }
    | undefined;
  const bound = Boolean(structured?.bound);
  const rejected = Boolean(structured?.rejected || structured?.status === 'rejected');
  const status: 'bound' | 'rejected' | 'pending' = bound
    ? 'bound'
    : rejected
      ? 'rejected'
      : 'pending';
  return {
    status,
    bound,
    rejected,
    reason: typeof structured?.reason === 'string' && structured.reason.trim() ? structured.reason.trim() : null,
    payload: structured?.payload ?? null,
  };
}

export async function callGetState(
  workspace?: string,
  options?: ServerToolRequestOptions
): Promise<PaintStudioStatePayload> {
  const targetWorkspace = (workspace ?? appStore.workspace).trim();
  const res = await callServerToolQueued(
    {
      name: 'paint_studio_get_state',
      arguments: targetWorkspace ? { workspace: targetWorkspace } : {},
    },
    options
  );
  if (res.isError) {
    throw new Error(extractToolTextError(res));
  }
  const raw = res.structuredContent as unknown as
    | {
        transfer?: { origin?: string; token?: string };
        workspace?: string;
        homeDir?: string;
        worktree?: WorktreeInfo | null;
        preferences?: PaintStudioPreferences;
        preferencesState?: TwoTierSettingsSnapshot<PaintStudioPreferences>;
        staged?: StagedFileInfo[];
        unsavedDraft?: UnsavedDraftInfo | null;
        settings?: AuthSettingsState | null;
      }
    | undefined;
  const transfer = normalizeTransferConfig(raw?.transfer);
  const resolvedWs = extractWorkspaceFromPayload(raw) || appStore.workspace;
  const resolvedHomeDir =
    typeof raw?.homeDir === 'string' && raw.homeDir.trim()
      ? raw.homeDir.trim()
      : appStore.homeDir;
  const resolvedWorktree = resolvedWs ? (raw?.worktree ?? appStore.worktree ?? null) : null;
  const staged = Array.isArray(raw?.staged) ? raw.staged : [];

  const normalized: PaintStudioStatePayload = {
    transfer,
    workspace: resolvedWs,
    homeDir: resolvedHomeDir,
    worktree: resolvedWorktree,
    preferences: raw?.preferences,
    preferencesState: raw?.preferencesState,
    staged,
    unsavedDraft: raw?.unsavedDraft ?? null,
    settings: raw?.settings ?? appStore.settings ?? null,
  };
  setAppState(normalized);
  return normalized;
}

export type PreferencePatch = {
  [K in keyof PaintStudioPreferences]?: PaintStudioPreferences[K] | null;
} & {
  addRecentFile?: string;
};

export async function callSavePreferences(
  patch: PreferencePatch,
  options?: ServerToolRequestOptions & {
    scope?: SettingsScope;
    workspace?: string;
  }
): Promise<PaintStudioPreferences> {
  const scope: SettingsScope = options?.scope === 'workspace' ? 'workspace' : 'global';
  const targetWorkspace = (options?.workspace ?? appStore.workspace).trim();
  const payloadArgs: Record<string, unknown> = {
    ...(patch as Record<string, unknown>),
    scope,
  };
  if (targetWorkspace) {
    payloadArgs.workspace = targetWorkspace;
  }

  const res = await callServerToolQueued(
    {
      name: 'paint_studio_save_preferences',
      arguments: payloadArgs,
    },
    options
  );
  if (res.isError) {
    throw new Error(extractToolTextError(res));
  }
  const structured = res.structuredContent as
    | {
        preferences?: PaintStudioPreferences;
        preferencesState?: TwoTierSettingsSnapshot<PaintStudioPreferences>;
      }
    | undefined;
  if (!structured?.preferences) {
    throw new Error('Could not save your preferences. Try again.');
  }
  if (appStore.state) {
    setAppState({
      ...appStore.state,
      preferences: structured.preferences,
      preferencesState: structured.preferencesState ?? appStore.state.preferencesState,
    });
  }
  return structured.preferences;
}

export async function callListFiles(
  dir?: string,
  options?: ServerToolRequestOptions
): Promise<ListFilesResult> {
  const workspace = appStore.workspace.trim();
  const trimmedDir = typeof dir === 'string' ? dir.trim() : '';
  const args: Record<string, string> = {};
  if (workspace) {
    args.workspace = workspace;
  }
  if (trimmedDir) {
    args.dir = trimmedDir;
  }
  const res = await callServerToolQueued(
    {
      name: 'paint_studio_list_files',
      arguments: args,
    },
    options
  );
  if (res.isError) {
    throw new Error(extractToolTextError(res));
  }
  const raw = res.structuredContent as unknown as Partial<ListFilesResult> | undefined;
  const resolvedRoot = raw?.workspace ?? (workspace || appStore.homeDir);
  if (!workspace && raw?.isHomeScope && resolvedRoot && !appStore.homeDir) {
    appStore.homeDir = resolvedRoot;
  }

  return {
    workspace: resolvedRoot,
    isHomeScope: Boolean(raw?.isHomeScope ?? !workspace),
    currentDir: raw?.currentDir ?? resolvedRoot,
    parentDir: raw?.parentDir ?? null,
    entries: Array.isArray(raw?.entries) ? raw.entries : [],
    staged: Array.isArray(raw?.staged) ? raw.staged : [],
  };
}

export type RefineFaithfulness = 'strict' | 'balanced' | 'creative';

export async function callRefineImage(
  params: {
    stagedId: string;
    preset?: string;
    prompt?: string;
    faithfulness?: RefineFaithfulness;
  },
  options?: {
    onprogress?: ToolProgressCallback;
    signal?: AbortSignal;
    timeout?: number;
  }
): Promise<StagedFileInfo> {
  const requestOptions: ServerToolRequestOptions = {
    signal: options?.signal,
    onprogress: options?.onprogress,
    resetTimeoutOnProgress: Boolean(options?.onprogress),
    timeout: options?.timeout ?? 120_000,
  };
  const preset = params.preset || 'polish';
  const args: Record<string, unknown> = {
    stagedId: params.stagedId,
    preset,
  };
  if (params.prompt) {
    args.prompt = params.prompt;
  }
  if (params.faithfulness) {
    args.faithfulness = params.faithfulness;
  }
  if (appStore.workspace) {
    args.workspace = appStore.workspace;
  }

  const res = await callServerToolQueued(
    {
      name: 'paint_studio_refine_image',
      arguments: args,
    },
    requestOptions
  );
  if (res.isError) {
    throw new Error(extractToolTextError(res));
  }
  const raw = res.structuredContent as unknown as
    | { staged?: StagedFileInfo; filePath?: string; stagedId?: string }
    | undefined;
  const staged =
    raw?.staged ?? (raw?.filePath && raw?.stagedId ? (raw as unknown as StagedFileInfo) : undefined);
  if (!staged?.filePath || !staged?.stagedId) {
    throw new Error('Image refinement did not return a valid image. Try again.');
  }
  return staged;
}

export async function stageBinary(
  bytes: Blob | Uint8Array | ArrayBuffer,
  filename: string,
  mimeType: string,
  signal?: AbortSignal
): Promise<StagedFileInfo> {
  const transfer = await resolveTransferConfig();
  const body: BodyInit =
    bytes instanceof Uint8Array
      ? new Uint8Array(bytes).buffer
      : bytes;
  const headers: Record<string, string> = {
    'Content-Type': mimeType,
    'X-Paint-Studio-Token': transfer.token,
    'X-Filename': encodeURIComponent(filename),
  };
  if (appStore.workspace) {
    headers['X-Paint-Studio-Workspace'] = encodeURIComponent(appStore.workspace);
  }
  const res = await fetchLoopback(transfer.stageUrl, {
    method: 'POST',
    token: transfer.token,
    headers,
    body,
    signal,
    timeoutMs: 30_000,
    action: `Upload "${filename}"`,
  });
  return (await res.json()) as StagedFileInfo;
}

export async function openStagedBinary(stagedId: string, signal?: AbortSignal): Promise<Response> {
  const transfer = await resolveTransferConfig();
  const url = `${transfer.stagedUrl}/${encodeURIComponent(stagedId)}`;
  return await fetchLoopback(url, {
    method: 'GET',
    token: transfer.token,
    headers: {
      'X-Paint-Studio-Token': transfer.token,
    },
    signal,
    timeoutMs: 30_000,
    action: `Load staged image "${stagedId}"`,
  });
}

export async function persistUnsavedDraft(
  psdBytes: ArrayBuffer | Uint8Array | Blob,
  meta: {
    documentName?: string | null;
    width?: number;
    height?: number;
    layerCount?: number;
  } = {}
): Promise<UnsavedDraftInfo> {
  const transfer = await resolveTransferConfig();
  const workspace = appStore.workspace.trim();
  const url = workspace
    ? `${transfer.draftUrl}?workspace=${encodeURIComponent(workspace)}`
    : transfer.draftUrl;
  const headers: Record<string, string> = {
    'Content-Type': 'image/vnd.adobe.photoshop',
    'X-Paint-Studio-Token': transfer.token,
    'X-Document-Name': encodeURIComponent((meta.documentName || 'Untitled').trim() || 'Untitled'),
  };
  if (workspace) {
    headers['X-Paint-Studio-Workspace'] = encodeURIComponent(workspace);
  }
  if (typeof meta.width === 'number' && meta.width > 0) {
    headers['X-Canvas-Width'] = String(Math.round(meta.width));
  }
  if (typeof meta.height === 'number' && meta.height > 0) {
    headers['X-Canvas-Height'] = String(Math.round(meta.height));
  }
  if (typeof meta.layerCount === 'number' && meta.layerCount > 0) {
    headers['X-Layer-Count'] = String(Math.round(meta.layerCount));
  }
  const body: BodyInit =
    psdBytes instanceof Uint8Array ? new Uint8Array(psdBytes).buffer : psdBytes;
  const res = await fetchLoopback(url, {
    method: 'POST',
    token: transfer.token,
    headers,
    body,
    timeoutMs: 20_000,
    action: 'Autosave unsaved draft',
  });
  const json = (await res.json()) as { draft?: UnsavedDraftInfo };
  if (!json?.draft) {
    throw new Error('Autosave did not return draft metadata.');
  }
  if (appStore.state) {
    setAppState({
      ...appStore.state,
      unsavedDraft: json.draft,
    });
  }
  return json.draft;
}

export async function fetchUnsavedDraft(): Promise<ArrayBuffer> {
  const transfer = await resolveTransferConfig();
  const workspace = appStore.workspace.trim();
  const url = workspace
    ? `${transfer.draftUrl}?workspace=${encodeURIComponent(workspace)}`
    : transfer.draftUrl;
  const headers: Record<string, string> = {
    'X-Paint-Studio-Token': transfer.token,
  };
  if (workspace) {
    headers['X-Paint-Studio-Workspace'] = encodeURIComponent(workspace);
  }
  const res = await fetchLoopback(url, {
    method: 'GET',
    token: transfer.token,
    headers,
    timeoutMs: 20_000,
    action: 'Load unsaved draft',
  });
  return await res.arrayBuffer();
}

export async function discardUnsavedDraft(): Promise<void> {
  const transfer = await resolveTransferConfig();
  const workspace = appStore.workspace.trim();
  const url = workspace
    ? `${transfer.draftUrl}?workspace=${encodeURIComponent(workspace)}`
    : transfer.draftUrl;
  const headers: Record<string, string> = {
    'X-Paint-Studio-Token': transfer.token,
  };
  if (workspace) {
    headers['X-Paint-Studio-Workspace'] = encodeURIComponent(workspace);
  }
  await fetchLoopback(url, {
    method: 'DELETE',
    token: transfer.token,
    headers,
    timeoutMs: 15_000,
    action: 'Clear unsaved draft',
  });
  if (appStore.state) {
    setAppState({
      ...appStore.state,
      unsavedDraft: null,
    });
  }
}

export async function fetchCanonicalDocumentSnapshot(): Promise<CanonicalDocumentSnapshot> {
  const transfer = await resolveTransferConfig();
  const workspace = appStore.workspace.trim();
  const url = workspace
    ? appendWorkspaceQuery(transfer.docSnapshotUrl, workspace)
    : transfer.docSnapshotUrl;
  const headers: Record<string, string> = {
    'X-Paint-Studio-Token': transfer.token,
  };
  if (workspace) {
    headers['X-Paint-Studio-Workspace'] = encodeURIComponent(workspace);
  }
  const res = await fetchLoopback(url, {
    method: 'GET',
    token: transfer.token,
    headers,
    timeoutMs: 20_000,
    action: 'Load canonical canvas snapshot',
  });
  const buffer = await res.arrayBuffer();
  const revision = Number(res.headers.get('X-Doc-Revision') ?? '0');
  const documentId = res.headers.get('X-Doc-Id') || '';
  const rawName = res.headers.get('X-Doc-Name') || '';
  const rawActiveFile = res.headers.get('X-Doc-Active-File') || '';
  const rawLayerIds = res.headers.get('X-Doc-Layer-Ids') || '';
  let layerIds: string[] = [];
  if (rawLayerIds) {
    try {
      const parsed = JSON.parse(decodeURIComponent(rawLayerIds));
      if (Array.isArray(parsed)) layerIds = parsed.filter((x) => typeof x === 'string');
    } catch {
      layerIds = [];
    }
  }
  return {
    buffer,
    revision: Number.isFinite(revision) ? revision : 0,
    documentId,
    name: rawName ? decodeURIComponent(rawName) : 'Untitled',
    dirty: res.headers.get('X-Doc-Dirty') === '1',
    activeFilePath: rawActiveFile ? decodeURIComponent(rawActiveFile) : null,
    activeLayerId: res.headers.get('X-Doc-Active-Layer') || '',
    source: res.headers.get('X-Doc-Source') || 'mcp',
    layerIds,
  };
}

export async function waitForCanonicalDocumentChange(
  sinceRevision: number,
  timeoutMs = 15_000,
  signal?: AbortSignal,
  settingsSince?: number
): Promise<CanonicalDocumentWaitResult> {
  const transfer = await resolveTransferConfig();
  const workspace = appStore.workspace.trim();
  const settingsParam =
    typeof settingsSince === 'number' && Number.isFinite(settingsSince)
      ? `&settingsSince=${encodeURIComponent(String(settingsSince))}`
      : '';
  const baseUrl = `${transfer.docWaitUrl}?since=${encodeURIComponent(String(sinceRevision))}&timeout=${encodeURIComponent(String(timeoutMs))}${settingsParam}`;
  const url = workspace ? appendWorkspaceQuery(baseUrl, workspace) : baseUrl;
  const headers: Record<string, string> = {
    'X-Paint-Studio-Token': transfer.token,
  };
  if (workspace) {
    headers['X-Paint-Studio-Workspace'] = encodeURIComponent(workspace);
  }
  const res = await fetchLoopback(url, {
    method: 'GET',
    token: transfer.token,
    headers,
    signal,
    timeoutMs: timeoutMs + 5_000,
    action: 'Wait for live canvas updates',
  });
  return (await res.json()) as CanonicalDocumentWaitResult;
}

export async function syncCanvasToCanonicalDocument(
  psdBytes: ArrayBuffer | Uint8Array | Blob,
  meta: {
    name?: string | null;
    activeFilePath?: string | null;
    dirty?: boolean;
    layerIds: string[];
    activeLayerId?: string;
  }
): Promise<{ revision: number; documentId: string }> {
  const transfer = await resolveTransferConfig();
  const workspace = appStore.workspace.trim();
  const url = workspace
    ? appendWorkspaceQuery(transfer.docSyncUrl, workspace)
    : transfer.docSyncUrl;
  const headers: Record<string, string> = {
    'Content-Type': 'image/vnd.adobe.photoshop',
    'X-Paint-Studio-Token': transfer.token,
    'X-Document-Name': encodeURIComponent((meta.name || 'Untitled').trim() || 'Untitled'),
    'X-Doc-Dirty': meta.dirty === false ? '0' : '1',
    'X-Doc-Layer-Ids': encodeURIComponent(JSON.stringify(meta.layerIds)),
  };
  if (workspace) {
    headers['X-Paint-Studio-Workspace'] = encodeURIComponent(workspace);
  }
  if (meta.activeLayerId) {
    headers['X-Doc-Active-Layer'] = meta.activeLayerId;
  }
  if (meta.activeFilePath !== undefined) {
    headers['X-Doc-Active-File'] = meta.activeFilePath
      ? encodeURIComponent(meta.activeFilePath)
      : '';
  }
  const body: BodyInit =
    psdBytes instanceof Uint8Array ? new Uint8Array(psdBytes).buffer : psdBytes;
  const res = await fetchLoopback(url, {
    method: 'POST',
    token: transfer.token,
    headers,
    body,
    timeoutMs: 20_000,
    action: 'Sync canvas edits to server',
  });
  const json = (await res.json()) as {
    document?: { revision?: number; documentId?: string };
  };
  return {
    revision: typeof json?.document?.revision === 'number' ? json.document.revision : 0,
    documentId: json?.document?.documentId || '',
  };
}

export async function openFileBinary(filePath: string): Promise<Response> {
  const workspace = appStore.workspace.trim();
  const transfer = await resolveTransferConfig(workspace || undefined);
  const url = workspace
    ? `${appendWorkspaceQuery(transfer.openUrl, workspace)}&path=${encodeURIComponent(filePath)}`
    : `${transfer.openUrl}?path=${encodeURIComponent(filePath)}`;
  const displayName = filePath.split(/[\\/]/).pop() || filePath;
  const headers: Record<string, string> = {
    'X-Paint-Studio-Token': transfer.token,
  };
  if (workspace) {
    headers['X-Paint-Studio-Workspace'] = encodeURIComponent(workspace);
  }
  try {
    return await fetchLoopback(url, {
      method: 'GET',
      token: transfer.token,
      headers,
      timeoutMs: 30_000,
      action: `Open "${displayName}"`,
    });
  } catch (err: unknown) {
    if (err instanceof LoopbackFetchError && typeof err.status === 'number') {
      throw new FileOpenError(err.status, filePath, displayName, err.message);
    }
    throw err;
  }
}

export async function saveFileBinary(
  bytes: Blob | Uint8Array | ArrayBuffer,
  options: { directory?: string; filename?: string; filePath?: string; mimeType: string }
): Promise<{ success: boolean; filename: string; path: string; size: number }> {
  const workspace = appStore.workspace.trim();
  const transfer = await resolveTransferConfig(workspace || undefined);
  const headers: Record<string, string> = {
    'Content-Type': options.mimeType,
    'X-Paint-Studio-Token': transfer.token,
  };
  if (workspace) {
    headers['X-Paint-Studio-Workspace'] = encodeURIComponent(workspace);
  }
  if (options.directory && options.filename) {
    headers['X-Directory'] = encodeURIComponent(options.directory);
    headers['X-Filename'] = encodeURIComponent(options.filename);
  } else if (options.filePath) {
    headers['X-File-Path'] = encodeURIComponent(options.filePath);
  }

  const body: BodyInit =
    bytes instanceof Uint8Array
      ? new Uint8Array(bytes).buffer
      : bytes;

  const url = workspace
    ? appendWorkspaceQuery(transfer.saveUrl, workspace)
    : transfer.saveUrl;
  const targetLabel = options.filename || options.filePath || 'artwork';
  const res = await fetchLoopback(url, {
    method: 'POST',
    token: transfer.token,
    headers,
    body,
    timeoutMs: 30_000,
    action: `Save "${targetLabel}"`,
  });
  return (await res.json()) as { success: boolean; filename: string; path: string; size: number };
}

export async function refineStagedImage(
  stagedId: string,
  preset: string,
  prompt?: string,
  options?: {
    faithfulness?: RefineFaithfulness;
    onprogress?: ToolProgressCallback;
    signal?: AbortSignal;
  }
): Promise<Blob> {
  const refinedHandle = await callRefineImage(
    { stagedId, preset, prompt, faithfulness: options?.faithfulness },
    {
      onprogress: options?.onprogress,
      signal: options?.signal,
    }
  );
  const res = await openStagedBinary(refinedHandle.stagedId, options?.signal);
  return await res.blob();
}

export async function downloadViaHostOrBrowser(options: {
  blob: Blob;
  filename: string;
  mimeType: string;
  triggerBrowserFallback: () => void;
  app?: Pick<App, 'getHostCapabilities' | 'downloadFile'>;
  stageForLink?: (
    blob: Blob,
    filename: string,
    mimeType: string
  ) => Promise<{ resourceUri: string }>;
}): Promise<'host' | 'cancelled' | 'browser'> {
  const appClient = options.app ?? mcpApp;
  const caps = appClient.getHostCapabilities();
  if (caps?.downloadFile) {
    try {
      let res: { isError?: boolean } | undefined;
      // For payloads > 512 KiB, stage over loopback and pass a resource_link to stay well under WebSocket caps
      if (options.blob.size > MAX_INLINE_BINARY_BYTES) {
        const stageFn = options.stageForLink ?? stageBinary;
        const staged = await stageFn(options.blob, options.filename, options.mimeType);
        res = await appClient.downloadFile({
          contents: [
            {
              type: 'resource_link',
              uri: staged.resourceUri,
              name: options.filename,
              mimeType: options.mimeType,
            },
          ],
        });
      } else {
        const bytes = new Uint8Array(await options.blob.arrayBuffer());
        res = await appClient.downloadFile({
          contents: [
            {
              type: 'resource',
              resource: {
                uri: `file:///${encodeURIComponent(options.filename)}`,
                mimeType: options.mimeType,
                blob: uint8ArrayToBase64(bytes),
              },
            },
          ],
        });
      }
      // SEP-1865: isError: true signals user cancellation or host policy denial — do not fall through to browser download
      if (res?.isError) {
        return 'cancelled';
      }
      return 'host';
    } catch (err) {
      console.warn('[Paint Studio] Host download unavailable, using browser download:', err);
    }
  }

  options.triggerBrowserFallback();
  return 'browser';
}

export function supportsContextResourceLink(caps?: McpUiHostCapabilities | null): boolean {
  const ctxCap = caps?.updateModelContext;
  if (!ctxCap) return false;
  const keys = Object.keys(ctxCap);
  return Boolean(ctxCap.resourceLink) || keys.length === 0;
}

export interface ChatAttachmentItem {
  imageBlob?: Blob;
  mimeType?: string;
  resourceLink?: {
    uri: string;
    name: string;
    title?: string;
    mimeType: string;
    description?: string;
  };
}

export async function sendChatMessage(
  text: string,
  options?: {
    imageBlob?: Blob;
    mimeType?: string;
    resourceLink?: { uri: string; name: string; mimeType: string; description?: string };
    items?: ChatAttachmentItem[];
    app?: Pick<App, 'getHostCapabilities' | 'sendMessage'>;
  }
): Promise<void> {
  const appClient = options?.app ?? mcpApp;
  const caps = appClient.getHostCapabilities();
  if (!caps?.message) {
    throw new Error('This view cannot send messages to chat. Open Paint Studio from an active chat panel to use Send.');
  }

  const content: McpUiMessageRequest['params']['content'] = [{ type: 'text', text }];
  const items: ChatAttachmentItem[] =
    options?.items && options.items.length > 0
      ? options.items
      : options?.imageBlob || options?.resourceLink
        ? [
            {
              imageBlob: options.imageBlob,
              mimeType: options.mimeType,
              resourceLink: options.resourceLink,
            },
          ]
        : [];

  let inlineBytesRemaining = MAX_INLINE_BINARY_BYTES;
  for (const item of items) {
    if (
      caps.message.image &&
      item.imageBlob &&
      item.imageBlob.size > 0 &&
      item.imageBlob.size <= inlineBytesRemaining
    ) {
      const bytes = new Uint8Array(await item.imageBlob.arrayBuffer());
      inlineBytesRemaining -= item.imageBlob.size;
      content.push({
        type: 'image',
        data: uint8ArrayToBase64(bytes),
        mimeType: item.mimeType || item.imageBlob.type || 'image/png',
      });
    } else if (caps.message.resourceLink && item.resourceLink) {
      content.push({
        type: 'resource_link',
        uri: item.resourceLink.uri,
        name: item.resourceLink.name,
        mimeType: item.resourceLink.mimeType,
        description: item.resourceLink.description,
      });
    }
  }

  const result = await appClient.sendMessage({
    role: 'user',
    content,
  });
  if (result?.isError) {
    throw new Error('Could not send artwork to chat. Try again or attach it to your next message.');
  }
}

export async function attachToModelContext(options: {
  text?: string;
  chipLabel?: string;
  chipDescription?: string;
  resourceUri?: string;
  name?: string;
  mimeType?: string;
  description?: string;
  imageBlob?: Blob;
  items?: ChatAttachmentItem[];
  app?: Pick<App, 'getHostCapabilities' | 'updateModelContext'>;
}): Promise<void> {
  const appClient = options.app ?? mcpApp;
  const caps = appClient.getHostCapabilities();
  if (!caps?.updateModelContext) {
    throw new Error('This view cannot attach context to chat. Open Paint Studio from an active chat panel to use Attach.');
  }

  const content: NonNullable<McpUiUpdateModelContextRequest['params']['content']> = [];
  const items: ChatAttachmentItem[] =
    options.items && options.items.length > 0
      ? options.items
      : options.resourceUri && options.name && options.mimeType
        ? [
            {
              imageBlob: options.imageBlob,
              mimeType: options.mimeType,
              resourceLink: {
                uri: options.resourceUri,
                name: options.name,
                title: options.chipLabel || options.name,
                mimeType: options.mimeType,
                description: options.description,
              },
            },
          ]
        : [];

  const resolvedChipLabel = (options.chipLabel || options.name || 'Paint Studio Context').trim();
  const resolvedChipDescription = (options.chipDescription || options.description || '').trim();
  const uiMetaForBlock = (includeGroup: boolean): Record<string, unknown> => ({
    'com.google.antigravity/ui': {
      label: resolvedChipLabel,
      ...(resolvedChipDescription ? { description: resolvedChipDescription } : {}),
      ...(includeGroup ? { group: { label: resolvedChipLabel } } : {}),
    },
  });

  let inlineBytesRemaining = MAX_INLINE_BINARY_BYTES;
  for (const item of items) {
    if (supportsContextResourceLink(caps) && item.resourceLink) {
      content.push({
        type: 'resource_link',
        uri: item.resourceLink.uri,
        name: item.resourceLink.name,
        title: item.resourceLink.title || resolvedChipLabel,
        mimeType: item.resourceLink.mimeType,
        description: item.resourceLink.description,
      });
    }
    if (
      caps.updateModelContext.image &&
      item.imageBlob &&
      item.imageBlob.size > 0 &&
      item.imageBlob.size <= inlineBytesRemaining
    ) {
      const bytes = new Uint8Array(await item.imageBlob.arrayBuffer());
      inlineBytesRemaining -= item.imageBlob.size;
      content.push({
        type: 'image',
        data: uint8ArrayToBase64(bytes),
        mimeType: item.mimeType || item.imageBlob.type || 'image/png',
      });
    }
  }

  const trimmedText = options.text?.trim();
  if (trimmedText) {
    content.push({
      type: 'text',
      text: trimmedText,
      _meta: uiMetaForBlock(content.length > 0),
    });
  } else if (content.length === 0 && options.name && options.resourceUri) {
    content.push({
      type: 'text',
      text: `${options.name}\nResource: ${options.resourceUri}`,
      _meta: uiMetaForBlock(false),
    });
  }

  // Collapse multi-block attachments into a single labeled pill on hosts supporting com.google.antigravity/ui
  if (content.length > 1) {
    for (const block of content) {
      if (!block._meta) {
        block._meta = uiMetaForBlock(true);
      }
    }
  }

  const result = (await appClient.updateModelContext({ content })) as
    | { isError?: boolean }
    | undefined;
  if (result?.isError) {
    throw new Error('Could not attach context to the next chat message. Try again or send it directly.');
  }
}

export async function clearModelContext(
  app?: Pick<App, 'getHostCapabilities' | 'updateModelContext'>
): Promise<void> {
  const appClient = app ?? mcpApp;
  const caps = appClient.getHostCapabilities();
  if (!caps?.updateModelContext) return;
  const result = (await appClient.updateModelContext({ content: [] })) as
    | { isError?: boolean }
    | undefined;
  if (result?.isError) {
    throw new Error('Could not clear attached chat context. Try again or reload Paint Studio.');
  }
}
