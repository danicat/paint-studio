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

import { GoogleGenAI } from '@google/genai';
import {
  loadDotEnv,
  resolveAuthFromValues,
  resolveEnvPath,
  writeEnterpriseDotEnv,
} from '../lib/dotenv.mjs';
import { DEFAULT_AI_MODEL, isValidModelId } from '../lib/storage.mjs';

export const DEFAULT_MODEL = DEFAULT_AI_MODEL;
export { isValidModelId };

export const STYLE_PRESETS = {
  polish:
    "Transform this rough sketch or drawing into a clean, polished, studio-quality drawing while staying strictly faithful to what is already drawn. Interpret rough lines, stick figures, or shorthand shapes to render only the depicted subjects with refined linework, natural anatomy, balanced proportions, cohesive shading, and appealing detail. Preserve the exact subjects, poses, spatial layout, and color palette. Strictly do not introduce any external elements that are not present in the original image: do not add backgrounds, scenery, ground planes, props, extra objects, or unrequested details, and keep empty canvas areas clean and blank.",
  watercolor:
    "Re-render only the existing subjects in this sketch or image as an expressive, gallery-quality watercolor illustration. Translate rough outlines or shorthand shapes into organic, artfully painted forms with luminous wet-on-wet washes, natural pigment granulation, delicate color bleeding, soft paper-white highlights, and lively brushwork. Faithfully preserve the exact subjects, poses, spatial composition, and color cues. Strictly do not introduce any elements that are not already in the original image: do not invent backgrounds, landscapes, props, or extra details, and leave unpainted canvas areas clean and empty.",
  '2d-anime':
    "Transform this rough sketch or drawing into a polished, hand-drawn 2D anime cel illustration with expressive, variable-weight dark ink linework (never stiff uniform vector clipart), cohesive matte cel-shading, and warm ambient lighting (avoid harsh metallic gradients or glossy plastic highlights). Interpret rough mouse-drawn outlines, overlapping construction lines, and shorthand shapes semantically to render the depicted subjects with clean, appealing anime anatomy, balanced proportions, unified silhouettes, and natural facial placement: clean up stray construction strokes, merge disconnected lines, and smoothly finish tapering shapes instead of tracing rough sketch marks literally. Preserve the intended subjects, poses, spatial layout, and color palette. Strictly do not introduce any external elements that are not present in the original image: do not add backgrounds, scenery, speed lines, props, or extra characters, and keep empty canvas areas clean and blank.",
};

const SYSTEM_INSTRUCTION =
  "You are a master digital artist and illustrator. When given a rough sketch, doodle, or image, look past crude mouse-drawn lines or shorthand shapes to recognize the intended subject and refine it into a clean, well-constructed drawing with natural proportions, structure, volume, and cohesive detail. Stay strictly anchored to the exact subjects, poses, spatial layout, and color cues already present in the input image. Never introduce new elements that are not in the original image: do not add backgrounds, scenery, ground planes, props, extra characters, text, or decorative flourishes unless they are already drawn. Preserve blank or plain background areas as clean, empty space matching the original canvas background.";

const FAITHFULNESS_MODIFIERS = {
  strict: '',
  balanced:
    'Faithfulness: balanced. Preserve the core subjects, poses, and composition while allowing natural shading, texture, and subtle lighting enhancements.',
  creative:
    'Faithfulness: creative. Use the input image as compositional and subject guidance while freely elevating style, brushwork, lighting, and artistic details per the prompt.',
};

const BACKEND_LABELS = {
  gemini_enterprise: 'Enterprise / ADC (gemini_enterprise)',
  gemini_api: 'Gemini API Key (gemini_api)',
  none: 'unconfigured (none)',
};

export function detectImageMimeType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) {
    throw new Error('Invalid image data: buffer is empty or corrupted.');
  }

  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }

  if (buf[0] === 0xff && buf[1] === 0xd8) {
    return 'image/jpeg';
  }

  if (
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }

  throw new Error(
    'Unsupported input image format. Supported formats are: png, jpeg, webp.'
  );
}

