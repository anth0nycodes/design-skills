// Browser setup shared by capture.mjs and compare.mjs.
import { chromium, devices } from "playwright";

// Headless installed Chrome when there is one (no download), else Playwright's Chromium.
// With `cdp`, attach to an already running Chrome (the user's logged-in browser) instead.
export async function openBrowser({ cdp, headed } = {}) {
  if (cdp) {
    const browser = await chromium.connectOverCDP(cdp);
    const context = browser.contexts()[0] ?? (await browser.newContext());
    return { browser, context, shared: true };
  }
  let browser;
  try {
    browser = await chromium.launch({ channel: "chrome", headless: !headed });
  } catch {
    browser = await chromium.launch({ headless: !headed });
  }
  return { browser, shared: false };
}

// A close that never returns (a renderer stuck in a WebGL or WASM loop) must not hang the whole run.
export function within(promise, ms, what = "operation") {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms / 1000}s`)), ms);
      timer.unref?.();
    }),
  ]).finally(() => clearTimeout(timer));
}

export async function closeBrowser(env, { timeout = 20000 } = {}) {
  if (env.shared) await within(env.browser.close(), timeout, "browser close").catch(() => {}); // disconnects only; the user's Chrome stays open
  else await within(env.browser.close(), timeout, "browser close");
}

// Runs in the page before any of its scripts.
function initScript({ seed }) {
  // Record which kind of context each canvas uses (2d, webgl, webgl2, bitmaprenderer).
  const orig = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    const ctx = orig.call(this, type, ...rest);
    if (ctx && !this.dataset.uicloneCtx) this.dataset.uicloneCtx = type;
    return ctx;
  };
  // Never let a probe open popups.
  window.open = () => null;
  // Deterministic Math.random, so random content (logo rotations, shuffles) matches between loads.
  if (seed != null) {
    let s = seed >>> 0;
    Math.random = () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  // Mutation log, read by the interaction probes.
  window.__uicloneMut = [];
  const sig = (n) =>
    n.nodeType === 1
      ? n.tagName.toLowerCase() + (n.id ? "#" + n.id : "") + (n.getAttribute("class") ? "." + String(n.getAttribute("class")).trim().split(/\s+/).slice(0, 3).join(".") : "")
      : "#text";
  const start = () =>
    new MutationObserver((list) => {
      for (const m of list) {
        if (window.__uicloneMut.length > 400) return;
        // "in": inside the element being probed (window.__uicloneActive).
        const active = window.__uicloneActive != null ? `[data-uiclone-probe="${window.__uicloneActive}"]` : null;
        const inside = (n) => !!(active && (n.nodeType === 1 ? n : n.parentElement)?.closest?.(active));
        if (m.type === "attributes") {
          if (!/^(aria-|data-state|data-open|open|hidden|class|style)/.test(m.attributeName) || m.attributeName.startsWith("data-uiclone")) continue;
          window.__uicloneMut.push({ t: "attr", el: sig(m.target), a: m.attributeName, v: (m.target.getAttribute(m.attributeName) || "").slice(0, 120), in: inside(m.target) });
        } else if (m.type === "childList") {
          for (const n of m.addedNodes) if (n.nodeType === 1) window.__uicloneMut.push({ t: "add", el: sig(n), parent: sig(m.target), in: inside(m.target) });
          for (const n of m.removedNodes) if (n.nodeType === 1) window.__uicloneMut.push({ t: "remove", el: sig(n), parent: sig(m.target), in: inside(m.target) });
        }
      }
    }).observe(document.documentElement, { subtree: true, childList: true, attributes: true });
  if (document.documentElement) start();
  else document.addEventListener("DOMContentLoaded", start);
}

export async function newPage(env, { width, height = 900, scheme = "light", storage, init, seed } = {}) {
  const touch = width < 768;
  let page;
  let context;
  if (env.shared) {
    page = await env.context.newPage();
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
  } else {
    context = await env.browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
      colorScheme: scheme,
      hasTouch: touch,
      isMobile: touch,
      userAgent: touch ? devices["Pixel 7"].userAgent : undefined,
      storageState: storage,
    });
    page = await context.newPage();
  }
  await page.addInitScript(initScript, { seed });
  if (init) await page.addInitScript(init);
  page.__uicloneContext = context;
  return page;
}

export async function closePage(page, { timeout = 15000 } = {}) {
  await within((page.__uicloneContext ?? page).close(), timeout, "page close");
}

// Load, then scroll through the page so lazy content, reveal-on-scroll and lazy images settle, and return to the top.
export async function loadAndSettle(page, url, { timeout = 45000 } = {}) {
  const res = await page.goto(url, { waitUntil: "load", timeout });
  await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
  await page.evaluate(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let last = -1;
    for (let i = 0; i < 200; i++) {
      window.scrollBy(0, Math.round(innerHeight * 0.6));
      await sleep(110);
      const bottom = scrollY + innerHeight >= document.documentElement.scrollHeight - 2;
      if (bottom && document.documentElement.scrollHeight === last) break;
      last = document.documentElement.scrollHeight;
    }
    await sleep(600);
    window.scrollTo(0, 0);
    await sleep(500);
  });
  await page.evaluate(() => document.fonts?.ready);
  await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
  return res;
}

// Abort navigations away from the page (link clicks during probes) once it has loaded.
export async function guardNavigation(page) {
  let armed = false;
  await page.route("**/*", (route) => {
    const req = route.request();
    if (armed && req.isNavigationRequest() && req.frame() === page.mainFrame()) return route.abort();
    return route.fallback();
  });
  return () => (armed = true);
}

export async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}

export function parseArgs(argv, spec) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      out._.push(a);
      continue;
    }
    const [k, inline] = a.slice(2).split("=", 2);
    if (spec.flags?.includes(k)) out[k] = true;
    else out[k] = inline ?? argv[++i];
  }
  return out;
}
