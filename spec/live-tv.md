# Live TV is optional

A host decides whether its Jellyfin server offers live TV.

## Scenarios

- **live-tv-1: A host without live TV.** Its database has no live TV tables, its server answers no live TV address and shows no Live TV view, and browsing, playing and favourites work as usual.
- **live-tv-2: A host with live TV.** Channels and the guide of its sources are served, and the Live TV view appears once there are channels.
- **live-tv-3: Re-syncing a live TV source writes only changes.** When a playlist or guide source is synced again without changes, its channels and programs keep their ids and are not deleted or rewritten; when entries are added, edited, or removed, only the changed rows are written.
- **live-tv-4: Scheduled live TV sync respects its minimum interval.** A scheduled sync skips sources that were synced or failed more recently than the configured interval, while a manual refresh syncs immediately.
