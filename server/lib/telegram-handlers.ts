import { db } from '@/db'
import { pairingTokens, telegramChats, telegramPairings } from '@/db/schema'
import { and, eq, gt } from 'drizzle-orm'
import { CommandType, enqueueCommands, expireStaleCommands } from './commands'
import { escapeMarkdownV2 } from './telegram'

function fmtId(id: string): string {
  return id.slice(0, 8)
}

/**
 * Returns the desktopId at 1-indexed position from the ordered pairing list,
 * or an error string if the position is out of range or invalid.
 */
async function resolvePosition(
  chatId: number,
  posArg: string | undefined
): Promise<{ desktopId: string; nickname: string | null } | { error: string }> {
  const pos = posArg !== undefined ? parseInt(posArg, 10) : NaN
  if (isNaN(pos) || pos < 1) {
    return { error: '✗ Provide a position number from /list \\(e\\.g\\. `1`\\)\\.' }
  }
  const rows = await db
    .select({ desktopId: telegramPairings.desktopId, nickname: telegramPairings.nickname })
    .from(telegramPairings)
    .where(eq(telegramPairings.chatId, chatId))
    .orderBy(telegramPairings.createdAt)
  if (pos > rows.length) {
    return {
      error: `✗ No desktop at position ${pos}\\. Use /list to see your paired desktops\\.`
    }
  }
  return rows[pos - 1]
}

export function startReply(): string {
  return [
    '👋 Welcome to *Focus*\\.',
    '',
    'This bot delivers screen\\-change alerts from your paired desktops\\.',
    '',
    'To pair: open Focus on desktop → *Pair Device* → copy the 6\\-char code → run `/pair <code>` here\\.',
    '',
    'Type /help for the full command list\\.'
  ].join('\n')
}

export function helpReply(): string {
  return [
    '*Commands*',
    '',
    '`/pair <code> [nickname]` — pair this chat with a desktop',
    '`/unpair <number>` — remove a pairing \\(number from /list\\)',
    '`/rename <number> [nickname]` — set or clear a desktop nickname',
    '`/list` — show all paired desktops',
    '`/monitor [number]` — start monitoring on all or one desktop',
    '`/release [number]` — deactivate Focus on all or one desktop',
    '`/help` — show this message'
  ].join('\n')
}

export function handleMonitor(chatId: number, posArg?: string): Promise<string> {
  return issueCommand(chatId, 'monitor', posArg)
}

export function handleRelease(chatId: number, posArg?: string): Promise<string> {
  return issueCommand(chatId, 'release', posArg)
}

// Fire-and-forget: the desktop picks the command up on its next poll (≤10 min,
// every 5 s while an alarm is active) and its ack sends the confirmation.
async function issueCommand(
  chatId: number,
  type: CommandType,
  posArg: string | undefined
): Promise<string> {
  let targets: Array<{ desktopId: string; nickname: string | null }>
  if (posArg !== undefined) {
    const result = await resolvePosition(chatId, posArg)
    if ('error' in result) return result.error
    targets = [result]
  } else {
    targets = await db
      .select({ desktopId: telegramPairings.desktopId, nickname: telegramPairings.nickname })
      .from(telegramPairings)
      .where(eq(telegramPairings.chatId, chatId))
      .orderBy(telegramPairings.createdAt)
    if (targets.length === 0) return 'No paired desktops\\. Use `/pair <code>` first\\.'
  }

  await expireStaleCommands()
  await enqueueCommands(
    chatId,
    targets.map((t) => t.desktopId),
    type
  )

  const who =
    targets.length === 1
      ? targets[0].nickname
        ? `*${escapeMarkdownV2(targets[0].nickname)}*`
        : `\`${fmtId(targets[0].desktopId)}\``
      : `${targets.length} desktops`
  return [
    `⏳ /${type} sent to ${who}\\.`,
    'It runs within 10 minutes \\(right away if an alarm is active\\)\\. You will get a confirmation here\\.'
  ].join('\n')
}

