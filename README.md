# FullPage Reader — Chrome Extension

A lightweight Manifest V3 Chrome Extension (compatible with Chromium browsers like Brave, Edge, and Arc) that turns any article into a clean, **full-page** reader view while:
- **Preserving the website's typography** (font family, font size, line height, heading fonts/sizes, link color, alignment, drop caps, and light/dark palette — including custom `@font-face` web fonts loaded by the site)
- **Expanding the layout to fill the page** (defaulting to a printable 8.5" Letter layout with a `Full Window` toggle and `Print` button in the floating toolbar)
- **Keeping the article header and every content image** (hero photos, captions, photo credits, kickers, subtitles, bylines, dates, decorative SVG dividers, and CSS-drawn rules, while recovering lazy-loaded `data-src` / `<noscript>` images and filtering out tracking pixels)
- **Removing ads & clutter** (ad slots, sponsor blocks, ad iframes, sidebars, newsletter/subscribe prompts, share bars, “read on” download widgets, and next/previous related-post pagination)

---

## Project Structure

- `manifest.json` — Manifest V3 config (toolbar button + `Option+Shift+R` / `Alt+Shift+R` shortcut)
- `background.js` — Service worker that injects and toggles the reader view on the active tab
- `reader.js` — Article detector, computed-style extractor, ad/clutter cleaner, image preserver, and Shadow DOM full-page overlay
- `icons/` — Extension icons (`16`, `32`, `48`, `96`, `128`, `256`, `512` px)
- `test/sample-article.html` — Standalone test article you can open directly in Chrome

---

## Install in Google Chrome (No Build Required)

1. Clone this repository:
   ```bash
   git clone https://github.com/rylgyl/fullpage-reader.git
   ```
2. Open Chrome and go to `chrome://extensions`.
3. Turn on **Developer mode** (toggle in the top-right corner).
4. Click **Load unpacked** and select the cloned `fullpage-reader` folder.
5. *(Optional)* Click the puzzle-piece icon in Chrome's toolbar and **pin** **FullPage Reader** for one-click access.
6. *(Optional, for local `file://` pages)* In `chrome://extensions`, click **Details** on **FullPage Reader** and enable **Allow access to file URLs** if you want to test on local HTML files like `test/sample-article.html`.

### Usage

- Click the **FullPage Reader** toolbar button (or press **Option+Shift+R** on macOS / **Alt+Shift+R** on Windows/Linux) on any article.
- To print only part of an article, highlight the text inside Reader View and click **Print Selection** in the floating toolbar.
- Customize the keyboard shortcut anytime at `chrome://extensions/shortcuts`.
- Click the icon again or press **Esc** to return to the original page.

---

## Quick Test (Standalone Page)

Open `test/sample-article.html` directly in Chrome:

```bash
open -a "Google Chrome" test/sample-article.html
```

Click **Toggle FullPage Reader** in the top-right header (and press `Esc` or **Exit (Esc)** to restore the original page).
