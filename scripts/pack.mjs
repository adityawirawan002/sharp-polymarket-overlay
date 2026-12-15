#!/usr/bin/env node
/**
 * Pure Node zero-dependency deterministic ZIP packager for Firefox AMO & Chrome.
 * Outputs:
 *   - dist/sharp-polymarket-overlay-firefox.zip (Firefox AMO MV3 with gecko settings)
 *   - dist/sharp-polymarket-overlay-chrome.zip  (Chrome Web Store MV3 without Firefox-only keys)
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const distDir = join(root, "dist");
const outFirefoxZip = join(distDir, "sharp-polymarket-overlay-firefox.zip");
const outChromeZip = join(distDir, "sharp-polymarket-overlay-chrome.zip");

const EXTENSION_FILES = [
  "manifest.json",
  "background.js",
  "content.js",
  "overlay.css",
  "popup.html",
  "popup.js",
  "icons/icon-16.png",
  "icons/icon-48.png",
  "icons/icon-128.png"
];

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  // Fixed DOS timestamp (2026-12-15 00:00:00) for reproducible builds
  const dosTime = 0x0000;
  const dosDate = ((2026 - 1980) << 9) | (12 << 5) | 15;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const data = entry.data;
    const crc = crc32(data);
    const compressed = deflateRawSync(data, { level: 9 });
    const useDeflate = compressed.length < data.length;
    const method = useDeflate ? 8 : 0;
    const body = useDeflate ? compressed : data;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0, 6);  // flags
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(body.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, body);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0, 8);  // flags
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(body.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra len
    centralHeader.writeUInt16LE(0, 32); // comment len
    centralHeader.writeUInt16LE(0, 34); // disk start
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + body.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function buildChromeManifestBuffer(rawManifestBuf) {
  const parsed = JSON.parse(rawManifestBuf.toString("utf8"));
  const chromeManifest = structuredClone(parsed);
  if (chromeManifest.background && Array.isArray(chromeManifest.background.scripts)) {
    delete chromeManifest.background.scripts;
  }
  delete chromeManifest.browser_specific_settings;
  return Buffer.from(JSON.stringify(chromeManifest, null, 2) + "\n", "utf8");
}

const firefoxEntries = [];
const chromeEntries = [];
for (const rel of EXTENSION_FILES) {
  const data = await readFile(join(root, rel));
  if (rel === "manifest.json") {
    // Validate JSON upfront
    JSON.parse(data.toString("utf8"));
    firefoxEntries.push({ name: rel, data });
    chromeEntries.push({ name: rel, data: buildChromeManifestBuffer(data) });
  } else {
    firefoxEntries.push({ name: rel, data });
    chromeEntries.push({ name: rel, data });
  }
}

await mkdir(distDir, { recursive: true });

for (const target of [
  { path: outFirefoxZip, entries: firefoxEntries },
  { path: outChromeZip, entries: chromeEntries }
]) {
  const zipBuf = buildZip(target.entries);
  await writeFile(target.path, zipBuf);
  const sha256 = createHash("sha256").update(zipBuf).digest("hex");
  console.log(
    `packed ${target.path}  ${zipBuf.length} B (${(zipBuf.length / 1024).toFixed(1)} KiB)  files=${target.entries.length}  sha256=${sha256}`
  );
}
