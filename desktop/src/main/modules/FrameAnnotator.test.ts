import { describe, it, expect } from 'vitest'
import { annotateBitmap, DIM_ALPHA } from './FrameAnnotator'

const W = 60
const H = 40
const GRAY = 200

function grayBitmap(): Buffer {
  const buf = Buffer.alloc(W * H * 4)
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = GRAY
    buf[i + 1] = GRAY
    buf[i + 2] = GRAY
    buf[i + 3] = 255
  }
  return buf
}

function px(buf: Buffer, x: number, y: number): number[] {
  const i = (y * W + x) * 4
  return [buf[i], buf[i + 1], buf[i + 2], buf[i + 3]]
}

const RED = [0, 0, 255, 255]
const DIMMED = Math.round(GRAY * (1 - DIM_ALPHA))

describe('annotateBitmap', () => {
  const box = { x: 20, y: 10, width: 20, height: 15 }

  it('leaves the inside of the box untouched', () => {
    const out = annotateBitmap(grayBitmap(), W, H, [box], 5)
    expect(px(out, 20, 10)).toEqual([GRAY, GRAY, GRAY, 255])
    expect(px(out, 39, 24)).toEqual([GRAY, GRAY, GRAY, 255])
  })

  it('draws a red border just outside the box', () => {
    const out = annotateBitmap(grayBitmap(), W, H, [box], 5)
    expect(px(out, 15, 10)).toEqual(RED)
    expect(px(out, 19, 10)).toEqual(RED)
    expect(px(out, 44, 29)).toEqual(RED)
    expect(px(out, 30, 5)).toEqual(RED)
  })

  it('dims everything outside the frame', () => {
    const out = annotateBitmap(grayBitmap(), W, H, [box], 5)
    expect(px(out, 0, 0)).toEqual([DIMMED, DIMMED, DIMMED, 255])
    expect(px(out, 14, 10)).toEqual([DIMMED, DIMMED, DIMMED, 255])
    expect(px(out, 45, 30)).toEqual([DIMMED, DIMMED, DIMMED, 255])
  })

  it('keeps the frame visible when the box touches the image edge', () => {
    const out = annotateBitmap(grayBitmap(), W, H, [{ x: 0, y: 0, width: 20, height: 20 }], 5)
    expect(px(out, 0, 0)).toEqual(RED)
    expect(px(out, 4, 10)).toEqual(RED)
    expect(px(out, 10, 10)).toEqual([GRAY, GRAY, GRAY, 255])
  })

  it('dims the whole image when there are no boxes', () => {
    const out = annotateBitmap(grayBitmap(), W, H, [], 5)
    expect(px(out, 30, 20)).toEqual([DIMMED, DIMMED, DIMMED, 255])
  })

  it('does not mutate the input buffer', () => {
    const input = grayBitmap()
    annotateBitmap(input, W, H, [box], 5)
    expect(px(input, 0, 0)).toEqual([GRAY, GRAY, GRAY, 255])
  })
})
