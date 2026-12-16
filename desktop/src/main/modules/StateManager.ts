import { EventEmitter } from 'events'
import { screen } from 'electron'
import { AppConfig, AppState, Region } from '../../shared/ipc-types'
import { ConfigStore } from './ConfigStore'
import { WakeLockManager } from './WakeLockManager'
import { InactivityDetector } from './InactivityDetector'
import {
  ScreenScanner,
  Frame,
  getScreenPermissionStatus,
  captureScreenshots,
  encodeAnnotatedImage
} from './ScreenScanner'
import { hasSignificantChange, getExclusionRegions, ChunkGrid } from './ChangeDetector'
import { clusterBoxes, hasUncoveredBox } from './BoxClusterer'
import { AlarmManager } from './AlarmManager'
import { OverlayManager } from './OverlayManager'
import { RemoteNotifier } from './RemoteNotifier'
import { CommandPoller, RemoteCommand } from './CommandPoller'

export { getScreenPermissionStatus }

export class StateManager extends EventEmitter {
  private _current: AppState = 'off'
  // One previous frame per display — keyed by Display.id
  private prevFrames = new Map<number, Frame>()
  // Per-display union of every changed chunk since the alarm started, so frames
  // grow and merge instead of flickering between snapshots.
  private accumulated = new Map<number, ChunkGrid>()
  // Boxes already shown in a remote notification, and when it was sent.
  private lastNotifiedBoxes = new Map<number, Region[]>()
  private lastRemoteNotifyAt = new Map<number, number>()

  private readonly wake = new WakeLockManager()
  private readonly inactivity = new InactivityDetector()
  private readonly scanner = new ScreenScanner()
  private readonly alarm = new AlarmManager()
  private readonly overlay = new OverlayManager()
  private readonly remote: RemoteNotifier
  private readonly poller: CommandPoller

  private pendingMonitorTimer: NodeJS.Timeout | null = null
  private pendingMonitorCommandIds: string[] = []

  constructor(private readonly config: ConfigStore) {
    super()
    this.remote = new RemoteNotifier(config)
    this.poller = new CommandPoller(config)
    this.inactivity.on('inactive', () => this.onInactive())
    this.inactivity.on('active', () => this.onActive())
    this.scanner.on('frame', (frame: Frame) => this.onFrame(frame))
    this.scanner.on('permissionDenied', () => this.emit('screenPermissionDenied'))
    this.poller.on('commands', (cmds: RemoteCommand[]) => this.onRemoteCommands(cmds))

    // Poller runs at all times (incl. OFF) so remote /monitor and /release
    // can wake the app. Off when remote notifications are disabled (no one can
    // send commands) and in airplane mode (user kill switch). Polls every
    // 10 min, or every 5 s while in ALARM (see transition()).
    if (!this.config.get().airplaneMode && this.config.get().remoteNotifications) this.poller.start()
  }

  get current(): AppState { return this._current }

  toggle(): void {
    if (this._current === 'off') {
      this.transition('active')
      const cfg = this.config.get()
      this.wake.start()
      this.inactivity.start(cfg.inactivityThreshold)
    } else {
      this.stop()
    }
  }

  stop(): void {
    this.cancelPendingMonitor()
    this.wake.stop()
    this.inactivity.stop()
    this.scanner.stop()
    this.alarm.reset()
    this.overlay.hideAll()
    this.prevFrames.clear()
    this.accumulated.clear()
    this.lastNotifiedBoxes.clear()
    this.lastRemoteNotifyAt.clear()
    this.transition('off')
  }

  /** Called on app quit — stop poller too. `stop()` keeps it alive on purpose. */
  shutdown(): void {
    this.poller.stop()
    this.stop()
  }

