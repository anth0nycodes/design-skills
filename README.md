![design-skills](assets/banner.png)

# design-skills

Agent skills for design work.

## Install

Option 1:

```bash
npx skills@latest add anth0nycodes/design-skills
```

Option 2, in Claude Code, install it as a plugin:

```
/plugin install design-skills --marketplace anth0nycodes/design-skills
```

Plugin skills are namespaced, so they're called as `/design-skills:ui-clone`. Claude also picks them up automatically when a request matches.

## Reference

- [`ui-clone`](skills/ui-clone): recreates an existing web UI 1:1 from the live page.

## License

[MIT](LICENSE)
