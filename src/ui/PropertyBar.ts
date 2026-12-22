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
  createResponsiveToolbar,
  type ResponsiveToolbarHandle,
  type ToolbarLayout,
} from '@danicat/mcp-app-kit-ui/toolbar';
import type { CanvasEngine } from '../engine/CanvasEngine.ts';
import { ShapeTool } from '../engine/tools/ShapeTool.ts';
import { SelectionTool } from '../engine/tools/SelectionTool.ts';
import { DragTool } from '../engine/tools/DragTool.ts';
import { BucketTool } from '../engine/tools/BucketTool.ts';
import { TextTool } from '../engine/tools/TextTool.ts';
import { EraserTool } from '../engine/tools/EraserTool.ts';
import { getToolbarLayoutMode, onToolbarLayoutChange } from '../utils/api.ts';
import { ICONS } from './icons.ts';
import { installToolbarFocusgroupFallback } from './a11y.ts';

export class PropertyBar {
  private engine: CanvasEngine;
  private container: HTMLElement;
  private responsiveToolbar: ResponsiveToolbarHandle | null = null;
  private unsubscribeLayout: (() => void) | null = null;
  private onToggleAiRefine: (() => boolean | Promise<boolean>) | null = null;
  private onPasteTrigger: (() => void | Promise<void>) | null = null;

  private sizeLabel: HTMLElement | null = null;
  private sizeSlider: HTMLInputElement | null = null;
  private sizeValueLabel: HTMLElement | null = null;
  private opacitySlider: HTMLInputElement | null = null;
  private opacityValueLabel: HTMLElement | null = null;
  private strokeControlsGroup: HTMLElement | null = null;
  private shapeOptionsContainer: HTMLElement | null = null;
  private selectionOptionsContainer: HTMLElement | null = null;
  private dragOptionsContainer: HTMLElement | null = null;
  private aiRefineToggleBtn: HTMLButtonElement | null = null;

  constructor(
    engine: CanvasEngine,
    container: HTMLElement,
    options: {
      onToggleAiRefine?: () => boolean | Promise<boolean>;
      onPasteTrigger?: () => void | Promise<void>;
    } = {}
  ) {
    this.engine = engine;
    this.container = container;
    this.onToggleAiRefine = options.onToggleAiRefine ?? null;
    this.onPasteTrigger = options.onPasteTrigger ?? null;

    this.render();
    this.bindEvents();
    this.syncActiveTool(this.engine.activeTool);
    this.unsubscribeLayout = onToolbarLayoutChange((mode) => {
      this.setToolbarLayout(mode);
    });
    installToolbarFocusgroupFallback(this.container);
  }

  public setToolbarLayout(layout: ToolbarLayout): void {
    this.responsiveToolbar?.setLayout(layout);
  }

  public setAiRefineExpanded(expanded: boolean): void {
    this.aiRefineToggleBtn?.setAttribute('aria-pressed', String(expanded));
  }