export async function handlePair(
  chatId: number,
  username: string | null,
  code: string | undefined,
  nicknameArg: string | null
): Promise<string> {
  if (!code) return 'Usage: `/pair <code> \\[nickname\\]`'

  const normalized = code.toUpperCase()

  // Atomic consume — DELETE+RETURNING prevents concurrent double-consume.
  // Same pattern as server/app/api/pairing/confirm/route.ts.
  const [pt] = await db
    .delete(pairingTokens)
    .where(and(eq(pairingTokens.token, normalized), gt(pairingTokens.expiresAt, new Date())))
    .returning()
  if (!pt) return '✗ Invalid or expired code\\. Generate a new one in the Focus app\\.'

  await db
    .insert(telegramChats)
    .values({ chatId, username: username ?? null })
    .onConflictDoUpdate({
      target: telegramChats.chatId,
      set: { username: username ?? null }
    })

  const nickname = nicknameArg && nicknameArg.length > 0 ? nicknameArg.slice(0, 64) : null

  const [inserted] = await db
    .insert(telegramPairings)
    .values({ desktopId: pt.desktopId, chatId, nickname })
    .onConflictDoNothing()
    .returning()

  const id8 = fmtId(pt.desktopId)
  if (!inserted) {
    return `ℹ Already paired with Desktop \`${id8}\`\\.`
  }
  if (nickname) {
    return `✓ Paired with Desktop \`${id8}\` \\(as *${escapeMarkdownV2(nickname)}*\\)\\. Use /list to manage pairings\\.`
  }
  return `✓ Paired with Desktop \`${id8}\`\\. Use /list to manage pairings\\.`
}

export async function handleUnpair(chatId: number, posArg: string | undefined): Promise<string> {
  if (!posArg) return 'Usage: `/unpair <number>` \\(number is shown by /list\\)\\.'

  const result = await resolvePosition(chatId, posArg)
  if ('error' in result) return result.error

  const { desktopId, nickname } = result
  await db
    .delete(telegramPairings)
    .where(and(eq(telegramPairings.chatId, chatId), eq(telegramPairings.desktopId, desktopId)))

  const id8 = fmtId(desktopId)
  const label = nickname ? ` \\(*${escapeMarkdownV2(nickname)}*\\)` : ''
  return `✓ Unpaired Desktop \`${id8}\`${label}\\.`
}

export async function handleRename(
  chatId: number,
  posArg: string | undefined,
  newNickname: string
): Promise<string> {
  if (!posArg) return 'Usage: `/rename <number> [nickname]`'

  const result = await resolvePosition(chatId, posArg)
  if ('error' in result) return result.error

  const { desktopId } = result
  const nickname = newNickname.trim().slice(0, 64) || null

  await db
    .update(telegramPairings)
    .set({ nickname })
    .where(and(eq(telegramPairings.chatId, chatId), eq(telegramPairings.desktopId, desktopId)))

  const id8 = fmtId(desktopId)
  if (nickname) {
    return `✓ Desktop \`${id8}\` renamed to *${escapeMarkdownV2(nickname)}*\\.`
  }
  return `✓ Nickname cleared for Desktop \`${id8}\`\\.`
}

export async function handleList(chatId: number): Promise<string> {
  const rows = await db
    .select({
      desktopId: telegramPairings.desktopId,
      nickname: telegramPairings.nickname,
      createdAt: telegramPairings.createdAt
    })
    .from(telegramPairings)
    .where(eq(telegramPairings.chatId, chatId))
    .orderBy(telegramPairings.createdAt)

  if (rows.length === 0) return 'No paired desktops\\.'

  const lines = rows.map((r, i) => {
    const id8 = fmtId(r.desktopId)
    const name = r.nickname ? `*${escapeMarkdownV2(r.nickname)}*` : '_\\(no name\\)_'
    const date = r.createdAt.toISOString().slice(0, 10).replace(/-/g, '\\-')
    return `${i + 1}\\. \`${id8}\` — ${name} — paired ${date}`
  })
  return ['*Paired desktops*', '', ...lines].join('\n')
}
