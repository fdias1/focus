import type { Region } from '../../shared/ipc-types'
import type { ChunkGrid } from './ChangeDetector'

export interface ClusterOptions {
  gapChunks: number   // components closer than this (in chunks) are merged into one box
  minChunks: number   // components smaller than this are treated as noise
  maxBoxes: number
  paddingPx: number
}

export const DEFAULT_CLUSTER_OPTIONS: ClusterOptions = {
  gapChunks: 5,
  minChunks: 3,
  maxBoxes: 6,
  paddingPx: 8
}

// Inclusive chunk-coordinate bounds.
interface ChunkBox {
  c0: number
  r0: number
  c1: number
  r1: number
  count: number
}

function labelComponents(grid: ChunkGrid): ChunkBox[] {
  const { cols, rows, active } = grid
  const seen = new Uint8Array(cols * rows)
  const stack = new Int32Array(cols * rows)
  const boxes: ChunkBox[] = []

  for (let start = 0; start < active.length; start++) {
    if (!active[start] || seen[start]) continue
    seen[start] = 1
    let sp = 0
    stack[sp++] = start
    const box: ChunkBox = { c0: cols, r0: rows, c1: -1, r1: -1, count: 0 }

    while (sp > 0) {
      const idx = stack[--sp]
      const c = idx % cols
      const r = (idx - c) / cols
      box.count++
      if (c < box.c0) box.c0 = c
      if (c > box.c1) box.c1 = c
      if (r < box.r0) box.r0 = r
      if (r > box.r1) box.r1 = r

      for (let dr = -1; dr <= 1; dr++) {
        const nr = r + dr
        if (nr < 0 || nr >= rows) continue
        for (let dc = -1; dc <= 1; dc++) {
          const nc = c + dc
          if (nc < 0 || nc >= cols) continue
          const n = nr * cols + nc
          if (active[n] && !seen[n]) {
            seen[n] = 1
            stack[sp++] = n
          }
        }
      }
    }
    boxes.push(box)
  }
  return boxes
}

// Chebyshev gap between two boxes in chunks; 0 when they touch or overlap.
function gapBetween(a: ChunkBox, b: ChunkBox): number {
  const dx = Math.max(0, Math.max(a.c0, b.c0) - Math.min(a.c1, b.c1) - 1)
  const dy = Math.max(0, Math.max(a.r0, b.r0) - Math.min(a.r1, b.r1) - 1)
  return Math.max(dx, dy)
}

function union(a: ChunkBox, b: ChunkBox): ChunkBox {
  return {
    c0: Math.min(a.c0, b.c0),
    r0: Math.min(a.r0, b.r0),
    c1: Math.max(a.c1, b.c1),
    r1: Math.max(a.r1, b.r1),
    count: a.count + b.count
  }
}

function mergeWithin(boxes: ChunkBox[], gap: number): ChunkBox[] {
  const list = boxes.slice()
  let merged = true
  while (merged) {
    merged = false
    outer: for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        if (gapBetween(list[i], list[j]) <= gap) {
          list[i] = union(list[i], list[j])
          list.splice(j, 1)
          merged = true
          break outer
        }
      }
    }
  }
  return list
}

function mergeClosestPair(list: ChunkBox[]): void {
  let bi = 0
  let bj = 1
  let best = Infinity
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const g = gapBetween(list[i], list[j])
      if (g < best) {
        best = g
        bi = i
        bj = j
      }
    }
  }
  list[bi] = union(list[bi], list[bj])
  list.splice(bj, 1)
}

// Groups changed chunks into a few rectangles (physical pixels of the frame).
export function clusterBoxes(
  grid: ChunkGrid,
  frameWidth: number,
  frameHeight: number,
  opts: ClusterOptions = DEFAULT_CLUSTER_OPTIONS
): Region[] {
  let boxes = mergeWithin(labelComponents(grid), opts.gapChunks)

  // Drop specks (cursor blink, anti-aliasing jitter) — unless that would leave
  // nothing, since a small real change is still better framed than not at all.
  const significant = boxes.filter((b) => b.count >= opts.minChunks)
  if (significant.length > 0) boxes = significant

  // Merging two boxes can bring the union within reach of a third.
  while (boxes.length > opts.maxBoxes) {
    mergeClosestPair(boxes)
    boxes = mergeWithin(boxes, opts.gapChunks)
  }

  const px = grid.chunkPx
  return boxes
    .map((b) => {
      const x0 = Math.max(0, b.c0 * px - opts.paddingPx)
      const y0 = Math.max(0, b.r0 * px - opts.paddingPx)
      const x1 = Math.min(frameWidth, (b.c1 + 1) * px + opts.paddingPx)
      const y1 = Math.min(frameHeight, (b.r1 + 1) * px + opts.paddingPx)
      return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
    })
    .sort((a, b) => a.y - b.y || a.x - b.x)
}

function contains(outer: Region, inner: Region): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  )
}

// True when some box is not already enclosed by a previously reported box —
// i.e. a new area appeared or an existing one grew.
export function hasUncoveredBox(boxes: Region[], covered: Region[]): boolean {
  return boxes.some((b) => !covered.some((c) => contains(c, b)))
}

// Border band of a frame drawn around `box`, kept inside the canvas so frames on
// the screen edge stay visible. `inner` is the undimmed area.
export function frameRects(
  box: Region,
  border: number,
  canvasWidth: number,
  canvasHeight: number
): { outer: Region; inner: Region } {
  const ox0 = Math.max(0, box.x - border)
  const oy0 = Math.max(0, box.y - border)
  const ox1 = Math.min(canvasWidth, box.x + box.width + border)
  const oy1 = Math.min(canvasHeight, box.y + box.height + border)
  const outer = { x: ox0, y: oy0, width: ox1 - ox0, height: oy1 - oy0 }
  const inner = {
    x: ox0 + border,
    y: oy0 + border,
    width: Math.max(0, outer.width - 2 * border),
    height: Math.max(0, outer.height - 2 * border)
  }
  return { outer, inner }
}
