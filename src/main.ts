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

import '@danicat/mcp-app-kit-ui/tokens.css';
import '@danicat/mcp-app-kit-ui/primitives.css';
import '@danicat/mcp-app-kit-ui/auth-setup.css';
import './style.css';
import {
  AuthSetupController,
  createConfigureAISupportView,
} from '@danicat/mcp-app-kit-ui/auth-setup';
import { createConnectWorkspaceView } from '@danicat/mcp-app-kit-ui/bind';
import { CanvasEngine } from './engine/CanvasEngine.ts';
import { AgentDock } from './ui/AgentDock.ts';
import { mountAiRefineBar } from './ui/AiRefineBar.ts';
import { Header } from './ui/Header.ts';
import { LayerPanel } from './ui/LayerPanel.ts';
import { NotificationManager } from './ui/Notification.ts';
import { PropertyBar } from './ui/PropertyBar.ts';
import { SettingsDialog } from './ui/SettingsDialog.ts';
import { Toolbar } from './ui/Toolbar.ts';
import { installClipboardAndDropHandlers } from './utils/clipboard.ts';
import { loadBlobOrFileIntoEngine } from './utils/imageIO.ts';
import { parsePsd } from './utils/psd.ts';
import {
  FileOpenError,
  callAppGetSettings,
  callConfigureEnterpriseAuth,
  callGetState,
  callRefreshAuth,
  callSavePreferences,
  callWaitWorkspaceBind,
  extractWorkspaceFromPayload,
  formatErrorMessage,
  getActiveWorkspace,
  getActiveWorktree,
  getAppState,
  getAuthSettings,
  getHostCapabilities,
  getHostContext,
  initMcpApp,
  openFileBinary,
  sendChatMessage,
  setActiveWorkspaceState,
  setUserThemePreference,
  toAuthStatusSnapshot,
  type AuthSettingsState,
  type CanvasPreset,
  type InitialFileSpec,
  type PaintStudioOpenPayload,
  type PaintStudioPreferences,
} from './utils/api.ts';

function parseCanvasPreset(
  preset?: CanvasPreset | null
): { width: number; height: number } | null {
  if (!preset) return null;
  const match = /^(\d+)x(\d+)$/.exec(preset);
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    return null;
  }
  return { width, height };
}

async function copyTextToClipboard(text: string): Promise<void> {
  if (!text) {
    throw new Error('No credentials file path available to copy.');
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Fall through to execCommand fallback for sandboxed iframes
    }
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  textarea.style.top = '0';
  document.body.appendChild(textarea);
  try {
    textarea.focus();
    textarea.select();
    const ok = document.execCommand('copy');
    if (!ok) {
      throw new Error('Clipboard access is unavailable.');
    }
  } finally {
    textarea.remove();
  }
}

async function loadInitialFile(engine: CanvasEngine, fileSpec: InitialFileSpec): Promise<void> {
  NotificationManager.info(`Opening "${fileSpec.name}"...`);
  const res = await openFileBinary(fileSpec.path);
  if (fileSpec.ext === '.psd' || fileSpec.name.toLowerCase().endsWith('.psd')) {
    const buffer = await res.arrayBuffer();
    parsePsd(buffer, engine);
    engine.fitToViewport();
    NotificationManager.success(`Opened PSD "${fileSpec.name}" with layers`);
    return;
  }

  const blob = await res.blob();
  const { width, height } = await loadBlobOrFileIntoEngine(engine, blob, fileSpec.name, {
    asNewLayer: Boolean(fileSpec.asLayer),
    fitToViewport: !fileSpec.asLayer,
  });
  NotificationManager.success(
    fileSpec.asLayer
      ? `Inserted "${fileSpec.name}" as layer`
      : `Opened "${fileSpec.name}" (${width}×${height})`
  );
}

