"""Desktop-only launcher. Own the listening socket and exit with the Electron parent."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import socket
import sys
import threading

import uvicorn

from .app import create_app


def bind_socket(port: int = 8000) -> socket.socket:
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    # Windows must not share this listener with another process.
    if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
    try:
        listener.bind(("127.0.0.1", port))
    except OSError:
        if port == 0:
            listener.close()
            raise
        listener.bind(("127.0.0.1", 0))
    listener.listen(128)
    return listener


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-dir", required=True, type=Path)
    parser.add_argument("--frontend-dir", required=True, type=Path)
    parser.add_argument("--instance", required=True)
    args = parser.parse_args()
    if not (args.frontend_dir / "index.html").is_file():
        parser.error("Built frontend index.html is missing")
    application = create_app(args.data_dir, args.frontend_dir, desktop_instance=args.instance)

    server = uvicorn.Server(uvicorn.Config(application, host="127.0.0.1", log_level="info"))

    def watch_parent() -> None:
        # A pipe EOF also handles a crashed or force-quit Electron process.
        sys.stdin.readline()
        server.should_exit = True
        # Image processing threads can outlive Uvicorn's graceful shutdown.
        timer = threading.Timer(8, lambda: os._exit(0))
        timer.daemon = True
        timer.start()

    threading.Thread(target=watch_parent, daemon=True).start()
    with bind_socket() as listener:
        port = listener.getsockname()[1]
        print("SPATIALBRIDGE_DESKTOP " + json.dumps({"port": port}), flush=True)
        server.run(sockets=[listener])


if __name__ == "__main__":
    main()
