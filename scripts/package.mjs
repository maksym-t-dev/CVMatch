import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { deflateRawSync } from 'node:zlib';

const ROOT = process.cwd();
const PKG = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'));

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

function toDosDateTime(date) {
  const year = Math.max(1980, date.getFullYear());
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);

  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

function collectFiles(dirPath, baseDir = dirPath) {
  const entries = readdirSync(dirPath, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const files = [];

  for (const entry of entries) {
    const fullPath = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(fullPath, baseDir));
    } else if (entry.isFile()) {
      const relPath = relative(baseDir, fullPath).split('\\').join('/');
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
    const raw = readFileSync(file.fullPath);
    const stat = statSync(file.fullPath);
    const { dosTime, dosDate } = toDosDateTime(stat.mtime);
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

  const manifest = JSON.parse(readFileSync(join(target.dir, 'manifest.json'), 'utf8'));
  if (manifest.manifest_version !== 3) {
    throw new Error(`Invalid manifest_version in ${target.name}: expected 3`);
  }
  if (manifest.version !== PKG.version) {
    throw new Error(`Version mismatch in ${target.name} manifest: ${manifest.version} !== ${PKG.version}`);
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
