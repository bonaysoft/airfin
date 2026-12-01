import type { JellyfinUser } from './context';
import type {
  LibraryRow,
  MediaFileRow,
  MediaItemRow,
  MediaSubtitleRow,
  UserPlaybackRow,
} from './schema';

export function formatUserDto(
  user: JellyfinUser,
  serverId: string,
  configOverride?: Record<string, unknown> | null,
) {
  return {
    Name: user.name,
    ServerId: serverId,
    Id: user.id,
    HasPassword: true,
    HasConfiguredPassword: true,
    HasConfiguredEasyPassword: false,
    EnableAutoLogin: false,
    Policy: {
      IsAdministrator: user.isAdmin,
      IsHidden: false,
      IsDisabled: false,
      EnableAllFolders: user.allowedLibraryIds === null,
      EnabledFolders: user.allowedLibraryIds ?? [],
      EnableMediaPlayback: true,
      EnableVideoPlaybackTranscoding: false,
      EnableAudioPlaybackTranscoding: false,
      EnablePlaybackRemuxing: false,
      EnableRemoteAccess: true,
    },
    Configuration: {
      PlayDefaultAudioTrack: true,
      DisplayMissingEpisodes: false,
      HidePlayedInLatest: true,
      RememberAudioSelections: true,
      RememberSubtitleSelections: true,
      EnableNextEpisodeAutoPlay: true,
      ...(configOverride ?? {}),
    },
  };
}

export function formatLibraryViewDto(lib: LibraryRow, serverId: string) {
  return {
    Name: lib.name,
    ServerId: serverId,
    Id: lib.id,
    Type: 'CollectionFolder',
    CollectionType: lib.collectionType,
    IsFolder: true,
    DateCreated: lib.createdAt,
    UserData: {
      PlaybackPositionTicks: 0,
      PlayCount: 0,
      IsFavorite: false,
      Played: false,
      Key: lib.id,
    },
  };
}

export function formatUserDataDto(
  item: MediaItemRow,
  playback?: UserPlaybackRow,
  extra?: { unplayedItemCount?: number; playedPercentage?: number },
) {
  const positionTicks = playback?.positionTicks ?? 0;
  const isPlayed = playback?.isPlayed ?? false;
  const playCount = playback?.playCount ?? 0;
  const runtimeTicks = item.runtimeTicks ?? 0;

  let playedPercentage = extra?.playedPercentage;
  if (playedPercentage === undefined && runtimeTicks > 0 && positionTicks > 0) {
    playedPercentage = Math.min(100, Number(((positionTicks / runtimeTicks) * 100).toFixed(2)));
  }

  return {
    PlaybackPositionTicks: positionTicks,
    PlayCount: playCount,
    IsFavorite: playback?.isFavorite ?? false,
    Played: isPlayed,
    Key: item.id,
    ...(playback?.lastPlayedAt ? { LastPlayedDate: playback.lastPlayedAt } : {}),
    ...(playedPercentage !== undefined ? { PlayedPercentage: playedPercentage } : {}),
    ...(extra?.unplayedItemCount !== undefined
      ? { UnplayedItemCount: extra.unplayedItemCount }
      : {}),
  };
}

export function formatMediaSourceInfo(
  basePath: string,
  item: MediaItemRow,
  file: MediaFileRow,
  subtitles: MediaSubtitleRow[],
  token?: string,
  sourceId?: string,
) {
  const effectiveSourceId = sourceId ?? item.id;
  const tokenParam = token ? `&api_key=${encodeURIComponent(token)}` : '';
  const container = file.container || 'mkv';

  const mediaStreams: Array<Record<string, unknown>> = [
    {
      Codec: 'h264',
      Type: 'Video',
      Index: 0,
      IsDefault: true,
      IsExternal: false,
      IsForced: false,
      DisplayTitle: 'Video',
    },
    {
      Codec: 'aac',
      Type: 'Audio',
      Index: 1,
      IsDefault: true,
      IsExternal: false,
      IsForced: false,
      DisplayTitle: 'Audio',
    },
  ];

  subtitles.forEach((sub, idx) => {
    const streamIndex = idx + 2;
    mediaStreams.push({
      Codec: sub.codec,
      Language: sub.language,
      DisplayTitle: sub.displayTitle,
      Type: 'Subtitle',
      Index: streamIndex,
      IsDefault: sub.isDefault,
      IsForced: sub.isForced,
      IsExternal: true,
      IsTextSubtitleStream: true,
      SupportsExternalStream: true,
      DeliveryMethod: 'External',
      DeliveryUrl: `${basePath}/Videos/${item.id}/${effectiveSourceId}/Subtitles/${streamIndex}/Stream.${sub.codec}${
        token ? `?api_key=${encodeURIComponent(token)}` : ''
      }`,
      Path: sub.remotePath,
    });
  });

  return {
    Protocol: 'File',
    Id: effectiveSourceId,
    Path: `/${file.remotePath.replace(/^\/+/, '')}`,
    Type: 'Default',
    Container: container,
    Size: file.size,
    Name: file.fileName,
    IsRemote: false,
    ETag: file.id,
    RunTimeTicks: item.runtimeTicks ?? undefined,
    ReadAtNativeFramerate: false,
    IgnoreDts: false,
    IgnoreIndex: false,
    GenPtsInput: false,
    SupportsTranscoding: false,
    SupportsDirectStream: true,
    SupportsDirectPlay: true,
    IsInfiniteStream: false,
    RequiresOpening: false,
    RequiresClosing: false,
    SupportsProbing: false,
    DirectStreamUrl: `${basePath}/Videos/${item.id}/stream.${container}?static=true&MediaSourceId=${encodeURIComponent(
      effectiveSourceId,
    )}${tokenParam}`,
    MediaStreams: mediaStreams,
    DefaultAudioStreamIndex: 1,
    ...(subtitles.findIndex((s) => s.isDefault) >= 0
      ? { DefaultSubtitleStreamIndex: subtitles.findIndex((s) => s.isDefault) + 2 }
      : {}),
  };
}

