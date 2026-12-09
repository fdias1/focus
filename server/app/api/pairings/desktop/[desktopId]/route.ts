import { db } from '@/db'
import { telegramPairings } from '@/db/schema'
import { err, json, validateDesktop } from '@/lib/auth'
import { eq } from 'drizzle-orm'

export async function GET(
  req: Request,
  { params }: { params: Promise<{ desktopId: string }> }
) {
  const { desktopId } = await params
  const apiKey = req.headers.get('x-api-key') ?? ''

  const validId = await validateDesktop({ desktopId, apiKey })
  if (!validId) return err('unauthorized', 401)

  const rows = await db
    .select({
      id: telegramPairings.id,
      chatId: telegramPairings.chatId,
      nickname: telegramPairings.nickname,
      createdAt: telegramPairings.createdAt
    })
    .from(telegramPairings)
    .where(eq(telegramPairings.desktopId, desktopId))

  return json(rows)
}
