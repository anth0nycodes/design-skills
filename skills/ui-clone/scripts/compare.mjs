#!/usr/bin/env node
// Compare a clone against the live page at every width and theme, headless, and report only real differences.
// The live page is loaded twice: anything that differs between those two loads (random content, counters,
// running animations) is noise and is left out. Shifts inherited from a parent are reported once, at the parent.
import fs from "node:fs";
import path from "node:path";
import { openBrowser, closeBrowser, newPage, closePage, loadAndSettle, pool, parseArgs } from "./lib/browser.mjs";
import { dumpPage } from "./lib/dom.mjs";

const HELP = `Usage: node compare.mjs --live <url> --clone <url> [options]

  --capture <dir>      read widths and themes from a capture.mjs folder
  --widths <list>      e.g. 375,768,1024,1440 (default 375,768,1024,1440 or the capture's)
  --themes <list>      light,dark (default light or the capture's)
  --root <selector>    compare only this part (both pages); --clone-root to use a different one in the clone
  --ignore <selector>  leave these out of the comparison, e.g. "iframe,.ad-slot"
  --tol <px>           position and size tolerance (default 2)
  --max <n>            issues listed per state in report.md (default 25)
  --before <js|file>   run in both pages after load, before measuring (open a menu, pick a tab, scroll)
  --init <js|file>     script to run before each page's own scripts
  --storage <file>     Playwright storage state (cookies, localStorage) for logged-in pages
  --timeout <s>        give up on one state after this many seconds and move on (default 180)
  --parallel <n>       states measured at once (default 2; use 1 against a slow dev server)
  --out <dir>          report folder (default .ui-clone/compare)

Compare against a production build (next build && next start) when you can: a dev server compiles on
request and can stall under four parallel page loads. Run one compare at a time.`;

const args = parseArgs(process.argv.slice(2), { flags: ["help"] });
if (!args.live || !args.clone || args.help) {
  console.log(HELP);
  process.exit(args.help ? 0 : 1);
}
const OUT = path.resolve(args.out || path.join(".ui-clone", "compare"));
fs.mkdirSync(path.join(OUT, "shots"), { recursive: true });
const cap = args.capture ? JSON.parse(fs.readFileSync(path.join(args.capture, "breakpoints.json"), "utf8")) : null;
const widths = args.widths?.split(",").map(Number) || cap?.widths || [375, 768, 1024, 1440];
const themes = args.themes?.split(",") || cap?.themes || ["light"];
const TOL = Number(args.tol ?? 2);
const MAX = Number(args.max ?? 25);
const STATE_TIMEOUT = Number(args.timeout ?? 180) * 1000;
const PARALLEL = Math.max(1, Number(args.parallel ?? 2));
const readJs = (v) => (v && fs.existsSync(v) ? fs.readFileSync(v, "utf8") : v);
const init = readJs(args.init);
const before = readJs(args.before);
const COMPARE = ["c", "bg", "bgi", "fs", "fw", "ff", "lh", "ls", "tt", "ta", "br", "op", "bs", "bw", "bc", "d", "tf", "fl", "bdf"];
const t0 = Date.now();

const sig = (n) => `${n.tag}|${n.text || ""}|${n.src ? n.src.split("/").pop().split("?")[0] : ""}|${n.a?.["aria-label"] || ""}`;
const norm = (k, v) => {
  if (v == null) return "";
  if (k === "ff") return v.toLowerCase();
  if (k === "bgi") return v.replace(/url\("?([^")]*)"?\)/g, (_, u) => `url(${u.split("/").pop().split("?")[0]})`);
  return v;
};

// Order-preserving alignment by signature with a bounded look-ahead, so one missing element doesn't derail the rest.
function align(A, B, K = 80) {
  const pairs = [];
  let i = 0;
  let j = 0;
  const sa = A.map(sig);
  const sb = B.map(sig);
  while (i < A.length && j < B.length) {
    if (sa[i] === sb[j]) {
      pairs.push([i++, j++]);
      continue;
    }
    let found = null;
    for (let k = 1; k <= K && !found; k++) {
      if (j + k < B.length && sa[i] === sb[j + k]) found = ["b", k];
      else if (i + k < A.length && sa[i + k] === sb[j]) found = ["a", k];
    }
    if (found?.[0] === "b") j += found[1];
    else if (found?.[0] === "a") i += found[1];
    else {
      i++;
      j++;
    }
  }
  return pairs;
}