function extractBase64Payload(image) {
  if (typeof image !== 'string' || !image.trim()) {
    throw new Error(
      'Invalid or missing "image" in AI refinement request: must be a non-empty base64 string or data URL.'
    );
  }

  const trimmed = image.trim();
  let rawBase64 = trimmed;

  if (trimmed.startsWith('data:')) {
    const commaIndex = trimmed.indexOf(',');
    if (commaIndex === -1) {
      throw new Error('Invalid data URL in "image": missing comma separator.');
    }
    if (!trimmed.slice(0, commaIndex).includes(';base64')) {
      throw new Error('Invalid data URL in "image": must be base64-encoded.');
    }
    rawBase64 = trimmed.slice(commaIndex + 1);
  } else if (trimmed.includes(',')) {
    throw new Error(
      'Invalid "image" string: unexpected comma without "data:" prefix.'
    );
  }

  const cleanBase64 = rawBase64.replace(/\s+/g, '');
  if (!cleanBase64 || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(cleanBase64)) {
    throw new Error('Invalid "image" in AI refinement request: not valid base64 data.');
  }

  return cleanBase64;
}

const SAFE_ERROR_CODE_RE = /^[A-Za-z][A-Za-z0-9_-]{1,39}$/;

function createSafeSummaryError(message) {
  const err = new Error(message);
  err.isSafeSummary = true;
  return err;
}

