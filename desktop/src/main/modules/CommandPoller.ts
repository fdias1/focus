import { EventEmitter } from 'events'
import { ConfigStore } from './ConfigStore'
import { SERVER_URL } from './constants'

// Every poll is a serverless invocation + DB query, so idle desktops poll
// rarely. During an alarm the user is likely reacting from Telegram, so
// commands must land right away.
const FAST_INTERVAL_MS = 5_000
const SLOW_INTERVAL_MS = 10 * 60_000

export type RemoteCommandType = 'monitor' | 'release'

export interface RemoteCommand {
  id: string
  type: RemoteCommandType
}

/**
 * Polls the server for commands issued from Telegram. The server hands each
 * command out once; the desktop must ack it via RemoteNotifier.ackCommands().
 *
 * Emits 'commands' (RemoteCommand[]) in creation order.
 */
export class CommandPoller extends EventEmitter {
  private timer: NodeJS.Timeout | null = null
  private running = false
  private fast = false
  private inFlight = false

  constructor(private readonly config: ConfigStore) {
    super()
  }

  start(): void {
    if (this.running) return
    this.running = true
    void this.tick()
  }

  stop(): void {
    this.running = false
    this.clearTimer()
  }

  setFast(fast: boolean): void {
    if (this.fast === fast) return
    this.fast = fast
    if (!this.running) return
    // Entering fast mode polls immediately; leaving it just stretches the next wait.
    if (fast) void this.tick()
    else this.schedule()
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private schedule(): void {
    this.clearTimer()
    if (!this.running) return
    this.timer = setTimeout(() => void this.tick(), this.fast ? FAST_INTERVAL_MS : SLOW_INTERVAL_MS)
  }

  private async tick(): Promise<void> {
    this.clearTimer()
    if (this.inFlight) return
    this.inFlight = true
    try {
      await this.poll()
    } finally {
      this.inFlight = false
      this.schedule()
    }
  }

  private async poll(): Promise<void> {
    const { desktopId, apiKey } = this.config.getServerCredentials()
    if (!desktopId || !apiKey) return

    try {
      const res = await fetch(`${SERVER_URL}/api/poll`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ desktopId, apiKey })
      })
      if (!res.ok) return
      const body = (await res.json()) as { commands?: RemoteCommand[] }
      const cmds = (body.commands ?? []).filter(
        (c) => c.type === 'monitor' || c.type === 'release'
      )
      if (cmds.length > 0) this.emit('commands', cmds)
    } catch {
      /* network errors are transient — try again next tick */
    }
  }
}