const parents = (nodes) => {
  const out = new Array(nodes.length).fill(-1);
  const stack = [];
  nodes.forEach((n, i) => {
    while (stack.length && nodes[stack[stack.length - 1]].d >= n.d) stack.pop();
    out[i] = stack.length ? stack[stack.length - 1] : -1;
    stack.push(i);
  });
  return out;
};

function diffNodes(a, sa, b, sb) {
  const geo = { dx: b.x - a.x, dy: b.y - a.y, dw: b.w - a.w, dh: b.h - a.h };
  const styles = [];
  for (const k of COMPARE) {
    const va = norm(k, sa[k]);
    const vb = norm(k, sb[k]);
    if (va !== vb) styles.push([k, sa[k] ?? "–", sb[k] ?? "–"]);
  }
  return { geo, styles };
}

// One state, with a watchdog: a page that never settles (a stuck request, a stalled dev server) fails that state
// only, after STATE_TIMEOUT, and is retried once; the other states and the report are kept.
async function run(combo) {
  const tag = `${combo.w}-${combo.scheme}`;
  let last;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const open = new Set();
    let timer;
    try {
      const measuring = measure(combo, open);
      measuring.catch(() => {}); // if the watchdog wins, this one's later failure is expected
      const result = await Promise.race([
        measuring,
        new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`timed out after ${STATE_TIMEOUT / 1000}s`)), STATE_TIMEOUT))),
      ]);
      clearTimeout(timer);
      done.push(result);
      writeReport();
      return result;
    } catch (e) {
      clearTimeout(timer);
      last = e;
      console.error(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${tag}: attempt ${attempt} failed: ${e.message.split("\n")[0]}`);
      // Close what the attempt left open. Closes are bounded; if one still doesn't return, the browser is wedged
      // (a renderer stuck in a WebGL or WASM loop): start a fresh one for the remaining states.
      const closed = await Promise.all([...open].map((p) => closePage(p).then(() => true, () => false)));
      if (closed.includes(false) && !env.shared) {
        console.error(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${tag}: a page wouldn't close; relaunching the browser`);
        const old = env;
        env = await openBrowser({ cdp: args.cdp });
        closeBrowser(old).catch(() => {});
      }
    }
  }
  const failed = { tag, error: last.message.split("\n")[0] };
  done.push(failed);
  writeReport();
  return failed;
}