  /**
   * Enter the 5-second "pending-monitor" wait, then transition to MONITORING.
   * Works from any state, including OFF (wake lock is started on demand).
   * During the wait, inactivity events are ignored — the tray icon goes yellow
   * to signal "monitoring starts soon". When called for a remote command, the
   * supplied commandIds are acked back to the server once MONITORING begins,
   * which sends the confirmation (with a screenshot) to Telegram.
   */
  forceMonitoring(commandIds: string[] = []): void {
    // Already monitoring/alarming — nothing to start, but still ack so the
    // remote caller doesn't time out.
    if (this._current === 'monitoring' || this._current === 'alarm') {
      void this.ackCommands(commandIds)
      return
    }
    // Coalesce repeated triggers during the wait window: accumulate command IDs
    // and let the existing timer run out.
    if (this._current === 'pending-monitor') {
      if (commandIds.length > 0) {
        this.pendingMonitorCommandIds.push(...commandIds)
      }
      return
    }

    if (this._current === 'off') {
      this.wake.start()
    }
    // Activity is ignored during the wait — user can move freely for 5s.
    this.inactivity.stop()
    this.pendingMonitorCommandIds = commandIds.slice()
    this.transition('pending-monitor')

    this.pendingMonitorTimer = setTimeout(() => {
      this.pendingMonitorTimer = null
      this.enterMonitoring()
    }, 5000)
  }

  toggleAirplaneMode(): void {
    const next = !this.config.get().airplaneMode
    this.config.set({ airplaneMode: next })
    this.applyConfig({ airplaneMode: next })
  }

  /** Hot-applies time-sensitive config fields while running. */
  applyConfig(partial: Partial<AppConfig>): void {
    if (partial.airplaneMode !== undefined || partial.remoteNotifications !== undefined) {
      const cfg = { ...this.config.get(), ...partial }
      if (!cfg.airplaneMode && cfg.remoteNotifications) this.poller.start()
      else this.poller.stop()
      this.emit('configChanged')
    }
    if (this._current === 'off') return
    if (partial.inactivityThreshold !== undefined) {
      this.inactivity.start(partial.inactivityThreshold)
    }
    if (partial.snapshotInterval !== undefined) {
      if (this._current === 'monitoring' || this._current === 'alarm') {
        this.scanner.start(partial.snapshotInterval)
      }
    }
    if (partial.alarmInterval !== undefined && this._current === 'alarm') {
      this.alarm.reset()
      this.alarm.trigger(partial.alarmInterval)
    }
  }

  private enterMonitoring(): void {
    if (this._current !== 'pending-monitor') return
    const cfg = this.config.get()
    this.prevFrames.clear()
    this.scanner.start(cfg.snapshotInterval)
    this.inactivity.start(cfg.inactivityThreshold)
    this.inactivity.armForFreshInput()
    this.transition('monitoring')

    const ids = this.pendingMonitorCommandIds
    this.pendingMonitorCommandIds = []
    void this.ackCommands(ids)
  }

  private onRemoteCommands(cmds: RemoteCommand[]): void {
    for (const cmd of cmds) {
      if (cmd.type === 'monitor') {
        this.forceMonitoring([cmd.id])
      } else {
        this.stop()
        void this.ackCommands([cmd.id])
      }
    }
  }

  private async ackCommands(ids: string[]): Promise<void> {
    if (ids.length === 0) return
    const screenshots = await captureScreenshots()
    this.remote.ackCommands(ids, screenshots)
  }

  private cancelPendingMonitor(): void {
    if (this.pendingMonitorTimer) {
      clearTimeout(this.pendingMonitorTimer)
      this.pendingMonitorTimer = null
    }
    this.pendingMonitorCommandIds = []
  }

  private onInactive(): void {
    if (this._current !== 'active') return
    const cfg = this.config.get()
    this.prevFrames.clear()
    this.scanner.start(cfg.snapshotInterval)
    this.transition('monitoring')
  }

  private onActive(): void {
    if (this._current === 'off' || this._current === 'pending-monitor') return
    this.scanner.stop()
    this.alarm.reset()
    this.overlay.hideAll()
    this.prevFrames.clear()
    this.accumulated.clear()
    this.lastNotifiedBoxes.clear()
    this.lastRemoteNotifyAt.clear()
    this.transition('active')
  }

