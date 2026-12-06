import { desc, isNull } from 'drizzle-orm';
import { playbackHistory } from '../schema';
import { generateId } from '../ids';
import type { AirfinPlugin, PlaybackPluginEvent, PluginRunResult } from './types';

export interface PlaybackReportingConfig extends Record<string, unknown> {
  minDurationSeconds: number;
}

const DEFAULT_CONFIG: PlaybackReportingConfig = {
  minDurationSeconds: 10,
};

function normalizeConfig(raw: unknown): PlaybackReportingConfig {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const minDur = Number(obj['minDurationSeconds']);
  return {
    minDurationSeconds:
      Number.isFinite(minDur) && minDur >= 0 && minDur <= 3600
        ? Math.floor(minDur)
        : DEFAULT_CONFIG.minDurationSeconds,
  };
}

export const playbackReportingPlugin: AirfinPlugin<PlaybackReportingConfig> = {
  id: 'playback-reporting',
  name: 'Playback Reporting',
  version: '1.0.0',
  category: 'General',
  description:
    'Records playback sessions in D1 for watch history, user activity, and top-played statistics (/api/admin/reports/playback).',
  defaultInstalled: false,
  defaultEnabled: true,
  defaultConfig: DEFAULT_CONFIG,
  configFields: [
    {
      key: 'minDurationSeconds',
      label: 'Minimum played seconds to record',
      type: 'number',
      min: 0,
      max: 3600,
      description: 'Ignore accidental plays shorter than this threshold.',
    },
  ],
  runButtonLabel: 'View Watch Summary',
  normalizeConfig,
  async run(ctx): Promise<PluginRunResult> {
    const rows = await ctx.db
      .select()
      .from(playbackHistory)
      .where(isNull(playbackHistory.deletedAt))
      .orderBy(desc(playbackHistory.stoppedAt));
    const totalPlays = rows.length;
    const totalMinutes = Math.round(rows.reduce((sum, r) => sum + r.playedSeconds, 0) / 60);
    const completedPlays = rows.filter((r) => r.isCompleted).length;
    return {
      pluginId: playbackReportingPlugin.id,
      ran: true,
      summary: `Total plays: ${totalPlays} (${completedPlays} completed), ~${totalMinutes} minutes watched.`,
      stats: { totalPlays, completedPlays, totalMinutes },
    };
  },
  hooks: {
    async onPlaybackStopped(ctx, event: PlaybackPluginEvent) {
      const playedSeconds = Math.max(0, Math.round(event.positionTicks / 10_000_000));
      if (playedSeconds < ctx.config.minDurationSeconds && !event.completed) return;

      const now = Date.now();
      await ctx.db.insert(playbackHistory).values({
        id: generateId(),
        userId: event.user.id,
        itemId: event.item.id,
        itemTitle: event.item.title,
        itemType: event.item.type,
        client: event.client ?? null,
        deviceName: event.deviceName ?? null,
        playedSeconds,
        isCompleted: Boolean(event.completed),
        stoppedAt: now,
        createdAt: now,
        updatedAt: now,
      });
    },
  },
};
