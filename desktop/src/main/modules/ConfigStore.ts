import Store from 'electron-store'
import { AppConfig, WatchArea } from '../../shared/ipc-types'

function isValidWatchArea(v: unknown): v is WatchArea {
  if (!v || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  return (
    typeof o.displayId === 'number' && Number.isFinite(o.displayId) &&
    typeof o.x === 'number' && Number.isFinite(o.x) && o.x >= 0 &&
    typeof o.y === 'number' && Number.isFinite(o.y) && o.y >= 0 &&
    typeof o.width === 'number' && Number.isFinite(o.width) && o.width > 0 &&
    typeof o.height === 'number' && Number.isFinite(o.height) && o.height > 0
  )
}

function sanitizeWatchAreas(raw: unknown): WatchArea[] {
  if (!Array.isArray(raw)) return []
  return raw.filter(isValidWatchArea)
}

type NumericKey = 'inactivityThreshold' | 'snapshotInterval' | 'changeSensitivity' | 'alarmInterval'
type BooleanKey =
  | 'localNotifications'
  | 'remoteNotifications'
  | 'telegramScreenshots'
  | 'airplaneMode'
  | 'ignoreSystemBars'

const NUMERIC_DEFAULTS: Record<NumericKey, number> = {
  inactivityThreshold: 30,
  snapshotInterval: 5,
  changeSensitivity: 10,
  alarmInterval: 60
}

const BOUNDS: Record<NumericKey, [number, number]> = {
  inactivityThreshold: [5, 3600],
  snapshotInterval: [1, 60],
  changeSensitivity: [0.1, 100],
  alarmInterval: [10, 3600]
}

const BOOLEAN_DEFAULTS: Record<BooleanKey, boolean> = {
  localNotifications: true,
  remoteNotifications: false,
  telegramScreenshots: false,
  airplaneMode: false,
  ignoreSystemBars: true
}

const NUMERIC_KEYS: NumericKey[] = [
  'inactivityThreshold',
  'snapshotInterval',
  'changeSensitivity',
  'alarmInterval'
]
const BOOLEAN_KEYS: BooleanKey[] = [
  'localNotifications',
  'remoteNotifications',
  'telegramScreenshots',
  'airplaneMode',
  'ignoreSystemBars'
]

interface StoreSchema extends Record<NumericKey, number>, Record<BooleanKey, boolean> {
  watchAreas: WatchArea[]
  // Server credentials — never exposed via IPC to the renderer.
  desktopId: string | null
  apiKey: string | null
}

export class ConfigStore {
  private store: Store<StoreSchema>

  constructor() {
    this.store = new Store<StoreSchema>({
      defaults: {
        ...NUMERIC_DEFAULTS,
        ...BOOLEAN_DEFAULTS,
        watchAreas: [],
        desktopId: null,
        apiKey: null
      }
    })
  }

  get(): AppConfig {
    return {
      inactivityThreshold: this.clamp('inactivityThreshold', this.store.get('inactivityThreshold')),
      snapshotInterval: this.clamp('snapshotInterval', this.store.get('snapshotInterval')),
      changeSensitivity: this.clamp('changeSensitivity', this.store.get('changeSensitivity')),
      alarmInterval: this.clamp('alarmInterval', this.store.get('alarmInterval')),
      watchAreas: sanitizeWatchAreas(this.store.get('watchAreas')),
      localNotifications: this.store.get('localNotifications'),
      remoteNotifications: this.store.get('remoteNotifications'),
      telegramScreenshots: this.store.get('telegramScreenshots'),
      airplaneMode: this.store.get('airplaneMode'),
      ignoreSystemBars: this.store.get('ignoreSystemBars')
    }
  }

  set(partial: Partial<AppConfig>): void {
    for (const key of NUMERIC_KEYS) {
      if (key in partial) {
        this.store.set(key, this.clamp(key, partial[key] as number))
      }
    }
    for (const key of BOOLEAN_KEYS) {
      if (key in partial) {
        this.store.set(key, partial[key] as boolean)
      }
    }
    if ('watchAreas' in partial) {
      this.store.set('watchAreas', sanitizeWatchAreas(partial.watchAreas ?? []))
    }
  }

  // Server credentials — only accessible from the main process, never via IPC.
  getServerCredentials(): { desktopId: string | null; apiKey: string | null } {
    return {
      desktopId: (this.store.get('desktopId') as string | null) ?? null,
      apiKey: (this.store.get('apiKey') as string | null) ?? null
    }
  }

  setServerCredentials(desktopId: string, apiKey: string): void {
    this.store.set('desktopId', desktopId)
    this.store.set('apiKey', apiKey)
  }

  // Wipes everything, server credentials included, so the next launch behaves
  // like a first run (new desktop registration, default settings).
  reset(): void {
    this.store.clear()
  }

  private clamp(key: NumericKey, value: number): number {
    const [min, max] = BOUNDS[key]
    return Math.min(max, Math.max(min, value))
  }
}
