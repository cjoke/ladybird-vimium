# ladybird-vimium — TODO & Roadmap

A lightweight, Vimium-style WebExtension built for Ladybird (standard WebExtension APIs, no changes to Ladybird itself).

## Dev & Testing Workflow
- [x] Verify loading unpacked extension in Ladybird: `ladybird --load-extension ~/dev/ladybird-vimium`
- [x] Confirm Manifest version & background script behavior in Ladybird (MV3 with `background.scripts` loads cleanly with zero warnings)
- [ ] Add a small `pack.sh` / zip target for installing via `about:extensions`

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
- [ ] `/` — in-page find bar (`n` / `N` next/previous match, `Esc` to exit)
- [ ] `o` / `O` — Vomnibar-style launcher overlay (open URL / search / bookmarks / history in current or new tab)
- [ ] `ge` / `gE` — edit active URL in Vomnibar and open in current / new tab
- [ ] `T` — quick switcher over open tabs (`tabs.query`)
- [ ] Bookmarks (Vimium-style search, open, and create):
  - `b` / `B` — search & open bookmarks in current / new tab (`bookmarks.search` + `bookmarks.getRecent` + extension-local bookmarks)
  - Create / delete bookmarks: Ladybird's `bookmarks` API is currently read-only (`getTree`/`search`/`getRecent` only; no `bookmarks.create` yet), so store extension-created bookmarks & Vimium marks (`m<key>` / `` `<key> ``) in `storage.local` and merge them into `b`/`B`, with automatic fallback to `bookmarks.create()` once Ladybird adds write support (native `Ctrl+D` bookmarks already show up in `b`/`B`)
- [x] Minimal status/mode HUD in bottom-right corner (Insert mode badge, yanked URL toast, pending key sequence)

## Milestone 5 — Configuration & Polish
- [ ] Options page (`options.html` + `options.js`) backed by `storage.local`
- [ ] Configurable settings:
  - Scroll step size & smooth scroll toggle
  - Custom hint characters
  - Custom key remappings (`map`, `unmap`)
  - Per-site exclusion rules (e.g., disable or restrict keys on Gmail, Docs, web IDEs)
- [ ] Handle edge cases: iframes, Shadow DOM, SPAs (`pushState`), sites that call `stopPropagation()` on `keydown` (capture-phase listener)
- [ ] Add `README.md` with install instructions & keybind reference
