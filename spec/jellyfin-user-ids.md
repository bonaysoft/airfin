# Jellyfin user ids

Jellyfin clients treat a user id as a Guid. Some of them, such as the official Android apps, refuse a sign-in whose user id is not one, and they send the id back in whatever Guid notation they hold.

## Scenarios

- **user-ids-1: A host user that is not a Guid signs in.** The client receives a user id of 32 lowercase hex characters, the same one on every sign-in.
- **user-ids-2: A client sends its user id back.** Its views, its profile and its item lists load whether the id is written with or without dashes, in upper or lower case, or as `me`.
- **user-ids-3: The host keeps its own ids.** What a user plays or saves is stored under the host's id for that user, so the host reads it without translation.
- **user-ids-4: An admin opens another user.** An admin reaches another user's views and profile by that user's Guid. A user who is not an admin is refused.
- **user-ids-5: A host whose ids are Guids.** Its ids reach clients without dashes and in lower case, and the ids clients send back still find the user.
