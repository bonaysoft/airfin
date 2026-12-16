# Playlists

A playlist is a list a member keeps across libraries, such as a queue of tracks or a set of films to watch. A Jellyfin client lays out a playlist and opens its player by the media the playlist is made of, so the list itself says whether it holds music or video.

## Scenarios

- **playlists-1: A playlist is announced by the media it holds.** A playlist reaches a client as the media type the client created it with. A playlist created without one is announced by its first entry, also one the library does not hold yet, so a playlist of tracks is an audio playlist and a playlist of films or episodes a video playlist. A playlist with neither is an audio playlist, as Jellyfin's own server creates it. The client sees the same media type in the list it browses and in the playlist it opens.
- **playlists-2: A playlist's tracks are named as in their album.** A track listed in a playlist names its album and album artist, links to the artist and shows the album's cover, as it does when listed from its album.
- **playlists-3: A playlist's cover tag matches an item's.** A playlist or collection reports the last path segment of its cover as its Primary image tag, whether the cover is a stored image path or an absolute address, and its image route still serves the cover.
- **playlists-4: A song's playlist cover is its album's.** A playlist whose first entry is a song the library holds shows that song's album cover when the song has no cover of its own, in the list and in the image route, tagged by the cover's last path segment.
