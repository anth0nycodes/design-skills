#!/usr/bin/env node
// Read data, icons and markup out of a captured module without running it: parses the module, finds an export or
// variable, and resolves its value statically. Literals, arrays, objects and string building come out as JSON;
// jsx()/jsxs() call trees (React components, icon maps) come out as JSX markup you can paste. Nothing is executed.
import fs from "node:fs";
import * as acorn from "acorn";
import { generate } from "astring";
import { parseArgs } from "./lib/browser.mjs";

const HELP = `Usage: node extract.mjs <module.js> [name] [options]

  (no name)      list the module's exports and top-level names, with what each one is
  <name>         an export name or variable: print its value as JSON (JSX trees as markup strings)
  --html         render markup as HTML (class, stroke-width) instead of JSX (className, strokeWidth)
  --depth <n>    how deep to follow references to other variables (default 6)

Examples:
  node extract.mjs modules/485173.js                 what does this module export?
  node extract.mjs modules/485173.js BrandLogo       every logo in the map, as JSX
  node extract.mjs modules/243660.js l               the testimonial array behind RotatingWall`;

const args = parseArgs(process.argv.slice(2), { flags: ["html", "help"] });
const [file, name] = args._;
if (!file || args.help) {
  console.log(HELP);
  process.exit(file ? 0 : 1);
}
const HTML = !!args.html;
const MAX_DEPTH = Number(args.depth ?? 6);
const code = fs.readFileSync(file, "utf8");
const parseOpts = { ecmaVersion: "latest", allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true, allowHashBang: true };
let ast;
try {
  ast = acorn.parse(code, { ...parseOpts, sourceType: "script" });
} catch {
  ast = acorn.parse(code, { ...parseOpts, sourceType: "module" });
}
const src = (n) => {
  try {
    return generate(n);
  } catch {
    return code.slice(n.start, n.end);
  }
};
const short = (n, len = 80) => src(n).replace(/\s+/g, " ").slice(0, len);

// Scope: declarations anywhere in the module. Minified code reuses short names inside nested functions, so the
// least-nested declaration of a name wins. Exports: e.s(["Name", () => local, ...]) (Turbopack), exports.Name / Object.defineProperty
// (CommonJS), and `export` statements.
const decls = new Map();
const exportsMap = new Map();
const declDepth = new Map();
const visit = (n, fn, fd = 0) => {
  if (!n || typeof n !== "object") return;
  fn(n, fd);
  const inner = fd + (/Function/.test(n.type) ? 1 : 0);
  for (const k in n) {
    if (k === "loc") continue;
    const v = n[k];
    if (Array.isArray(v)) v.forEach((c) => visit(c, fn, inner));
    else if (v && typeof v === "object" && v.type) visit(v, fn, inner);
  }
};
const declare = (name, node, fd) => {
  if (declDepth.has(name) && declDepth.get(name) <= fd) return;
  declDepth.set(name, fd);
  decls.set(name, node);
};
visit(ast, (n, fd) => {
  if (n.type === "VariableDeclarator" && n.id.type === "Identifier" && n.init) declare(n.id.name, n.init, fd);
  if (n.type === "FunctionDeclaration" && n.id) declare(n.id.name, n, fd - 1);
  if (n.type === "CallExpression" && n.callee.type === "MemberExpression" && n.callee.property.name === "s" && n.arguments[0]?.type === "ArrayExpression") {
    const el = n.arguments[0].elements;
    for (let i = 0; i + 1 < el.length; i += 2) {
      if (el[i]?.type !== "Literal") continue;
      const f = el[i + 1];
      const body = f && (f.type === "ArrowFunctionExpression" || f.type === "FunctionExpression") ? (f.body.type === "BlockStatement" ? f.body.body.find((s) => s.type === "ReturnStatement")?.argument : f.body) : null;
      if (body) exportsMap.set(String(el[i].value), body);
    }
  }
  if (n.type === "CallExpression" && src(n.callee) === "Object.defineProperty" && n.arguments[1]?.type === "Literal" && n.arguments[2]?.type === "ObjectExpression") {
    const get = n.arguments[2].properties.find((p) => (p.key.name ?? p.key.value) === "get")?.value;
    const ret = get?.body?.type === "BlockStatement" ? get.body.body.find((s) => s.type === "ReturnStatement")?.argument : get?.body;
    if (ret && String(n.arguments[1].value) !== "__esModule") exportsMap.set(String(n.arguments[1].value), ret);
  }
  if (n.type === "AssignmentExpression" && n.left.type === "MemberExpression" && /^(exports|module\.exports)$/.test(src(n.left.object)) && !n.left.computed) exportsMap.set(n.left.property.name, n.right);
  if (n.type === "ExportNamedDeclaration" && n.declaration?.declarations) for (const d of n.declaration.declarations) exportsMap.set(d.id.name, d.init);
  if (n.type === "ExportDefaultDeclaration") exportsMap.set("default", n.declaration);
});

