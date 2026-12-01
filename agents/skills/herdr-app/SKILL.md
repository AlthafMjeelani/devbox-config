---
name: herdr-app
description: Change what the person sees in the Herdr window - spaces, tabs, panes, layouts, keys and mods - with the herdr-app CLI. Use only when the user asks to show, arrange or customize something in Herdr. To start or message agents and programs, use the herdr-core skill.
---

# herdr-app

The manual ships inside the app, so read the installed version before acting:

```bash
herdr-app --skill
```

If `herdr-app` is not installed, say so and stop.

## Local rules on top of the manual

- Do not run bare `herdr-app` to inspect: it opens or raises the window. Use `herdr-app ls` and `herdr-app status`.
- Do not stop, signal or restart the person's app or core.
- Tracked config for this machine lives in `herdr-app/` in the devbox-config repo. Edit it there, not the live copy.
