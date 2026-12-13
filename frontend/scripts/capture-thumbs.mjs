#!/usr/bin/env node
// Photographs each mountain's famous view from the finished 3D scene into public/terrain/<key>/thumb.webp
// (640x360, tools/terrain/FORMAT.md), for the mountain picker's cards.
//
//   ASCENT_WEB_URL=http://localhost:3000 ASCENT_EMAIL=... ASCENT_PASSWORD=... npm run terrain:thumbs
//   npm run terrain:thumbs -- --only matterhorn,k2
//
// Needs the app and its API running, and a login whose account has no expedition yet (the picker on
// /welcome is where the script works). Playwright is not a project dependency; install it next to the app
// once without saving it (`npm i --no-save playwright && npx playwright install chromium`), or point
// PLAYWRIGHT_MODULE at an existing copy (a path to its package directory). CHROMIUM_PATH optionally names
// the browser binary to use instead of Playwright's own download.
//
// Nothing in the app knows about this script. The picture is cleaned from the outside:
// - the camps, route and climber are 3D objects, so the API's route points are moved (in the browser only)
//   to a spot straight behind the famous camera, where nothing of them can be seen;
// - the DOM overlays (labels, caption, view switch) are hidden with a style sheet;
// - the scene's box is resized to 16:9, and the famous view fits its frame to whatever shape it is given;
// - reduced motion is on, so the view holds still on its exact famous pose instead of drifting.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { platform } from "node:os";

const REGISTRY_URL = new URL("../../backend/app/expedition/mountains.json", import.meta.url);
const OUT_DIR_URL = new URL("../public/terrain/", import.meta.url);
const WIDTH = 640;
const HEIGHT = 360;
// Rendered at twice the size and scaled down in the browser: smoother edges than a 1x render.
const SCALE = 2;
const QUALITY = 0.82;
const READY_TIMEOUT_MS = 60_000;
// After the terrain arrives: mesh build, texture upload and shader compile, then the shadow map.
const SETTLE_MS = 3000;

function fail(message) {
  console.error(message);
  process.exit(1);
}

function args() {
  const only = [];
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = arg === "--only" ? argv[++i] : arg.startsWith("--only=") ? arg.slice(7) : null;
    if (value === null || value === undefined) fail(`unknown argument: ${arg}\nusage: node scripts/capture-thumbs.mjs [--only key1,key2]`);
    only.push(...value.split(",").map((k) => k.trim()).filter(Boolean));
  }
  return only;
}

/** A point on the bearing from the summit to the viewpoint, twice as far as the camera: behind it. */
function behindCamera(m) {
  const summit = m.route_points[m.route_points.length - 1];
  const vp = m.view.viewpoint;
  const toRad = Math.PI / 180;
  const dy = (vp.lat - summit.lat) * 111.32;
  const dx = (vp.lon - summit.lon) * 111.32 * Math.cos(summit.lat * toRad);
  const k = (2 * m.view.distance_km) / Math.max(Math.hypot(dx, dy), 0.001);
  return { lat: summit.lat + k * (vp.lat - summit.lat), lon: summit.lon + k * (vp.lon - summit.lon) };
}

/** The API's mountain with its route gathered behind the camera; the rest (view, name) untouched. */
function withoutRoute(m) {
  const at = behindCamera(m);
  return { ...m, route_points: m.route_points.map((p) => ({ ...p, ...at, via: null })) };
}