const isFn = (n) => n && (n.type === "ArrowFunctionExpression" || n.type === "FunctionExpression" || n.type === "FunctionDeclaration");
const returned = (fn) => {
  if (fn.body.type !== "BlockStatement") return fn.body;
  let r = null;
  visit(fn.body, (n) => {
    if (!r && n.type === "ReturnStatement" && n.argument) r = n.argument;
  });
  return r;
};
const jsxCallee = (n) => {
  if (n?.type !== "CallExpression") return false;
  const c = n.callee.type === "SequenceExpression" ? n.callee.expressions.at(-1) : n.callee;
  const nm = c.type === "MemberExpression" ? c.property.name : c.type === "Identifier" ? c.name : "";
  return /^(jsx|jsxs|jsxDEV|createElement)$/.test(nm);
};
const importOf = (n) => (n?.type === "CallExpression" && n.callee.type === "MemberExpression" && /^(i|r|require)$/.test(n.callee.property?.name ?? "") && n.arguments[0]?.type === "Literal" ? n.arguments[0].value : null);
const UNRESOLVED = Symbol("unresolved");

// Static value of an expression, or UNRESOLVED.
function value(n, depth, seen) {
  if (!n) return null;
  switch (n.type) {
    case "Literal":
      return n.value;
    case "TemplateLiteral": {
      let s = n.quasis[0].value.cooked;
      for (let i = 0; i < n.expressions.length; i++) {
        const v = value(n.expressions[i], depth, seen);
        s += (v === UNRESOLVED || typeof v === "object" ? `\${${short(n.expressions[i], 40)}}` : String(v)) + n.quasis[i + 1].value.cooked;
      }
      return s;
    }
    case "UnaryExpression": {
      if (n.operator === "void") return null;
      const v = value(n.argument, depth, seen);
      if (v === UNRESOLVED) return UNRESOLVED;
      return n.operator === "!" ? !v : n.operator === "-" ? -v : n.operator === "+" ? +v : UNRESOLVED;
    }
    case "BinaryExpression": {
      const a = value(n.left, depth, seen);
      const b = value(n.right, depth, seen);
      if (a === UNRESOLVED || b === UNRESOLVED || typeof a === "object" || typeof b === "object") return UNRESOLVED;
      const ops = { "+": (x, y) => x + y, "-": (x, y) => x - y, "*": (x, y) => x * y, "/": (x, y) => x / y, "%": (x, y) => x % y, "**": (x, y) => x ** y };
      return ops[n.operator] ? ops[n.operator](a, b) : UNRESOLVED;
    }
    case "ArrayExpression":
      return n.elements.map((e) => (e?.type === "SpreadElement" ? `...${short(e.argument, 40)}` : out(value(e, depth, seen), e)));
    case "ObjectExpression": {
      const o = {};
      for (const p of n.properties) {
        if (p.type === "SpreadElement") o[`...${short(p.argument, 30)}`] = out(value(p.argument, depth, seen), p.argument);
        else o[p.computed ? `[${short(p.key, 30)}]` : (p.key.name ?? String(p.key.value))] = out(value(p.value, depth, seen), p.value);
      }
      return o;
    }
    case "Identifier": {
      if (n.name === "undefined") return null;
      if (depth >= MAX_DEPTH || seen.has(n.name) || !decls.has(n.name)) return UNRESOLVED;
      const imp = importOf(decls.get(n.name));
      if (imp != null) return UNRESOLVED;
      return value(decls.get(n.name), depth + 1, new Set([...seen, n.name]));
    }
    case "MemberExpression": {
      const o = value(n.object, depth, seen);
      const k = n.computed ? value(n.property, depth, seen) : n.property.name;
      if (o && typeof o === "object" && k !== UNRESOLVED && k in o) return o[k];
      return UNRESOLVED;
    }
    case "CallExpression": {
      if (jsxCallee(n)) return { __markup: render(n, depth, seen) };
      // ("").concat(a, b) and "x".concat(...) build strings.
      if (n.callee.type === "MemberExpression" && n.callee.property.name === "concat") {
        const base = value(n.callee.object, depth, seen);
        if (typeof base === "string") return base + n.arguments.map((a) => { const v = value(a, depth, seen); return v === UNRESOLVED || typeof v === "object" ? `\${${short(a, 30)}}` : String(v); }).join("");
      }
      return UNRESOLVED;
    }
    case "ConditionalExpression":
    case "LogicalExpression":
      return UNRESOLVED;
    case "ArrowFunctionExpression":
    case "FunctionExpression":
    case "FunctionDeclaration": {
      const r = returned(n);
      if (r && jsxCallee(r)) return { __markup: render(r, depth, seen), __props: n.params[0] ? short(n.params[0], 60) : null };
      return UNRESOLVED;
    }
    case "SequenceExpression":
      return value(n.expressions.at(-1), depth, seen);
    default:
      return UNRESOLVED;
  }
}
const out = (v, n) => (v === UNRESOLVED ? `<expr: ${short(n)}>` : v && v.__markup != null ? v.__markup : v);

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
const escText = (s) => (HTML ? esc(s) : String(s).replace(/[{}<>]/g, (c) => `{${JSON.stringify(c)}}`));
const keepCamel = new Set(["viewBox", "preserveAspectRatio", "gradientUnits", "gradientTransform", "maskUnits", "patternUnits", "clipPathUnits", "stdDeviation", "maskContentUnits", "patternContentUnits", "filterUnits", "primitiveUnits"]);
const htmlAttr = (k) => ({ className: "class", htmlFor: "for", xlinkHref: "xlink:href", xmlSpace: "xml:space" })[k] ?? (keepCamel.has(k) ? k : k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()));
const cssProp = (k) => (k.startsWith("--") ? k : k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()));

