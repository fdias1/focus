import { ConfigStore } from './ConfigStore'
import { SERVER_URL } from './constants'

/**
 * Sends alerts and command acks to the server, which relays them to Telegram.
 * All calls are fire-and-forget — errors are silently swallowed.
 */
export class RemoteNotifier {
  constructor(private readonly config: ConfigStore) {}

  /**
   * Notify paired Telegram chats that a screen change was detected. When
   * `pngBuffer` is provided, the server forwards it as an attached photo.
   */
  notify(pngBuffer?: Buffer): void {
    const { desktopId, apiKey } = this.config.getServerCredentials()
    if (!desktopId || !apiKey) return

    const body: Record<string, unknown> = { desktopId, apiKey }
    if (pngBuffer) body.imageBase64 = pngBuffer.toString('base64')

    fetch(`${SERVER_URL}/api/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).catch(() => {})
  }

  /**
   * Confirm executed remote commands. The server relays the confirmation, with
   * the screenshots attached, to the Telegram chat that issued each command.
   */
  ackCommands(commandIds: string[], screenshots: Buffer[]): void {
    if (commandIds.length === 0) return
    const { desktopId, apiKey } = this.config.getServerCredentials()
    if (!desktopId || !apiKey) return

    fetch(`${SERVER_URL}/api/command-ack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        desktopId,
        apiKey,
        commandIds,
        imagesBase64: screenshots.map((b) => b.toString('base64'))
      })
    }).catch(() => {})
  }
}
