# Playlists

A playlist is a list a member keeps across libraries, such as a queue of tracks or a set of films to watch. A Jellyfin client lays out a playlist and opens its player by the media the playlist is made of, so the list itself says whether it holds music or video.

## Scenarios

- **playlists-1: A playlist is announced by the media it holds.** A playlist of tracks reaches a client as an audio playlist, a playlist of films or episodes as a video playlist, in the list a client browses and in the playlist it opens, and a playlist without an entry is a video playlist as Jellyfin's own server announces it.
- **playlists-2: A playlist's tracks are named as in their album.** A track listed in a playlist names its album and album artist, links to the artist and shows the album's cover, as it does when listed from its album.
