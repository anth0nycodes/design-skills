# anthony-design-kit

Personal agent skills for design work. Each skill is a folder under `skills/` with a `SKILL.md` (YAML frontmatter with `name` and `description`, then instructions) and any supporting files it links to.

## Skills

| Skill | What it does |
| --- | --- |
| [`ui-clone`](skills/ui-clone/SKILL.md) | Recreates an existing web UI 1:1 (layout, styling, interactions, microinteractions, every breakpoint) by inspecting the live page in your own browser. Copies only the part you name; the rest is mock UI with basic interactivity. |

## Install

**Claude Code**: copy (or symlink) a skill folder into your skills directory:

```bash
# all projects
cp -R skills/ui-clone ~/.claude/skills/

# one project
cp -R skills/ui-clone <project>/.claude/skills/
```

**Codex and other agents that read skill folders**: copy the folder into that agent's skills directory (e.g. `~/.codex/skills/`).

**Other agents**: point the agent at the skill's `SKILL.md` (for example from `AGENTS.md`) and keep the folder's relative links intact.

## Requirements

`ui-clone` drives your own logged-in Chrome with [browser-use / browser-harness](https://github.com/browser-use/browser-harness). The skill checks for it and links to the install guide if it's missing; see [skills/ui-clone/references/browser-setup.md](skills/ui-clone/references/browser-setup.md).

## Layout

```
skills/
  ui-clone/
    SKILL.md                     # the skill
    references/
      browser-setup.md           # installing and connecting browser-use / browser-harness
      mistakes-log.md            # template + starter entries for the per-repo mistakes log
    scripts/
      rect-tree.js               # dumps a diffable tree of element rects and styles
```
