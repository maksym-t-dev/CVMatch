import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve, sep } from 'node:path';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const ROOT = process.cwd();
const ROOT_PKG = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'));
const DIST_CHROME = resolve(ROOT, 'dist/chrome');
const DIST_EDGE = resolve(ROOT, 'dist/edge');
const DIST_FIREFOX = resolve(ROOT, 'dist/firefox');
const DIST_OPERA = resolve(ROOT, 'dist/opera');

function createBaseManifest() {
  return {
    manifest_version: 3,
    name: 'CVMatch — Job & Resume Skill Gap Analyzer',
    short_name: 'CVMatch',
    version: ROOT_PKG.version,
    author: 'Maksym Tropnikov',
    homepage_url: 'https://github.com/maksym-t-dev/CVMatch',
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
    host_permissions: ['https://*.linkedin.com/*'],
    optional_host_permissions: [
      'https://generativelanguage.googleapis.com/*',
      'https://api.openai.com/*',
    ],
    content_security_policy: {
      extension_pages:
        "default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; worker-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self' https://generativelanguage.googleapis.com https://api.openai.com;",
    },
    content_scripts: [
      {
        matches: ['https://*.linkedin.com/*'],
        exclude_matches: [
          'https://*.linkedin.com/uas/*',
          'https://*.linkedin.com/checkpoint/*',
        ],
        js: ['content.js'],
        run_at: 'document_idle',
      },
    ],
  };
}

const LICENSE_FILENAMES = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'license', 'license.md'];

/**
 * Recursively collects direct and transitive runtime dependencies from `package.json`.
 */
function collectRuntimeDependencies(rootDir) {
  const rootPkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'));
  const queue = Object.keys(rootPkg.dependencies ?? {});
  const visited = new Map();

  const nodeModulesDir = resolve(rootDir, 'node_modules');

  while (queue.length > 0) {
    const name = queue.shift();
    if (typeof name !== 'string' || name.length === 0 || name.includes('..') || name.includes('\0')) {
      throw new Error(`Invalid runtime dependency name: ${JSON.stringify(name)}`);
    }
    if (visited.has(name)) continue;

    const depDir = resolve(nodeModulesDir, ...name.split('/'));
    if (!depDir.startsWith(nodeModulesDir + sep)) {
      throw new Error(`Runtime dependency "${name}" resolves outside node_modules: ${depDir}`);
    }
    const depPkgPath = join(depDir, 'package.json');
    if (!existsSync(depPkgPath)) {
      throw new Error(`Missing package.json for runtime dependency "${name}" at ${depPkgPath}`);
    }

    const depPkg = JSON.parse(readFileSync(depPkgPath, 'utf8'));
    visited.set(name, {
      name,
      version: depPkg.version ?? 'unknown',
      license: typeof depPkg.license === 'string' ? depPkg.license : JSON.stringify(depPkg.license ?? 'UNKNOWN'),
      dir: depDir,
    });

    for (const child of Object.keys(depPkg.dependencies ?? {})) {
      if (!visited.has(child)) {
        queue.push(child);
      }
    }
  }

  return Array.from(visited.values()).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Builds the contents of THIRD_PARTY_LICENSES.txt for all bundled runtime dependencies.
 */
function buildThirdPartyLicensesText(rootDir) {
  const deps = collectRuntimeDependencies(rootDir);
  const header = [
    'THIRD-PARTY SOFTWARE NOTICES AND INFORMATION',
    '',
    'CVMatch bundles code from the following open-source runtime packages.',
    'Original copyright notices and license texts are preserved below.',
  ].join('\n');

  const sections = deps.map((dep) => {
    const licenseFile = LICENSE_FILENAMES.map((filename) => join(dep.dir, filename)).find((p) => existsSync(p));
    if (!licenseFile) {
      throw new Error(`Missing license file for runtime dependency "${dep.name}" in ${dep.dir}`);
    }

    const licenseText = readFileSync(licenseFile, 'utf8').trim();
    return [
      '='.repeat(80),
      `Package: ${dep.name}@${dep.version}`,
      `License: ${dep.license}`,
      '',
      licenseText,
    ].join('\n');
  });

  return `${header}\n\n${sections.join('\n\n')}\n`;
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
      sourcemap: false,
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
      sourcemap: false,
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
      sourcemap: false,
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

  console.log('4/4 Copying static assets and generating Chrome, Edge, Firefox & Opera manifests...');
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
    const resolvedIconsSrc = resolve(iconsSrc);
    cpSync(iconsSrc, join(DIST_CHROME, 'icons'), {
      recursive: true,
      filter: (src) => {
        if (resolve(src) === resolvedIconsSrc) return true;
        const entryName = basename(src);
        if (entryName.startsWith('.')) return false;
        const stat = lstatSync(src);
        if (!stat.isFile()) return false;
        const ext = extname(entryName).toLowerCase();
        return ext === '.png' || ext === '.svg';
      },
    });
  }

  const rootLicenseSrc = resolve(ROOT, 'LICENSE');
  if (!existsSync(rootLicenseSrc)) {
    throw new Error(`Missing LICENSE file at ${rootLicenseSrc}`);
  }
  cpSync(rootLicenseSrc, join(DIST_CHROME, 'LICENSE'));
  writeFileSync(join(DIST_CHROME, 'THIRD_PARTY_LICENSES.txt'), buildThirdPartyLicensesText(ROOT), 'utf8');

  const chromiumManifest = {
    ...createBaseManifest(),
    background: {
      service_worker: 'background.js',
    },
  };
  writeFileSync(join(DIST_CHROME, 'manifest.json'), JSON.stringify(chromiumManifest, null, 2));

  // Mirror to Edge & Opera builds (Chromium MV3 service_worker)
  for (const targetDir of [DIST_EDGE, DIST_OPERA]) {
    cpSync(DIST_CHROME, targetDir, { recursive: true });
    writeFileSync(join(targetDir, 'manifest.json'), JSON.stringify(chromiumManifest, null, 2));
  }

  // Mirror to Firefox build with Firefox MV3 background.scripts & gecko metadata
  cpSync(DIST_CHROME, DIST_FIREFOX, { recursive: true });
  const firefoxManifest = {
    ...createBaseManifest(),
    background: {
      scripts: ['background.js'],
    },
    browser_specific_settings: {
      gecko: {
        id: 'cvmatch@maksym-t-dev.github.io',
        strict_min_version: '121.0',
        data_collection_permissions: {
          required: ['none'],
        },
      },
    },
  };
  writeFileSync(join(DIST_FIREFOX, 'manifest.json'), JSON.stringify(firefoxManifest, null, 2));

  console.log('Build complete: dist/chrome, dist/edge, dist/firefox, and dist/opera');
}

runBuild().catch((err) => {
  console.error(err);
  process.exit(1);
});
