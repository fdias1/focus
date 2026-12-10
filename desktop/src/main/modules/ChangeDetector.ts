import { Region } from '../../shared/ipc-types'

export type { Region }

const CHUNK_PX = 10  // physical pixels per chunk side

export interface ChunkGrid {
  cols: number        // Math.ceil(frameWidth  / CHUNK_PX)
  rows: number        // Math.ceil(frameHeight / CHUNK_PX)
  active: Uint8Array  // length = cols * rows; 1 = has changed pixels, 0 = unchanged
  chunkPx: number
}

export interface ChangeResult {
  changed: boolean
  grid: ChunkGrid | null
}

export interface DisplayGeometry {
  bounds: Region
  workArea: Region
  scaleFactor: number
}

interface BarStrip {
  region: Region
  horizontal: boolean
}

// The OS reports bars (menu bar, Dock, taskbar) as the gap between bounds and
// workArea. Reading it per capture means hidden/auto-hide bars produce no strip,
// so nothing is excluded when they are not on screen.
function systemBarStrips(d: DisplayGeometry): BarStrip[] {
  const sf = d.scaleFactor
  const fw = Math.round(d.bounds.width * sf)
  const fh = Math.round(d.bounds.height * sf)
  const top = Math.round((d.workArea.y - d.bounds.y) * sf)
  const left = Math.round((d.workArea.x - d.bounds.x) * sf)
  const bottom = fh - top - Math.round(d.workArea.height * sf)
  const right = fw - left - Math.round(d.workArea.width * sf)

  const strips: BarStrip[] = [
    { region: { x: 0, y: 0, width: fw, height: top }, horizontal: true },
    { region: { x: 0, y: fh - bottom, width: fw, height: bottom }, horizontal: true },
    { region: { x: 0, y: 0, width: left, height: fh }, horizontal: false },
    { region: { x: fw - right, y: 0, width: right, height: fh }, horizontal: false }
  ]
  return strips.filter((s) => s.region.width > 0 && s.region.height > 0)
}

// Regions to ignore in diff comparisons, in physical pixels of the display's frame.
// With ignoreSystemBars off, only the clock / status-icon end of each bar is
// excluded so the Focus tray icon and the clock never trigger an alarm.
export function getExclusionRegions(
  display: DisplayGeometry,
  ignoreSystemBars: boolean,
  platform: NodeJS.Platform = process.platform
): Region[] {
  const strips = systemBarStrips(display)
  if (ignoreSystemBars) return strips.map((s) => s.region)

  if (platform === 'darwin') {
    const menuBar = strips.find((s) => s.horizontal && s.region.y === 0)
    if (!menuBar) return []
    const r = menuBar.region
    const half = Math.floor(r.width / 2)
    return [{ x: half, y: 0, width: r.width - half, height: r.height }]
  }

  // Windows keeps the notification area and clock at the right (horizontal
  // taskbar) or bottom (vertical taskbar) end.
  return strips.map(({ region: r, horizontal }) => {
    if (horizontal) {
      const half = Math.floor(r.width / 2)
      return { x: r.x + half, y: r.y, width: r.width - half, height: r.height }
    }
    const half = Math.floor(r.height / 2)
    return { x: r.x, y: r.y + half, width: r.width, height: r.height - half }
  })
}

function pixelInRegion(px: number, py: number, r: Region): boolean {
  return px >= r.x && px < r.x + r.width && py >= r.y && py < r.y + r.height
}

function rectsIntersect(ax: number, ay: number, aw: number, ah: number, r: Region): boolean {
  return ax < r.x + r.width && ax + aw > r.x && ay < r.y + r.height && ay + ah > r.y
}

// Divides the frame into a 100×100 grid of equal chunks.
// A chunk is "active" if at least one of its pixels changed beyond the tolerance
// (and passes watch-area / exclusion filters).
// sensitivityPct: alarm fires when (active chunks / relevant chunks) * 100 >= this value.
export function hasSignificantChange(
  prev: Buffer,
  curr: Buffer,
  width: number,
  height: number,
  sensitivityPct: number,
  excluded: Region[],
  watchAreas: Region[] = []
): ChangeResult {
  const bytesPerPixel = 4   // BGRA
  const tolerance = 30

  const cols = Math.ceil(width  / CHUNK_PX)
  const rows = Math.ceil(height / CHUNK_PX)

  const active = new Uint8Array(cols * rows)
  let changedChunks = 0
  let relevantChunks = 0

  for (let gy = 0; gy < rows; gy++) {
    for (let gx = 0; gx < cols; gx++) {
      const x0 = gx * CHUNK_PX
      const y0 = gy * CHUNK_PX
      const x1 = Math.min(x0 + CHUNK_PX, width)
      const y1 = Math.min(y0 + CHUNK_PX, height)
      const cw = x1 - x0
      const ch = y1 - y0

      // Skip chunk entirely if it falls outside watch areas (when configured).
      if (watchAreas.length > 0 && !watchAreas.some((wa) => rectsIntersect(x0, y0, cw, ch, wa))) continue

      if (excluded.some((r) => rectsIntersect(x0, y0, cw, ch, r))) continue

      relevantChunks++

      // Scan pixels in this chunk to find any change.
      outer: for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          if (watchAreas.length > 0 && !watchAreas.some((wa) => pixelInRegion(x, y, wa))) continue

          const i = (y * width + x) * bytesPerPixel
          if (
            Math.abs(prev[i]     - curr[i])     > tolerance ||
            Math.abs(prev[i + 1] - curr[i + 1]) > tolerance ||
            Math.abs(prev[i + 2] - curr[i + 2]) > tolerance
          ) {
            active[gy * cols + gx] = 1
            changedChunks++
            break outer
          }
        }
      }
    }
  }

  if (relevantChunks === 0) return { changed: false, grid: null }

  const changed = (changedChunks / relevantChunks) * 100 >= sensitivityPct
  return {
    changed,
    grid: changed ? { cols, rows, active, chunkPx: CHUNK_PX } : null
  }
}
