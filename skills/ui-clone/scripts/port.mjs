#!/usr/bin/env node
// Scaffold a Next.js App Router clone from a capture.mjs folder, without running any site code:
//   1. the page's RSC flight payload (next/flight.txt) becomes JSX: server markup inline, client components as
//      imports with the exact props the server passed (app/layout.tsx, app/page.tsx, components/site/**);
//   2. every client module those components need is ported from the split bundle (modules/<id>.js) to a plain
//      ES module in lib/site/m<id>.js, code kept as shipped; React, React DOM and Next.js internals are mapped to
//      the app's own packages, analytics to no-op shims;
//   3. the site's compiled CSS and the fonts it references are copied to public/site/ at the same relative paths.
// Prints what it wrote, the npm packages to install, and anything it couldn't map.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "./lib/browser.mjs";

const HELP = `Usage: node port.mjs --capture <capture dir> --app <Next.js app root> [options]

  --map <id=pkg,...>   map more bundle modules to npm packages or local files (e.g. 123=jszip)
  --skip <names>       client components to leave out (comma-separated export names, e.g. AssistantWidget)
  --passthrough <names> client components to replace by their children (providers you don't want to port).
                       Analytics and consent providers are passed through on their own.
  --no-css             don't copy the site's CSS and fonts
  --dry                print what would be written, write nothing

Overwrites app/layout.tsx and app/page.tsx; writes components/site/**, lib/site/** and public/site/**.`;

