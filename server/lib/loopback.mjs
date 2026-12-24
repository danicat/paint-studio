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

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {
  ALLOWED_SAVE_EXTENSIONS,
  MAX_STAGE_BYTES,
  createAppError,
  expandInputPath,
  isBlockedSystemPath,
  resolveHomeRoot,
  resolveReadableFile,
  resolveWritableFile,
  validateSingleSegmentFilename,
  validateWorkspacePath,
  writeAtomicSecureFile,
} from './storage.mjs';

export function safeDecodeURIComponent(value, fieldName = 'parameter') {
  if (typeof value !== 'string') return '';
  try {
    return decodeURIComponent(value);
  } catch (err) {
    if (err instanceof URIError) {
      throw createAppError(`Invalid percent-encoding in ${fieldName}.`, 400);
    }
    throw err;
  }
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, X-Paint-Studio-Token, X-Paint-Studio-Workspace, X-Filename, X-Directory, X-File-Path, X-Document-Name, X-Canvas-Width, X-Canvas-Height, X-Layer-Count, X-Doc-Dirty, X-Doc-Layer-Ids, X-Doc-Active-Layer, X-Doc-Active-File'
  );
  res.setHeader(
    'Access-Control-Expose-Headers',
    'X-Doc-Revision, X-Doc-Id, X-Doc-Name, X-Doc-Dirty, X-Doc-Active-File, X-Doc-Active-Layer, X-Doc-Layer-Ids, X-Doc-Source'
  );
  res.setHeader('Access-Control-Max-Age', '600');
}

