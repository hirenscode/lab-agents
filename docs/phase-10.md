# Phase 10 — Agent console

Build with `npm ci` and `npm run build`, then start with `npm start`. Open `http://127.0.0.1:8787/` and sign in with DSM or a provisioned local administrator. The Docker build includes the UI. For development, run the API on 8787 and start `npm run dev:ui` in a second terminal.

The console includes the agent table, editor, tools library, live log, Energy meters, approvals and restore, brains, personality files, and history. The live log defaults to key events and the final answer. Use its filter to see only run status, tools and approvals, model output, or all events. Streamed output appears as plain text in response blocks. The completed answer uses Markdown formatting. Pausing the log freezes its display while the run continues. File moves always require approval. Find the Duplicate Finder preset under **Agents → New agent** when a writable share is available.

React renders the console with the installed `@hirenscode/hexagon-ui` package. Lab Agents composes its views from Hexagon controls and uses app CSS for layout, the hierarchy diagram, and document content. React Markdown and remark-gfm render model replies as safe Markdown. The app passes its Geist and palette overrides to Hexagon's theme provider. React 18 matches the peer range of Hexagon's editor dependencies. The package manifest pins patched versions of Quill and sharp.

The lockfile pins the Hexagon 1.1.0 npm archive in `vendor/`. It was built from the upstream Hexagon commit `570e381b` with the package's Rollup build and `npm pack`. This makes local, CI, and Docker installs independent of GitHub Packages credentials. Update Hexagon by packing a new upstream release and updating the dependency and lockfile together. The Geist files are from [Vercel's Geist v1.9.2 release](https://github.com/vercel/geist-font/releases/tag/v1.9.2) under the [SIL Open Font License 1.1](../ui/public/assets/Geist-OFL.txt).

Run `npm test` for backend and console coverage. The browser check used a disposable local Docker instance, fake Ollama, and a temporary share. It covered local sign-in, brain registration, agent creation, tool attachment, live logs, kill, file approval and restore, Markdown editing, and light and dark layouts at desktop and phone widths.

Live DSM, Ollama, Synology shares and the hosted release remain pending.

Open **Agents → Hierarchy** to see who can contact whom through a Team selection or an Agent Message tool. Each agent appears once. Arrows point toward receivers, and a link with arrowheads at both ends shows communication in both directions. Open **Connection details** for route types and statuses. Muted arrows mark disabled recipients, and standalone agents appear below the teams. **Recent messages** draws the last 40 actual exchanges and links to both runs, including for routes that have since changed.

Each finished run page shows a code-computed outcome badge (**Completed**, **Answered**, **No action taken**, **Proposed**, **Partial**, or **Skipped**) alongside its run state, plus an **Effect receipts** card whenever proposals, approvals, or scheduled follow-ups were recorded.
