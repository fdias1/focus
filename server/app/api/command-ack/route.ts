import { db } from '@/db'
import { commands } from '@/db/schema'
import { validateDesktop, err, json } from '@/lib/auth'
import { replyConfirmed } from '@/lib/commands'
import { and, eq, inArray } from 'drizzle-orm'
import { z } from 'zod'

const Body = z.object({
  desktopId: z.string().uuid(),
  apiKey: z.string().min(1),
  commandIds: z.array(z.string().uuid()).min(1),
  // One image (PNG, or JPEG fallback) per display, captured after the command took effect.
  imagesBase64: z.array(z.string()).max(8).optional()
})

export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json())
  if (!parsed.success) return err('desktopId, apiKey and commandIds[] are required')

  const desktopId = await validateDesktop(parsed.data)
  if (!desktopId) return err('unauthorized', 401)

  // Scoped to this desktop and to delivered rows: a command that already
  // expired (and was reported as "no response") is not confirmed twice.
  const confirmed = await db
    .update(commands)
    .set({ state: 'confirmed', confirmedAt: new Date() })
    .where(
      and(
        eq(commands.desktopId, desktopId),
        eq(commands.state, 'delivered'),
        inArray(commands.id, parsed.data.commandIds)
      )
    )
    .returning({
      id: commands.id,
      desktopId: commands.desktopId,
      chatId: commands.chatId,
      type: commands.type
    })

  const images = (parsed.data.imagesBase64 ?? []).map((b) => Buffer.from(b, 'base64'))
  await replyConfirmed(confirmed, images)

  return json({ ok: true, confirmed: confirmed.length })
}
