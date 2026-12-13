#!/usr/bin/env node
// Offline check that public/terrain/<key>/ matches the mountain registry (terrain format v2, see
// tools/terrain/FORMAT.md). The data itself is built by tools/terrain/build.py; this only reads files.
//
//   npm run terrain:check                     every mountain in the registry
//   npm run terrain:check -- --only matterhorn
//
// Fails on: a missing or wrong-sized file, a stale terrain_hash, a summit more than 1.5% from official, a folder
// over the 2.5 MB budget (thumb.webp excluded), or a picker thumb.webp that is missing, not a 640x360 WebP or
// over 80 KB (make it with npm run terrain:thumbs).

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";

const REGISTRY_URL = new URL("../../backend/app/expedition/mountains.json", import.meta.url);
const OUT_DIR_URL = new URL("../public/terrain/", import.meta.url);
const BUDGET = 2.5 * 1024 * 1024;
const SUMMIT_TOLERANCE = 0.015;
const TIERS = { peak: [512, 1024], near: [256, 1024], far: [256, 512] }; // height grid, colour image edge
const BUILD_HINT = "build it with tools/terrain/build.py --only";
const THUMB = { width: 640, height: 360, max: 80 * 1024 };
const THUMB_HINT = "capture it with npm run terrain:thumbs -- --only";

/**
 * Must equal terrain_hash() in tools/terrain/build.py byte for byte: fixed-decimal lines, not JSON.
 * toFixed rounds the exact binary value with ties away from zero; the Python side does the same on purpose.
 */
export function terrainHash(m) {
  const lines = ["v2", m.key, String(m.summit_elevation_m), m.view.peak_extent_km.toFixed(3)];
  for (const p of m.route_points) {
    for (const [lat, lon] of [...(p.via ?? []), [p.lat, p.lon]]) lines.push(`${lat.toFixed(6)},${lon.toFixed(6)}`);
  }
  return createHash("sha1").update(lines.join("\n"), "utf8").digest("hex");
}

/** Width and height from a WebP header (lossy, lossless or extended), without decoding it. */
function webpSize(buf) {
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WEBP") return null;
  const chunk = buf.toString("ascii", 12, 16);
  if (chunk === "VP8 ") return [buf.readUInt16LE(26) & 0x3fff, buf.readUInt16LE(28) & 0x3fff];
  if (chunk === "VP8L") {
    const [b0, b1, b2, b3] = buf.subarray(21, 25);
    return [1 + (((b1 & 0x3f) << 8) | b0), 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6))];
  }
  if (chunk === "VP8X") return [1 + buf.readUIntLE(24, 3), 1 + buf.readUIntLE(27, 3)];
  return null;
}

function checkMountain(m) {
  const dir = new URL(`${m.key}/`, OUT_DIR_URL);
  const problems = [];
  if (!m.view) problems.push("registry entry has no view block yet (FORMAT.md), so its hash can't be computed");
  if (!existsSync(dir)) {
    problems.push(`no v2 terrain folder public/terrain/${m.key}/; ${BUILD_HINT} ${m.key}`);
    return problems;
  }
  const file = (name) => new URL(name, dir);
  const has = (name) => existsSync(file(name)) || (problems.push(`missing ${name}`), false);

  let meta = null;
  if (has("meta.json")) {
    meta = JSON.parse(readFileSync(file("meta.json"), "utf8"));
    if (meta.format !== 2) problems.push(`meta.format is ${meta.format}, expected 2`);
    if (meta.key !== m.key) problems.push(`meta.key is ${meta.key}`);
  }
  for (const [tier, [size, colour]] of Object.entries(TIERS)) {
    if (has(`${tier}.bin`)) {
      const bytes = statSync(file(`${tier}.bin`)).size;
      if (bytes !== size * size * 2) problems.push(`${tier}.bin is ${bytes} bytes, expected ${size * size * 2}`);
    }
    if (meta && meta.tiers?.[tier]?.size !== size) problems.push(`meta.tiers.${tier}.size should be ${size}`);
    const images = [[`${tier}.color.webp`, colour], ...(tier === "peak" ? [["peak.normal.webp", 1024]] : [])];
    for (const [name, edge] of images) {
      if (!has(name)) continue;
      const dims = webpSize(readFileSync(file(name)));
      if (!dims || dims[0] !== edge || dims[1] !== edge) problems.push(`${name} is ${dims?.join("x") ?? "not a WebP"}, expected ${edge}x${edge}`);
    }
  }

  if (meta && m.view && meta.terrain_hash !== terrainHash(m)) {
    problems.push(`terrain_hash is stale (registry summit, peak_extent_km or route changed); ${BUILD_HINT} ${m.key}`);
  }
  if (meta?.summit) {
    const off = Math.abs(meta.summit.grid_max_m - m.summit_elevation_m) / m.summit_elevation_m;
    if (off > SUMMIT_TOLERANCE) {
      problems.push(`summit grid max ${meta.summit.grid_max_m} m is ${(off * 100).toFixed(1)}% from official ${m.summit_elevation_m} m`);
    }
  }
  if (existsSync(file("thumb.webp"))) {
    const thumb = readFileSync(file("thumb.webp"));
    const dims = webpSize(thumb);
    if (!dims || dims[0] !== THUMB.width || dims[1] !== THUMB.height) {
      problems.push(`thumb.webp is ${dims?.join("x") ?? "not a WebP"}, expected ${THUMB.width}x${THUMB.height}; ${THUMB_HINT} ${m.key}`);
    }
    if (thumb.length > THUMB.max) problems.push(`thumb.webp is ${(thumb.length / 1024).toFixed(0)} KB, over 80 KB`);
  } else {
    problems.push(`missing thumb.webp; ${THUMB_HINT} ${m.key}`);
  }
  const total = readdirSync(dir)
    .filter((name) => name !== "thumb.webp")
    .reduce((sum, name) => sum + statSync(file(name)).size, 0);
  if (total > BUDGET) problems.push(`folder is ${(total / 1048576).toFixed(2)} MB, over the 2.5 MB budget`);
  return problems;
}

function main() {
  const only = [];
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = arg === "--only" ? argv[++i] : arg.startsWith("--only=") ? arg.slice(7) : null;
    if (value === null || value === undefined) {
      console.error(`unknown argument: ${arg}\nusage: node scripts/check-terrain.mjs [--only key1,key2]...`);
      process.exit(1);
    }
    only.push(...value.split(",").map((k) => k.trim()).filter(Boolean));
  }
  const registry = JSON.parse(readFileSync(REGISTRY_URL, "utf8"));
  const byKey = new Map(registry.mountains.map((m) => [m.key, m]));
  const unknown = only.filter((k) => !byKey.has(k));
  if (unknown.length) {
    console.error(`unknown mountain key(s): ${unknown.join(", ")}; known: ${[...byKey.keys()].join(", ")}`);
    process.exit(1);
  }
  const selected = only.length ? only.map((k) => byKey.get(k)) : registry.mountains;
  let failed = 0;
  for (const m of selected) {
    const problems = checkMountain(m);
    if (problems.length) failed++;
    console.log(problems.length ? `FAIL ${m.key}: ${problems.join("; ")}` : `ok   ${m.key}`);
  }
  if (failed) console.error(`${failed} of ${selected.length} mountain(s) failed`);
  process.exit(failed ? 1 : 0);
}

// Run only as a script, so the hash can be imported and compared with Python's.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
