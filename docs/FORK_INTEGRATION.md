# Upstream integration assessment

Compared local `c62e6bd` with upstream `929b4e3fbeb92835a4d965d29cfaaae32d5ae596`.

## Status

Branch: `integration/upstream-preserve-fork`.

The upstream merge is resolved on the isolated branch. The production stack was used only to read metadata and take a PostgreSQL dump. Migration and application tests ran on restored copies in disposable containers without production mounts or network access.

The fork README section and the original uncommitted importer CSS edit are included in the integration. The original checkout retains its edits.

## Recommendation

Integrate upstream, preserving the fork's behavior while adapting its implementation to upstream's reorganized modules. Do not resolve conflicts with a blanket ours/theirs strategy. Upstream split the media routes, admin routes, search parser and gallery JavaScript; keeping the old modules wholesale would conflict with the new packages and bypass upstream improvements.

Keep the canvas and history, browser importer and its endpoint contracts, auto-paging, selection persistence, gallery layout controls, A/B playback, explicit media badges, equivalent-name search, artist-prefix matching and midpoint thumbnail logic. Alias administration, tag merging, media-type tags and thumbnail regeneration overlap, but their current fork behavior still needs regression coverage rather than silent replacement.

## Database changes and effects

| Area | Existing fork | Upstream change / impact |
| --- | --- | --- |
| Canvas history | Adds `blombooru_canvas_history`: media IDs, item count and timestamps | Retain model and routes. The merged application retains the model. `create_all` does not drop unknown tables, but upstream alone cannot use this history. |
| Tag equivalents | Uses existing tags and aliases; overlapping names are intentional | Upstream's startup migration deletes aliases whose names also occur as tags, without merging their assignments. This can silently break equivalence searches. Disabled on this branch. |
| Media | Existing IDs, paths, hashes, tags and parent relationships | Adds descriptions, custom date, transcoded path, perceptual hash and parent ordering. Widens file size to BIGINT and source to TEXT. These changes do not intentionally renumber media or relocate originals. PostgreSQL ALTER operations can lock tables. |
| Media-tag links | Two-column association | Adds `implied` (false for existing rows) and nullable `implied_by`; original assignments remain explicit. |
| Tags | Category/name/count/aliases | Adds nullable tag rating and implication tables. An optional legacy tag-ratings table is copied into tags then dropped. That is an upstream legacy migration, not a schema addition found in the fork commits. |
| Albums | Existing memberships and hierarchy | Adds ordering/preferences and cached counts/ratings. Cache backfill was moved after all column migrations because it uses current ORM models. Verify counts and memberships after rehearsal. |
| API keys | Existing hashed keys | Adds permission, setting existing keys to `admin` for compatibility. Newly created keys default to `read`. Importer upload routes must enforce write/admin permissions. The model's name limit also changes from 255 to 64; no corresponding truncation migration was found. |
| PostgreSQL connections | Fork explicitly sets UTF-8 | Retained in the automatic merge for main and optional shared database connections. |

The only model/schema addition found in the fork's own commits is CanvasHistory. The fork's tag-equivalent behavior is a data-semantics difference, not a new alias-table schema.

## Migration rehearsal

On December 15, 2026, an isolated PostgreSQL 17 database was restored from the live database dump. The first rehearsal found that rebuilding album caches rewrote edit timestamps. The backfill now keeps those timestamps. A fresh restore passed both migrations, with matching row counts and fingerprints across every original column in all 11 tables. Album caches matched the original memberships (174, 13, and 46). Custom dates matched upload dates, the original tag links remained explicit, and both existing keys received the upstream compatibility permission.

The merged app started against the restored database and rendered gallery, album, media, canvas and history pages. An additional scratch copy passed repeated upload and duplicate tag augmentation, API-key permission enforcement, animated GIF conversion, a history write, equivalent and artist searches, and tag merging. A JavaScript smoke check exercised gallery and album page append. The PostgreSQL rehearsal script is at `scripts/rehearse_fork_migration.py`.

