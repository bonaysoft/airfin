# Music clients

A Jellyfin music client such as Finamp browses a music library by artist and album and plays tracks straight from storage.

## Scenarios

- **music-1: Browse to an album.** A client opens the music library, lists its album artists, opens one artist's albums and lists an album's tracks in disc and track order, each track naming its album and its album artist.
- **music-2: Play a track.** A client asks how to play a track and is sent to the stored file, whichever of the audio stream addresses it uses, and the position it reports is kept for the user.
- **music-3: Covers.** An album shows the cover the host stored for it, also when that is an address outside TMDB, and a track without its own cover shows its album's.
- **music-4: Lyrics.** A track has lyrics unless the host knows it has none. It reports `HasLyrics` and a `Lyric` media stream, and `/Audio/{id}/Lyrics` serves the host's lyrics as timed lines for LRC or plain lines for text. A host with no lyrics reports none.
