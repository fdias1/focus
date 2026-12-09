import { BrowserWindow } from 'electron'
import { PairResult } from '../../shared/ipc-types'
import { ConfigStore } from './ConfigStore'
import { ensureDesktopRegistered } from './DesktopRegistrar'
import { SERVER_URL } from './constants'

let pairWindow: BrowserWindow | null = null

async function createPairingToken(
  desktopId: string,
  apiKey: string
): Promise<{ token: string } | { error: string }> {
  try {
    const res = await fetch(`${SERVER_URL}/api/pairing/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ desktopId, apiKey })
    })
    if (!res.ok) {
      let body = ''
      try { body = await res.text() } catch { /* ignore */ }
      return { error: `HTTP ${res.status} ${res.statusText} — ${body}` }
    }
    const { token } = (await res.json()) as { token: string; expiresAt: string }
    return { token }
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) }
  }
}

async function waitForPairing(
  desktopId: string,
  apiKey: string,
  previousCount: number,
  signal: AbortSignal
): Promise<boolean> {
  while (!signal.aborted) {
    await new Promise<void>((r) => {
      const t = setTimeout(() => { signal.removeEventListener('abort', onAbort); r() }, 5000)
      const onAbort = (): void => { clearTimeout(t); r() }
      signal.addEventListener('abort', onAbort, { once: true })
    })
    if (signal.aborted) break
    try {
      const res = await fetch(`${SERVER_URL}/api/pairings/desktop/${desktopId}`, {
        headers: { 'x-api-key': apiKey },
        signal
      })
      if (res.ok) {
        const pairings = (await res.json()) as unknown[]
        if (pairings.length > previousCount) return true
      }
    } catch {
      // ignore network hiccups / abort — keep polling or exit on next loop guard
    }
  }
  return false
}

export async function openPairingWindow(config: ConfigStore): Promise<PairResult> {
  // Only one pairing window at a time.
  if (pairWindow && !pairWindow.isDestroyed()) {
    pairWindow.focus()
    return { ok: true }
  }

  // If startup registration hasn't finished (or failed), complete it now.
  const creds = config.getServerCredentials()
  if (!creds.desktopId || !creds.apiKey) {
    await ensureDesktopRegistered(config)
  }

  const { desktopId, apiKey } = config.getServerCredentials()
  if (!desktopId || !apiKey) {
    return {
      ok: false,
      error: 'Could not connect to the Focus server. Check your internet connection and try again.'
    }
  }

  const tokenResult = await createPairingToken(desktopId, apiKey)
  if ('error' in tokenResult) {
    return {
      ok: false,
      error: `Could not create a pairing token.\nServer: ${SERVER_URL}\nDetail: ${tokenResult.error}`
    }
  }
  const { token } = tokenResult

  const html = encodeURIComponent(`<!DOCTYPE html>
<html>
<head>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body {
    width: 300px; height: 240px;
    display: flex; flex-direction: column;
    align-items: center; justify-content: center;
    gap: 16px;
    background: #fff;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    -webkit-app-region: drag;
  }
  .title { font-size: 14px; font-weight: 600; color: #111827; }
  .cmd {
    font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 13px;
    background: #f3f4f6; border-radius: 6px; padding: 6px 10px; color: #111827;
    -webkit-app-region: no-drag; user-select: all;
  }
  .token {
    font-size: 28px; font-weight: 700; letter-spacing: 0.15em;
    color: #111827; font-variant-numeric: tabular-nums;
  }
  .hint { font-size: 12px; color: #6b7280; text-align: center; line-height: 1.5; }
</style>
</head>
<body>
  <div class="title">Pair with Telegram</div>
  <div class="token">${token}</div>
  <div class="cmd">/pair ${token}</div>
  <div class="hint">Send this command to the Focus bot on Telegram.<br>Expires in 5 minutes.</div>
</body>
</html>`)

  // Count current pairings BEFORE showing the code so we don't miss a confirm
  // that races in while we're still setting up the poll.
  let previousCount = 0
  try {
    const res = await fetch(`${SERVER_URL}/api/pairings/desktop/${desktopId}`, {
      headers: { 'x-api-key': apiKey }
    })
    if (res.ok) previousCount = ((await res.json()) as unknown[]).length
  } catch { /* ignore */ }

  pairWindow = new BrowserWindow({
    width: 300,
    height: 240,
    resizable: false,
    frame: true,
    title: 'Pair Device',
    alwaysOnTop: true,
    webPreferences: { nodeIntegration: false, contextIsolation: true }
  })
  pairWindow.setMenu(null)
  pairWindow.loadURL(`data:text/html;charset=utf-8,${html}`)

  const controller = new AbortController()
  pairWindow.on('closed', () => {
    controller.abort()
    pairWindow = null
  })

  // Auto-close when pairing is confirmed or token expires (5 min).
  const timeout = setTimeout(() => {
    controller.abort()
    if (pairWindow && !pairWindow.isDestroyed()) pairWindow.close()
  }, 5 * 60 * 1000)

  waitForPairing(desktopId, apiKey, previousCount, controller.signal).then((paired) => {
    clearTimeout(timeout)
    if (paired && pairWindow && !pairWindow.isDestroyed()) pairWindow.close()
  })

  return { ok: true }
}