function tokensMatch(provided, expected) {
  if (typeof provided !== 'string' || !provided) return false;
  const a = Buffer.from(provided, 'utf-8');
  const b = Buffer.from(expected, 'utf-8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function extractAuthToken(req) {
  const tokenHeader = req.headers['x-paint-studio-token'];
  if (typeof tokenHeader === 'string' && tokenHeader) {
    return tokenHeader;
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string') {
    const match = authHeader.match(/^Bearer\s+(\S+)$/i);
    if (match) {
      return match[1];
    }
  }
  return '';
}

function extractWorkspaceParam(req, url) {
  const queryWs = url.searchParams.get('workspace');
  if (typeof queryWs === 'string' && queryWs.trim()) {
    return queryWs.trim();
  }
  const headerWs = req.headers['x-paint-studio-workspace'];
  if (typeof headerWs === 'string' && headerWs.trim()) {
    return safeDecodeURIComponent(headerWs, 'X-Paint-Studio-Workspace').trim();
  }
  return '';
}

function readRawBody(req, maxBytes = MAX_STAGE_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        reject(createAppError(`Request body exceeds maximum size of ${maxBytes} bytes.`, 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!settled) {
        settled = true;
        resolve(Buffer.concat(chunks));
      }
    });
    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

function mapErrorStatus(err) {
  if (typeof err?.statusCode === 'number') return err.statusCode;
  const msg = err?.message || '';
  if (msg.includes('timed out')) return 504;
  if (msg.includes('Authentication failed')) return 401;
  if (msg.includes('Access denied')) return 403;
  if (msg.includes('not found') || msg.includes('Not found')) return 404;
  if (
    msg.includes('Invalid') ||
    msg.includes('Missing') ||
    msg.includes('Unsupported') ||
    msg.includes('Cannot')
  ) {
    return 400;
  }
  return 500;
}

export async function startLoopbackServer({
  dataDir = null,
  stagedStore,
  draftStore = null,
  documentRegistry = null,
  documentStore = null,
  logger,
  onStaged,
}) {
  const resolveDocStore = (req, url) => {
    if (documentRegistry) {
      const rawWorkspace = extractWorkspaceParam(req, url);
      if (!rawWorkspace) {
        return documentRegistry.get('');
      }
      const { workspaceDir } = validateWorkspacePath(rawWorkspace);
      return documentRegistry.get(workspaceDir);
    }
    return documentStore;
  };
  const token = crypto.randomBytes(32).toString('hex');
  const resolvedDataDir = dataDir
    ? path.resolve(dataDir)
    : stagedStore?.stagedDir
      ? path.dirname(stagedStore.stagedDir)
      : null;

  let boundPort = 0;
  let expectedHost = '';
  let expectedOrigin = '';

  const server = http.createServer(async (req, res) => {
    // 1. Strict Host validation (prevents DNS rebinding)
    const hostHeader = req.headers.host;
    if (!expectedHost || hostHeader !== expectedHost) {
      logger?.warn(
        `Loopback 403 on ${req.method || 'UNKNOWN'} ${req.url || '/'}: invalid Host header (${hostHeader || 'missing'})`
      );
      sendJson(res, 403, {
        error: 'Forbidden: invalid Host header.',
        statusCode: 403,
      });
      return;
    }

    // 2. Local IDE webview CORS (no cookies/credentials; auth enforced via 256-bit X-Paint-Studio-Token)
    setCorsHeaders(res);

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url || '/', expectedOrigin);

    // 3. Require valid 256-bit per-process token on ALL non-OPTIONS /api/* routes
    const providedToken = extractAuthToken(req);
    if (!tokensMatch(providedToken, token)) {
      logger?.warn(
        `Loopback 401 on ${req.method || 'UNKNOWN'} ${url.pathname}: missing or invalid X-Paint-Studio-Token`
      );
      sendJson(res, 401, {
        error: 'Unauthorized: missing or invalid authentication token.',
        statusCode: 401,
      });
      return;
    }

    try {
      if (req.method === 'GET' && url.pathname === '/api/health') {
        sendJson(res, 200, { status: 'ok' });
        return;
      }

      // 1. POST /api/stage — raw binary image/PSD staging under ${PLUGIN_DATA}/staged/
      if (req.method === 'POST' && url.pathname === '/api/stage') {
        const rawFilename =
          (typeof req.headers['x-filename'] === 'string' && req.headers['x-filename']) ||
          url.searchParams.get('filename') ||
          '';
        const decodedFilename = safeDecodeURIComponent(rawFilename, 'filename');
        const body = await readRawBody(req, MAX_STAGE_BYTES);
        const contentTypeHeader =
          typeof req.headers['content-type'] === 'string'
            ? req.headers['content-type'].split(';')[0].trim()
            : null;
        const staged = stagedStore.stageBuffer(body, decodedFilename, contentTypeHeader);
        if (onStaged) {
          onStaged(staged);
        }
        sendJson(res, 200, staged);
        return;
      }

      // 1b. GET /api/staged/:stagedId — read staged artwork without requiring a workspace
      if (req.method === 'GET' && url.pathname.startsWith('/api/staged/')) {
        const rawStagedId = url.pathname.slice('/api/staged/'.length);
        if (!rawStagedId) {
          throw createAppError('Missing staged image ID.', 400);
        }
        const stagedItem = stagedStore.read(rawStagedId);
        const headers = {
          'Content-Type': stagedItem.mimeType,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        };
        if (path.extname(stagedItem.stagedId).toLowerCase() === '.svg') {
          headers['Content-Security-Policy'] = "default-src 'none'; sandbox";
        }
        res.writeHead(200, headers);
        res.end(stagedItem.buffer);
        return;
      }

      // 2. GET /api/file?[workspace=...]&path=... — stream raw binary image/PSD strictly from [workspace (or $HOME when unbound), dataDir, stagedDir]
      if (req.method === 'GET' && url.pathname === '/api/file') {
        const rawWorkspace = extractWorkspaceParam(req, url);
        const workspaceDir = rawWorkspace
          ? validateWorkspacePath(rawWorkspace).workspaceDir
          : resolveHomeRoot();

        const rawPath = url.searchParams.get('path') || '';
        if (!rawPath.trim()) {
          throw createAppError('Missing or empty "path" query parameter.', 400);
        }

        const extraAllowedDirs = [resolvedDataDir, stagedStore?.stagedDir].filter(Boolean);
        const readable = resolveReadableFile(rawPath, {
          workspaceDir,
          extraAllowedDirs,
          allowHomeRoot: !rawWorkspace,
        });

        const headers = {
          'Content-Type': readable.mimeType,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        };
        if (readable.ext === '.svg') {
          headers['Content-Security-Policy'] = "default-src 'none'; sandbox";
        }
        const fileData = fs.readFileSync(readable.path);
        res.writeHead(200, headers);
        res.end(fileData);
        return;
      }

      // 3. POST /api/save — write raw binary image/PSD strictly inside workspaceDir (or $HOME when unbound; never dataDir/stagedDir)
      if (req.method === 'POST' && url.pathname === '/api/save') {
        const rawWorkspace = extractWorkspaceParam(req, url);
        const workspaceDir = rawWorkspace
          ? validateWorkspacePath(rawWorkspace).workspaceDir
          : resolveHomeRoot();

        const homeDir = os.homedir();
        const rawDirHeader =
          typeof req.headers['x-directory'] === 'string'
            ? safeDecodeURIComponent(req.headers['x-directory'], 'X-Directory')
            : '';
        const rawFilenameHeader =
          typeof req.headers['x-filename'] === 'string'
            ? safeDecodeURIComponent(req.headers['x-filename'], 'X-Filename')
            : '';
        const rawFilePathHeader =
          typeof req.headers['x-file-path'] === 'string'
            ? safeDecodeURIComponent(req.headers['x-file-path'], 'X-File-Path')
            : '';

        let rawTargetPath;
        if (rawDirHeader.trim() && rawFilenameHeader.trim()) {
          const { filename } = validateSingleSegmentFilename(
            rawFilenameHeader,
            ALLOWED_SAVE_EXTENSIONS
          );
          const expandedDir = expandInputPath(rawDirHeader, homeDir);
          const resolvedDir = path.isAbsolute(expandedDir)
            ? path.resolve(expandedDir)
            : path.resolve(workspaceDir, expandedDir);
          rawTargetPath = path.join(resolvedDir, filename);
        } else if (rawFilePathHeader.trim()) {
          rawTargetPath = rawFilePathHeader;
        } else {
          throw createAppError(
            'Missing target location: provide ("X-Directory" and "X-Filename") or "X-File-Path" headers.',
            400
          );
        }

        const writable = resolveWritableFile(rawTargetPath, {
          workspaceDir,
          allowHomeRoot: !rawWorkspace,
        });

        const body = await readRawBody(req, MAX_STAGE_BYTES);
        if (body.length === 0) {
          throw createAppError('Cannot save empty file payload.', 400);
        }

        if (!fs.existsSync(writable.targetDir)) {
          fs.mkdirSync(writable.targetDir, { recursive: true });
        }

        const realTargetDir = fs.realpathSync(writable.targetDir);
        if (isBlockedSystemPath(realTargetDir) || !writable.isWithinAllowedRoot(realTargetDir)) {
          throw createAppError(
            `Access denied: resolved target directory "${realTargetDir}" is outside workspace directory.`,
            403
          );
        }

        const finalResolvedTarget = path.join(realTargetDir, writable.filename);
        if (
          isBlockedSystemPath(finalResolvedTarget) ||
          !writable.isWithinAllowedRoot(finalResolvedTarget)
        ) {
          throw createAppError(
            `Access denied: resolved target path "${finalResolvedTarget}" is outside workspace directory.`,
            403
          );
        }

        writeAtomicSecureFile(writable.path, body);
        sendJson(res, 200, {
          success: true,
          filename: writable.filename,
          path: writable.path,
          size: body.length,
        });
        return;
      }

      // 4. Scoped unsaved draft endpoints (/api/drafts/current): strictly isolated per workspace or unbound home
      if (url.pathname === '/api/drafts/current' && draftStore) {
        const rawWorkspace = extractWorkspaceParam(req, url);

        if (req.method === 'GET') {
          const draft = draftStore.read(rawWorkspace);
          res.writeHead(200, {
            'Content-Type': draft.mimeType,
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          });
          res.end(draft.buffer);
          return;
        }

        if (req.method === 'POST') {
          const body = await readRawBody(req, MAX_STAGE_BYTES);
          const rawDocName =
            typeof req.headers['x-document-name'] === 'string'
              ? safeDecodeURIComponent(req.headers['x-document-name'], 'X-Document-Name')
              : '';
          const width = Number(req.headers['x-canvas-width']);
          const height = Number(req.headers['x-canvas-height']);
          const layerCount = Number(req.headers['x-layer-count']);
          const savedMeta = draftStore.write(
            body,
            {
              documentName: rawDocName || 'Untitled',
              width: Number.isFinite(width) ? width : undefined,
              height: Number.isFinite(height) ? height : undefined,
              layerCount: Number.isFinite(layerCount) ? layerCount : undefined,
            },
            rawWorkspace
          );
          sendJson(res, 200, { success: true, draft: savedMeta });
          return;
        }

        if (req.method === 'DELETE') {
          const cleared = draftStore.clear(rawWorkspace);
          sendJson(res, 200, cleared);
          return;
        }
      }

      // 5. Canonical Document Live Bidirectional Sync endpoints (/api/doc/*, scoped per workspace or unbound)
      if ((documentRegistry || documentStore) && url.pathname === '/api/doc/wait' && req.method === 'GET') {
        const docStore = resolveDocStore(req, url);
        const since = Number(url.searchParams.get('since') ?? -1);
        const timeout = Number(url.searchParams.get('timeout') ?? 15000);
        const abortController = new AbortController();
        req.once('close', () => abortController.abort());
        const result = await docStore.waitForRevision(
          Number.isFinite(since) ? since : -1,
          Number.isFinite(timeout) ? timeout : 15000,
          abortController.signal
        );
        if (!res.writableEnded) {
          sendJson(res, 200, result);
        }
        return;
      }

      if ((documentRegistry || documentStore) && url.pathname === '/api/doc/snapshot' && req.method === 'GET') {
        const docStore = resolveDocStore(req, url);
        const meta = docStore.getMetadata();
        const psdBuffer = docStore.serializeToPsd();
        res.writeHead(200, {
          'Content-Type': 'image/vnd.adobe.photoshop',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'X-Doc-Revision': String(meta.revision),
          'X-Doc-Id': meta.documentId,
          'X-Doc-Name': encodeURIComponent(meta.name || 'Untitled'),
          'X-Doc-Dirty': meta.dirty ? '1' : '0',
          'X-Doc-Active-File': meta.activeFilePath ? encodeURIComponent(meta.activeFilePath) : '',
          'X-Doc-Active-Layer': meta.activeLayerId || '',
          'X-Doc-Source': meta.source || 'mcp',
          'X-Doc-Layer-Ids': encodeURIComponent(JSON.stringify(meta.layers.map((l) => l.id))),
        });
        res.end(psdBuffer);
        return;
      }

      if ((documentRegistry || documentStore) && url.pathname === '/api/doc/sync' && req.method === 'POST') {
        const docStore = resolveDocStore(req, url);
        const body = await readRawBody(req, MAX_STAGE_BYTES);
        const rawName =
          typeof req.headers['x-document-name'] === 'string'
            ? safeDecodeURIComponent(req.headers['x-document-name'], 'X-Document-Name')
            : undefined;
        const rawActiveFile =
          typeof req.headers['x-doc-active-file'] === 'string'
            ? safeDecodeURIComponent(req.headers['x-doc-active-file'], 'X-Doc-Active-File')
            : undefined;
        const rawLayerIds =
          typeof req.headers['x-doc-layer-ids'] === 'string'
            ? safeDecodeURIComponent(req.headers['x-doc-layer-ids'], 'X-Doc-Layer-Ids')
            : '';
        let layerIds = null;
        if (rawLayerIds) {
          try {
            const parsed = JSON.parse(rawLayerIds);
            if (Array.isArray(parsed)) layerIds = parsed;
          } catch {
            layerIds = null;
          }
        }
        const activeLayerId =
          typeof req.headers['x-doc-active-layer'] === 'string'
            ? req.headers['x-doc-active-layer'].trim()
            : '';
        const dirtyHeader = req.headers['x-doc-dirty'];
        const dirty = dirtyHeader === '0' || dirtyHeader === 'false' ? false : true;
        const updated = docStore.syncFromUiPsd(body, {
          name: rawName,
          activeFilePath: rawActiveFile === '' ? null : rawActiveFile,
          dirty,
          layerIds,
          activeLayerId,
        });
        sendJson(res, 200, { success: true, document: updated });
        return;
      }

      sendJson(res, 404, { error: `Unknown endpoint: ${url.pathname}`, statusCode: 404 });
    } catch (err) {
      const statusCode = mapErrorStatus(err);
      logger?.error(`Loopback HTTP error (${statusCode}) on ${req.method} ${url.pathname}`, err);
      sendJson(res, statusCode, {
        error: err?.message || 'Internal server error',
        statusCode,
      });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      boundPort = typeof addr === 'object' && addr ? addr.port : 0;
      expectedHost = `127.0.0.1:${boundPort}`;
      expectedOrigin = `http://127.0.0.1:${boundPort}`;
      resolve();
    });
  });

  if (!boundPort) {
    throw new Error('Failed to bind ephemeral loopback port.');
  }
  const origin = expectedOrigin;

  return {
    port: boundPort,
    origin,
    token,
    stageUrl: `${origin}/api/stage`,
    stagedUrl: `${origin}/api/staged`,
    openUrl: `${origin}/api/file`,
    saveUrl: `${origin}/api/save`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
      }),
  };
}
