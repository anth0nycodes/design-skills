---
name: ui-clone
description: Recreate an existing web UI 1:1 (layout, styling, copy, interactions, microinteractions, and responsive behavior) from the live page. Use when the user asks to clone, recreate, copy, replicate, or rebuild an existing page, tool, component, form, tab, or flow ("make a 1:1 of…", "clone the … on site X", "recreate this page so I can iterate on it"). Copies only the part the user names exactly; everything else gets mock UI with basic interactivity.
---

# UI clone

Recreate an existing UI so faithfully that the user can iterate on it as if it were the real thing. Fidelity is measured, not eyeballed: real DOM, real tokens, real behaviors, at every breakpoint.

Work in three moves: **capture** everything once with a headless script, **build** section by section from the captured files, **verify** with a second script. Scripts do the measuring; you read their short summaries and open only the files the current section needs. That is what keeps a clone fast and cheap.

## 1. Scope before anything else

- **Copy 1:1 only the part the user names**: a form, one tab's content, a modal, a flow. Be exhaustive about that part.
- **Everything else is mock UI**: realistic static content and states, plus basic interactivity (tabs switch, menus open, buttons respond). Don't spend fidelity effort there.
- Only clone the whole page at full fidelity when the user says so explicitly ("clone everything").
- Controls outside the scope (other products, navigation, tool switchers, submit or generate actions that need a backend) look right but do nothing.
- Content that is private or can't be accessed (the user's history, saved items, account data) becomes realistic mock data in the same shape, using public assets where possible.
- If the scope is ambiguous, ask once before capturing.

## 2. Before you start

1. **Create the project first, then capture into it.** Scaffolders (`create-next-app` and similar) refuse a folder that already holds files, `.ui-clone/` included.
2. **Read the mistakes log.** Look for `.ui-clone/mistakes.md` in the repo you're building in and apply every lesson in it. If it doesn't exist, create it from [references/mistakes-log.md](references/mistakes-log.md).
3. **Install the scripts once:** `npm install --prefix <this skill>/scripts`. They drive the installed Google Chrome headless; if there is none, also run `npx --prefix <this skill>/scripts playwright install chromium`.
4. **Logged-in pages:** the capture must see what the user sees. Either attach to the user's own Chrome (`--cdp`, see [references/browser-setup.md](references/browser-setup.md)) or pass a Playwright storage state (`--storage`). Never ask for passwords; if a login wall appears, ask the user to sign in.
5. **Keep the capture out of the project's checks.** `.ui-clone/` holds the site's minified bundles: add `.ui-clone/**` to the lint ignores (ESLint can crash on them) and to the type-check excludes before running either.
6. **Never use the user's personal files** for uploads. Generate synthetic test media (e.g. `ffmpeg -f lavfi -i testsrc2=...` for video, a gradient PNG for images) that has visible motion and change, so you can tell frames apart.

## 3. Capture (one command, before writing any code)

```bash
node <this skill>/scripts/capture.mjs <url> --out .ui-clone/capture/<name> [--root "<selector for the in-scope part>"]
```

It takes one to three minutes and prints one line. If you run it in the background, check `STATUS.json` in the output folder (`running`, `done` or `failed` with the error) instead of watching its output. In one headless pass it:

- picks widths from the page's own CSS breakpoints and captures each in light and (if the CSS has one) dark theme;
- scrolls every page through so lazy content and reveal-on-scroll settle, then records every visible element's page position, size and key computed styles, plus full-page and per-section screenshots;
- saves the server HTML, the hydrated DOM at the widest and narrowest width, each section's HTML (plus parts hidden at 1440px, such as a mobile menu), every stylesheet, the `:root` tokens per theme, every font the CSS references (loaded or not), images, videos, canvases (with context type), and Rive/Lottie files including variants named in the code but not loaded (e.g. mobile-only);
- lists values JavaScript wrote into the DOM after the server HTML (inline styles, link query strings, canvas sizes) in `runtime.json`;
- records running CSS animations, transitions, scroll-driven timelines and elements moved by JavaScript;
- hovers and clicks every interactive element at the widest and narrowest width, ignoring the page's own background activity, and records what changed, what opened, and a screenshot of each opened state (navigation is blocked, forms aren't submitted);
- flags UI that no section holds: fixed or sticky elements outside the sections (chat launchers, banners), and widgets inside closed shadow roots, which no DOM dump or compare can see (their markup and a screenshot are saved);
- downloads the JavaScript, splits bundles (webpack, Turbopack) into one readable file per module **without running them**, and ranks modules by how much of each section's copy and class names they contain. For Next.js it also lists the client components the page actually renders, each with its module and the props the server passed it.