async function initStudio(): Promise<void> {
  try {
    const viewportContainer = document.getElementById('canvas-viewport-container');
    const workspaceBody = document.getElementById('workspace-body');
    const headerBar = document.getElementById('header-bar');
    const zoneStrip = document.getElementById('zone-strip');
    const propertyBarContainer = document.getElementById('property-bar');
    const aiRefineBarContainer = document.getElementById('ai-refine-bar');
    const toolbarContainer = document.getElementById('toolbar-container');
    const layersContainer = document.getElementById('layers-container');
    const agentDockContainer = document.getElementById('agent-dock');
    const authSetupRoot = document.getElementById('auth-setup-root');
    const connectWorkspaceRoot = document.getElementById('connect-workspace-view');

    if (
      !viewportContainer ||
      !headerBar ||
      !toolbarContainer ||
      !layersContainer ||
      !agentDockContainer ||
      !authSetupRoot ||
      !connectWorkspaceRoot
    ) {
      throw new Error(
        'Required containers not found for Paint Studio. Missing elements: ' +
          [
            !viewportContainer && '#canvas-viewport-container',
            !headerBar && '#header-bar',
            !toolbarContainer && '#toolbar-container',
            !layersContainer && '#layers-container',
            !agentDockContainer && '#agent-dock',
            !authSetupRoot && '#auth-setup-root',
            !connectWorkspaceRoot && '#connect-workspace-view',
          ]
            .filter(Boolean)
            .join(', ')
      );
    }

    let userHasEdited = false;
    let applyingInitialPrefs = false;
    let connected = false;
    let startupReady = false;
    let handlingExternalBind = false;

    let currentFilePath: string | null = null;
    let currentFileMtimeMs: number | null = null;
    let pendingToolResultPayload: PaintStudioOpenPayload | null = null;

    let prefTimer: ReturnType<typeof setTimeout> | null = null;

    const setTrackedFile = (
      path: string | null,
      mtimeMs: number | null = null
    ) => {
      currentFilePath = path;
      currentFileMtimeMs = mtimeMs;
    };

    const resetDocumentEditState = () => {
      userHasEdited = false;
    };

    const engine = new CanvasEngine(viewportContainer, 800, 600);

    let settingsDialog: SettingsDialog | null = null;
    let agentDock: AgentDock | null = null;
    let propertyBar: PropertyBar | null = null;

    const resetBlankCanvas = (width: number, height: number) => {
      engine.resizeDocument(width, height);
      engine.initDefaultDocument();
      engine.fitToViewport();
      userHasEdited = false;
    };

    const header = new Header(engine, headerBar, {
      onDocumentReset: resetDocumentEditState,
      onOpenSettings: () => settingsDialog?.open(),
      onFileTracked: ({ path, mtimeMs }) => {
        setTrackedFile(path, mtimeMs ?? null);
      },
      onNewCanvas: (w, h) => {
        resetBlankCanvas(w, h);
        setTrackedFile(null, null);
        header.setCurrentDocumentName(null);
        agentDock?.refreshChips();
        NotificationManager.success(`Created new canvas (${w}×${h})`);
      },
      onResizeCanvas: (w, h) => {
        engine.resizeDocument(w, h);
        engine.fitToViewport();
        agentDock?.refreshChips();
        NotificationManager.success(`Resized canvas to ${w}×${h}`);
      },
    });

    const aiRefine = aiRefineBarContainer
      ? mountAiRefineBar(aiRefineBarContainer, engine, {
          onVisibilityChange: (open) => {
            propertyBar?.setAiRefineExpanded(open);
          },
        })
      : null;

    const clipboardHandlers = installClipboardAndDropHandlers({
      engine,
      dropTarget: workspaceBody ?? viewportContainer,
      getDocumentName: () => header.getCurrentDocumentName(),
      setDocumentName: (name) => header.setCurrentDocumentName(name),
      onDocumentReplaced: () => {
        setTrackedFile(null, null);
        resetDocumentEditState();
      },
      onCanvasChanged: () => agentDock?.refreshChips(),
    });

    propertyBar = propertyBarContainer
      ? new PropertyBar(engine, propertyBarContainer, {
          onToggleAiRefine: () => aiRefine?.toggle() ?? false,
          onPasteTrigger: () => clipboardHandlers.triggerPasteAction(),
        })
      : null;

    const persistPreferencesNow = async (): Promise<void> => {
      if (!connected || applyingInitialPrefs) return;
      await callSavePreferences({
        brushSize: engine.brushSize,
        brushOpacity: engine.brushOpacity,
        primaryColor: engine.primaryColor,
        secondaryColor: engine.secondaryColor,
      });
    };

    const schedulePrefPersist = () => {
      if (!connected || applyingInitialPrefs) return;
      if (prefTimer) clearTimeout(prefTimer);
      prefTimer = setTimeout(() => {
        prefTimer = null;
        void persistPreferencesNow().catch((err) => {
          console.warn('[Paint Studio] Failed to persist preferences:', err);
        });
      }, 450);
    };

    const toolbar = new Toolbar(engine, toolbarContainer, {
      onToolSizeAdjusted: schedulePrefPersist,
      onToggleAiRefine: () => {
        aiRefine?.toggle();
      },
    });

    new LayerPanel(engine, layersContainer, {
      onClose: () => header.setDrawer(null),
    });

    agentDock = new AgentDock(engine, agentDockContainer, {
      getDocumentName: () => header.getCurrentDocumentName(),
      getWorktree: () => getActiveWorktree(),
    });

    const setStageInteractive = (enabled: boolean) => {
      const inertTargets = [
        toolbarContainer,
        viewportContainer,
        zoneStrip,
        agentDockContainer,
      ];
      for (const el of inertTargets) {
        if (!el) continue;
        if (enabled) {
          el.removeAttribute('inert');
        } else {
          el.setAttribute('inert', '');
        }
      }
    };

    const drainPendingToolResult = async (): Promise<void> => {
      if (pendingToolResultPayload) {
        const queued = pendingToolResultPayload;
        pendingToolResultPayload = null;
        await applyPayload(queued);
      }
    };

    // Gate 1 (Auth): Kit-powered centered 2-tab Configure AI support screen
    const authController = new AuthSetupController({
      status: toAuthStatusSnapshot(getAuthSettings()),
      open: false,
      allowDismiss: false,
      bridge: {
        configureEnterpriseAuth: async ({ project, location }) => {
          const updated = await callConfigureEnterpriseAuth({ project, location });
          return { status: toAuthStatusSnapshot(updated) };
        },
        refreshAuth: async ({ expected_backend }) => {
          const updated = await callRefreshAuth(expected_backend);
          const status = toAuthStatusSnapshot(updated);
          const ok = Boolean(
            updated.auth.configured && updated.auth.backend === expected_backend
          );
          return {
            ok,
            status,
            message: updated.auth.detail || undefined,
          };
        },
      },
      onContinue: () => {
        authSetupRoot.hidden = true;
        void drainPendingToolResult().finally(() => {
          syncWorkspaceGate();
        });
      },
      onDismiss: () => {
        authSetupRoot.hidden = true;
        void drainPendingToolResult().finally(() => {
          syncWorkspaceGate();
        });
      },
      onStateChange: (snap) => {
        authSetupRoot.hidden = !snap.authSetupOpen;
      },
    });

    const authSetupView = createConfigureAISupportView({
      controller: authController,
      copyText: copyTextToClipboard,
    });
    authSetupRoot.replaceChildren(authSetupView.element);

    const openAuthSetup = (settings: AuthSettingsState, allowDismiss: boolean) => {
      const status = toAuthStatusSnapshot(settings);
      authController.resetLocationEdited();
      authController.receiveStatusUpdate(status);
      authController.setEnterpriseFields({
        project: status.project ?? '',
        location: status.location ?? 'global',
      });
      authController.resetLocationEdited();
      authController.open({
        allowDismiss,
        tab: status.backend === 'gemini_api' ? 'api_key' : 'enterprise',
      });
      syncWorkspaceGate();
    };

    window.addEventListener(
      'keydown',
      (e: KeyboardEvent) => {
        if (e.key !== 'Escape') return;
        const snap = authController.getSnapshot();
        if (!snap.authSetupOpen) return;
        e.preventDefault();
        e.stopPropagation();
        if (snap.allowDismiss && snap.busyAction === null) {
          authController.dismiss();
        }
      },
      true
    );

    // Gate 2 (Connect Workspace): Kit-powered Zone 3 unbound card + sequential wait loop
    const connectWorkspaceHandle = createConnectWorkspaceView<PaintStudioOpenPayload>({
      appName: 'Paint Studio',
      entrypointTool: 'open_paint_studio',
      canSendMessage: Boolean(getHostCapabilities()?.message),
      sendMessage: async (text) => {
        await sendChatMessage(text);
      },
      callWaitTool: async ({ bind_token, timeout_ms }, signal) => {
        const res = await callWaitWorkspaceBind(bind_token, timeout_ms, signal);
        if (res.bound && res.payload) {
          return { status: 'bound', payload: res.payload };
        }
        return { status: 'pending' };
      },
      onBound: (payload) => {
        if (handlingExternalBind) return;
        void applyPayload(payload);
      },
    });
    connectWorkspaceRoot.replaceChildren(connectWorkspaceHandle.element);

    const syncWorkspaceGate = () => {
      const bound = Boolean(getActiveWorkspace());
      const authOpen = authController.getSnapshot().authSetupOpen;
      header.refreshWorkspaceHeader();
      authSetupRoot.hidden = !authOpen;

      if (bound) {
        connectWorkspaceRoot.hidden = true;
        setStageInteractive(!authOpen);
      } else {
        header.closeAllDrawers();
        aiRefine?.close();
        setStageInteractive(false);
        connectWorkspaceHandle.setCanSendMessage(Boolean(getHostCapabilities()?.message));
        connectWorkspaceRoot.hidden = authOpen;
      }
    };

    settingsDialog = new SettingsDialog({
      onOpenConfigureAi: async () => {
        try {
          const fresh = await callAppGetSettings();
          openAuthSetup(fresh, fresh.auth.configured);
        } catch (err) {
          const cached = getAuthSettings();
          if (cached) {
            openAuthSetup(cached, cached.auth.configured);
          } else {
            NotificationManager.error(
              'Could Not Open AI Setup',
              formatErrorMessage(err, 'Could not load AI authentication settings.')
            );
          }
        }
      },
    });

    requestAnimationFrame(() => {
      engine.fitToViewport();
    });

    const flushPendingSaves = async (): Promise<void> => {
      connectWorkspaceHandle.cancel();
      if (prefTimer) {
        clearTimeout(prefTimer);
        prefTimer = null;
        await persistPreferencesNow().catch(() => {});
      }
    };

    engine.addHistoryChangeListener(() => {
      if (engine.history.canUndo()) {
        userHasEdited = true;
      }
    });

    const applyPreferences = (prefs?: PaintStudioPreferences | null): void => {
      if (!prefs || applyingInitialPrefs) return;
      applyingInitialPrefs = true;
      try {
        if (prefs.theme === 'host' || prefs.theme === 'light' || prefs.theme === 'dark') {
          setUserThemePreference(prefs.theme);
        }
        header.applySavedDefaults({
          lastSaveBasename: prefs.lastSaveBasename,
          lastFormat: prefs.lastFormat,
        });
        if (!userHasEdited) {
          if (typeof prefs.brushSize === 'number') {
            engine.brushSize = prefs.brushSize;
          }
          if (typeof prefs.brushOpacity === 'number') {
            engine.brushOpacity = prefs.brushOpacity;
          }
          if (prefs.primaryColor) {
            engine.primaryColor = prefs.primaryColor;
          }
          if (prefs.secondaryColor) {
            engine.secondaryColor = prefs.secondaryColor;
          }
          const presetDims = parseCanvasPreset(prefs.canvasPreset);
          if (
            presetDims &&
            (presetDims.width !== engine.width || presetDims.height !== engine.height)
          ) {
            resetBlankCanvas(presetDims.width, presetDims.height);
            agentDock?.refreshChips();
          }
          toolbar.updateColorSwatches();
          propertyBar?.syncActiveTool(engine.activeTool);
        }
      } finally {
        applyingInitialPrefs = false;
      }
    };

    const applyPayload = async (payload: PaintStudioOpenPayload) => {
      const incomingWorkspace = extractWorkspaceFromPayload(payload);
      if (incomingWorkspace) {
        handlingExternalBind = true;
        try {
          connectWorkspaceHandle.notifyExternalBound(payload);
        } finally {
          handlingExternalBind = false;
        }
        setActiveWorkspaceState(incomingWorkspace, payload.worktree ?? null);
        if (!getAppState()?.transfer?.token) {
          await callGetState(incomingWorkspace);
        }
        syncWorkspaceGate();
      } else if (payload.needsWorkspace || !getActiveWorkspace()) {
        syncWorkspaceGate();
      }

      if (!getActiveWorkspace()) {
        return;
      }

      const requestedDims =
        payload.hasExplicitCanvasDims &&
        typeof payload.width === 'number' &&
        typeof payload.height === 'number'
          ? { width: payload.width, height: payload.height }
          : null;

      if (payload.initialFileError) {
        NotificationManager.fileNotFound({
          displayName: payload.initialFileError.displayName,
          filePath: payload.initialFileError.filePath,
          onOpenBlankCanvas: () => {
            resetBlankCanvas(requestedDims?.width ?? 800, requestedDims?.height ?? 600);
            setTrackedFile(null, null);
            header.setCurrentDocumentName(null);
            agentDock?.refreshChips();
          },
        });
        return;
      }

      if (payload.initialFile) {
        const isLayerInsert = Boolean(payload.initialFile.asLayer ?? payload.asLayer);
        const isSameFileUnchanged =
          !isLayerInsert &&
          currentFilePath !== null &&
          currentFilePath === payload.initialFile.path &&
          currentFileMtimeMs !== null &&
          payload.initialFile.mtimeMs !== undefined &&
          currentFileMtimeMs === payload.initialFile.mtimeMs &&
          userHasEdited;

        if (isSameFileUnchanged) {
          NotificationManager.info(
            `Kept your unsaved edits to "${payload.initialFile.name}".`
          );
          return;
        }

        try {
          await loadInitialFile(engine, {
            ...payload.initialFile,
            asLayer: isLayerInsert,
          });
          if (!isLayerInsert) {
            setTrackedFile(payload.initialFile.path, payload.initialFile.mtimeMs ?? null);
            header.setCurrentDocumentName(payload.initialFile.name);
            userHasEdited = false;
          } else {
            userHasEdited = true;
          }
          agentDock?.refreshChips();
        } catch (err) {
          if (err instanceof FileOpenError && err.statusCode === 404) {
            NotificationManager.fileNotFound({
              displayName: err.displayName,
              filePath: err.filePath,
              onOpenBlankCanvas: () => {
                resetBlankCanvas(800, 600);
                setTrackedFile(null, null);
                header.setCurrentDocumentName(null);
                agentDock?.refreshChips();
              },
            });
          } else {
            NotificationManager.error(
              'Failed to Open File',
              formatErrorMessage(err, 'Could not open file.')
            );
          }
        }
        return;
      }

      if (
        !userHasEdited &&
        !payload.initialFile &&
        requestedDims &&
        (requestedDims.width !== engine.width || requestedDims.height !== engine.height)
      ) {
        resetBlankCanvas(requestedDims.width, requestedDims.height);
        setTrackedFile(null, null);
        agentDock?.refreshChips();
      }
    };

    // Start in clean unbound state until a bound tool result or bind handshake completes
    syncWorkspaceGate();

    // Register all MCP App v2 listeners and teardown handler BEFORE connect()
    await initMcpApp({
      onToolInput: ({ arguments: args }) => {
        const rawTarget = typeof args?.target === 'string' ? args.target.trim() : '';
        if (rawTarget) {
          const name = rawTarget.split(/[\\/]/).pop() || rawTarget;
          NotificationManager.info(`Loading "${name}"...`);
        }
      },
      onToolResult: (result) => {
        if (result.isError) {
          const textPart = result.content?.find((c) => c.type === 'text');
          const msg =
            textPart && 'text' in textPart && typeof textPart.text === 'string'
              ? textPart.text
              : 'The action could not be completed.';
          NotificationManager.error('Paint Studio Error', msg);
          return;
        }
        const structured = result.structuredContent as unknown as PaintStudioOpenPayload | undefined;
        if (structured) {
          // Never auto-close Configure AI support while it is open; queue until Continue
          if (!startupReady || authController.getSnapshot().authSetupOpen) {
            pendingToolResultPayload = structured;
          } else {
            void applyPayload(structured);
          }
        }
      },
      onToolCancelled: (params) => {
        NotificationManager.info(
          params.reason ? `Cancelled: ${params.reason}` : 'Operation cancelled'
        );
      },
      onHostContextChanged: (ctx) => {
        header.syncHostContext(ctx);
        agentDock?.syncCapabilities();
        connectWorkspaceHandle.setCanSendMessage(Boolean(getHostCapabilities()?.message));
        if (!getActiveWorkspace() && !authController.getSnapshot().authSetupOpen) {
          connectWorkspaceRoot.hidden = false;
        }
        if (ctx.displayMode !== undefined) {
          requestAnimationFrame(() => {
            engine.fitToViewport();
          });
        }
      },
      onTeardown: flushPendingSaves,
    });

    connected = true;
    header.syncHostContext(getHostContext());
    agentDock.syncCapabilities();
    connectWorkspaceHandle.setCanSendMessage(Boolean(getHostCapabilities()?.message));

    // Single startup RPC bootstrapping transfer, settings, preferences, and staged state
    const appState = await callGetState();

    // Apply saved preferences immediately on boot (before auth gate or pending tool results)
    applyPreferences(appState.preferences);

    // Eagerly persist tool preferences as edits occur
    engine.addColorChangeListener(schedulePrefPersist);
    propertyBarContainer?.addEventListener('change', schedulePrefPersist);

    startupReady = true;

    const authSettings = getAuthSettings();
    if (!authSettings?.auth) {
      throw new Error(
        'Could not load AI authentication settings. Reopen Paint Studio and try again.'
      );
    }

    // Gate 1 (Auth): Require configured AI support before entering the workspace
    if (!authSettings.auth.configured) {
      openAuthSetup(authSettings, false);
      return;
    }

    authController.receiveStatusUpdate(toAuthStatusSnapshot(authSettings));

    // Apply queued tool result (from open_paint_studio) if any arrived during startup
    await drainPendingToolResult();

    // Gate 2 (Connect Workspace): Show unbound card if no workspace is pinned
    syncWorkspaceGate();
  } catch (err: unknown) {
    console.error('[Paint Studio] Initialization error:', err);
    NotificationManager.fatal('Application Initialization Failed', err);
  }
}

if (document.readyState === 'loading') {
  window.addEventListener(
    'DOMContentLoaded',
    () => {
      void initStudio();
    },
    { once: true }
  );
} else {
  void initStudio();
}

window.addEventListener('error', (event) => {
  console.error('[Paint Studio] Uncaught Window Error:', event);
  NotificationManager.fatal('Uncaught Runtime Error', event.error || event.message);
});

window.addEventListener('unhandledrejection', (event) => {
  console.error('[Paint Studio] Unhandled Promise Rejection:', event);
  NotificationManager.fatal('Unhandled Promise Rejection', event.reason);
});
