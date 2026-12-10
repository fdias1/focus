# Focus

A lightweight system-tray app that keeps your screen awake and alerts you when something changes while you're away.

## What it does

When enabled, Focus does two things simultaneously:

1. **Wake Lock** — prevents the display from sleeping and the system from hibernating.
2. **Screen Monitoring** — after a configurable period of mouse inactivity, takes periodic screen snapshots and plays an OS notification sound whenever a meaningful visual change is detected (e.g. a new notification, a message window opening). The alarm repeats until you move the mouse.

The app always starts in the **Active** state. One click in the system tray turns everything on or off.

## Remote notifications and commands (Telegram)

Focus can send alerts to Telegram and take commands from it.

- In the desktop app: enable **Remote (Telegram)** and click **Pair Telegram**
- Send the `/pair <code>` command shown in the window to the Focus bot

When a change is detected, every paired chat gets a message (optionally with a screenshot).

From Telegram you can send `/monitor` (start monitoring) and `/release` (turn Focus off). The bot answers right away that the command was queued. The desktop checks for commands every 10 minutes, or every 5 seconds while an alarm is active. Once it runs the command, it replies in the chat with a screenshot of the current screen. Commands not picked up within 30 minutes expire and are reported as "no response".

## Configuration

All settings are accessible from the system tray → Settings:

| Setting | Default | Description |
|---|---|---|
| Inactivity threshold | 30 s | Time without mouse movement before scanning begins |
| Snapshot interval | 5 s | How often the screen is captured |
| Change sensitivity | 0.1 % | Minimum percentage of screen chunks that must change to trigger an alarm |
| Alarm interval | 60 s | How often the alarm sound repeats while inactive |

### Watch areas

Click **+ Add Watch Area** to draw a rectangle on any connected display. Only pixels within that area are checked for changes. Multiple watch areas can be defined across different displays. Displays without a watch area are ignored when any area is configured.

## States

| State | Description |
|---|---|
| OFF | App disabled, no wake lock, no monitoring |
| Active | Wake lock on, user is moving the mouse |
| Monitoring | Wake lock on, user inactive, scanning in progress |
| Alarm | Change detected, alarm firing at configured interval |

## Tech stack

- [Electron](https://www.electronjs.org/) + TypeScript — desktop app
- React — configuration window
- Next.js — server API + Telegram webhook (hosted on Vercel)
- Neon (Postgres) — pairing and remote command storage

## Requirements

- macOS or Windows
- On macOS: Screen Recording permission (prompted on first use — no admin required)

## Development

```bash
# Install all dependencies (desktop + server)
npm install

# Desktop (Electron)
cd desktop && npm run dev

# Server (Next.js)
cd server && npm run dev
```

```bash
# Desktop
cd desktop
npm run build        # production build
npm run test         # unit tests
npm run typecheck    # TypeScript type checking
```

## Updating an installed copy (macOS)

On each machine where Focus is installed from source, run:

```bash
npm run update:mac
```

It pulls `main`, rebuilds the app for this Mac's architecture, quits Focus if it is running, replaces `/Applications/Focus.app` and reopens it. It does nothing when there are no new commits; pass `-- --force` to rebuild anyway.

## Releases

Binaries for macOS (Apple Silicon + Intel) and Windows are published automatically to [GitHub Releases](https://github.com/fdias1/focus/releases) when a version tag is pushed:

```bash
git tag v0.2.0 && git push origin v0.2.0
```
