INSERT INTO jf_libraries (id, name, collection_type, storage_id, root_folder_id, created_at, updated_at)
VALUES ('5cdcdb598b954da7a6d3e085f9a72445', 'Preview Music', 'music', 'preview-music', 'root', unixepoch() * 1000, unixepoch() * 1000)
ON CONFLICT (id) DO UPDATE SET deleted_at = NULL, updated_at = excluded.updated_at
WHERE jf_libraries.deleted_at IS NOT NULL;
