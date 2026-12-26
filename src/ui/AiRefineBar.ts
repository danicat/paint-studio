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

import type { CanvasEngine } from '../engine/CanvasEngine.ts';
import {
  formatErrorMessage,
  refineStagedImage,
  stageBinary,
  type RefineFaithfulness,
} from '../utils/api.ts';
import { canvasToBlob, decodeImageElement } from '../utils/imageIO.ts';
import { announceStudioStatus } from './a11y.ts';
import { ICONS } from './icons.ts';
import { isImeComposing } from './Modal.ts';
import { NotificationManager } from './Notification.ts';

export interface AiRefineController {
  toggle: () => Promise<boolean>;
  open: () => Promise<boolean>;
  close: () => void;
  isOpen: () => boolean;
}

export interface MountAiRefineBarOptions {
  onVisibilityChange?: (open: boolean) => void;
  ensureAiConfigured?: () => boolean | Promise<boolean>;
  onAccepted?: () => void;
  stageFn?: typeof stageBinary;
  refineFn?: typeof refineStagedImage;
  decodeImageFn?: typeof decodeImageElement;
}

interface PendingPreviewState {
  layerId: string;
  previousActiveLayerId: string | null;
  label: string;
}

function isCancellationError(err: unknown, signal?: AbortSignal | null): boolean {
  if (signal?.aborted) return true;
  if (err instanceof Error) {
    if (err.name === 'AbortError') return true;
    if (/\b(cancelled|canceled|aborted)\b/i.test(err.message)) return true;
  }
  return false;
}

function normalizeFaithfulness(raw: string | undefined | null): RefineFaithfulness {
  if (raw === 'balanced' || raw === 'creative') return raw;
  return 'strict';
}

