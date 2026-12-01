import type { CacheStore } from '../cache';
import type { JellyfinUser } from '../context';
import type { JellyfinDatabase } from '../db';
import type { TmdbClient } from '../media/tmdb';
import type { MediaItemRow } from '../schema';

export type PluginCategory = 'Metadata' | 'Notifications' | 'General' | 'Subtitles';

export interface PluginConfigField {
  key: string;
  label: string;
  type: 'text' | 'password' | 'number' | 'boolean';
  placeholder?: string;
  description?: string;
  min?: number;
  max?: number;
  step?: number;
}

export interface PlaybackPluginEvent {
  user: JellyfinUser;
  item: MediaItemRow;
  positionTicks: number;
  runtimeTicks: number;
  completed?: boolean;
  client?: string;
  deviceName?: string;
}

export interface SyncCompletedEvent {
  added: number;
  updated: number;
  deleted: number;
}

export interface MediaSegmentDto {
  Id: string;
  ItemId: string;
  Type: 'Intro' | 'Outro' | 'Recap' | 'Preview' | 'Commercial' | 'Unknown';
  StartTicks: number;
  EndTicks: number;
}

export interface PluginContext<TConfig = Record<string, unknown>> {
  db: JellyfinDatabase;
  tmdb: TmdbClient;
  cache: CacheStore;
  fetchFn: typeof fetch;
  config: TConfig;
}

export interface PluginRunResult {
  pluginId: string;
  ran: boolean;
  summary?: string;
  stats?: Record<string, number>;
}

export interface PluginRunOptions {
  backfill?: boolean;
}

export interface AirfinPlugin<TConfig extends Record<string, unknown> = Record<string, unknown>> {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly category: PluginCategory;
  readonly description: string;
  readonly defaultInstalled: boolean;
  readonly defaultEnabled: boolean;
  readonly defaultConfig: TConfig;
  readonly configFields?: PluginConfigField[];
  readonly runButtonLabel?: string;

  /**
   * Optional sanitization/validation when updating plugin config.
   */
  normalizeConfig?(raw: unknown): TConfig;

  /**
   * Manual run or backfill invoked from Dashboard / Admin API.
   */
  run?(ctx: PluginContext<TConfig>, options?: PluginRunOptions): Promise<PluginRunResult>;

  /**
   * Lifecycle hooks invoked by SyncEngine & Jellyfin routes.
   */
  hooks?: {
    onSyncCompleted?(
      ctx: PluginContext<TConfig>,
      summary?: SyncCompletedEvent,
    ): Promise<PluginRunResult | void>;
    onItemUpserted?(ctx: PluginContext<TConfig>, item: MediaItemRow): Promise<void>;
    onItemDeleted?(ctx: PluginContext<TConfig>, item: MediaItemRow): Promise<void>;
    onPlaybackStarted?(ctx: PluginContext<TConfig>, event: PlaybackPluginEvent): Promise<void>;
    onPlaybackStopped?(ctx: PluginContext<TConfig>, event: PlaybackPluginEvent): Promise<void>;
    onItemPlayed?(ctx: PluginContext<TConfig>, event: PlaybackPluginEvent): Promise<void>;
    resolveImageUrl?(
      ctx: PluginContext<TConfig>,
      item: MediaItemRow,
      imageType: string,
    ): Promise<string | null>;
    getMediaSegments?(
      ctx: PluginContext<TConfig>,
      item: MediaItemRow,
    ): Promise<MediaSegmentDto[]>;
  };
}

export interface PluginStateView<TConfig = Record<string, unknown>> {
  id: string;
  name: string;
  version: string;
  category: PluginCategory;
  description: string;
  installed: boolean;
  enabled: boolean;
  config: TConfig;
  defaultConfig: TConfig;
  configFields: PluginConfigField[];
  canRun: boolean;
  runButtonLabel?: string;
}
