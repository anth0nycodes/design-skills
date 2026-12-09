#!/usr/bin/env node
// Capture everything needed to clone a page in one headless pass, before building anything.
// Writes files to --out and prints only a short pointer to SUMMARY.md, so the agent reads what it needs on demand.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { openBrowser, closeBrowser, newPage, closePage, loadAndSettle, guardNavigation, pool, parseArgs } from "./lib/browser.mjs";
import { dumpPage, treeLines } from "./lib/dom.mjs";
import { splitChunk, detectLibs, scoreModule, buildVocab, domTermsInPage } from "./lib/modules.mjs";
import { parseFlight } from "./lib/flight.mjs";

const HELP = `Usage: node capture.mjs <url> [options]

  --out <dir>          output folder (default: .ui-clone/capture/<host>)
  --widths <list>      viewport widths, e.g. 375,768,1024,1440 (default: picked from the page's own breakpoints)
  --themes <list>      light,dark (default: dark too when the CSS has dark-mode rules)
  --root <selector>    capture only this part of the page (default: body)
  --init <js|file>     script to run before the page's own, e.g. to set a theme in localStorage
  --cdp <url>          attach to a running Chrome (the user's logged-in session), e.g. http://localhost:9222
  --storage <file>     Playwright storage state (cookies, localStorage) for logged-in pages
  --max-hover <n>      hover probes per width (default 80)     --max-click <n>  click probes per width (default 30)
  --no-probe           skip hover and click probes            --no-js          skip downloading and splitting JS
  --headed             show the browser`;

const args = parseArgs(process.argv.slice(2), { flags: ["no-probe", "no-js", "headed", "help"] });
const url = args._[0];
if (!url || args.help) {
  console.log(HELP);
  process.exit(url ? 0 : 1);
}
const host = new URL(url).host.replace(/^www\./, "");
const OUT = path.resolve(args.out || path.join(".ui-clone", "capture", host));
const init = args.init && fs.existsSync(args.init) ? fs.readFileSync(args.init, "utf8") : args.init;
const storage = args.storage;
const maxHover = Number(args["max-hover"] ?? 80);
const maxClick = Number(args["max-click"] ?? 30);
const t0 = Date.now();

const dirs = ["html", "tree", "shots", "shots/sections", "shots/probes", "css", "fonts", "assets", "js", "modules", "sections", "next", "shadow"];
fs.rmSync(OUT, { recursive: true, force: true });
for (const d of dirs) fs.mkdirSync(path.join(OUT, d), { recursive: true });
const write = (p, data) => fs.writeFileSync(path.join(OUT, p), typeof data === "string" || Buffer.isBuffer(data) ? data : JSON.stringify(data, null, 1));
const log = (...m) => console.error(`[${((Date.now() - t0) / 1000).toFixed(0)}s]`, ...m);
// STATUS.json says whether the capture is still running, finished or failed, so a background run can be checked
// with one read instead of watching its output.
const status = (state, extra = {}) => write("STATUS.json", { state, url, started: new Date(t0).toISOString(), seconds: Math.round((Date.now() - t0) / 1000), ...extra });
status("running");
for (const ev of ["uncaughtException", "unhandledRejection"])
  process.on(ev, (e) => {
    status("failed", { error: String(e?.stack || e).split("\n").slice(0, 4).join("\n") });
    console.error(e);
    process.exit(1);
  });