function scrubSensitiveErrorText(rawText) {
  if (typeof rawText !== 'string') return '';
  let text = rawText
    // Strip URLs (including query strings like ?key=...)
    .replace(/https?:\/\/[^\s"'<>)]+/gi, '[redacted-url]')
    // Strip Google API keys and OAuth Bearer tokens
    .replace(/\bAIza[0-9A-Za-z_-]{10,}\b/g, '[redacted-key]')
    .replace(/\bya29\.[0-9A-Za-z._-]+\b/g, '[redacted-token]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+\b/gi, 'Bearer [redacted]')
    // Strip key=/token=/api_key= fragments
    .replace(/([?&;\s])(api[_-]?key|key|access[_-]?token|token)=[^\s&"']+/gi, '$1$2=[redacted]')
    // Collapse whitespace and trim stray JSON punctuation
    .replace(/\s+/g, ' ')
    .trim();

  // Remove unhelpful redacted-only placeholder noise so callers don't show bare "[redacted-url]"
  text = text
    .replace(/^Request failed\s+\[redacted-url\]\.?$/i, '')
    .replace(/^Upstream\s+\d+\s+for\s+\[redacted-url\]\s+Bearer\s+\[redacted\]\.?$/i, '')
    .trim();

  if (!text) return '';
  if (text.length > 220) {
    text = `${text.slice(0, 217).trimEnd()}...`;
  }
  return text;
}

function extractUpstreamApiErrorInfo(err) {
  let status = Number.isInteger(err?.status)
    ? err.status
    : Number.isInteger(err?.statusCode)
      ? err.statusCode
      : null;
  let code =
    typeof err?.code === 'string' && SAFE_ERROR_CODE_RE.test(err.code.trim())
      ? err.code.trim()
      : null;
  let detail = '';

  // Check structured SDK error payloads first (e.g., err.error, err.body.error)
  const nestedError =
    err?.error && typeof err.error === 'object'
      ? err.error
      : err?.body?.error && typeof err.body.error === 'object'
        ? err.body.error
        : null;
  if (nestedError) {
    if (status === null && Number.isInteger(nestedError.code)) {
      status = nestedError.code;
    }
    if (!code && typeof nestedError.status === 'string' && SAFE_ERROR_CODE_RE.test(nestedError.status.trim())) {
      code = nestedError.status.trim();
    }
    if (typeof nestedError.message === 'string' && nestedError.message.trim()) {
      detail = nestedError.message.trim();
    }
  }

  // Parse JSON-encoded API error payloads inside err.message (common in @google/genai ApiError)
  const rawMessage = typeof err?.message === 'string' ? err.message.trim() : '';
  if (!detail && rawMessage) {
    const jsonStart = rawMessage.indexOf('{');
    if (jsonStart !== -1 && rawMessage.endsWith('}')) {
      try {
        const parsed = JSON.parse(rawMessage.slice(jsonStart));
        const apiErr = parsed?.error && typeof parsed.error === 'object' ? parsed.error : parsed;
        if (status === null && Number.isInteger(apiErr?.code)) {
          status = apiErr.code;
        }
        if (!code && typeof apiErr?.status === 'string' && SAFE_ERROR_CODE_RE.test(apiErr.status.trim())) {
          code = apiErr.status.trim();
        }
        if (typeof apiErr?.message === 'string' && apiErr.message.trim()) {
          detail = apiErr.message.trim();
        }
      } catch {
        // Not valid JSON; fall through to rawMessage scrubbing
      }
    }
    if (!detail) {
      detail = rawMessage;
    }
  }

  return {
    status,
    code,
    detail: scrubSensitiveErrorText(detail),
  };
}

function formatDetailSentence(detail) {
  if (!detail) return '';
  const cleaned = detail.replace(/[.]+$/, '').trim();
  return cleaned ? `${cleaned}.` : '';
}

export function formatSafeGeminiError(err, operation = 'request') {
  if (err?.isSafeSummary && typeof err.message === 'string' && err.message.trim()) {
    return err.message.trim();
  }

  const { status: rawStatus, code: rawCode, detail } = extractUpstreamApiErrorInfo(err);
  const upperCode = rawCode ? rawCode.toUpperCase() : '';
  const rawName =
    typeof err?.name === 'string' && SAFE_ERROR_CODE_RE.test(err.name.trim())
      ? err.name.trim()
      : '';
  const detailSentence = formatDetailSentence(detail);

  if (rawName === 'AbortError' || upperCode === 'ABORT_ERR') {
    return `Gemini ${operation} was cancelled.`;
  }
  if (rawStatus === 400 || upperCode === 'INVALID_ARGUMENT') {
    return detailSentence
      ? `Invalid Gemini API request (HTTP 400): ${detailSentence} Open Settings (⌘,) to verify your App AI model and try again.`
      : 'Invalid Gemini API request (HTTP 400). Open Settings (⌘,) to verify your App AI model and try again.';
  }
  if (rawStatus === 401 || upperCode === 'UNAUTHENTICATED') {
    return detailSentence
      ? `Authentication failed (HTTP 401): ${detailSentence} Open Settings (⌘,) -> Configure App AI to verify your credentials.`
      : 'Authentication failed (HTTP 401). Open Settings (⌘,) -> Configure App AI to verify your credentials.';
  }
  if (rawStatus === 403 || upperCode === 'PERMISSION_DENIED') {
    return detailSentence
      ? `Permission denied (HTTP 403): ${detailSentence} Open Settings (⌘,) -> Configure App AI to check API access, billing tier, or project permissions.`
      : 'Permission denied (HTTP 403). Open Settings (⌘,) -> Configure App AI to check API access, billing tier, or project permissions.';
  }
  if (rawStatus === 404 || upperCode === 'NOT_FOUND') {
    return detailSentence
      ? `Gemini model or endpoint not found (HTTP 404): ${detailSentence} Open Settings (⌘,) to verify the App AI model ID.`
      : 'Requested Gemini model or endpoint was not found (HTTP 404). Open Settings (⌘,) to verify the App AI model ID.';
  }
  if (rawStatus === 429 || upperCode === 'RESOURCE_EXHAUSTED') {
    return detailSentence
      ? `Gemini API rate limit or quota exceeded (HTTP 429): ${detailSentence} Wait a moment and retry, or check your quota and billing tier.`
      : 'Gemini API rate limit or quota exceeded (HTTP 429). Wait a moment and retry, or check your quota and billing tier.';
  }
  if (rawStatus !== null && rawStatus >= 500 && rawStatus <= 599) {
    return detailSentence
      ? `Upstream Gemini service error (HTTP ${rawStatus}): ${detailSentence} Retry in a few moments.`
      : `Upstream Gemini service error (HTTP ${rawStatus}). Retry in a few moments.`;
  }
  if (upperCode === 'UNAVAILABLE' || upperCode === 'INTERNAL') {
    return detailSentence
      ? `Upstream Gemini service error (${rawCode}): ${detailSentence} Retry in a few moments.`
      : `Upstream Gemini service error (${rawCode}). Retry in a few moments.`;
  }
  if (
    upperCode === 'ENOTFOUND' ||
    upperCode === 'EAI_AGAIN' ||
    upperCode === 'ECONNREFUSED' ||
    upperCode === 'ECONNRESET' ||
    upperCode === 'ETIMEDOUT' ||
    upperCode === 'UND_ERR_CONNECT_TIMEOUT'
  ) {
    return `Network error (${rawCode}): could not reach the Gemini API. Check your internet connection and retry.`;
  }
  if (rawStatus !== null && rawCode) {
    return detailSentence
      ? `Gemini ${operation} failed (HTTP ${rawStatus}, ${rawCode}): ${detailSentence}`
      : `Gemini ${operation} failed (HTTP ${rawStatus}, ${rawCode}). Check Settings (⌘,) and try again.`;
  }
  if (rawStatus !== null) {
    return detailSentence
      ? `Gemini ${operation} failed (HTTP ${rawStatus}): ${detailSentence}`
      : `Gemini ${operation} failed (HTTP ${rawStatus}). Check Settings (⌘,) and try again.`;
  }
  if (rawCode) {
    return detailSentence
      ? `Gemini ${operation} failed (${rawCode}): ${detailSentence}`
      : `Gemini ${operation} failed (${rawCode}). Check Settings (⌘,) and try again.`;
  }
  if (detailSentence) {
    return `Gemini ${operation} failed: ${detailSentence}`;
  }
  if (rawName && rawName !== 'Error') {
    return `Gemini ${operation} failed (${rawName}). Check Settings (⌘,) and your network connection.`;
  }
  return `Gemini ${operation} failed. Check your App AI credentials in Settings (⌘,) and network connection.`;
}

function formatBackendLabel(backend) {
  return BACKEND_LABELS[backend] || String(backend || 'none');
}

export class GeminiService {
  constructor(options = {}) {
    this.dataDir = options.dataDir || null;
    this.envPath = options.envPath || (this.dataDir ? resolveEnvPath(this.dataDir) : null);
    this.defaultModel =
      typeof options.model === 'string' && options.model.trim()
        ? options.model.trim()
        : DEFAULT_MODEL;
    this.model = this.defaultModel;
    this.authProbe = typeof options.authProbe === 'function' ? options.authProbe : null;
    this.modelProbe = typeof options.modelProbe === 'function' ? options.modelProbe : null;
    this.client = options.client || null;
    this.timeoutMs = options.timeoutMs ?? 180000;
    this.probeTimeoutMs = options.probeTimeoutMs ?? 15000;
    this.lastValues = {};
  }

  _loadFromDotEnv() {
    if (!this.envPath) {
      this.lastValues = {};
      const settings = {
        env_path: '',
        env_exists: false,
        auth: {
          configured: false,
          backend: 'none',
          source: 'none',
          project: '',
          location: '',
          detail: 'AI support is not configured yet.',
        },
        model: this.defaultModel,
      };
      this.model = settings.model;
      return { exists: false, values: {}, settings };
    }

    const loaded = loadDotEnv(this.envPath);
    const values = loaded?.values && typeof loaded.values === 'object' ? loaded.values : {};
    const exists = Boolean(loaded?.exists);
    const auth = resolveAuthFromValues(values, exists);
    const envModel = typeof values.MODEL === 'string' ? values.MODEL.trim() : '';
    const model = envModel || this.defaultModel || DEFAULT_MODEL;

    this.lastValues = values;
    this.model = model;

    const settings = {
      env_path: this.envPath,
      env_exists: exists,
      auth: {
        configured: Boolean(auth?.configured),
        backend: auth?.backend || 'none',
        source: auth?.source || 'none',
        project: auth?.project || '',
        location: auth?.location || '',
        detail:
          auth?.detail ||
          (exists
            ? 'Credentials file is missing required settings.'
            : 'AI support is not configured yet.'),
      },
      model,
    };
    return { exists, values, settings };
  }

  reload() {
    this.client = null;
    return this._loadFromDotEnv().settings;
  }

  getSettings() {
    return this._loadFromDotEnv().settings;
  }

  configureEnterpriseAuth({ project, location = 'global' } = {}) {
    if (!this.envPath) {
      throw new Error('Cannot configure AI authentication: plugin credentials file path is not set.');
    }
    const trimmedProject = typeof project === 'string' ? project.trim() : '';
    if (!trimmedProject) {
      throw new Error('Google Cloud Project ID is required.');
    }
    const trimmedLocation =
      typeof location === 'string' && location.trim() ? location.trim() : 'global';

    writeEnterpriseDotEnv(this.envPath, {
      project: trimmedProject,
      location: trimmedLocation,
    });
    return this.reload();
  }

  _createLiveClient(settings, values) {
    const auth = settings?.auth;
    if (!auth?.configured) {
      throw new Error(
        'AI refinement is not configured. Open Configure AI support in Paint Studio (Settings -> AI Authentication) to set up Google Cloud ADC or a Gemini API key.'
      );
    }

    if (auth.backend === 'gemini_enterprise') {
      return new GoogleGenAI({
        enterprise: true,
        project: auth.project,
        location: auth.location || 'global',
      });
    }

    if (auth.backend === 'gemini_api') {
      const apiKey = String(values?.GEMINI_API_KEY || values?.GOOGLE_API_KEY || '').trim();
      if (!apiKey) {
        throw new Error(
          'AI refinement is not configured: missing GEMINI_API_KEY in credentials file. Open Configure AI support in Paint Studio.'
        );
      }
      return new GoogleGenAI({
        enterprise: false,
        apiKey,
      });
    }

    throw new Error(`Unsupported AI authentication backend "${auth.backend}".`);
  }

  async refreshAuth({ expected_backend = '' } = {}) {
    if (!this.envPath) {
      throw new Error('Credentials file path is not configured.');
    }

    const settings = this.reload();
    if (!settings.env_exists) {
      throw new Error(
        `Credentials file not found at "${this.envPath}". Save your Enterprise settings or create the file with your API key, then try again.`
      );
    }

    const normalizedExpected =
      typeof expected_backend === 'string' ? expected_backend.trim() : '';
    if (normalizedExpected && settings.auth.backend !== normalizedExpected) {
      throw new Error(
        `Credentials backend mismatch: expected ${formatBackendLabel(normalizedExpected)}, but "${this.envPath}" resolved to ${formatBackendLabel(settings.auth.backend)}.`
      );
    }

    if (!settings.auth.configured) {
      throw new Error(
        `AI authentication is not configured in "${this.envPath}": ${settings.auth.detail}`
      );
    }

    const controller = new AbortController();
    let timerId = null;
    const probeTimeoutMs = this.probeTimeoutMs;
    const timeoutPromise = new Promise((_, reject) => {
      timerId = setTimeout(() => {
        controller.abort();
        reject(createSafeSummaryError(`Authentication check timed out after ${probeTimeoutMs}ms.`));
      }, probeTimeoutMs);
    });

    try {
      let probePromise;
      if (this.authProbe) {
        probePromise = Promise.resolve().then(() =>
          this.authProbe(settings, { signal: controller.signal })
        );
      } else {
        const liveClient = this._createLiveClient(settings, this.lastValues);
        this.client = liveClient;
        probePromise = liveClient.models.list({
          config: { pageSize: 1, abortSignal: controller.signal },
        });
      }
      probePromise.catch(() => {});
      await Promise.race([probePromise, timeoutPromise]);
    } catch (err) {
      this.client = null;
      const summary = formatSafeGeminiError(err, 'authentication');
      const wrapped = new Error(`Authentication check failed: ${summary}`);
      if (err?.status !== undefined) wrapped.status = err.status;
      if (err?.code !== undefined) wrapped.code = err.code;
      throw wrapped;
    } finally {
      if (timerId !== null) {
        clearTimeout(timerId);
      }
    }

    return {
      ...settings,
      probed: true,
    };
  }

  async testModel(rawModelId, { signal } = {}) {
    if (!isValidModelId(rawModelId)) {
      throw new Error(
        `Invalid model identifier "${String(rawModelId ?? '')}": must be 1 to 256 characters with no whitespace, control characters, "?", "#", or "..".`
      );
    }
    const modelId = rawModelId.trim();
    if (signal?.aborted) {
      throw new Error(`Model test for "${modelId}" was cancelled.`);
    }

    const { values, settings } = this._loadFromDotEnv();
    if (!this.modelProbe && !this.client && !settings.auth.configured) {
      throw new Error(
        'App AI is not configured. Open Configure AI support in Settings (⌘,) before testing a model.'
      );
    }

    const controller = new AbortController();
    let timerId = null;
    let onExternalAbort = null;
    const probeTimeoutMs = this.probeTimeoutMs;
    const timeoutPromise = new Promise((_, reject) => {
      timerId = setTimeout(() => {
        controller.abort();
        reject(
          createSafeSummaryError(
            `Model probe for "${modelId}" timed out after ${probeTimeoutMs}ms.`
          )
        );
      }, probeTimeoutMs);
    });

    const cancelPromise = signal
      ? new Promise((_, reject) => {
          onExternalAbort = () => {
            controller.abort();
            reject(createSafeSummaryError(`Model test for "${modelId}" was cancelled.`));
          };
          if (signal.aborted) {
            onExternalAbort();
          } else {
            signal.addEventListener('abort', onExternalAbort, { once: true });
          }
        })
      : null;

    const startedAt = Date.now();
    try {
      let probePromise;
      if (this.modelProbe) {
        probePromise = Promise.resolve().then(() =>
          this.modelProbe(modelId, settings, { signal: controller.signal })
        );
      } else {
        const ai = this.client || this._createLiveClient(settings, values);
        this.client = ai;
        probePromise = ai.models.get({
          model: modelId,
          config: { abortSignal: controller.signal },
        });
      }
      probePromise.catch(() => {});
      const racers = [probePromise, timeoutPromise];
      if (cancelPromise) racers.push(cancelPromise);
      await Promise.race(racers);
    } catch (err) {
      const rawStatus = Number.isInteger(err?.status)
        ? err.status
        : Number.isInteger(err?.statusCode)
          ? err.statusCode
          : null;
      const upperCode = typeof err?.code === 'string' ? err.code.trim().toUpperCase() : '';
      const message =
        rawStatus === 404 || upperCode === 'NOT_FOUND'
          ? `Model "${modelId}" was not found (HTTP 404). Verify the exact model ID and try again.`
          : `Model "${modelId}" test failed: ${formatSafeGeminiError(err, 'model probe')}`;
      const wrapped = new Error(message);
      if (err?.status !== undefined) wrapped.status = err.status;
      if (err?.code !== undefined) wrapped.code = err.code;
      throw wrapped;
    } finally {
      if (timerId !== null) {
        clearTimeout(timerId);
      }
      if (signal && onExternalAbort) {
        signal.removeEventListener('abort', onExternalAbort);
      }
    }

    const latencyMs = Math.max(0, Date.now() - startedAt);
    return {
      ok: true,
      model: modelId,
      latencyMs,
      message: `Model "${modelId}" is reachable (${latencyMs} ms).`,
    };
  }

  async getClient() {
    if (this.client) {
      return this.client;
    }

    const { values, settings } = this._loadFromDotEnv();
    this.client = this._createLiveClient(settings, values);
    return this.client;
  }

  async refineImage({
    image,
    prompt = '',
    preset = '',
    faithfulness = 'strict',
    model,
    timeoutMs,
    signal,
  } = {}) {
    const cleanBase64 = extractBase64Payload(image);

    if (typeof preset !== 'string') {
      throw new Error('Invalid "preset": must be a string.');
    }
    if (typeof prompt !== 'string') {
      throw new Error('Invalid "prompt": must be a string.');
    }

    const normalizedPreset = preset.trim();
    const normalizedPrompt = prompt.trim();

    if (normalizedPrompt.length > 8000) {
      throw new Error('Invalid "prompt": exceeds maximum length of 8000 characters.');
    }

    if (
      normalizedPreset &&
      !Object.prototype.hasOwnProperty.call(STYLE_PRESETS, normalizedPreset)
    ) {
      throw new Error(
        `Invalid preset "${preset}". Valid presets are: ${Object.keys(STYLE_PRESETS).join(', ')}`
      );
    }

    if (!normalizedPreset && !normalizedPrompt) {
      throw new Error('Invalid refine request: either "preset" or "prompt" is required.');
    }

    const inputMimeType = detectImageMimeType(Buffer.from(cleanBase64, 'base64'));
    if (model !== undefined && !isValidModelId(model)) {
      throw new Error(`Invalid model identifier "${String(model)}".`);
    }

    if (signal?.aborted) {
      throw new Error('AI refine request was cancelled.');
    }

    const ai = await this.getClient();
    const rawModel = model ?? this.model ?? DEFAULT_MODEL;
    if (!isValidModelId(rawModel)) {
      throw new Error(`Invalid model identifier "${String(rawModel)}".`);
    }

    const activeModel = rawModel.trim();
    const normFaithfulness =
      typeof faithfulness === 'string' && faithfulness.trim() ? faithfulness.trim().toLowerCase() : 'strict';
    if (!Object.prototype.hasOwnProperty.call(FAITHFULNESS_MODIFIERS, normFaithfulness)) {
      throw new Error(
        `Invalid faithfulness "${faithfulness}". Valid values are: strict, balanced, creative.`
      );
    }
    const presetPrompt = normalizedPreset ? STYLE_PRESETS[normalizedPreset] : '';
    const basePrompt =
      presetPrompt && normalizedPrompt
        ? `${presetPrompt}\n\nAdditional user instructions: ${normalizedPrompt}`
        : presetPrompt || normalizedPrompt;
    const faithNote = FAITHFULNESS_MODIFIERS[normFaithfulness];
    const finalPrompt = faithNote ? `${basePrompt}\n\n${faithNote}` : basePrompt;

    const effectiveTimeoutMs = timeoutMs ?? this.timeoutMs;
    const abortController = new AbortController();
    let timeoutId = null;
    let onExternalAbort = null;

    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = setTimeout(() => {
        abortController.abort();
        reject(createSafeSummaryError(`AI refine request timed out after ${effectiveTimeoutMs}ms.`));
      }, effectiveTimeoutMs);
    });

    const cancelPromise = signal
      ? new Promise((_, reject) => {
          onExternalAbort = () => {
            abortController.abort();
            reject(createSafeSummaryError('AI refine request was cancelled.'));
          };
          if (signal.aborted) {
            onExternalAbort();
          } else {
            signal.addEventListener('abort', onExternalAbort, { once: true });
          }
        })
      : null;

    let interaction;
    try {
      if (!ai?.interactions || typeof ai.interactions.create !== 'function') {
        throw createSafeSummaryError(
          'Gemini SDK client does not support interactions.create(). Upgrade @google/genai to >= 3.8.0.'
        );
      }
      const generatePromise = ai.interactions.create(
        {
          model: activeModel,
          system_instruction: SYSTEM_INSTRUCTION,
          input: [
            { type: 'image', mime_type: inputMimeType, data: cleanBase64 },
            { type: 'text', text: finalPrompt },
          ],
          response_format: { type: 'image' },
          store: false,
        },
        {
          signal: abortController.signal,
          timeout: effectiveTimeoutMs,
        }
      );
      generatePromise.catch(() => {});
      const racers = [generatePromise, timeoutPromise];
      if (cancelPromise) racers.push(cancelPromise);
      interaction = await Promise.race(racers);
    } catch (err) {
      const summary = formatSafeGeminiError(err, 'refinement');
      const wrapped = new Error(summary);
      if (err?.status !== undefined) wrapped.status = err.status;
      else if (err?.statusCode !== undefined) wrapped.status = err.statusCode;
      if (err?.code !== undefined) wrapped.code = err.code;
      throw wrapped;
    } finally {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
      if (signal && onExternalAbort) {
        signal.removeEventListener('abort', onExternalAbort);
      }
    }

    const status = typeof interaction?.status === 'string' ? interaction.status : null;
    const interactionErrors = Array.isArray(interaction?.errors) ? interaction.errors : [];
    const firstError = interactionErrors.find((e) => e && (e.message || e.code)) ?? null;
    const errorDetail = firstError
      ? scrubSensitiveErrorText(
          [firstError.code, firstError.message].filter(Boolean).join(': ')
        )
      : '';

    let outputImage =
      interaction?.output_image && typeof interaction.output_image.data === 'string' && interaction.output_image.data.trim()
        ? {
            data: interaction.output_image.data,
            mimeType: interaction.output_image.mime_type || interaction.output_image.mimeType || 'image/png',
          }
        : null;

    if (!outputImage && Array.isArray(interaction?.steps)) {
      for (let i = interaction.steps.length - 1; i >= 0; i--) {
        const step = interaction.steps[i];
        if (step?.type !== 'model_output' || !Array.isArray(step.content)) continue;
        for (let j = step.content.length - 1; j >= 0; j--) {
          const item = step.content[j];
          if (item?.type === 'image' && typeof item.data === 'string' && item.data.trim()) {
            outputImage = {
              data: item.data,
              mimeType: item.mime_type || item.mimeType || 'image/png',
            };
            break;
          }
        }
        if (outputImage) break;
      }
    }

    const hasFailedStatus = status !== null && status !== 'completed';
    if (hasFailedStatus || errorDetail || !outputImage) {
      const outputText = scrubSensitiveErrorText(
        typeof interaction?.output_text === 'string' ? interaction.output_text : ''
      );
      const reason =
        errorDetail ||
        (hasFailedStatus ? `status="${status}"` : '') ||
        (outputText ? `model returned text instead of an image ("${outputText}")` : 'model returned no image output');
      throw new Error(
        `Gemini image refinement failed for "${activeModel}": ${reason}. Try adjusting your prompt or verify your App AI model in Settings (⌘,).`
      );
    }

    return {
      image: outputImage.data.replace(/\s+/g, ''),
      mimeType: String(outputImage.mimeType || 'image/png').trim() || 'image/png',
    };
  }
}