async function main() {
  const only = args();
  const web = process.env.ASCENT_WEB_URL;
  const email = process.env.ASCENT_EMAIL;
  const password = process.env.ASCENT_PASSWORD;
  if (!web || !email || !password) fail("set ASCENT_WEB_URL, ASCENT_EMAIL and ASCENT_PASSWORD (an account with no expedition)");

  const registry = JSON.parse(readFileSync(REGISTRY_URL, "utf8"));
  const unknown = only.filter((k) => !registry.mountains.some((m) => m.key === k));
  if (unknown.length) fail(`unknown mountain key(s): ${unknown.join(", ")}`);
  const keys = (only.length ? only : registry.mountains.map((m) => m.key)).filter((key) => {
    if (existsSync(new URL(`${key}/meta.json`, OUT_DIR_URL))) return true;
    console.warn(`skip ${key}: no terrain in public/terrain/${key}/`);
    return false;
  });

  let playwright;
  try {
    playwright = await import(process.env.PLAYWRIGHT_MODULE ? new URL(`file://${process.env.PLAYWRIGHT_MODULE}/index.mjs`).href : "playwright");
  } catch {
    fail("Playwright not found: `npm i --no-save playwright && npx playwright install chromium`, or set PLAYWRIGHT_MODULE");
  }
  const browser = await playwright.chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    // A real GPU: the software fallback renders, but slowly and without some extensions.
    args: ["--enable-gpu", "--ignore-gpu-blocklist", ...(platform() === "darwin" ? ["--use-angle=metal"] : [])],
  });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    deviceScaleFactor: SCALE,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));

  // Every mountains list or single mountain the app fetches comes back without its route.
  await page.route(/\/expeditions\/mountains(\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: Array.isArray(body) ? body.map(withoutRoute) : body });
  });

  await page.goto(new URL("/login", web).href);
  await page.fill("input[type=email]", email);
  await page.fill("input[type=password]", password);
  await page.click("button[type=submit]");
  await page.waitForURL((url) => !url.pathname.startsWith("/login"));
  await page.goto(new URL("/welcome", web).href);
  await page.waitForSelector("[data-key]", { timeout: READY_TIMEOUT_MS }).catch(() => {
    fail("no mountain picker on /welcome: is this an account without an expedition?");
  });
  await page.addStyleTag({
    content: "[data-thumb-hide] { visibility: hidden !important; }",
  });

  let made = 0;
  for (const key of keys) {
    // The picker keeps the last mountain up while the next loads, so "ready" is: this mountain's last
    // terrain file has arrived, then time for the mesh, the GPU upload and the shadow map. (The mountain
    // shown first was loaded with the page, before any of this.)
    const loaded = page
      .waitForResponse((r) => r.url().includes(`/terrain/${key}/peak.normal.webp`), { timeout: 15_000 })
      .catch(() => null);
    await page.click(`[data-key="${key}"]`);
    await loaded;
    // The scene's box: the one rounded, clipped box that holds the canvas.
    const box = await page.waitForFunction(
      () => {
        const canvas = document.querySelector("canvas");
        const box = canvas?.closest(".rounded-2xl.overflow-hidden");
        if (!box) return null;
        box.scrollIntoView({ block: "center" });
        return box;
      },
      null,
      { timeout: READY_TIMEOUT_MS }
    );
    await box.evaluate((el, [w, h]) => {
      el.style.width = `${w}px`;
      el.style.height = `${h}px`;
      el.style.flex = "none";
      el.style.borderRadius = "0";
    }, [WIDTH, HEIGHT]);
    // And its loading placeholder is gone.
    await page.waitForFunction(
      () => {
        const box = document.querySelector("canvas")?.closest(".rounded-2xl.overflow-hidden");
        return box && !box.querySelector(".skeleton");
      },
      null,
      { timeout: READY_TIMEOUT_MS }
    );
    await page.waitForTimeout(SETTLE_MS);
    await page.evaluate(() => {
      const box = document.querySelector("canvas").closest(".rounded-2xl.overflow-hidden");
      for (const el of box.querySelectorAll("p, span, button, [role=group]")) el.setAttribute("data-thumb-hide", "");
    });
    await page.waitForTimeout(200);

    const png = await (await page.$("canvas")).screenshot({ type: "png" });
    // WebP from the browser's own encoder, scaled down to the thumb's size: no image library needed.
    const webp = await page.evaluate(
      async ([b64, w, h, q]) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const c = document.createElement("canvas");
        c.width = w;
        c.height = h;
        const g = c.getContext("2d");
        g.imageSmoothingQuality = "high";
        g.drawImage(img, 0, 0, w, h);
        const blob = await new Promise((resolve) => c.toBlob(resolve, "image/webp", q));
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let s = "";
        for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return btoa(s);
      },
      [png.toString("base64"), WIDTH, HEIGHT, QUALITY]
    );
    const out = new URL(`${key}/thumb.webp`, OUT_DIR_URL);
    mkdirSync(new URL(".", out), { recursive: true });
    const bytes = Buffer.from(webp, "base64");
    writeFileSync(out, bytes);
    console.log(`ok   ${key}: public/terrain/${key}/thumb.webp, ${(bytes.length / 1024).toFixed(0)} KB`);
    made++;
  }
  await browser.close();
  if (errors.length) fail(`page errors while capturing:\n${errors.join("\n")}`);
  console.log(`${made} thumb(s) written`);
}

main().catch((e) => fail(e.stack ?? String(e)));
