# Browser setup

The capture and compare scripts run headless Chrome by themselves. A real browser is only needed for two things:

- **Logged-in pages**, so the capture sees the user's account, data and feature flags.
- **Checks the scripts can't make**: keyboard, drag and swipe, typing, and watching animation timing in a foregrounded tab.

## Logged-in pages

Use one of these; never ask the user for a password.

**Attach to the user's own Chrome** (`--cdp`). The scripts open their own tab in the user's browser, so it has their cookies, and close it when done.

- In Chrome, open `chrome://inspect/#remote-debugging` and tick "Allow remote debugging for this browser instance", or approve the "Allow remote debugging?" prompt when the script connects.
- Pass the address Chrome shows there, usually:

```bash
node capture.mjs <url> --cdp http://127.0.0.1:9222
```

**Or save a storage state** (`--storage`). Ask the user to sign in in a browser the scripts launch, then save its cookies:

```bash
npx --prefix <this skill>/scripts playwright codegen --save-storage=.ui-clone/auth.json <login url>
node capture.mjs <url> --storage .ui-clone/auth.json
```

`.ui-clone/auth.json` holds the user's session: keep it out of commits and delete it when the clone is done.

## Hands-on checks

Use any browser tool available (a built-in browser, Chrome via an extension, or [browser-use / browser-harness](https://github.com/browser-use/browser-harness) on the user's Chrome). Habits that keep checks reliable:

- Open your own tab instead of using the user's tabs, and close it when done.
- Bring the tab to the front before testing popovers or animations; background tabs may not render, may pause animation frames, or may dismiss layers.
- For phone widths, emulate touch and use touch events.
- To test file inputs, use synthetic files (see the skill), never the user's own.
