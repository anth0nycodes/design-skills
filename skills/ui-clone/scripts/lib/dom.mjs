// Page-side DOM dump shared by capture.mjs and compare.mjs, plus helpers to print it.
// `dumpPage` runs inside the page (page.evaluate), so it must stay self-contained.

export function dumpPage({ root = "body", maxText = 60, skip = "" } = {}) {
  const PROPS = {
    d: "display", pos: "position", ff: "fontFamily", fs: "fontSize", fw: "fontWeight", lh: "lineHeight",
    ls: "letterSpacing", tt: "textTransform", ta: "textAlign", c: "color", bg: "backgroundColor",
    bgi: "backgroundImage", bw: null, bc: "borderTopColor", br: "borderRadius", bs: "boxShadow", op: "opacity",
    tf: "transform", fl: "filter", bdf: "backdropFilter", ov: "overflow", z: "zIndex", gap: "gap",
    fd: "flexDirection", jc: "justifyContent", ai: "alignItems", gtc: "gridTemplateColumns", p: "padding",
    m: "margin", ws: "whiteSpace", tw: "textWrap", tr: "transition", an: "animationName", mk: "maskImage",
    cp: "clipPath", mbm: "mixBlendMode", of: "objectFit", cur: "cursor",
  };
  const DEFAULTS = new Set(["none", "normal", "0px", "auto", "visible", "static", "rgba(0, 0, 0, 0)", "0px 0px 0px 0px", "", "all", "all 0s ease 0s", "row", "stretch", "start", "wrap", "fill"]);
  const KEEP_DEFAULT = new Set(["d", "c", "fs", "ff", "op"]);
  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "LINK", "META", "HEAD", "BASE"]);
  const ATTRS = ["role", "aria-label", "aria-expanded", "data-state", "href", "src", "alt", "type", "placeholder", "data-uiclone-ctx"];

  const rootEl = document.querySelector(root);
  if (!rootEl) return { error: `root not found: ${root}` };

  // Sections: descend through single wrappers, then take the children (expanding <main>).
  const tall = (el) => el.getBoundingClientRect().height;
  let host = rootEl;
  for (let i = 0; i < 12; i++) {
    const kids = [...host.children].filter((k) => !SKIP_TAGS.has(k.tagName) && tall(k) > 0);
    const big = kids.filter((k) => tall(k) > tall(host) * 0.5);
    if (kids.length === 1 || (big.length === 1 && kids.length <= 2 && big[0].tagName !== "MAIN")) host = big[0] || kids[0];
    else break;
  }
  let sectionEls = [];
  for (const k of host.children) {
    if (SKIP_TAGS.has(k.tagName) || tall(k) <= 0) continue;
    if (k.tagName === "MAIN" || (k.children.length > 2 && tall(k) > innerHeight * 3 && k.tagName === "DIV")) {
      sectionEls.push(...[...k.children].filter((c) => !SKIP_TAGS.has(c.tagName) && tall(c) > 0));
    } else sectionEls.push(k);
  }
  const short = (el) => {
    const cls = (el.getAttribute("class") || "").trim().split(/\s+/).filter(Boolean);
    return el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (cls.length ? "." + cls.slice(0, 3).join(".") : "");
  };
  const sections = sectionEls.map((el, i) => {
    const r = el.getBoundingClientRect();
    const h = el.querySelector("h1,h2,h3,[role=heading]");
    return {
      i,
      sel: short(el),
      label: (el.getAttribute("aria-label") || h?.textContent || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 70),
      y: Math.round(r.top + scrollY),
      h: Math.round(r.height),
    };
  });
  const secOf = new Map(sectionEls.map((el, i) => [el, i]));
  sectionEls.forEach((el, i) => el.setAttribute("data-uiclone-sec", String(i)));

  const styles = [];
  const styleIdx = new Map();
  const nodes = [];
  const walk = (el, depth, sec) => {
    if (SKIP_TAGS.has(el.tagName)) return;
    if (secOf.has(el)) sec = secOf.get(el);
    const cs = getComputedStyle(el);
    if (cs.display === "none") return;
    if (el.hasAttribute("inert")) return;
    if (skip && el.matches(skip)) return;
    const r = el.getBoundingClientRect();
    const tag = el.tagName.toLowerCase();
    if (r.width >= 1 && r.height >= 1 && cs.visibility !== "hidden") {
      const s = {};
      for (const [k, prop] of Object.entries(PROPS)) {
        let v = k === "bw" ? [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth].join(" ") : cs[prop];
        if (k === "ff") v = v.split(",")[0].replace(/["']/g, "").trim();
        if (k === "bc" && cs.borderTopWidth === "0px" && cs.borderBottomWidth === "0px") continue;
        if (k === "op" && v === "1") continue;
        if (k === "tr" && v.startsWith("all 0s")) continue;
        if (!KEEP_DEFAULT.has(k) && DEFAULTS.has(v)) continue;
        s[k] = typeof v === "string" && v.length > 160 ? v.slice(0, 160) + "…" : v;
      }
      const key = JSON.stringify(s);
      let si = styleIdx.get(key);
      if (si == null) {
        si = styles.length;
        styles.push(s);
        styleIdx.set(key, si);
      }
      const text = [...el.childNodes]
        .filter((n) => n.nodeType === 3)
        .map((n) => n.textContent)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      const n = {
        d: depth,
        tag,
        sel: short(el),
        x: Math.round(r.left + scrollX),
        y: Math.round(r.top + scrollY),
        w: Math.round(r.width),
        h: Math.round(r.height),
        s: si,
        sec: sec ?? -1,
      };
      if (text) n.text = text.slice(0, maxText);
      for (const a of ATTRS) {
        const v = el.getAttribute(a);
        if (v != null) (n.a ||= {})[a] = v.slice(0, 140);
      }
      if (tag === "img") n.src = el.currentSrc || el.src;
      if (tag === "svg") n.svg = el.innerHTML.length;
      nodes.push(n);
    }
    if (tag === "svg") return;
    for (const c of el.children) walk(c, depth + 1, sec);
    if (el.shadowRoot) for (const c of el.shadowRoot.children) walk(c, depth + 1, sec);
  };
  walk(rootEl, 0, undefined);
  return {
    url: location.href,
    title: document.title,
    width: innerWidth,
    height: document.documentElement.scrollHeight,
    htmlClass: document.documentElement.className,
    sections,
    styles,
    nodes,
  };
}

// One readable line per element, indented by depth.
export function treeLines(dump) {
  const out = [];
  let lastSec = null;
  for (const n of dump.nodes) {
    if (n.sec !== lastSec) {
      const s = dump.sections[n.sec];
      out.push(`\n=== section ${n.sec}${s ? ` ${s.sel} "${s.label.slice(0, 40)}"` : ""} ===`);
      lastSec = n.sec;
    }
    const st = dump.styles[n.s];
    const style = ["c", "bg", "fs", "fw", "ff", "lh", "br", "op", "bs", "bw"]
      .filter((k) => st[k] != null)
      .map((k) => `${k}:${st[k]}`)
      .join(" ");
    const attrs = n.a ? " " + Object.entries(n.a).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(" ") : "";
    out.push(`${" ".repeat(Math.min(n.d, 40))}${n.sel.slice(0, 90)}${n.text ? ` "${n.text}"` : ""} [${n.x},${n.y},${n.w},${n.h}] s${n.s} ${style}${attrs}`);
  }
  return out.join("\n");
}
