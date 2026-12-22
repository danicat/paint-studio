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
import { refineStagedImage, stageBinary } from '../utils/api.ts';
import { canvasToBlob, decodeImageElement } from '../utils/imageIO.ts';
import { ICONS } from './icons.ts';
import { isImeComposing } from './Modal.ts';
import { NotificationManager } from './Notification.ts';

export interface AiRefineController {
  toggle: () => Promise<boolean>;
  open: () => Promise<boolean>;
  close: () => void;
  isOpen: () => boolean;
}

export function mountAiRefineBar(
  bar: HTMLElement,
  engine: CanvasEngine,
  options: {
    onVisibilityChange?: (open: boolean) => void;
    ensureAiConfigured?: () => boolean | Promise<boolean>;
  } = {}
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
    </div>
  `;

  const promptInput = bar.querySelector('#ai-refine-prompt') as HTMLInputElement | null;
  const generateBtn = bar.querySelector('#btn-ai-refine-generate') as HTMLButtonElement | null;
  const closeBtn = bar.querySelector('#btn-ai-refine-close') as HTMLButtonElement | null;
  const presetButtons = bar.querySelectorAll<HTMLButtonElement>('.ai-preset-btn');

  const setOpen = async (next: boolean): Promise<boolean> => {
    if (next && options.ensureAiConfigured) {
      const ok = await options.ensureAiConfigured();
      if (!ok) {
        return false;
      }
    }
    bar.hidden = !next;
    options.onVisibilityChange?.(next);
    if (next) {
      requestAnimationFrame(() => promptInput?.focus());
    }
    return next;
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
    if (!presetOverride && !prompt) {
      NotificationManager.info('Describe an edit in the prompt box, then press Enter.');
      promptInput.focus();
      return;
    }
    if (generateBtn.disabled) return;

    const originalHtml = generateBtn.innerHTML;
    generateBtn.disabled = true;
    generateBtn.textContent = 'Refining...';
    presetButtons.forEach((b) => {
      b.disabled = true;
    });

    let objectUrl: string | null = null;
    try {
      const compCanvas = engine.getCompositeCanvas();
      const pngBlob = await canvasToBlob(compCanvas, 'image/png');
      const staged = await stageBinary(pngBlob, 'ai-input.png', 'image/png');
      const resultBlob = await refineStagedImage(
        staged.stagedId,
        preset,
        prompt || undefined,
        {
          onprogress: ({ progress, total }) => {
            if (typeof progress === 'number' && typeof total === 'number' && total > 0) {
              const pct = Math.max(0, Math.min(100, Math.round((progress / total) * 100)));
              generateBtn.textContent = `Refining ${pct}%...`;
            }
          },
        }
      );

      objectUrl = URL.createObjectURL(resultBlob);
      const img = await decodeImageElement(
        objectUrl,
        'Failed to decode the image returned by Gemini refinement.'
      );

      const labelSource = prompt || presetOverride || 'Refine';
      engine.addLayerWithImage(`AI: ${labelSource.substring(0, 24)}`, img, {
        atTop: true,
        stretchToCanvas: true,
      });
      promptInput.value = '';
      NotificationManager.success('AI refinement added as a new layer.');
    } catch (err: unknown) {
      console.error('[AiRefineBar] AI refinement failed:', err);
      NotificationManager.error(
        'AI Refine Failed',
        err instanceof Error ? err.message : String(err)
      );
    } finally {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      generateBtn.disabled = false;
      generateBtn.innerHTML = originalHtml;
      presetButtons.forEach((b) => {
        b.disabled = false;
      });
    }
  };

  generateBtn?.addEventListener('click', () => {
    void triggerAiRefine();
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
      bar.hidden = true;
      options.onVisibilityChange?.(false);
    },
    isOpen: () => !bar.hidden,
  };
}
