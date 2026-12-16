import type { JellyfinUser } from './context';
import { makeGenreId } from './ids';
import { FOLDER_TYPES, formatProviderIds, genresOf, mediaTypeOf, type ExternalId } from './items';
import { toJellyfinUserId } from './user-ids';
import type {
  LibraryRow,
  MediaFileRow,
  MediaItemRow,
  MediaSubtitleRow,
  UserPlaybackRow,
} from './schema';

export async function formatUserDto(
  user: JellyfinUser,
  serverId: string,
  configOverride?: Record<string, unknown> | null,
) {
  return {
    Name: user.name,
    ServerId: serverId,
    Id: await toJellyfinUserId(user.id),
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
    DateCreated: new Date(lib.createdAt).toISOString(),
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
    IsFavorite: Boolean(playback?.favoritedAt),
    Played: isPlayed,
    Key: item.id,
    ...(playback?.lastPlayedAt
      ? { LastPlayedDate: new Date(playback.lastPlayedAt).toISOString() }
      : {}),
    ...(playedPercentage !== undefined ? { PlayedPercentage: playedPercentage } : {}),
    ...(extra?.unplayedItemCount !== undefined
      ? { UnplayedItemCount: extra.unplayedItemCount }
      : {}),
  };
}

export function formatMediaSourceInfo(
  item: MediaItemRow,
  file: MediaFileRow,
  subtitles: MediaSubtitleRow[],
  token?: string,
  sourceId?: string,
  hasLyrics = false,
) {
  const effectiveSourceId = sourceId ?? item.id;
  const tokenParam = token ? `&api_key=${encodeURIComponent(token)}` : '';
  const container = file.container || 'mkv';

  const isAudio = mediaTypeOf(item.type) === 'Audio';
  const audioStream = {
    Codec: file.mediaInfo?.audioCodec ?? (isAudio ? container : 'aac'),
    Type: 'Audio',
    Index: isAudio ? 0 : 1,
    IsDefault: true,
    IsExternal: false,
    IsForced: false,
    DisplayTitle: 'Audio',
    ...(file.mediaInfo?.bitrate ? { BitRate: file.mediaInfo.bitrate } : {}),
    ...(file.mediaInfo?.sampleRate ? { SampleRate: file.mediaInfo.sampleRate } : {}),
    ...(file.mediaInfo?.channels ? { Channels: file.mediaInfo.channels } : {}),
  };
  const lyricStream = {
    Codec: 'lrc',
    Type: 'Lyric',
    Index: 1,
    IsDefault: false,
    IsExternal: true,
    IsForced: false,
    DisplayTitle: 'Lyrics',
  };
  const mediaStreams: Array<Record<string, unknown>> = isAudio
    ? [audioStream, ...(hasLyrics ? [lyricStream] : [])]
    : [
        {
          Codec: file.mediaInfo?.videoCodec ?? 'h264',
          Type: 'Video',
          Index: 0,
          IsDefault: true,
          IsExternal: false,
          IsForced: false,
          DisplayTitle: 'Video',
        },
        audioStream,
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
      DeliveryUrl: `/Videos/${item.id}/${effectiveSourceId}/Subtitles/${streamIndex}/Stream.${sub.codec}${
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
    ...(file.mediaInfo?.bitrate ? { Bitrate: file.mediaInfo.bitrate } : {}),
    DirectStreamUrl: `/${isAudio ? 'Audio' : 'Videos'}/${item.id}/stream.${container}?static=true&MediaSourceId=${encodeURIComponent(
      effectiveSourceId,
    )}${tokenParam}`,
    MediaStreams: mediaStreams,
    DefaultAudioStreamIndex: isAudio ? 0 : 1,
    ...(subtitles.findIndex((s) => s.isDefault) >= 0
      ? { DefaultSubtitleStreamIndex: subtitles.findIndex((s) => s.isDefault) + 2 }
      : {}),
  };
}

export function imageTag(path: string, fallback = 'image'): string {
  return path.replace(/^.*\//, '').replace(/\.[^.]+$/, '') || fallback;
}

export function formatBaseItemDto(options: {
  item: MediaItemRow;
  serverId: string;
  playback?: UserPlaybackRow;
  files?: MediaFileRow[];
  subtitlesByFileId?: Map<string, MediaSubtitleRow[]>;
  // The title of the item's parent: an episode's season, a track's album, an album's artist.
  parentName?: string;
  // The title of the top of its tree: an episode's series, a track's album artist.
  rootName?: string;
  // The artwork of its parent, which a track shows as its album cover.
  parentImagePath?: string;
  // The genres of its parent, which a track without its own is listed under.
  parentGenres?: string[];
  embeddedCoverTag?: string;
  externalIds?: ExternalId[];
  token?: string;
  unplayedItemCount?: number;
  childCount?: number;
  // Whether the host has lyrics for a track.
  hasLyrics?: boolean;
}) {
  const { item, serverId, playback, files, subtitlesByFileId, parentName, rootName, token } =
    options;
  const details = item.details;

  const isFolder = FOLDER_TYPES.has(item.type);
  const primaryImage =
    item.type === 'Episode' ? (details.stillPath ?? details.posterPath) : details.posterPath;

  const imageTags: Record<string, string> = {};
  if (primaryImage) imageTags['Primary'] = imageTag(primaryImage);
  else if (options.embeddedCoverTag) imageTags['Primary'] = options.embeddedCoverTag;

  const genres = genresOf(item, options.parentGenres);

  const backdropImageTags: string[] = [];
  if (details.backdropPath) backdropImageTags.push(imageTag(details.backdropPath));

  const people = (details.people ?? []).map((p) => {
    if (!p['PrimaryImageTag'] && typeof p['Id'] === 'string' && /^\d+$/.test(p['Id'])) {
      return { ...p, PrimaryImageTag: `tmdb-${p['Id']}` };
    }
    return p;
  });

  const mediaSources =
    files && files.length > 0
      ? files.map((f, idx) =>
          formatMediaSourceInfo(
            item,
            f,
            subtitlesByFileId?.get(f.id) ?? [],
            token,
            idx === 0 ? item.id : f.id,
            options.hasLyrics,
          ),
        )
      : undefined;

  // The artist an album or a track is filed under, as clients link to it.
  const albumArtistId = item.type === 'MusicAlbum' ? item.parentId : item.rootId;
  const albumArtistName = item.type === 'MusicAlbum' ? parentName : rootName;
  const albumArtists =
    albumArtistId && albumArtistName ? [{ Name: albumArtistName, Id: albumArtistId }] : [];
  const artistNames = details.creators?.length
    ? details.creators
    : albumArtistName
      ? [albumArtistName]
      : [];

  return {
    Name: item.title,
    OriginalTitle: details.originalTitle,
    ServerId: serverId,
    Id: item.id,
    ParentId: item.parentId ?? item.libraryId ?? undefined,
    DateCreated: new Date(item.addedAt ?? item.createdAt).toISOString(),
    Overview: details.overview,
    PremiereDate: item.premiereDate ?? undefined,
    ProductionYear: item.year ?? undefined,
    CommunityRating: item.communityRating ?? undefined,
    RunTimeTicks: item.runtimeTicks ?? undefined,
    Status: item.status ?? undefined,
    Type: item.type,
    MediaType: mediaTypeOf(item.type),
    IsFolder: isFolder,
    // Jellyfin's word for an item with no file, such as a missing episode.
    LocationType: item.addedAt === null ? 'Virtual' : 'FileSystem',
    Genres: genres,
    GenreItems: genres.map((name) => ({ Name: name, Id: makeGenreId(name) })),
    People: people,
    Studios: details.studios ?? [],
    ProviderIds: formatProviderIds(options.externalIds),
    ImageTags: imageTags,
    BackdropImageTags: backdropImageTags,
    ...(options.childCount !== undefined ? { ChildCount: options.childCount } : {}),
    ...(item.type === 'Season'
      ? {
          IndexNumber: item.indexNumber ?? undefined,
          SeriesId: item.parentId ?? undefined,
          SeriesName: parentName,
        }
      : {}),
    ...(item.type === 'Episode'
      ? {
          IndexNumber: item.indexNumber ?? undefined,
          ParentIndexNumber: item.parentIndexNumber ?? undefined,
          SeriesId: item.rootId ?? undefined,
          SeasonId: item.parentId ?? undefined,
          SeriesName: rootName,
          SeasonName: parentName,
        }
      : {}),
    ...(item.type === 'MusicAlbum'
      ? {
          AlbumArtist: albumArtistName,
          AlbumArtists: albumArtists,
          Artists: artistNames,
          ArtistItems: albumArtists,
        }
      : {}),
    ...(item.type === 'Audio'
      ? {
          IndexNumber: item.indexNumber ?? undefined,
          ParentIndexNumber: item.parentIndexNumber ?? undefined,
          Album: parentName,
          AlbumId: item.parentId ?? undefined,
          ...(options.parentImagePath
            ? { AlbumPrimaryImageTag: imageTag(options.parentImagePath) }
            : {}),
          AlbumArtist: albumArtistName,
          AlbumArtists: albumArtists,
          Artists: artistNames,
          ArtistItems: albumArtists,
          HasLyrics: options.hasLyrics === true,
        }
      : {}),
    ...(mediaSources ? { MediaSources: mediaSources } : {}),
    UserData: formatUserDataDto(item, playback, {
      unplayedItemCount: options.unplayedItemCount,
    }),
  };
}
