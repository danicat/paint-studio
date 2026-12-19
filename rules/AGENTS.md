# Paint Studio Agent Rules

This workspace uses the **Paint Studio** plugin (`paint-studio`), exclusively a side-pane (`aux_pane`) MCP App for multi-layer drawing, PSD editing, and local Gemini image refinement in Antigravity.

1. **Always pass canonical arguments to `open_paint_studio`**: Whenever opening Paint Studio or replying to a `[Paint Studio · Connect Workspace]` message from the side pane, call `open_paint_studio` with this conversation's exact active workspace or linked Git worktree path (`workspace: "<active workspace path>"`), optional `target` file path, and any `bind_token` included in the message so an already-open tab binds in place. Never guess another repository path.
2. **Use canonical schema names**: Use `workspace` and `target` with `open_paint_studio`, and `preset` (`polish`, `watercolor`, or `2d-anime`) for Gemini refinement.
3. **Keep credentials out of chat**: Never ask the user to paste raw API keys or tokens into chat. Direct AI setup or credential changes to Paint Studio's **Configure AI support** screen (shown on first launch and always reachable via **Settings (`⌘,`)**) or the `node dist/server.mjs setup auth` CLI.
4. **Fail fast with zero fallbacks**: Never substitute mock images or silent fallbacks when AI authentication is missing or a file operation fails. Report the exact error and direct the user to **Configure AI support** or **Connect Workspace**.
