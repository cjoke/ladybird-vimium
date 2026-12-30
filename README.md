# ladybird-vimium

A lightweight, Vimium-style WebExtension built for the [Ladybird](https://ladybird.org) browser using standard WebExtension APIs (Manifest V3) — no changes to Ladybird required.

## Installation

### Option 1: Install signed `.xpi` from GitHub Releases (recommended)
1. Download the latest `ladybird-vimium-<version>.xpi` from the [GitHub Releases](https://github.com/cjoke/ladybird-vimium/releases) page.
2. In Ladybird, open `about:extensions`, click **Install or update from file…**, and select the downloaded `.xpi`.

### Option 2: Load unpacked (for development)
Close any running Ladybird window, then launch with `--load-extension`:

```bash
ladybird --load-extension ~/dev/ladybird-vimium
```

### Option 3: Package and install unsigned locally
1. Build a `.zip` package:
   ```bash
   ./pack.sh
   ```
   This creates `dist/ladybird-vimium-<version>.zip`.
2. In Ladybird, open `about:settings` → **Advanced** and enable unsigned extensions.
3. Open `about:extensions`, click **Install or update from file…**, and select the generated `.zip`.

## Keybindings

Numeric counts are supported on repeating commands (e.g. `5j`, `2J`, `3gt`, `2gu`, `3n`).

### Scrolling & Page Navigation
| Key | Action |
|---|---|
| `j` / `k` / `h` / `l` | Scroll down / up / left / right |
| `d` / `u` | Scroll half-page down / up |
| `gg` / `G` | Scroll to top / bottom |
| `H` / `L` | History back / forward |
| `r` / `R` | Reload / hard reload (bypass cache) |
| `yy` | Copy current URL to clipboard |
| `p` / `P` | Open clipboard URL or search query in current / new tab |
| `gu` / `gU` | Go up one URL path segment / go to site root |
| `gi` | Focus first visible text input |

### Link Hints
| Key | Action |
|---|---|
| `f` | Show link hints and click/open in current tab |
| `F` | Show link hints and open URL in a new background tab |
| `yf` | Show link hints and copy link URL to clipboard |

### Vomnibar, Active URL, Bookmarks, Marks & Find
| Key | Action |
|---|---|
| `o` / `O` | Open Vomnibar (URL, search, open tabs, bookmarks, history) in current / new tab |
| `ge` / `gE` | Edit active URL in Vomnibar and open in current / new tab |
| `T` | Search and switch open tabs |
| `b` / `B` | Search and open bookmarks in current / new tab (`Ctrl+d` deletes extension-saved items) |
| `gb` | Bookmark current page (editable title) |
| `m<a-z>` / `` `<a-z> `` | Set / jump to local page scroll mark |
| `m<A-Z>` / `` `<A-Z> `` | Set / jump to global URL mark (`storage.local`) |
| `/` | Open in-page find bar (`Enter` commits, `Esc` clears) |
| `n` / `N` | Jump to next / previous search match |

*(Note: Ladybird's `bookmarks` WebExtension API is currently read-only, so bookmarks created with `gb` are stored in `storage.local` and merged alongside Ladybird's native bookmarks in `b`/`B`. If Ladybird adds `bookmarks.create()` later, `gb` uses it automatically.)*

### Tab & Session Control
| Key | Action |
|---|---|
| `J` / `gT` | Previous tab (wrapping) |
| `K` / `gt` | Next tab (or `Ngt` to jump to tab `N`) |
| `g0` / `g$` | First / last tab |
| `^` | Toggle to previously active tab |
| `t` | Open new tab |
| `yt` | Duplicate current tab |
| `x` | Close current tab (skips pinned tabs) |
| `X` | Restore last closed tab (`sessions.restore`) |
| `<<` / `>>` | Move current tab left / right |
| `Alt+p` | Pin / unpin current tab |
| `Alt+m` | Mute / unmute current tab |

### Modes, Help & Options
| Key | Action |
|---|---|
| `i` | Enter manual Insert mode (passes all keys to page) |
| `Esc` | Exit Insert / Hint / Vomnibar / Find / Help mode, or blur focused input |
| `?` / `g?` | Toggle shortcut cheat sheet |
| `g,` | Open Options page |

## Configuration

Open the Options page via `g,`, the **Options** button in the `?` overlay, or `about:extensions`.

- **Custom Key Mappings:** One rule per line:
  ```text
  # Remap scrolling
  map w scrollUp
  map s scrollDown

  # Alias a sequence to an existing default binding
  map ,f f

  # Disable a binding
  unmap x
  ```
- **Per-Site Exclusions:** Match URLs with wildcards (`*://mail.google.com/*`) or regex (`/^https:\/\/docs\./`). Leave **Pass keys** empty to disable the extension completely on matching pages, or specify individual keys (e.g. `jk/`) to pass only those keys through to the site.

## Support

If you find `ladybird-vimium` useful, you can support development with a coffee:

[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-FFDD00?style=flat&logo=buy-me-a-coffee&logoColor=black)](https://buymeacoffee.com/allanolsen)
[![Buy me a coffee (PayPal)](https://img.shields.io/badge/Buy%20me%20a%20coffee-PayPal-00457C?style=flat&logo=paypal&logoColor=white)](https://paypal.me/allanolsen)

## License

[MIT](LICENSE) © 2026 Allan Olsen (cjoke)
