import { eq } from 'drizzle-orm';
import type { JellyfinDatabase } from './db';
import { customLists, playbackHistory, userPlayback, userPreferences } from './schema';

// Removes everything the core keeps for a host user. Call it when the host deletes the user.
export async function deleteUserData(db: JellyfinDatabase, userId: string): Promise<void> {
  await db.delete(userPlayback).where(eq(userPlayback.userId, userId));
  await db.delete(userPreferences).where(eq(userPreferences.userId, userId));
  await db.delete(playbackHistory).where(eq(playbackHistory.userId, userId));
  await db.delete(customLists).where(eq(customLists.ownerUserId, userId));
}
