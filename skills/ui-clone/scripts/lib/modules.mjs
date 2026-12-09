// Split bundled JS chunks (webpack, Turbopack, and similar) into readable per-module files, and index them
// against the captured DOM so the agent can find the module behind each section without reading bundles.
// Code is only parsed, never executed.
import * as acorn from "acorn";
import { generate } from "astring";

const isFn = (n) => n && (n.type === "FunctionExpression" || n.type === "ArrowFunctionExpression");
const idOf = (n) => {
  if (!n) return null;
  if (n.type === "Literal" && (typeof n.value === "number" || typeof n.value === "string")) return String(n.value);
  if (n.type === "Identifier" && /^\d+$/.test(n.name)) return n.name;
  return null;
};
const looksLikeId = (id) => /^\d+$/.test(id) || /[/.]/.test(id) || /^[0-9a-f]{6,}$/i.test(id);

function parse(code) {
  const opts = { ecmaVersion: "latest", allowHashBang: true, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true };
  try {
    return acorn.parse(code, { ...opts, sourceType: "script" });
  } catch {
    try {
      return acorn.parse(code, { ...opts, sourceType: "module" });
    } catch {
      return null;
    }
  }
}

function strings(node) {
  const out = new Set();
  const stack = [node];
  while (stack.length) {
    const n = stack.pop();
    if (!n || typeof n !== "object") continue;
    if (n.type === "Literal" && typeof n.value === "string" && n.value.length >= 3) out.add(n.value);
    else if (n.type === "TemplateElement" && n.value?.cooked?.length >= 3) out.add(n.value.cooked);
    for (const k in n) {
      if (k === "loc" || k === "start" || k === "end") continue;
      const v = n[k];
      if (Array.isArray(v)) for (const c of v) stack.push(c);
      else if (v && typeof v === "object" && v.type) stack.push(v);
    }
  }
  return out;
}

export function splitChunk(code, chunkName) {
  const ast = parse(code);
  if (!ast) return { error: "parse failed", modules: [] };
  const found = [];
  const stack = [ast];
  while (stack.length) {
    const n = stack.pop();
    if (!n || typeof n !== "object") continue;
    let matched = false;
    if (n.type === "ArrayExpression") {
      // Turbopack: [script, id, factory, id, id, factory, ...]. Several ids before one factory means one factory
      // that registers several modules (each with its own `e.s([...], id)`), so it is saved under every id.
      const el = n.elements;
      const groups = [];
      let ids = [];
      let ok = el.length >= 2;
      for (let i = idOf(el[0]) ? 0 : 1; i < el.length && ok; i++) {
        const id = idOf(el[i]);
        if (id && looksLikeId(id)) ids.push(id);
        else if (isFn(el[i]) && ids.length) {
          groups.push([ids, el[i]]);
          ids = [];
        } else ok = false;
      }
      if (ok && groups.length) {
        for (const [gIds, fn] of groups) for (const id of gIds) found.push({ id, fn, alsoIds: gIds.filter((x) => x !== id) });
        matched = true;
      }
    } else if (n.type === "ObjectExpression" && n.properties.length) {
      // webpack: { id: factory, ... }
      const props = n.properties.filter((p) => p.type === "Property");
      const mods = props.filter((p) => isFn(p.value) && looksLikeId(idOf(p.key) ?? ""));
      if (mods.length && mods.length === n.properties.length) {
        for (const p of mods) found.push({ id: idOf(p.key), fn: p.value });
        matched = true;
      }
    }
    if (matched) continue;
    for (const k in n) {
      const v = n[k];
      if (Array.isArray(v)) for (let i = v.length - 1; i >= 0; i--) stack.push(v[i]);
      else if (v && typeof v === "object" && v.type) stack.push(v);
    }
  }
  if (!found.length) found.push({ id: chunkName, fn: ast, whole: true });
  return {
    modules: found.map(({ id, fn, whole, alsoIds = [] }) => {
      let src;
      try {
        src = generate(fn);
      } catch {
        src = code.slice(fn.start, fn.end);
      }
      if (alsoIds.length) src = `// Shared factory: also registers module ${alsoIds.join(", ")}.\n${src}`;
      return { id, bytes: fn.end - fn.start, src, strings: strings(fn), whole: !!whole, alsoIds };
    }),
  };
}

const LIBS = [
  ["motion/framer-motion", /framer-motion|motion\/react|useReducedMotion|AnimatePresence/],
  ["gsap", /gsap|ScrollTrigger/],
  ["rive", /@rive-app|\.riv\b|rive\.wasm/],
  ["lottie", /lottie/i],
  ["three", /THREE\.|three\.module|WebGLRenderer/],
  ["radix", /data-radix|radix-|Radix/],
  ["embla", /embla/i],
  ["swiper", /swiper/i],
  ["blossom-carousel", /blossom/i],
  ["next-themes", /next-themes|resolvedTheme/],
  ["react", /react\.element|react\.transitional|jsx-runtime|createElement/],
];

export function detectLibs(src) {
  return LIBS.filter(([, rx]) => rx.test(src)).map(([n]) => n);
}

// vocab: Map(term -> Set(section index)) built from the DOM.
export function scoreModule(mod, vocab) {
  const hits = new Map();
  for (const s of mod.strings) {
    const terms = s.includes(" ") && !/[.!?]$/.test(s) && s.length < 600 ? [s, ...s.split(/\s+/)] : [s];
    for (const t of terms) {
      const secs = vocab.get(t);
      if (secs) hits.set(t, secs);
    }
  }
  const sections = new Map();
  for (const secs of hits.values()) for (const sec of secs) sections.set(sec, (sections.get(sec) || 0) + 1);
  return {
    score: hits.size,
    sections: [...sections.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([s, c]) => ({ s, c })),
    terms: [...hits.keys()].sort((a, b) => b.length - a.length).slice(0, 8),
  };
}

// Distinctive class tokens, copy and labels from the DOM, mapped to the sections they appear in.
export function buildVocab(domTerms) {
  const vocab = new Map();
  const add = (t, sec) => {
    if (!t || t.length < 4) return;
    (vocab.get(t) || vocab.set(t, new Set()).get(t)).add(sec);
  };
  for (const { t, sec } of domTerms.texts) add(t, sec);
  for (const { t, sec, n } of domTerms.classes) if (n <= 12 && (t.length >= 8 || /[[\]:/]/.test(t))) add(t, sec);
  return vocab;
}

// Runs in the page after dumpPage (which tags sections with data-uiclone-sec): every class token with how many
// elements use it, and short copy and labels, each with its section index.
export function domTermsInPage() {
  const classes = new Map();
  const texts = [];
  for (const el of document.querySelectorAll("body *")) {
    if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(el.tagName)) continue;
    const sec = Number(el.closest("[data-uiclone-sec]")?.getAttribute("data-uiclone-sec") ?? -1);
    for (const c of el.classList) {
      const e = classes.get(c) || { t: c, n: 0, sec };
      e.n++;
      classes.set(c, e);
    }
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(" ").replace(/\s+/g, " ").trim();
    if (own.length >= 4 && own.length <= 120) texts.push({ t: own, sec });
    for (const a of ["aria-label", "alt", "placeholder", "title"]) {
      const v = el.getAttribute(a);
      if (v && v.length >= 4 && v.length <= 120) texts.push({ t: v, sec });
    }
  }
  return { classes: [...classes.values()], texts };
}