**Read `SUMMARY.md` first.** Then open only what the section you're building needs:

| need | open |
|---|---|
| markup and class names | `sections/NN.html` |
| what it looks like | `shots/sections/<width>-<theme>-NN.jpg` (one section, not the full page) |
| exact positions and styles | `grep` the section in `tree/<width>-<theme>.txt` |
| tokens, fonts | `tokens.json`, `fonts.json`, `css/` |
| behavior | the module listed for that section in `SUMMARY.md` → `modules/<id>.js` |
| data, icons, markup inside a module | `node <this skill>/scripts/extract.mjs modules/<id>.js [name]` |
| props of a Next.js client component | `next/client-refs.json` |
| parts hidden at 1440px | `sections/hidden-NN.html`, `html/dom-<narrowest>-light.html` |
| what JavaScript wrote at load | `runtime.json` |
| floating UI, closed shadow roots | `loose-ui.json`, `shadow/N.html`, `shots/shadow-N.png` |
| hover and click results | `interactions.json`, `shots/probes/` |
| what moves | `motion.json` |

Rules that keep this cheap:

- Don't re-measure in a browser what the capture already has. Don't dump the DOM or computed styles through a browser tool.
- Search before reading: `grep -l` a class name or a line of copy from `sections/NN.html` across `modules/` to find the component, then read that one file. Never page through minified bundles.
- Pull data out of a module with `extract.mjs` instead of copying it by hand: with no name it lists the module's exports and big literals; with a name it prints that value as JSON, and `jsx()` trees (icon maps, logo sets, static components) as JSX ready to paste (`--html` for HTML). It parses only and never runs site code.
- Pipe big command output to a file and read slices; keep tool output small.
- Batch: write a whole section (or several) per step, not one element at a time.

The capture is the reference. Re-run it only when the live site changes or you need a state it doesn't cover.

### Next.js App Router sites: port, don't hand-convert

When `SUMMARY.md` lists Next.js client components, the flight payload (`next/flight.txt`) is the page's exact component tree with the props the server passed. Start from it, not from `sections/NN.html`:

```bash
node <this skill>/scripts/port.mjs --capture .ui-clone/capture/<name> --app . [--skip <ExportName,...>] [--map <id>=<package>]
```

