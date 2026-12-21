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
import { startLoopbackServer } from './lib/loopback.mjs';
import {
  DraftStore,
  PreferencesStore,
  StagedStore,
  createAppError,
  expandInputPath,
  listBrowseDirectory,
  resolveDataDir,
  resolveHomeRoot,
  resolveReadableFile,
  validateRelativeTarget,
  validateWorkspacePath,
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
  const bindStore = new WorkspaceBindStore(options.bindStoreOptions);
  const geminiService =
    options.geminiService ||
    new GeminiService({
      dataDir,
      authProbe: options.authProbe,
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

  const loopback = await startLoopbackServer({
    dataDir,
    stagedStore,
    draftStore,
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
        'Pass the active workspace directory (and optional target path or bind_token), or call with {} to open in unbound Connect Workspace mode.',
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
          const unboundPayload = {
            workspace: '',
            needsWorkspace: true,
            bindError: rawBindToken ? DEFAULT_BIND_REJECT_REASON : null,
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
                text: rawBindToken
                  ? `Workspace bind rejected: ${DEFAULT_BIND_REJECT_REASON}`
                  : 'Paint Studio opened in unbound Connect Workspace mode. Pass an explicit workspace directory to bind a project.',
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

        const structuredPayload = {
          workspace: workspaceDir,
          needsWorkspace: false,
          worktree,
          target: normalizedTarget,
          initialFile,
          initialFileError,
          asLayer,
          width,
          height,
          hasExplicitCanvasDims,
          uiSupported,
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

        const settings =
          typeof geminiService.getSettings === 'function' ? geminiService.getSettings() : null;
        const twoTierPrefs = prefsStore.readTwoTier(workspace);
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

        const twoTierPrefs = prefsStore.readTwoTier(validatedWorkspace);
        return {
          content: [{ type: 'text', text: 'Preferences saved.' }],
          structuredContent: {
            preferences: twoTierPrefs.effective,
            preferencesState: twoTierPrefs,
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
        if (typeof args.workspace === 'string' && args.workspace.trim()) {
          validateWorkspacePath(args.workspace);
        }

        const activePreset = args.preset ?? '';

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

        const activeModel = geminiService.model || DEFAULT_MODEL;
        await sendProgress(100, 'Refinement complete.');
        return {
          content: [{ type: 'text', text: `Refined image staged as ${stagedOut.stagedId}` }],
          structuredContent: {
            staged: stagedOut,
            preset: activePreset || null,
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

  return {
    mcpServer,
    loopback,
    dataDir,
    prefsStore,
    stagedStore,
    draftStore,
    bindStore,
    geminiService,
    logger,
    async close() {
      bindStore.clear();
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
