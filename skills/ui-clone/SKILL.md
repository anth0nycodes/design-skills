---
name: ui-clone
description: Recreate an existing web UI 1:1 (layout, styling, copy, interactions, microinteractions, and responsive behavior) by inspecting the live page in the user's own browser. Use when the user asks to clone, recreate, copy, replicate, or rebuild an existing page, tool, component, form, tab, or flow ("make a 1:1 of…", "clone the … on site X", "recreate this page so I can iterate on it"). Copies only the part the user names exactly; everything else gets mock UI with basic interactivity.
---

# UI clone

Recreate an existing UI so faithfully that the user can iterate on it as if it were the real thing. Fidelity is measured, not eyeballed: real DOM, real tokens, real behaviors, at every breakpoint.

## 1. Scope before anything else

- **Copy 1:1 only the part the user names**: a form, one tab's content, a modal, a flow. Be exhaustive about that part.
- **Everything else is mock UI**: realistic static content and states, plus basic interactivity (tabs switch, menus open, buttons respond). Don't spend fidelity effort there.
- Only clone the whole page at full fidelity when the user says so explicitly ("clone everything").
- Controls outside the scope (other products, navigation, tool switchers, submit or generate actions that need a backend) look right but do nothing.
- Content that is private or can't be accessed (the user's history, saved items, account data) becomes realistic mock data in the same shape, using public assets where possible.
- If the scope is ambiguous, ask once before capturing.

## 2. Before you start

1. **Read the mistakes log.** Look for `.ui-clone/mistakes.md` in the repo you're building in and apply every lesson in it. If it doesn't exist, create it from [references/mistakes-log.md](references/mistakes-log.md).
2. **Get a browser on the user's real session.** Inspect the live page in the user's own logged-in browser with browser-use / browser-harness, so you see what they see (their account, data, and feature flags). If it isn't installed, follow [references/browser-setup.md](references/browser-setup.md). Don't ask for passwords; if a login wall appears, ask the user to sign in.
3. **Never use the user's personal files** for uploads. Generate synthetic test media (e.g. `ffmpeg -f lavfi -i testsrc2=...` for video, a gradient PNG for images) that has visible motion and change, so you can tell frames apart.

## 3. Capture the live UI

Work at a fixed viewport so screenshots and measurements are comparable (CDP `Emulation.setDeviceMetricsOverride`, e.g. 1440×900, `deviceScaleFactor: 1`). Bring the tab to the foreground: background tabs can pause rendering and auto-dismiss popovers.

For the in-scope part, capture:

- **Every state of every input and flow**: empty, focused, filled, uploading/processing, selected/open, error/validation, disabled, loading, single vs. multiple items, and the result after confirming. Click into each input before and after it has a value.
- **The real code, not a guess**: outer HTML with class names, the computed `:root` design tokens (colors, radius, fonts), exact copy (including punctuation like `’` and `·`), and accessible names. Copy custom SVG icons verbatim; identify icon-library icons by class (e.g. `lucide-*`).
- **Real layout logic**: if something lays out with JS (masonry, fit-measuring, overflow menus, virtualized lists), work out the algorithm and the data order from what's rendered instead of approximating with CSS.
- **Media**: external asset URLs that are public (thumbnails, posters, preview videos) can be referenced directly; private, signed, or expiring URLs cannot.

Save screenshots of every captured state into the project (e.g. a `reference/` folder next to the clone) so they can be compared later. Mention that they may contain account details.

## 4. Interactions and microinteractions

Every interactive element in scope behaves the same as the original. For each one, work through the kinds of interaction it supports. Common ones include:

- **Pointer:** click, repeated click, double click, long press, right click.
- **Hover and focus:** styles, cursor, and anything that appears, hides, or moves.
- **Showing and hiding:** opening, closing, expanding, collapsing, dismissing (outside click, escape, another trigger), and what's kept when it shows again.
- **Selection and state:** selecting, deselecting, toggling, switching, multi-select, disabled and read-only states.
- **Direct manipulation:** dragging, scrubbing, resizing, scrolling, swiping, snapping.
- **Keyboard:** focus order and every key the element responds to.
- **Input and validation:** typing, limits, errors, helper messages, and what enables or blocks an action.
- **Motion:** every transition in both directions, with real durations and easing.
- **Feedback:** loading, progress, success, empty, and error states.

For each, record what the original does, including the less obvious cases:

- what happens on a repeat action
- what happens when another action happens at the same time
- what else on the page changes as a result
- what the control actually does, which may differ from its label

Test anything that might change real data in a way that can't cause harm, and undo it afterwards.

## 5. Responsiveness (required)

The in-scope part matches the original at every screen size it supports, not just the one you started at.

- **Find the breakpoints** from the original itself (its styles, media queries, or layout code) rather than guessing. Check each range between them, plus widths just either side of each breakpoint.
- **Match the device:** emulate the input type for each size (touch on phones and tablets, pointer on desktop) and interact the way that device would.
- **At each size, look for anything that changes:**
  - layout and spacing
  - which components appear, and which component handles a job
  - content and copy
  - behavior, including things that adapt to the space they have
- **Do the full pass from sections 3 and 4 at each size**, not just a screenshot.

## 6. Build

- Follow the host repo's conventions for where prototypes live and how they're structured.
- Mirror the live class names and tokens. Scope the tokens to the clone's root element so they don't leak into the rest of the app.
- Keep mock data in a separate data file, in the live order, with a comment saying where it came from.
- Implement behaviors the way the live page does (same algorithms, same rules), so edge cases match without special-casing.

## 7. Verify (measure, don't eyeball)

For every in-scope view, at every breakpoint, compare live against clone side by side:

1. **Diff the element tree.** Run [scripts/rect-tree.js](scripts/rect-tree.js) in both pages and diff the output (position, size, background, radius, font size, color). Screenshots alone miss small differences.
2. **Replay the interactions** from section 4 on the clone and confirm each behaves the same.
3. **Check animated states in the user's real browser.** Embedded or hidden preview panes may freeze CSS animations.
4. **Run the project's lint and type checks.**

Known, acceptable differences (e.g. the live page reserving a scrollbar's width) should be stated to the user, not silently ignored.

## 8. Clean up and log

- **Put the live site back** exactly as you found it: viewport overrides cleared, test uploads removed, the user's selections restored. Close tabs you opened. If you changed or deleted anything you couldn't restore, tell the user exactly what and offer to fix it.
- **Update `.ui-clone/mistakes.md`** with any mistake from this run (something you missed, misjudged, or broke) and the fix, written generally enough to apply to the next clone.
- Report what's 1:1, what's mocked, and any known differences.
