# Changelog

Entries start here. What came before is in the git history.

## 1.15.0

- A host can supply `JellyfinDeps.displayPath` to choose the `Path` clients are shown for a media source or an external subtitle, for example to name the storage that holds it. Hosts that omit it keep showing the stored path.

## 1.14.0

- A host can supply `JellyfinDeps.fetchPlayTarget` to say how a `proxy` play target is fetched, for example to try again when a drive does not answer. It receives the URL, method, headers (the target's own plus the client's range and conditional headers) and a signal that aborts when the client leaves. Hosts that omit it keep using `globalThis.fetch`.

## 1.13.1

- A video file whose name marks a season and an episode numbered 1000 or more, such as `One Piece - S21E1100.mkv`, is read as S21E1100.
- A film whose name carries its resolution, such as `Inception (2010) (1920x1080).mkv`, is read as a film rather than an episode.

## 1.13.0

- A host can supply `JellyfinDeps.artworkUrl` to say where artwork it stored (an absolute URL) is served at the width a Jellyfin client asked for, `0` when it named none. Item, genre and playlist image redirects use it for absolute artwork URLs, while relative TMDB paths keep their size mapping. Hosts that omit it keep redirecting stored URLs as they are.

## 1.12.0

- A host can supply `JellyfinDeps.musicGenres` to group the genre names of albums and tracks and provide each group's cover URL. The host may pass an object or an async loader, called at most once per request. `group` receives the track's own tags or those of its album. `cover` receives the lowercase group name and may return `undefined` for no picture. Hosts that omit this option keep the original tags and album artwork.

## 1.11.0

- A host can supply `resolvePlaylistItems` to map unavailable playlist items to playable library items. Playlist listings and counts use the library items, while moves and removals use the original playlist entry IDs.

## 1.10.0

- `GET /MusicGenres`, `/MusicGenres/{name}` and `/Genres/{name}` serve genres, and `/Genres` answers a music library's query with `MusicGenre` items. A track without genres of its own carries its album's, in `Genres`, the new `GenreItems`, genre counts and the `Genres`/`GenreIds` filter. A genre borrows the cover of its first album by sort title as `ImageTags.Primary`, served at `/Items/{genreId}/Images/Primary`, `/Genres/{name}/Images/Primary` and `/MusicGenres/{name}/Images/Primary`.
- `GET /Playlists/{id}/Items` and item suggestions name each track's album and album artist and carry the album cover, as other item lists do.
- `POST /Playlists` keeps the `MediaType` given in the query or body, stored as `ListDetails.mediaType`. A playlist without one takes the media of its first entry, also one the library does not hold yet, and otherwise is an audio playlist, as Jellyfin creates it.

## 1.9.2

- A scan reads the duration of an MP3 whose Info frame was written at a higher bitrate than its audio, as LAME does for a low-bitrate file such as 32 kbps at 22.05 kHz.

## 1.9.1

- A scan reads each audio file's duration and tags (MP3 ID3v2 with Xing/Info or MPEG frames, FLAC STREAMINFO and Vorbis comments, M4A mvhd and ilst) through bounded byte ranges, so Jellyfin can tell when a track finished. Path metadata still takes precedence. A host passes an optional range-capable storage registry to the catalog, including for tracks filed through `addFile`; `backfillAudioRuntimes` fills the duration of tracks already catalogued, keeping their item IDs and playback history. Embedded front covers are served as the track's primary image.

## 1.9.0

- A host can serve lyrics through `lyrics` in the dependencies it resolves. A `LyricsProvider` names the tracks it knows have no lyrics (`missing`) and reads a stored file's lyrics as LRC or plain text (`read`). Every other track reports `HasLyrics` and a `Lyric` media stream. `GET /Audio/{itemId}/Lyrics` returns Jellyfin's `LyricDto`: LRC as lines with `Start` in ticks, after its `[offset:]`, and plain text as untimed lines. A host that passes no provider reports no lyrics. `formatLyricDto` converts lyrics text on its own.

## 1.8.0

- A host can hand `createJellyfinApp` its own plugins through `plugins` in the dependencies it resolves, such as a `PluginRegistry` that installs and enables `intro-skipper` by default. Every plugin route answers from that registry, so `/MediaSegments/{itemId}` returns the intro and outro IntroDB holds although no plugin setting was saved. A host that passes none keeps the built-in registry and its defaults.

## 1.7.0

- `selectRecording` identifies a song without an album. It returns one recording ID when the title, artist credits and duration agree within two seconds. A matching ISRC allows a missing duration. Conflicting codes, different performances and ties between recordings return `null`.

## 1.6.0

- `matchTrackName` compares a file title with a track and its catalog aliases. A comma-separated lineup needs a confirmed lead artist and a matching track position. Featured guests need track evidence. Live, remix and other version labels stay part of the title, while a trailing remaster label may differ.

## 1.5.1

- Standalone audiobooks in an author folder keep their own titles and have no chapter group. For example, `George Orwell/1984.m4b` and `George Orwell/Animal Farm.m4b` scan as two books by George Orwell. Numbered chapters such as `Dune/01.mp3` still share their book folder.

## 1.5.0

- `rankBookCandidates` accepts `names` with the same primary and locale preferences as albums. Existing callers can still pass `localizedTitle`. Hosts can compare titles and creator aliases with `normalizeMatchName`.
- An author-first path such as `Frank Herbert - Dune.epub` matches only when the same book confirms both halves. `readBookGuess` marks an explicit author with `creatorExplicit` so a byline or an author folder keeps its meaning.
- Numeric titles such as `1984` and `1989` survive year parsing, including years in full-width parentheses. Album paths recognize a repeated artist across simplified and traditional Chinese and keep edition labels.
- `audiobookGroupKey` returns a chapter directory or `null` for a standalone file, using the same shelf settings as `readBookGuess`.

## 1.4.0

- A name written in traditional Chinese characters is folded into simplified ones before two names are compared. A catalogue search already matches the two spellings, so without this the work it had found was dropped at the comparison. The table is OpenCC's `TSCharacters` at commit `5c764a5`, 3222 pairs, with the one pair it leaves out (`栢` to `柏`) taken from AirMeta. No other script is folded.

## 1.3.1

- A match on the maker named in the guess takes priority over a year match.
- Every ranked candidate reports whether its maker matched in `creditMatched`.

## 1.3.0

- `rankAlbumCandidates` and `rankBookCandidates` project an album's or a book's own answer into `Candidate[]` and rank it with `rankCandidates`: an album by the names its catalog supplies, a book by its title and its localized title. A host ranks music and books with the same rule as films.

## 1.2.1

- Names compare by their letters and digits only.
- A match on the guess's year takes priority over which of a work's names matched.

## 1.2.0

- Breaking for a `1.1` consumer: `TmdbClient.searchMovie` and `searchSeries` answer with a list of candidates, `Candidate<number>[]`, empty when the client is not configured or the request fails, where they used to answer with the first result's id. Breaking changes are measured against the last released version, and this package's only consumer is updated with it.
- `rankCandidates` and the `Candidate`, `CandidateName`, `CandidateType`, `RankedCandidate` and `Guess` types: one rule that orders candidates against a guess by name (a name with a locale or the primary mark weighs more), then by year, then by type, then by the order the catalog returned them.
- A scanned film or episode takes a TMDB id only when a candidate's name matches the guess; otherwise it is filed from its path, instead of being given the first result's identity.
- `readAlbumGuess`, `readBookGuess` and `readIsbn` read an album's or a book's guess from its path, as Airtrove's library scan did, so a scan of every catalogue reads its guess in one place.
