import os
import threading
from contextlib import contextmanager

from dotenv import load_dotenv
from psycopg2.pool import ThreadedConnectionPool

load_dotenv()

POOL: ThreadedConnectionPool | None = None
# ThreadedConnectionPool raises PoolError when all connections are checked out.
# This semaphore makes callers wait for a free connection instead.
_POOL_SLOTS: threading.BoundedSemaphore | None = None
# Max seconds a request waits for a free connection before giving up
CONN_WAIT_TIMEOUT = 30
# Heroku stores the database URL in the environment variable `DATABASE_URL`
# [INFO] may no longer be using Heroku going forward
# DB_URL = os.environ.get("DATABASE_URL")
DB_USER = os.environ.get("DB_USER")
DB_PASSWD = os.environ.get("DB_PASSWD")


def init_pool(minconn: int = 1, maxconn: int = 5):
    """Initialize the global connection pool. Call this once at startup."""
    global POOL, _POOL_SLOTS
    if POOL is None:
        # if not DB_URL:
        #     raise RuntimeError("DATABASE_URL not set")
        # POOL = SimpleConnectionPool(
        #     minconn=minconn,
        #     maxconn=maxconn,
        #     dsn=DB_URL,
        #     sslmode="require",
        # )
        POOL = ThreadedConnectionPool(
            minconn=minconn,
            maxconn=maxconn,
            host="127.0.0.1",
            database="honey_website",
            user=DB_USER,
            password=DB_PASSWD,
            port="5433",
            sslmode="prefer",
        )
        _POOL_SLOTS = threading.BoundedSemaphore(maxconn)


def get_conn():
    """Get a connection from the pool, waiting if all connections are in use."""
    if POOL is None:
        init_pool()
    assert POOL is not None and _POOL_SLOTS is not None
    if not _POOL_SLOTS.acquire(timeout=CONN_WAIT_TIMEOUT):
        raise TimeoutError(
            f"No database connection available after {CONN_WAIT_TIMEOUT}s"
        )
    try:
        return POOL.getconn()
    except Exception:
        _POOL_SLOTS.release()
        raise


def put_conn(conn) -> None:
    """Return a connection to the pool."""
    if POOL is not None and conn is not None:
        POOL.putconn(conn)
        assert _POOL_SLOTS is not None
        _POOL_SLOTS.release()


def close_pool() -> None:
    """Close all connections (usually only on graceful shutdown)."""
    global POOL, _POOL_SLOTS
    if POOL is not None:
        POOL.closeall()
        POOL = None
        _POOL_SLOTS = None


@contextmanager
def db_connection():
    """
    Get a connection from the pool and guarantee it is returned.

    Usage:
        from util.db_pool import db_connection

        with db_connection() as conn:
            cur = conn.cursor()
            ...
    """
    conn = get_conn()
    try:
        yield conn
    finally:
        put_conn(conn)


@contextmanager
def db_transaction():
    """
    Connection + automatic commit/rollback.

    Usage:
        from util.db_pool import db_transaction

        with db_transaction() as conn:
            cur = conn.cursor()
            cur.execute(...)
            # commit on success, rollback on exception
    """
    conn = get_conn()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        put_conn(conn)
