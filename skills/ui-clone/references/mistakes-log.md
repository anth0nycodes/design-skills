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

## Seed entries

These came from the first full clone this skill was built from. Copy the ones that apply into a new log.

- **Only checked the default view at mobile widths**: other tabs/views looked wrong on mobile. Do instead: run the rect-tree diff on every view at every breakpoint.
- **Approximated a JS layout with CSS**: a masonry grid built with CSS columns put items in the wrong order. Do instead: read how the live layout places items and recover the data order from it.
- **Missed second-click behavior**: inputs didn't deselect when clicked again. Do instead: click every trigger twice and record what happens.
- **Missed tooltips**: Do instead: hover every element that has a tooltip trigger and capture copy, position, and delay.
- **Layout shift on hover**: hover-only icons pushed content. Do instead: reserve their space.
- **Only enter animations**: layers vanished instantly on close. Do instead: implement exit animations with the real durations.
- **Trusted a control's label**: a button labelled "Change video" deleted the user's live video. Do instead: trigger destructive-looking controls with the file picker intercepted, and restore state afterward.
- **Media flows only half-built**: scrubbing didn't re-render frames, and annotations ignored the time they belonged to. Do instead: test media controls by scrubbing, playing, and returning to earlier positions.
