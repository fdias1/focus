import { describe, it, expect } from 'vitest'
import { clusterBoxes, hasUncoveredBox, DEFAULT_CLUSTER_OPTIONS } from './BoxClusterer'
import type { ChunkGrid } from './ChangeDetector'

const PX = 10

function gridWith(cols: number, rows: number, cells: Array<[number, number]>): ChunkGrid {
  const active = new Uint8Array(cols * rows)
  for (const [c, r] of cells) active[r * cols + c] = 1
  return { cols, rows, active, chunkPx: PX }
}

function block(c0: number, r0: number, w: number, h: number): Array<[number, number]> {
  const cells: Array<[number, number]> = []
  for (let r = r0; r < r0 + h; r++) for (let c = c0; c < c0 + w; c++) cells.push([c, r])
  return cells
}

const noPad = { ...DEFAULT_CLUSTER_OPTIONS, paddingPx: 0 }

describe('clusterBoxes', () => {
  it('frames a single solid block exactly', () => {
    const boxes = clusterBoxes(gridWith(50, 50, block(10, 5, 4, 3)), 500, 500, noPad)
    expect(boxes).toEqual([{ x: 100, y: 50, width: 40, height: 30 }])
  })

  it('merges nearby fragments (like lines of one text block) into one frame', () => {
    const cells = [...block(10, 10, 8, 1), ...block(10, 12, 6, 1), ...block(10, 14, 7, 1)]
    const boxes = clusterBoxes(gridWith(50, 50, cells), 500, 500, noPad)
    expect(boxes).toEqual([{ x: 100, y: 100, width: 80, height: 50 }])
  })

  it('keeps distant regions as separate frames', () => {
    const cells = [...block(2, 2, 3, 3), ...block(40, 40, 3, 3)]
    const boxes = clusterBoxes(gridWith(50, 50, cells), 500, 500, noPad)
    expect(boxes).toHaveLength(2)
  })

  it('drops isolated specks when a real change exists', () => {
    const cells: Array<[number, number]> = [...block(5, 5, 4, 4), [45, 45]]
    const boxes = clusterBoxes(gridWith(50, 50, cells), 500, 500, noPad)
    expect(boxes).toEqual([{ x: 50, y: 50, width: 40, height: 40 }])
  })

  it('still frames a tiny change when it is the only one', () => {
    const boxes = clusterBoxes(gridWith(50, 50, [[20, 20]]), 500, 500, noPad)
    expect(boxes).toEqual([{ x: 200, y: 200, width: 10, height: 10 }])
  })

  it('never returns more than maxBoxes', () => {
    const cells: Array<[number, number]> = []
    for (let i = 0; i < 10; i++) cells.push(...block(i * 9, (i % 2) * 30, 2, 2))
    const boxes = clusterBoxes(gridWith(100, 50, cells), 1000, 500, {
      ...noPad,
      minChunks: 1,
      maxBoxes: 4
    })
    expect(boxes.length).toBeLessThanOrEqual(4)
    expect(boxes.length).toBeGreaterThan(0)
  })

  it('pads boxes but clamps them to the frame', () => {
    const boxes = clusterBoxes(gridWith(10, 10, block(0, 0, 3, 3)), 95, 95, {
      ...DEFAULT_CLUSTER_OPTIONS,
      paddingPx: 8
    })
    expect(boxes).toEqual([{ x: 0, y: 0, width: 38, height: 38 }])

    const edge = clusterBoxes(gridWith(10, 10, block(7, 7, 3, 3)), 95, 95, {
      ...DEFAULT_CLUSTER_OPTIONS,
      paddingPx: 8
    })
    expect(edge[0].x + edge[0].width).toBe(95)
    expect(edge[0].y + edge[0].height).toBe(95)
  })

  it('returns no boxes for an empty grid', () => {
    expect(clusterBoxes(gridWith(10, 10, []), 100, 100)).toEqual([])
  })
})

describe('hasUncoveredBox', () => {
  const big = { x: 0, y: 0, width: 100, height: 100 }

  it('is false when every box is inside a reported box', () => {
    expect(hasUncoveredBox([{ x: 10, y: 10, width: 20, height: 20 }], [big])).toBe(false)
  })

  it('is true when a box grew past the reported one', () => {
    expect(hasUncoveredBox([{ x: 0, y: 0, width: 120, height: 100 }], [big])).toBe(true)
  })

  it('is true for a new region', () => {
    expect(hasUncoveredBox([big, { x: 300, y: 300, width: 10, height: 10 }], [big])).toBe(true)
  })

  it('is true when nothing was reported yet', () => {
    expect(hasUncoveredBox([big], [])).toBe(true)
  })
})