const args = parseArgs(process.argv.slice(2), { flags: ["help", "no-css", "dry"] });
if (!args.capture || !args.app || args.help) {
  console.log(HELP);
  process.exit(args.help ? 0 : 1);
}
const CAP = path.resolve(args.capture);
const APP = path.resolve(args.app);
const MODS = path.join(CAP, "modules");
const DRY = !!args.dry;
const written = [];
const warnings = [];
const write = (rel, text) => {
  written.push(rel);
  if (DRY) return;
  const p = path.join(APP, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
};
const readMod = (id) => {
  const p = path.join(MODS, `${String(id).replace(/[^\w.-]/g, "_").slice(-80)}.js`);
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8").replace(/^\/\/ Shared factory.*\n/, "") : null;
};
// capture.mjs saves a factory that registers several modules under each id; port it once (under the lowest id)
// so state it creates (React contexts, caches) exists once, and re-export the other ids' names from there.
const groupOf = (id) => {
  const p = path.join(MODS, `${String(id).replace(/[^\w.-]/g, "_").slice(-80)}.js`);
  if (!fs.existsSync(p)) return [String(id)];
  const first = fs.readFileSync(p, "utf8").split("\n", 1)[0];
  const m = first.match(/^\/\/ Shared factory: also registers module ([\d, ]+)\./);
  return [String(id), ...(m ? m[1].split(/,\s*/) : [])].sort((a, b) => Number(a) - Number(b));
};
const flightPath = path.join(CAP, "next", "flight.txt");
if (!fs.existsSync(flightPath)) {
  console.error("No next/flight.txt in the capture: port.mjs needs a Next.js App Router page.");
  process.exit(1);
}

// ---------- 1. module mapping ----------
// Packages the clone must share with the app (one React, Next's own router contexts) or that shouldn't run.
const SHIMS = {
  "shim-process.js": `// The global \`process\` (bundles read process.env / argv through a module).\nconst p = typeof process !== "undefined" ? process : { env: {}, argv: [] };\nexport default p;\nexport const env = p.env;\nexport const argv = p.argv || [];\n`,
  "shim-analytics.js": `// Analytics left out of the clone: same API surface, no network calls.\nconst noop = () => {};\nconst client = new Proxy(function () {}, { get: (_, k) => (k === "default" ? client : noop), apply: noop });\nexport default client;\n`,
  "shim-image.js": `"use client";\n// next/image's \`Image\` export, as the bundle imports it.\nexport { default as Image, getImageProps } from "next/image";\nexport { default } from "next/image";\n`,
};
const SIGNATURES = [
  ["react/jsx-runtime", (s) => /\.jsxs\s*=/.test(s) && /react\.transitional\.element|react\.element/.test(s)],
  ["react-dom", (s) => /\.createPortal\s*=\s*function/.test(s) && /flushSync/.test(s)],
  ["react", (s) => /\.useState\s*=\s*function/.test(s) && /\.createElement\s*=\s*function/.test(s)],
  ["next/link", (s) => /useLinkStatus:\s*function/.test(s)],
  ["next/image", (s) => /getImageProps:\s*function/.test(s)],
  ["./shim-image.js", (s) => /defineProperty\(\w, "Image"/.test(s) && /data-nimg|fetchPriority/.test(s)],
  ["next/navigation", (s) => /ReadonlyURLSearchParams:\s*function/.test(s) && /notFound:\s*function/.test(s)],
  ["next/script", (s) => /handleClientScriptLoad:\s*function/.test(s)],
  ["next/dynamic", (s) => /loadableGenerated/.test(s) && s.length < 4000],
  // The Rive React wrapper; which runtime flavor it bundles (webgl2 / canvas) shows in the runtime module it imports.
  ["@rive-app/react-webgl2", (s, deps) => /\.useRive\s*=/.test(s) && /webgl2/i.test(s + deps())],
  ["@rive-app/react-canvas", (s, deps) => /\.useRive\s*=/.test(s) && !/webgl2/i.test(s + deps())],
  ["./shim-process.js", (s) => /\.g\.process/.test(s) && s.length < 600],
  ["./shim-analytics.js", (s) => s.length > 40000 && /get_distinct_id|posthog|analytics\.js|gtag\(|mixpanel/i.test(s)],
];
const isCjs = (src) => /^\s*\(\s*\w+\s*,\s*\w+\s*,\s*\w+\s*\)\s*=>/.test(src);
const extraMap = Object.fromEntries((args.map || "").split(",").filter(Boolean).map((kv) => kv.split("=")));
const wrapperOf = (src) => src.match(/^\s*\(?\s*([A-Za-z_$][\w$]*)\s*(?:,\s*[\w$]+\s*)*\)?\s*=>\s*\{/);
// A CommonJS alias module (`t.exports = e.r(N)`) resolves to N.
const aliasTarget = (src) => src.match(/^\s*\(\w, (\w), \w\) => \{\s*\1\.exports = \w\.r\((\d+)\);\s*\}\s*$/)?.[2];
const mapCache = new Map();
function packageFor(id) {
  if (extraMap[id]) return extraMap[id];
  if (mapCache.has(id)) return mapCache.get(id);
  let src = readMod(id);
  let target = id;
  for (let hops = 0; src && hops < 4; hops++) {
    const next = aliasTarget(src);
    if (!next) break;
    target = next;
    src = readMod(next);
  }
  let pkg = null;
  // Packages ship as CommonJS factories in these bundles; the site's own components are ESM-style, so only
  // CommonJS modules are matched against package signatures (analytics SDKs may be either).
  const cjsSrc = src && isCjs(src);
  const deps = () => [...src.matchAll(/\w\.[ir]\((\d+)\)/g)].map((m) => readMod(m[1]) || "").join("\n");
  if (src) for (const [name, test] of SIGNATURES) if ((cjsSrc || name === "./shim-analytics.js") && test(src, deps)) pkg = name;
  if (extraMap[target]) pkg = extraMap[target];
  mapCache.set(id, pkg);
  return pkg;
}

// ---------- 2. porting modules ----------
const ported = new Set();
const queue = [];
const unmapped = new Map();
const need = (id) => {
  if (!ported.has(id) && !queue.includes(id)) queue.push(id);
};
// Where `<P>.i(id)` / `<P>.r(id)` points: a package, a shim, or another ported module (and whether it is CJS).
function depRef(id) {
  const pkg = packageFor(id);
  if (pkg) return { src: pkg.startsWith("./") ? pkg : pkg, pkg: true };
  const src = readMod(id);
  if (src == null) {
    unmapped.set(id, "not in the capture (a chunk that wasn't downloaded)");
    return { src: `./m${id}.js`, missing: true };
  }
  need(id);
  return { src: `./m${id}.js`, cjs: isCjs(src) };
}

function portModule(id) {
  let src = readMod(id);
  if (src == null) {
    write(`lib/site/m${id}.js`, `// Module ${id} wasn't in the capture.\nexport default undefined;\n`);
    return;
  }
  const w = wrapperOf(src);
  if (!w) {
    unmapped.set(id, "unrecognized module shape");
    return;
  }
  const cjs = isCjs(src);
  const P = w[1];
  const group = cjs ? [String(id)] : groupOf(id);
  const canon = group[0];
  if (canon !== String(id)) {
    // Another id of a shared factory: its names come from the canonical port.
    need(canon);
    const names = [];
    for (const m of src.matchAll(/\w\.s\(\[([^\]]*?)\],\s*(\d+)\)/g)) if (m[2] === String(id)) for (const n of m[1].matchAll(/"([\w$]+)",\s*\(\)/g)) names.push(n[1]);
    write(
      `lib/site/m${id}.js`,
      `"use client";\n/* eslint-disable */\n// Module ${id} shares its factory with ${canon}: ported once there.\nimport { __byId } from "./m${canon}.js";\nconst __e = __byId["${id}"];\n${names.length ? `export const ${names.map((n) => `${n} = __e.${n}`).join(", ")};\n` : ""}`,
    );
    return;
  }
  let body = src.slice(w[0].length, src.trimEnd().lastIndexOf("}"));
  // A lazy-chunk loader: e.v(t => Promise.all([...].map(e.l)).then(() => t(N)))
  const loader = new RegExp(`^\\s*${P.replace("$", "\\$")}\\.v\\(`).test(body) && body.match(/then\(\(\) => \w\((\d+)\)\)/);
  if (loader) {
    const d = depRef(loader[1]);
    write(`lib/site/m${id}.js`, `"use client";\nexport * from "${d.src}";\n${d.pkg ? "" : `export { default } from "${d.src}";\n`}`);
    return;
  }
  const Pre = P.replace("$", "\\$");
  const notMember = `(?<![\\w$.])`;
  body = body.replace(new RegExp(`${notMember}${Pre}\\.g\\b`, "g"), "globalThis");
  body = body.replace(/^\s*"use strict";/, "");
  const exportsList = [];
  const byOwner = {};
  if (!cjs) {
    // e.s(["name", () => local, ...], ownerId?): in a shared factory each id registers its own names.
    body = body.replace(new RegExp(`${notMember}${Pre}\\.s\\(\\[([^\\]]*?)\\](?:,\\s*(\\d+))?\\)`, "g"), (_, arr, owner) => {
      const o = owner ?? String(id);
      for (const m of arr.matchAll(/"([\w$]+)",\s*\(\)\s*=>\s*([\w$.]+)/g)) {
        (byOwner[o] ||= []).push([m[1], m[2]]);
        if (o === String(id)) exportsList.push([m[1], m[2]]);
      }
      return "void 0";
    });
  }
  const imports = new Map();
  body = body.replace(new RegExp(`${notMember}${Pre}\\.([ir])\\((\\d+)\\)`, "g"), (_, kind, dep) => {
    const d = depRef(dep);
    const name = `__m${dep}`;
    imports.set(dep, d);
    // e.i() of a CommonJS module gives an interop namespace; e.r() gives module.exports as is.
    if (d.cjs) return kind === "r" ? `${name}.__raw` : name;
    if (d.pkg && kind === "r") return `(${name}.default ?? ${name})`;
    return name;
  });
  // e.A(loaderId): dynamic import of the module the loader chunk resolves to.
  body = body.replace(new RegExp(`${notMember}${Pre}\\.A\\((\\d+)\\)`, "g"), (_, l) => {
    const ls = readMod(l) || "";
    const t = ls.match(/then\(\(\) => \w\((\d+)\)\)/);
    if (!t) {
      unmapped.set(l, "lazy loader with unknown target");
      return "Promise.resolve({})";
    }
    const inner = readMod(t[1]) || "";
    const wrapped = inner.length < 200 && inner.match(/\.n\(\w\.i\((\d+)\)\)/);
    const real = wrapped ? wrapped[1] : t[1];
    const d = depRef(real);
    return `import("${d.src}")`;
  });
  // Turbopack's runtime API is one-letter methods on the module parameter (e.i, e.r, e.s, e.A, e.v, e.l, e.n …).
  const left = [...new Set([...body.matchAll(new RegExp(`${notMember}${Pre}\\.([a-zA-Z])\\((?:\\d|\\[|\\w+ =>)`, "g"))].map((m) => m[1]))];
  if (left.length) unmapped.set(id, `uses bundle runtime ${left.map((x) => P + "." + x).join(", ")}`);
  const head = [`"use client";`, `/* eslint-disable */`, `// Ported from the live site's bundle module ${id} by ui-clone port.mjs; code kept as shipped.`];
  for (const [dep, d] of imports) head.push(d.cjs ? `import __m${dep} from "${d.src}";` : `import * as __m${dep} from "${d.src}";`);
  let tail = "";
  if (cjs) {
    const [, , mod, exp] = src.match(/^\s*\(\s*(\w+)\s*,\s*(\w+)\s*,\s*(\w+)\s*\)/);
    body = `const __module = { exports: {} };\n((${P}, ${mod}, ${exp}) => {${body}})(undefined, __module, __module.exports);\n`;
    tail = `const __raw = __module.exports;\nconst __ns = __raw && __raw.__esModule ? __raw : Object.assign(Object.create(null), __raw, { default: __raw });\n__ns.__raw = __raw;\nexport default __ns;\n`;
  } else if (exportsList.length || group.length > 1) {
    tail = exportsList.filter(([, fn]) => fn.includes(".")).map(([name, fn]) => `const __x_${name} = ${fn};\n`).join("") +
      (exportsList.length ? `export { ${exportsList.map(([name, fn]) => (fn.includes(".") ? `__x_${name} as ${name}` : name === fn ? fn : `${fn} as ${name}`)).join(", ")} };\n` : "") +
      (group.length > 1
        ? `export const __byId = {\n${Object.entries(byOwner).map(([o, list]) => `  "${o}": { ${list.map(([n, fn]) => `get ${n}() { return ${fn}; }`).join(", ")} },`).join("\n")}\n};\n`
        : "");
  }
  write(`lib/site/m${id}.js`, `${head.join("\n")}\n${body}\n${tail}`);
}

// ---------- 3. flight payload -> JSX ----------
const data = fs.readFileSync(flightPath);
const rows = new Map();
for (let i = 0; i < data.length; ) {
  const colon = data.indexOf(0x3a, i);
  if (colon < 0) break;
  const rid = data.subarray(i, colon).toString();
  let k = colon + 1;
  if (data[k] === 0x54 /* T */) {
    const comma = data.indexOf(0x2c, k);
    const n = parseInt(data.subarray(k + 1, comma).toString(), 16);
    rows.set(rid, { kind: "T", val: data.subarray(comma + 1, comma + 1 + n).toString() });
    i = comma + 1 + n;
    if (data[i] === 0x0a) i++;
    continue;
  }
  let e = data.indexOf(0x0a, k);
  if (e < 0) e = data.length;
  const line = data.subarray(k, e).toString();
  try {
    if (line.startsWith("I[")) rows.set(rid, { kind: "I", val: JSON.parse(line.slice(1)) });
    else if (!line.startsWith("HL") && rid) rows.set(rid, { kind: "J", val: JSON.parse(line) });
    else if (line.startsWith("HL")) (rows.get(":HL") || rows.set(":HL", { kind: "HL", val: [] }).get(":HL")).val.push(JSON.parse(line.slice(2)));
  } catch {}
  i = e + 1;
}

const UNDEF = Symbol("undefined");
const NEXT_INTERNAL = new Set(["OutletBoundary", "MetadataBoundary", "ViewportBoundary", "AsyncMetadataOutlet", "IconMark"]);
const skipNames = new Set((args.skip || "").split(",").filter(Boolean));
const passNames = new Set((args.passthrough || "").split(",").filter(Boolean));
const ANALYTICS = /posthog|googletagmanager|gtag\(|segment\.(io|com)|mixpanel|amplitude|hotjar|clarity\.ms|cookie-?consent|consent-?manager|c15t/i;
const isEl = (v) => Array.isArray(v) && v.length === 4 && v[0] === "$" && typeof v[1] === "string";
function resolve(v) {
  if (typeof v !== "string" || !v.startsWith("$")) return v;
  if (v === "$undefined") return UNDEF;
  if (v.startsWith("$$")) return v.slice(1);
  if (v.startsWith("$@") || v.includes(":")) return null;
  if (v.startsWith("$S")) return { symbol: v.slice(2) };
  const m = v.match(/^\$L?([0-9a-f]+)$/);
  if (m && rows.has(m[1])) {
    const r = rows.get(m[1]);
    if (r.kind === "I") return { client: r.val };
    if (r.kind === "T") return r.val;
    return resolve(r.val);
  }
  return v.replace(/^\$[a-zA-Z]?/, "");
}

// Segment tree: layouts nest via LayoutRouter (props.parallelRouterKey); the innermost one holds the page.
const root = rows.get("0")?.val;
const seed = root?.f?.[0]?.[1];
const segments = [];
for (let s = seed; Array.isArray(s); ) {
  segments.push(s[1]);
  const kids = s[2]?.children;
  s = Array.isArray(kids) ? kids : null;
}
if (segments.length < 2) {
  console.error("Couldn't find the layout/page segments in the flight payload.");
  process.exit(1);
}
const pageRsc = segments[segments.length - 1];
let layoutDepth = 0;

let imports = new Map();
const used = new Map(); // export name -> module, to keep component names unique
function clientSpec(ref) {
  const [mod, , exp] = ref;
  const id = String(mod);
  if (NEXT_INTERNAL.has(exp) || skipNames.has(exp)) return "skip";
  if (passNames.has(exp)) return "children";
  // Analytics and consent providers: keep their children, drop the tracking.
  const own = readMod(id) || "";
  if (/consent|analytics|posthog|tracking|telemetry/i.test(exp) || (ANALYTICS.test(own) && own.length < 40000)) return "children";
  const pkg = packageFor(id);
  if (pkg === "next/link") return { imp: `import Link from "next/link";`, name: "Link" };
  if (pkg === "./shim-image.js" || pkg === "next/image") return { imp: `import Image from "next/image";`, name: "Image" };
  if (pkg && !pkg.startsWith("./")) return { imp: exp === "default" ? `import M${id} from "${pkg}";` : `import { ${exp} } from "${pkg}";`, name: exp === "default" ? `M${id}` : exp };
  need(id);
  let name = exp === "default" ? `M${id}` : exp;
  if (used.has(name) && used.get(name) !== id) name = `${name}_${id}`;
  used.set(name, id);
  return { imp: exp === "default" ? `import ${name} from "@/lib/site/m${id}.js";` : `import { ${exp}${name !== exp ? ` as ${name}` : ""} } from "@/lib/site/m${id}.js";`, name };
}

const txt = (t) => {
  t = String(t);
  if (t === "") return null;
  return !/[{}<>&"'\n]/.test(t) && t === t.trim() ? t : `{${JSON.stringify(t)}}`;
};
function expr(v, ind) {
  v = resolve(v);
  if (v === UNDEF) return null;
  if (isEl(v)) return render(v, ind).join("\n").trim();
  if (Array.isArray(v)) {
    if (v.some((x) => isEl(resolve(x)))) return `[${v.map((x) => expr(x, ind + 1) ?? "null").join(", ")}]`;
    return `[${v.map((x) => expr(x, ind) ?? "undefined").join(", ")}]`;
  }
  if (v && typeof v === "object" && !v.client && !v.symbol) {
    const items = Object.entries(v).map(([k, x]) => [k, expr(x, ind)]).filter(([, e]) => e != null);
    return `{${items.map(([k, e]) => `${JSON.stringify(k)}: ${e}`).join(", ")}}`;
  }
  return JSON.stringify(v ?? null);
}
function kids(ch, ind) {
  ch = resolve(ch);
  if (ch === UNDEF || ch == null || typeof ch === "boolean") return [];
  if (isEl(ch)) return render(ch, ind);
  if (Array.isArray(ch)) return ch.flatMap((c) => kids(c, ind));
  if (typeof ch === "object") return [];
  if (typeof ch === "number") return ["  ".repeat(ind) + `{${ch}}`];
  const t = txt(ch);
  return t == null ? [] : ["  ".repeat(ind) + t];
}
function attrs(props, host, ind) {
  const out = [];
  for (const [k, v] of Object.entries(props)) {
    if (k === "children" || k === "ref") continue;
    if (k === "dangerouslySetInnerHTML") {
      out.push(`dangerouslySetInnerHTML={{ __html: ${JSON.stringify(resolve(v.__html))} }}`);
      continue;
    }
    const r = resolve(v);
    if (r === UNDEF || r == null) continue;
    if (k === "style" && typeof r === "object" && !Array.isArray(r)) {
      const custom = Object.keys(r).some((x) => x.startsWith("--"));
      if (custom) imports.set("CSSProperties", `import type { CSSProperties } from "react";`);
      out.push(`style={${JSON.stringify(r)}${custom ? " as CSSProperties" : ""}}`);
    } else if (typeof r === "string") {
      // Attributes React's types don't know yet (Invoker Commands) go through a spread.
      out.push(host && /^(command|commandfor)$/.test(k) ? `{...{ ${JSON.stringify(k)}: ${JSON.stringify(r)} }}` : `${k}=${JSON.stringify(r)}`);
    } else if (r === true && host) out.push(k);
    else {
      const e = expr(r, ind + 1);
      if (e != null) out.push(`${k}={${e}}`);
    }
  }
  return out;
}
// Big header/footer subtrees in the shell get their own files.
let splitShell = false;
function render(el, ind) {
  const pad = "  ".repeat(ind);
  const [, typ, key, props0] = el;
  const props = props0 || {};
  const keyAttr = key != null ? [`key=${JSON.stringify(key)}`] : [];
  let tag;
  let host = false;
  if (typ.startsWith("$")) {
    const r = resolve(typ);
    if (r && r.symbol) {
      const name = r.symbol === "react.suspense" ? "Suspense" : "Fragment";
      imports.set(name, `import { ${name} } from "react";`);
      return [`${pad}<${name}${keyAttr.map((a) => " " + a).join("")}>`, ...kids(props.children, ind + 1), `${pad}</${name}>`];
    }
    if (!r || !r.client) return kids(r, ind);
    if ("parallelRouterKey" in props) {
      // LayoutRouter: the next segment (a nested layout, or the page, which becomes {children}).
      layoutDepth++;
      if (layoutDepth >= segments.length - 1) return [`${pad}{children}`];
      return kids(segments[layoutDepth], ind);
    }
    const spec = clientSpec(r.client);
    if (spec === "skip") return [];
    if (spec === "children") return kids(props.children, ind);
    imports.set(spec.name, spec.imp);
    tag = spec.name;
  } else {
    // Next adds these itself (stylesheets and scripts of the route).
    if (typ === "script" && typeof props.src === "string" && props.src.includes("/_next/")) return [];
    if (typ === "link" && props.rel === "stylesheet" && props.precedence) return [];
    if (typ === "title" || (typ === "meta" && !props.itemProp)) return [];
    tag = typ;
    host = true;
    if (splitShell && /^(header|footer)$/.test(typ) && JSON.stringify(el).length > 2500 && !JSON.stringify(el).includes('"parallelRouterKey"')) {
      const saved = imports;
      imports = new Map();
      const wasSplitting = splitShell;
      splitShell = false;
      const lines = render(el, 3);
      splitShell = wasSplitting;
      const name = uniqueName(typ === "footer" ? "Footer" : "Header", "Part");
      component(`components/site/${name}.tsx`, name, lines);
      imports = saved;
      imports.set(name, `import ${name} from "@/components/site/${name}";`);
      return [`${pad}<${name}${keyAttr.map((a) => " " + a).join("")} />`];
    }
  }
  const at = [...keyAttr, ...attrs(props, host, ind)];
  const open = `<${tag}${at.length ? " " + at.join(" ") : ""}`;
  const k = kids(props.children, ind + 1);
  if (!k.length) return [`${pad}${open} />`];
  if (k.length === 1 && !k[0].trim().startsWith("<") && k[0].length + open.length < 160) return [`${pad}${open}>${k[0].trim()}</${tag}>`];
  return [`${pad}${open}>`, ...k, `${pad}</${tag}>`];
}

const pascal = (s) =>
  (s || "")
    .replace(/[^A-Za-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 3)
    .map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase())
    .join("");
const textOf = (v, depth = 0) => {
  v = resolve(v);
  if (depth > 40 || v == null || v === UNDEF) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  if (isEl(v)) return textOf(v[3]?.children, depth + 1);
  if (Array.isArray(v)) return v.map((x) => textOf(x, depth + 1)).join(" ");
  return "";
};
const firstHeading = (v, depth = 0) => {
  v = resolve(v);
  if (depth > 60 || v == null || v === UNDEF) return null;
  if (isEl(v)) {
    if (/^h[1-4]$/.test(v[1])) return textOf(v[3]?.children).trim();
    return firstHeading(v[3]?.children, depth + 1) ?? (v[3] && Object.entries(v[3]).filter(([k]) => k !== "children").map(([, x]) => firstHeading(x, depth + 1)).find(Boolean)) ?? null;
  }
  if (Array.isArray(v)) {
    for (const x of v) {
      const h = firstHeading(x, depth + 1);
      if (h) return h;
    }
  }
  return null;
};
const names = new Set();
const uniqueName = (base, fallback) => {
  let n = pascal(base) || fallback;
  if (/^\d/.test(n)) n = "S" + n;
  let out = n;
  for (let i = 2; names.has(out); i++) out = n + i;
  names.add(out);
  return out;
};
function component(rel, name, lines, params = "") {
  const imp = [...new Set(imports.values())].sort().join("\n");
  imports = new Map();
  write(
    rel,
    `${imp ? imp + "\n\n" : ""}/* Generated by ui-clone port.mjs from the live page's RSC payload. Server markup is inline; client components are the site's own modules (lib/site). */\nexport default function ${name}(${params}) {\n  return (\n    <>\n${lines.join("\n")}\n    </>\n  );\n}\n`,
  );
}

// Page: <main> children (or the page's top-level elements) become one file each, named after their first heading.
const flat = (v) => {
  v = resolve(v);
  if (Array.isArray(v) && !isEl(v)) return v.flatMap(flat);
  if (isEl(v)) {
    const r = v[1].startsWith("$") ? resolve(v[1]) : null;
    if (r && r.symbol === "react.fragment") return flat(v[3]?.children);
    if (r && r.client && NEXT_INTERNAL.has(r.client[2])) return [];
    return [v];
  }
  return [];
};
const pageTop = flat(pageRsc);
const mainEl = pageTop.find((e) => e[1] === "main");
const parts = mainEl ? flat(mainEl[3]?.children) : pageTop;
const sectionNames = [];
for (const [i, el] of parts.entries()) {
  if (el[1] === "script") continue;
  const name = uniqueName(firstHeading(el), `Section${String(i).padStart(2, "0")}`);
  component(`components/site/sections/${name}.tsx`, name, render(el, 3));
  sectionNames.push(name);
}
const mainScripts = parts.filter((e) => e[1] === "script");
const mainOpen = mainEl ? `<main${attrs(Object.fromEntries(Object.entries(mainEl[3]).filter(([k]) => k !== "children")), true, 2).map((a) => " " + a).join("")}>` : "<>";
const extraLines = mainScripts.flatMap((s) => render(s, 3));
write(
  "app/page.tsx",
  `${sectionNames.map((n) => `import ${n} from "@/components/site/sections/${n}";`).join("\n")}\n${extraLines.some((l) => l.includes("CSSProperties")) ? 'import type { CSSProperties } from "react";\n' : ""}\nexport default function Page() {\n  return (\n    ${mainOpen}\n${extraLines.join("\n")}\n${sectionNames.map((n) => `      <${n} />`).join("\n")}\n    ${mainEl ? "</main>" : "</>"}\n  );\n}\n`,
);
imports = new Map();

// Layout: find <html> in the layout segments, render <body>'s children as the shell with {children} for the page.
layoutDepth = 0;
const findTag = (v, tag, depth = 0) => {
  v = resolve(v);
  if (depth > 80 || v == null) return null;
  if (isEl(v)) {
    if (v[1] === tag) return v;
    if (v[1].startsWith("$") && "parallelRouterKey" in (v[3] || {})) return null;
    return findTag(v[3]?.children, tag, depth + 1);
  }
  if (Array.isArray(v)) {
    for (const x of v) {
      const f = findTag(x, tag, depth + 1);
      if (f) return f;
    }
  }
  return null;
};
let html = null;
let htmlDepth = 0;
for (let d = 0; d < segments.length - 1 && !html; d++) {
  html = findTag(segments[d], "html");
  htmlDepth = d;
}
if (!html) {
  console.error("No <html> element in the layout segments.");
  process.exit(1);
}
const body = findTag(html[3].children, "body");
// LayoutRouters above <html>'s segment are already consumed.
layoutDepth = htmlDepth;
splitShell = true;
const shellLines = kids(body[3].children, 3);
splitShell = false;
imports.set("ReactNode", `import type { ReactNode } from "react";`);
component("components/site/Shell.tsx", "Shell", shellLines, "{ children }: { children: ReactNode }");

// Stylesheets the server linked, copied with their fonts to public/site/chunks and public/site/media.
const network = JSON.parse(fs.readFileSync(path.join(CAP, "network.json"), "utf8"));
const cssLinks = [];
const hl = rows.get(":HL")?.val || [];
for (const h of hl) if (h[1] === "style") cssLinks.push(h[0]);
if (!cssLinks.length) for (const n of network) if (n.type === "stylesheet" && /\/_next\/static\//.test(n.url)) cssLinks.push(new URL(n.url).pathname);
const cssFiles = [];
if (!args["no-css"]) {
  for (const href of cssLinks) {
    const n = network.find((x) => x.file && new URL(x.url).pathname === href);
    if (!n) {
      warnings.push(`stylesheet ${href} wasn't captured`);
      continue;
    }
    const base = path.basename(href);
    cssFiles.push(base);
    if (!DRY) {
      fs.mkdirSync(path.join(APP, "public/site/chunks"), { recursive: true });
      fs.copyFileSync(path.join(CAP, n.file), path.join(APP, "public/site/chunks", base));
    }
    written.push(`public/site/chunks/${base}`);
  }
  const fonts = JSON.parse(fs.readFileSync(path.join(CAP, "fonts.json"), "utf8"));
  let nFonts = 0;
  for (const r of fonts.referencedByCss || []) {
    if (!r.file || !r.ref.startsWith("../media/")) continue;
    if (!DRY) {
      fs.mkdirSync(path.join(APP, "public/site/media"), { recursive: true });
      fs.copyFileSync(path.join(CAP, r.file), path.join(APP, "public/site/media", path.basename(r.ref)));
    }
    nFonts++;
  }
  if (nFonts) written.push(`public/site/media/ (${nFonts} fonts)`);
}

// Metadata and viewport from the flight payload.
const meta = { title: null, description: null, viewport: null };
for (const r of rows.values()) {
  const s = JSON.stringify(r.val);
  meta.title ??= s.match(/\["\$","title","0",\{"children":"((?:[^"\\]|\\.)*)"/)?.[1];
  meta.description ??= s.match(/"name":"description","content":"((?:[^"\\]|\\.)*)"/)?.[1];
  meta.viewport ??= s.match(/"name":"viewport","content":"((?:[^"\\]|\\.)*)"/)?.[1];
}
const vp = Object.fromEntries(
  (meta.viewport || "")
    .split(",")
    .map((p) => p.trim().split("="))
    .filter(([k, v]) => k && v)
    .map(([k, v]) => [k.replace(/-(\w)/g, (_, c) => c.toUpperCase()), /^[\d.]+$/.test(v) ? Number(v) : v === "no" ? false : v === "yes" ? true : v]),
);
const htmlProps = attrs(Object.fromEntries(Object.entries(html[3]).filter(([k]) => k !== "children")), true, 2);
const bodyProps = attrs(Object.fromEntries(Object.entries(body[3]).filter(([k]) => k !== "children")), true, 2);
write(
  "app/layout.tsx",
  `import type { Metadata, Viewport } from "next";
import Shell from "@/components/site/Shell";

export const metadata: Metadata = {
  title: ${JSON.stringify(meta.title ? JSON.parse(`"${meta.title}"`) : "")},
  description: ${JSON.stringify(meta.description ? JSON.parse(`"${meta.description}"`) : "")},
};

export const viewport: Viewport = ${JSON.stringify(vp)};

/* The live site's compiled CSS, served from public/site with its fonts at the same relative paths. The project's
   own Tailwind stylesheet is deliberately not imported: two resets and two sets of utilities would fight. */
const SITE_CSS = ${JSON.stringify(cssFiles)};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html${htmlProps.map((a) => " " + a).join("")}>
      <head>
        {SITE_CSS.map((f) => (
          <link key={f} rel="stylesheet" href={\`/site/chunks/\${f}\`} precedence="default" />
        ))}
      </head>
      <body${bodyProps.map((a) => " " + a).join("")}>
        <Shell>{children}</Shell>
      </body>
    </html>
  );
}
`,
);

// Port every module the components need (and their dependencies).
while (queue.length) {
  const id = queue.shift();
  if (ported.has(id)) continue;
  ported.add(id);
  portModule(id);
}
for (const [f, text] of Object.entries(SHIMS)) write(`lib/site/${f}`, text);

// npm packages the ported code imports.
const pkgs = new Set();
if (!DRY)
  for (const f of fs.readdirSync(path.join(APP, "lib/site")))
    for (const m of fs.readFileSync(path.join(APP, "lib/site", f), "utf8").matchAll(/^import [^\n]* from "([^"./][^"]*)";$|\bimport\("([^"./][^"]*)"\)/gm)) {
      const p = m[1] || m[2];
      pkgs.add(p.startsWith("@") ? p.split("/").slice(0, 2).join("/") : p.split("/")[0]);
    }
for (const p of ["react", "react-dom", "next"]) pkgs.delete(p);

console.log(
  [
    `${DRY ? "Would write" : "Wrote"}: app/layout.tsx, app/page.tsx, components/site/ (Shell + ${sectionNames.length} sections: ${sectionNames.join(", ")}), lib/site/ (${ported.size} modules + shims), ${written.filter((w) => w.startsWith("public/")).join(", ") || "no CSS"}.`,
    pkgs.size ? `Install: npm install ${[...pkgs].join(" ")}` : "",
    unmapped.size ? `Not mapped (check these; pass --map id=package, or stub them):\n${[...unmapped].map(([id, why]) => `  ${id}: ${why}`).join("\n")}` : "",
    warnings.length ? `Warnings:\n  ${warnings.join("\n  ")}` : "",
    `Next: add "lib/site/**" and ".ui-clone/**" to the ESLint ignores; serve root-relative asset URLs (images, .riv, /_next/image) by proxying unknown paths to the live origin (next.config rewrites fallback) or by copying them into public/.`,
  ]
    .filter(Boolean)
    .join("\n"),
);