export function mountAiRefineBar(
  bar: HTMLElement,
  engine: CanvasEngine,
  options: MountAiRefineBarOptions = {}
): AiRefineController {
  bar.innerHTML = `
    <div class="ai-refine-row">
      <div class="ai-preset-group" role="group" aria-label="Gemini Refine style presets">
        <button type="button" class="ai-preset-btn" data-ai-preset="polish" aria-label="Polish Image" data-kit-tooltip="Polish image without adding external elements" data-kit-tooltip-placement="bottom">
          ${ICONS.aiWand}<span>Polish Image</span>
        </button>
        <button type="button" class="ai-preset-btn" data-ai-preset="watercolor" aria-label="Watercolor" data-kit-tooltip="Watercolor style" data-kit-tooltip-placement="bottom">
          ${ICONS.presetWater}<span>Watercolor</span>
        </button>
        <button type="button" class="ai-preset-btn" data-ai-preset="2d-anime" aria-label="2D Anime" data-kit-tooltip="2D Anime illustration" data-kit-tooltip-placement="bottom">
          ${ICONS.presetAnime}<span>2D Anime</span>
        </button>
      </div>
      <select
        id="ai-refine-faithfulness"
        class="ai-faithfulness-select"
        aria-label="Refinement faithfulness"
        data-kit-tooltip="How closely to preserve the original sketch"
        data-kit-tooltip-placement="bottom"
      >
        <option value="strict" selected>Strict</option>
        <option value="balanced">Balanced</option>
        <option value="creative">Creative</option>
      </select>
      <button type="button" id="btn-ai-refine-close" class="icon-btn" aria-label="Close Gemini Refine" data-kit-tooltip="Close Gemini Refine" data-kit-tooltip-kbd="Esc" data-kit-tooltip-placement="bottom">
        ${ICONS.close}
      </button>
    </div>
    <div class="ai-refine-row">
      <input
        type="text"
        id="ai-refine-prompt"
        class="ai-prompt-input"
        placeholder="Describe an edit, then press Enter..."
        aria-label="Gemini Refine prompt"
      />
      <button type="button" id="btn-ai-refine-generate" class="btn-ai-refine-submit" data-kit-tooltip="Refine canvas as new layer" data-kit-tooltip-kbd="Enter" data-kit-tooltip-placement="bottom">
        ${ICONS.aiWand}
        <span>Refine</span>
      </button>
      <button type="button" id="btn-ai-refine-cancel" class="btn-ai-refine-cancel" hidden aria-label="Cancel Gemini Refine" data-kit-tooltip="Cancel active refinement" data-kit-tooltip-placement="bottom">
        <span>Cancel</span>
      </button>
    </div>
    <div id="ai-refine-preview-bar" class="ai-refine-preview-bar" role="region" aria-label="Refined layer preview" hidden>
      <span id="ai-refine-preview-label" class="ai-refine-preview-label">Previewing refined layer</span>
      <div class="ai-refine-preview-actions">
        <button type="button" id="btn-ai-refine-reject" class="btn-ai-refine-reject">Reject</button>
        <button type="button" id="btn-ai-refine-accept" class="btn-ai-refine-accept">Accept</button>
      </div>
    </div>
  `;

  const promptInput = bar.querySelector('#ai-refine-prompt') as HTMLInputElement | null;
  const faithfulnessSelect = bar.querySelector('#ai-refine-faithfulness') as HTMLSelectElement | null;
  const generateBtn = bar.querySelector('#btn-ai-refine-generate') as HTMLButtonElement | null;
  const cancelBtn = bar.querySelector('#btn-ai-refine-cancel') as HTMLButtonElement | null;
  const closeBtn = bar.querySelector('#btn-ai-refine-close') as HTMLButtonElement | null;
  const previewBar = bar.querySelector('#ai-refine-preview-bar') as HTMLElement | null;
  const previewLabel = bar.querySelector('#ai-refine-preview-label') as HTMLElement | null;
  const acceptBtn = bar.querySelector('#btn-ai-refine-accept') as HTMLButtonElement | null;
  const rejectBtn = bar.querySelector('#btn-ai-refine-reject') as HTMLButtonElement | null;
  const presetButtons = bar.querySelectorAll<HTMLButtonElement>('.ai-preset-btn');

  let activeAbort: AbortController | null = null;
  let pendingPreview: PendingPreviewState | null = null;

  const hidePreviewBar = () => {
    pendingPreview = null;
    if (previewBar) {
      previewBar.hidden = true;
    }
  };

  const revertPendingPreview = (notify: boolean): boolean => {
    const preview = pendingPreview;
    hidePreviewBar();
    if (!preview) return false;
    const idx = engine.layers.findIndex((l) => l.id === preview.layerId);
    if (idx >= 0 && engine.layers.length > 1) {
      engine.deleteLayer(idx);
      if (preview.previousActiveLayerId) {
        const prevIdx = engine.layers.findIndex((l) => l.id === preview.previousActiveLayerId);
        if (prevIdx >= 0) {
          engine.activeLayerIndex = prevIdx;
          engine.render();
        }
      }
    }
    if (notify) {
      NotificationManager.info('Refinement rejected. Canvas restored to its previous state.');
      announceStudioStatus('Refinement rejected. Canvas restored.');
    }
    return true;
  };

  const acceptPendingPreview = () => {
    const preview = pendingPreview;
    hidePreviewBar();
    if (!preview) return;
    if (promptInput) promptInput.value = '';
    options.onAccepted?.();
    NotificationManager.success(`Accepted refined layer "${preview.label}".`);
    announceStudioStatus(`Accepted refined layer ${preview.label}.`);
  };

  const showPreviewBar = (preview: PendingPreviewState) => {
    pendingPreview = preview;
    if (previewLabel) {
      previewLabel.textContent = `Previewing "${preview.label}" as top layer`;
    }
    if (previewBar) {
      previewBar.hidden = false;
    }
    announceStudioStatus(`Preview ready for ${preview.label}. Choose Accept or Reject.`);
  };

  const cancelInFlight = () => {
    if (activeAbort && !activeAbort.signal.aborted) {
      activeAbort.abort();
    }
  };

  const setOpen = async (next: boolean): Promise<boolean> => {
    if (next && options.ensureAiConfigured) {
      const ok = await options.ensureAiConfigured();
      if (!ok) {
        return false;
      }
    }
    if (!next) {
      cancelInFlight();
    }
    bar.hidden = !next;
    options.onVisibilityChange?.(next);
    if (next) {
      requestAnimationFrame(() => promptInput?.focus());
    }
    return next;
  };

  const setRunningUi = (running: boolean, originalHtml?: string) => {
    if (generateBtn) {
      generateBtn.disabled = running;
      if (running) {
        generateBtn.textContent = 'Refining...';
      } else if (originalHtml !== undefined) {
        generateBtn.innerHTML = originalHtml;
      }
    }
    if (cancelBtn) {
      cancelBtn.hidden = !running;
      cancelBtn.disabled = !running;
    }
    if (promptInput) {
      promptInput.disabled = running;
    }
    if (faithfulnessSelect) {
      faithfulnessSelect.disabled = running;
    }
    presetButtons.forEach((b) => {
      b.disabled = running;
    });
  };

  const triggerAiRefine = async (presetOverride?: string) => {
    if (options.ensureAiConfigured) {
      const ok = await options.ensureAiConfigured();
      if (!ok) {
        return;
      }
    }
    if (!promptInput || !generateBtn) return;
    const prompt = promptInput.value.trim();
    const preset = presetOverride || 'polish';
    const faithfulness = normalizeFaithfulness(faithfulnessSelect?.value);
    if (!presetOverride && !prompt) {
      NotificationManager.info('Describe an edit in the prompt box or choose a style preset first.');
      promptInput.focus();
      return;
    }
    if (activeAbort) return;

    // If a previous preview was still open, revert it cleanly before starting a fresh refine on the base canvas
    if (pendingPreview) {
      revertPendingPreview(false);
    }

    const originalHtml = generateBtn.innerHTML;
    const abortController = new AbortController();
    activeAbort = abortController;
    setRunningUi(true);

    const stageFn = options.stageFn ?? stageBinary;
    const refineFn = options.refineFn ?? refineStagedImage;
    const decodeFn = options.decodeImageFn ?? decodeImageElement;

    let objectUrl: string | null = null;
    try {
      const previousActiveLayerId = engine.getActiveLayer()?.id ?? null;
      const compCanvas = engine.getCompositeCanvas();
      const pngBlob = await canvasToBlob(compCanvas, 'image/png');
      if (abortController.signal.aborted) {
        throw Object.assign(new Error('Refinement cancelled.'), { name: 'AbortError' });
      }
      const staged = await stageFn(pngBlob, 'ai-input.png', 'image/png', abortController.signal);
      const resultBlob = await refineFn(staged.stagedId, preset, prompt || undefined, {
        faithfulness,
        signal: abortController.signal,
        onprogress: ({ progress, total }) => {
          if (abortController.signal.aborted) return;
          if (typeof progress === 'number' && typeof total === 'number' && total > 0) {
            const pct = Math.max(0, Math.min(100, Math.round((progress / total) * 100)));
            generateBtn.textContent = `Refining ${pct}%...`;
          }
        },
      });
      if (abortController.signal.aborted) {
        throw Object.assign(new Error('Refinement cancelled.'), { name: 'AbortError' });
      }

      objectUrl = URL.createObjectURL(resultBlob);
      const img = await decodeFn(
        objectUrl,
        'Could not decode the refined image returned by App AI. Try refining again.'
      );
      if (abortController.signal.aborted) {
        throw Object.assign(new Error('Refinement cancelled.'), { name: 'AbortError' });
      }

      const labelSource = prompt || presetOverride || 'Refine';
      const layerLabel = `AI: ${labelSource.substring(0, 24)}`;
      const previewLayer = engine.addLayerWithImage(layerLabel, img, {
        atTop: true,
        stretchToCanvas: true,
      });
      showPreviewBar({
        layerId: previewLayer.id,
        previousActiveLayerId,
        label: layerLabel,
      });
    } catch (err: unknown) {
      if (isCancellationError(err, abortController.signal)) {
        NotificationManager.info('Refinement cancelled.');
        announceStudioStatus('Refinement cancelled.');
      } else {
        console.error('[AiRefineBar] AI refinement failed:', err);
        NotificationManager.error(
          'App AI Refine Failed',
          formatErrorMessage(
            err,
            'Could not refine the canvas. Check your App AI settings in Settings (⌘,) and try again.'
          )
        );
      }
    } finally {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      if (activeAbort === abortController) {
        activeAbort = null;
      }
      setRunningUi(false, originalHtml);
    }
  };

  generateBtn?.addEventListener('click', () => {
    void triggerAiRefine();
  });

  cancelBtn?.addEventListener('click', () => {
    cancelInFlight();
  });

  acceptBtn?.addEventListener('click', () => {
    acceptPendingPreview();
  });

  rejectBtn?.addEventListener('click', () => {
    revertPendingPreview(true);
  });

  closeBtn?.addEventListener('click', () => {
    void setOpen(false);
  });

  promptInput?.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      void setOpen(false);
      return;
    }
    if (e.key === 'Enter' && !isImeComposing(e)) {
      e.preventDefault();
      void triggerAiRefine();
    }
  });

  presetButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = btn.getAttribute('data-ai-preset');
      if (preset) {
        void triggerAiRefine(preset);
      }
    });
  });

  return {
    toggle: () => setOpen(bar.hidden),
    open: () => setOpen(true),
    close: () => {
      cancelInFlight();
      bar.hidden = true;
      options.onVisibilityChange?.(false);
    },
    isOpen: () => !bar.hidden,
  };
}
