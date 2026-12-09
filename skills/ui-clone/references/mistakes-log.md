# Mistakes log template

Copy this into the repo you're cloning in, at `.ui-clone/mistakes.md`. Read it before every clone; append to it after every clone.

---

```markdown
# UI clone mistakes log

This file is read by coding agents before they recreate an existing UI with the `ui-clone` skill, and
updated after each clone. Each entry is a mistake made on a past clone (something missed, misjudged, or
broken) and what fixes it, written generally enough to apply to the next clone. Keep entries short; merge
duplicates; delete entries that no longer apply.

## Entries

- **<short title>** (<date>, <what was being cloned>)
  - What went wrong: …
  - Do instead: …
```

---

## Starter entries

General lessons from earlier clones. Copy them into a new log.

- **Checked only the default state**
  - What went wrong: a view looked right at one size, or in its first state, and was wrong in others.
  - Do instead: check every view × every state × every breakpoint, not just what loads first.
- **Approximated instead of reading the real thing**
  - What went wrong: rebuilt a behavior from how it looked, so ordering, timing, or edge cases came out wrong.
  - Do instead: read how the original actually does it (layout logic, data order, durations, rules) and copy that.
- **Tested each interaction only once**
  - What went wrong: missed what happens on a repeat action, or on a different action while something is already open.
  - Do instead: repeat each interaction, combine interactions, and try them in different orders.
- **Missed UI that only appears under certain conditions**
  - What went wrong: parts of the interface that appear only in certain situations were never captured.
  - Do instead: before calling a capture complete, list the conditions that can reveal or change UI (interaction, time, data, errors, limits, permissions, empty or full states) and trigger each one.
- **Checked a change only where it happened**
  - What went wrong: a change in one place also affected other parts of the page (layout, labels, counts, other controls' states), and those effects were missed.
  - Do instead: after any state change, check the whole in-scope area for anything else that moved, changed, or reset.
- **Built only one direction of a transition**
  - What went wrong: things appeared correctly but disappeared or reversed wrongly.
  - Do instead: build and check both directions: open/close, enter/exit, expand/collapse, select/deselect.
- **Trusted labels instead of effects**
  - What went wrong: a control did something other than its name suggested and changed the user's real data.
  - Do instead: confirm what a control does in a safe way before relying on it, and restore anything changed on the original.
- **Tested features that change over time as single snapshots**
  - What went wrong: features that change over time or keep state were only checked once, at one moment.
  - Do instead: move forward, back, and away and back again; check what's kept after closing and reopening.
- **Copied the server HTML and missed client-only variants**
  - What went wrong: the served HTML showed one variant (e.g. `Ctrl` shortcuts); after hydration the page showed another, chosen from `navigator`, `matchMedia` or saved settings.
  - Do instead: compare `html/ssr.html` with the hydrated DOM in the capture, and search the modules for `navigator`, `userAgent`, `matchMedia` and `localStorage` to find client-only variants.
- **Missed assets referenced from unusual places**
  - What went wrong: rewrote `src`/`srcSet` but not `<image href>` inside SVG, CSS `url()`, or paths that were already absolute, so assets 404'd silently.
  - Do instead: rewrite asset paths in one place that accepts both `/path` and `https://origin/path`, then check the clone's network requests for 404s on every asset type.
- **Installed the runtime version instead of the wrapper version**
  - What went wrong: a bundle reported a library's runtime version; installing that number as the wrapper package failed or pulled a different runtime.
  - Do instead: find which wrapper release pins that runtime (`npm view <pkg> versions` and its `dependencies`) and install that exact wrapper.
- **Diffed random content**
  - What went wrong: random rotations, marquees, shuffled testimonials and live counters buried real layout differences.
  - Do instead: let `compare.mjs` filter whatever differs between two loads of the same page, and check page height first: it catches real layout drift at once.

- **Hand-converted a framework page instead of starting from its component tree**
  - What went wrong: on a Next.js App Router site, rebuilt sections from the static HTML, so interactive parts were dead and dozens of runtime differences remained.
  - Do instead: generate the page from the flight payload with `port.mjs`, which keeps every client component with its real props, then fix what compare reports.
- **Missed a widget the DOM tools couldn't see**
  - What went wrong: a floating chat launcher lived in a closed shadow root, so no section file, dump or compare showed it, and the clone shipped without it.
  - Do instead: read "Outside the sections" in `SUMMARY.md` and rebuild each listed item (or note why it's skipped).
- **Waited on a long run without a stall check**
  - What went wrong: a background compare stopped making progress and the wait went on for minutes.
  - Do instead: watch a long run's progress (its log lines or `STATUS.json`), not only its exit, and stop it when nothing new appears for a few minutes.
