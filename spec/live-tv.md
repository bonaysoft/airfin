# Live TV is optional

A host decides whether its Jellyfin server offers live TV.

## Scenarios

- **live-tv-1: A host without live TV.** Its database has no live TV tables, its server answers no live TV address and shows no Live TV view, and browsing, playing and favourites work as usual.
- **live-tv-2: A host with live TV.** Channels and the guide of its sources are served, and the Live TV view appears once there are channels.