  private render(): void {
    this.container.textContent = '';

    this.responsiveToolbar = createResponsiveToolbar({
      layout: getToolbarLayoutMode(),
      ariaLabel: 'Tool properties',
      className: 'property-bar-inner',
    });
    this.responsiveToolbar.element.setAttribute('focusgroup', 'toolbar wrap');
    this.responsiveToolbar.element.innerHTML = `
        <div id="prop-stroke-controls" class="prop-stroke-controls">
          <div class="prop-group" data-kit-tooltip="Tool size" data-kit-tooltip-placement="bottom">
            <span class="prop-label" id="prop-size-label">Size</span>
            <input type="range" id="prop-brush-size" min="1" max="100" class="range-slider range-sm" aria-label="Tool size" />
            <span id="prop-brush-size-val" class="prop-value-pill"></span>
          </div>

          <span class="h-sep" role="separator" aria-orientation="vertical"></span>

          <div class="prop-group" data-kit-tooltip="Tool opacity" data-kit-tooltip-placement="bottom">
            <span class="prop-label">Opacity</span>
            <input type="range" id="prop-brush-opacity" min="1" max="100" class="range-slider range-xs" aria-label="Tool opacity" />
            <span id="prop-brush-opacity-val" class="prop-value-pill"></span>
          </div>

          <span class="h-sep" role="separator" aria-orientation="vertical"></span>

          <div class="prop-quick-palette" role="group" aria-label="Quick colors">
            <button type="button" class="palette-dot" style="background:#09090b;" data-color="#09090b" data-kit-tooltip="Black" aria-label="Select Black"></button>
            <button type="button" class="palette-dot" style="background:#ffffff;" data-color="#ffffff" data-kit-tooltip="White" aria-label="Select White"></button>
            <button type="button" class="palette-dot" style="background:#ef4444;" data-color="#ef4444" data-kit-tooltip="Red" aria-label="Select Red"></button>
            <button type="button" class="palette-dot" style="background:#f97316;" data-color="#f97316" data-kit-tooltip="Orange" aria-label="Select Orange"></button>
            <button type="button" class="palette-dot" style="background:#22c55e;" data-color="#22c55e" data-kit-tooltip="Green" aria-label="Select Green"></button>
            <button type="button" class="palette-dot" style="background:#3b82f6;" data-color="#3b82f6" data-kit-tooltip="Blue" aria-label="Select Blue"></button>
            <button type="button" class="palette-dot palette-dot-extra" style="background:#eab308;" data-color="#eab308" data-kit-tooltip="Yellow" aria-label="Select Yellow"></button>
            <button type="button" class="palette-dot palette-dot-extra" style="background:#06b6d4;" data-color="#06b6d4" data-kit-tooltip="Cyan" aria-label="Select Cyan"></button>
            <button type="button" class="palette-dot palette-dot-extra" style="background:#8b5cf6;" data-color="#8b5cf6" data-kit-tooltip="Purple" aria-label="Select Purple"></button>
            <button type="button" class="palette-dot palette-dot-extra" style="background:#ec4899;" data-color="#ec4899" data-kit-tooltip="Pink" aria-label="Select Pink"></button>
          </div>
        </div>

        <div id="prop-shape-options" class="prop-context-group" style="display: none;">
          <span class="h-sep" role="separator" aria-orientation="vertical"></span>
          <label class="checkbox-label" data-kit-tooltip="Fill closed shape with foreground color">
            <input type="checkbox" id="prop-shape-fill" aria-label="Fill shape" />
            <span>Fill</span>
          </label>
        </div>

        <div id="prop-selection-options" class="prop-context-group prop-selection-group" style="display: none;" role="group" aria-label="Selection actions">
          <button type="button" id="prop-sel-cut" class="btn btn-xs btn-outline prop-action-btn" aria-label="Cut selection" data-kit-tooltip="Cut selection" data-kit-tooltip-kbd="⌘X" data-kit-tooltip-placement="bottom">${ICONS.scissors}<span>Cut</span></button>
          <button type="button" id="prop-sel-copy" class="btn btn-xs btn-outline prop-action-btn" aria-label="Copy selection" data-kit-tooltip="Copy selection" data-kit-tooltip-kbd="⌘C" data-kit-tooltip-placement="bottom">${ICONS.copy}<span>Copy</span></button>
          <button type="button" id="prop-sel-paste" class="btn btn-xs btn-outline prop-action-btn" aria-label="Paste selection" data-kit-tooltip="Paste" data-kit-tooltip-kbd="⌘V" data-kit-tooltip-placement="bottom">${ICONS.clipboard}<span>Paste</span></button>
          <button type="button" id="prop-sel-delete" class="btn btn-xs btn-outline prop-action-btn" aria-label="Clear selection" data-kit-tooltip="Clear selection" data-kit-tooltip-kbd="⌫" data-kit-tooltip-placement="bottom">${ICONS.trash}<span>Clear</span></button>
          <button type="button" id="prop-sel-deselect" class="icon-btn" aria-label="Deselect" data-kit-tooltip="Deselect" data-kit-tooltip-kbd="Esc" data-kit-tooltip-placement="bottom">${ICONS.close}</button>
        </div>

        <div id="prop-drag-options" class="prop-context-group" style="display: none;">
          <button type="button" id="prop-drag-recenter" class="btn btn-xs btn-outline prop-action-btn" aria-label="Fit view" data-kit-tooltip="Fit canvas to viewport" data-kit-tooltip-kbd="⌘9" data-kit-tooltip-placement="bottom">
            ${ICONS.fitView}
            <span>Fit View</span>
          </button>
        </div>
    `;

    const rightWrap = document.createElement('div');
    rightWrap.className = 'zone-strip-right';
    rightWrap.innerHTML = `
      <button
        type="button"
        id="ai-refine-toggle-btn"
        class="icon-btn"
        aria-pressed="false"
        aria-controls="ai-refine-bar"
        aria-label="Gemini Refine (R)"
        data-kit-tooltip="Gemini Refine"
        data-kit-tooltip-kbd="R"
        data-kit-tooltip-placement="bottom"
      >${ICONS.aiWand}</button>
    `;

    this.container.appendChild(this.responsiveToolbar.element);
    this.container.appendChild(rightWrap);

    this.sizeLabel = this.container.querySelector('#prop-size-label');
    this.sizeSlider = this.container.querySelector('#prop-brush-size');
    this.sizeValueLabel = this.container.querySelector('#prop-brush-size-val');
    this.opacitySlider = this.container.querySelector('#prop-brush-opacity');
    this.opacityValueLabel = this.container.querySelector('#prop-brush-opacity-val');
    this.strokeControlsGroup = this.container.querySelector('#prop-stroke-controls');
    this.shapeOptionsContainer = this.container.querySelector('#prop-shape-options');
    this.selectionOptionsContainer = this.container.querySelector('#prop-selection-options');
    this.dragOptionsContainer = this.container.querySelector('#prop-drag-options');
    this.aiRefineToggleBtn = this.container.querySelector('#ai-refine-toggle-btn');

    if (this.sizeSlider) this.sizeSlider.value = String(this.engine.brushSize);
    if (this.sizeValueLabel) this.sizeValueLabel.textContent = `${this.engine.brushSize}px`;
    const opacityPct = Math.round(this.engine.brushOpacity * 100);
    if (this.opacitySlider) this.opacitySlider.value = String(opacityPct);
    if (this.opacityValueLabel) this.opacityValueLabel.textContent = `${opacityPct}%`;
  }

