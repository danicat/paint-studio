<img src="assets/logo.svg" alt="Paint Studio logo" width="56" height="56" />

# Paint Studio (`paint-studio`)

Paint Studio is exclusively an Antigravity side-pane (`aux_pane`) MCP App for multi-layer drawing, PSD editing, and Gemini image edits.

## Install and quickstart

Paint Studio ships with a prebuilt single-file UI (`dist/index.html`) and bundled MCP server (`dist/server.mjs`). You do not need `npm install` or a build step to run the plugin.

### Install with Antigravity CLI

```bash
agy plugin install https://github.com/danicat/paint-studio
```

### Install manually

Clone the repository into your global or workspace plugins folder:

```bash
git clone https://github.com/danicat/paint-studio.git ~/.gemini/config/plugins/paint-studio
```

For project-only use, place the folder at `.agents/plugins/paint-studio` in your repository root.

### Launch in a conversation

1. Open **Customizations** in the left sidebar (or run `/plugin` in chat) and make sure **Paint Studio** is enabled.
2. Click **+** in the side pane and choose **Paint Studio**, or ask **Host AI** to open it with `open_paint_studio` (passing `workspace` and an optional `target` file path). When opened unbound, Paint Studio opens directly into a blank canvas and you can click **Bind to Workspace** anytime to bind it to your conversation's active repository or Git worktree.
3. App AI is configured lazily: click **Gemini Refine** (`R`) or open **Settings (`⌘,`) -> App AI Authentication -> Configure App AI** to connect Google Cloud ADC or a Gemini API key.
4. Draw on the canvas, then click **Attach** (`⇧⌘↵`) or **Send** (`⌘↵`) in the bottom **Agent Dock** to share the flattened PNG, marquee selection, or selected layers with **Host AI**.

Paint Studio ships with zero bundled skills and no `/paint-studio` slash launcher. The `open_paint_studio` tool lives directly on the MCP server.

---

## Workspace layout

Paint Studio uses a four-zone layout built to fit narrow side panes (`380px` to `500px`) without horizontal clipping:

1. **Top bar**: Pastel app logo, active filename, and icon buttons for Undo, Redo, Canvas (`⌘N`), Open (`⌘O`), Layers, Save (`⌘S`), Fullscreen (when supported by the host), and Settings (`⌘,`).
2. **Tool strip**: Responsive tool size, opacity, quick color swatches (wrapping or horizontally scrollable via Settings), contextual selection actions, and a toggle (`R`) for the collapsible **Gemini Refine** (**App AI**) strip with style presets, **Strict / Balanced / Creative** faithfulness, **Cancel**, and inline **Accept / Reject** preview.
3. **Canvas stage**: Left vertical tool palette with custom SVG icons and tooltips, plus a full-height canvas. Inline drawers handle **Canvas** (resize, new blank canvas, flatten, clear layer), **Layers** (with inline rename), **Open File**, and **Save** inside the bound workspace (or `$HOME` when unbound).
4. **Agent Dock**: Bottom bar dedicated to **Host AI**. It shows a live `Canvas` PNG thumbnail chip, a `Layers` picker chip, an optional `Selection` chip when a marquee is active, and a note box. Click **Attach** (`⇧⌘↵`) to queue passive reference context for your next message with a **Clear** banner, or **Send** (`⌘↵`) to send an actionable plain-text request right away without clearing attached items.

---

## Configuration and auth

Paint Studio keeps credentials outside the browser iframe and binds each tab to the active conversation's workspace:

| Area | Stored in | What it controls |
| :--- | :--- | :--- |
| **App AI Authentication** | `${PLUGIN_DATA}/.env` (private owner-only file) | Gemini backend (`Enterprise / ADC` or `API Key`), GCP project, location, and optional `MODEL` override. Managed through **Configure App AI** or the `setup auth` CLI. |
| **Workspace binding** | Active conversation (`open_paint_studio`) | Scopes file browsing and saving strictly to the bound repository or linked Git worktree (`workspace` and optional `target`). Closing the side pane opens a clean blank canvas next time. |
| **General Settings** | `${PLUGIN_DATA}/settings.json` | Theme (`System`, `Light`, `Dark`), toolbar layout, default new canvas size, App AI model (`refineModel`), brush size, opacity, foreground and background colors, and recent files. |

### Bind to Workspace handshake

Paint Studio opens directly onto a ready-to-draw `800×600` white canvas so drawing, `$HOME` open/save via the local MCP server, Gemini Refine (**App AI**), and **Attach** / **Send** (**Host AI**) work immediately without binding a project workspace. When you want to save or open directly inside a repository, click the **Bind to Workspace** link button in the top bar to send a bind request to **Host AI** (`open_paint_studio` with `workspace` and `bind_token`).

### Gemini image refinement auth

Local refinement calls `gemini-nano-banana-3` by default using credentials from `${PLUGIN_DATA}/.env`. Set `refineModel` in Settings (`⌘,`) or `MODEL` in `.env` to override the model name.

* **Lazy on-demand setup:** Paint Studio opens the two-tab **Configure App AI** screen when you trigger **Gemini Refine** without credentials:
  * **Enterprise / ADC:** Enter your Google Cloud Project ID and Location (default `global`), click **Save**, run **Test** to verify access, then click **Continue**.
  * **API Key:** Copy the `${PLUGIN_DATA}/.env` path, add `GOOGLE_GENAI_USE_ENTERPRISE=false` and `GEMINI_API_KEY=<your-key>` locally (keys are never entered in the UI or chat), click **Refresh**, then click **Continue**.
