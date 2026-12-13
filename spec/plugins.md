# Which plugins a host runs

A host decides which plugins its Jellyfin server runs and which of them are on before anyone has touched a setting. Jellyfin clients only see what those plugins provide, such as the intro and outro of an episode they can skip, so a host that turns a plugin on by default has to see it on in every client.

## Scenarios

- **plugins-1: A host's own plugins are the ones that run.** A host that hands the server its own plugins, with intro skipping installed and on by default, has every plugin request answered from them although nobody has saved a plugin setting: a client asking for an episode's segments receives the intro and outro the timestamp service holds for that episode, and the installed plugins a client lists include intro skipping.
- **plugins-2: Without plugins of its own a host runs the built-in ones.** A host that hands the server no plugins runs the built-in set with its own defaults, in which intro skipping is not installed, so an episode has no segments until someone installs it.
