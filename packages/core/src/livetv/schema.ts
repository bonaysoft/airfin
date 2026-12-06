import { sql } from 'drizzle-orm';
import { check, index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { lifecycle } from '../schema';

// The live TV tables. A host adds them to its database only when it turns live TV on
// (`createJellyfinApp({ liveTv: true })`); the rest of the core never reads them otherwise.

export const LIVE_TV_SOURCE_KINDS = ['m3u', 'xmltv'] as const;
export type LiveTvSourceKind = (typeof LIVE_TV_SOURCE_KINDS)[number];

export const liveTvSources = sqliteTable(
  'jf_live_tv_sources',
  {
    id: text('id').primaryKey(),
    kind: text('kind', { enum: LIVE_TV_SOURCE_KINDS }).notNull(),
    name: text('name').notNull(),
    url: text('url').notNull(),
    userAgent: text('user_agent'),
    isEnabled: integer('is_enabled', { mode: 'boolean' }).notNull().default(true),
    lastSyncedAt: integer('last_synced_at'),
    lastError: text('last_error'),
    ...lifecycle(),
  },
  (table) => [check('ck_jf_live_tv_sources_kind', sql`${table.kind} in ('m3u', 'xmltv')`)],
);

// The channels of a playlist source. A sync replaces them with what the source lists now.
export const liveTvChannels = sqliteTable(
  'jf_live_tv_channels',
  {
    id: text('id').primaryKey(),
    sourceId: text('source_id')
      .notNull()
      .references(() => liveTvSources.id, { onDelete: 'cascade' }),
    tvgId: text('tvg_id'),
    number: text('number'),
    name: text('name').notNull(),
    groupName: text('group_name'),
    logoUrl: text('logo_url'),
    streamUrl: text('stream_url').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    ...lifecycle(),
  },
  (table) => [
    // The channels of a source, when it syncs.
    index('idx_jf_live_tv_channels_source').on(table.sourceId),
    // Matching a guide entry to its channel.
    index('idx_jf_live_tv_channels_tvg').on(table.tvgId),
  ],
);

// The guide entries of an XMLTV source: a copy of the feed, replaced on every sync.
export const liveTvPrograms = sqliteTable(
  'jf_live_tv_programs',
  {
    id: text('id').primaryKey(),
    sourceId: text('source_id')
      .notNull()
      .references(() => liveTvSources.id, { onDelete: 'cascade' }),
    channelTvgId: text('channel_tvg_id').notNull(),
    title: text('title').notNull(),
    overview: text('overview'),
    startAt: integer('start_at').notNull(),
    endAt: integer('end_at').notNull(),
    category: text('category'),
    iconUrl: text('icon_url'),
    ...lifecycle(),
  },
  (table) => [
    // The programs of a source, when it syncs.
    index('idx_jf_live_tv_programs_source').on(table.sourceId),
    // What a channel shows in a time window.
    index('idx_jf_live_tv_programs_channel_time').on(table.channelTvgId, table.startAt, table.endAt),
  ],
);

export type LiveTvSourceRow = typeof liveTvSources.$inferSelect;
export type LiveTvChannelRow = typeof liveTvChannels.$inferSelect;
export type LiveTvProgramRow = typeof liveTvPrograms.$inferSelect;
