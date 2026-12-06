import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { JellyfinDatabase } from '../db';
import { generateId } from '../ids';
import { customListItems } from '../schema';

// Makes a list hold exactly `itemIds`, in that order. An entry that is not wanted any more
// becomes a tombstone.
export async function reconcileListEntries(
  db: JellyfinDatabase,
  listId: string,
  itemIds: string[],
): Promise<{ added: number; removed: number }> {
  const now = Date.now();
  const current = await db
    .select()
    .from(customListItems)
    .where(and(eq(customListItems.listId, listId), isNull(customListItems.deletedAt)));

  const wanted = new Set(itemIds);
  const staleIds = current.filter((entry) => !wanted.has(entry.itemId)).map((entry) => entry.id);
  if (staleIds.length > 0) {
    await db
      .update(customListItems)
      .set({ deletedAt: now, updatedAt: now })
      .where(inArray(customListItems.id, staleIds));
  }

  const currentByItemId = new Map(current.map((entry) => [entry.itemId, entry]));
  let added = 0;
  for (const [position, itemId] of itemIds.entries()) {
    const entry = currentByItemId.get(itemId);
    if (!entry) {
      await db
        .insert(customListItems)
        .values({ id: generateId(), listId, itemId, position, createdAt: now, updatedAt: now });
      added++;
    } else if (entry.position !== position) {
      await db
        .update(customListItems)
        .set({ position, updatedAt: now })
        .where(eq(customListItems.id, entry.id));
    }
  }
  return { added, removed: staleIds.length };
}
