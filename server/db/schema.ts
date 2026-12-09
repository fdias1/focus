import { pgTable, text, timestamp, uuid, unique, index, bigint } from 'drizzle-orm/pg-core'

export const desktopDevices = pgTable('desktop_devices', {
  id: uuid('id').primaryKey(),
  apiKey: text('api_key').notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull()
})

export const pairingTokens = pgTable('pairing_tokens', {
  token: text('token').primaryKey(),
  desktopId: uuid('desktop_id')
    .notNull()
    .references(() => desktopDevices.id, { onDelete: 'cascade' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull()
})

// A Telegram chat that has interacted with the bot. chatId comes from Telegram
// (BIGINT to fit IDs that can exceed 2^31).
export const telegramChats = pgTable('telegram_chats', {
  chatId: bigint('chat_id', { mode: 'number' }).primaryKey(),
  username: text('username'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull()
})

export const telegramPairings = pgTable(
  'telegram_pairings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    desktopId: uuid('desktop_id')
      .notNull()
      .references(() => desktopDevices.id, { onDelete: 'cascade' }),
    chatId: bigint('chat_id', { mode: 'number' })
      .notNull()
      .references(() => telegramChats.chatId, { onDelete: 'cascade' }),
    nickname: text('nickname'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull()
  },
  (t) => [unique().on(t.desktopId, t.chatId), index('tg_pairings_chat_idx').on(t.chatId)]
)

// Remote command issued from Telegram. Lifecycle:
//   pending → delivered (handed out by /api/poll) → confirmed (acked by desktop)
//   pending|delivered → expired (no ack within COMMAND_TIMEOUT)
// The desktop's ack triggers the Telegram reply, so the webhook never waits.
export const commands = pgTable(
  'commands',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    desktopId: uuid('desktop_id')
      .notNull()
      .references(() => desktopDevices.id, { onDelete: 'cascade' }),
    chatId: bigint('chat_id', { mode: 'number' })
      .notNull()
      .references(() => telegramChats.chatId, { onDelete: 'cascade' }),
    type: text('type').$type<'monitor' | 'release'>().notNull(),
    state: text('state').$type<'pending' | 'delivered' | 'confirmed' | 'expired'>().notNull().default('pending'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true })
  },
  (t) => [
    index('commands_desktop_state_idx').on(t.desktopId, t.state),
    index('commands_state_created_idx').on(t.state, t.createdAt)
  ]
)
