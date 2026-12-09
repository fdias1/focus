import type { Region } from '../../shared/ipc-types'
import { frameRects } from './BoxClusterer'

export const FRAME_BORDER_PX = 5
export const DIM_ALPHA = 0.7

// Returns a copy of a BGRA bitmap where everything outside the boxes is dimmed
// and each box gets a solid red frame — mirroring the on-screen overlay, which
// content protection keeps out of captures.
export function annotateBitmap(
  bgra: Buffer,
  width: number,
  height: number,
  boxes: Region[],
  border: number = FRAME_BORDER_PX
): Buffer {
  const out = Buffer.from(bgra)
  const keep = 1 - DIM_ALPHA
  const rects = boxes.map((b) => frameRects(b, border, width, height))

  // Per-row mask: 0 = dim, 1 = keep as-is, 2 = red border.
  const row = new Uint8Array(width)
  for (let y = 0; y < height; y++) {
    row.fill(0)
    for (const { outer, inner } of rects) {
      if (y < outer.y || y >= outer.y + outer.height) continue
      const inBand = y < inner.y || y >= inner.y + inner.height
      for (let x = outer.x; x < outer.x + outer.width; x++) {
        const isBorder = inBand || x < inner.x || x >= inner.x + inner.width
        if (isBorder) row[x] = 2
        else if (row[x] !== 2) row[x] = 1
      }
    }

    let i = y * width * 4
    for (let x = 0; x < width; x++, i += 4) {
      const m = row[x]
      if (m === 0) {
        out[i] = Math.round(out[i] * keep)
        out[i + 1] = Math.round(out[i + 1] * keep)
        out[i + 2] = Math.round(out[i + 2] * keep)
      } else if (m === 2) {
        out[i] = 0
        out[i + 1] = 0
        out[i + 2] = 255
        out[i + 3] = 255
      }
    }
  }
  return out
}
