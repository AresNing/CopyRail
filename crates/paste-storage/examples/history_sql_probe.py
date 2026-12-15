"""SQLite-only page-selection benchmark, independent of Rust/Cargo and user data.

Run with python3 crates/paste-storage/examples/history_sql_probe.py. Uses the v19
triggers and the actual recent-window SQL. Timings exclude hydration, IPC and UI.
For an end-to-end storage benchmark, use history_benchmark.rs.
"""

from pathlib import Path
from sqlite3 import Connection, connect, sqlite_version
from statistics import median
from time import perf_counter_ns

ROOT = Path(__file__).resolve().parents[1]
SQL = ROOT / "src" / "history"
WINDOW = (SQL / "recent_window.sql").read_text()
PROBE = (SQL / "recent_matches.sql").read_text()
FULL = """
    SELECT c.id, 0.0 AS rank FROM (
        SELECT rowid AS doc_id FROM clip_search WHERE clip_search MATCH ?
        ORDER BY rowid DESC LIMIT -1
    ) matches CROSS JOIN clip_search_documents c ON c.doc_id = matches.doc_id
    WHERE 1 = 1"""
ORDER = " ORDER BY c.last_copied_at_ms DESC, c.id DESC LIMIT ? OFFSET ?"
PAGE_SIZE = 200
SAMPLES = 21


def seed(db: Connection):
    for migration in ("0001_initial", "0019_search_documents"):
        db.executescript((ROOT / "migrations" / f"{migration}.sql").read_text())
    db.executescript("""
        WITH RECURSIVE items(i) AS (
            VALUES(1) UNION ALL SELECT i + 1 FROM items WHERE i < 100000
        )
        INSERT INTO clips
        SELECT printf('%032x', i), i, i,
               'source' || (i % 8), 'Editor', 'device' || (i % 3), 'Laptop',
               'text', 'Synthetic', printf('record%06d bucket%03d Rust clipboard 项目笔记', i, i % 100),
               zeroblob(32), NULL
        FROM items;
    """)


def compare(name, old, new):
    reference = old()
    assert reference == new(), name
    times = [[], []]
    for i in range(SAMPLES):
        for j in (i % 2, (i + 1) % 2):
            start = perf_counter_ns()
            result = (old, new)[j]()
            times[j].append((perf_counter_ns() - start) / 1e6)
            assert result == reference, name
    print(f"{name:20} {len(reference):4d}   {median(times[0]):8.3f}   {median(times[1]):8.3f}")


def search(db, text, source=None, *, probe):
    condition = " AND c.source_bundle_id IN (?)" if source else ""
    filters = (source,) if source else ()
    params = (*filters, PAGE_SIZE, 0)
    if probe and (window := db.execute(WINDOW).fetchone()):
        rows = db.execute(PROBE + condition + ORDER, (text, *window, *params)).fetchall()
        if len(rows) == PAGE_SIZE:
            return rows
    return db.execute(FULL + condition + ORDER, (text, *params)).fetchall()


