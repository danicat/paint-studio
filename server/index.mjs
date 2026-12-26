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

import fs from 'node:fs';
import path from 'node:path';
import util from 'node:util';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  getUiCapability,
  registerAppTool,
  registerAppResource,
  RESOURCE_MIME_TYPE,
} from '@modelcontextprotocol/ext-apps/server';
import { DEFAULT_MODEL, GeminiService } from './services/gemini.mjs';
import { runSetupAuthCli } from './cli/setup-auth.mjs';
import {
  DEFAULT_BIND_REJECT_REASON,
  WorkspaceBindStore,
  isValidBindToken,
} from './lib/bind-store.mjs';
import { createLogger } from './lib/logger.mjs';
import { DocumentStore, DocumentStoreRegistry } from './lib/document.mjs';
import { startLoopbackServer } from './lib/loopback.mjs';
import {
  ALLOWED_SAVE_EXTENSIONS,
  DraftStore,
  PreferencesStore,
  StagedStore,
  createAppError,
  expandInputPath,
  isBlockedSystemPath,
  listBrowseDirectory,
  resolveDataDir,
  resolveHomeRoot,
  resolveReadableFile,
  resolveWritableFile,
  validateRelativeTarget,
  validateSingleSegmentFilename,
  validateWorkspacePath,
  writeAtomicSecureFile,
} from './lib/storage.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const pluginRoot = path.resolve(__dirname, '..');

export const APP_URI = 'ui://paint-studio/app.html';
export const MAX_UI_HTML_BYTES = 10 * 1024 * 1024;

function resolvePluginVersion() {
  for (const filename of ['plugin.json', 'package.json']) {
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(pluginRoot, filename), 'utf-8'));
      if (typeof meta.version === 'string' && meta.version.trim()) {
        return meta.version.trim();
      }
    } catch {
      // Try next manifest
    }
  }
  return '0.0.0-dev';
}

function resolveAppHtmlPath(explicitPath, argv = process.argv.slice(2), env = process.env) {
  if (explicitPath) return path.resolve(explicitPath);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--app-html=')) {
      return path.resolve(argv[i].slice('--app-html='.length));
    }
    if (argv[i] === '--app-html' && i + 1 < argv.length) {
      return path.resolve(argv[i + 1]);
    }
  }
  if (env.PAINT_STUDIO_APP_HTML && env.PAINT_STUDIO_APP_HTML.trim()) {
    return path.resolve(env.PAINT_STUDIO_APP_HTML.trim());
  }
  return path.join(pluginRoot, 'dist', 'index.html');
}

function loadAppHtml(htmlPath) {
  if (!fs.existsSync(htmlPath)) {
    throw new Error(
      `Paint Studio UI bundle not found at "${htmlPath}". Run "npm run build" first.`
    );
  }
  const html = fs.readFileSync(htmlPath, 'utf-8');
  const bytes = Buffer.byteLength(html, 'utf-8');
  if (bytes === 0) {
    throw new Error(`Paint Studio UI bundle at "${htmlPath}" is empty.`);
  }
  if (bytes > MAX_UI_HTML_BYTES) {
    throw new Error(
      `Paint Studio UI bundle exceeds 10 MiB limit (${bytes} bytes at "${htmlPath}").`
    );
  }
  return html;
}

function isExplicitAbsoluteOrUri(raw) {
  return (
    raw.startsWith('file://') ||
    raw === '~' ||
    raw.startsWith('~/') ||
    raw.startsWith('~\\') ||
    path.isAbsolute(raw) ||
    /^[a-zA-Z]:/.test(raw)
  );
}

