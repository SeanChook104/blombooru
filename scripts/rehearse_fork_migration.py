"""Check migration preservation on an explicitly named rehearsal database only.

Set BLOMBOORU_REHEARSAL_DATABASE_URL to a restored PostgreSQL copy whose
database name ends in _rehearsal. This never reads the application's DB URL.
"""
import hashlib
import json
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy import create_engine, inspect, text
from sqlalchemy.engine import make_url


def snapshot(engine, columns):
    result = {}
    with engine.connect() as conn:
        for table, names in columns.items():
            quoted = ', '.join('"' + name + '"' for name in names)
            rows = conn.execute(text(f'SELECT {quoted} FROM "{table}"')).all()
            encoded = sorted(json.dumps(list(row), default=str, ensure_ascii=True) for row in rows)
            result[table] = {
                'rows': len(rows),
                'sha256': hashlib.sha256('\n'.join(encoded).encode()).hexdigest(),
            }
    return result


def main():
    url = make_url(os.environ['BLOMBOORU_REHEARSAL_DATABASE_URL'])
    if url.get_backend_name() != 'postgresql' or not (url.database or '').endswith('_rehearsal'):
        raise RuntimeError('Refusing to migrate a database not explicitly named *_rehearsal')
    engine = create_engine(url, connect_args={'connect_timeout': 5})
    inspector = inspect(engine)
    tables = sorted(t for t in inspector.get_table_names() if t.startswith('blombooru_'))
    columns = {t: [c['name'] for c in inspector.get_columns(t)] for t in tables}
    before = snapshot(engine, columns)

    # Importing models registers all tables, including the fork's CanvasHistory.
    from backend.app.database import Base, check_and_migrate_schema
    from backend.app import models  # noqa: F401

    passes = []
    for attempt in (1, 2):
        Base.metadata.create_all(bind=engine)
        check_and_migrate_schema(engine)
        after = snapshot(engine, columns)
        changed = [t for t in tables if before[t] != after[t]]
        passes.append({'pass': attempt, 'changed_original_tables': changed})
        if changed:
            raise AssertionError('Original columns changed in tables: ' + ', '.join(changed))

    with engine.connect() as conn:
        assert conn.execute(text('SELECT count(*) FROM blombooru_media WHERE custom_date IS DISTINCT FROM uploaded_at')).scalar() == 0
        assert conn.execute(text('SELECT count(*) FROM blombooru_media_tags WHERE implied OR implied_by IS NOT NULL')).scalar() == 0
        assert conn.execute(text("SELECT count(*) FROM blombooru_api_keys WHERE permission <> 'admin'")).scalar() == 0
        albums = conn.execute(text('SELECT id, cached_media_count, cached_direct_media_count FROM blombooru_albums ORDER BY id')).all()
    report = {'original_data': before, 'passes': passes, 'album_caches': [list(row) for row in albums], 'new_tables': sorted(set(inspect(engine).get_table_names()) - set(tables))}
    print('MIGRATION_REHEARSAL_RESULT=' + json.dumps(report, sort_keys=True))
    engine.dispose()


if __name__ == '__main__':
    main()
