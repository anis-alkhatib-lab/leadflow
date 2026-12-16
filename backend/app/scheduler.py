import logging
import signal
from threading import Event

from apscheduler.schedulers.background import BackgroundScheduler
from sqlalchemy import text
from sqlalchemy.engine import Connection
from sqlalchemy.exc import DBAPIError, OperationalError

from app.db import engine, utc_now
from app.notifications import run_tick, start_worker_lock


def connect_scheduler(stop: Event) -> Connection | None:
    waiting = False
    while not stop.is_set():
        connection = None
        try:
            connection = engine.connect()
            if not start_worker_lock(connection):
                connection.close()
                raise SystemExit("A LeadFlow scheduler is already running")
            connection.commit()
        except OperationalError as exc:
            if connection is not None:
                connection.invalidate()
                connection.close()
            if not waiting:
                reason = str(exc.orig).partition("\n")[0]
                logging.warning("Scheduler is waiting for PostgreSQL (%s)", reason)
                waiting = True
            stop.wait(2)
        else:
            return connection
    return None


def main():
    logging.basicConfig(level=logging.INFO)
    logging.getLogger("apscheduler.executors.default").setLevel(logging.WARNING)
    stop = Event()
    lock_lost = Event()
    for name in (signal.SIGINT, signal.SIGTERM):
        signal.signal(name, lambda *_: stop.set())
    connection = connect_scheduler(stop)
    if connection is None:
        return

    with connection:

        def guarded_tick():
            try:
                connection.execute(text("SELECT 1"))
                connection.commit()
                run_tick()
            except DBAPIError as exc:
                if not (exc.connection_invalidated or isinstance(exc, OperationalError)):
                    raise
                logging.warning("Scheduler lost its PostgreSQL connection. Restarting.")
                lock_lost.set()
                stop.set()

        scheduler = BackgroundScheduler(timezone="UTC")
        scheduler.add_job(
            guarded_tick,
            "interval",
            seconds=3,
            next_run_time=utc_now(),
            max_instances=1,
            coalesce=True,
        )
        scheduler.start()
        try:
            stop.wait()
        finally:
            scheduler.shutdown()
    if lock_lost.is_set():
        raise SystemExit(1)


if __name__ == "__main__":
    main()