def compare_pinboard_tabs(db):
    # Exercise tied sort keys and a large number of memberships. Only labels
    # are consumed by the rail, while MCP still requests the full aggregates.
    db.executescript("""
        WITH RECURSIVE tabs(i) AS (
            VALUES(0) UNION ALL SELECT i+1 FROM tabs WHERE i < 79
        )
        INSERT INTO pinboards SELECT printf('%032x', i), 'Tab ' || i,
            '#ff9500', i % 10, i % 16, 0, 0 FROM tabs;
        INSERT INTO pinboard_items SELECT printf('%032x', rowid % 80),
            id, rowid / 80, rowid FROM clips;
    """)
    full = """
        SELECT p.id, p.name, p.color, p.sort_order, p.created_at_ms,
               p.updated_at_ms, p.is_shared, COUNT(c.id)
        FROM pinboards p
        LEFT JOIN pinboard_items pi ON pi.pinboard_id = p.id
        LEFT JOIN clips c ON c.id = pi.clip_id AND c.deleted_at_ms IS NULL
        GROUP BY p.id ORDER BY p.sort_order, p.created_at_ms, p.id"""
    tabs = "SELECT id, name, color FROM pinboards ORDER BY sort_order, created_at_ms, id"
    assert sum(row[-1] for row in db.execute(full)) == 100_000
    compare(
        "tabs / 100k pins",
        lambda: [row[:3] for row in db.execute(full)],
        lambda: db.execute(tabs).fetchall(),
    )
    db.execute("UPDATE pinboards SET name='Renamed', color='#ff8800', sort_order=99 WHERE sort_order=1")
    db.execute("DELETE FROM pinboards WHERE sort_order=2")
    db.execute("UPDATE clips SET deleted_at_ms=1 WHERE rowid%5=1")
    assert [row[:3] for row in db.execute(full)] == db.execute(tabs).fetchall()


def run(db):
    seed(db)
    print(f"SQLite {sqlite_version}, 100000 synthetic clips, {SAMPLES} warm samples per case")
    print("case                 hits    old p50    new p50 (ms)")
    for offset in (0, 90_000):
        compare(
            f"history/{offset}",
            lambda: db.execute(
                "SELECT c.id FROM clips c WHERE deleted_at_ms IS NULL" + ORDER,
                (PAGE_SIZE, offset),
            ).fetchall(),
            lambda: [
                (row[0],)
                for row in db.execute(
                    "SELECT c.id, 0.0 AS rank FROM clip_search_documents c WHERE 1 = 1" + ORDER,
                    (PAGE_SIZE, offset),
                )
            ],
        )
    for name, text, source in (
        ("common", '"clipboard"*', None),
        ("two terms", '"Rust"* AND "clipboard"*', None),
        ("CJK", '"项目"*', None),
        ("source + term", '"clipboard"*', "source3"),
        ("medium", '"bucket042"*', None),
        ("unique", '"record000001"*', None),
        ("absent", '"absent"*', None),
    ):
        compare(
            name,
            lambda: search(db, text, source, probe=False),
            lambda: search(db, text, source, probe=True),
        )

    # A recopy gives an older rowid the most recent timestamp. Also split a
    # tied timestamp over the probe boundary, then force a sparse window.
    db.execute("UPDATE clips SET last_copied_at_ms = 101000 WHERE rowid = 96900")
    db.execute("UPDATE clips SET last_copied_at_ms = 98000 WHERE rowid BETWEEN 97900 AND 98000")
    assert db.execute(WINDOW).fetchone() == (96900, 100000, 98000)
    for text in ('"clipboard"*', '"bucket042"*', '"record097"*'):
        assert search(db, text, probe=True) == search(db, text, probe=False)
    db.execute("UPDATE clips SET last_copied_at_ms = 102000 WHERE rowid = 1")
    assert db.execute(WINDOW).fetchone() is None
    assert search(db, '"clipboard"*', probe=True) == search(db, '"clipboard"*', probe=False)

    # Simulate a newest-first import. The 97,952 rows after the window have
    # larger document IDs but older timestamps. Rare hits there need fallback.
    db.execute("UPDATE clips SET last_copied_at_ms = 100001 - rowid")
    assert db.execute(WINDOW).fetchone() == (1, 2048, 97953)
    compare(
        "newest-first import",
        lambda: search(db, '"clipboard"*', probe=False),
        lambda: search(db, '"clipboard"*', probe=True),
    )
    for text in ('"record002048"*', '"record100000"*'):
        assert search(db, text, probe=True) == search(db, text, probe=False)
    compare_pinboard_tabs(db)
    print("Parity passed for pages, filters, recopy, timestamp ties, sparse IDs, reverse imports and pinboard tabs.")


if __name__ == "__main__":
    database = connect(":memory:")
    try:
        run(database)
    finally:
        database.close()