## Current dataset verification

The local saved connection is stale/unreachable. The active instance was located through SSH alias `imnew` on December 14, 2026 and inspected read-only. No production credentials or settings were copied into the isolated checkout.

- Host checkout: `/opt/blombooru`, HEAD `9afbd34` plus uncommitted deployment/UI changes. The nine modified UI files match the local checkout and running container byte-for-byte after newline normalization; they contain the later local gallery work.
- Containers: `blombooru-web-1` (`blombooru:dev`), `blombooru-db-1` (PostgreSQL 17), and `blombooru-redis-1`.
- Database: `blombooru`, reached by the application at `db:5432`; database size 12,482,227 bytes (about 11.9 MiB). Shared tags are disabled.
- Persisted deployment mapping: `/opt/blombooru/data` -> `/app/data`, `/opt/blombooru/media` -> `/app/media`; PostgreSQL uses volume `blombooru_pgdata`. Preserve these live mappings during deployment. The local tracked Compose file uses named app-data/media volumes instead; replacing the server Compose file blindly could present an empty library/configuration.
- Current counts: 742 media (532 images, 85 GIFs, 125 videos), 4,153 tags, 7 aliases, 22,771 media-tag assignments, 3 albums, 233 album memberships, no nested album edges, 46 canvas-history entries, and 2 API keys. No media are currently shared.
- Actual schema matches the older fork: CanvasHistory is present; upstream custom-date, descriptions, tag-rating, implication, sorting/cache and API-permission columns are absent.
- Overlapping alias/tag names: **0**. The upstream cleanup would delete no aliases in the current snapshot. Its removal from the draft still preserves the intended fork semantics for future or other datasets.
- API-key names exceeding the upstream 64-character limit: **0**.
- All 742 referenced original files exist. Two thumbnails are missing or unset. Three canvas-history entries each have a reference to a missing media row (three references total). These are pre-existing conditions and must not be attributed to a future migration.
- Media directory uses about 25 GiB; the host filesystem has about 63 GiB free. Plan space for a rehearsal copy plus a rollback backup; free space is not a guarantee that all copies will fit.
- `.deployment-backups` contains three TAR files totaling 5,386,240 bytes. Their contents/restorability were not verified; do not treat them as a complete database/media backup.

No remote files, settings, schema or data were changed. Database queries used read-only transactions. The backup restore and PostgreSQL migration passed as described above. The database backup does not contain the media files.

## Rehearsal and rollback requirements

1. Identify the active database and media directory. If shared tags are enabled, inventory that database too.
2. Back up the complete PostgreSQL database, media directory and settings using a consistent snapshot or a write pause. Test restoring the backup. Prefer a full PostgreSQL dump for this migration: upstream's application backup exporter does not include CanvasHistory, and application imports may remap IDs.
3. Restore into a separate PostgreSQL database with a dedicated role that cannot access the production database. Use independent copied media and settings, not the production media directory. Use a separate port and Redis namespace/instance.
4. Use the integration branch. Keep the existing production bind mount and volume mappings.
5. Run the full migration against the restored database. Compare IDs, row counts, hashes, file paths, tag/alias mappings, media-tag links, album membership/hierarchy, shares and canvas history. Then run startup again to verify idempotence.
6. Exercise uploads and repeat submissions, importer flows, tag merging/equivalent searches, canvas reopening, album paging, layout controls, playback and thumbnail generation against the disposable copy.
7. Only after rehearsal passes, schedule production migration with a fresh backup and writes paused. Rollback means restoring the matching database, settings and media snapshot with the original application version; Git checkout alone is not a database rollback.

## Verification scope

The rehearsal compared PostgreSQL data and exercised application routes. It used generated media fixtures for writes and did not copy the production media directory. Live third-party importer sites and interactive canvas/playback behavior were not exercised end to end. No production deployment was performed.
