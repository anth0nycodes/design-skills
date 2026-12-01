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
