import { describe, it, expect } from 'vitest'
import { getExclusionRegions, hasSignificantChange, DisplayGeometry, Region } from './ChangeDetector'

// Real metrics read from a notched MacBook (menu bar 39pt, Dock 80pt) at 2x.
const macbook: DisplayGeometry = {
  bounds: { x: 0, y: 0, width: 2056, height: 1329 },
  workArea: { x: 0, y: 39, width: 2056, height: 1210 },
  scaleFactor: 2
}

// Secondary display positioned at negative coordinates, menu bar only.
const external: DisplayGeometry = {
  bounds: { x: -518, y: -1080, width: 2560, height: 1080 },
  workArea: { x: -518, y: -1050, width: 2560, height: 1050 },
  scaleFactor: 1
}

const hiddenBars: DisplayGeometry = {
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 0, width: 1920, height: 1080 },
  scaleFactor: 1
}

const windowsBottom: DisplayGeometry = {
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 0, width: 1920, height: 1040 },
  scaleFactor: 1
}

const windowsLeft: DisplayGeometry = {
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 60, y: 0, width: 1860, height: 1080 },
  scaleFactor: 1
}

describe('getExclusionRegions — ignoreSystemBars on', () => {
  it('excludes the menu bar and Dock in physical pixels', () => {
    expect(getExclusionRegions(macbook, true, 'darwin')).toEqual([
      { x: 0, y: 0, width: 4112, height: 78 },
      { x: 0, y: 2498, width: 4112, height: 160 }
    ])
  })

  it('handles displays at negative coordinates', () => {
    expect(getExclusionRegions(external, true, 'darwin')).toEqual([
      { x: 0, y: 0, width: 2560, height: 30 }
    ])
  })

  it('excludes nothing when the bars are auto-hidden', () => {
    expect(getExclusionRegions(hiddenBars, true, 'darwin')).toEqual([])
    expect(getExclusionRegions(hiddenBars, true, 'win32')).toEqual([])
  })

  it('excludes a vertical taskbar', () => {
    expect(getExclusionRegions(windowsLeft, true, 'win32')).toEqual([
      { x: 0, y: 0, width: 60, height: 1080 }
    ])
  })
})

describe('getExclusionRegions — ignoreSystemBars off', () => {
  it('macOS: only the right half of the real menu bar (clock + status icons)', () => {
    expect(getExclusionRegions(macbook, false, 'darwin')).toEqual([
      { x: 2056, y: 0, width: 2056, height: 78 }
    ])
  })

  it('macOS: nothing when the menu bar is hidden', () => {
    expect(getExclusionRegions(hiddenBars, false, 'darwin')).toEqual([])
  })

  it('Windows: the clock end of a horizontal taskbar', () => {
    expect(getExclusionRegions(windowsBottom, false, 'win32')).toEqual([
      { x: 960, y: 1040, width: 960, height: 40 }
    ])
  })

  it('Windows: the clock end of a vertical taskbar', () => {
    expect(getExclusionRegions(windowsLeft, false, 'win32')).toEqual([
      { x: 0, y: 540, width: 60, height: 540 }
    ])
  })
})

function solidFrame(w: number, h: number, v: number): Buffer {
  const b = Buffer.alloc(w * h * 4)
  for (let i = 0; i < b.length; i += 4) {
    b[i] = v
    b[i + 1] = v
    b[i + 2] = v
    b[i + 3] = 255
  }
  return b
}

function paint(buf: Buffer, w: number, r: Region, v: number): void {
  for (let y = r.y; y < r.y + r.height; y++) {
    for (let x = r.x; x < r.x + r.width; x++) {
      const i = (y * w + x) * 4
      buf[i] = v
      buf[i + 1] = v
      buf[i + 2] = v
    }
  }
}

describe('hasSignificantChange with exclusion regions', () => {
  const W = 200
  const H = 100
  const bar: Region = { x: 0, y: 0, width: W, height: 20 }

  it('ignores changes confined to an excluded bar', () => {
    const prev = solidFrame(W, H, 0)
    const curr = solidFrame(W, H, 0)
    paint(curr, W, bar, 255)
    expect(hasSignificantChange(prev, curr, W, H, 1, [bar]).changed).toBe(false)
  })

  it('detects the same change when the bar is not excluded', () => {
    const prev = solidFrame(W, H, 0)
    const curr = solidFrame(W, H, 0)
    paint(curr, W, bar, 255)
    expect(hasSignificantChange(prev, curr, W, H, 1, []).changed).toBe(true)
  })

  it('still detects changes outside the excluded bar', () => {
    const prev = solidFrame(W, H, 0)
    const curr = solidFrame(W, H, 0)
    paint(curr, W, { x: 0, y: 50, width: 100, height: 30 }, 255)
    expect(hasSignificantChange(prev, curr, W, H, 1, [bar]).changed).toBe(true)
  })
})
