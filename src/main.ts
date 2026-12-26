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
  createConfigureAISupportDialog,
  ensureAIAuth,
  openConfigureAISupport,
  type ConfigureAISupportDialogHandle,
} from '@danicat/mcp-app-kit-ui/auth-setup';
import {
  DEFAULT_BIND_REJECT_REASON,
  createWorkspaceBindControl,
  isScratchWorkspacePath,
  type WorkspaceBindControlHandle,
} from '@danicat/mcp-app-kit-ui/bind';
import {
  filterDraftsForScope,
  type DraftSummary,
} from '@danicat/mcp-app-kit-ui/drafts';
import { initKitTooltips } from '@danicat/mcp-app-kit-ui/feedback';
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
import { parsePsd, serializePsd } from './utils/psd.ts';
import {
  FileOpenError,
  LoopbackFetchError,
  callAppGetSettings,
  callConfigureEnterpriseAuth,
  callGetState,
  callRefreshAuth,
  callSavePreferences,
  callWaitWorkspaceBind,
  discardUnsavedDraft,
  extractWorkspaceFromPayload,
  fetchCanonicalDocumentSnapshot,
  fetchUnsavedDraft,
  formatErrorMessage,
  getActiveWorkspace,
  getActiveWorktree,
  getAppState,
  getAuthSettings,
  getHostCapabilities,
  getHostContext,
  initMcpApp,
  openFileBinary,
  persistUnsavedDraft,
  sendChatMessage,
  setActiveWorkspaceState,
  setPreferencesSnapshot,
  setToolbarLayoutMode,
  setUserThemePreference,
  syncCanvasToCanonicalDocument,
  toAuthStatusSnapshot,
  waitForCanonicalDocumentChange,
  type AuthSettingsState,
  type CanvasPreset,
  type InitialFileSpec,
  type PaintStudioOpenPayload,
  type PaintStudioPreferences,
  type UnsavedDraftInfo,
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
    const propertyBarContainer = document.getElementById('property-bar');
    const aiRefineBarContainer = document.getElementById('ai-refine-bar');
    const toolbarContainer = document.getElementById('toolbar-container');
    const layersContainer = document.getElementById('layers-container');
    const agentDockContainer = document.getElementById('agent-dock');

    initKitTooltips({ root: document });

    if (
      !viewportContainer ||
      !headerBar ||
      !toolbarContainer ||
      !layersContainer ||
      !agentDockContainer
    ) {
      throw new Error(
        'Required containers not found for Paint Studio. Missing elements: ' +
          [
            !viewportContainer && '#canvas-viewport-container',
            !headerBar && '#header-bar',
            !toolbarContainer && '#toolbar-container',
            !layersContainer && '#layers-container',
            !agentDockContainer && '#agent-dock',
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
    let draftSaveTimer: ReturnType<typeof setTimeout> | null = null;
    let docSyncTimer: ReturnType<typeof setTimeout> | null = null;
    let draftSaveDirty = false;
    let docSyncDirty = false;
    let restoringDraft = false;
    let applyingRemoteDoc = false;
    let syncedRevision = -1;
    let syncedSettingsRevision = 0;
    let liveSyncAbort: AbortController | null = null;
    let liveSyncAvailable = false;
    let syncNoticeVisible = false;
    let triggerAcceptedRefineSave: (() => void) | null = null;

    let workspaceBindControlRef: WorkspaceBindControlHandle<PaintStudioOpenPayload> | null = null;

    const hideDraftRecoveryBanner = () => {
      workspaceBindControlRef?.hideNotice();
    };

    const clearScopedDraftOnDisk = () => {
      if (draftSaveTimer) {
        clearTimeout(draftSaveTimer);
        draftSaveTimer = null;
      }
      draftSaveDirty = false;
      hideDraftRecoveryBanner();
      if (connected && getAppState()?.transfer?.token) {
        void discardUnsavedDraft().catch((err) => {
          console.warn('[Paint Studio] Failed to clear unsaved draft:', err);
        });
      }
    };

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
    let toolbar: Toolbar | null = null;
    let authDialog: ConfigureAISupportDialogHandle | null = null;

    setToolbarLayoutMode('wrap');

    const resetBlankCanvas = (
      width: number,
      height: number,
      background: 'white' | 'transparent' = 'white'
    ) => {
      engine.resizeDocument(width, height);
      engine.initDefaultDocument(background);
      engine.fitToViewport();
      userHasEdited = false;
    };

    let applyPayloadRef: ((payload: PaintStudioOpenPayload) => Promise<void>) | null = null;
    const appRootEl = document.getElementById('app-root');

    const workspaceBindControl: WorkspaceBindControlHandle<PaintStudioOpenPayload> =
      createWorkspaceBindControl<PaintStudioOpenPayload>({
        appName: 'Paint Studio',
        entrypointTool: 'open_paint_studio',
        canSendMessage: Boolean(getHostCapabilities()?.message),
        unboundMode: 'scratch-resource',
        lockTarget: appRootEl,
        overlayParent: document.body,
        autoMountNoticeSlot: true,
        sendMessage: async (text) => {
          await sendChatMessage(text);
        },
        callWaitTool: async ({ bind_token, timeout_ms }, signal) => {
          const res = await callWaitWorkspaceBind(bind_token, timeout_ms, signal);
          if (res.bound && res.payload) {
            return { status: 'bound', payload: res.payload };
          }
          if (res.rejected || res.status === 'rejected') {
            return {
              status: 'rejected',
              reason: res.reason || DEFAULT_BIND_REJECT_REASON,
            };
          }
          return { status: 'pending' };
        },
        onBound: (payload) => {
          if (handlingExternalBind) return;
          void applyPayloadRef?.(payload);
        },
      });
    workspaceBindControlRef = workspaceBindControl;

    const header = new Header(engine, headerBar, {
      onDocumentReset: resetDocumentEditState,
      onOpenSettings: () => settingsDialog?.open(),
      workspaceBindElement: workspaceBindControl.element,
      onResizeDrawerVisibilityChange: (open) => {
        toolbar?.setResizeActive(open);
      },
      onFileTracked: ({ path, mtimeMs }) => {
        setTrackedFile(path, mtimeMs ?? null);
        if (path) {
          hideDraftRecoveryBanner();
        }
      },
      onFileSaved: () => {
        clearScopedDraftOnDisk();
      },
      onNewCanvas: (w, h, background) => {
        resetBlankCanvas(w, h, background);
        setTrackedFile(null, null);
        header.setCurrentDocumentName(null);
        clearScopedDraftOnDisk();
        agentDock?.refreshChips();
        NotificationManager.success(
          `Created new ${background === 'transparent' ? 'transparent ' : ''}canvas (${w}×${h})`
        );
      },
      onResizeCanvas: (w, h) => {
        engine.resizeDocument(w, h);
        engine.fitToViewport();
        agentDock?.refreshChips();
        NotificationManager.success(`Resized canvas to ${w}×${h}`);
      },
    });

    const hydrateAuthController = (settings?: AuthSettingsState | null): void => {
      if (!settings) return;
      const status = toAuthStatusSnapshot(settings);
      authController.resetLocationEdited();
      authController.receiveStatusUpdate(status);
      authController.setEnterpriseFields({
        project: status.project ?? '',
        location: status.location ?? 'global',
      });
      authController.resetLocationEdited();
    };

    const ensureAiConfiguredForRefine = async (): Promise<boolean> => {
      let current = getAuthSettings();
      if (current?.auth?.configured) {
        return true;
      }
      if (connected && !current) {
        try {
          current = await callAppGetSettings();
        } catch (err) {
          NotificationManager.error(
            'App AI Not Configured',
            formatErrorMessage(err, 'Configure App AI in Settings (⌘,) before using Gemini Refine.')
          );
          return false;
        }
      }
      hydrateAuthController(current);
      if (current?.auth?.configured) {
        return true;
      }
      if (!authDialog) {
        return false;
      }
      const verified = await ensureAIAuth(authDialog, {
        tab: current?.auth?.backend === 'gemini_api' ? 'api_key' : 'enterprise',
        reason: 'Configure App AI to use Gemini Refine.',
      });
      settingsDialog?.refreshAuthCard();
      return Boolean(verified?.configured);
    };

    const aiRefine = aiRefineBarContainer
      ? mountAiRefineBar(aiRefineBarContainer, engine, {
          onVisibilityChange: (open) => {
            propertyBar?.setAiRefineExpanded(open);
          },
          ensureAiConfigured: ensureAiConfiguredForRefine,
          onAccepted: () => {
            triggerAcceptedRefineSave?.();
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

    toolbar = new Toolbar(engine, toolbarContainer, {
      onToolSizeAdjusted: schedulePrefPersist,
      onToggleAiRefine: () => {
        void aiRefine?.toggle();
      },
      onToggleResize: () => {
        header.toggleResizeDrawer();
      },
    });

    new LayerPanel(engine, layersContainer, {
      onClose: () => header.setDrawer(null),
    });

    agentDock = new AgentDock(engine, agentDockContainer, {
      getDocumentName: () => header.getCurrentDocumentName(),
      getWorktree: () => getActiveWorktree(),
    });

    const drainPendingToolResult = async (): Promise<void> => {
      if (pendingToolResultPayload) {
        const queued = pendingToolResultPayload;
        pendingToolResultPayload = null;
        await applyPayload(queued);
      }
    };

    // Lazy App AI Auth (#7): Shadow-DOM native `<dialog closedby="any">` modal,
    // never blocking first launch; opens on demand from Gemini Refine or Settings (⌘,)
    const authController = new AuthSetupController({
      status: toAuthStatusSnapshot(getAuthSettings()),
      open: false,
      allowDismiss: true,
      mandatory: false,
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
        settingsDialog?.refreshAuthCard();
        void drainPendingToolResult().finally(() => {
          header.refreshWorkspaceHeader();
        });
      },
      onDismiss: () => {
        void drainPendingToolResult().finally(() => {
          header.refreshWorkspaceHeader();
        });
      },
    });

    authDialog = createConfigureAISupportDialog({
      controller: authController,
      mountParent: document.body,
      copyText: copyTextToClipboard,
    });

    settingsDialog = new SettingsDialog({
      onOpenConfigureAi: async () => {
        let fresh: AuthSettingsState | null = getAuthSettings();
        if (connected) {
          try {
            fresh = await callAppGetSettings();
          } catch (err) {
            if (!fresh) {
              NotificationManager.error(
                'Could Not Open AI Setup',
                formatErrorMessage(err, 'Could not load App AI authentication settings.')
              );
              return;
            }
          }
        }
        hydrateAuthController(fresh);
        settingsDialog?.close();
        if (authDialog) {
          await openConfigureAISupport(authDialog, {
            tab: fresh?.auth?.backend === 'gemini_api' ? 'api_key' : 'enterprise',
          });
          settingsDialog?.refreshAuthCard();
        }
      },
    });

    requestAnimationFrame(() => {
      engine.fitToViewport();
    });

    const persistDraftNow = async (): Promise<void> => {
      if (!connected || !userHasEdited || restoringDraft || !getAppState()?.transfer?.token) return;
      draftSaveDirty = false;
      const psdBuffer = serializePsd(engine);
      await persistUnsavedDraft(psdBuffer, {
        documentName: header.getCurrentDocumentName() || 'Untitled',
        width: engine.width,
        height: engine.height,
        layerCount: engine.layers.length,
      });
    };

    const scheduleDraftAutosave = () => {
      if (!connected || !userHasEdited || restoringDraft) return;
      draftSaveDirty = true;
      if (draftSaveTimer) clearTimeout(draftSaveTimer);
      draftSaveTimer = setTimeout(() => {
        draftSaveTimer = null;
        void persistDraftNow().catch((err) => {
          console.warn('[Paint Studio] Failed to autosave draft:', err);
        });
      }, 1500);
    };

    const showDraftRecoveryBanner = (draft?: UnsavedDraftInfo | null): void => {
      if (!draft || userHasEdited) {
        hideDraftRecoveryBanner();
        return;
      }

      const activeWorkspace = getActiveWorkspace();
      const summary: DraftSummary = {
        name: draft.documentName || 'Untitled',
        scope: draft.scope,
        ...(draft.scope === 'workspace' && activeWorkspace ? { workspace: activeWorkspace } : {}),
        size: draft.size,
        updatedAt: new Date(draft.updatedAt).toISOString(),
      };
      const scoped = filterDraftsForScope([summary], activeWorkspace);
      if (scoped.length === 0) {
        hideDraftRecoveryBanner();
        return;
      }

      workspaceBindControl.showDraftRecovery(scoped[0], {
        onOpen: () => {
          restoringDraft = true;
          void fetchUnsavedDraft()
            .then((buffer) => {
              parsePsd(buffer, engine);
              engine.fitToViewport();
              if (draft.documentName && draft.documentName !== 'Untitled') {
                header.setCurrentDocumentName(draft.documentName);
              }
              setTrackedFile(null, null);
              userHasEdited = true;
              hideDraftRecoveryBanner();
              agentDock?.refreshChips();
              NotificationManager.success('Restored unsaved draft.');
            })
            .catch((err) => {
              NotificationManager.error(
                'Failed to Open Draft',
                formatErrorMessage(err, 'Could not restore the unsaved draft.')
              );
              showDraftRecoveryBanner(draft);
            })
            .finally(() => {
              restoringDraft = false;
            });
        },
        onDismiss: () => {
          void discardUnsavedDraft().catch((err) => {
            NotificationManager.error(
              'Failed to Dismiss Draft',
              formatErrorMessage(err, 'Could not delete the unsaved draft.')
            );
          });
        },
      });
    };

    const applyRemoteDocumentSnapshot = async (
      preserveViewport: boolean,
      onlyIfNonZero = false
    ): Promise<boolean> => {
      if (!connected || !getAppState()?.transfer?.token) return false;
      const snap = await fetchCanonicalDocumentSnapshot();
      liveSyncAvailable = true;
      if (onlyIfNonZero && snap.revision === 0) {
        syncedRevision = 0;
        return false;
      }
      if (snap.revision <= syncedRevision) {
        return false;
      }
      applyingRemoteDoc = true;
      try {
        parsePsd(snap.buffer, engine, {
          preserveViewport,
          layerIds: snap.layerIds,
          activeLayerId: snap.activeLayerId,
        });
        syncedRevision = snap.revision;
        setTrackedFile(snap.activeFilePath, null);
        header.setCurrentDocumentName(snap.name && snap.name !== 'Untitled' ? snap.name : null);
        userHasEdited = snap.dirty;
        if (snap.dirty) {
          hideDraftRecoveryBanner();
        }
        agentDock?.refreshChips();
        return true;
      } finally {
        applyingRemoteDoc = false;
      }
    };

    const clearLiveSyncNotice = () => {
      if (!syncNoticeVisible) return;
      syncNoticeVisible = false;
      workspaceBindControl.hideNotice();
    };

    const showLiveSyncReconnectNotice = (reason: string, onRetry: () => void) => {
      syncNoticeVisible = true;
      workspaceBindControl.showNotice({
        tone: 'warning',
        message: reason,
        actions: [
          {
            label: 'Retry',
            onClick: () => {
              clearLiveSyncNotice();
              onRetry();
            },
          },
        ],
        dismissible: true,
        onDismiss: () => {
          syncNoticeVisible = false;
        },
      });
    };

    const syncLocalCanvasNow = async (): Promise<void> => {
      if (
        !connected ||
        !liveSyncAvailable ||
        applyingRemoteDoc ||
        restoringDraft ||
        !getAppState()?.transfer?.token
      ) {
        return;
      }
      docSyncDirty = false;
      const psdBuffer = serializePsd(engine);
      const activeLayer = engine.getActiveLayer();
      const res = await syncCanvasToCanonicalDocument(psdBuffer, {
        name: header.getCurrentDocumentName() || 'Untitled',
        activeFilePath: currentFilePath,
        dirty: userHasEdited,
        layerIds: engine.layers.map((l) => l.id),
        activeLayerId: activeLayer?.id || '',
      });
      if (res.revision > syncedRevision) {
        syncedRevision = res.revision;
      }
      clearLiveSyncNotice();
    };

    const scheduleDocSyncToServer = () => {
      if (!connected || !liveSyncAvailable || applyingRemoteDoc || restoringDraft) return;
      docSyncDirty = true;
      if (docSyncTimer) clearTimeout(docSyncTimer);
      docSyncTimer = setTimeout(() => {
        docSyncTimer = null;
        void syncLocalCanvasNow().catch((err: unknown) => {
          console.warn('[Paint Studio] Failed to sync canvas to server:', err);
          docSyncDirty = true;
          showLiveSyncReconnectNotice(
            'Live canvas sync paused. Your local canvas is safe — select Retry to reconnect.',
            () => {
              void syncLocalCanvasNow().catch((retryErr: unknown) => {
                console.warn('[Paint Studio] Canvas sync retry failed:', retryErr);
                docSyncDirty = true;
                showLiveSyncReconnectNotice(
                  formatErrorMessage(
                    retryErr,
                    'Still unable to sync with Paint Studio server. Reload Paint Studio if this persists.'
                  ),
                  () => scheduleDocSyncToServer()
                );
              });
            }
          );
        });
      }, 200);
    };

    triggerAcceptedRefineSave = () => {
      userHasEdited = true;
      if (connected && !restoringDraft) {
        void persistDraftNow().catch((err: unknown) => {
          console.warn('[Paint Studio] Failed to save accepted refinement draft:', err);
        });
        scheduleDocSyncToServer();
      }
    };

    const startLiveDocSyncLoop = () => {
      if (!connected || !liveSyncAvailable || liveSyncAbort) return;
      liveSyncAbort = new AbortController();
      const signal = liveSyncAbort.signal;
      void (async () => {
        let consecutiveFailures = 0;
        while (!signal.aborted && connected && liveSyncAvailable) {
          try {
            const res = await waitForCanonicalDocumentChange(
              syncedRevision,
              15_000,
              signal,
              syncedSettingsRevision
            );
            if (signal.aborted) break;
            consecutiveFailures = 0;
            clearLiveSyncNotice();
            if (res.settingsChanged && res.preferencesState) {
              syncedSettingsRevision =
                typeof res.settingsRevision === 'number'
                  ? res.settingsRevision
                  : syncedSettingsRevision + 1;
              setPreferencesSnapshot(res.preferencesState);
              applyPreferences(res.preferences ?? res.preferencesState.effective);
              settingsDialog?.syncFromExternalUpdate();
            } else if (
              typeof res.settingsRevision === 'number' &&
              res.settingsRevision > syncedSettingsRevision
            ) {
              syncedSettingsRevision = res.settingsRevision;
            }
            if (res.changed && res.document && res.document.revision > syncedRevision) {
              if (res.document.source === 'ui') {
                syncedRevision = res.document.revision;
              } else {
                await applyRemoteDocumentSnapshot(true, false);
              }
            }
          } catch (err: unknown) {
            if (signal.aborted) break;
            const isMockMissingEndpoint =
              err instanceof LoopbackFetchError && err.status === 404;
            if (isMockMissingEndpoint) {
              liveSyncAvailable = false;
              break;
            }
            consecutiveFailures += 1;
            console.warn('[Paint Studio] Live sync interrupted:', err);
            if (consecutiveFailures >= 2) {
              if (liveSyncAbort?.signal === signal) {
                liveSyncAbort = null;
              }
              showLiveSyncReconnectNotice(
                'Live sync disconnected. Select Retry to resume updates from Host AI.',
                () => {
                  startLiveDocSyncLoop();
                }
              );
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 1500));
          }
        }
      })();
    };

    const flushPendingSaves = async (): Promise<void> => {
      workspaceBindControl.cancelBind();
      if (liveSyncAbort) {
        liveSyncAbort.abort();
        liveSyncAbort = null;
      }
      if (docSyncTimer) {
        clearTimeout(docSyncTimer);
        docSyncTimer = null;
      }
      if (docSyncDirty) {
        await syncLocalCanvasNow().catch((err: unknown) => {
          console.warn('[Paint Studio] Teardown canvas sync skipped:', err);
        });
      }
      if (draftSaveTimer) {
        clearTimeout(draftSaveTimer);
        draftSaveTimer = null;
      }
      if (draftSaveDirty && userHasEdited) {
        await persistDraftNow().catch((err: unknown) => {
          console.warn('[Paint Studio] Teardown draft save skipped:', err);
        });
      }
      if (prefTimer) {
        clearTimeout(prefTimer);
        prefTimer = null;
        await persistPreferencesNow().catch((err: unknown) => {
          console.warn('[Paint Studio] Teardown preferences save skipped:', err);
        });
      }
    };

    window.addEventListener('pagehide', () => {
      void flushPendingSaves();
    });

    engine.addHistoryChangeListener(() => {
      if (restoringDraft || applyingRemoteDoc) return;
      if (engine.history.canUndo()) {
        userHasEdited = true;
        hideDraftRecoveryBanner();
        scheduleDraftAutosave();
        scheduleDocSyncToServer();
      }
    });

    engine.addLayerChangeListener(() => {
      if (restoringDraft || applyingRemoteDoc) return;
      scheduleDocSyncToServer();
    });

    const applyPreferences = (prefs?: PaintStudioPreferences | null): void => {
      if (!prefs || applyingInitialPrefs) return;
      applyingInitialPrefs = true;
      try {
        if (prefs.theme === 'host' || prefs.theme === 'light' || prefs.theme === 'dark') {
          setUserThemePreference(prefs.theme);
        }
        if (prefs.toolbarLayout === 'wrap' || prefs.toolbarLayout === 'scroll') {
          setToolbarLayoutMode(prefs.toolbarLayout);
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
          const isUntouchedBlank =
            !currentFilePath &&
            !header.getCurrentDocumentName() &&
            syncedRevision <= 0 &&
            engine.layers.length === 1;
          if (
            isUntouchedBlank &&
            presetDims &&
            (presetDims.width !== engine.width || presetDims.height !== engine.height)
          ) {
            resetBlankCanvas(presetDims.width, presetDims.height);
            agentDock?.refreshChips();
          }
          toolbar?.updateColorSwatches();
          propertyBar?.syncActiveTool(engine.activeTool);
        }
      } finally {
        applyingInitialPrefs = false;
      }
    };

    const applyPayload = async (payload: PaintStudioOpenPayload) => {
      const rawWorkspace = typeof payload.workspace === 'string' ? payload.workspace.trim() : '';
      const incomingWorkspace = extractWorkspaceFromPayload(payload);
      if (rawWorkspace && isScratchWorkspacePath(rawWorkspace)) {
        handlingExternalBind = true;
        try {
          workspaceBindControl.notifyExternalBound(payload);
        } finally {
          handlingExternalBind = false;
        }
        header.refreshWorkspaceHeader();
      } else if (incomingWorkspace) {
        const previousWorkspace = getActiveWorkspace();
        handlingExternalBind = true;
        try {
          workspaceBindControl.notifyExternalBound(payload);
        } finally {
          handlingExternalBind = false;
        }
        setActiveWorkspaceState(incomingWorkspace, payload.worktree ?? null);
        workspaceBindControl.setState({
          bound: true,
          workspace: incomingWorkspace,
          repoName: payload.worktree?.repo,
          branch: payload.worktree?.branch,
          isLinkedWorktree: payload.worktree?.kind === 'linked',
        });
        settingsDialog?.setWorkspaceBound(true, payload.worktree?.repo);
        if (connected) {
          const refreshed = await callGetState(incomingWorkspace);
          applyPreferences(refreshed.preferences);
          settingsDialog?.setWorkspaceBound(true, payload.worktree?.repo);
          if (!payload.initialFile && !userHasEdited) {
            showDraftRecoveryBanner(refreshed.unsavedDraft);
          } else {
            hideDraftRecoveryBanner();
          }
          if (incomingWorkspace !== previousWorkspace) {
            if (liveSyncAbort) {
              liveSyncAbort.abort();
              liveSyncAbort = null;
            }
            syncedRevision = -1;
            if (!payload.initialFile && !userHasEdited) {
              await applyRemoteDocumentSnapshot(false, true).catch(() => {
                liveSyncAvailable = false;
              });
            }
            startLiveDocSyncLoop();
          }
        }
        header.refreshWorkspaceHeader();
      } else if (payload.bindError) {
        workspaceBindControl.failBind(payload.bindError);
        header.refreshWorkspaceHeader();
      } else {
        header.refreshWorkspaceHeader();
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
        hideDraftRecoveryBanner();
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

    applyPayloadRef = applyPayload;

    // Blank canvas is ready immediately (Lazy App AI Auth: no upfront workspace or auth wall)
    header.refreshWorkspaceHeader();

    // Register all MCP App v2 listeners and teardown handler BEFORE connect()
    const hasHost = await initMcpApp({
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
          // Never auto-close Configure App AI while it is open; queue until Continue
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
        NotificationManager.syncToastBottomOffset();
        const canSend = Boolean(getHostCapabilities()?.message);
        workspaceBindControl.setCanSendMessage(canSend);
        if (ctx.displayMode !== undefined) {
          requestAnimationFrame(() => {
            engine.fitToViewport();
          });
        }
      },
      onTeardown: flushPendingSaves,
    });

    if (!hasHost) {
      startupReady = true;
      header.syncHostContext(null);
      agentDock.syncCapabilities();
      NotificationManager.syncToastBottomOffset();
      workspaceBindControl.setCanSendMessage(false);
      header.refreshWorkspaceHeader();
      return;
    }

    connected = true;
    header.syncHostContext(getHostContext());
    agentDock.syncCapabilities();
    NotificationManager.syncToastBottomOffset();
    const initialCanSend = Boolean(getHostCapabilities()?.message);
    workspaceBindControl.setCanSendMessage(initialCanSend);

    // Single startup RPC bootstrapping transfer, settings, preferences, and staged state
    const appState = await callGetState();
    const initialSettingsRev = (
      appState.preferencesState as { settingsRevision?: number } | undefined
    )?.settingsRevision;
    if (typeof initialSettingsRev === 'number') {
      syncedSettingsRevision = initialSettingsRev;
    }
    if (appState.workspace) {
      workspaceBindControl.setState({
        bound: true,
        workspace: appState.workspace,
        repoName: appState.worktree?.repo,
        branch: appState.worktree?.branch,
        isLinkedWorktree: appState.worktree?.kind === 'linked',
      });
      settingsDialog?.setWorkspaceBound(true, appState.worktree?.repo);
    }

    // Apply saved preferences immediately on boot (before pending tool results)
    applyPreferences(appState.preferences);

    // Eagerly persist tool preferences as edits occur
    engine.addColorChangeListener(schedulePrefPersist);
    propertyBarContainer?.addEventListener('change', schedulePrefPersist);

    startupReady = true;

    const authSettings = getAuthSettings();
    if (authSettings?.auth) {
      authController.receiveStatusUpdate(toAuthStatusSnapshot(authSettings));
      settingsDialog?.refreshAuthCard();
    }

    // Lazy App AI auth: never block first launch on credentials; prompt only when the user invokes Gemini Refine
    await drainPendingToolResult();

    // Hydrate from server canonical document if a headless Host Agent already edited it, then start live bidirectional sync
    await applyRemoteDocumentSnapshot(false, true).catch(() => {
      liveSyncAvailable = false;
    });
    startLiveDocSyncLoop();

    if (!currentFilePath && !userHasEdited) {
      showDraftRecoveryBanner(getAppState()?.unsavedDraft ?? appState.unsavedDraft);
    }

    header.refreshWorkspaceHeader();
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