It writes `app/layout.tsx`, `app/page.tsx` and `components/site/` (the shell, a header/footer and one file per page section, server markup inline), ports every client module they need from `modules/` to `lib/site/m<id>.js` (code as shipped; React, React DOM, Next.js internals and the animation and Rive packages mapped to npm; analytics and consent providers replaced by their children; shared factories ported once so contexts aren't duplicated), copies the site's CSS and its fonts to `public/site/`, and prints the packages to install and anything it couldn't map. Then:

- `npm install` what it printed; for a module it reports as not captured (a lazily loaded chunk), pass `--map <id>=<package>` when the code shows which package it is, or stub it.
- Add `lib/site/**` to the ESLint ignores; it is minified site code.
- Root-relative asset URLs (images, `.riv`, `/_next/image`) keep working when unknown paths go to the live site: in `next.config`, `async rewrites() { return { fallback: [{ source: "/:path*", destination: "https://<live host>/:path*" }] }; }`. Copy files into `public/` instead when the clone must work offline or ship.
- Widgets in closed shadow roots (`SUMMARY.md` → Outside the sections) are usually third-party (chat, support): `--skip` their component and build a static stand-in from `shadow/N.html` and its screenshot.
- Build, start, and check the console for runtime errors before comparing. Then fix what compare reports in the generated files like any other code.

## 4. Interactions and microinteractions

Every interactive element in scope behaves the same as the original. The probes cover hover and click; for anything else, check by hand in a real browser (the user's, or a browser tool). Kinds of interaction to cover:

- **Pointer:** click, repeated click, double click, long press, right click.
- **Hover and focus:** styles, cursor, and anything that appears, hides, or moves.
- **Showing and hiding:** opening, closing, expanding, collapsing, dismissing (outside click, escape, another trigger), and what's kept when it shows again.
- **Selection and state:** selecting, deselecting, toggling, switching, multi-select, disabled and read-only states.
- **Direct manipulation:** dragging, scrubbing, resizing, scrolling, swiping, snapping.
- **Keyboard:** focus order and every key the element responds to.
- **Input and validation:** typing, limits, errors, helper messages, and what enables or blocks an action.
- **Motion:** every transition in both directions, with real durations and easing (from `motion.json`, `interactions.json` and the module code).
- **Feedback:** loading, progress, success, empty, and error states.

For each, record what the original does, including the less obvious cases: what happens on a repeat action, when another action happens at the same time, what else on the page changes, and what the control actually does (which may differ from its label). Test anything that might change real data only in a way that can't cause harm, and undo it afterwards.

## 5. Responsiveness (required)

The in-scope part matches the original at every screen size it supports. The capture already gives you each breakpoint's layout (section heights per width in `SUMMARY.md`, `tree/` and screenshots per width). At each width look for changes in layout and spacing, which components appear, copy, and behavior. Phones and tablets are captured with touch emulation; check touch-only behavior (swipe, tap-to-open) by hand.

## 6. Build

- Follow the host repo's conventions for where prototypes live and how they're structured.
- Build section by section from `sections/NN.html` (on Next.js App Router sites, from what `port.mjs` generated): keep the live element structure, class names and copy. Where the live site's compiled CSS can be used as-is, use it; otherwise mirror its tokens, scoped to the clone's root element so they don't leak into the rest of the app.
- **Reusing the site's compiled CSS in a Tailwind project** (e.g. `create-next-app` with Tailwind v4): the compiled file already contains its own reset and every utility the site uses. Serve it as a static file and link it, and don't also import the project's `@import "tailwindcss"` stylesheet on those pages, or two resets and two sets of utilities fight. Keep its relative `url()` paths working by hosting the font and image files at the same relative paths (`fonts.json` → `referencedByCss` maps each one to its captured file). A class the compiled CSS doesn't contain does nothing, so new styling the clone needs goes in a small scoped stylesheet or inline styles, not new utility classes.
- **Runtime state isn't markup.** Inline styles, sizes and URL parameters listed in `runtime.json` were written by JavaScript (measured heights, animation frames, tracking ids). Port the component that writes them instead of copying the values, and strip per-visit ids from links.
- Port behavior from the module the capture points to (same algorithms, timings and rules), so edge cases match without special-casing.
- Keep mock data in a separate data file, in the live order, with a comment saying where it came from.
- Assets: public URLs can be referenced directly; private, signed or expiring ones cannot. Check font and asset licenses before anything is published.

## 7. Verify (measure, don't eyeball)

```bash
node <this skill>/scripts/compare.mjs --live <url> --clone <local url> --capture .ui-clone/capture/<name> --out .ui-clone/compare [--root "<selector>"]
```

For every captured width and theme it loads the live page twice and the clone twice, aligns the element trees, and leaves out anything that changed between two loads of the same page (random picks, counters, running animations) and empty 1×1 elements (injected third-party roots, pixels). It reports page height, then only real differences: elements missing or extra, sizes, positions relative to their parent (a shift is reported once, where it starts), and style values. It prints one line per state; details are in `report.md`, which is rewritten after every state, so a run that is stopped keeps what it measured. A state that doesn't finish within `--timeout` (180s) is retried once, then reported as an error while the rest go on.

- **Compare against a production build** (`next build && next start`, or the framework's equivalent), not a dev server: a dev server compiles on request and can stall under several page loads at once. If you must use a dev server, pass `--parallel 1`.
- **Run one compare at a time.** Two at once double the page loads and make both slow and flaky.
- Content that rotates on a timer (testimonials, carousels, counters) can still differ between the live page and the clone. `SUMMARY.md` lists what changed on its own during the capture: pass the specific ones to `--ignore`, and say so in your report. Skip broad ones (`span.sr-only`, plain layout wrappers): an ignored element hides everything inside it.

1. **Fix until every state reads `height ✓` with no missing elements**, working from the first issue down: one early shift causes the rest.
2. **Compare states after an interaction** with `--before` (a script run in both pages before measuring, e.g. `document.querySelector('[aria-label="Open menu"]').click()`).
3. **Replay the interactions** from section 4 on the clone and confirm each behaves the same. Check animation timing in a real, foregrounded browser; headless and background tabs can throttle animation frames.
4. **Run the project's lint and type checks.**

Known, acceptable differences (e.g. a third-party widget you replaced with a static button) should be stated to the user, not silently ignored.

## 8. Clean up and log

- **Put the live site back** exactly as you found it if you changed anything by hand: test uploads removed, the user's selections restored. Close tabs you opened. If you changed or deleted anything you couldn't restore, tell the user exactly what and offer to fix it.
- **Update `.ui-clone/mistakes.md`** with any mistake from this run (something you missed, misjudged, or broke) and the fix, written generally enough to apply to the next clone.
- `.ui-clone/capture/` can hold the site's own fonts, scripts and account details: keep it out of commits (add it to `.gitignore`).
- Report what's 1:1, what's mocked, and any known differences, with the last compare table.