  private bindEvents(): void {
    this.sizeSlider?.addEventListener('input', () => {
      const val = parseInt(this.sizeSlider!.value, 10);
      if (this.engine.activeTool instanceof BucketTool) {
        this.engine.activeTool.tolerance = val;
        if (this.sizeValueLabel) this.sizeValueLabel.textContent = `±${val}`;
      } else if (this.engine.activeTool instanceof TextTool) {
        this.engine.activeTool.fontSize = val;
        if (this.sizeValueLabel) this.sizeValueLabel.textContent = `${val}px`;
      } else if (this.engine.activeTool instanceof EraserTool) {
        this.engine.activeTool.size = val;
        if (this.sizeValueLabel) this.sizeValueLabel.textContent = `${val}px`;
        this.engine.renderOverlay();
      } else {
        this.engine.brushSize = val;
        if (this.sizeValueLabel) this.sizeValueLabel.textContent = `${val}px`;
      }
    });

    this.opacitySlider?.addEventListener('input', () => {
      const val = parseInt(this.opacitySlider!.value, 10);
      this.engine.brushOpacity = val / 100;
      if (this.opacityValueLabel) this.opacityValueLabel.textContent = `${val}%`;
    });

    this.container.querySelectorAll<HTMLButtonElement>('.palette-dot').forEach((dot) => {
      dot.addEventListener('click', () => {
        const color = dot.getAttribute('data-color');
        if (color) {
          this.engine.primaryColor = color;
          this.engine.notifyColorChange(color);
        }
      });
    });

    const shapeFillCheckbox = this.container.querySelector('#prop-shape-fill') as HTMLInputElement | null;
    shapeFillCheckbox?.addEventListener('change', () => {
      if (this.engine.activeTool instanceof ShapeTool) {
        this.engine.activeTool.fill = shapeFillCheckbox.checked;
      }
    });

    this.container.querySelector('#prop-sel-cut')?.addEventListener('click', () => {
      if (this.engine.activeTool instanceof SelectionTool) {
        this.engine.activeTool.cut(this.engine);
      }
    });
    this.container.querySelector('#prop-sel-copy')?.addEventListener('click', () => {
      if (this.engine.activeTool instanceof SelectionTool) {
        this.engine.activeTool.copy(this.engine);
      }
    });
    this.container.querySelector('#prop-sel-paste')?.addEventListener('click', () => {
      if (this.onPasteTrigger) {
        void this.onPasteTrigger();
      } else if (this.engine.activeTool instanceof SelectionTool) {
        this.engine.activeTool.paste(this.engine);
      }
    });
    this.container.querySelector('#prop-sel-delete')?.addEventListener('click', () => {
      if (this.engine.activeTool instanceof SelectionTool) {
        this.engine.activeTool.deleteSelection(this.engine);
      }
    });
    this.container.querySelector('#prop-sel-deselect')?.addEventListener('click', () => {
      if (this.engine.activeTool instanceof SelectionTool) {
        this.engine.activeTool.deselect(this.engine);
      }
    });

    this.container.querySelector('#prop-drag-recenter')?.addEventListener('click', () => {
      this.engine.fitToViewport();
    });

    this.aiRefineToggleBtn?.addEventListener('click', () => {
      if (this.onToggleAiRefine) {
        void Promise.resolve(this.onToggleAiRefine()).then((expanded) => {
          this.setAiRefineExpanded(Boolean(expanded));
        });
      }
    });

    this.engine.addToolChangeListener((tool) => {
      this.syncActiveTool(tool);
    });
  }

