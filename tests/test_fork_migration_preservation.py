"""Focused migration checks using synthetic data; never opens the configured DB."""
import unittest

from sqlalchemy import create_engine, inspect, text

from backend.app import database


class ForkMigrationPreservationTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine('sqlite:///:memory:')
        with self.engine.begin() as conn:
            for sql in (
                'CREATE TABLE blombooru_tags (id INTEGER PRIMARY KEY, name TEXT)',
                'CREATE TABLE blombooru_tag_aliases (id INTEGER PRIMARY KEY, alias_name TEXT, target_tag_id INTEGER)',
                'CREATE TABLE blombooru_media (id INTEGER PRIMARY KEY, uploaded_at TIMESTAMP, path TEXT, hash TEXT)',
                'CREATE TABLE blombooru_media_tags (media_id INTEGER, tag_id INTEGER)',
                'CREATE TABLE blombooru_canvas_history (id INTEGER PRIMARY KEY, media_ids TEXT)',
                'CREATE TABLE blombooru_api_keys (id INTEGER PRIMARY KEY, key_hash TEXT)',
                "INSERT INTO blombooru_tags VALUES (1, 'canonical'), (2, 'variant')",
                "INSERT INTO blombooru_tag_aliases VALUES (1, 'variant', 1)",
                "INSERT INTO blombooru_media VALUES (7, '2026-01-02 03:04:05', 'media/original/example.jpg', 'sample-hash')",
                'INSERT INTO blombooru_media_tags VALUES (7, 2)',
                "INSERT INTO blombooru_canvas_history VALUES (1, '7')",
                "INSERT INTO blombooru_api_keys VALUES (1, 'sample-key-hash')",
            ):
                conn.execute(text(sql))

    def tearDown(self):
        self.engine.dispose()

    def test_repeated_migrations_preserve_existing_fork_data(self):
        migrations = (
            database.migrate_remove_duplicate_tag_aliases,
            database.migrate_add_custom_date,
            database.migrate_add_media_tags_implication_columns,
            database.migrate_add_api_key_permission,
            database.migrate_add_description,
            database.migrate_add_description_enlarged,
            database.migrate_add_transcoded_path,
            database.migrate_add_phash,
            database.migrate_add_parent_sort_position,
            database.migrate_add_canvas_open_count,
        )
        for _ in range(2):
            for migration in migrations:
                migration(self.engine, inspect(self.engine))
        with self.engine.connect() as conn:
            self.assertEqual(conn.execute(text('SELECT * FROM blombooru_tag_aliases')).all(), [(1, 'variant', 1)])
            self.assertEqual(conn.execute(text('SELECT * FROM blombooru_canvas_history')).all(), [(1, '7')])
            self.assertEqual(conn.execute(text('SELECT media_id, tag_id, implied, implied_by FROM blombooru_media_tags')).all(), [(7, 2, 0, None)])
            self.assertEqual(conn.execute(text('SELECT id, path, hash, custom_date FROM blombooru_media')).one(), (7, 'media/original/example.jpg', 'sample-hash', '2026-01-02 03:04:05'))
            self.assertEqual(conn.execute(text('SELECT key_hash, permission FROM blombooru_api_keys')).one(), ('sample-key-hash', 'admin'))

    def test_canvas_open_count_is_backfilled_from_history_only_once(self):
        with self.engine.begin() as conn:
            conn.execute(text("INSERT INTO blombooru_media (id) VALUES (8), (9)"))
            # Media 404 no longer exists; the last rows are malformed.
            conn.execute(text(
                "INSERT INTO blombooru_canvas_history VALUES (2, '7,8,404'), (3, 'x, 7,,'), (4, NULL)"
            ))

        def counts():
            with self.engine.connect() as conn:
                return dict(conn.execute(text('SELECT id, canvas_open_count FROM blombooru_media')).tuples().all())

        database.migrate_add_canvas_open_count(self.engine, inspect(self.engine))
        self.assertEqual(counts(), {7: 3, 8: 1, 9: 0})

        with self.engine.begin() as conn:
            conn.execute(text('UPDATE blombooru_media SET canvas_open_count = 10 WHERE id = 7'))
        database.migrate_add_canvas_open_count(self.engine, inspect(self.engine))
        self.assertEqual(counts(), {7: 10, 8: 1, 9: 0})

    def test_canvas_open_count_migration_without_history_table(self):
        with self.engine.begin() as conn:
            conn.execute(text('DROP TABLE blombooru_canvas_history'))
        database.migrate_add_canvas_open_count(self.engine, inspect(self.engine))
        with self.engine.connect() as conn:
            self.assertEqual(conn.execute(text('SELECT canvas_open_count FROM blombooru_media')).scalar_one(), 0)


if __name__ == '__main__':
    unittest.main()
