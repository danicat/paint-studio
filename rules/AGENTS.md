# Paint Studio Agent Rules

This workspace uses the **Paint Studio** plugin (`paint-studio`), a side-pane (`aux_pane`) MCP App and headless-first multi-layer canvas server for drawing, PSD editing, and App AI image refinement (Gemini Refine) in Antigravity.

## 1. Workspace Binding & `open_paint_studio`

- **Always pass canonical arguments to `open_paint_studio`**: Whenever opening Paint Studio or replying to a `[Paint Studio · Connect Workspace]` message from the side pane, call `open_paint_studio` with this conversation's exact active workspace or linked Git worktree path (`workspace: "<active workspace path>"`), optional `target` file path, and any `bind_token` included in the message so an already-open tab binds in place. Never guess another repository path.
- **Explicit rejection (`bind_error`)**: If the user clicks **Bind to Workspace** when no active workspace is attached to this conversation, immediately call `open_paint_studio` with the received `bind_token` and `bind_error: "No active workspace is attached to this conversation. Open a project folder or continue in unbound mode."` so the side pane unlocks right away with an inline notice instead of waiting for timeout.
- **Idempotent open with unsaved-draft guard**: Re-calling `open_paint_studio` refreshes/binds the side pane without clobbering unsaved edits on the canonical server document.

## 2. Headless-First & Live Co-Editing Tool Surface (19 Model-Visible Tools)

The Paint Studio MCP server owns a per-workspace canonical multi-layer document store (PSD + layer pixels + undo/redo history, isolated per workspace/worktree or `"unbound"` when omitted). Pass the active `workspace` path on canvas tools when bound so concurrent chats and linked Git worktrees stay isolated. All canvas tools work headlessly even when the side pane is closed, and broadcast live updates immediately when the side pane is open (human edits in the side pane also sync back to the server document):

- **Lifecycle & Inspect**: `open_paint_studio`, `get_canvas` (includes secret-free App AI readiness, `unsavedDraft`, and active UI defaults), `sample_pixels` (read-only composite or single-layer point + region sampling returning `#RRGGBB`, RGBA, alpha, non-transparent bounding box, and dominant/average hex), `export_image` (returns a staged `filePath` and `paint-studio://staged/...` URI so you can visually inspect your work with `read_file`).
- **Document**: `create_canvas`, `resize_canvas`, `save_document` (confined to bound workspace, or `$HOME` when unbound; clears dirty state and unsaved draft), `manage_document` (`open` incl. `.gif`, live `rename`, `list_files`, `restore_draft`, `discard_draft`).
- **Layers**: `add_layer` (supports `(x, y)` placement and `fit`: `crop`, `center`, `contain`, `cover`, `expand_canvas`), `update_layer` (supports `active: true` to switch `activeLayerId` and highlight in the Layer Panel), `delete_layer`, `compose_layers` (`duplicate`, `merge`, `flatten`, `clear`, `transform`).
- **Drawing & Regions**: `draw_svg` (sanitized SVG rasterized onto a target or new layer), `draw_shapes` (`rect`, `ellipse`, `line`, `arrow`, `text`, `brush`, `pencil`, `erase_stroke`, and opacity-aware `fill` batched as one atomic undo step), `edit_region` (`erase`, `copy_to_layer`, `cut_to_layer`, `move`).
- **AI & History**: `refine_layer` (`preset`: `polish`, `watercolor`, or `2d-anime`; `faithfulness`: `strict`, `balanced`, or `creative`; always writes to a new top layer using the configured App AI model, defaulting to `gemini-nano-banana-3`), `undo_redo` (`undo` / `redo`).
- **Non-Secret Settings**: `get_settings` (reads reconciled settings, secret-free App AI readiness, `unsavedDraft`, UI defaults, and supports `action: "test_model"`), `update_settings` (`theme`, `canvasPreset`, `toolbarLayout`, `refineModel` across `global` `${PLUGIN_DATA}/settings.json` and `workspace` `.paint-studio/settings.json` tiers, syncing live to open side panes).

## 3. Credentials & Fail-Fast Guardrails

- **Keep credentials out of chat**: Never ask the user to paste raw API keys or tokens into chat. `get_settings` and `update_settings` strictly manage non-secret preferences only. Direct App AI credential setup or changes to Paint Studio's **Configure App AI** screen (reachable via **Settings (`⌘,`)** or lazily when invoking Gemini Refine) or the `node dist/server.mjs setup auth` CLI.
- **Fail fast with zero fallbacks**: Never substitute mock images, invalid model fallbacks, or silent fallbacks when App AI authentication is missing, a model ID does not exist, or a file operation fails. Report the exact error and direct the user to **Configure App AI** or **Settings (`⌘,`)**.
