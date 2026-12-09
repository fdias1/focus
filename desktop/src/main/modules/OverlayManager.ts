import { BrowserWindow, Display } from 'electron'
import { Region } from '../../shared/ipc-types'
import { DIM_ALPHA, FRAME_BORDER_PX } from './FrameAnnotator'

// One full-screen overlay window per display: everything is dimmed except the
// inside of each box, which gets a red frame drawn just outside it.
const OVERLAY_HTML = encodeURIComponent(`<!DOCTYPE html>
<html>
<head>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html, body { width: 100%; height: 100%; overflow: hidden; background: transparent; }
  canvas { position: fixed; inset: 0; width: 100%; height: 100%; display: block; }
</style>
</head>
<body>
<canvas id="c"></canvas>
<script>
  var BORDER = ${FRAME_BORDER_PX};
  var c = document.getElementById('c');
  var ctx = c.getContext('2d');

  // boxes are in CSS pixels: [{x, y, width, height}, ...]
  window.drawBoxes = function(boxes) {
    var dpr = window.devicePixelRatio || 1;
    var W = window.innerWidth, H = window.innerHeight;
    c.width = Math.round(W * dpr);
    c.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = 'rgba(0,0,0,${DIM_ALPHA})';
    ctx.fillRect(0, 0, W, H);

    for (var i = 0; i < boxes.length; i++) {
      var b = boxes[i];
      // Keep the frame on-screen even when the box touches a display edge.
      var ox0 = Math.max(0, b.x - BORDER), oy0 = Math.max(0, b.y - BORDER);
      var ox1 = Math.min(W, b.x + b.width + BORDER), oy1 = Math.min(H, b.y + b.height + BORDER);
      var ow = ox1 - ox0, oh = oy1 - oy0;
      ctx.clearRect(ox0, oy0, ow, oh);
      ctx.fillStyle = '#ff0000';
      ctx.fillRect(ox0, oy0, ow, BORDER);
      ctx.fillRect(ox0, oy1 - BORDER, ow, BORDER);
      ctx.fillRect(ox0, oy0, BORDER, oh);
      ctx.fillRect(ox1 - BORDER, oy0, BORDER, oh);
    }
  };
</script>
</body>
</html>`)

function createOverlayWindow(display: Display): BrowserWindow {
  const { x, y, width, height } = display.bounds
  const win = new BrowserWindow({
    x, y, width, height,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    focusable: false,
    hasShadow: false,
    roundedCorners: false,
    webPreferences: { nodeIntegration: false, contextIsolation: true }
  })
  win.setIgnoreMouseEvents(true)
  win.setAlwaysOnTop(true, 'screen-saver')
  win.setContentProtection(true)
  return win
}

interface Entry {
  win: BrowserWindow
  ready: boolean
  boxes: Region[] // CSS pixels
  lastSent: string | null
}

export class OverlayManager {
  private entries = new Map<number, Entry>()

  // boxes are in physical pixels of a frame sized frameWidth × frameHeight.
  update(boxes: Region[], display: Display, frameWidth: number, frameHeight: number): void {
    const sx = display.bounds.width / frameWidth
    const sy = display.bounds.height / frameHeight
    const cssBoxes = boxes.map((b) => ({
      x: b.x * sx,
      y: b.y * sy,
      width: b.width * sx,
      height: b.height * sy
    }))

    let entry = this.entries.get(display.id)
    if (!entry) {
      const win = createOverlayWindow(display)
      entry = { win, ready: false, boxes: cssBoxes, lastSent: null }
      this.entries.set(display.id, entry)

      win.loadURL(`data:text/html;charset=utf-8,${OVERLAY_HTML}`)
      win.webContents.once('did-finish-load', () => {
        const e = this.entries.get(display.id)
        if (!e || e.win.isDestroyed()) return
        e.ready = true
        this.redraw(e)
      })
      win.on('closed', () => this.entries.delete(display.id))
      return
    }

    entry.boxes = cssBoxes
    if (entry.ready) this.redraw(entry)
  }

  // Fully dims a display that has no boxes. No-op if an overlay already exists.
  darken(display: Display): void {
    if (!this.entries.has(display.id)) {
      this.update([], display, display.bounds.width, display.bounds.height)
    }
  }

  hideAll(): void {
    for (const { win } of this.entries.values()) {
      if (!win.isDestroyed()) win.close()
    }
    this.entries.clear()
  }

  private redraw(entry: Entry): void {
    if (entry.win.isDestroyed()) return
    const payload = JSON.stringify(entry.boxes)
    if (payload === entry.lastSent) return
    entry.lastSent = payload
    entry.win.webContents
      .executeJavaScript(`window.drawBoxes && window.drawBoxes(${payload})`)
      .catch(() => { /* window may have been destroyed */ })
  }
}