async function measure({ w, scheme }, open) {
  const tag = `${w}-${scheme}`;
  const opts = { width: w, scheme, init, storage: args.storage, seed: 1 };
  const dumpOf = async (url, root, shot, { seed = 1, wait = 0 } = {}) => {
    const p = await newPage(env, { ...opts, seed });
    open.add(p);
    try {
      await loadAndSettle(p, url);
      if (before) {
        await p.evaluate(`(async () => { ${before} })()`);
        await p.waitForTimeout(700);
      }
      if (wait) await p.waitForTimeout(wait);
      const d = await p.evaluate(dumpPage, { root: root || "body", skip: args.ignore || "" });
      if (shot) await p.screenshot({ path: path.join(OUT, "shots", `${tag}-${shot}.jpg`), fullPage: true, type: "jpeg", quality: 65 }).catch(() => {});
      return d;
    } finally {
      open.delete(p);
      await closePage(p).catch(() => {});
    }
  };
  const cloneRoot = args["clone-root"] || args.root;
  const [A, A2, C, C2] = await Promise.all([
    dumpOf(args.live, args.root, "live"),
    dumpOf(args.live, args.root, null, { seed: 2, wait: 2500 }),
    dumpOf(args.clone, cloneRoot, "clone"),
    dumpOf(args.clone, cloneRoot, null, { seed: 2, wait: 2500 }),
  ]);
  if (A.error || C.error) return { tag, error: A.error || C.error };

  // Noise: whatever differs between two loads of the same page (random picks, counters, running animations).
  const unstableOf = (X, X2) => {
    const out = new Set(X.nodes.map((_, i) => i));
    for (const [i, j] of align(X.nodes, X2.nodes)) {
      const d = diffNodes(X.nodes[i], X.styles[X.nodes[i].s], X2.nodes[j], X2.styles[X2.nodes[j].s]);
      const g = d.geo;
      if (Math.max(Math.abs(g.dx), Math.abs(g.dy), Math.abs(g.dw), Math.abs(g.dh)) <= TOL && !d.styles.length) out.delete(i);
    }
    return out;
  };
  const unstable = unstableOf(A, A2);
  const cUnstable = unstableOf(C, C2);

  const pairs = align(A.nodes, C.nodes);
  // Second pass: leftovers with the same tag in the same place are the same element (e.g. an image served from another URL).
  {
    const taken = new Set(pairs.map(([, j]) => j));
    const doneA = new Set(pairs.map(([i]) => i));
    const byRect = new Map();
    C.nodes.forEach((c, j) => !taken.has(j) && byRect.set(`${c.tag}|${c.x}|${c.y}|${c.w}|${c.h}`, j));
    A.nodes.forEach((a, i) => {
      if (doneA.has(i)) return;
      const j = byRect.get(`${a.tag}|${a.x}|${a.y}|${a.w}|${a.h}`);
      if (j != null) {
        pairs.push([i, j]);
        byRect.delete(`${a.tag}|${a.x}|${a.y}|${a.w}|${a.h}`);
      }
    });
    pairs.sort((x, y) => x[0] - y[0]);
  }
  const aToC = new Map(pairs);
  const cMatched = new Set(pairs.map(([, j]) => j));
  const pa = parents(A.nodes);
  const pc = parents(C.nodes);
  const issues = [];
  const deltas = new Map();
  for (const [i, j] of pairs) {
    const a = A.nodes[i];
    const c = C.nodes[j];
    const { geo, styles } = diffNodes(a, A.styles[a.s], c, C.styles[c.s]);
    deltas.set(i, geo);
    if (unstable.has(i) || cUnstable.has(j)) continue;
    const pd = deltas.get(pa[i]) || { dx: 0, dy: 0 };
    const ownMove = Math.abs(geo.dx - pd.dx) > TOL || Math.abs(geo.dy - pd.dy) > TOL;
    const ownSize = Math.abs(geo.dw) > TOL || Math.abs(geo.dh) > TOL;
    // Report a size change once: skip it when the parent changed size by the same amount.
    const parentSameSize = pa[i] >= 0 && deltas.has(pa[i]) && Math.abs(deltas.get(pa[i]).dw - geo.dw) <= TOL && Math.abs(deltas.get(pa[i]).dh - geo.dh) <= TOL && (geo.dw || geo.dh);
    const parts = [];
    if (ownSize && !parentSameSize) parts.push(`size ${a.w}×${a.h} → ${c.w}×${c.h}`);
    if (ownMove) parts.push(`moved ${geo.dx - pd.dx >= 0 ? "+" : ""}${geo.dx - pd.dx},${geo.dy - pd.dy >= 0 ? "+" : ""}${geo.dy - pd.dy} relative to parent`);
    for (const [k, va, vb] of styles) parts.push(`${k} ${String(va).slice(0, 60)} → ${String(vb).slice(0, 60)}`);
    if (parts.length) issues.push({ kind: "differs", sec: a.sec, y: a.y, live: `${a.sel} "${a.text || ""}" [${a.x},${a.y},${a.w},${a.h}]`, clone: `${c.sel} [${c.x},${c.y},${c.w},${c.h}]`, parts });
  }
  // Missing in the clone (outermost only), and extra in the clone (outermost only). Empty 1×1 nodes (injected
  // third-party roots, tracking pixels) aren't reported; pass --ignore for anything else you left out on purpose.
  const invisible = (n) => n.w <= 1 && n.h <= 1 && !n.text;
  A.nodes.forEach((a, i) => {
    if (aToC.has(i) || unstable.has(i) || invisible(a)) return;
    if (pa[i] >= 0 && !aToC.has(pa[i])) return;
    issues.push({ kind: "missing", sec: a.sec, y: a.y, live: `${a.sel} "${a.text || ""}" [${a.x},${a.y},${a.w},${a.h}]`, parts: [] });
  });
  C.nodes.forEach((c, j) => {
    if (cMatched.has(j) || cUnstable.has(j) || invisible(c)) return;
    if (pc[j] >= 0 && !cMatched.has(pc[j])) return;
    issues.push({ kind: "extra", sec: -1, y: c.y, clone: `${c.sel} "${c.text || ""}" [${c.x},${c.y},${c.w},${c.h}]`, parts: [] });
  });
  issues.sort((x, y) => x.y - y.y);
  const result = {
    tag,
    height: [A.height, C.height],
    elements: [A.nodes.length, C.nodes.length],
    matched: pairs.length,
    noise: unstable.size + cUnstable.size,
    firstIssueY: issues[0]?.y ?? null,
    counts: { differs: issues.filter((x) => x.kind === "differs").length, missing: issues.filter((x) => x.kind === "missing").length, extra: issues.filter((x) => x.kind === "extra").length },
    sections: A.sections.map((s) => ({ ...s, issues: issues.filter((x) => x.sec === s.i).length })),
    issues,
  };
  console.error(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${tag}: ${issues.length} issues`);
  return result;
}

function writeReport() {
  const results = [...done].sort((a, b) => order.indexOf(a.tag) - order.indexOf(b.tag));
  fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify(results, null, 1));
  fs.writeFileSync(path.join(OUT, "report.md"), reportMd(results));
  return results;
}

const fmt = (x) =>
  `- ${x.kind === "missing" ? "**missing**" : x.kind === "extra" ? "**extra**" : ""} sec ${x.sec} · ${x.live ? "`" + x.live.slice(0, 110) + "`" : ""}${x.clone && x.kind !== "missing" ? (x.kind === "extra" ? "`" + x.clone.slice(0, 110) + "`" : ` → \`${x.clone.slice(0, 60)}\``) : ""}${x.parts.length ? ": " + x.parts.slice(0, 5).join("; ") : ""}`;
const reportMd = (results) => [
  `# Compare: ${args.live} vs ${args.clone}`,
  "",
  `Tolerance ${TOL}px. Noise = elements that differed between two loads of the same page (live or clone); left out.`,
  "",
  "| state | height live → clone | elements live/clone | matched | noise | differs | missing | extra | first issue at y |",
  "|---|---|---|---|---|---|---|---|---|",
  ...results.map((r) => (r.error ? `| ${r.tag} | error: ${r.error} |` : `| ${r.tag} | ${r.height[0]} → ${r.height[1]}${r.height[0] === r.height[1] ? " ✓" : ""} | ${r.elements.join("/")} | ${r.matched} | ${r.noise} | ${r.counts.differs} | ${r.counts.missing} | ${r.counts.extra} | ${r.firstIssueY ?? "–"} |`)),
  "",
  ...results.filter((r) => !r.error && r.issues.length).flatMap((r) => [
    `## ${r.tag}`,
    "",
    `Issues by section: ${r.sections.filter((s) => s.issues).map((s) => `${s.i} "${s.label.slice(0, 24)}" ${s.issues}`).join(", ") || "none"}.`,
    "",
    ...r.issues.slice(0, MAX).map(fmt),
    r.issues.length > MAX ? `- …${r.issues.length - MAX} more in report.json` : "",
    "",
  ]),
  results.length < order.length ? `_${order.length - results.length} of ${order.length} states still running or not reached._` : "",
].join("\n");
let env = await openBrowser({ cdp: args.cdp });
const combos = themes.flatMap((scheme) => widths.map((w) => ({ w, scheme })));
const order = combos.map((c) => `${c.w}-${c.scheme}`);
const done = [];
await pool(combos, PARALLEL, run);
await closeBrowser(env).catch(() => {});
const results = writeReport();

console.log(
  results.map((r) => (r.error ? `${r.tag}: ${r.error}` : `${r.tag}  height ${r.height[0]}→${r.height[1]}  differs ${r.counts.differs}  missing ${r.counts.missing}  extra ${r.counts.extra}`)).join("\n") +
    `\n${path.join(OUT, "report.md")}  (${((Date.now() - t0) / 1000).toFixed(0)}s; screenshots in ${path.join(OUT, "shots")})`,
);
// Nothing left to wait for: don't let a stray browser handle keep the process alive.
process.exit(0);
