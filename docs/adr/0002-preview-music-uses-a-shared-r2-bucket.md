# Preview music uses a shared R2 bucket

Status: Accepted

## Context

Airfin's per-branch Worker previews share a pre-release D1 database. Developers need the same three tagged audio files in every preview so they can check range reads during scans and direct playback.

## Decision

Keep the generated CC0 audio in a dedicated R2 bucket and give previews its development URL. The Worker uses the existing HTTP proxy and range reader to serve it. Workers Builds seeds one reserved library ID in the shared preview database after migrations.

## Consequences

Previews can scan and stream without storage credentials. The bucket URL is public and contains only the three synthetic audio clips. Using Google Drive would require credentials and managing a shared Drive folder. The production build has no fixture origin or seed step.
