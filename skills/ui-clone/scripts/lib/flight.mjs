// Next.js App Router flight payload (RSC): which client components the page renders, and the props the server
// passed to each, so the agent doesn't have to dig through flight.txt by hand. Parsed only, never run.

// The JSON value that starts at text[start] ("{" or "["), as a string. Respects strings and escapes.
function balanced(text, start) {
  const open = text[start];
  const close = open === "{" ? "}" : "]";
  let depth = 0;
  let inStr = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (ch === "\\") i++;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === open || ch === "{" || ch === "[") depth++;
    else if (ch === close || ch === "}" || ch === "]") {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

// Shorten a props value for reading: nested React elements become "<tag>", long strings are cut.
function elide(v, depth = 0) {
  if (typeof v === "string") return v.length > 300 ? v.slice(0, 300) + "…" : v;
  if (Array.isArray(v)) {
    if (v[0] === "$" && typeof v[1] === "string") return `<${v[1].replace(/^\$L/, "client:")}>`;
    if (depth > 4) return `[${v.length} items]`;
    return v.slice(0, 12).map((x) => elide(x, depth + 1)).concat(v.length > 12 ? [`…${v.length - 12} more`] : []);
  }
  if (v && typeof v === "object") {
    if (depth > 4) return "{…}";
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "children" && depth > 0 ? elide(x, 5) : elide(x, depth + 1)]));
  }
  return v;
}

export function parseFlight(flight) {
  const refs = new Map();
  for (const m of flight.matchAll(/^([0-9a-f]+):I(\[.*\])$/gm)) {
    try {
      const [id, chunks, name] = JSON.parse(m[2]);
      refs.set(m[1], { ref: m[1], module: String(id), export: name, chunks: chunks.filter((c) => typeof c === "string" && c.endsWith(".js")).length, rendered: 0, props: [] });
    } catch {}
  }
  // Trees Next ships for other outcomes (404, 403, 401, error) but doesn't render on this page.
  const fallback = [];
  for (const m of flight.matchAll(/"(notFound|forbidden|unauthorized|globalError|errorComponent)":(?=[[{])/g)) {
    const start = m.index + m[0].length;
    const v = balanced(flight, start);
    if (v) fallback.push([start, start + v.length, m[1]]);
  }
  const inFallback = (i) => fallback.find(([a, b]) => i >= a && i < b)?.[2];
  // Uses: ["$","$L<ref>",<key>,{props}]
  for (const m of flight.matchAll(/\["\$","\$L([0-9a-f]+)",(?:null|"(?:[^"\\]|\\.)*"),(?=\{)/g)) {
    const r = refs.get(m[1]);
    if (!r) continue;
    const fb = inFallback(m.index);
    if (fb) {
      r.onlyIn = [...new Set([...(r.onlyIn || []), fb])];
      continue;
    }
    r.rendered++;
    if (r.props.length >= 3) continue;
    const raw = balanced(flight, m.index + m[0].length);
    if (!raw) continue;
    try {
      r.props.push(elide(JSON.parse(raw)));
    } catch {
      r.props.push(raw.slice(0, 600));
    }
  }
  // A ref can also be passed around as a value ("$L<ref>") rather than rendered in place.
  for (const r of refs.values()) {
    if (r.rendered || r.onlyIn) continue;
    r.passedAsValue = [...flight.matchAll(new RegExp(`"\\$L${r.ref}"`, "g"))].some((m) => !inFallback(m.index));
  }
  return [...refs.values()];
}
