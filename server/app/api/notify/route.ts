import { db } from '@/db'
import { telegramPairings } from '@/db/schema'
import { validateDesktop, err, json } from '@/lib/auth'
import { escapeMarkdownV2, sendTelegramMessage, sendTelegramPhoto } from '@/lib/telegram'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'

const Body = z.object({
  desktopId: z.string().uuid(),
  apiKey: z.string().min(1),
  imageBase64: z.string().optional()
})

export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json())
  if (!parsed.success) return err('desktopId and apiKey are required')

  const desktopId = await validateDesktop(parsed.data)
  if (!desktopId) return err('unauthorized', 401)

  const photo = parsed.data.imageBase64
    ? Buffer.from(parsed.data.imageBase64, 'base64')
    : null

  // Desktop sends PNGs, or a JPEG when the PNG would exceed the request limit.
  const photoMime = photo && photo[0] === 0xff && photo[1] === 0xd8 ? 'image/jpeg' : 'image/png'

  const tgPaired = await db
    .select({ chatId: telegramPairings.chatId, nickname: telegramPairings.nickname })
    .from(telegramPairings)
    .where(eq(telegramPairings.desktopId, desktopId))

  if (tgPaired.length === 0) return json({ ok: true, telegram: 0 })

  const desktopLabel = `Desktop ${desktopId.slice(0, 8)}`

  // Drop pairings that the user has explicitly killed (403 bot blocked) or
  // whose chat is gone (400 chat not found).
  const tgResults = await Promise.all(
    tgPaired.map(async (p) => {
      const label = p.nickname ? `"${p.nickname}"` : desktopLabel
      const text = `🔔 *Focus* \\— change detected on ${escapeMarkdownV2(label)}`
      const res = photo
        ? await sendTelegramPhoto(p.chatId, photo, text, { mime: photoMime })
        : await sendTelegramMessage(p.chatId, text)
      if (
        res.statusCode === 403 ||
        (res.statusCode === 400 && /chat not found/i.test(res.description ?? ''))
      ) {
        await db
          .delete(telegramPairings)
          .where(
            and(
              eq(telegramPairings.chatId, p.chatId),
              eq(telegramPairings.desktopId, desktopId)
            )
          )
        return false
      }
      return res.ok
    })
  )

  return json({ ok: true, telegram: tgResults.filter(Boolean).length })
}
