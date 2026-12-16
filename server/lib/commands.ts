import { db } from '@/db'
import { commands, telegramPairings } from '@/db/schema'
import { and, eq, inArray, lt, or, SQL } from 'drizzle-orm'
import { escapeMarkdownV2, sendTelegramMessage, sendTelegramPhoto } from './telegram'

export type CommandType = 'monitor' | 'release'

export const COMMAND_TIMEOUT_MS = 30 * 60 * 1000

const OPEN_STATES = ['pending', 'delivered'] as const

interface CommandRow {
  id: string
  desktopId: string
  chatId: number
  type: CommandType
}

function fmtId(id: string): string {
  return id.slice(0, 8)
}

async function labelsFor(rows: CommandRow[]): Promise<Map<string, string>> {
  const desktopIds = [...new Set(rows.map((r) => r.desktopId))]
  const pairs =
    desktopIds.length === 0
      ? []
      : await db
          .select({
            desktopId: telegramPairings.desktopId,
            chatId: telegramPairings.chatId,
            nickname: telegramPairings.nickname
          })
          .from(telegramPairings)
          .where(inArray(telegramPairings.desktopId, desktopIds))
  const nick = new Map(pairs.map((p) => [`${p.desktopId}:${p.chatId}`, p.nickname]))
  return new Map(
    rows.map((r) => {
      const n = nick.get(`${r.desktopId}:${r.chatId}`)
      return [r.id, n ? `*${escapeMarkdownV2(n)}*` : `\`${fmtId(r.desktopId)}\``]
    })
  )
}

export async function enqueueCommands(
  chatId: number,
  desktopIds: string[],
  type: CommandType
): Promise<void> {
  await db.insert(commands).values(desktopIds.map((desktopId) => ({ desktopId, chatId, type })))
}

// No cron on purpose: expiry runs piggy-backed on webhook commands and on the
// polls that find stale rows, so an idle system issues zero queries.
export async function expireStaleCommands(extra?: SQL): Promise<void> {
  const cutoff = new Date(Date.now() - COMMAND_TIMEOUT_MS)
  const where = and(
    or(...OPEN_STATES.map((s) => eq(commands.state, s))),
    lt(commands.createdAt, cutoff),
    extra
  )
  const expired = await db
    .update(commands)
    .set({ state: 'expired' })
    .where(where)
    .returning({
      id: commands.id,
      desktopId: commands.desktopId,
      chatId: commands.chatId,
      type: commands.type
    })
  if (expired.length === 0) return

  const labels = await labelsFor(expired)
  await Promise.all(
    expired.map((c) =>
      sendTelegramMessage(
        c.chatId,
        `✗ ${labels.get(c.id)} — no response to /${c.type} within 30 minutes\\.`
      )
    )
  )
}

function imageMime(b: Buffer): 'image/png' | 'image/jpeg' {
  return b[0] === 0xff && b[1] === 0xd8 ? 'image/jpeg' : 'image/png'
}

export async function replyConfirmed(rows: CommandRow[], images: Buffer[]): Promise<void> {
  if (rows.length === 0) return
  const labels = await labelsFor(rows)
  await Promise.all(
    rows.map(async (c) => {
      const label = labels.get(c.id)
      const text =
        c.type === 'monitor' ? `✓ ${label} — monitoring` : `✓ ${label} — released \\(Focus off\\)`
      if (images.length === 0) {
        await sendTelegramMessage(c.chatId, text)
        return
      }
      // One photo per display; caption only on the first so the chat reads as a single reply.
      for (let i = 0; i < images.length; i++) {
        await sendTelegramPhoto(c.chatId, images[i], i === 0 ? text : '', { mime: imageMime(images[i]) })
      }
    })
  )
}