  public syncActiveTool(toolOrId: unknown): void {
    const tool =
      typeof toolOrId === 'string'
        ? this.engine.getActiveTool()
        : (toolOrId as typeof this.engine.activeTool) || this.engine.activeTool;
    if (!tool) return;

    const isShape = tool instanceof ShapeTool || tool.id === 'shape';
    const isClosedShape =
      isShape &&
      tool instanceof ShapeTool &&
      (tool.shapeType === 'rect' || tool.shapeType === 'circle');
    const isSelection = tool instanceof SelectionTool || tool.id === 'select';
    const isDrag = tool instanceof DragTool || tool.id === 'drag';
    const isBucket = tool instanceof BucketTool || tool.id === 'bucket';
    const isText = tool instanceof TextTool || tool.id === 'text';
    const isEraser = tool instanceof EraserTool || tool.id === 'eraser';

    if (this.sizeLabel && this.sizeSlider && this.sizeValueLabel) {
      if (isBucket && tool instanceof BucketTool) {
        this.sizeLabel.textContent = 'Tol';
        this.sizeSlider.setAttribute('aria-label', 'Color proximity threshold');
        this.sizeSlider.min = '0';
        this.sizeSlider.max = '100';
        this.sizeSlider.value = String(tool.tolerance);
        this.sizeValueLabel.textContent = `±${tool.tolerance}`;
      } else if (isText && tool instanceof TextTool) {
        this.sizeLabel.textContent = 'Font';
        this.sizeSlider.setAttribute('aria-label', 'Text font size');
        this.sizeSlider.min = '8';
        this.sizeSlider.max = '120';
        this.sizeSlider.value = String(tool.fontSize);
        this.sizeValueLabel.textContent = `${tool.fontSize}px`;
      } else if (isEraser && tool instanceof EraserTool) {
        this.sizeLabel.textContent = 'Size';
        this.sizeSlider.setAttribute('aria-label', 'Eraser size');
        this.sizeSlider.min = '1';
        this.sizeSlider.max = '100';
        this.sizeSlider.value = String(tool.size);
        this.sizeValueLabel.textContent = `${tool.size}px`;
      } else {
        this.sizeLabel.textContent = 'Size';
        this.sizeSlider.setAttribute('aria-label', 'Tool size');
        this.sizeSlider.min = '1';
        this.sizeSlider.max = '100';
        this.sizeSlider.value = String(this.engine.brushSize);
        this.sizeValueLabel.textContent = `${this.engine.brushSize}px`;
      }
    }

    if (this.opacitySlider && this.opacityValueLabel) {
      const pct = Math.round(this.engine.brushOpacity * 100);
      this.opacitySlider.value = String(pct);
      this.opacityValueLabel.textContent = `${pct}%`;
    }

    if (this.strokeControlsGroup) {
      this.strokeControlsGroup.style.display = isSelection || isDrag ? 'none' : 'inline-flex';
    }

    if (this.shapeOptionsContainer) {
      this.shapeOptionsContainer.style.display = isClosedShape ? 'inline-flex' : 'none';
      if (isClosedShape && tool instanceof ShapeTool) {
        const shapeFill = this.container.querySelector('#prop-shape-fill') as HTMLInputElement | null;
        if (shapeFill) shapeFill.checked = tool.fill;
      }
    }

    if (this.selectionOptionsContainer) {
      this.selectionOptionsContainer.style.display = isSelection ? 'inline-flex' : 'none';
    }

    if (this.dragOptionsContainer) {
      this.dragOptionsContainer.style.display = isDrag ? 'inline-flex' : 'none';
    }
  }

  public destroy(): void {
    this.unsubscribeLayout?.();
    this.unsubscribeLayout = null;
    this.responsiveToolbar?.destroy();
    this.responsiveToolbar = null;
  }
}
