# Music clients

A Jellyfin music client such as Finamp browses a music library by artist and album and plays tracks straight from storage.

## Scenarios

- **music-1: Browse to an album.** A client opens the music library, lists its album artists, opens one artist's albums and lists an album's tracks in disc and track order, each track naming its album and its album artist.
- **music-2: Play a track.** A client asks how to play a track and is sent to the stored file, whichever of the audio stream addresses it uses, and the position it reports is kept for the user.
- **music-3: Covers.** An album shows the cover the host stored for it, also when that is an address outside TMDB, and a track without its own cover shows its album's. Where the host says how artwork it stored is served at a width, a cover redirect goes to the address it returns for the width the client asked for — from an album, a track's album or a genre — or for no width when the client named none. Artwork addressed by a TMDB path keeps its TMDB sizes.
- **music-4: Lyrics.** A track has lyrics unless the host knows it has none. It reports `HasLyrics` and a `Lyric` media stream, and `/Audio/{id}/Lyrics` serves the host's lyrics as timed lines for LRC or plain lines for text. A host with no lyrics reports none.
- **music-5: Read a scanned track.** A scan reads an MP3, FLAC or M4A track's duration from bounded storage ranges. Where the path lacks an artist, album, disc or track number, the scanner uses the embedded tags. An embedded front cover is available as the track's primary image.
- **music-6: Recover missing duration.** A scan fills in the duration of a track already in the library and keeps its identity and user history. The client can then report that the track finished and see it marked played.
- **music-7: Skip bad metadata.** A track with a usable path stays in the library when its header is corrupt or truncated. The client sees no duration in that case.
- **music-8: Browse by genre.** A client lists the music genres, from `/MusicGenres` or from a music library's `/Genres`, each with a cover borrowed from one of its albums, and opens a genre to its albums and its tracks. A track without genres of its own carries its album's.
- **music-9: Browse the host's music genres.** A host can group music styles under its own genre names and provide a picture for each group. The client sees those same names on albums, songs, playlists and filters, and can open a group by name or ID to find its music. A group without a host picture has no image. Albums keep their own covers, and other libraries keep their original genres.
