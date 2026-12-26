import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { deflateRawSync } from 'node:zlib';

const ROOT = process.cwd();
const PKG = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'));
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const DETERMINISTIC_DOS_TIME = 0; // 00:00:00
const DETERMINISTIC_DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01
const FORBIDDEN_EXTENSIONS = ['.map', '.pem', '.key', '.ts', '.tsx', '.zip'];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function collectFiles(dirPath, baseDir = dirPath) {
  const resolvedBase = resolve(baseDir);
  const entries = readdirSync(dirPath, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  const files = [];

  for (const entry of entries) {
    const fullPath = join(dirPath, entry.name);
    const resolvedFull = resolve(fullPath);
    if (!resolvedFull.startsWith(resolvedBase + sep)) {
      throw new Error(`Bundle entry path escapes base directory: ${fullPath}`);
    }

    const stat = lstatSync(fullPath);
    if (stat.isSymbolicLink()) {
      throw new Error(`Symlinks are not allowed in extension bundles: ${fullPath}`);
    }

    if (stat.isDirectory()) {
      files.push(...collectFiles(fullPath, baseDir));
    } else if (stat.isFile()) {
      const rawRel = relative(baseDir, fullPath);
      if (rawRel.includes('\0') || rawRel.startsWith('/')) {
        throw new Error(`Unsafe relative path in bundle: ${JSON.stringify(rawRel)}`);
      }
      const relPath = rawRel.split(sep).join('/');
      if (
        relPath.startsWith('/') ||
        relPath.includes('\\') ||
        relPath.includes('\0') ||
        relPath.split('/').some((segment) => segment === '..')
      ) {
        throw new Error(`Unsafe archive path in bundle: ${JSON.stringify(relPath)}`);
      }
      files.push({ fullPath, relPath });
    }
  }

  return files;
}

function createZipArchive(sourceDir, outZipPath) {
  const files = collectFiles(sourceDir);
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    const stat = lstatSync(file.fullPath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(`Refusing to archive non-regular file or symlink: ${file.fullPath}`);
    }
    const raw = readFileSync(file.fullPath);
    const dosTime = DETERMINISTIC_DOS_TIME;
    const dosDate = DETERMINISTIC_DOS_DATE;
    const nameBuf = Buffer.from(file.relPath, 'utf8');
    const compressed = deflateRawSync(raw, { level: 9 });
    const useDeflate = compressed.length < raw.length;
    const payload = useDeflate ? compressed : raw;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(raw);
    const flags = 0x0800; // UTF-8 filename encoding

    // Local file header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(flags, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    // Central directory header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(flags, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);

    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDirectory.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  const archive = Buffer.concat([...localParts, centralDirectory, eocd]);
  writeFileSync(outZipPath, archive);
  return { fileCount: files.length, bytes: archive.length };
}

function validateTargetBundle(target) {
  const requiredFiles = [
    'manifest.json',
    'background.js',
    'content.js',
    'popup.html',
    'options.html',
    'LICENSE',
    'THIRD_PARTY_LICENSES.txt',
    'assets/pdf.worker.min.mjs',
    'icons/icon-16.png',
    'icons/icon-32.png',
    'icons/icon-48.png',
    'icons/icon-128.png',
  ];

  for (const rel of requiredFiles) {
    const abs = join(target.dir, rel);
    if (!existsSync(abs)) {
      throw new Error(`Missing required file "${rel}" in ${target.name} bundle at ${abs}`);
    }
  }

  const bundleFiles = collectFiles(target.dir);
  for (const { relPath } of bundleFiles) {
    const segments = relPath.split('/');
    if (segments.some((segment) => segment.startsWith('.'))) {
      throw new Error(`Forbidden dotfile "${relPath}" in ${target.name} bundle`);
    }
    const lowerRel = relPath.toLowerCase();
    if (FORBIDDEN_EXTENSIONS.some((ext) => lowerRel.endsWith(ext))) {
      throw new Error(`Forbidden file "${relPath}" in ${target.name} bundle`);
    }
  }

  const manifest = JSON.parse(readFileSync(join(target.dir, 'manifest.json'), 'utf8'));
  if (manifest.manifest_version !== 3) {
    throw new Error(`Invalid manifest_version in ${target.name}: expected 3`);
  }
  if (manifest.version !== PKG.version) {
    throw new Error(`Version mismatch in ${target.name} manifest: ${manifest.version} !== ${PKG.version}`);
  }
  const csp = manifest.content_security_policy?.extension_pages;
  if (typeof csp !== 'string' || csp.trim().length === 0) {
    throw new Error(`Missing content_security_policy.extension_pages in ${target.name} manifest`);
  }
  if (csp.includes("'unsafe-eval'") || csp.includes('*')) {
    throw new Error(`Unsafe content_security_policy.extension_pages in ${target.name} manifest: ${csp}`);
  }
  if (target.name === 'firefox') {
    if (!Array.isArray(manifest.background?.scripts) || !manifest.browser_specific_settings?.gecko?.id) {
      throw new Error('Firefox manifest missing background.scripts or browser_specific_settings.gecko.id');
    }
  } else {
    if (manifest.background?.service_worker !== 'background.js') {
      throw new Error(`${target.name} manifest missing background.service_worker`);
    }
  }
}

function runPackage() {
  const version = PKG.version;
  if (typeof version !== 'string' || !SEMVER_RE.test(version)) {
    throw new Error(`Invalid package.json version: ${JSON.stringify(version)}`);
  }
  const targets = [
    { name: 'chrome', dir: resolve(ROOT, 'dist/chrome'), out: resolve(ROOT, `dist/cvmatch-chrome-v${version}.zip`) },
    { name: 'edge', dir: resolve(ROOT, 'dist/edge'), out: resolve(ROOT, `dist/cvmatch-edge-v${version}.zip`) },
    { name: 'firefox', dir: resolve(ROOT, 'dist/firefox'), out: resolve(ROOT, `dist/cvmatch-firefox-v${version}.zip`) },
    { name: 'opera', dir: resolve(ROOT, 'dist/opera'), out: resolve(ROOT, `dist/cvmatch-opera-v${version}.zip`) },
  ];

  for (const target of targets) {
    const manifestPath = join(target.dir, 'manifest.json');
    if (!existsSync(manifestPath)) {
      throw new Error(`Missing built ${target.name} bundle at ${manifestPath}. Run "npm run build" first.`);
    }

    validateTargetBundle(target);
    const { fileCount, bytes } = createZipArchive(target.dir, target.out);
    const kb = (bytes / 1024).toFixed(1);
    console.log(`Packaged ${target.name}: ${target.out} (${fileCount} files, ${kb} KB)`);
  }
}

runPackage();
