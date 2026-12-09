# What a Jellyfin client is told about the server

A client decides whether an address is a Jellyfin server before it asks for anything else, and it reads that answer from the product name the server announces. A server it does not recognize is refused, so the name is what lets a host hand the address to a client at all.

## Scenarios

- **clients-1: A client recognizes the server.** An unsigned-in client reads the server's public information and receives `Jellyfin Server` as the product name, whatever the host calls itself in the server name it also sends, and a signed-in client reads the same name from its full information.