  private onFrame(frame: Frame): void {
    if (this._current !== 'monitoring' && this._current !== 'alarm') return

    const prev = this.prevFrames.get(frame.display.id)
    if (prev && (prev.width !== frame.width || prev.height !== frame.height)) {
      // Resolution changed (rotation, DPI switch, monitor reconnect with same id).
      // Discard the stale prev and store this frame as the new baseline.
      this.prevFrames.set(frame.display.id, frame)
      return
    }
    if (prev) {
      const cfg = this.config.get()
      this.alarm.setLocalEnabled(cfg.localNotifications)

      // Filter watch areas to those configured for this specific display.
      const displayWatchAreas = cfg.watchAreas
        .filter((wa) => wa.displayId === frame.display.id)
        .map(({ x, y, width, height }) => ({ x, y, width, height }))

      // If watch areas are configured on ANY display, skip displays that have none —
      // the user explicitly limited monitoring to specific screens.
      if (cfg.watchAreas.length > 0 && displayWatchAreas.length === 0) return

      const result = hasSignificantChange(
        prev.data,
        frame.data,
        frame.width,
        frame.height,
        cfg.changeSensitivity,
        getExclusionRegions(frame.display, cfg.ignoreSystemBars),
        displayWatchAreas
      )

      if (result.changed && result.grid) {
        const boxes = this.accumulateBoxes(frame, result.grid)
        this.overlay.update(boxes, frame.display, frame.width, frame.height)

        if (this._current !== 'alarm') {
          // First change → trigger alarm and send the initial notification.
          if (cfg.remoteNotifications) {
            const image = cfg.telegramScreenshots ? encodeAnnotatedImage(frame, boxes) : undefined
            this.remote.notify(image)
            this.lastNotifiedBoxes.set(frame.display.id, boxes)
            this.lastRemoteNotifyAt.set(frame.display.id, Date.now())
          }
          this.alarm.trigger(cfg.alarmInterval)
          this.transition('alarm')

          // Darken every display that isn't the one that triggered the alarm.
          // This ensures all screens are obscured even if they have no changes.
          for (const d of screen.getAllDisplays()) {
            if (d.id !== frame.display.id) this.overlay.darken(d)
          }
        } else if (
          cfg.remoteNotifications &&
          cfg.telegramScreenshots &&
          hasUncoveredBox(boxes, this.lastNotifiedBoxes.get(frame.display.id) ?? []) &&
          this.canNotifyRemote(frame.display.id, cfg.alarmInterval)
        ) {
          // Already in ALARM: only re-notify when a box appeared or grew AND we're
          // outside the alarm-interval window. Rate-limited to avoid spamming
          // Telegram on rapidly-changing screens.
          this.remote.notify(encodeAnnotatedImage(frame, boxes))
          this.lastNotifiedBoxes.set(frame.display.id, boxes)
          this.lastRemoteNotifyAt.set(frame.display.id, Date.now())
        }
      }
    }

    this.prevFrames.set(frame.display.id, frame)
  }

  private accumulateBoxes(frame: Frame, grid: ChunkGrid): Region[] {
    const id = frame.display.id
    let acc = this.accumulated.get(id)
    if (!acc || acc.cols !== grid.cols || acc.rows !== grid.rows) {
      acc = { ...grid, active: new Uint8Array(grid.active) }
      this.accumulated.set(id, acc)
    } else {
      for (let i = 0; i < grid.active.length; i++) {
        if (grid.active[i]) acc.active[i] = 1
      }
    }
    return clusterBoxes(acc, frame.width, frame.height)
  }

  private canNotifyRemote(displayId: number, alarmIntervalSec: number): boolean {
    const last = this.lastRemoteNotifyAt.get(displayId) ?? 0
    return Date.now() - last >= alarmIntervalSec * 1000
  }

  private transition(next: AppState): void {
    if (this._current === next) return
    this._current = next
    this.poller.setFast(next === 'alarm')
    this.emit('stateChanged', next)
  }
}