export function formatBaseItemDto(options: {
  basePath: string;
  item: MediaItemRow;
  serverId: string;
  playback?: UserPlaybackRow;
  files?: MediaFileRow[];
  subtitlesByFileId?: Map<string, MediaSubtitleRow[]>;
  seriesName?: string;
  seasonName?: string;
  token?: string;
  unplayedItemCount?: number;
}) {
  const { item, serverId, playback, files, subtitlesByFileId, seriesName, seasonName, token } =
    options;

  const isFolder = item.type === 'CollectionFolder' || item.type === 'Series' || item.type === 'Season';
  const primaryImage = item.type === 'Episode' ? (item.stillPath ?? item.posterPath) : item.posterPath;

  const imageTags: Record<string, string> = {};
  if (primaryImage) {
    imageTags['Primary'] = primaryImage.replace(/^\//, '').replace(/\.[^.]+$/, '') || 'primary';
  }

  const backdropImageTags: string[] = [];
  if (item.backdropPath) {
    backdropImageTags.push(
      item.backdropPath.replace(/^\//, '').replace(/\.[^.]+$/, '') || 'backdrop',
    );
  }

  const providerIds: Record<string, string> = {};
  if (item.tmdbId) providerIds['Tmdb'] = String(item.tmdbId);
  if (item.imdbId) providerIds['Imdb'] = item.imdbId;

  const genres = item.genresJson ? (JSON.parse(item.genresJson) as string[]) : [];
  const rawPeople = item.peopleJson
    ? (JSON.parse(item.peopleJson) as Array<Record<string, unknown>>)
    : [];
  const people = rawPeople.map((p) => {
    if (!p['PrimaryImageTag'] && typeof p['Id'] === 'string' && /^\d+$/.test(p['Id'])) {
      return { ...p, PrimaryImageTag: `tmdb-${p['Id']}` };
    }
    return p;
  });
  const studios = item.studiosJson ? (JSON.parse(item.studiosJson) as unknown[]) : [];

  const mediaSources =
    files && files.length > 0
      ? files.map((f, idx) =>
          formatMediaSourceInfo(
            options.basePath,
            item,
            f,
            subtitlesByFileId?.get(f.id) ?? [],
            token,
            idx === 0 ? item.id : f.id,
          ),
        )
      : undefined;

  return {
    Name: item.title,
    OriginalTitle: item.originalTitle ?? undefined,
    ServerId: serverId,
    Id: item.id,
    ParentId: item.parentId ?? undefined,
    DateCreated: item.dateAdded,
    Overview: item.overview ?? undefined,
    PremiereDate: item.premiereDate ?? undefined,
    ProductionYear: item.year ?? undefined,
    CommunityRating: item.communityRating ?? undefined,
    RunTimeTicks: item.runtimeTicks ?? undefined,
    Type: item.type,
    MediaType: isFolder ? undefined : 'Video',
    IsFolder: isFolder,
    Genres: genres,
    People: people,
    Studios: studios,
    ProviderIds: providerIds,
    ImageTags: imageTags,
    BackdropImageTags: backdropImageTags,
    ...(item.type === 'Season' ? { IndexNumber: item.seasonNumber ?? undefined } : {}),
    ...(item.type === 'Episode'
      ? {
          IndexNumber: item.episodeNumber ?? undefined,
          ParentIndexNumber: item.seasonNumber ?? undefined,
          SeriesId: item.seriesId ?? undefined,
          SeasonId: item.seasonId ?? undefined,
          SeriesName: seriesName,
          SeasonName: seasonName,
        }
      : {}),
    ...(item.type === 'Season' && item.seriesId
      ? {
          SeriesId: item.seriesId,
          SeriesName: seriesName,
        }
      : {}),
    ...(mediaSources ? { MediaSources: mediaSources } : {}),
    UserData: formatUserDataDto(item, playback, {
      unplayedItemCount: options.unplayedItemCount,
    }),
  };
}