export async function createPaintStudioMcpServer(options = {}) {
  const dataDir = options.dataDir ? path.resolve(options.dataDir) : resolveDataDir();
  fs.mkdirSync(dataDir, { recursive: true });

  const logger = createLogger(dataDir);
  const prefsStore = new PreferencesStore(dataDir);
  const stagedStore = new StagedStore(dataDir);
  const draftStore = new DraftStore(dataDir);
  const documentRegistry =
    options.documentRegistry ||
    new DocumentStoreRegistry({
      maxStores: options.maxDocumentStores,
      initialUnboundStore: options.documentStore || null,
    });
  const bindStore = new WorkspaceBindStore(options.bindStoreOptions);

  function resolveScopedDocument(rawWorkspace) {
    const trimmed = typeof rawWorkspace === 'string' ? rawWorkspace.trim() : '';
    if (!trimmed) {
      return {
        workspaceDir: '',
        worktree: null,
        store: documentRegistry.get(''),
      };
    }
    const validated = validateWorkspacePath(trimmed);
    return {
      workspaceDir: validated.workspaceDir,
      worktree: validated.worktree,
      store: documentRegistry.get(validated.workspaceDir),
    };
  }
  const geminiService =
    options.geminiService ||
    new GeminiService({
      dataDir,
      authProbe: options.authProbe,
      modelProbe: options.modelProbe,
    });
  const htmlPath = resolveAppHtmlPath(options.appHtmlPath);
  const allowHtmlCache = !options.appHtmlPath && !process.env.PAINT_STUDIO_APP_HTML;
  let cachedAppHtml = null;

  try {
    if (typeof geminiService.reload === 'function') {
      geminiService.reload();
    }
  } catch (err) {
    logger.warn('Failed to load initial AI settings from .env', err);
  }

  const mcpServer = new McpServer(
    {
      name: 'paint-studio',
      version: resolvePluginVersion(),
    },
    {
      capabilities: {
        resources: { listChanged: true },
        tools: {},
      },
    }
  );

  function hasUiCapability() {
    if (options.allowUiWithoutHandshake === true) {
      return true;
    }
    const uiCap = getUiCapability(mcpServer.server.getClientCapabilities());
    return Boolean(uiCap?.mimeTypes?.includes(RESOURCE_MIME_TYPE));
  }

  function requireUiCapability(toolName) {
    if (!hasUiCapability()) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: `Access denied: "${toolName}" is an app-only UI tool and requires the io.modelcontextprotocol/ui (${RESOURCE_MIME_TYPE}) client capability.`,
          },
        ],
      };
    }
    return null;
  }

  mcpServer.server.oninitialized = () => {
    logger.info(`MCP client initialized (mcpAppsUi=${hasUiCapability()})`);
  };

  function getGeminiSettingsSafe() {
    try {
      return typeof geminiService.getSettings === 'function' ? geminiService.getSettings() : null;
    } catch {
      return null;
    }
  }

  function getEnvModelSafe() {
    const settings = getGeminiSettingsSafe();
    const m = typeof settings?.model === 'string' ? settings.model.trim() : '';
    return m || geminiService.model || DEFAULT_MODEL;
  }

  function buildSecretFreeAuthReadiness(geminiSettings = getGeminiSettingsSafe()) {
    const auth = geminiSettings?.auth;
    return {
      configured: Boolean(auth?.configured),
      backend: typeof auth?.backend === 'string' && auth.backend ? auth.backend : 'none',
      detail: typeof auth?.detail === 'string' ? auth.detail : '',
    };
  }

  function buildUiDefaultsSummary(twoTier) {
    const eff = twoTier?.effective || {};
    return {
      theme: eff.theme ?? 'host',
      canvasPreset: eff.canvasPreset ?? '800x600',
      toolbarLayout: eff.toolbarLayout ?? 'wrap',
      refineModel: eff.refineModel ?? getEnvModelSafe(),
      primaryColor: eff.primaryColor ?? null,
      secondaryColor: eff.secondaryColor ?? null,
      brushSize: eff.brushSize ?? null,
      brushOpacity: eff.brushOpacity ?? null,
    };
  }

  const loopback = await startLoopbackServer({
    dataDir,
    stagedStore,
    draftStore,
    prefsStore,
    getEnvModel: getEnvModelSafe,
    documentRegistry,
    logger,
    onStaged: () => {
      if (mcpServer.isConnected()) {
        try {
          mcpServer.sendResourceListChanged();
        } catch (err) {
          logger.warn('Failed to send resource list changed notification', err);
        }
      }
    },
  });

  // Only connectDomains is needed; authenticated fetch() renders images via blob: URLs
  const uiResourceMeta = {
    ui: {
      prefersBorder: false,
      permissions: {
        clipboardWrite: {},
      },
      csp: {
        connectDomains: [loopback.origin],
      },
    },
  };

  // Delivered ONLY via visibility: ["app"] paint_studio_get_state — never in model-visible tool results
  function buildAppOnlyTransferPayload() {
    return {
      origin: loopback.origin,
      token: loopback.token,
    };
  }

  // 1. Register ui://paint-studio/app.html resource
  registerAppResource(
    mcpServer,
    'Paint Studio',
    APP_URI,
    {
      description: 'Interactive multi-layer Paint Studio MCP App UI.',
      _meta: uiResourceMeta,
    },
    async () => {
      const html = allowHtmlCache && cachedAppHtml !== null ? cachedAppHtml : loadAppHtml(htmlPath);
      if (allowHtmlCache && cachedAppHtml === null) {
        cachedAppHtml = html;
      }
      return {
        contents: [
          {
            uri: APP_URI,
            mimeType: RESOURCE_MIME_TYPE,
            text: html,
            _meta: uiResourceMeta,
          },
        ],
      };
    }
  );

  // 2. Register paint-studio://staged/{id} resource template for model access to staged artwork
  mcpServer.registerResource(
    'Staged Artwork',
    new ResourceTemplate('paint-studio://staged/{id}', {
      list: async () => ({
        resources: stagedStore.list().map((item) => ({
          uri: item.resourceUri,
          name: item.filename,
          mimeType: item.mimeType,
          description: `Staged Paint Studio file (${item.size} bytes) at ${item.filePath}`,
        })),
      }),
    }),
    {
      description: 'Staged Paint Studio images and PSD files saved under plugin data.',
    },
    async (uri, variables) => {
      const rawId = Array.isArray(variables.id) ? variables.id[0] : variables.id;
      const item = stagedStore.read(rawId);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: item.mimeType,
            blob: item.buffer.toString('base64'),
          },
        ],
      };
    }
  );

  // 3. Register open_paint_studio (Model + Aux Pane entrypoint; handle-only structuredContent with zero secrets)
  registerAppTool(
    mcpServer,
    'open_paint_studio',
    {
      title: 'Paint Studio',
      description:
        'Open the interactive multi-layer Paint Studio canvas in the Antigravity side pane. ' +
        'Pass the active workspace directory (and optional target path or bind_token), or call with {} to open a blank scratch canvas in unbound mode.',
      inputSchema: z.object({
        workspace: z
          .string()
          .optional()
          .describe('Active workspace or linked Git worktree directory path or file:// URI.'),
        target: z
          .string()
          .optional()
          .describe('Optional relative file path within workspace (or absolute path) to a .psd or raster image file to open.'),
        bind_token: z
          .string()
          .optional()
          .describe('Optional single-use bind token from a [Paint Studio · Connect Workspace] request.'),
        bind_error: z
          .string()
          .optional()
          .describe(
            'Optional plain-English rejection reason when replying to a [Paint Studio · Connect Workspace] request with no active workspace available.'
          ),
        width: z
          .number()
          .int()
          .min(1)
          .max(8192)
          .optional()
          .describe('Initial canvas width in pixels when opening a blank canvas (default 800).'),
        height: z
          .number()
          .int()
          .min(1)
          .max(8192)
          .optional()
          .describe('Initial canvas height in pixels when opening a blank canvas (default 600).'),
        asLayer: z
          .boolean()
          .optional()
          .describe('When true and target is provided, insert the image as a new layer.'),
      }),
      _meta: {
        ui: {
          resourceUri: APP_URI,
          visibility: ['model', 'app'],
        },
        'com.google.antigravity/ui': {
          entrypoints: [
            {
              type: 'aux_pane',
              title: 'Paint Studio',
              hideFloatingComposer: true,
            },
          ],
        },
      },
    },
    async (args = {}) => {
      try {
        const rawWorkspace = typeof args.workspace === 'string' ? args.workspace.trim() : '';
        const rawTarget = typeof args.target === 'string' ? args.target.trim() : '';
        const rawBindToken = typeof args.bind_token === 'string' ? args.bind_token.trim() : '';
        const rawBindError = typeof args.bind_error === 'string' ? args.bind_error.trim() : '';

        if (rawBindToken && !isValidBindToken(rawBindToken)) {
          throw createAppError(
            'Invalid bind_token: must be 24 to 64 URL-safe characters ([A-Za-z0-9_-]).',
            400
          );
        }

        const hasExplicitCanvasDims =
          typeof args.width === 'number' || typeof args.height === 'number';
        const width = typeof args.width === 'number' ? args.width : 800;
        const height = typeof args.height === 'number' ? args.height : 600;
        const asLayer = Boolean(args.asLayer);
        const uiSupported = hasUiCapability();

        // Explicit agent-callable bind rejection (#5): unlock UI immediately with inline reason
        if (rawBindError) {
          if (rawBindToken) {
            bindStore.reject(rawBindToken, rawBindError);
          }
          const rejectedPayload = {
            workspace: '',
            needsWorkspace: true,
            bindError: rawBindError,
            worktree: null,
            target: null,
            initialFile: null,
            initialFileError: null,
            asLayer,
            width,
            height,
            hasExplicitCanvasDims,
            uiSupported,
          };
          return {
            content: [
              {
                type: 'text',
                text: `Workspace bind rejected: ${rawBindError}`,
              },
            ],
            structuredContent: rejectedPayload,
          };
        }

        // Unbound mode: no workspace and no target -> zero fallback to cwd or lastWorkspace
        if (!rawWorkspace && !rawTarget) {
          if (rawBindToken) {
            bindStore.reject(rawBindToken, DEFAULT_BIND_REJECT_REASON);
          }
          const unboundStore = documentRegistry.get('');
          if (
            !rawBindToken &&
            hasExplicitCanvasDims &&
            !unboundStore.dirty &&
            (width !== unboundStore.width || height !== unboundStore.height)
          ) {
            unboundStore.createCanvas({ width, height, background: 'white' });
          }
          const unboundPayload = {
            workspace: '',
            needsWorkspace: true,
            bindError: rawBindToken ? DEFAULT_BIND_REJECT_REASON : null,
            worktree: null,
            target: null,
            initialFile: null,
            initialFileError: null,
            asLayer,
            width: unboundStore.width,
            height: unboundStore.height,
            hasExplicitCanvasDims,
            uiSupported,
            document: unboundStore.getMetadata(),
          };
          return {
            content: [
              {
                type: 'text',
                text: rawBindToken
                  ? `Workspace bind rejected: ${DEFAULT_BIND_REJECT_REASON}`
                  : `Paint Studio opened with a blank ${unboundStore.width}x${unboundStore.height} scratch canvas in unbound mode. Pass an explicit workspace directory to bind a project.`,
              },
            ],
            structuredContent: unboundPayload,
          };
        }

        let workspaceDir = '';
        let worktree = null;
        let resolvedFile = null;
        let normalizedTarget = null;

        if (rawWorkspace) {
          const validated = validateWorkspacePath(rawWorkspace);
          workspaceDir = validated.workspaceDir;
          worktree = validated.worktree;

          if (rawTarget) {
            if (isExplicitAbsoluteOrUri(rawTarget)) {
              resolvedFile = path.resolve(expandInputPath(rawTarget));
            } else {
              const safeRel = validateRelativeTarget(rawTarget);
              resolvedFile = path.resolve(workspaceDir, safeRel);
              normalizedTarget = safeRel;
            }
          }
        } else {
          // Only rawTarget was provided: must be explicit absolute path (never fall back to process.cwd())
          const expandedTarget = expandInputPath(rawTarget);
          if (!path.isAbsolute(expandedTarget)) {
            throw createAppError(
              'Relative target path requires an explicit "workspace" directory.',
              400
            );
          }
          resolvedFile = path.resolve(expandedTarget);
          const validated = validateWorkspacePath(path.dirname(resolvedFile));
          workspaceDir = validated.workspaceDir;
          worktree = validated.worktree;
          normalizedTarget = path.basename(resolvedFile);
        }

        let initialFile = null;
        let initialFileError = null;

        if (resolvedFile) {
          try {
            const readable = resolveReadableFile(resolvedFile, {
              workspaceDir,
              extraAllowedDirs: [dataDir, stagedStore.stagedDir],
            });
            initialFile = {
              path: readable.path,
              name: readable.name,
              ext: readable.ext,
              size: readable.size,
              mtimeMs: readable.mtimeMs,
              asLayer,
            };
            normalizedTarget = readable.path.startsWith(workspaceDir + path.sep)
              ? path.relative(workspaceDir, readable.path)
              : readable.name;
            prefsStore.update({ addRecentFile: readable.path });
          } catch (err) {
            if (err?.statusCode === 404) {
              const missingPath = err.filePath || resolvedFile;
              initialFileError = {
                statusCode: 404,
                filePath: missingPath,
                displayName: path.basename(missingPath),
                message: err.message,
              };
              if (!normalizedTarget && missingPath.startsWith(workspaceDir + path.sep)) {
                normalizedTarget = path.relative(workspaceDir, missingPath);
              }
            } else {
              throw err;
            }
          }
        }

        const docStore = documentRegistry.get(workspaceDir);

        if (initialFile) {
          const isSameDirtyFile =
            !asLayer &&
            docStore.dirty &&
            docStore.activeFilePath &&
            docStore.activeFilePath === initialFile.path;
          if (!isSameDirtyFile) {
            await docStore.loadFromFilePath(initialFile.path, { asLayer });
          }
        } else if (
          hasExplicitCanvasDims &&
          !docStore.dirty &&
          (width !== docStore.width || height !== docStore.height)
        ) {
          docStore.createCanvas({ width, height, background: 'white' });
        }

        const structuredPayload = {
          workspace: workspaceDir,
          needsWorkspace: false,
          worktree,
          target: normalizedTarget,
          initialFile,
          initialFileError,
          asLayer,
          width: docStore.width,
          height: docStore.height,
          hasExplicitCanvasDims,
          uiSupported,
          document: docStore.getMetadata(),
        };

        if (rawBindToken) {
          bindStore.fulfill(rawBindToken, structuredPayload);
        }

        const summaryParts = ['Paint Studio opened in the side pane.', `Workspace: ${workspaceDir}`];
        if (worktree) {
          summaryParts.push(
            `Git worktree: ${worktree.kind} (${worktree.repo}${worktree.branch ? `@${worktree.branch}` : ''})`
          );
        }
        if (initialFile) {
          summaryParts.push(`Loaded file: ${initialFile.path}`);
        } else if (initialFileError) {
          summaryParts.push(`Requested file was not found: ${initialFileError.filePath}`);
        }
        if (rawBindToken) {
          summaryParts.push('Workspace bind token fulfilled.');
        }

        // Security: never return loopback transfer credentials or secrets in model-visible tool results
        return {
          content: [{ type: 'text', text: summaryParts.join(' ') }],
          structuredContent: structuredPayload,
        };
      } catch (err) {
        logger.error('open_paint_studio failed', err);
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: err?.message || 'Failed to open Paint Studio.',
            },
          ],
        };
      }
    }
  );

  // 4. App-only tool: paint_studio_wait_workspace_bind (single-use bind token rendezvous)
  registerAppTool(
    mcpServer,
    'paint_studio_wait_workspace_bind',
    {
      title: 'Wait for Paint Studio Workspace Bind',
      description: 'Wait for a single-use workspace bind_token to be fulfilled by open_paint_studio.',
      inputSchema: z.object({
        bind_token: z.string(),
        timeout_ms: z.number().int().min(1).max(15000).optional(),
      }),
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args) => {
      const uiErr = requireUiCapability('paint_studio_wait_workspace_bind');
      if (uiErr) return uiErr;

      try {
        const result = await bindStore.wait(args.bind_token, args.timeout_ms);
        const status = result.bound ? 'bound' : result.rejected ? 'rejected' : 'pending';
        return {
          content: [
            {
              type: 'text',
              text: result.bound
                ? `Workspace bound: ${result.payload?.workspace || ''}`
                : result.rejected
                  ? `Workspace bind rejected: ${result.reason}`
                  : 'Workspace bind timed out.',
            },
          ],
          structuredContent: {
            status,
            bound: result.bound,
            rejected: Boolean(result.rejected),
            reason: result.reason ?? null,
            payload: result.payload,
          },
        };
      } catch (err) {
        logger.error('paint_studio_wait_workspace_bind failed', err);
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: err?.message || 'Failed waiting for workspace bind.',
            },
          ],
        };
      }
    }
  );

  // 5. App-only tool: paint_studio_get_state (delivers loopback transfer token strictly to the UI)
  registerAppTool(
    mcpServer,
    'paint_studio_get_state',
    {
      title: 'Get Paint Studio State',
      description:
        'Retrieve loopback transfer configuration, validated workspace info, settings, and persisted preferences.',
      inputSchema: z.object({
        workspace: z.string().optional(),
      }),
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args = {}) => {
      const uiErr = requireUiCapability('paint_studio_get_state');
      if (uiErr) return uiErr;

      try {
        let workspace = '';
        let worktree = null;
        if (typeof args.workspace === 'string' && args.workspace.trim()) {
          const validated = validateWorkspacePath(args.workspace);
          workspace = validated.workspaceDir;
          worktree = validated.worktree;
        }

        const settings = getGeminiSettingsSafe();
        const twoTierPrefs = prefsStore.readTwoTier(workspace, { envModel: getEnvModelSafe() });
        const unsavedDraft = draftStore.inspect(workspace);

        return {
          content: [{ type: 'text', text: 'Paint Studio state loaded.' }],
          structuredContent: {
            transfer: buildAppOnlyTransferPayload(),
            workspace,
            homeDir: resolveHomeRoot(),
            worktree,
            preferences: twoTierPrefs.effective,
            preferencesState: twoTierPrefs,
            staged: stagedStore.list(),
            unsavedDraft,
            settings,
          },
        };
      } catch (err) {
        logger.error('paint_studio_get_state failed', err);
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: err?.message || 'Failed to load state.',
            },
          ],
        };
      }
    }
  );

  // 6. App-only tool: paint_studio_save_preferences (UI ergonomics only)
  registerAppTool(
    mcpServer,
    'paint_studio_save_preferences',
    {
      title: 'Save Paint Studio Preferences',
      description: 'Persist UI and tool ergonomics preferences to plugin data storage.',
      inputSchema: z.object({
        scope: z.enum(['global', 'workspace']).optional(),
        workspace: z.string().optional(),
        lastSaveBasename: z.string().nullable().optional(),
        lastFormat: z.enum(['psd', 'png', 'jpg', 'webp']).nullable().optional(),
        brushSize: z.number().min(1).max(100).nullable().optional(),
        brushOpacity: z.number().min(0.01).max(1).nullable().optional(),
        primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
        secondaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
        theme: z.enum(['host', 'light', 'dark']).nullable().optional(),
        canvasPreset: z
          .enum(['800x600', '1024x768', '1280x720', '1024x1024', '1920x1080'])
          .nullable()
          .optional(),
        toolbarLayout: z.enum(['wrap', 'scroll']).nullable().optional(),
        refineModel: z.string().max(256).nullable().optional(),
        aiModel: z.string().max(256).nullable().optional(),
        addRecentFile: z.string().optional(),
      }),
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args = {}) => {
      const uiErr = requireUiCapability('paint_studio_save_preferences');
      if (uiErr) return uiErr;

      try {
        const scope = args.scope === 'workspace' ? 'workspace' : 'global';
        const rawWorkspace = typeof args.workspace === 'string' ? args.workspace.trim() : '';
        const patch = { ...args };
        delete patch.scope;
        delete patch.workspace;
        if ('aiModel' in patch && !('refineModel' in patch)) {
          patch.refineModel = patch.aiModel;
        }
        delete patch.aiModel;

        let validatedWorkspace = '';
        if (rawWorkspace) {
          validatedWorkspace = validateWorkspacePath(rawWorkspace).workspaceDir;
        }

        if (scope === 'workspace') {
          if (!validatedWorkspace) {
            throw createAppError(
              'A bound workspace directory is required to save workspace-scoped settings.',
              400
            );
          }
          prefsStore.updateWorkspace(validatedWorkspace, patch);
        } else {
          prefsStore.update(patch);
        }

        const twoTierPrefs = prefsStore.readTwoTier(validatedWorkspace, {
          envModel: getEnvModelSafe(),
        });
        return {
          content: [{ type: 'text', text: 'Preferences saved.' }],
          structuredContent: {
            preferences: twoTierPrefs.effective,
            preferencesState: twoTierPrefs,
            settingsRevision: prefsStore.revision,
          },
        };
      } catch (err) {
        logger.error('paint_studio_save_preferences failed', err);
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: err?.message || 'Failed to save preferences.',
            },
          ],
        };
      }
    }
  );

  // 7. App-only tool: paint_studio_list_files (strictly confined to explicit workspace, or $HOME when unbound)
  registerAppTool(
    mcpServer,
    'paint_studio_list_files',
    {
      title: 'List Workspace Files',
      description:
        'List directories and image/PSD files strictly inside the explicit workspace directory, or the user home directory when unbound.',
      inputSchema: z.object({
        workspace: z.string().optional(),
        dir: z.string().optional(),
      }),
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args = {}) => {
      const uiErr = requireUiCapability('paint_studio_list_files');
      if (uiErr) return uiErr;

      try {
        const hasExplicitWorkspace =
          typeof args.workspace === 'string' && args.workspace.trim().length > 0;
        const rootDir = hasExplicitWorkspace
          ? validateWorkspacePath(args.workspace).workspaceDir
          : resolveHomeRoot();
        let targetDir = rootDir;

        if (typeof args.dir === 'string' && args.dir.trim()) {
          const rawDir = args.dir.trim();
          if (rawDir === '.') {
            targetDir = rootDir;
          } else if (isExplicitAbsoluteOrUri(rawDir)) {
            targetDir = path.resolve(expandInputPath(rawDir));
          } else {
            const safeRel = validateRelativeTarget(rawDir);
            targetDir = path.resolve(rootDir, safeRel);
          }
        }

        const listing = listBrowseDirectory(targetDir, rootDir, {
          allowHomeRoot: !hasExplicitWorkspace,
        });
        return {
          content: [
            {
              type: 'text',
              text: `Listed ${listing.entries.length} items in ${listing.currentDir}`,
            },
          ],
          structuredContent: {
            workspace: rootDir,
            isHomeScope: !hasExplicitWorkspace,
            currentDir: listing.currentDir,
            parentDir: listing.parentDir,
            entries: listing.entries,
            staged: stagedStore.list(),
          },
        };
      } catch (err) {
        logger.error('paint_studio_list_files failed', err);
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: err?.message || 'Failed to list files.',
            },
          ],
        };
      }
    }
  );

  // 8. App-only tool: paint_studio_refine_image (emits notifications/progress + returns handle-only staged output)
  registerAppTool(
    mcpServer,
    'paint_studio_refine_image',
    {
      title: 'Refine Staged Image with Gemini',
      description:
        'Refine a staged Paint Studio image using Gemini, emitting MCP progress updates and staging the output.',
      inputSchema: z.object({
        stagedId: z.string().min(1),
        preset: z.enum(['polish', 'watercolor', '2d-anime']).optional(),
        prompt: z.string().optional(),
        faithfulness: z.enum(['strict', 'balanced', 'creative']).optional(),
        model: z.string().max(256).optional(),
        workspace: z.string().optional(),
      }),
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args, extra) => {
      const uiErr = requireUiCapability('paint_studio_refine_image');
      if (uiErr) return uiErr;

      const progressToken = extra?._meta?.progressToken;
      const sendProgress = async (progress, message) => {
        if (progressToken === undefined || progressToken === null) return;
        if (typeof extra?.sendNotification !== 'function') return;
        try {
          await extra.sendNotification({
            method: 'notifications/progress',
            params: {
              progressToken,
              progress,
              total: 100,
              message,
            },
          });
        } catch {
          // Best-effort progress reporting
        }
      };

      try {
        let validatedWorkspace = '';
        if (typeof args.workspace === 'string' && args.workspace.trim()) {
          validatedWorkspace = validateWorkspacePath(args.workspace).workspaceDir;
        }

        const envModel = getEnvModelSafe();
        const twoTierPrefs = prefsStore.readTwoTier(validatedWorkspace, { envModel });
        const preferredModel =
          (typeof args.model === 'string' && args.model.trim()) ||
          twoTierPrefs.effective.refineModel ||
          envModel ||
          DEFAULT_MODEL;

        const activePreset = args.preset ?? '';
        const activeFaithfulness = args.faithfulness ?? 'strict';

        await sendProgress(10, 'Loading staged canvas image...');
        const stagedInput = stagedStore.read(args.stagedId.trim());

        await sendProgress(30, 'Generating refinement with Gemini...');
        let currentProgress = 30;
        const heartbeat = setInterval(() => {
          if (currentProgress < 85) {
            currentProgress = Math.min(85, currentProgress + 5);
            void sendProgress(currentProgress, 'Waiting for Gemini image refinement...');
          }
        }, 2500);
        heartbeat.unref?.();

        let result;
        try {
          result = await geminiService.refineImage({
            image: stagedInput.buffer.toString('base64'),
            preset: activePreset,
            prompt: args.prompt ?? '',
            faithfulness: activeFaithfulness,
            model: preferredModel,
            signal: extra?.signal,
          });
        } finally {
          clearInterval(heartbeat);
        }

        await sendProgress(90, 'Staging refined image...');
        const outBuf = Buffer.from(result.image, 'base64');
        const mimeType = result.mimeType || 'image/png';
        const outExt =
          mimeType === 'image/jpeg' ? '.jpg' : mimeType === 'image/webp' ? '.webp' : '.png';
        const stagedOut = stagedStore.stageBuffer(outBuf, `ai-refined${outExt}`, mimeType);

        if (mcpServer.isConnected()) {
          try {
            mcpServer.sendResourceListChanged();
          } catch (err) {
            logger.warn('Failed to send resource list changed notification after AI refine', err);
          }
        }

        const activeModel = preferredModel;
        await sendProgress(100, 'Refinement complete.');
        return {
          content: [{ type: 'text', text: `Refined image staged as ${stagedOut.stagedId}` }],
          structuredContent: {
            staged: stagedOut,
            preset: activePreset || null,
            faithfulness: activeFaithfulness,
            model: activeModel,
          },
        };
      } catch (err) {
        logger.error('paint_studio_refine_image failed', err);
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: err?.message || 'AI refinement failed.',
            },
          ],
        };
      }
    }
  );

  // 9. App-only tool: app_get_settings
  registerAppTool(
    mcpServer,
    'app_get_settings',
    {
      title: 'Get AI Auth Settings',
      description: 'Return secret-free AI authentication settings resolved from ${PLUGIN_DATA}/.env.',
      inputSchema: z.object({}),
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async () => {
      const uiErr = requireUiCapability('app_get_settings');
      if (uiErr) return uiErr;

      try {
        const settings = geminiService.getSettings();
        return {
          content: [
            {
              type: 'text',
              text: settings.auth.configured
                ? `AI authentication configured (${settings.auth.backend}): ${settings.auth.detail}`
                : `AI authentication not configured: ${settings.auth.detail}`,
            },
          ],
          structuredContent: settings,
        };
      } catch (err) {
        logger.error('app_get_settings failed', err);
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: err?.message || 'Failed to read AI settings.',
            },
          ],
        };
      }
    }
  );

  // 10. App-only tool: app_configure_enterprise_auth (save-only)
  registerAppTool(
    mcpServer,
    'app_configure_enterprise_auth',
    {
      title: 'Configure Enterprise / ADC Auth',
      description:
        'Persist Google Cloud Project ID and location for Gemini Enterprise / ADC authentication to ${PLUGIN_DATA}/.env (save-only).',
      inputSchema: z.object({
        project: z.string(),
        location: z.string().optional(),
      }),
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args) => {
      const uiErr = requireUiCapability('app_configure_enterprise_auth');
      if (uiErr) return uiErr;

      try {
        const settings = geminiService.configureEnterpriseAuth({
          project: args.project,
          location: args.location,
        });
        return {
          content: [
            {
              type: 'text',
              text: `Saved Google Cloud ADC settings (${settings.auth.project}, ${settings.auth.location}) to ${settings.env_path}.`,
            },
          ],
          structuredContent: settings,
        };
      } catch (err) {
        logger.error('app_configure_enterprise_auth failed', err);
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: err?.message || 'Failed to save Enterprise authentication settings.',
            },
          ],
        };
      }
    }
  );

  // 11. App-only tool: app_refresh_auth (reload .env + live ListModels probe)
  registerAppTool(
    mcpServer,
    'app_refresh_auth',
    {
      title: 'Refresh and Verify AI Auth',
      description:
        'Reload ${PLUGIN_DATA}/.env, validate expected backend, and run a live authentication probe.',
      inputSchema: z.object({
        expected_backend: z.enum(['gemini_enterprise', 'gemini_api', '']).optional(),
      }),
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args = {}) => {
      const uiErr = requireUiCapability('app_refresh_auth');
      if (uiErr) return uiErr;

      try {
        const result = await geminiService.refreshAuth({
          expected_backend: args.expected_backend ?? '',
        });
        return {
          content: [
            {
              type: 'text',
              text: `AI authentication verified (${result.auth.backend}): ${result.auth.detail}`,
            },
          ],
          structuredContent: result,
        };
      } catch (err) {
        logger.error('app_refresh_auth failed', err);
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: err?.message || 'AI authentication verification failed.',
            },
          ],
        };
      }
    }
  );

  // 12. App-only tool: app_test_model (real live zero-fallback probe against exact model ID)
  registerAppTool(
    mcpServer,
    'app_test_model',
    {
      title: 'Test App AI Model',
      description:
        'Run a real live zero-fallback probe against the exact requested Gemini model identifier.',
      inputSchema: z.object({
        model: z.string(),
      }),
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args, extra) => {
      const uiErr = requireUiCapability('app_test_model');
      if (uiErr) return uiErr;

      try {
        const result = await geminiService.testModel(args.model, {
          signal: extra?.signal,
        });
        return {
          content: [
            {
              type: 'text',
              text: result.message,
            },
          ],
          structuredContent: result,
        };
      } catch (err) {
        logger.error('app_test_model failed', err);
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: err?.message || 'Model probe failed.',
            },
          ],
        };
      }
    }
  );

  // =========================================================================
  // Phase 2 Model-Visible Host Agent Tool Surface (18 additional tools -> 19 total)
  // Headless-first on canonical DocumentStore + live bidirectional side-pane sync
  // =========================================================================

  const pointSchema = z.object({
    x: z.number(),
    y: z.number(),
  });

  const regionSchema = z.object({
    x: z.number(),
    y: z.number(),
    w: z.number().positive(),
    h: z.number().positive(),
  });

  const optionalWorkspaceSchema = z
    .string()
    .optional()
    .describe('Active workspace or linked Git worktree directory path. Omit to target the unbound scratch canvas.');

  function resolvePreferredAiModel(explicitModel, workspaceDir) {
    const envModel = getEnvModelSafe();
    const twoTierPrefs = prefsStore.readTwoTier(workspaceDir || '', { envModel });
    return (
      (typeof explicitModel === 'string' && explicitModel.trim()) ||
      twoTierPrefs.effective.refineModel ||
      envModel ||
      DEFAULT_MODEL
    );
  }

  function formatNonSecretSettings(twoTier, scope = 'effective', extra = {}) {
    const pickNonSecret = (obj) => {
      const out = {};
      if (obj.theme !== undefined) out.theme = obj.theme;
      if (obj.canvasPreset !== undefined) out.canvasPreset = obj.canvasPreset;
      if (obj.toolbarLayout !== undefined) out.toolbarLayout = obj.toolbarLayout;
      if (obj.refineModel !== undefined) out.refineModel = obj.refineModel;
      return out;
    };
    const effective = pickNonSecret(twoTier.effective);
    const globalTier = pickNonSecret(twoTier.global);
    const workspaceTier = pickNonSecret(twoTier.workspace);
    const defaults = pickNonSecret(twoTier.defaults);
    const overrides = [...(twoTier.overrides || [])];
    const selected =
      scope === 'global' ? globalTier : scope === 'workspace' ? workspaceTier : effective;
    return {
      scope,
      workspaceBound: Boolean(twoTier.workspaceBound),
      settings: selected,
      effective,
      global: globalTier,
      workspace: workspaceTier,
      defaults,
      overrides,
      uiDefaults: buildUiDefaultsSummary(twoTier),
      globalPath: twoTier.globalPath || prefsStore.filePath,
      workspacePath: twoTier.workspacePath || '',
      settingsRevision: prefsStore.revision,
      ...extra,
    };
  }

  function notifyResourceListChangedSafe() {
    if (mcpServer.isConnected()) {
      try {
        mcpServer.sendResourceListChanged();
      } catch (err) {
        logger.warn('Failed to send resource list changed notification', err);
      }
    }
  }

  // Tool 2: get_canvas
  mcpServer.registerTool(
    'get_canvas',
    {
      title: 'Get Canvas State',
      description:
        'Inspect the canonical Paint Studio document: dimensions, active file, dirty state, undo/redo depth, full layer stack, secret-free App AI readiness, scoped unsavedDraft metadata, and active UI defaults.',
      inputSchema: z.object({
        workspace: optionalWorkspaceSchema,
      }),
    },
    async (args = {}) => {
      try {
        const { workspaceDir, store } = resolveScopedDocument(args.workspace);
        const meta = store.getMetadata();
        const geminiSettings = getGeminiSettingsSafe();
        const envModel = getEnvModelSafe();
        const twoTier = prefsStore.readTwoTier(workspaceDir, { envModel });
        const auth = buildSecretFreeAuthReadiness(geminiSettings);
        const unsavedDraft = draftStore.inspect(workspaceDir);
        const uiDefaults = buildUiDefaultsSummary(twoTier);
        const enriched = {
          ...meta,
          auth,
          unsavedDraft,
          uiDefaults,
        };
        return {
          content: [
            {
              type: 'text',
              text: `Canvas "${meta.name}" (${meta.width}x${meta.height}, ${meta.layers.length} layer(s), rev ${meta.revision}, dirty=${meta.dirty}, ai=${auth.configured ? auth.backend : 'unconfigured'}).`,
            },
          ],
          structuredContent: enriched,
        };
      } catch (err) {
        logger.error('get_canvas failed', err);
        return {
          isError: true,
          content: [{ type: 'text', text: err?.message || 'Failed to read canvas.' }],
        };
      }
    }
  );

  // Tool 3: export_image
  mcpServer.registerTool(
    'export_image',
    {
      title: 'Export Canvas or Layers Image',
      description:
        'Render the composite canvas (or specific layerIds / region) to png, jpeg, webp, or psd, stage it on disk, and return its filePath and MCP resource URI for visual inspection.',
      inputSchema: z.object({
        workspace: optionalWorkspaceSchema,
        format: z.enum(['png', 'jpeg', 'jpg', 'webp', 'psd']).optional(),
        layerIds: z.array(z.string().min(1)).optional(),
        region: regionSchema.optional(),
        filename: z.string().optional(),
        quality: z.number().min(1).max(100).optional(),
      }),
    },
    async (args = {}) => {
      try {
        const { store } = resolveScopedDocument(args.workspace);
        const exported = await store.exportBytes({
          format: args.format ?? 'png',
          layerIds: args.layerIds ?? null,
          region: args.region ?? null,
          quality: args.quality ?? 90,
        });
        const baseName =
          typeof args.filename === 'string' && args.filename.trim()
            ? args.filename.trim().replace(/\.(psd|png|jpg|jpeg|webp)$/i, '')
            : 'export';
        const staged = stagedStore.stageBuffer(
          exported.buffer,
          `${baseName}${exported.ext}`,
          exported.mimeType
        );
        notifyResourceListChangedSafe();
        const payload = {
          ...staged,
          format: exported.format,
          width: exported.width,
          height: exported.height,
        };
        return {
          content: [
            {
              type: 'text',
              text: `Exported ${exported.format.toUpperCase()} (${exported.width}x${exported.height}) to ${staged.filePath} (${staged.resourceUri}).`,
            },
          ],
          structuredContent: payload,
        };
      } catch (err) {
        logger.error('export_image failed', err);
        return {
          isError: true,
          content: [{ type: 'text', text: err?.message || 'Failed to export image.' }],
        };
      }
    }
  );

  // Tool 4: create_canvas
  mcpServer.registerTool(
    'create_canvas',
    {
      title: 'Create New Canvas',
      description:
        'Create a fresh canonical canvas (default 800x600 white) and broadcast the update to any open Paint Studio side pane.',
      inputSchema: z.object({
        workspace: optionalWorkspaceSchema,
        width: z.number().int().min(1).max(8192).optional(),
        height: z.number().int().min(1).max(8192).optional(),
        background: z.enum(['white', 'transparent']).optional(),
        name: z.string().max(128).optional(),
      }),
    },
    async (args = {}) => {
      try {
        const { store } = resolveScopedDocument(args.workspace);
        const meta = store.createCanvas({
          width: args.width ?? 800,
          height: args.height ?? 600,
          background: args.background ?? 'white',
          name: args.name ?? 'Untitled',
        });
        return {
          content: [
            {
              type: 'text',
              text: `Created ${args.background ?? 'white'} canvas "${meta.name}" (${meta.width}x${meta.height}).`,
            },
          ],
          structuredContent: meta,
        };
      } catch (err) {
        logger.error('create_canvas failed', err);
        return {
          isError: true,
          content: [{ type: 'text', text: err?.message || 'Failed to create canvas.' }],
        };
      }
    }
  );

  // Tool 5: resize_canvas
  mcpServer.registerTool(
    'resize_canvas',
    {
      title: 'Resize Canvas',
      description:
        'Resize the canonical canvas (crop with 9-point anchor or scale content) as one atomic undo step.',
      inputSchema: z.object({
        workspace: optionalWorkspaceSchema,
        width: z.number().int().min(1).max(8192),
        height: z.number().int().min(1).max(8192),
        mode: z.enum(['crop', 'scale']).optional(),
        anchor: z
          .enum([
            'top-left',
            'top',
            'top-right',
            'left',
            'center',
            'right',
            'bottom-left',
            'bottom',
            'bottom-right',
          ])
          .optional(),
      }),
    },
    async (args) => {
      try {
        const { store } = resolveScopedDocument(args.workspace);
        const meta = store.resizeCanvas({
          width: args.width,
          height: args.height,
          mode: args.mode ?? 'crop',
          anchor: args.anchor ?? 'top-left',
        });
        return {
          content: [
            {
              type: 'text',
              text: `Resized canvas to ${meta.width}x${meta.height} (${args.mode ?? 'crop'}).`,
            },
          ],
          structuredContent: meta,
        };
      } catch (err) {
        logger.error('resize_canvas failed', err);
        return {
          isError: true,
          content: [{ type: 'text', text: err?.message || 'Failed to resize canvas.' }],
        };
      }
    }
  );

  // Tool 6: save_document
  mcpServer.registerTool(
    'save_document',
    {
      title: 'Save Document to Disk',
      description:
        'Save the canonical canvas as psd, png, jpg, or webp strictly inside the bound workspace (or $HOME when unbound), clearing dirty state and any unsaved draft.',
      inputSchema: z.object({
        path: z.string().optional(),
        directory: z.string().optional(),
        filename: z.string().optional(),
        format: z.enum(['psd', 'png', 'jpg', 'jpeg', 'webp']).optional(),
        workspace: z.string().optional(),
      }),
    },
    async (args = {}) => {
      try {
        const { workspaceDir, store } = resolveScopedDocument(args.workspace);
        const hasWorkspace = Boolean(workspaceDir);
        const rootDir = hasWorkspace ? workspaceDir : resolveHomeRoot();

        let rawTarget = '';
        if (typeof args.path === 'string' && args.path.trim()) {
          rawTarget = args.path.trim();
        } else if (typeof args.directory === 'string' && args.directory.trim() && typeof args.filename === 'string' && args.filename.trim()) {
          const { filename } = validateSingleSegmentFilename(args.filename, ALLOWED_SAVE_EXTENSIONS);
          const expandedDir = expandInputPath(args.directory);
          const resolvedDir = path.isAbsolute(expandedDir)
            ? path.resolve(expandedDir)
            : path.resolve(rootDir, expandedDir);
          rawTarget = path.join(resolvedDir, filename);
        } else if (typeof args.filename === 'string' && args.filename.trim()) {
          const { filename } = validateSingleSegmentFilename(args.filename, ALLOWED_SAVE_EXTENSIONS);
          rawTarget = path.join(rootDir, filename);
        } else if (store.activeFilePath) {
          rawTarget = store.activeFilePath;
        } else {
          throw createAppError(
            'Missing save destination: provide "path", or ("directory" and "filename"), or "filename".',
            400
          );
        }

        // Infer or apply format extension
        let requestedFormat = args.format ? args.format.toLowerCase() : '';
        const existingExt = path.extname(rawTarget).toLowerCase();
        if (!existingExt) {
          const fmt = requestedFormat === 'jpeg' ? 'jpg' : requestedFormat || 'psd';
          rawTarget = `${rawTarget}.${fmt}`;
        }
        const finalExt = path.extname(rawTarget).toLowerCase();
        if (!requestedFormat) {
          requestedFormat =
            finalExt === '.jpg' || finalExt === '.jpeg'
              ? 'jpg'
              : finalExt === '.png'
                ? 'png'
                : finalExt === '.webp'
                  ? 'webp'
                  : 'psd';
        }

        const writable = resolveWritableFile(rawTarget, {
          workspaceDir: rootDir,
          allowHomeRoot: !hasWorkspace,
        });

        const exported = await store.exportBytes({ format: requestedFormat });

        if (!fs.existsSync(writable.targetDir)) {
          fs.mkdirSync(writable.targetDir, { recursive: true });
        }
        const realTargetDir = fs.realpathSync(writable.targetDir);
        if (isBlockedSystemPath(realTargetDir) || !writable.isWithinAllowedRoot(realTargetDir)) {
          throw createAppError(
            `Access denied: resolved target directory "${realTargetDir}" is outside allowed root.`,
            403
          );
        }
        const finalResolvedTarget = path.join(realTargetDir, writable.filename);
        if (
          isBlockedSystemPath(finalResolvedTarget) ||
          !writable.isWithinAllowedRoot(finalResolvedTarget)
        ) {
          throw createAppError(
            `Access denied: resolved target path "${finalResolvedTarget}" is outside allowed root.`,
            403
          );
        }

        writeAtomicSecureFile(writable.path, exported.buffer);
        draftStore.clear(hasWorkspace ? rootDir : '');
        const docMeta = store.markSaved(writable.path, writable.filename);
        prefsStore.update({
          lastSaveBasename: writable.filename.replace(/\.(psd|png|jpg|jpeg|webp)$/i, ''),
          lastFormat: exported.format === 'jpeg' ? 'jpg' : exported.format,
          addRecentFile: writable.path,
        });

        return {
          content: [
            {
              type: 'text',
              text: `Saved ${exported.format.toUpperCase()} (${exported.buffer.length} bytes) to ${writable.path}.`,
            },
          ],
          structuredContent: {
            path: writable.path,
            filename: writable.filename,
            format: exported.format,
            size: exported.buffer.length,
            width: exported.width,
            height: exported.height,
            document: docMeta,
          },
        };
      } catch (err) {
        logger.error('save_document failed', err);
        return {
          isError: true,
          content: [{ type: 'text', text: err?.message || 'Failed to save document.' }],
        };
      }
    }
  );

  // Tool 7: add_layer
  mcpServer.registerTool(
    'add_layer',
    {
      title: 'Add Layer',
      description:
        'Add a blank layer or load an image from imagePath or stagedId into a new layer with optional (x, y) placement and fit mode (crop, center, contain, cover, expand_canvas) as one atomic undo step.',
      inputSchema: z.object({
        workspace: optionalWorkspaceSchema,
        name: z.string().max(128).optional(),
        index: z.number().int().min(0).optional(),
        imagePath: z.string().optional(),
        stagedId: z.string().optional(),
        x: z.number().optional(),
        y: z.number().optional(),
        fit: z.enum(['crop', 'center', 'contain', 'cover', 'expand_canvas']).optional(),
        opacity: z.number().min(0).max(1).optional(),
        blendMode: z.string().optional(),
        visible: z.boolean().optional(),
      }),
    },
    async (args = {}) => {
      try {
        const { workspaceDir, store } = resolveScopedDocument(args.workspace);
        let imageBuffer = null;
        let imageExt = '';
        if (typeof args.stagedId === 'string' && args.stagedId.trim()) {
          const staged = stagedStore.read(args.stagedId.trim());
          imageBuffer = staged.buffer;
          imageExt = path.extname(staged.stagedId).toLowerCase();
        } else if (typeof args.imagePath === 'string' && args.imagePath.trim()) {
          const hasWorkspace = Boolean(workspaceDir);
          const rootDir = hasWorkspace ? workspaceDir : resolveHomeRoot();
          const readable = resolveReadableFile(args.imagePath.trim(), {
            workspaceDir: rootDir,
            extraAllowedDirs: [dataDir, stagedStore.stagedDir],
            allowHomeRoot: !hasWorkspace,
          });
          imageBuffer = fs.readFileSync(readable.path);
          imageExt = readable.ext;
        }

        const result = await store.addLayer({
          name: args.name,
          index: args.index,
          imageBuffer,
          imageExt,
          x: args.x,
          y: args.y,
          fit: args.fit,
          opacity: args.opacity ?? 1,
          blendMode: args.blendMode ?? 'source-over',
          visible: args.visible ?? true,
        });
        return {
          content: [
            {
              type: 'text',
              text: `Added layer "${result.layer.name}" (${result.layer.id}) at index ${result.layer.index}.`,
            },
          ],
          structuredContent: result,
        };
      } catch (err) {
        logger.error('add_layer failed', err);
        return {
          isError: true,
          content: [{ type: 'text', text: err?.message || 'Failed to add layer.' }],
        };
      }
    }
  );

  // Tool 8: update_layer
  mcpServer.registerTool(
    'update_layer',
    {
      title: 'Update Layer Properties',
      description:
        'Rename, toggle visibility/lock, adjust opacity or blendMode, reorder, or set active=true on an existing layer as one atomic undo step.',
      inputSchema: z.object({
        workspace: optionalWorkspaceSchema,
        layerId: z.string().min(1),
        name: z.string().max(128).optional(),
        visible: z.boolean().optional(),
        opacity: z.number().min(0).max(1).optional(),
        blendMode: z.string().optional(),
        locked: z.boolean().optional(),
        orderIndex: z.number().int().min(0).optional(),
        active: z.boolean().optional(),
      }),
    },
    async (args) => {
      try {
        const { store } = resolveScopedDocument(args.workspace);
        const result = store.updateLayer(args);
        return {
          content: [
            {
              type: 'text',
              text: `Updated layer "${result.layer.name}" (${result.layer.id}).`,
            },
          ],
          structuredContent: result,
        };
      } catch (err) {
        logger.error('update_layer failed', err);
        return {
          isError: true,
          content: [{ type: 'text', text: err?.message || 'Failed to update layer.' }],
        };
      }
    }
  );

  // Tool 9: delete_layer
  mcpServer.registerTool(
    'delete_layer',
    {
      title: 'Delete Layer',
      description:
        'Delete a layer by layerId as one atomic undo step. Fails cleanly if it is the last remaining layer.',
      inputSchema: z.object({
        workspace: optionalWorkspaceSchema,
        layerId: z.string().min(1),
      }),
    },
    async (args) => {
      try {
        const { store } = resolveScopedDocument(args.workspace);
        const result = store.deleteLayer(args.layerId);
        return {
          content: [
            {
              type: 'text',
              text: `Deleted layer ${result.deletedLayerId}. ${result.document.layers.length} layer(s) remaining.`,
            },
          ],
          structuredContent: result,
        };
      } catch (err) {
        logger.error('delete_layer failed', err);
        return {
          isError: true,
          content: [{ type: 'text', text: err?.message || 'Failed to delete layer.' }],
        };
      }
    }
  );

  // Tool 10: compose_layers
  mcpServer.registerTool(
    'compose_layers',
    {
      title: 'Compose or Transform Layers',
      description:
        'Duplicate, merge, flatten, clear, or affine-transform (dx, dy, scaleX, scaleY, rotateDeg, flipX, flipY) layers as one atomic undo step.',
      inputSchema: z.object({
        workspace: optionalWorkspaceSchema,
        action: z.enum(['duplicate', 'merge', 'flatten', 'clear', 'transform']),
        layerId: z.string().optional(),
        layerIds: z.array(z.string().min(1)).optional(),
        name: z.string().max(128).optional(),
        dx: z.number().optional(),
        dy: z.number().optional(),
        scaleX: z.number().optional(),
        scaleY: z.number().optional(),
        rotateDeg: z.number().optional(),
        flipX: z.boolean().optional(),
        flipY: z.boolean().optional(),
      }),
    },
    async (args) => {
      try {
        const { store } = resolveScopedDocument(args.workspace);
        const result = store.composeLayers(args);
        return {
          content: [
            {
              type: 'text',
              text: `Completed compose_layers "${args.action}" -> layer "${result.layer.name}" (${result.layer.id}).`,
            },
          ],
          structuredContent: result,
        };
      } catch (err) {
        logger.error('compose_layers failed', err);
        return {
          isError: true,
          content: [{ type: 'text', text: err?.message || 'Failed to compose layers.' }],
        };
      }
    }
  );

  // Tool 11: draw_svg
  mcpServer.registerTool(
    'draw_svg',
    {
      title: 'Draw Sanitized SVG onto Layer',
      description:
        'Sanitize and rasterize SVG markup onto a target layer (or a new top layer) with optional region {x,y,w,h} as one atomic undo step.',
      inputSchema: z.object({
        workspace: optionalWorkspaceSchema,
        svg: z.string().min(1),
        layerId: z.string().optional(),
        layerName: z.string().max(128).optional(),
        region: regionSchema.optional(),
      }),
    },
    async (args) => {
      try {
        const { store } = resolveScopedDocument(args.workspace);
        const result = await store.drawSvg(args);
        return {
          content: [
            {
              type: 'text',
              text: `Rasterized SVG onto layer "${result.layer.name}" (${result.layer.id}).`,
            },
          ],
          structuredContent: result,
        };
      } catch (err) {
        logger.error('draw_svg failed', err);
        return {
          isError: true,
          content: [{ type: 'text', text: err?.message || 'Failed to draw SVG.' }],
        };
      }
    }
  );

  // Tool 12: draw_shapes
  const shapeOpSchema = z.discriminatedUnion('type', [
    z.object({
      type: z.literal('rect'),
      x: z.number(),
      y: z.number(),
      width: z.number().positive(),
      height: z.number().positive(),
      fill: z.string().optional(),
      stroke: z.string().optional(),
      strokeWidth: z.number().min(0).optional(),
      rx: z.number().min(0).optional(),
      ry: z.number().min(0).optional(),
      opacity: z.number().min(0).max(1).optional(),
    }),
    z.object({
      type: z.literal('ellipse'),
      cx: z.number().optional(),
      cy: z.number().optional(),
      rx: z.number().positive().optional(),
      ry: z.number().positive().optional(),
      x: z.number().optional(),
      y: z.number().optional(),
      width: z.number().positive().optional(),
      height: z.number().positive().optional(),
      fill: z.string().optional(),
      stroke: z.string().optional(),
      strokeWidth: z.number().min(0).optional(),
      opacity: z.number().min(0).max(1).optional(),
    }),
    z.object({
      type: z.literal('line'),
      x1: z.number(),
      y1: z.number(),
      x2: z.number(),
      y2: z.number(),
      stroke: z.string().optional(),
      color: z.string().optional(),
      strokeWidth: z.number().positive().optional(),
      lineCap: z.enum(['butt', 'round', 'square']).optional(),
      opacity: z.number().min(0).max(1).optional(),
    }),
    z.object({
      type: z.literal('arrow'),
      x1: z.number(),
      y1: z.number(),
      x2: z.number(),
      y2: z.number(),
      stroke: z.string().optional(),
      color: z.string().optional(),
      strokeWidth: z.number().positive().optional(),
      headSize: z.number().positive().optional(),
      opacity: z.number().min(0).max(1).optional(),
    }),
    z.object({
      type: z.literal('text'),
      x: z.number(),
      y: z.number(),
      text: z.string().min(1),
      fill: z.string().optional(),
      color: z.string().optional(),
      fontSize: z.number().positive().optional(),
      fontWeight: z.enum(['normal', 'bold']).optional(),
      fontFamily: z.string().optional(),
      textAnchor: z.enum(['start', 'middle', 'end']).optional(),
      opacity: z.number().min(0).max(1).optional(),
    }),
    z.object({
      type: z.literal('fill'),
      x: z.number(),
      y: z.number(),
      color: z.string().optional(),
      fill: z.string().optional(),
      tolerance: z.number().min(0).max(255).optional(),
      opacity: z.number().min(0).max(1).optional(),
    }),
    z.object({
      type: z.literal('brush'),
      points: z.array(pointSchema).min(1),
      color: z.string().optional(),
      stroke: z.string().optional(),
      size: z.number().positive().optional(),
      strokeWidth: z.number().positive().optional(),
      opacity: z.number().min(0).max(1).optional(),
    }),
    z.object({
      type: z.literal('pencil'),
      points: z.array(pointSchema).min(1),
      color: z.string().optional(),
      stroke: z.string().optional(),
      size: z.number().positive().optional(),
      strokeWidth: z.number().positive().optional(),
      opacity: z.number().min(0).max(1).optional(),
    }),
    z.object({
      type: z.literal('erase_stroke'),
      points: z.array(pointSchema).min(1),
      size: z.number().positive().optional(),
      strokeWidth: z.number().positive().optional(),
      opacity: z.number().min(0).max(1).optional(),
    }),
  ]);

  mcpServer.registerTool(
    'draw_shapes',
    {
      title: 'Draw Batched Shapes, Strokes, Text & Flood Fills',
      description:
        'Render a batched list of vector shapes (rect, ellipse, line, arrow, text), pure-JS strokes (brush, pencil, erase_stroke), and opacity-aware scanline flood fills onto a target or new layer as one atomic undo step.',
      inputSchema: z.object({
        workspace: optionalWorkspaceSchema,
        ops: z.array(shapeOpSchema).min(1),
        layerId: z.string().optional(),
        layerName: z.string().max(128).optional(),
      }),
    },
    async (args) => {
      try {
        const { store } = resolveScopedDocument(args.workspace);
        const result = await store.drawShapes(args);
        return {
          content: [
            {
              type: 'text',
              text: `Rendered ${result.opsCount} shape op(s) onto layer "${result.layer.name}" (${result.layer.id}).`,
            },
          ],
          structuredContent: result,
        };
      } catch (err) {
        logger.error('draw_shapes failed', err);
        return {
          isError: true,
          content: [{ type: 'text', text: err?.message || 'Failed to draw shapes.' }],
        };
      }
    }
  );

  // Tool 13: edit_region
  mcpServer.registerTool(
    'edit_region',
    {
      title: 'Edit Rectangular Layer Region',
      description:
        'Erase a rectangular region on layerId, move it in place on the same layer (action: "move", safe for overlapping regions), or copy/cut it onto a target or new layer at optional (destX, destY) as one atomic undo step.',
      inputSchema: z.object({
        workspace: optionalWorkspaceSchema,
        action: z.enum(['erase', 'copy_to_layer', 'cut_to_layer', 'move']),
        layerId: z.string().min(1),
        region: regionSchema,
        targetLayerId: z.string().optional(),
        targetLayerName: z.string().max(128).optional(),
        destX: z.number().optional(),
        destY: z.number().optional(),
      }),
    },
    async (args) => {
      try {
        const { store } = resolveScopedDocument(args.workspace);
        const result = store.editRegion(args);
        return {
          content: [
            {
              type: 'text',
              text: `Completed edit_region "${args.action}" on region (${result.region.x},${result.region.y},${result.region.w}x${result.region.h}).`,
            },
          ],
          structuredContent: result,
        };
      } catch (err) {
        logger.error('edit_region failed', err);
        return {
          isError: true,
          content: [{ type: 'text', text: err?.message || 'Failed to edit region.' }],
        };
      }
    }
  );

  // Tool 14: refine_layer
  mcpServer.registerTool(
    'refine_layer',
    {
      title: 'Refine Canvas or Layer with App AI',
      description:
        'Run Gemini image refinement on the composite canvas, a specific layerId, or a region using the configured App AI model (gemini-nano-banana-3 default) or an explicit model override. Always writes output to a new top layer.',
      inputSchema: z.object({
        workspace: optionalWorkspaceSchema,
        preset: z.enum(['polish', 'watercolor', '2d-anime']).optional(),
        prompt: z.string().optional(),
        faithfulness: z.enum(['strict', 'balanced', 'creative']).optional(),
        model: z.string().max(256).optional(),
        layerId: z.string().optional(),
        region: regionSchema.optional(),
      }),
    },
    async (args = {}, extra) => {
      try {
        const { workspaceDir, store } = resolveScopedDocument(args.workspace);
        const activePreset = args.preset ?? (args.prompt ? '' : 'polish');
        const faithfulness = args.faithfulness ?? 'strict';
        const effectiveModel = resolvePreferredAiModel(args.model, workspaceDir);

        const sourceExport = await store.exportBytes({
          format: 'png',
          layerIds: args.layerId ? [args.layerId] : null,
          region: args.region ?? null,
        });

        const refined = await geminiService.refineImage({
          image: sourceExport.buffer.toString('base64'),
          preset: activePreset,
          prompt: args.prompt ?? '',
          faithfulness,
          model: effectiveModel,
          signal: extra?.signal,
        });

        const outBuf = Buffer.from(refined.image, 'base64');
        const mimeType = refined.mimeType || 'image/png';
        const outExt =
          mimeType === 'image/jpeg' ? '.jpg' : mimeType === 'image/webp' ? '.webp' : '.png';
        const labelSource = (args.prompt || activePreset || 'Refine').trim();
        const added = await store.addRefinedTopLayer(outBuf, mimeType, {
          label: `AI: ${labelSource.slice(0, 28)}`,
          region: args.region ?? null,
        });

        const staged = stagedStore.stageBuffer(outBuf, `ai-refined${outExt}`, mimeType);
        notifyResourceListChangedSafe();

        return {
          content: [
            {
              type: 'text',
              text: `Refined with ${effectiveModel} and added new top layer "${added.layer.name}" (${added.layer.id}). Preview staged at ${staged.filePath}.`,
            },
          ],
          structuredContent: {
            layer: added.layer,
            staged,
            model: effectiveModel,
            preset: activePreset || null,
            faithfulness,
            document: added.document,
          },
        };
      } catch (err) {
        logger.error('refine_layer failed', err);
        return {
          isError: true,
          content: [{ type: 'text', text: err?.message || 'AI layer refinement failed.' }],
        };
      }
    }
  );

  // Tool 15: undo_redo
  mcpServer.registerTool(
    'undo_redo',
    {
      title: 'Undo or Redo Document History',
      description: 'Step backward (undo) or forward (redo) in the canonical document history.',
      inputSchema: z.object({
        workspace: optionalWorkspaceSchema,
        action: z.enum(['undo', 'redo']),
        steps: z.number().int().min(1).max(30).optional(),
      }),
    },
    async (args) => {
      try {
        const { store } = resolveScopedDocument(args.workspace);
        const result = store.undoRedo({
          action: args.action,
          steps: args.steps ?? 1,
        });
        return {
          content: [
            {
              type: 'text',
              text: `Applied ${result.action} (${result.stepsApplied} step(s)); now at rev ${result.document.revision}.`,
            },
          ],
          structuredContent: result,
        };
      } catch (err) {
        logger.error('undo_redo failed', err);
        return {
          isError: true,
          content: [{ type: 'text', text: err?.message || 'Undo/redo failed.' }],
        };
      }
    }
  );

  // Tool 16: get_settings (strictly non-secret UI & model settings, App AI readiness, and secret-free test_model probe)
  mcpServer.registerTool(
    'get_settings',
    {
      title: 'Get Non-Secret Paint Studio Settings & App AI Readiness',
      description:
        'Read non-secret Paint Studio preferences (theme, canvasPreset, toolbarLayout, refineModel) reconciled with any .env MODEL override, secret-free App AI readiness (auth: { configured, backend }), unsavedDraft metadata, and active UI brush/color defaults. Pass action="test_model" (with optional model) to run a secret-free live model availability probe before calling refine_layer.',
      annotations: {
        readOnlyHint: true,
      },
      inputSchema: z.object({
        action: z.enum(['get', 'test_model']).optional(),
        scope: z.enum(['effective', 'global', 'workspace']).optional(),
        workspace: z.string().optional(),
        model: z.string().max(256).optional(),
      }),
    },
    async (args = {}, extra) => {
      try {
        const action = args.action ?? 'get';
        const rawWs = typeof args.workspace === 'string' ? args.workspace.trim() : '';
        const validatedWs = rawWs ? validateWorkspacePath(rawWs).workspaceDir : '';
        const geminiSettings = getGeminiSettingsSafe();
        const envModel = getEnvModelSafe();
        const auth = buildSecretFreeAuthReadiness(geminiSettings);

        if (action === 'test_model') {
          const targetModel = resolvePreferredAiModel(args.model, validatedWs);
          if (typeof geminiService.testModel !== 'function') {
            throw createAppError('Model probing is not available in this server configuration.', 500);
          }
          const probe = await geminiService.testModel(targetModel, { signal: extra?.signal });
          const probePayload = {
            action: 'test_model',
            ok: Boolean(probe?.ok),
            model: probe?.model || targetModel,
            backend: probe?.backend || auth.backend,
            latencyMs: probe?.latencyMs ?? null,
            message: probe?.message || `Verified model "${targetModel}".`,
            auth,
          };
          return {
            content: [{ type: 'text', text: probePayload.message }],
            structuredContent: probePayload,
          };
        }

        const scope = args.scope ?? 'effective';
        const twoTier = prefsStore.readTwoTier(validatedWs, { envModel });
        const unsavedDraft = draftStore.inspect(validatedWs);
        const result = formatNonSecretSettings(twoTier, scope, {
          auth,
          envModel: envModel !== DEFAULT_MODEL ? envModel : null,
          unsavedDraft,
        });
        return {
          content: [
            {
              type: 'text',
              text: `Loaded ${scope} Paint Studio settings (refineModel=${result.effective.refineModel}, theme=${result.effective.theme}, toolbarLayout=${result.effective.toolbarLayout}, ai=${auth.configured ? auth.backend : 'unconfigured'}).`,
            },
          ],
          structuredContent: result,
        };
      } catch (err) {
        logger.error('get_settings failed', err);
        return {
          isError: true,
          content: [{ type: 'text', text: err?.message || 'Failed to read settings.' }],
        };
      }
    }
  );

  // Tool 17: update_settings (strictly non-secret UI & model settings only, broadcasts live to open side pane)
  mcpServer.registerTool(
    'update_settings',
    {
      title: 'Update Non-Secret Paint Studio Settings',
      description:
        'Update non-secret Paint Studio preferences (theme, canvasPreset, toolbarLayout, refineModel) at the global (${PLUGIN_DATA}/settings.json) or workspace (.paint-studio/settings.json) tier and broadcast live to any open Paint Studio side pane. Pass null to reset an override. Never accepts or writes credentials.',
      inputSchema: z.object({
        scope: z.enum(['global', 'workspace']),
        workspace: z.string().optional(),
        theme: z.enum(['host', 'light', 'dark']).nullable().optional(),
        canvasPreset: z
          .enum(['800x600', '1024x768', '1280x720', '1024x1024', '1920x1080'])
          .nullable()
          .optional(),
        toolbarLayout: z.enum(['wrap', 'scroll']).nullable().optional(),
        refineModel: z.string().max(256).nullable().optional(),
      }),
    },
    async (args) => {
      try {
        const scope = args.scope;
        const rawWs = typeof args.workspace === 'string' ? args.workspace.trim() : '';
        const validatedWs = rawWs ? validateWorkspacePath(rawWs).workspaceDir : '';

        const patch = {};
        if ('theme' in args) patch.theme = args.theme;
        if ('canvasPreset' in args) patch.canvasPreset = args.canvasPreset;
        if ('toolbarLayout' in args) patch.toolbarLayout = args.toolbarLayout;
        if ('refineModel' in args) patch.refineModel = args.refineModel;

        if (scope === 'workspace') {
          if (!validatedWs) {
            throw createAppError(
              'A bound workspace directory is required to save workspace-scoped settings.',
              400
            );
          }
          prefsStore.updateWorkspace(validatedWs, patch);
        } else {
          prefsStore.update(patch);
        }

        const geminiSettings = getGeminiSettingsSafe();
        const envModel = getEnvModelSafe();
        const auth = buildSecretFreeAuthReadiness(geminiSettings);
        const twoTier = prefsStore.readTwoTier(validatedWs, { envModel });
        const result = formatNonSecretSettings(twoTier, scope, {
          auth,
          envModel: envModel !== DEFAULT_MODEL ? envModel : null,
        });
        return {
          content: [
            {
              type: 'text',
              text: `Updated ${scope} Paint Studio settings (effective refineModel=${result.effective.refineModel}, settingsRevision=${prefsStore.revision}).`,
            },
          ],
          structuredContent: result,
        };
      } catch (err) {
        logger.error('update_settings failed', err);
        return {
          isError: true,
          content: [{ type: 'text', text: err?.message || 'Failed to update settings.' }],
        };
      }
    }
  );

  // Tool 18: sample_pixels (read-only color/alpha/region inspection)
  mcpServer.registerTool(
    'sample_pixels',
    {
      title: 'Sample Canvas or Layer Pixels',
      description:
        'Read-only pixel sampling on the composite canvas (or a specific layerId). Accepts 1 to 32 points [{ x, y }] returning { x, y, hex, rgba, alpha } per point, and/or an optional region { x, y, w, h } returning non-transparent bounding box and dominant/average hex without exporting PNG files.',
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
      },
      inputSchema: z.object({
        workspace: optionalWorkspaceSchema,
        points: z.array(pointSchema).min(1).max(32).optional(),
        layerId: z.string().min(1).optional(),
        region: regionSchema.optional(),
      }),
    },
    async (args = {}) => {
      try {
        const { store } = resolveScopedDocument(args.workspace);
        const result = store.samplePixels({
          points: args.points ?? null,
          layerId: args.layerId ?? null,
          region: args.region ?? null,
        });
        const sampleSummary =
          result.samples.length > 0
            ? result.samples.map((s) => `(${s.x},${s.y})=${s.hex} a=${s.alpha}`).join(', ')
            : 'no point samples';
        const regionText = result.region
          ? ` | region dominant=${result.region.dominantHex ?? 'transparent'} avg=${result.region.averageHex ?? 'transparent'}`
          : '';
        return {
          content: [
            {
              type: 'text',
              text: `Sampled ${result.scope}${result.layerId ? ` (${result.layerId})` : ''}: ${sampleSummary}${regionText}.`,
            },
          ],
          structuredContent: result,
        };
      } catch (err) {
        logger.error('sample_pixels failed', err);
        return {
          isError: true,
          content: [{ type: 'text', text: err?.message || 'Failed to sample pixels.' }],
        };
      }
    }
  );

  // Tool 19: manage_document (Tabby-style document lifecycle: open, rename, list_files, restore_draft, discard_draft)
  mcpServer.registerTool(
    'manage_document',
    {
      title: 'Manage Paint Studio Document & Drafts',
      description:
        'Open an image/PSD/GIF file into the canonical canvas (action: "open"), rename the active document live in the header pill ("rename"), browse allowed image/PSD files inside the workspace or $HOME ("list_files"), or restore/discard a scoped unsaved draft ("restore_draft", "discard_draft").',
      inputSchema: z.object({
        workspace: optionalWorkspaceSchema,
        action: z.enum(['open', 'rename', 'list_files', 'restore_draft', 'discard_draft']),
        path: z.string().optional(),
        asLayer: z.boolean().optional(),
        name: z.string().max(128).optional(),
        dir: z.string().optional(),
      }),
    },
    async (args) => {
      try {
        const { workspaceDir, store } = resolveScopedDocument(args.workspace);
        const hasWorkspace = Boolean(workspaceDir);
        const rootDir = hasWorkspace ? workspaceDir : resolveHomeRoot();

        if (args.action === 'open') {
          if (typeof args.path !== 'string' || !args.path.trim()) {
            throw createAppError('manage_document(action: "open") requires a non-empty "path".', 400);
          }
          const rawTarget = args.path.trim();
          let resolvedCandidate;
          if (isExplicitAbsoluteOrUri(rawTarget)) {
            resolvedCandidate = path.resolve(expandInputPath(rawTarget));
          } else {
            const safeRel = validateRelativeTarget(rawTarget);
            resolvedCandidate = path.resolve(rootDir, safeRel);
          }
          const readable = resolveReadableFile(resolvedCandidate, {
            workspaceDir: rootDir,
            extraAllowedDirs: [dataDir, stagedStore.stagedDir],
            allowHomeRoot: !hasWorkspace,
          });
          const doc = await store.loadFromFilePath(readable.path, {
            asLayer: Boolean(args.asLayer),
          });
          prefsStore.update({ addRecentFile: readable.path }, { notify: false });
          return {
            content: [
              {
                type: 'text',
                text: `Opened "${readable.name}" (${doc.width}x${doc.height}, ${doc.layers.length} layer(s))${args.asLayer ? ' as a new layer' : ''}.`,
              },
            ],
            structuredContent: {
              action: 'open',
              path: readable.path,
              filename: readable.name,
              ext: readable.ext,
              asLayer: Boolean(args.asLayer),
              document: doc,
            },
          };
        }

        if (args.action === 'rename') {
          if (typeof args.name !== 'string' || !args.name.trim()) {
            throw createAppError('manage_document(action: "rename") requires a non-empty "name".', 400);
          }
          const doc = store.renameDocument(args.name);
          return {
            content: [
              {
                type: 'text',
                text: `Renamed active document to "${doc.name}" (rev ${doc.revision}).`,
              },
            ],
            structuredContent: {
              action: 'rename',
              name: doc.name,
              document: doc,
            },
          };
        }

        if (args.action === 'list_files') {
          let targetDir = rootDir;
          if (typeof args.dir === 'string' && args.dir.trim()) {
            const rawDir = args.dir.trim();
            if (rawDir === '.') {
              targetDir = rootDir;
            } else if (isExplicitAbsoluteOrUri(rawDir)) {
              targetDir = path.resolve(expandInputPath(rawDir));
            } else {
              const safeRel = validateRelativeTarget(rawDir);
              targetDir = path.resolve(rootDir, safeRel);
            }
          }
          const listing = listBrowseDirectory(targetDir, rootDir, {
            allowHomeRoot: !hasWorkspace,
          });
          return {
            content: [
              {
                type: 'text',
                text: `Listed ${listing.entries.length} item(s) in ${listing.currentDir}.`,
              },
            ],
            structuredContent: {
              action: 'list_files',
              scope: hasWorkspace ? 'workspace' : 'home',
              workspace: rootDir,
              currentDir: listing.currentDir,
              parentDir: listing.parentDir,
              entries: listing.entries,
              staged: stagedStore.list(),
            },
          };
        }

        if (args.action === 'restore_draft') {
          const draft = draftStore.read(workspaceDir);
          const doc = store.loadFromPsdBuffer(draft.buffer, {
            name: draft.meta?.documentName || 'Untitled',
            activeFilePath: null,
            dirty: true,
            source: 'mcp',
          });
          return {
            content: [
              {
                type: 'text',
                text: `Restored unsaved draft "${doc.name}" (${doc.width}x${doc.height}, ${doc.layers.length} layer(s)).`,
              },
            ],
            structuredContent: {
              action: 'restore_draft',
              scope: hasWorkspace ? 'workspace' : 'unbound',
              draft: draft.meta,
              document: doc,
            },
          };
        }

        // action === 'discard_draft'
        const cleared = draftStore.clear(workspaceDir);
        return {
          content: [
            {
              type: 'text',
              text: cleared.removed
                ? `Discarded unsaved draft for ${hasWorkspace ? workspaceDir : 'unbound scope'}.`
                : `No unsaved draft existed for ${hasWorkspace ? workspaceDir : 'unbound scope'}.`,
            },
          ],
          structuredContent: {
            action: 'discard_draft',
            scope: hasWorkspace ? 'workspace' : 'unbound',
            ...cleared,
          },
        };
      } catch (err) {
        logger.error('manage_document failed', err);
        return {
          isError: true,
          content: [{ type: 'text', text: err?.message || 'Failed to manage document.' }],
        };
      }
    }
  );

  return {
    mcpServer,
    loopback,
    dataDir,
    prefsStore,
    stagedStore,
    draftStore,
    documentRegistry,
    documentStore: documentRegistry.get(''),
    bindStore,
    geminiService,
    logger,
    async close() {
      bindStore.clear();
      prefsStore.dispose();
      documentRegistry.disposeAll();
      await loopback.close();
      if (mcpServer.isConnected()) {
        await mcpServer.close();
      }
    },
  };
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename);
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(__filename);
  }
}

