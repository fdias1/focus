import { db } from '@/db'
import { commands, desktopDevices, pairingTokens } from '@/db/schema'
import { err, json } from '@/lib/auth'
import { COMMAND_TIMEOUT_MS, expireStaleCommands } from '@/lib/commands'
import { and, eq, inArray, lt, or } from 'drizzle-orm'
import { z } from 'zod'

const Body = z.object({
  desktopId: z.string().uuid(),
  apiKey: z.string().min(1)
})

export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json())
  if (!parsed.success) return err('desktopId and apiKey are required')
  const { desktopId, apiKey } = parsed.data

  // Hot path: one read-only query that both authenticates and lists pending
  // commands. Writes only happen when there is something to deliver.
  const rows = await db
    .select({
      desktopId: desktopDevices.id,
      commandId: commands.id,
      type: commands.type,
      createdAt: commands.createdAt
    })
    .from(desktopDevices)
    .leftJoin(
      commands,
      and(eq(commands.desktopId, desktopDevices.id), eq(commands.state, 'pending'))
    )
    .where(and(eq(desktopDevices.id, desktopId), eq(desktopDevices.apiKey, apiKey)))

  if (rows.length === 0) return err('unauthorized', 401)

  // ~1% of polls prune stale rows, so no cron is needed. Awaited because
  // Vercel may freeze the function as soon as the response is sent.
  if (Math.random() < 0.01) {
    const now = new Date()
    const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
    await Promise.all([
      db.delete(pairingTokens).where(lt(pairingTokens.expiresAt, now)),
      db
        .delete(commands)
        .where(
          and(
            eq(commands.desktopId, desktopId),
            or(eq(commands.state, 'confirmed'), eq(commands.state, 'expired')),
            lt(commands.createdAt, weekAgo)
          )
        )
    ]).catch(() => {})
  }

  const pending = rows.filter((r) => r.commandId !== null)
  if (pending.length === 0) return json({ commands: [] })

  const cutoff = Date.now() - COMMAND_TIMEOUT_MS
  const fresh = pending.filter((r) => r.createdAt!.getTime() >= cutoff)
  if (fresh.length < pending.length) {
    await expireStaleCommands(eq(commands.desktopId, desktopId))
  }
  if (fresh.length === 0) return json({ commands: [] })

  // Conditional on state so a racing poll cannot deliver the same command twice.
  const delivered = await db
    .update(commands)
    .set({ state: 'delivered' })
    .where(
      and(
        inArray(
          commands.id,
          fresh.map((r) => r.commandId!)
        ),
        eq(commands.state, 'pending')
      )
    )
    .returning({ id: commands.id, type: commands.type, createdAt: commands.createdAt })

  delivered.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
  return json({ commands: delivered.map(({ id, type }) => ({ id, type })) })
}