* **Update anytime:** Open **Settings (`⌘,`) -> App AI Authentication -> Configure App AI**.

### Cross-platform CLI (`setup auth`)

Configure or check `${PLUGIN_DATA}/.env` from any terminal with `node dist/server.mjs setup auth` (or `paint-studio setup auth` when installed as a bin):

```bash
# Print the resolved ${PLUGIN_DATA}/.env path
node dist/server.mjs setup auth --path

# Check status without printing secrets (exits 0 when configured, 1 otherwise)
node dist/server.mjs setup auth --check

# Create a private .env template if missing
node dist/server.mjs setup auth --init

# Configure Google Cloud ADC (Enterprise)
node dist/server.mjs setup auth --enterprise your-gcp-project-id --location global
```

To use a Gemini API key, edit `${PLUGIN_DATA}/.env` directly using the path and 2-line snippet shown in **Configure App AI -> API Key**.

---

## Shortcuts and presets

### Keyboard shortcuts

| Key | Action |
| :--- | :--- |
| `V` | Marquee select, move, cut, copy, or paste |
| `B` / `P` / `E` | Brush / Pixel pencil / Eraser |
| `U` / `O` / `L` / `A` | Rectangle / Ellipse / Line / Arrow |
| `T` / `G` / `I` | Text / Paint bucket / Eyedropper |
| `H` / `Space` | Pan canvas (scroll to zoom) |
| `R` | Toggle Gemini Refine strip |
| `X` | Swap foreground and background colors |
| `[` / `]` | Decrease / increase active tool size |
| `⌘Z` / `⇧⌘Z` | Undo / Redo (`Ctrl+Z` / `Ctrl+Y` also work) |
| `⌘V` / `Ctrl+V` | Paste onto active layer (or drag and drop onto canvas) |
| `⇧⌘V` / `Ctrl+Shift+V` | Paste image or selection as a new layer |
| `⌘N` / `⌘O` | Canvas / Open file |
| `⌘S` / `⇧⌘E` | Save PSD / Export image |
| `⌘,` | Open Settings |
| `⌘↵` / `⇧⌘↵` | Send to agent / Attach to next turn (in Agent Dock) |
| `⌘0` / `⌘9` | Zoom 100% / Fit canvas to viewport |
| `⌫` | Clear active selection or layer |

### Gemini Refine presets (App AI)

Open the refine strip in Zone 2 (`R`), pick a preset or type a custom instruction, and click **Refine** (`Enter`). The refined image arrives as a new layer so your original drawing stays intact.

| Preset (`preset`) | Output style |
| :--- | :--- |
| **Polish Image** (`polish`) | Turns rough sketches into polished drawings without adding external elements |
| **Watercolor** (`watercolor`) | Expressive watercolor illustration without adding backgrounds or extra elements |
| **2D Anime** (`2d-anime`) | Cel-shaded 2D anime linework and shading without adding backgrounds or extra elements |

---

## Development and testing

Only contributors changing TypeScript (`src/`) or MCP server code (`server/`) need local dev dependencies:

```bash
npm install
npm run typecheck
npm run build
npm test
npm run test:hermetic
npm run plugin:refresh
agy plugin validate --strict .
```

`npm run build` bundles the single-file UI (`dist/index.html`) and standalone Node MCP server (`dist/server.mjs`). `npm run test:hermetic` runs the full unit/server suite under an empty isolated `$HOME` and hostile ambient environment variables, verifying zero writes to `$HOME`. `npm run plugin:refresh` validates a symlinked plugin install in place without touching workspace `node_modules/`, or syncs allowlisted runtime files into an independent directory copy with SHA-256 parity checks. For fast UI iteration, set `PAINT_STUDIO_APP_HTML=/path/to/dist/index.html`. After rebuilding `dist/server.mjs`, restart `paint-studio_paint-studio` in **MCP Servers** settings or via `RefreshMcpServers`.

---

## Project structure

```text
paint-studio/
├── plugin.json             # Plugin manifest, version, and logo path
├── mcp_config.json         # Stdio MCP server config (${PLUGIN_ROOT}, ${PLUGIN_DATA})
├── rules/AGENTS.md         # Standing workspace-binding and credential rules
├── assets/logo.svg         # Pastel palette plugin icon
├── dist/
│   ├── index.html          # Single-file MCP App UI bundle (ui://paint-studio/app.html)
│   └── server.mjs          # Bundled MCP server, loopback server, and setup auth CLI
├── server/
│   ├── index.mjs           # MCP tools, ui:// & paint-studio://staged/{id} resources
│   ├── cli/setup-auth.mjs  # Cross-platform setup auth CLI subcommand
│   ├── lib/                # Dotenv, bind store, logger, loopback transfer & storage
│   └── services/gemini.mjs # Gemini / Enterprise refine service and .env auth probe
├── src/                    # Canvas engine, PSD parser, ext-apps bridge, 4-zone UI
└── tests/                  # Node test suites (tools, PSD, Gemini, Agent Dock, MCP server)
```

## License

Licensed under the Apache License, Version 2.0. See [LICENSE](LICENSE) for details.

This is not an officially supported Google product.

---

<p align="center">
  <a href="https://github.com/danicat/godoctor">← GoDoctor</a>
  &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="https://danicat.dev">=^.^= Cat-Verse Plugins</a>
  &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="https://github.com/danicat/purrcast">Purrcast →</a>
</p>