const hash = (s) => crypto.createHash("sha1").update(s).digest("hex").slice(0, 8);
const fileName = (u, ext) => {
  const { pathname } = new URL(u);
  const base = (pathname.split("/").pop() || "index").replace(/[^\w.-]/g, "_").slice(-60);
  return (base.includes(".") ? base : base + ext).replace(/(\.[\w]+)$/, `-${hash(u)}$1`);
};
const cleanHtml = (html) =>
  html
    .replace(/<script(?![^>]*application\/ld\+json)[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/\sdata-uiclone-(sec|probe|ctx)="[^"]*"/g, "");

// ---------- phase 1: primary load with network capture ----------
const env = await openBrowser({ cdp: args.cdp, headed: args.headed });
const PRIMARY = 1440;
const network = [];
const bodies = [];
const page = await newPage(env, { width: PRIMARY, scheme: "light", storage, init, seed: 1 });
page.on("response", (res) => {
  const req = res.request();
  const type = req.resourceType();
  const u = res.url();
  if (u.startsWith("data:")) return;
  const entry = { url: u, type, status: res.status(), mime: (res.headers()["content-type"] || "").split(";")[0] };
  network.push(entry);
  const anim = /\.(riv|lottie|wasm)(\?|$)/i.test(u);
  if (["stylesheet", "script", "font"].includes(type) || anim || entry.mime === "application/json") {
    bodies.push(
      res
        .body()
        .then((b) => {
          entry.size = b.length;
          if (entry.mime === "application/json" && !(b.length < 5e6 && /"layers"\s*:/.test(b.toString("utf8", 0, 4000)))) return;
          const kind = type === "stylesheet" ? "css" : type === "script" ? "js" : type === "font" ? "fonts" : "assets";
          entry.file = path.join(kind, fileName(u, kind === "css" ? ".css" : kind === "js" ? ".js" : ""));
          write(entry.file, b);
        })
        .catch(() => {}),
    );
  }
});
log("loading", url);
const mainRes = await loadAndSettle(page, url);
const ssr = (await mainRes?.text().catch(() => "")) || "";
write("html/ssr.html", ssr);
await Promise.all(bodies);

const inlineCss = await page.evaluate(() => [...document.querySelectorAll("style")].map((s) => s.textContent).join("\n\n"));
write("css/inline.css", inlineCss);
const cssText = [inlineCss, ...network.filter((n) => n.file?.startsWith("css")).map((n) => fs.readFileSync(path.join(OUT, n.file), "utf8"))].join("\n");

// Breakpoints from the CSS itself.
const bpCount = new Map();
for (const m of cssText.matchAll(/@(media|container)[^{]*?\(\s*(min|max)-width\s*:\s*([\d.]+)(px|rem|em)\s*\)/g)) {
  const px = Math.round(parseFloat(m[3]) * (m[4] === "px" ? 1 : 16));
  const key = `${m[1] === "container" ? "@container " : ""}${m[2]}-width:${px}px`;
  bpCount.set(key, (bpCount.get(key) || 0) + 1);
}
for (const m of cssText.matchAll(/@media[^{]*?\(\s*width\s*(>=|<=|>|<)\s*([\d.]+)(px|rem|em)\s*\)/g)) {
  const px = Math.round(parseFloat(m[2]) * (m[3] === "px" ? 1 : 16));
  const key = `${m[1].startsWith(">") ? "min" : "max"}-width:${px}px`;
  bpCount.set(key, (bpCount.get(key) || 0) + 1);
}
const breakpoints = [...bpCount.entries()].map(([k, n]) => ({ q: k, px: Number(k.match(/(\d+)px/)[1]), n })).sort((a, b) => a.px - b.px);
let widths = args.widths?.split(",").map(Number);
if (!widths) {
  // Main breakpoints: those used by at least 10% as many rules as the busiest one.
  const media = breakpoints.filter((b) => !b.q.startsWith("@container") && b.px >= 400 && b.px <= 1600);
  const minRules = Math.max(1, Math.ceil(Math.max(0, ...media.map((b) => b.n)) * 0.1));
  const main = media.filter((b) => b.n >= minRules).map((b) => b.px);
  const picked = [375, ...main.filter((px, i, a) => a.indexOf(px) === i), PRIMARY].sort((a, b) => a - b);
  widths = picked.filter((w, i) => i === 0 || w - picked[i - 1] >= 60).slice(-7);
  if (!widths.includes(375)) widths.unshift(375);
  if (!widths.includes(PRIMARY)) widths.push(PRIMARY);
}
const darkRules = (cssText.match(/prefers-color-scheme:\s*dark/g) || []).length;
const darkClass = (cssText.match(/\.dark[\s:,{)]|\[data-theme[=~]?["']?dark|\[data-mode[=~]?["']?dark/g) || []).length;
const themes = args.themes?.split(",") || (darkRules + darkClass > 0 ? ["light", "dark"] : ["light"]);
log(`widths ${widths.join(",")} themes ${themes.join(",")}`);

// ---------- per-page captures ----------
async function captureState(p, w, scheme, { primary = false } = {}) {
  const tag = `${w}-${scheme}`;
  const dump = await p.evaluate(dumpPage, { root: args.root || "body" });
  if (dump.error) throw new Error(dump.error);
  write(`tree/${tag}.json`, dump);
  write(`tree/${tag}.txt`, treeLines(dump));
  await p.screenshot({ path: path.join(OUT, `shots/${tag}.jpg`), fullPage: true, type: "jpeg", quality: 70 }).catch(() => {});
  for (const s of dump.sections) {
    await p
      .locator(`[data-uiclone-sec="${s.i}"]`)
      .screenshot({ path: path.join(OUT, `shots/sections/${tag}-${String(s.i).padStart(2, "0")}.jpg`), type: "jpeg", quality: 70, timeout: 8000 })
      .catch(() => {});
  }
  const html = cleanHtml(await p.content());
  const tokens = await p.evaluate(() => {
    const read = (el) => {
      const cs = getComputedStyle(el);
      const out = {};
      for (const prop of cs) if (prop.startsWith("--")) out[prop] = cs.getPropertyValue(prop).trim().slice(0, 200);
      return out;
    };
    return { html: read(document.documentElement), body: read(document.body), htmlClass: document.documentElement.className, bodyBg: getComputedStyle(document.body).backgroundColor };
  });
  // Structure only (which elements are visible), so random copy, images and counters don't count as a change.
  const structure = hash(dump.nodes.map((n) => n.d + n.sel).join("\n"));
  const state = { tag, width: w, scheme, height: dump.height, nodes: dump.nodes.length, sections: dump.sections, structure, bodyBg: tokens.bodyBg, htmlClass: tokens.htmlClass };
  let hidden = [];
  let runtime = null;
  if (primary) {
    write(`html/dom-${tag}.html`, html);
    const secHtml = await p.evaluate(() => [...document.querySelectorAll("[data-uiclone-sec]")].map((e) => e.outerHTML));
    secHtml.forEach((h, i) => write(`sections/${String(i).padStart(2, "0")}.html`, cleanHtml(h)));
    // Siblings of the sections that are hidden at this width (a mobile header, a drawer): they only show at other widths.
    hidden = await p.evaluate(() => {
      const secs = [...document.querySelectorAll("[data-uiclone-sec]")];
      const parents = new Set(secs.map((s) => s.parentElement));
      const out = [];
      for (const par of parents)
        for (const el of par.children) {
          if (el.hasAttribute("data-uiclone-sec") || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|LINK|META)$/.test(el.tagName)) continue;
          if (el.getBoundingClientRect().height > 0 || !el.children.length) continue;
          const cls = (el.getAttribute("class") || "").trim().split(/\s+/).filter(Boolean).slice(0, 4).join(".");
          out.push({ sel: el.tagName.toLowerCase() + (cls ? "." + cls : ""), html: el.outerHTML });
        }
      return out;
    });
    hidden.forEach((h, i) => write(`sections/hidden-${String(i).padStart(2, "0")}.html`, cleanHtml(h.html)));
    // Values JavaScript wrote after the server HTML: they are runtime state, not markup to copy.
    runtime = await p.evaluate((ssrHtml) => {
      const ssrDoc = new DOMParser().parseFromString(ssrHtml, "text/html");
      const ssrStyles = new Set([...ssrDoc.querySelectorAll("[style]")].map((e) => e.getAttribute("style")));
      const ssrHrefs = new Set([...ssrDoc.querySelectorAll("[href]")].map((e) => e.getAttribute("href")));
      const sig = (el) => el.tagName.toLowerCase() + (el.getAttribute("class") ? "." + String(el.getAttribute("class")).trim().split(/\s+/).slice(0, 3).join(".") : "");
      const sec = (el) => Number(el.closest("[data-uiclone-sec]")?.getAttribute("data-uiclone-sec") ?? -1);
      const styles = [...document.querySelectorAll("body [style]")]
        .filter((e) => !e.closest("svg") || e.tagName === "svg")
        .filter((e) => !ssrStyles.has(e.getAttribute("style")))
        .map((e) => ({ el: sig(e), sec: sec(e), style: e.getAttribute("style").slice(0, 160) }));
      const hrefs = [...document.querySelectorAll("body a[href]")]
        .filter((e) => e.getAttribute("href").includes("?") && !ssrHrefs.has(e.getAttribute("href")))
        .map((e) => ({ el: sig(e), sec: sec(e), href: e.getAttribute("href").slice(0, 200) }));
      const canvases = [...document.querySelectorAll("body canvas")].map((c) => ({ el: sig(c.parentElement || c), sec: sec(c), size: [c.width, c.height], attr: [c.getAttribute("width"), c.getAttribute("height")] }));
      return { styles: styles.slice(0, 200), hrefs: hrefs.slice(0, 100), canvases, counts: { styles: styles.length, hrefs: hrefs.length, canvases: canvases.length } };
    }, ssr);
    write("runtime.json", runtime);
  }
  return { state, dump, html, tokens, hidden, runtime };
}

const primary = await captureState(page, PRIMARY, "light", { primary: true });
log(`primary dump: ${primary.dump.nodes.length} elements, ${primary.dump.sections.length} sections`);

// UI the section split misses: fixed or sticky elements (floating buttons, banners, chat launchers) and widgets in
// closed shadow roots, whose content no querySelector, dump or compare can see.
const loose = { fixed: [], closedShadow: [] };
try {
  loose.fixed = await page.evaluate(() => {
    const out = [];
    const sig = (el) => el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + ((el.getAttribute("class") || "").trim() ? "." + el.getAttribute("class").trim().split(/\s+/).slice(0, 3).join(".") : "");
    for (const el of document.querySelectorAll("body *")) {
      const cs = getComputedStyle(el);
      if (cs.position !== "fixed" && cs.position !== "sticky") continue;
      if (el.parentElement && ["fixed", "sticky"].includes(getComputedStyle(el.parentElement).position)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4 || cs.visibility === "hidden" || cs.display === "none" || Number(cs.opacity) === 0) continue;
      out.push({ el: sig(el), position: cs.position, rect: [r.x, r.y, r.width, r.height].map(Math.round), z: cs.zIndex, inSection: !!el.closest("[data-uiclone-sec]"), text: (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60) });
    }
    return out.slice(0, 30);
  });
} catch (e) {
  log(`fixed-UI scan failed: ${e.message}`);
}
if (!env.shared) {
  try {
    const cdp = await page.context().newCDPSession(page);
    const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
    const hosts = [];
    const visit = (n) => {
      for (const sr of n.shadowRoots || []) {
        if (sr.shadowRootType === "closed") hosts.push([n, sr]);
        visit(sr);
      }
      for (const c of n.children || []) visit(c);
      if (n.contentDocument) visit(n.contentDocument);
    };
    visit(root);
    for (const [host, sr] of hosts.slice(0, 10)) {
      const i = loose.closedShadow.length;
      const html = (await Promise.all((sr.children || []).map((c) => cdp.send("DOM.getOuterHTML", { nodeId: c.nodeId }).then((x) => x.outerHTML, () => "")))).join("\n");
      // Where its content is on screen: the union of its elements' boxes in the viewport.
      const boxes = [];
      const walk = (n) => {
        if (boxes.length > 400) return;
        if (n.nodeType === 1) boxes.push(n.nodeId);
        for (const c of n.children || []) walk(c);
      };
      walk(sr);
      let box = null;
      for (const id of boxes) {
        const q = await cdp.send("DOM.getBoxModel", { nodeId: id }).catch(() => null);
        if (!q) continue;
        const xs = q.model.border.filter((_, k) => k % 2 === 0);
        const ys = q.model.border.filter((_, k) => k % 2 === 1);
        const [x0, y0, x1, y1] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
        if (x1 - x0 < 2 || y1 - y0 < 2 || x1 < 0 || y1 < 0 || x0 > PRIMARY || y0 > 900) continue;
        box = box ? [Math.min(box[0], x0), Math.min(box[1], y0), Math.max(box[2], x1), Math.max(box[3], y1)] : [x0, y0, x1, y1];
      }
      const attrs = Object.fromEntries((host.attributes || []).reduce((a, v, k, arr) => (k % 2 || v.startsWith("data-uiclone") ? a : [...a, [v, arr[k + 1]]]), []));
      const entry = { host: host.localName + (attrs.id ? "#" + attrs.id : ""), attrs, html: `shadow/${i}.html`, rect: box && box.map(Math.round) };
      write(entry.html, html);
      if (box) {
        const [x0, y0, x1, y1] = box;
        entry.shot = `shots/shadow-${i}.png`;
        await page.screenshot({ path: path.join(OUT, entry.shot), clip: { x: Math.max(0, x0 - 8), y: Math.max(0, y0 - 8), width: Math.min(PRIMARY, x1 - x0 + 16), height: y1 - y0 + 16 } }).catch(() => delete entry.shot);
      }
      loose.closedShadow.push(entry);
    }
    await cdp.detach().catch(() => {});
  } catch (e) {
    log(`shadow-root scan failed: ${e.message}`);
  }
}
write("loose-ui.json", loose);

// Fonts, assets and motion, from the primary page.
const fonts = await page.evaluate(() =>
  [...document.fonts].map((f) => ({ family: f.family.replace(/["']/g, ""), weight: f.weight, style: f.style, status: f.status, display: f.display })),
);
const faceSrc = [...cssText.matchAll(/@font-face\s*{([^}]*)}/g)].map((m) => ({
  family: (m[1].match(/font-family:\s*["']?([^;"']+)/) || [])[1],
  weight: (m[1].match(/font-weight:\s*([^;]+)/) || [])[1],
  src: [...m[1].matchAll(/url\(["']?([^)"']+)/g)].map((x) => x[1]).slice(0, 2),
}));
const assets = await page.evaluate(() => {
  const sec = (el) => Number(el.closest("[data-uiclone-sec]")?.getAttribute("data-uiclone-sec") ?? -1);
  const rect = (el) => {
    const r = el.getBoundingClientRect();
    return [Math.round(r.left + scrollX), Math.round(r.top + scrollY), Math.round(r.width), Math.round(r.height)];
  };
  const bg = new Set();
  for (const el of document.querySelectorAll("body *")) {
    const v = getComputedStyle(el).backgroundImage;
    if (v.includes("url(")) for (const m of v.matchAll(/url\("?([^")]+)/g)) bg.add(m[1]);
  }
  return {
    images: [...document.images].map((i) => ({ src: i.currentSrc || i.src, alt: i.alt, natural: [i.naturalWidth, i.naturalHeight], rect: rect(i), sec: sec(i), loading: i.loading })),
    videos: [...document.querySelectorAll("video")].map((v) => ({ src: v.currentSrc || v.src, poster: v.poster, autoplay: v.autoplay, loop: v.loop, muted: v.muted, rect: rect(v), sec: sec(v) })),
    canvases: [...document.querySelectorAll("canvas")].map((c) => ({ ctx: c.dataset.uicloneCtx || "?", size: [c.width, c.height], rect: rect(c), sec: sec(c), parent: c.parentElement?.className?.toString().slice(0, 80) })),
    iframes: [...document.querySelectorAll("iframe")].map((f) => ({ src: f.src, rect: rect(f), sec: sec(f) })),
    backgrounds: [...bg],
    inlineSvgs: document.querySelectorAll("svg").length,
  };
});
const motion = await page.evaluate(async () => {
  const sig = (el) => (el ? el.tagName.toLowerCase() + (el.getAttribute?.("class") ? "." + String(el.getAttribute("class")).trim().split(/\s+/).slice(0, 2).join(".") : "") : "?");
  const sec = (el) => Number(el?.closest?.("[data-uiclone-sec]")?.getAttribute("data-uiclone-sec") ?? -1);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const anims = new Map();
  const jsAnimated = new Map();
  const snap = () => {
    const m = new Map();
    for (const el of document.querySelectorAll("body *")) {
      const r = el.getBoundingClientRect();
      if (r.bottom < 0 || r.top > innerHeight || r.width < 1) continue;
      const cs = getComputedStyle(el);
      m.set(el, `${cs.transform}|${cs.opacity}|${el.getAttribute("style") || ""}|${Math.round(r.left)},${Math.round(r.top)}`);
    }
    return m;
  };
  const H = document.documentElement.scrollHeight;
  for (const f of [0, 0.15, 0.3, 0.45, 0.6, 0.75, 0.9]) {
    window.scrollTo(0, Math.round((H - innerHeight) * f));
    await sleep(450);
    for (const a of document.getAnimations()) {
      const t = a.effect?.target;
      const timing = a.effect?.getTiming?.() || {};
      const name = a.animationName || a.transitionProperty || a.id || "(web animation)";
      const key = `${a.constructor.name}|${name}|${sig(t)}`;
      if (!anims.has(key)) anims.set(key, { kind: a.constructor.name, name, target: sig(t), sec: sec(t), duration: timing.duration, delay: timing.delay, easing: timing.easing, iterations: timing.iterations, timeline: a.timeline?.constructor?.name, count: 0 });
      anims.get(key).count++;
    }
    const a = snap();
    await sleep(600);
    const b = snap();
    for (const [el, v] of b) {
      if (a.has(el) && a.get(el) !== v) {
        const k = sig(el);
        if (!jsAnimated.has(k)) jsAnimated.set(k, { target: k, sec: sec(el), sample: [a.get(el).slice(0, 120), v.slice(0, 120)] });
      }
    }
  }
  window.scrollTo(0, 0);
  await sleep(300);
  return { animations: [...anims.values()], jsAnimated: [...jsAnimated.values()].slice(0, 80) };
});
motion.keyframes = [...new Set([...cssText.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]))];
motion.scrollTimelines = (cssText.match(/animation-timeline\s*:[^;}]+/g) || []).filter((v, i, a) => a.indexOf(v) === i).slice(0, 20);
// Files the page references but didn't load at this width and theme: every font the stylesheets point at (other
// weights, scripts, a dark-mode face) and animation files named in the HTML or JS (e.g. a mobile-only Rive file).
const loaded = new Set(network.map((n) => n.url));
const extra = [];
const fetchTo = async (u, kind, from) => {
  if (loaded.has(u)) return;
  loaded.add(u);
  try {
    const res = await fetch(u, { headers: { "user-agent": "Mozilla/5.0 (ui-clone capture)" } });
    if (!res.ok) return extra.push({ url: u, from, status: res.status });
    const file = path.join(kind, fileName(u, ""));
    write(file, Buffer.from(await res.arrayBuffer()));
    extra.push({ url: u, from, file });
  } catch (e) {
    extra.push({ url: u, from, error: e.message });
  }
};
const cssFiles = [{ url, text: inlineCss }, ...network.filter((n) => n.file?.startsWith("css")).map((n) => ({ url: n.url, text: fs.readFileSync(path.join(OUT, n.file), "utf8") }))];
const fontRefs = new Map();
for (const c of cssFiles)
  for (const m of c.text.matchAll(/url\(\s*["']?([^"')]+\.(?:woff2?|ttf|otf|eot)(?:[?#][^"')]*)?)["']?\s*\)/gi)) {
    try {
      fontRefs.set(new URL(m[1], c.url).href, { css: c.url, ref: m[1] });
    } catch {}
  }
const animRefs = new Set();
const jsText = network.filter((n) => n.file?.startsWith("js")).map((n) => fs.readFileSync(path.join(OUT, n.file), "utf8"));
for (const t of [ssr, ...jsText])
  for (const m of t.matchAll(/["'`(]((?:https?:)?\/?[\w\-./%@]+\.(?:riv|lottie))(?=["'`)?#\\])/g)) {
    try {
      animRefs.add(new URL(m[1], url).href);
    } catch {}
  }
if (!args.cdp) {
  await pool([...fontRefs.keys()].slice(0, 200), 6, (u) => fetchTo(u, "fonts", fontRefs.get(u).css));
  await pool([...animRefs].slice(0, 60), 6, (u) => fetchTo(u, "assets", "html/js"));
}
const cssFontPaths = [...fontRefs.entries()].map(([u, v]) => ({ url: u, css: v.css, ref: v.ref, file: network.find((n) => n.url === u)?.file || extra.find((x) => x.url === u)?.file }));
write("fonts.json", { loaded: fonts, faces: faceSrc, files: network.filter((n) => n.type === "font").map((n) => ({ url: n.url, file: n.file })), referencedByCss: cssFontPaths });
write("assets.json", { ...assets, animationFiles: [...network.filter((n) => n.file?.startsWith("assets")).map((n) => ({ url: n.url, file: n.file })), ...extra.filter((x) => x.from === "html/js")] });
write("motion.json", motion);
write("network.json", network);
write("breakpoints.json", { breakpoints, widths, themes, darkRules, darkClassRules: darkClass });

// DOM terms for module indexing, from the primary page.
const domTerms = await page.evaluate(domTermsInPage);

// ---------- interaction probes ----------
async function probe(p, w) {
  const unguard = await guardNavigation(p);
  unguard();
  const startUrl = p.url();
  const listed = await p.evaluate(
    ({ maxHover, maxClick, root }) => {
      const scope = document.querySelector(root) || document.body;
      const visible = (el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width >= 4 && r.height >= 4 && cs.visibility !== "hidden" && cs.display !== "none" && !el.closest("[inert],[aria-hidden=true]");
      };
      const sig = (el) => el.tagName.toLowerCase() + "." + String(el.getAttribute("class") || "").trim().split(/\s+/).join(".");
      const label = (el) => (el.getAttribute("aria-label") || el.textContent || el.getAttribute("title") || "").replace(/\s+/g, " ").trim().slice(0, 50);
      const seen = new Map();
      const take = (el, kind) => {
        const s = kind + sig(el);
        const n = seen.get(s) || 0;
        if (n >= 2) return false;
        seen.set(s, n + 1);
        return true;
      };
      let i = 0;
      const tag = (el, kind) => {
        el.setAttribute("data-uiclone-probe", String(i));
        return { i: i++, kind, sel: sig(el).slice(0, 100), label: label(el), sec: Number(el.closest("[data-uiclone-sec]")?.getAttribute("data-uiclone-sec") ?? -1), aria: el.getAttribute("aria-expanded"), haspopup: el.getAttribute("aria-haspopup"), role: el.getAttribute("role") };
      };
      const hoverEls = [...scope.querySelectorAll("a[href],button,[role=button],[role=tab],[role=menuitem],[role=switch],summary,[aria-expanded],[aria-haspopup],input,select,textarea,label,[tabindex]:not([tabindex='-1'])")].filter(visible);
      const clickEls = [...scope.querySelectorAll("[aria-expanded],[aria-haspopup],[role=tab],[role=switch],[role=checkbox],summary,button,[role=button]")]
        .filter(visible)
        .filter((el) => !(el.tagName === "BUTTON" && (el.type === "submit" || el.closest("form"))) && !el.closest("a[href]") && !el.matches("a[href]"));
      const hover = hoverEls.filter((el) => take(el, "h")).slice(0, maxHover).map((el) => tag(el, "hover"));
      const click = clickEls.filter((el) => take(el, "c")).slice(0, maxClick).map((el) => tag(el, "click"));
      return { hover, click };
    },
    { maxHover, maxClick, root: args.root || "body" },
  );
  const snapStyles = (i) =>
    p.evaluate((i) => {
      const el = document.querySelector(`[data-uiclone-probe="${i}"]`);
      if (!el) return null;
      const els = [el, ...el.querySelectorAll("*")].slice(0, 25);
      return els.map((e) => {
        const cs = getComputedStyle(e);
        const r = e.getBoundingClientRect();
        return { sel: e.tagName.toLowerCase() + "." + String(e.getAttribute("class") || "").trim().split(/\s+/).slice(0, 2).join("."), c: cs.color, bg: cs.backgroundColor, op: cs.opacity, tf: cs.transform, bs: cs.boxShadow, bc: cs.borderTopColor, td: cs.textDecorationLine, ol: cs.outlineStyle + " " + cs.outlineColor, fl: cs.filter, cur: cs.cursor, tr: cs.transitionDuration + " " + cs.transitionTimingFunction, size: `${Math.round(r.width)}x${Math.round(r.height)}` };
      });
    }, i);
  const center = (i) =>
    p.evaluate(async (i) => {
      const el = document.querySelector(`[data-uiclone-probe="${i}"]`);
      if (!el) return null;
      el.scrollIntoView({ block: "center", inline: "center" });
      await new Promise((r) => setTimeout(r, 150));
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, expanded: el.getAttribute("aria-expanded") };
    }, i);
  const clearMut = () => p.evaluate(() => (window.__uicloneMut = []));
  const mutKey = (m) => `${m.t}|${m.el}|${m.a || ""}`;
  // What changes on its own (tickers, rotating copy, canvases) while nothing is touched, so probes can ignore it.
  const baseline = async (i) => {
    const a = await snapStyles(i);
    await clearMut();
    await p.waitForTimeout(350);
    const b = await snapStyles(i);
    const mut = await readMut();
    const keys = new Set(mut.map(mutKey));
    a?.forEach((x, k) => {
      for (const key of Object.keys(x)) if (b?.[k] && x[key] !== b[k][key]) keys.add(`style|${k}|${key}`);
    });
    return { styles: b, keys };
  };
  const readMut = () =>
    p.evaluate(() => {
      const m = window.__uicloneMut.filter((x) => !(x.t === "attr" && x.a.startsWith("data-uiclone")));
      window.__uicloneMut = [];
      return m;
    });
  const setActive = (i) => p.evaluate((i) => (window.__uicloneActive = i), i);
  // Elements that became visible because of the action, outermost only (menus, panels, popovers).
  const markVisible = () => p.evaluate(() => (window.__uicloneVis = new Set([...document.querySelectorAll("body *")].filter((e) => e.checkVisibility({ opacityProperty: true, visibilityProperty: true })))));
  const newlyVisible = () =>
    p.evaluate(() => {
      const fresh = [...document.querySelectorAll("body *")].filter((e) => {
        if (window.__uicloneVis.has(e) || !e.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
        const r = e.getBoundingClientRect();
        return r.width * r.height >= 1500;
      });
      return fresh
        .filter((e) => !fresh.some((o) => o !== e && o.contains(e)))
        .slice(0, 5)
        .map((e) => {
          const r = e.getBoundingClientRect();
          return { sel: e.tagName.toLowerCase() + "." + String(e.getAttribute("class") || "").trim().split(/\s+/).slice(0, 3).join("."), role: e.getAttribute("role"), rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)], text: e.textContent.replace(/\s+/g, " ").trim().slice(0, 90) };
        });
    });
  // Learn what changes on its own across the page (tickers, rotating copy, counters) before probing.
  const globalNoise = new Set();
  const H = await p.evaluate(() => document.documentElement.scrollHeight - innerHeight);
  for (const f of [0, 0.2, 0.4, 0.6, 0.8, 1]) {
    await p.evaluate((y) => window.scrollTo(0, y), Math.round(H * f));
    await markVisible();
    await clearMut();
    await p.waitForTimeout(1500);
    for (const m of await readMut()) globalNoise.add(mutKey(m));
    for (const v of await newlyVisible()) globalNoise.add("vis|" + v.sel);
  }
  const results = [];
  for (const h of listed.hover) {
    const c = await center(h.i);
    if (!c) continue;
    await p.mouse.move(1, 1);
    await p.waitForTimeout(120);
    const { styles: before, keys: noise } = await baseline(h.i);
    await setActive(h.i);
    await markVisible();
    await clearMut();
    await p.mouse.move(c.x, c.y);
    await p.waitForTimeout(400);
    const after = await snapStyles(h.i);
    const shown = (await newlyVisible()).filter((v) => !globalNoise.has("vis|" + v.sel));
    const mut = (await readMut()).filter((m) => m.in && !noise.has(mutKey(m)) && !globalNoise.has(mutKey(m)));
    const changes = [];
    before?.forEach((b, k) => {
      const a = after?.[k];
      if (!a) return;
      for (const key of Object.keys(b)) if (key !== "sel" && key !== "tr" && b[key] !== a[key] && !noise.has(`style|${k}|${key}`)) changes.push(`${k ? b.sel + " " : ""}${key}: ${b[key]} → ${a[key]}`);
    });
    if (changes.length || mut.length || shown.length) results.push({ ...h, width: w, transition: before?.[0]?.tr, cursor: before?.[0]?.cur, changes: changes.slice(0, 12), mutations: mut.slice(0, 12), open: shown });
    await p.mouse.move(1, 1);
  }
  for (const cl of listed.click) {
    const c = await center(cl.i);
    if (!c) continue;
    const { keys: noise } = await baseline(cl.i);
    await setActive(cl.i);
    await markVisible();
    await clearMut();
    await p.mouse.click(c.x, c.y);
    await p.waitForTimeout(550);
    const mut = (await readMut()).filter((m) => !noise.has(mutKey(m)) && !globalNoise.has(mutKey(m)));
    const shown = (await newlyVisible()).filter((v) => !globalNoise.has("vis|" + v.sel));
    const added = shown;
    const after = await p.evaluate((i) => document.querySelector(`[data-uiclone-probe="${i}"]`)?.getAttribute("aria-expanded"), cl.i);
    let shot;
    if (mut.length || added.length) {
      shot = `shots/probes/${w}-${String(cl.i).padStart(3, "0")}.jpg`;
      await p.screenshot({ path: path.join(OUT, shot), type: "jpeg", quality: 70 }).catch(() => (shot = undefined));
    }
    if (mut.length || added.length) results.push({ ...cl, width: w, expanded: `${c.expanded} → ${after}`, mutations: mut.slice(0, 15), open: added, shot });
    // Restore: Escape, then toggle back if it is still open, then undo any URL change.
    await p.keyboard.press("Escape");
    await p.waitForTimeout(250);
    if ((await p.evaluate((i) => document.querySelector(`[data-uiclone-probe="${i}"]`)?.getAttribute("aria-expanded"), cl.i)) === "true") {
      const c2 = await center(cl.i);
      if (c2) await p.mouse.click(c2.x, c2.y);
      await p.waitForTimeout(300);
    }
    if (p.url() !== startUrl) await p.goto(startUrl, { waitUntil: "load" }).catch(() => {});
  }
  await setActive(null);
  // A change that shows up for many unrelated probes is background activity, not a reaction.
  const freq = new Map();
  for (const r of results) for (const k of new Set(r.mutations.filter((m) => !m.in).map(mutKey))) freq.set(k, (freq.get(k) || 0) + 1);
  for (const r of results) for (const k of new Set((r.open || []).map((v) => "vis|" + v.sel))) freq.set(k, (freq.get(k) || 0) + 1);
  for (const r of results) {
    r.mutations = r.mutations.filter((m) => m.in || (freq.get(mutKey(m)) || 0) < 3);
    r.open = (r.open || []).filter((v) => (freq.get("vis|" + v.sel) || 0) < 3);
  }
  // Elements that change on their own (rotating copy, counters, carousels): candidates for compare.mjs --ignore.
  const background = [...globalNoise].map((k) => k.split("|")[1]).filter((el) => el && /^[a-z][\w-]*(#[\w-]+)?\.[^.]/.test(el) && !/^(style|script|link|meta)\b/.test(el));
  return { listed: listed.hover.length + listed.click.length, results: results.filter((r) => r.mutations.length || r.changes?.length || r.open?.length), background: [...new Set(background)].map((el) => ({ el, width: w })) };
}

// ---------- other widths and themes ----------
const combos = [];
for (const scheme of themes) for (const w of widths) if (!(w === PRIMARY && scheme === "light")) combos.push({ w, scheme });
const states = [primary.state];
const tokensByTheme = { light: primary.tokens };
let probes = { listed: 0, results: [], background: [] };
const smallest = Math.min(...widths);
const tasks = [
  ...combos.map((c) => async () => {
    const p = await newPage(env, { width: c.w, scheme: c.scheme, storage, init, seed: 1 });
    try {
      await loadAndSettle(p, url);
      const r = await captureState(p, c.w, c.scheme);
      states.push(r.state);
      if (c.w === PRIMARY) tokensByTheme[c.scheme] = r.tokens;
      // The narrowest width's hydrated DOM too: markup that only exists there (mobile nav, drawers) is in it.
      if (c.w === smallest && c.scheme === "light") write(`html/dom-${c.w}-light.html`, r.html);
      if (!args["no-probe"] && c.w === smallest && c.scheme === "light") {
        const pr = await probe(p, c.w);
        probes.listed += pr.listed;
        probes.results.push(...pr.results);
        probes.background.push(...pr.background);
        log(`probes at ${c.w}: ${pr.results.length} reactive of ${pr.listed}`);
      }
      log(`${c.w} ${c.scheme}: ${r.dump.nodes.length} elements, height ${r.dump.height}`);
    } catch (e) {
      log(`${c.w} ${c.scheme} failed: ${e.message}`);
    } finally {
      await closePage(p).catch((e) => log(e.message));
    }
  }),
  async () => {
    if (args["no-probe"]) return;
    const pr = await probe(page, PRIMARY);
    probes.listed += pr.listed;
    probes.results.push(...pr.results);
    probes.background.push(...pr.background);
    log(`probes at ${PRIMARY}: ${pr.results.length} reactive of ${pr.listed}`);
  },
];
await pool(tasks, 4, (fn) => fn());
await closePage(page).catch((e) => log(e.message));
await closeBrowser(env).catch((e) => log(e.message));
states.sort((a, b) => (a.scheme === b.scheme ? a.width - b.width : a.scheme.localeCompare(b.scheme)));
write("tokens.json", tokensByTheme);
write("interactions.json", probes);
write("states.json", states);

// ---------- JS: split into modules and index against the DOM ----------
let modIndex = [];
let nextRefs = [];
if (!args["no-js"]) {
  const vocab = buildVocab(domTerms);
  const seenMods = new Set();
  for (const n of network.filter((x) => x.file?.startsWith("js"))) {
    const code = fs.readFileSync(path.join(OUT, n.file), "utf8");
    if (code.length > 8e6) continue;
    const { modules } = splitChunk(code, path.basename(n.file, ".js"));
    for (const m of modules) {
      if (seenMods.has(m.id)) continue;
      seenMods.add(m.id);
      const file = `modules/${String(m.id).replace(/[^\w.-]/g, "_").slice(-80)}.js`;
      write(file, m.src);
      const sc = scoreModule(m, vocab);
      modIndex.push({ id: m.id, file, chunk: n.file, bytes: m.bytes, libs: detectLibs(m.src), ...sc });
    }
  }
  // Third-party scripts (chat widgets, analytics, consent) match the page's words too; rank the site's own first.
  const host = new URL(url).hostname.replace(/^www\./, "");
  const own = (chunk) => {
    const u = network.find((x) => x.file === chunk)?.url;
    try {
      // Same site, or the framework's own build output served from a CDN.
      return !u || new URL(u).hostname.replace(/^www\./, "").endsWith(host) || /\/_next\/static\/|\/_nuxt\/|\/_astro\//.test(u);
    } catch {
      return true;
    }
  };
  for (const m of modIndex) if (!own(m.chunk)) (m.thirdParty = true), (m.score = Math.round(m.score * 0.25 * 10) / 10);
  modIndex.sort((a, b) => b.score - a.score);
  write("modules.json", modIndex);
  // Next.js App Router: the flight payload names every client component and the module it lives in.
  const flight = [...ssr.matchAll(/self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g)]
    .map((m) => {
      try {
        return JSON.parse(`"${m[1]}"`);
      } catch {
        return "";
      }
    })
    .join("");
  if (flight) {
    write("next/flight.txt", flight);
    // Every client component, whether this page renders it, and the props the server passed it.
    nextRefs = parseFlight(flight).map((r) => ({ ...r, file: seenMods.has(r.module) ? `modules/${r.module}.js` : null }));
    write("next/client-refs.json", nextRefs);
  }
}

// ---------- SUMMARY.md ----------
// "span.flex.text-[#fff].dark:block" → "span.flex.text-\\[\\#fff\\].dark\\:block", usable in querySelectorAll and --ignore.
const cssSel = (sig) => {
  const [tag, ...cls] = sig.split(/\.(?!\d)/);
  return tag + cls.filter(Boolean).map((c) => "." + c.replace(/([^\w-])/g, "\\$1")).join("");
};
const libsSeen = [...new Set(modIndex.flatMap((m) => m.libs))];
// Ignore candidates that are bare visibility utilities (sr-only, hidden…) would hide unrelated stable content
// everywhere they're used; leave those out. Repeated components (counter digits, logo slots) are fine to ignore.
const UTILITY_ONLY = /^(sr-only|visually-hidden|screen-reader-only|hidden|invisible|block|flex|relative|absolute)$/;
const ignoreSuggest = [...new Set(probes.background.map((b) => b.el))]
  .filter((sig) => {
    const cls = sig.split(/\.(?!\d)/).slice(1).filter(Boolean);
    return cls.length && !cls.every((c) => UTILITY_ONLY.test(c));
  })
  .map(cssSel)
  .slice(0, 15);
const framework = [
  ssr.includes("__next_f") || ssr.includes("__NEXT_DATA__") ? "Next.js" : null,
  network.some((n) => n.file?.startsWith("js") && fs.readFileSync(path.join(OUT, n.file), "utf8").includes("TURBOPACK")) ? "Turbopack" : null,
  /\b(sm|md|lg|xl):[\w-[\]]+/.test(primary.html) ? "Tailwind-style classes" : null,
  ...libsSeen.filter((l) => l !== "react"),
].filter(Boolean);
const statesByKey = new Map(states.map((s) => [s.tag, s]));
const secRows = primary.dump.sections.map((s) => {
  const cells = widths.map((w) => {
    const st = statesByKey.get(`${w}-light`);
    const m = st?.sections.find((x) => x.i === s.i) || st?.sections[s.i];
    return m ? `${m.h}` : "–";
  });
  return `| ${s.i} | \`${s.sel.slice(0, 50)}\` | ${s.label.slice(0, 50).replace(/\|/g, "/")} | ${cells.join(" | ")} |`;
});
const darkSame = themes.includes("dark") && statesByKey.get(`${PRIMARY}-dark`)?.bodyBg === primary.state.bodyBg && statesByKey.get(`${PRIMARY}-dark`)?.htmlClass === primary.state.htmlClass;
const colorTokens = Object.entries(primary.tokens.html).filter(([, v]) => /^(#|rgb|hsl|oklch|oklab|color\()/.test(v));
const fmtAnim = (a) => `${a.kind === "CSSAnimation" ? "css" : a.kind === "CSSTransition" ? "transition" : "waapi"} \`${a.name}\` on \`${a.target}\` (sec ${a.sec}) ${a.duration}ms ${a.easing || ""}${a.iterations === Infinity ? " infinite" : ""}${a.timeline && a.timeline !== "DocumentTimeline" ? " " + a.timeline : ""}`;
const fmtProbe = (r) =>
  r.kind === "hover"
    ? `- hover \`${r.sel.slice(0, 60)}\` "${r.label}" (sec ${r.sec}, ${r.width}px, ${r.transition}): ${[r.open.length ? "shows " + r.open.map((o) => o.role || o.sel).join(", ") : "", ...r.changes.slice(0, 3), ...r.mutations.slice(0, 2).map((m) => m.t + " " + m.el + (m.a ? " " + m.a + "=" + m.v : ""))].filter(Boolean).join("; ").slice(0, 240)}`
    : `- click \`${r.sel.slice(0, 60)}\` "${r.label}" (sec ${r.sec}, ${r.width}px, aria-expanded ${r.expanded}): ${r.open.map((o) => o.role || o.sel).join(", ") || r.mutations.slice(0, 3).map((m) => m.t + " " + m.el + (m.a ? " " + m.a + "=" + m.v : "")).join("; ")}${r.shot ? ` → ${r.shot}` : ""}`.slice(0, 300);
const summary = `# Capture: ${url}

Captured ${new Date().toISOString()} in ${((Date.now() - t0) / 1000).toFixed(0)}s. Title: "${primary.dump.title}". Stack hints: ${framework.join(", ") || "none detected"}.

Read this file first. Everything else is on disk; open only what the section you're building needs.

## Viewports

Breakpoints in the CSS (min/max-width, count of rules): ${breakpoints.map((b) => `${b.q}×${b.n}`).join(", ") || "none"}.
Captured widths ${widths.join(", ")} × themes ${themes.join(", ")}.${darkSame ? "\n**Dark capture looks identical to light**: the theme is probably set by a class or saved setting, not the OS. Re-run with `--init` that sets it (e.g. `localStorage.setItem('theme','dark')`)." : ""}

| state | page height | visible elements |
|---|---|---|
${states.map((s) => `| ${s.tag} | ${s.height} | ${s.nodes} |`).join("\n")}

## Sections (heights per width, light)

| # | element | label | ${widths.join(" | ")} |
|---|---|---|${widths.map(() => "---").join("|")}|
${secRows.join("\n")}

Per-section HTML (${PRIMARY}px, light): \`sections/NN.html\` (NN is the # above). Per-section screenshots: \`shots/sections/<width>-<theme>-NN.jpg\`.
${primary.hidden.length ? `**Hidden at ${PRIMARY}px** (shown at other widths; markup in \`sections/hidden-NN.html\` and \`html/dom-${smallest}-light.html\`): ${primary.hidden.map((h, i) => `${i} \`${h.sel.slice(0, 70)}\``).join(", ")}.` : ""}

${loose.fixed.some((f) => !f.inSection) || loose.closedShadow.length ? `**Outside the sections** (\`loose-ui.json\`; easy to miss, since no section file holds them):
${loose.fixed.filter((f) => !f.inSection).map((f) => `- ${f.position} \`${f.el.slice(0, 70)}\` at ${f.rect.join(",")}${f.text ? ` "${f.text}"` : ""}`).join("\n")}
${loose.closedShadow.map((c) => `- closed shadow root on \`<${c.host}>\`${c.rect ? ` at ${c.rect.join(",")}` : " (nothing on screen at load)"}: its content is invisible to querySelector, the DOM dumps and compare.mjs, so compare can't check it. Markup: \`${c.html}\`${c.shot ? `, screenshot \`${c.shot}\`` : ""}. Usually a third-party widget: rebuild what shows as a static stand-in, or skip it.`).join("\n")}

` : ""}**Runtime state in the hydrated DOM** (\`runtime.json\`): ${primary.runtime.counts.styles} inline styles and ${primary.runtime.counts.hrefs} link URLs were written by JavaScript after the server HTML (measured sizes, animation frames, tracking ids), and ${primary.runtime.counts.canvases} canvases have sizes set at runtime. Don't copy these as markup: port the component that writes them, and strip per-visit ids from URLs.

## Design tokens

${Object.keys(primary.tokens.html).length} custom properties on :root (${colorTokens.length} colors)${themes.includes("dark") ? `, dark theme changes ${Object.entries(tokensByTheme.dark?.html || {}).filter(([k, v]) => primary.tokens.html[k] !== v).length}` : ""}. Body background ${primary.state.bodyBg}. Full list: \`tokens.json\`.

## Fonts

${[...new Map(fonts.filter((f) => f.status === "loaded").map((f) => [f.family, f])).values()].map((f) => `\`${f.family}\``).join(", ") || "none loaded"}; ${network.filter((n) => n.type === "font").length + extra.filter((x) => x.file?.startsWith("fonts")).length} font files in \`fonts/\`, including ${extra.filter((x) => x.file?.startsWith("fonts")).length} the CSS references but this load didn't use; \`fonts.json\` → \`referencedByCss\` maps each CSS \`url()\` to its file, so a reused stylesheet's relative font paths can be hosted as-is (check each font's license before shipping it). \`@font-face\` sources: \`fonts.json\`.

## Assets

${assets.images.length} images, ${assets.videos.length} videos, ${assets.backgrounds.length} CSS background images, ${assets.inlineSvgs} inline SVGs, ${assets.iframes.length} iframes, ${network.filter((n) => n.file?.startsWith("assets")).length} animation files (Rive, Lottie, WASM) in \`assets/\`.
Canvases: ${assets.canvases.map((c) => `${c.ctx} ${c.rect[2]}×${c.rect[3]} (sec ${c.sec})`).join(", ") || "none"}. Details: \`assets.json\`.

## Motion

${motion.animations.length} running animations/transitions seen while scrolling; ${motion.jsAnimated.length} elements moved by JS (style or transform changed between samples); ${motion.keyframes.length} @keyframes in CSS${motion.scrollTimelines.length ? `; scroll-driven: ${motion.scrollTimelines.slice(0, 4).join("; ")}` : ""}.
${motion.animations.slice(0, 15).map((a) => "- " + fmtAnim(a)).join("\n")}
${motion.jsAnimated.length ? `JS-animated: ${motion.jsAnimated.slice(0, 12).map((j) => `\`${j.target}\` (sec ${j.sec})`).join(", ")}` : ""}
Details: \`motion.json\`.

## Interactions (headless probes at ${[...new Set([PRIMARY, smallest])].join(" and ")}px)

${probes.results.length} of ${probes.listed} probed elements reacted. Hover states and opened panels are in \`interactions.json\`; screenshots of opened states in \`shots/probes/\`.
${probes.results.filter((r) => r.kind === "click").slice(0, 25).map(fmtProbe).join("\n")}
${probes.results.filter((r) => r.kind === "hover").slice(0, 15).map(fmtProbe).join("\n")}

${ignoreSuggest.length ? `Changes on its own (rotating copy, counters, carousels; candidates for \`compare.mjs --ignore\`): \`${ignoreSuggest.join(",")}\`.\n\n` : ""}Probes cover hover and click only. Still check by hand: keyboard, drag and swipe, typing and validation, timing of motion, and anything behind a login or a form submit.

## JavaScript

${network.filter((n) => n.file?.startsWith("js")).length} scripts split into ${modIndex.length} modules in \`modules/\` (parsed, never run). Libraries seen: ${libsSeen.join(", ") || "none"}.${nextRefs.length ? `\n\nNext.js client components rendered on this page (props the server passed each one: \`next/client-refs.json\`): ${nextRefs.filter((r) => r.rendered).map((r) => `\`${r.export}\`${r.rendered > 1 ? ` ×${r.rendered}` : ""} → ${r.file ? `\`${r.file}\`` : `module ${r.module} (not downloaded)`}`).join(", ")}.${nextRefs.some((r) => !r.rendered) ? ` Referenced but not rendered here (skip them): ${nextRefs.filter((r) => !r.rendered).map((r) => `\`${r.export}\`${r.onlyIn ? ` (only in ${r.onlyIn.join("/")})` : ""}`).join(", ")}.` : ""}` : ""}
To read data, icons or markup out of a module without running it: \`node <this skill>/scripts/extract.mjs modules/<id>.js\`.
Modules that contain this page's copy or class names, best match first (\`modules.json\` has all):

| module | KB | sections | libs | matched |
|---|---|---|---|---|
${modIndex.filter((m) => m.score >= 2).slice(0, 30).map((m) => `| \`${m.file}\` | ${(m.bytes / 1024).toFixed(1)} | ${m.sections.map((s) => s.s).join(",")} | ${m.libs.filter((l) => l !== "react").join(",")} | ${m.terms.slice(0, 3).map((t) => JSON.stringify(t.slice(0, 40))).join(", ")} |`).join("\n")}

## Files

- \`html/ssr.html\` server HTML; \`html/dom-${PRIMARY}-light.html\` and \`html/dom-${smallest}-light.html\` hydrated DOM (scripts removed); \`sections/NN.html\` per section, \`sections/hidden-NN.html\` for parts hidden at ${PRIMARY}px; \`runtime.json\` values JavaScript wrote at load.
- \`tree/<width>-<theme>.txt\` one line per visible element: page position, size, style id and key styles; \`.json\` has the full style table.
- \`shots/<width>-<theme>.jpg\` full page; \`shots/sections/\` per section; \`shots/probes/\` opened states.
- \`css/\` every stylesheet; \`tokens.json\`, \`fonts.json\`, \`assets.json\`, \`motion.json\`, \`interactions.json\`, \`breakpoints.json\`, \`network.json\`.
- \`js/\` raw scripts, \`modules/\` split and formatted, \`modules.json\` index${nextRefs.length ? ", `next/` flight payload and client component map" : ""}.
`;
write("SUMMARY.md", summary);
status("done", { states: states.length, sections: primary.dump.sections.length, interactions: probes.results.length, modules: modIndex.length });
console.log(`${path.join(OUT, "SUMMARY.md")}  (${((Date.now() - t0) / 1000).toFixed(0)}s, ${states.length} states, ${primary.dump.sections.length} sections, ${probes.results.length} interactions, ${modIndex.length} modules)`);