function children(n, depth, seen) {
  if (!n) return "";
  if (n.type === "ArrayExpression") return n.elements.map((e) => children(e, depth, seen)).join("");
  if (jsxCallee(n)) return render(n, depth, seen);
  const v = value(n, depth, seen);
  if (v === UNRESOLVED) return HTML ? `<!-- ${short(n, 60)} -->` : `{${short(n, 60)}}`;
  if (v == null || typeof v === "boolean") return "";
  if (v.__markup != null) return v.__markup;
  if (typeof v === "object") return HTML ? `<!-- ${short(n, 60)} -->` : `{${short(n, 60)}}`;
  return escText(v);
}

function render(n, depth, seen) {
  const [tagNode, props] = n.arguments;
  let tag;
  if (tagNode.type === "Literal") tag = tagNode.value;
  else if (tagNode.type === "MemberExpression" && tagNode.object.type === "MemberExpression") tag = tagNode.property.name; // t.Fragment etc.
  else if (tagNode.type === "MemberExpression") tag = tagNode.property.name === "Fragment" ? "" : `${tagNode.property.name}`;
  else tag = tagNode.name; // a component defined in (or imported into) this module
  const fragment = tag === "" || tag === "Fragment";
  let attrs = "";
  let kids = "";
  for (const p of props?.properties ?? []) {
    if (p.type === "SpreadElement") {
      attrs += HTML ? ` data-spread="${esc(short(p.argument, 30))}"` : ` {...${short(p.argument, 30)}}`;
      continue;
    }
    const key = p.key.name ?? String(p.key.value);
    if (key === "children") {
      kids = children(p.value, depth, seen);
      continue;
    }
    if (key === "key" || key === "ref") continue;
    const v = value(p.value, depth, seen);
    if (key === "style" && v && typeof v === "object" && v !== UNRESOLVED) {
      attrs += HTML
        ? ` style="${esc(Object.entries(v).map(([k, x]) => `${cssProp(k)}:${x}`).join(";"))}"`
        : ` style={${JSON.stringify(v)}}`;
      continue;
    }
    if (v === UNRESOLVED || (v && typeof v === "object")) {
      attrs += HTML ? ` data-expr-${htmlAttr(key)}="${esc(short(p.value, 50))}"` : ` ${key}={${short(p.value, 60)}}`;
      continue;
    }
    if (v === false || v == null) continue;
    if (HTML) attrs += ` ${htmlAttr(key)}${v === true ? "" : `="${esc(v)}"`}`;
    else attrs += typeof v === "string" ? ` ${key}=${JSON.stringify(v)}` : ` ${key}={${JSON.stringify(v)}}`;
  }
  if (fragment) return kids;
  if (typeof tag !== "string") tag = "Unknown";
  return kids ? `<${tag}${attrs}>${kids}</${tag}>` : HTML && !/^(path|rect|circle|line|stop|use|ellipse|polygon|polyline|img|br|hr|input|meta|link)$/.test(tag) ? `<${tag}${attrs}></${tag}>` : `<${tag}${attrs} />`;
}

