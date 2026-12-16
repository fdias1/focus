import { EventEmitter } from 'events'
import { desktopCapturer, screen, systemPreferences, shell, nativeImage, Display, NativeImage } from 'electron'
import { Region } from '../../shared/ipc-types'
import { annotateBitmap, FRAME_BORDER_PX } from './FrameAnnotator'

export interface Frame {
  data: Buffer
  width: number      // physical pixels
  height: number
  display: Display   // the Electron Display this frame belongs to
  image: NativeImage // raw NativeImage so callers can encode (PNG, etc.) on demand
}

export function getScreenPermissionStatus(): 'granted' | 'denied' | 'not-determined' {
  if (process.platform !== 'darwin') return 'granted'
  const status = systemPreferences.getMediaAccessStatus('screen')
  if (status === 'granted') return 'granted'
  if (status === 'denied' || status === 'restricted') return 'denied'
  return 'not-determined'
}

export async function requestScreenPermission(): Promise<'granted' | 'denied' | 'not-determined'> {
  if (process.platform !== 'darwin') return 'granted'
  const status = getScreenPermissionStatus()
  if (status === 'granted') return 'granted'
  if (status === 'denied') {
    shell.openExternal(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
    )
    return 'denied'
  }
  try {
    await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } })
  } catch { /* ignore */ }
  return getScreenPermissionStatus()
}

// Vercel rejects request bodies over 4.5 MB and base64 inflates by 4/3, so
// the raw images of one request must stay under ~3.2 MB in total.
const REQUEST_IMAGE_BUDGET = 3_000_000
const JPEG_QUALITIES = [90, 80, 70, 60]
const DOWNSCALE_STEP = 0.75
// The annotation border is sized for a ~1600 px wide image viewed on a phone.
const BORDER_REFERENCE_WIDTH = 1600

function physicalMaxSize(): { width: number; height: number } {
  const displays = screen.getAllDisplays()
  return {
    width: Math.max(...displays.map((d) => Math.round(d.bounds.width * d.scaleFactor))),
    height: Math.max(...displays.map((d) => Math.round(d.bounds.height * d.scaleFactor)))
  }
}

// Native-resolution PNG, as the app sent before December. Only a PNG that would
// break the request limit falls back to JPEG, so the alert is never dropped.
function encodeForUpload(image: NativeImage, maxBytes: number): Buffer {
  const png = image.toPNG()
  if (png.length <= maxBytes) return png
  let current = image
  for (;;) {
    let jpeg: Buffer = Buffer.alloc(0)
    for (const q of JPEG_QUALITIES) {
      jpeg = current.toJPEG(q)
      if (jpeg.length <= maxBytes) return jpeg
    }
    const { width } = current.getSize()
    const nextW = Math.floor(width * DOWNSCALE_STEP)
    if (nextW < 320) return jpeg
    current = current.resize({ width: nextW, quality: 'best' })
  }
}

// Empty when screen capture is not permitted.
export async function captureScreenshots(): Promise<Buffer[]> {
  if (getScreenPermissionStatus() !== 'granted') return []
  try {
    const displays = screen.getAllDisplays()
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: physicalMaxSize()
    })
    const ordered = displays
      .map((d) => sources.find((s) => s.display_id === String(d.id)))
      .filter((s): s is Electron.DesktopCapturerSource => s !== undefined)
    const list = (ordered.length > 0 ? ordered : sources).filter((s) => !s.thumbnail.isEmpty())
    const perImage = Math.floor(REQUEST_IMAGE_BUDGET / Math.max(1, list.length))
    return list.map((s) => encodeForUpload(s.thumbnail, perImage))
  } catch (e) {
    console.error('[ScreenScanner] screenshot failed:', e)
    return []
  }
}

export function encodeAnnotatedImage(frame: Frame, boxes: Region[]): Buffer {
  const { width, height } = frame.image.getSize()
  const border = Math.max(FRAME_BORDER_PX, Math.round((FRAME_BORDER_PX * width) / BORDER_REFERENCE_WIDTH))
  const bitmap = annotateBitmap(frame.image.getBitmap(), width, height, boxes, border)
  const annotated = nativeImage.createFromBitmap(bitmap, { width, height })
  return encodeForUpload(annotated, REQUEST_IMAGE_BUDGET)
}

export class ScreenScanner extends EventEmitter {
  private timer: NodeJS.Timeout | null = null
  private started = false

  start(intervalSeconds: number): void {
    const wasRunning = this.started
    this.stop()
    this.started = true
    // Only capture immediately on a cold start. A restart (e.g. interval change
    // while already monitoring) preserves the existing prevFrame, so we wait
    // a full interval before the next snapshot — avoids shrinking the change
    // window to a few ms.
    if (!wasRunning) this.capture()
    this.timer = setInterval(() => this.capture(), intervalSeconds * 1000)
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    this.started = false
  }

  private async capture(): Promise<void> {
    if (process.platform === 'darwin' && getScreenPermissionStatus() !== 'granted') {
      this.emit('permissionDenied')
      return
    }

    try {
      const displays = screen.getAllDisplays()

      // Request at the largest display's physical resolution — each source
      // will be scaled to its natural size within this maximum.
      const sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: physicalMaxSize()
      })

      if (sources.length === 0) {
        this.emit('permissionDenied')
        return
      }

      const used = new Set<string>()

      for (const display of displays) {
        const expectedW = Math.round(display.bounds.width * display.scaleFactor)
        const expectedH = Math.round(display.bounds.height * display.scaleFactor)

        // Primary match: display_id (set on macOS/Windows).
        let source = sources.find(
          (s) => !used.has(s.id) && s.display_id === String(display.id)
        )

        // Secondary match: thumbnail size matches the display's physical resolution.
        // Resilient to display_id being unset (some Linux/Wayland builds).
        if (!source) {
          source = sources.find((s) => {
            if (used.has(s.id)) return false
            const sz = s.thumbnail.getSize()
            return sz.width === expectedW && sz.height === expectedH
          })
        }

        if (!source) continue
        used.add(source.id)

        const image = source.thumbnail
        const { width, height } = image.getSize()
        if (width === 0 || height === 0) continue

        const frame: Frame = {
          data: image.getBitmap(),
          width,
          height,
          display,
          image
        }
        this.emit('frame', frame)
      }
    } catch (e) {
      console.error('[ScreenScanner] capture failed:', e)
      if (process.platform === 'darwin' && getScreenPermissionStatus() !== 'granted') {
        this.emit('permissionDenied')
      } else {
        this.emit('captureError', e)
      }
    }
  }
}
