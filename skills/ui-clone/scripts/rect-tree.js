/*
 * rect-tree.js: dump a comparable tree of visible elements under a root.
 *
 * Run it in the live page and in the clone (same viewport), save both outputs, and diff them.
 * Each line: indent, tag, own text, [x, y, width, height], background, border radius, font size, color,
 * aria-label. Elements outside the viewport, hidden, or inside [inert] are skipped.
 *
 * Usage (browser-use):
 *   browser-use <<'PY'
 *   src = open("rect-tree.js").read()
 *   print(js(src.replace("__ROOT__", "main")))
 *   PY
 *
 * Replace __ROOT__ with a selector for the in-scope region. Pass a selector in __SKIP__ for regions to
 * ignore (e.g. a fixed panel that overlaps the region); leave it as "" to skip nothing.
 */
(() => {
  const ROOT = "__ROOT__";
  const SKIP = "";
  const MAX_DEPTH = 24;
  const root = document.querySelector(ROOT);
  if (!root) return `root not found: ${ROOT}`;
  const color = (c) => c.replace(/rgba?\(|\)/g, "");
  const out = [];
  const walk = (el, depth) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || r.width < 1 || r.height < 1) return;
    if (el.closest("[inert]")) return;
    if (SKIP && el.closest(SKIP)) return;
    if (r.bottom < 0 || r.top > innerHeight) return;
    const tag = el.tagName.toLowerCase();
    const text = [...el.childNodes]
      .filter((n) => n.nodeType === 3)
      .map((n) => n.textContent.trim())
      .join(" ")
      .slice(0, 40);
    if (depth <= MAX_DEPTH) {
      const label = el.getAttribute("aria-label");
      out.push(
        `${" ".repeat(depth)}${tag}${text ? ` "${text}"` : ""} [${[r.x, r.y, r.width, r.height].map(Math.round).join(",")}]` +
          ` bg:${color(cs.backgroundColor)} r:${cs.borderRadius} fs:${cs.fontSize} c:${color(cs.color)}` +
          (label ? ` al:${label}` : ""),
      );
    }
    if (tag === "svg") return;
    [...el.children].forEach((c) => walk(c, depth + 1));
  };
  walk(root, 0);
  return out.join("\n");
})();
