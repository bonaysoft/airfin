# The catalog of items

The catalog holds every work the host has a reason to know: films, series with their seasons and episodes, artists, albums and tracks, books and audiobooks, and people. The host files a work under its id at an outside source, attaches stored files to it, and keeps what its users did with it. Jellyfin clients see the part of the catalog the library holds.

## Scenarios

- **catalog-1: One catalog for every kind.** A film, an episode, an album with its tracks, a book and an audiobook are filed the same way and each is found again by its outside id. Filing a work that is already known returns the work that is there.
- **catalog-2: A work without a file is virtual.** A work the host filed with no file is in the catalog, and no Jellyfin client list shows it: not the library, the latest or resume rows, search, favourites, playlists, collections, genres, next up, or the counts.
- **catalog-3: A file makes a work held.** Once a stored file is attached, clients are shown the work and everything above it, such as an episode's season and series. When its last file goes away the work turns virtual again and keeps what its users did with it.
- **catalog-4: Missing episodes are shown only when asked for.** A client that asks a series for its missing episodes receives the virtual ones, marked as having no file. A client that does not ask receives only the episodes with files.
- **catalog-5: A work shows what its source says now.** Refreshing a work replaces the card fields the source gave, keeps the ones it left out, and records when it was refreshed.
- **catalog-6: Removing a work removes what is under it.** Removing a series removes its seasons, episodes and files from the catalog and from every client list, and its outside id can be filed again as a new work.
- **catalog-7: A user's place and favourites.** A user's place in a text and the time a work became their favourite are kept with their play state, and a favourite set through a client is a favourite to the host.
