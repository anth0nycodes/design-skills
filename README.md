![design-skills](assets/banner.png)

# design-skills

Agent skills for design work.

## Install

Option 1, as standalone skills (ex: `/ui-clone`):

```bash
npx skills@latest add anth0nycodes/design-skills
```

Option 2, in Claude Code, as a plugin (namespaced, ex: `/design-skills:ui-clone`):

```
/plugin install design-skills --marketplace anth0nycodes/design-skills
```

Either way, Claude also picks the skills up automatically when a request matches.

## Reference

- [`ui-clone`](skills/ui-clone): recreates an existing web UI 1:1 from the live page.

## License

[MIT](LICENSE)
