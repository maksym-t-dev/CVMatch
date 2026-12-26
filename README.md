<p align="center">
  <img src="public/icons/logo.svg" width="64" alt="CVMatch Logo" />
</p>

<h1 align="center">CVMatch</h1>

<p align="center">
  <strong>Real-time Chrome, Edge, Firefox &amp; Opera MV3 extension that compares job descriptions against your CV, highlights missing &amp; matched skills right on the page, and offers optional Bring-Your-Own-Key (BYOK) AI deep analysis.</strong>
</p>

<p align="center">
  100% Free &amp; Local-First &bull; Zero Backend Required &bull; Open Source (MIT License)
</p>

<p align="center">
  <a href="https://github.com/maksym-t-dev/CVMatch/actions/workflows/ci.yml"><img src="https://github.com/maksym-t-dev/CVMatch/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/Manifest-V3%20(Chrome%20%7C%20Edge%20%7C%20Firefox%20%7C%20Opera)-10b981.svg" alt="Chrome, Edge, Firefox & Opera MV3" />
</p>

---

## Features

- **100% Local Real-Time Skill Matching**
  - Uses a built-in skill taxonomy and alias normalizer (`React` / `React.js`, `PostgreSQL` / `Postgres`, `Node.js` / `Node`, etc.) to calculate a transparent match score with zero backend or telemetry.
- **LinkedIn Auto-Detection + Any-Site Scan**
  - Automatically analyzes job postings while browsing **LinkedIn Jobs**.
  - Works on any other tech &amp; design job board or career site (**Djinni, DOU, Indeed, Glassdoor, Wellfound, Dribbble/Behance Jobs, Greenhouse, Lever**, etc.) — just click **Scan This Page** in the Popup.
- **On-Page Keyword Highlights**
  - Highlights **matched CV skills** in emerald and **missing skill gaps** in rose/amber directly inside the job description (can be toggled on/off anytime).
- **Floating Shadow DOM Match HUD**
  - Draggable, collapsible widget rendered cleanly inside an isolated Shadow DOM container with match score ring, missing & matched skill pills, quick CV/agent switching, and theme sync.
- **Multi-CV Profile Library**
  - Save multiple tailored resumes (e.g., Frontend, Backend, ML/Data), upload PDFs (parsed completely client-side via `pdfjs-dist`), paste raw text, customize extracted or custom skills, and switch active CVs in 1 click from either Settings or Popup.
- **Optional BYOK AI Deep Analysis (Gemini &amp; OpenAI)**
  - Save multiple named AI agents (provider, model, API key) and switch in 1 click or stay in **Local Only** mode.
  - Built-in connection verification (`Test Connection`) validates your model and key before saving broken configs.
  - Returns nuanced AI fit assessment, strengths, critical vs. nice-to-have gaps, and tailored resume tips.
- **Adaptive Themes**
  - Defaults to your OS/browser **System** theme, with quick switching between **Dark**, **Light**, and **System**.

---

## Privacy &amp; Security

- **Strictly Local Storage**: Resumes, preferences, and optional API keys are stored solely in `chrome.storage.local` on your machine.
- **Key Isolation**: On Chromium MV3 browsers, `chrome.storage.local` is restricted to `TRUSTED_CONTEXTS`. Page content scripts never access `chrome.storage.local` or `storage.onChanged` directly — they receive only masked public settings and active-resume matching metadata via background-mediated public IPC, and the floating HUD renders inside a closed Shadow DOM. All AI calls are executed from the background service worker only when you explicitly trigger **Run AI Deep Analysis** or **Test Connection**. *(Firefox does not currently implement `storage.local.setAccessLevel()`, and local OS-profile storage remains unencrypted.)*
- **Optional Host Permissions**: Access to AI provider endpoints (`generativelanguage.googleapis.com`, `api.openai.com`) is declared in `optional_host_permissions` and only requested when configuring/running AI features.
- **Privacy Policy**: See [PRIVACY.md](PRIVACY.md) for the full breakdown of local storage, permissions, and optional BYOK AI data handling.

---

## Prerequisites

- **Node.js** `20+` (LTS recommended) and **npm**
- **Google Chrome**, **Microsoft Edge**, **Opera / Opera GX**, **Brave**, **Vivaldi**, **Arc**, or **Firefox 121+**

---

## Build from Source

```bash
# 1. Clone the repository
git clone https://github.com/maksym-t-dev/CVMatch.git
cd CVMatch

# 2. Install dependencies
npm ci

# 3. Build Chrome, Edge, Firefox & Opera bundles
npm run build
```

After building, four ready-to-load extension directories are generated:
- `dist/chrome` — Manifest V3 build for **Google Chrome / Brave / Vivaldi / Arc**
- `dist/edge` — Manifest V3 build for **Microsoft Edge**
- `dist/firefox` — Manifest V3 build for **Firefox (`121.0+`)**
- `dist/opera` — Manifest V3 build for **Opera / Opera GX**

---

## Install in Browser

Download the pre-built release archive for your browser (`cvmatch-chrome-v*.zip`, `cvmatch-edge-v*.zip`, `cvmatch-firefox-v*.zip`, or `cvmatch-opera-v*.zip`) from [GitHub Releases](https://github.com/maksym-t-dev/CVMatch/releases/latest) and **extract it**, or use the folders generated by `npm run build`.

### Google Chrome / Brave / Vivaldi / Arc
1. Open `chrome://extensions` (or `brave://extensions` / `vivaldi://extensions`).
2. Enable **Developer mode** in the top-right corner.
3. Click **Load unpacked**.
4. Select the extracted/generated `dist/chrome` folder.
5. Pin **CVMatch** to your browser toolbar for quick access.

### Microsoft Edge
1. Open `edge://extensions`.
2. Enable **Developer mode** in the left sidebar.
3. Click **Load unpacked**.
4. Select the extracted/generated `dist/edge` folder.

### Opera / Opera GX
1. Open `opera://extensions`.
2. Enable **Developer mode** in the top-right corner.
3. Click **Load unpacked**.
4. Select the extracted/generated `dist/opera` folder.

> **After code changes**: run `npm run build` and click the **Reload** icon on the CVMatch card in your browser's extensions page.

### Firefox (121+)
1. Extract `cvmatch-firefox-v*.zip` (or build `dist/firefox`).
2. Open `about:debugging#/runtime/this-firefox` *(do not use `about:addons` for unsigned builds — Release Firefox blocks unsigned files there)*.
3. Click **Load Temporary Add-on...** and select `manifest.json` inside the extracted folder.

*(Temporary add-ons in Release Firefox reset on browser restart. For permanent installation without Mozilla AMO signing, use Firefox Developer Edition / Nightly with `xpinstall.signatures.required = false`, or sign for free on Mozilla Add-ons).*

---

## Quick Start &amp; Testing

1. Open the extension **Popup** and click **Upload PDF or Paste CV in Options** (or right-click the extension icon → **Options**).
2. Upload your PDF resume (or try one of the included sample resumes in `sample-cv/`: `Alex_Mercer_CV.pdf` or `Maya_Lin_ML_Data_CV.pdf`).
3. Review the extracted skills, add any custom skills if needed, and click **Save Resume**.
4. *(Optional)* Switch to the **Optional BYOK AI** tab to add a Google Gemini or OpenAI agent and verify it with **Test Connection**.
5. Open a job posting: **LinkedIn Jobs** is analyzed automatically; on any other job board or career page, open the Popup and click **Scan This Page**.

---

## Available Scripts

| Command | Description |
| :--- | :--- |
| `npm run build` | Build production extension bundles to `dist/chrome`, `dist/edge`, `dist/firefox` &amp; `dist/opera` |
| `npm run package` | Validate and package release ZIP archives in `dist/` for Chrome, Edge, Firefox &amp; Opera |
| `npm run build:icons` | Regenerate `public/icons/icon-{16,32,48,128}.png` from `scripts/generate-icons.mjs` |
| `npm run typecheck` | Run TypeScript strict type-checking (`tsc --noEmit`) |
| `npm test` | Run the Vitest unit &amp; JSDOM test suite once |
| `npm run test:watch` | Run Vitest in watch mode |
| `npm run verify` | Run `typecheck`, `test`, and `build` sequentially |

---

## Project Structure

```text
CVMatch/
├── .github/workflows/     # GitHub Actions CI & release pipelines
├── public/icons/          # Brand SVG logo & generated PNG extension icons
├── sample-cv/             # Sample PDF & TXT resumes for quick local testing
├── scripts/
│   ├── build.mjs          # Multi-target Vite build (Popup, Options, Content, Background, Chrome/Edge/Firefox/Opera manifests)
│   ├── generate-icons.mjs # Procedural anti-aliased PNG icon generator
│   └── package.mjs        # Bundle validator & reproducible ZIP packager
├── src/
│   ├── background/        # MV3 service worker (message routing, AI calls, tab state cache)
│   ├── content/           # LinkedIn DOM adapter, on-page highlighter & Shadow DOM overlay HUD
│   ├── core/              # Skill matching engine & technical skills taxonomy
│   ├── options/           # Full-page Settings UI (Resumes library, Highlighting & Theme, BYOK AI Agents)
│   ├── popup/             # Extension toolbar Popup UI
│   ├── services/          # Client-side PDF.js parser & Gemini/OpenAI HTTP clients
│   ├── shared/            # Storage helpers, message contracts, permissions, theme & BrandLogo component
│   └── styles/            # Tailwind CSS v4 base configuration
├── LICENSE
├── PRIVACY.md
├── options.html
├── popup.html
├── tsconfig.json
├── vitest.config.ts
└── package.json
```

---

## Contact

Have questions, feedback, or bug reports?
- Email: [tropnikovmaksym08@gmail.com](mailto:tropnikovmaksym08@gmail.com)
- GitHub Issues: [github.com/maksym-t-dev/CVMatch/issues](https://github.com/maksym-t-dev/CVMatch/issues)

---

## License

Released under the [MIT License](LICENSE). Production extension builds (`dist/chrome`, `dist/edge`, `dist/firefox`, and `dist/opera`) automatically bundle `LICENSE` and `THIRD_PARTY_LICENSES.txt` for runtime dependencies.
