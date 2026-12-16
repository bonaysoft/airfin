import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import type { JellyfinDeps } from './context';
import { chunkArray, D1_IN_CHUNK_SIZE, type JellyfinDatabase } from './db';
import { heldItem, liveItem } from './items';
import { customListItems, customLists, mediaItems, type MediaItemRow } from './schema';

export async function loadCustomListEntries(
  db: JellyfinDatabase,
  listIds: string[],
  resolvePlaylistItems?: JellyfinDeps['resolvePlaylistItems'],
) {
  if (listIds.length === 0) return [];
  const rows = await db
    .select({ entry: customListItems, item: mediaItems, kind: customLists.kind })
    .from(customListItems)
    .innerJoin(customLists, eq(customLists.id, customListItems.listId))
    .leftJoin(mediaItems, and(eq(customListItems.itemId, mediaItems.id), liveItem))
    .where(and(inArray(customListItems.listId, listIds), isNull(customListItems.deletedAt)))
    .orderBy(asc(customListItems.position), asc(customListItems.createdAt));

  if (!resolvePlaylistItems) return rows;
  const unresolved = rows.filter(({ item, kind }) =>
    kind === 'Playlist' && item !== null && item.addedAt === null,
  );
  if (unresolved.length === 0) return rows;

  const ids = [...new Set(unresolved.map(({ entry }) => entry.itemId))];
  const replacements = await resolvePlaylistItems(ids);
  const replacementIds = [...new Set(replacements.values())];
  const items = new Map<string, MediaItemRow>();
  for (const chunk of chunkArray(replacementIds, D1_IN_CHUNK_SIZE)) {
    const held = await db.select().from(mediaItems).where(
      and(inArray(mediaItems.id, chunk), heldItem),
    );
    for (const item of held) items.set(item.id, item);
  }
  for (const row of unresolved) {
    const replacement = replacements.get(row.entry.itemId);
    const item = replacement === undefined ? undefined : items.get(replacement);
    if (item) row.item = item;
  }

  return rows;
}

export async function loadHeldCustomListEntries(
  db: JellyfinDatabase,
  listId: string,
  resolvePlaylistItems?: JellyfinDeps['resolvePlaylistItems'],
) {
  const rows = await loadCustomListEntries(db, [listId], resolvePlaylistItems);
  return rows.flatMap(({ entry, item }) => item && item.addedAt !== null ? [{ entry, item }] : []);
}