if (!name) {
  const kind = (n) => {
    if (!n) return "?";
    if (isFn(n)) return jsxCallee(returned(n)) ? "component (returns JSX)" : "function";
    if (n.type === "ObjectExpression") {
      const fns = n.properties.filter((p) => p.type === "Property" && isFn(p.value) && jsxCallee(returned(p.value))).length;
      return fns ? `object, ${n.properties.length} keys (${fns} render JSX)` : `object, ${n.properties.length} keys`;
    }
    if (n.type === "ArrayExpression") return `array, ${n.elements.length} items`;
    if (n.type === "Literal") return typeof n.value;
    if (importOf(n) != null) return `import of module ${importOf(n)}`;
    return n.type;
  };
  const target = (n) => (n?.type === "Identifier" && decls.has(n.name) ? decls.get(n.name) : n);
  console.log(exportsMap.size ? "Exports:" : "No exports found.");
  for (const [k, n] of exportsMap) console.log(`  ${k}${n.type === "Identifier" ? ` (= ${n.name})` : ""}: ${kind(target(n))}`);
  const big = [...decls.entries()].filter(([, n]) => n.type === "ObjectExpression" || n.type === "ArrayExpression" || (isFn(n) && jsxCallee(returned(n))));
  if (big.length) {
    console.log("Top-level data and components:");
    for (const [k, n] of big) console.log(`  ${k}: ${kind(n)}, ${(n.end - n.start).toLocaleString()} chars`);
  }
  process.exit(0);
}

const node = exportsMap.has(name) ? exportsMap.get(name) : decls.get(name);
if (!node) {
  console.error(`No export or variable named "${name}". Run without a name to list them.`);
  process.exit(1);
}
const v = value(node, 0, new Set());
const result = v === UNRESOLVED ? `<expr: ${short(node, 200)}>` : v && v.__markup != null ? v.__markup : v;
console.log(typeof result === "string" ? result : JSON.stringify(result, (k, x) => (x && x.__markup != null ? x.__markup : x), 1));
