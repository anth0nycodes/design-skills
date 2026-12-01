# Browser setup

The clone is captured from the user's own logged-in browser, so the agent sees the same account, data, and feature flags. This uses [browser-use / browser-harness](https://github.com/browser-use/browser-harness), which drives the user's Chrome over the Chrome DevTools Protocol (CDP).

## Check whether it's installed

```bash
browser-use --doctor
```

If the command isn't found, install it using the official guide, which covers each agent:

**https://github.com/browser-use/browser-harness/blob/main/install.md**

The guide covers:

- **Claude Code and Codex**: install the CLI and register its skill. The README's setup prompt is: install with `uv tool install browser-use`, run `browser-use skill install`, then connect it to the browser.
- **Cursor and other MCP clients**: add an MCP server that runs `uvx browser-use --cli-mcp`.
- **Other agents**: install `browser-harness` and register a skill whose body is the output of `browser-harness skill`.

Always follow the current guide rather than these summaries; commands change.

## Connect to the user's Chrome

- Chrome needs remote debugging allowed: open `chrome://inspect/#remote-debugging` and tick "Allow remote debugging for this browser instance", or approve the "Allow remote debugging?" prompt.
- On macOS, `browser-use mac-approve` (or `browser-harness mac-approve`) can approve the prompt if the terminal app has Accessibility permission.
- Verify with:

```bash
browser-use <<'PY'
print(page_info())
PY
```

## Habits that keep captures reliable

- Open your own tab (`new_tab(url)`) instead of using the user's tabs, and close it when done.
- Bring the tab to the front (`activate_tab`) before testing popovers or animations; background tabs may not render or may dismiss layers.
- Pin the viewport with `Emulation.setDeviceMetricsOverride` and clear it with `Emulation.clearDeviceMetricsOverride` when done.
- For phone widths, also enable `Emulation.setTouchEmulationEnabled` and use touch events.
- To test file inputs without opening the OS picker, enable `Page.setInterceptFileChooserDialog` and check for the `Page.fileChooserOpened` event; upload test files with `upload_file(selector, path)`.
- CSS `:hover` may not apply under emulation. Read hover styles from the class names when you can't trigger them.
