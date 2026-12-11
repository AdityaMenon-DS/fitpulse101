"""Database layer: SQLite locally, Postgres in production (Vercel + Neon).

Set DATABASE_URL (or POSTGRES_URL) to use Postgres. Without it the app uses a local SQLite file.
The rest of the app writes plain SQL with `?` placeholders; the Postgres wrapper below
translates that, so there is one set of queries for both databases.
"""
import os
import re
import sqlite3

_url = os.environ.get("DATABASE_URL") or os.environ.get("POSTGRES_URL") or ""
if _url.startswith("postgres://"):
    _url = "postgresql://" + _url[len("postgres://"):]
DATABASE_URL = _url
USE_PG = bool(DATABASE_URL)
# Neon also provides a direct (non-pooled) URL; it's better for one-off setup work such as creating tables.
_direct = os.environ.get("DATABASE_URL_UNPOOLED") or os.environ.get("POSTGRES_URL_NON_POOLING") or DATABASE_URL
if _direct.startswith("postgres://"):
    _direct = "postgresql://" + _direct[len("postgres://"):]
DIRECT_URL = _direct

if USE_PG:
    import psycopg

    IntegrityError = (sqlite3.IntegrityError, psycopg.errors.IntegrityError)
else:
    IntegrityError = (sqlite3.IntegrityError,)

PKS = {
    "users": "user_id", "exercises": "exercise_id", "routines": "routine_id", "routine_exercises": "id",
    "workout_sessions": "session_id", "workout_sets": "set_id", "food_items": "food_id",
    "food_logs": "log_id", "sleep_logs": "sleep_id", "weight_logs": "weight_id", "water_logs": "water_id", "caffeine_logs": "caffeine_id",
    "creatine_logs": "creatine_id", "food_reports": "report_id",
}
_INSERT = re.compile(r"^\s*INSERT\s+INTO\s+(\w+)", re.I)


class Row(dict):
    """dict that also allows row[0], like sqlite3.Row."""

    def __getitem__(self, k):
        if isinstance(k, int):
            return list(self.values())[k]
        return super().__getitem__(k)


def _row_factory(cursor):
    names = [c.name for c in (cursor.description or [])]
    return lambda values: Row(zip(names, values))


def translate(sql):
    """SQLite-flavoured SQL -> Postgres: ? -> %s, case-insensitive LIKE (SQLite's LIKE is case-insensitive)."""
    sql = sql.replace("%", "%%")
    sql = re.sub(r"\bLIKE\b", "ILIKE", sql)
    return sql.replace("?", "%s")


def pg_schema(sql):
    """Convert schema.sql (SQLite) to Postgres DDL."""
    sql = re.sub(r"^\s*PRAGMA[^\n]*\n", "", sql, flags=re.M)
    sql = sql.replace("INTEGER PRIMARY KEY AUTOINCREMENT", "SERIAL PRIMARY KEY")
    sql = re.sub(r"\bREAL\b", "DOUBLE PRECISION", sql)
    sql = sql.replace("datetime('now')", "to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD HH24:MI:SS')")
    return sql


class PgCursor:
    def __init__(self, cur, lastrowid=None):
        self._cur, self.lastrowid = cur, lastrowid

    @property
    def rowcount(self):
        return self._cur.rowcount

    def fetchone(self):
        return self._cur.fetchone()

    def fetchall(self):
        return self._cur.fetchall()

    def __iter__(self):
        return iter(self._cur.fetchall())


class PgConn:
    def __init__(self, url=None):
        # prepare_threshold=None: safe behind Neon's pooled (pgbouncer) connection string
        self._c = psycopg.connect(url or DATABASE_URL, row_factory=_row_factory, prepare_threshold=None,
                                  connect_timeout=15)

    def _run(self, fn):
        try:
            return fn()
        except psycopg.errors.IntegrityError:
            self._c.rollback()  # a failed statement aborts the transaction in Postgres
            raise

    def execute(self, sql, params=()):
        sql = translate(sql)
        m = _INSERT.match(sql)
        pk = PKS.get(m.group(1).lower()) if m else None
        if pk and "RETURNING" not in sql.upper():
            sql += f" RETURNING {pk}"
        else:
            pk = None
        cur = self._run(lambda: self._c.execute(sql, tuple(params)))
        last = None
        if pk:
            r = cur.fetchone()
            last = r[0] if r else None
        return PgCursor(cur, last)

    def executemany(self, sql, seq):
        cur = self._c.cursor()
        self._run(lambda: cur.executemany(translate(sql), [tuple(p) for p in seq]))
        return PgCursor(cur)

    def executescript(self, sql):
        self._c.execute(sql)  # no params -> multi-statement simple query

    def commit(self):
        self._c.commit()

    def rollback(self):
        self._c.rollback()

    def close(self):
        # never raise from cleanup: a broken connection must not hide the real error
        try:
            self._c.rollback()  # discard anything uncommitted
        except Exception:
            pass
        try:
            self._c.close()
        except Exception:
            pass


def connect(sqlite_path, direct=False):
    if USE_PG:
        return PgConn(DIRECT_URL if direct else DATABASE_URL)
    conn = sqlite3.connect(sqlite_path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn
