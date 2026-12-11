<p align="center">
  <img src="public/icons/logo.svg" width="64" alt="CVMatch Logo" />
</p>

<h1 align="center">CVMatch</h1>

<p align="center">
  <strong>Real-time Chrome &amp; Firefox MV3 extension that compares job descriptions against your CV, highlights missing &amp; matched skills right on the page, and offers optional Bring-Your-Own-Key (BYOK) AI deep analysis.</strong>
</p>

<p align="center">
  100% Local-First &bull; Zero Backend Required &bull; Open Source (MIT License)
</p>

---

## Features

- **100% Local Real-Time Skill Matching**
  - Uses a built-in skill taxonomy and alias normalizer (`React` / `React.js`, `PostgreSQL` / `Postgres`, `Node.js` / `Node`, etc.) to calculate a transparent match score with zero backend or telemetry.
- **LinkedIn Auto-Detection + Any-Site Scan**
  - Automatically analyzes job postings while browsing LinkedIn Jobs.
  - Supports manual 1-click scanning (`Scan This Page`) on any company career portal or job board.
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
- **Key Isolation**: Page content scripts never receive your AI API keys (`loadPublicSettings()` masks all secrets before crossing into untrusted page contexts). All AI calls are executed from the background service worker only when you explicitly trigger **Run AI Deep Analysis** or **Test Connection**.
- **Optional Host Permissions**: Access to AI provider endpoints (`generativelanguage.googleapis.com`, `api.openai.com`) is only requested when configuring/running AI features.

---

## Prerequisites

- **Node.js** `18+` (LTS recommended) and **npm**
- Chromium-based browser (Chrome, Edge, Brave, Arc) or **Firefox 121+**

---

## Build from Source

```bash
# 1. Clone the repository
git clone https://github.com/<your-username>/CVMatch.git
cd CVMatch

# 2. Install dependencies
npm install

# 3. Build Chrome & Firefox bundles
npm run build
```

After building, two ready-to-load extension directories are generated:
- `dist/chrome` — Manifest V3 build for Chrome / Edge / Brave / Arc
- `dist/firefox` — Manifest V3 build for Firefox (`121.0+`)

---

## Install in Browser (Developer Mode)

### Chrome / Edge / Brave / Arc
1. Open `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
2. Enable **Developer mode** in the top-right corner.
3. Click **Load unpacked**.
4. Select the generated `dist/chrome` folder.
5. Pin **CVMatch** to your browser toolbar for quick access.

> **After code changes**: run `npm run build` and click the **Reload** icon on the CVMatch card in `chrome://extensions`.

### Firefox (121+)
1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on...**.
3. Select `dist/firefox/manifest.json`.

---

## Quick Start &amp; Testing

1. Open the extension **Popup** and click **Upload PDF or Paste CV in Options** (or right-click the extension icon → **Options**).
2. Upload your PDF resume (or try one of the included sample resumes in `sample-cv/`: `Alex_Mercer_CV.pdf` or `Maya_Lin_ML_Data_CV.pdf`).
3. Review the extracted skills, add any custom skills if needed, and click **Save Resume**.
4. *(Optional)* Switch to the **Optional BYOK AI** tab to add a Google Gemini or OpenAI agent and verify it with **Test Connection**.
5. Visit any job posting on **LinkedIn Jobs** (auto-analyzed) or another job board and click **Scan This Page** in the Popup.

---

## Available Scripts

| Command | Description |
| :--- | :--- |
| `npm run build` | Build production extension bundles to `dist/chrome` &amp; `dist/firefox` |
| `npm run build:icons` | Regenerate `public/icons/icon-{16,32,48,128}.png` from `scripts/generate-icons.mjs` |
| `npm run typecheck` | Run TypeScript strict type-checking (`tsc --noEmit`) |
| `npm test` | Run the Vitest unit &amp; JSDOM test suite once |
| `npm run test:watch` | Run Vitest in watch mode |
| `npm run verify` | Run `typecheck`, `test`, and `build` sequentially |

---

## Project Structure

```text
CVMatch/
├── public/icons/          # Brand SVG logo & generated PNG extension icons
├── sample-cv/             # Sample PDF & TXT resumes for quick local testing
├── scripts/
│   ├── build.mjs          # Multi-target Vite build (Popup, Options, Content, Background, Chrome/Firefox manifests)
│   └── generate-icons.mjs # Procedural anti-aliased PNG icon generator
├── src/
│   ├── background/        # MV3 service worker (message routing, AI calls, tab state cache)
│   ├── content/           # LinkedIn DOM adapter, on-page highlighter & Shadow DOM overlay HUD
│   ├── core/              # Skill matching engine & technical skills taxonomy
│   ├── options/           # Full-page Settings UI (Resumes library, Highlighting & Theme, BYOK AI Agents)
│   ├── popup/             # Extension toolbar Popup UI
│   ├── services/          # Client-side PDF.js parser & Gemini/OpenAI HTTP clients
│   ├── shared/            # Storage helpers, message contracts, permissions, theme & BrandLogo component
│   └── styles/            # Tailwind CSS v4 base configuration
├── options.html
├── popup.html
├── tsconfig.json
├── vitest.config.ts
└── package.json
```

---

## License

Released under the [MIT License](LICENSE). Production extension builds (`dist/chrome` and `dist/firefox`) automatically bundle `LICENSE` and `THIRD_PARTY_LICENSES.txt` for runtime dependencies.
