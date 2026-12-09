import { EventEmitter } from 'events'
import { desktopCapturer, screen, systemPreferences, shell, nativeImage, Display, NativeImage } from 'electron'
import { Region } from '../../shared/ipc-types'
import { annotateBitmap } from './FrameAnnotator'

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

const SCREENSHOT_MAX_WIDTH = 1600
const SCREENSHOT_JPEG_QUALITY = 70

// Downscaled JPEGs keep the request well under Vercel's 4.5 MB body limit
// even with several displays. Empty when screen capture is not permitted.
export async function captureScreenshots(): Promise<Buffer[]> {
  if (getScreenPermissionStatus() !== 'granted') return []
  try {
    const displays = screen.getAllDisplays()
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: SCREENSHOT_MAX_WIDTH, height: SCREENSHOT_MAX_WIDTH }
    })
    const ordered = displays
      .map((d) => sources.find((s) => s.display_id === String(d.id)))
      .filter((s): s is Electron.DesktopCapturerSource => s !== undefined)
    const list = ordered.length > 0 ? ordered : sources
    return list
      .filter((s) => !s.thumbnail.isEmpty())
      .map((s) => s.thumbnail.toJPEG(SCREENSHOT_JPEG_QUALITY))
  } catch (e) {
    console.error('[ScreenScanner] screenshot failed:', e)
    return []
  }
}

// Downscales first so the annotation cost is bounded, the border keeps its
// thickness in the image the phone displays, and the upload stays well under
// Vercel's 4.5 MB body limit.
export function encodeAnnotatedJpeg(frame: Frame, boxes: Region[]): Buffer {
  const outW = Math.min(SCREENSHOT_MAX_WIDTH, frame.width)
  const scale = outW / frame.width
  const resized = outW === frame.width ? frame.image : frame.image.resize({ width: outW, quality: 'good' })
  const { width, height } = resized.getSize()
  const scaled = boxes.map((b) => ({
    x: Math.round(b.x * scale),
    y: Math.round(b.y * scale),
    width: Math.round(b.width * scale),
    height: Math.round(b.height * scale)
  }))
  const bitmap = annotateBitmap(resized.getBitmap(), width, height, scaled)
  return nativeImage.createFromBitmap(bitmap, { width, height }).toJPEG(SCREENSHOT_JPEG_QUALITY)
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
      const maxW = Math.max(...displays.map((d) => d.bounds.width * d.scaleFactor))
      const maxH = Math.max(...displays.map((d) => d.bounds.height * d.scaleFactor))

      const sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: maxW, height: maxH }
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
