import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const ROOT = process.cwd();
const DIST_CHROME = resolve(ROOT, 'dist/chrome');
const DIST_FIREFOX = resolve(ROOT, 'dist/firefox');

function createBaseManifest() {
  return {
    manifest_version: 3,
    name: 'CVMatch — Job & Resume Skill Gap Analyzer',
    short_name: 'CVMatch',
    version: '1.0.0',
    description:
      'Compares job postings with your CV right on the page, highlights missing and matched technologies, and offers optional AI gap analysis.',
    icons: {
      16: 'icons/icon-16.png',
      32: 'icons/icon-32.png',
      48: 'icons/icon-48.png',
      128: 'icons/icon-128.png',
    },
    action: {
      default_popup: 'popup.html',
      default_title: 'CVMatch — Skill Match',
      default_icon: {
        16: 'icons/icon-16.png',
        32: 'icons/icon-32.png',
        48: 'icons/icon-48.png',
      },
    },
    options_ui: {
      page: 'options.html',
      open_in_tab: true,
    },
    permissions: ['storage', 'activeTab', 'scripting'],
    host_permissions: [
      'https://*.linkedin.com/*',
      'https://generativelanguage.googleapis.com/*',
      'https://api.openai.com/*',
    ],
    content_scripts: [
      {
        matches: ['https://*.linkedin.com/*'],
        js: ['content.js'],
        run_at: 'document_idle',
      },
    ],
  };
}

async function runBuild() {
  rmSync(resolve(ROOT, 'dist'), { recursive: true, force: true });
  mkdirSync(DIST_CHROME, { recursive: true });

  console.log('1/4 Building Popup & Options UI...');
  await build({
    root: ROOT,
    base: './',
    plugins: [react(), tailwindcss()],
    build: {
      outDir: DIST_CHROME,
      emptyOutDir: false,
      rollupOptions: {
        input: {
          popup: resolve(ROOT, 'popup.html'),
          options: resolve(ROOT, 'options.html'),
        },
      },
    },
  });

  console.log('2/4 Building Content Script (IIFE)...');
  await build({
    root: ROOT,
    configFile: false,
    define: {
      'process.env.NODE_ENV': JSON.stringify('production'),
    },
    build: {
      outDir: DIST_CHROME,
      emptyOutDir: false,
      lib: {
        entry: resolve(ROOT, 'src/content/index.ts'),
        name: 'CVMatchContent',
        formats: ['iife'],
        fileName: () => 'content.js',
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });

  console.log('3/4 Building Background Script (IIFE)...');
  await build({
    root: ROOT,
    configFile: false,
    define: {
      'process.env.NODE_ENV': JSON.stringify('production'),
    },
    build: {
      outDir: DIST_CHROME,
      emptyOutDir: false,
      lib: {
        entry: resolve(ROOT, 'src/background/index.ts'),
        name: 'CVMatchBackground',
        formats: ['iife'],
        fileName: () => 'background.js',
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });

  console.log('4/4 Copying static assets and generating Chrome & Firefox manifests...');
  const pdfWorkerSrc = resolve(ROOT, 'node_modules/pdfjs-dist/build/pdf.worker.min.mjs');
  const assetsDir = join(DIST_CHROME, 'assets');
  mkdirSync(assetsDir, { recursive: true });
  if (existsSync(pdfWorkerSrc)) {
    cpSync(pdfWorkerSrc, join(assetsDir, 'pdf.worker.min.mjs'));
  } else {
    throw new Error(`Missing pdf.worker.min.mjs at ${pdfWorkerSrc}`);
  }

  const iconsSrc = resolve(ROOT, 'public/icons');
  if (existsSync(iconsSrc)) {
    cpSync(iconsSrc, join(DIST_CHROME, 'icons'), { recursive: true });
  }

  const chromeManifest = {
    ...createBaseManifest(),
    background: {
      service_worker: 'background.js',
    },
  };
  writeFileSync(join(DIST_CHROME, 'manifest.json'), JSON.stringify(chromeManifest, null, 2));

  // Mirror to Firefox build with Firefox MV3 background.scripts & gecko metadata
  cpSync(DIST_CHROME, DIST_FIREFOX, { recursive: true });
  const firefoxManifest = {
    ...createBaseManifest(),
    background: {
      scripts: ['background.js'],
    },
    browser_specific_settings: {
      gecko: {
        id: 'cvmatch@extension.local',
        strict_min_version: '121.0',
      },
    },
  };
  writeFileSync(join(DIST_FIREFOX, 'manifest.json'), JSON.stringify(firefoxManifest, null, 2));

  console.log('Build complete: dist/chrome and dist/firefox');
}

runBuild().catch((err) => {
  console.error(err);
  process.exit(1);
});
