# ladybird-vimium — TODO & Roadmap

A lightweight, Vimium-style WebExtension built for Ladybird (standard WebExtension APIs, no changes to Ladybird itself).

## Dev & Testing Workflow
- [x] Verify loading unpacked extension in Ladybird: `ladybird --load-extension ~/dev/ladybird-vimium`
- [x] Confirm Manifest version & background script behavior in Ladybird (MV3 with `background.scripts` loads cleanly with zero warnings)
- [x] Add a small `pack.sh` / zip target for installing via `about:extensions`

## Milestone 1 — MVP (Core Navigation & Modes)
- [x] Create `manifest.json`, `content.js`, `background.js` (HUD styles isolated inside Shadow DOM)
- [x] Implement modal state machine: **Normal**, **Insert** (auto on `<input>`, `<textarea>`, `<select>`, `contentEditable`, Shadow DOM active element; manual via `i`), and **Esc** (blurs inputs / exits mode)
- [x] Multi-key sequence buffer with timeout (for `gg`, `gt`, `gT`, `yy`, etc.) & optional numeric count prefix (`5j`, `2gt`)
- [x] Smooth / configurable page scrolling:
  - `j` / `k` — scroll down / up
  - `h` / `l` — scroll left / right
  - `d` / `u` — half-page down / up
  - `gg` / `G` — top / bottom of page
  - Scroll the focused scrollable container if applicable, falling back to document root
- [x] History & page actions:
  - `H` / `L` — back / forward
  - `r` / `R` — reload / hard reload
  - `yy` — yank current URL to clipboard (with brief HUD toast)
  - `gu` / `gU` — go up one URL path segment / go to site root
  - `gi` — focus first text input on the page

## Milestone 2 — Link Hints (`f` / `F`)
- [x] Detect visible clickable elements (`a[href]`, `button`, `input`, `summary`, `[role="button"]`, `[role="link"]`, `[tabindex]`, click targets inside viewport, including open Shadow DOM)
- [x] Generate prefix-free home-row hint labels (`s a d f j k l e w c m p g h`)
- [x] Render non-intrusive overlay badges (isolated via Shadow DOM so page CSS never breaks them)
- [x] Support incremental filtering, `Backspace`, and `Esc` to cancel
- [x] Hint modes:
  - `f` — open/click in current tab
  - `F` — open link in new background tab
  - `yf` — yank link URL to clipboard

## Milestone 3 — Tab & Session Control (`background.js`)
- [x] Message bridge (`browser.runtime.sendMessage` / `onMessage`) between `content.js` and `background.js`
- [x] Tab commands via `tabs` & `sessions` APIs:
  - `J` / `gT` — previous tab (wrapping)
  - `K` / `gt` — next tab (wrapping)
  - `g0` / `g$` — first / last tab
  - `^` — toggle to previously active tab
  - `t` — open new tab
  - `x` — close current tab (respect pinned tabs)
  - `X` — restore last closed tab (`sessions.restore`)
  - `yt` — duplicate current tab
  - `<<` / `>>` — move current tab left / right
  - `p` / `P` — open clipboard URL in current / new tab
  - `Alt+p` — pin / unpin tab
  - `Alt+m` — mute / unmute tab

## Milestone 4 — Search, Omnibox, Bookmarks & Help HUD
- [x] `?` — toggle keyboard-shortcut cheat-sheet overlay
- [x] `/` — in-page find bar (`n` / `N` next/previous match, `Esc` to exit)
- [x] `o` / `O` — Vomnibar-style launcher overlay (open URL / search / bookmarks / history in current or new tab)
- [x] `ge` / `gE` — edit active URL in Vomnibar and open in current / new tab
- [x] `T` — quick switcher over open tabs (`tabs.query`)
- [x] Bookmarks (Vimium-style search, open, and create):
  - `b` / `B` — search & open bookmarks in current / new tab (`bookmarks.search` + `bookmarks.getRecent` + extension-local bookmarks; `Ctrl+d` deletes saved bookmarks)
  - `gb` — save/create bookmark for active page (editable title; tries native `bookmarks.create()` first, falls back to `storage.local` merged into `b`/`B`) + Vimium marks (`m<a-z>` / `` `<a-z> `` local scroll marks, `m<A-Z>` / `` `<A-Z> `` global URL marks)
- [x] Minimal status/mode HUD in bottom-right corner (Insert mode badge, yanked URL toast, pending key sequence)

## Milestone 5 — Configuration & Polish
- [x] Options page (`options.html` + `options.css` + `options.js`, opened via `g,`, `?` overlay, or `about:extensions`) backed by `storage.local` with live broadcast to open tabs
- [x] Configurable settings:
  - Scroll step size & smooth scroll toggle
  - Custom hint characters & default search engine URL
  - Custom key remappings (`map`, `unmap`, `unmapAll`, `<a-key>`)
  - Per-site exclusion rules (wildcards or `/regex/`, full disable or per-key passthrough)
  - Saved bookmarks & global marks manager + JSON export/import
- [x] Handle edge cases: iframes, Shadow DOM (`composedPath`), SPAs (`pushState` URL tracking), capture-phase `keydown`, cold-start settings retry
- [x] Add `README.md` with install instructions & keybind reference
