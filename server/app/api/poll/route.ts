import { db } from '@/db'
import { desktopDevices, monitorCommands, pairingTokens } from '@/db/schema'
import { validateDesktop, err, json } from '@/lib/auth'
import { and, eq, isNotNull, lt } from 'drizzle-orm'
import { z } from 'zod'

const Body = z.object({
  desktopId: z.string().uuid(),
  apiKey: z.string().min(1)
})

export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json())
  if (!parsed.success) return err('desktopId and apiKey are required')

  const desktopId = await validateDesktop(parsed.data)
  if (!desktopId) return err('unauthorized', 401)

  // Probabilistic cleanup (~1% of requests) to prune stale rows without a
  // dedicated cron job. Runs fire-and-forget so it never blocks the response.
  if (Math.random() < 0.01) {
    const now = new Date()
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
    Promise.all([
      db.delete(pairingTokens).where(lt(pairingTokens.expiresAt, now)),
      db.delete(monitorCommands).where(
        and(
          eq(monitorCommands.desktopId, desktopId),
          lt(monitorCommands.createdAt, sevenDaysAgo)
        )
      )
    ]).catch(() => {})
  }

  // Quick read to skip the 3 UPDATEs when nothing is pending — the common case.
  const [device, pendingCmd] = await Promise.all([
    db
      .select({ pendingMonitorAt: desktopDevices.pendingMonitorAt, pendingReleaseAt: desktopDevices.pendingReleaseAt })
      .from(desktopDevices)
      .where(eq(desktopDevices.id, desktopId))
      .limit(1),
    db
      .select({ id: monitorCommands.id })
      .from(monitorCommands)
      .where(and(eq(monitorCommands.desktopId, desktopId), eq(monitorCommands.state, 'pending')))
      .limit(1)
  ])

  if (!device[0]?.pendingMonitorAt && !device[0]?.pendingReleaseAt && pendingCmd.length === 0) {
    return json({ startMonitoring: false, stopMonitoring: false, monitorCommandIds: [] })
  }

  // Atomic consume: clear pending flags and mark commands as delivered.
  // UPDATE+RETURNING prevents double-consume when two pollers race.
  const [monCleared, relCleared, deliveredCommands] = await Promise.all([
    db
      .update(desktopDevices)
      .set({ pendingMonitorAt: null })
      .where(and(eq(desktopDevices.id, desktopId), isNotNull(desktopDevices.pendingMonitorAt)))
      .returning({ id: desktopDevices.id }),
    db
      .update(desktopDevices)
      .set({ pendingReleaseAt: null })
      .where(and(eq(desktopDevices.id, desktopId), isNotNull(desktopDevices.pendingReleaseAt)))
      .returning({ id: desktopDevices.id }),
    db
      .update(monitorCommands)
      .set({ state: 'delivered' })
      .where(and(eq(monitorCommands.desktopId, desktopId), eq(monitorCommands.state, 'pending')))
      .returning({ id: monitorCommands.id })
  ])

  const monitorCommandIds = deliveredCommands.map((c) => c.id)
  const startMonitoring = monCleared.length > 0 || monitorCommandIds.length > 0

  return json({
    startMonitoring,
    stopMonitoring: relCleared.length > 0,
    monitorCommandIds
  })
}