function redirectConsoleStdoutToStderr() {
  const writeToStderr = (...args) => {
    process.stderr.write(`${util.format(...args)}\n`);
  };
  console.log = writeToStderr;
  console.info = writeToStderr;
  console.debug = writeToStderr;
}

if (isDirectExecution()) {
  if (process.argv[2] === 'setup' && process.argv[3] === 'auth') {
    try {
      const exitCode = await runSetupAuthCli(process.argv.slice(4));
      process.exit(exitCode);
    } catch (err) {
      process.stderr.write(`[paint-studio] setup auth failed: ${err?.message || String(err)}\n`);
      process.exit(1);
    }
  } else {
    // Keep process.stdout strictly reserved for MCP stdio JSON-RPC framing so
    // third-party SDK diagnostics (e.g. @google/genai console.debug) never corrupt it.
    redirectConsoleStdoutToStderr();
    let ctx = null;
    try {
      ctx = await createPaintStudioMcpServer();
      const transport = new StdioServerTransport();
      await ctx.mcpServer.connect(transport);
      ctx.logger.info(`Paint Studio MCP server started (loopback ${ctx.loopback.origin})`);

      const shutdown = async () => {
        try {
          await ctx?.close();
        } finally {
          process.exit(0);
        }
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    } catch (err) {
      process.stderr.write(`[paint-studio] Fatal startup error: ${err?.stack || String(err)}\n`);
      await ctx?.close().catch(() => {});
      process.exit(1);
    }
  }
}
