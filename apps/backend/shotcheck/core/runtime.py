import json
import logging
import os
import socket
import sys
import threading
from logging.handlers import RotatingFileHandler

import uvicorn
from filelock import FileLock, Timeout

from shotcheck.core.config import Settings
from shotcheck.main import create_app

logger = logging.getLogger(__name__)


def run_backend(settings: Settings) -> None:
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    logs = settings.data_dir / "logs"
    logs.mkdir(exist_ok=True)
    handler = RotatingFileHandler(logs / "backend.log", maxBytes=2_000_000, backupCount=3)
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
        handlers=[handler, logging.StreamHandler()],
        force=True,
    )
    lock = FileLock(settings.data_dir / "backend.lock", timeout=0)
    try:
        with lock:
            _serve(settings)
    except Timeout:
        logger.error("Another ShotCheck backend is using %s. Close it first.", settings.data_dir)
        raise SystemExit(1) from None
    finally:
        if settings.ready_file:
            settings.ready_file.unlink(missing_ok=True)


def _serve(settings: Settings) -> None:
    # Pass the same socket to Uvicorn: no free-port probe/rebind race.
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", settings.port))
        port = sock.getsockname()[1]
        sock.set_inheritable(True)
        server = uvicorn.Server(
            uvicorn.Config(
                create_app(settings),
                host="127.0.0.1",
                port=port,
                access_log=False,
                log_level="info",
            )
        )
        if settings.ready_file:
            # Electron also checks /health before displaying the renderer.
            descriptor = os.open(settings.ready_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(descriptor, "w") as output:
                json.dump({"port": port, "pid": os.getpid()}, output)
        if settings.parent_watch:

            def watch_parent() -> None:
                sys.stdin.buffer.read()
                logger.info("Parent connection closed; stopping backend")
                server.should_exit = True

            threading.Thread(target=watch_parent, name="parent-watch", daemon=True).start()
        try:
            server.run(sockets=[sock])
        except KeyboardInterrupt:
            pass
