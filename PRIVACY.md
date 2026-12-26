# Privacy Policy for CVMatch

**Effective Date:** December 2026

CVMatch is a **100% local-first** open-source browser extension for Chrome, Microsoft Edge, Firefox, and Opera (and other Chromium-based browsers). It has **no developer backend**, **no analytics**, **no telemetry**, **no tracking**, and **no advertisements**.

---

## 1. Data Stored Locally on Your Device

All extension data is stored solely inside your browser's local extension storage (`chrome.storage.local`) on your machine:

- **Resumes & Skills**: PDF text extracted locally via `pdfjs-dist`, pasted resume text, and extracted/custom skill lists.
- **Preferences**: Theme choice (`system`, `dark`, `light`), highlighting toggles, and LinkedIn auto-analysis toggle.
- **Optional BYOK AI Profiles**: Provider (`gemini` or `openai`), model name, profile label, and API key entered by you.
- **Temporary Tab Match Cache**: Job title, company, URL, extracted job description match results, and optional AI analysis output for active browser tabs so the Popup and overlay stay in sync.

CVMatch never uploads your resumes, browsing history, or API keys to any server operated by the CVMatch author.

---

## 2. Optional Bring-Your-Own-Key (BYOK) AI Analysis

AI deep analysis is **disabled by default** (`Local Only` mode) and is never triggered automatically.

- **User-Initiated Only**: Outbound network requests to AI providers occur only when you explicitly click **AI Deep Check / Run AI Deep Analysis** or **Test Connection**.
- **Direct Connection to Your Chosen Provider**: Requests are sent directly from the extension's background service worker to:
  - Google Gemini API (`https://generativelanguage.googleapis.com/*`), governed by [Google's Privacy Policy](https://policies.google.com/privacy) and the Gemini API Terms, or
  - OpenAI API (`https://api.openai.com/*`), governed by [OpenAI's Privacy Policy](https://openai.com/policies/privacy-policy).
- **Data Sent on Explicit Trigger**: When you trigger **Run AI Deep Analysis**, the job title, company, job description excerpt, local skill match summary, and your active resume text/skills are sent to the provider you selected using your own API key.
- **Key Isolation**: On Chromium MV3 browsers, CVMatch restricts `chrome.storage.local` access to `TRUSTED_CONTEXTS` only (`chrome.storage.local.setAccessLevel`). Page content scripts never access `chrome.storage.local` or `storage.onChanged` directly; they receive only masked public settings and active-resume matching metadata through background IPC, and the floating HUD renders inside a closed Shadow DOM. *(Note: Firefox does not currently implement `storage.local.setAccessLevel()`, and local OS-profile extension storage remains unencrypted on disk.)*

---

## 3. Permissions Used by CVMatch

| Permission | Purpose |
| :--- | :--- |
| `storage` | Persist your CVs, preferences, optional API keys, and per-tab match state locally in `chrome.storage.local`. |
| `activeTab` | Read the currently open job posting DOM only when you click **Scan This Page** on non-LinkedIn websites. |
| `scripting` | Inject the content script into the active tab when you manually run **Scan This Page** on any job board. |
| `https://*.linkedin.com/*` (`host_permissions`) | Automatically detect and highlight matching/missing skills on LinkedIn job postings when enabled. The content script manifest matches LinkedIn subdomains excluding `/uas/*` and `/checkpoint/*`, while analysis only runs on LinkedIn Jobs URLs. |
| `https://generativelanguage.googleapis.com/*` & `https://api.openai.com/*` (`optional_host_permissions`) | Requested only if and when you configure or run optional BYOK AI features. |

---

## 4. Data Retention & Deletion

You remain in full control of all stored data:

- Delete individual resumes, AI agent profiles, or API keys anytime in the CVMatch **Options** page.
- Uninstalling the CVMatch extension from your browser immediately removes all data stored in `chrome.storage.local`.

---

## 5. Contact

If you have questions, feedback, or privacy concerns:
- Email: [tropnikovmaksym08@gmail.com](mailto:tropnikovmaksym08@gmail.com)
- GitHub Issues: https://github.com/maksym-t-dev/CVMatch/issues
