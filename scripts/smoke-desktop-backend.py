"""Exercise the frozen backend with synthetic images/HDF5, without system Python."""
from __future__ import annotations

import json
import os
from pathlib import Path
import queue
import subprocess
import tempfile
import threading
import time
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    executable = ROOT / "frontend" / "backend-dist" / "spatialbridge-backend" / (
        "spatialbridge-backend.exe" if os.name == "nt" else "spatialbridge-backend"
    )
    with tempfile.TemporaryDirectory(prefix="spatialbridge-desktop-") as temporary:
        data = Path(temporary) / "数据 data"
        frontend = Path(temporary) / "frontend"
        frontend.mkdir()
        (frontend / "index.html").write_text("<html>SpatialBridge smoke</html>", encoding="utf-8")
        instance = "frozen-backend-smoke"
        process = subprocess.Popen(
            [str(executable), "--data-dir", str(data), "--frontend-dir", str(frontend), "--instance", instance],
            cwd=temporary, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=None, text=True,
        )
        lines: queue.Queue[str] = queue.Queue()

        def read_output() -> None:
            assert process.stdout is not None
            for line in process.stdout:
                print(line, end="", flush=True)
                lines.put(line)

        threading.Thread(target=read_output, daemon=True).start()
        try:
            deadline = time.monotonic() + 120
            origin = None
            while time.monotonic() < deadline:
                if process.poll() is not None:
                    raise RuntimeError(f"Frozen backend exited: {process.returncode}")
                try:
                    line = lines.get(timeout=0.2)
                except queue.Empty:
                    continue
                if line.startswith("SPATIALBRIDGE_DESKTOP "):
                    origin = f"http://127.0.0.1:{json.loads(line.split(' ', 1)[1])['port']}"
                    break
            if origin is None:
                raise TimeoutError("Frozen backend did not announce a port")
            while time.monotonic() < deadline:
                try:
                    with urlopen(origin + "/api/desktop/health", timeout=2) as response:
                        assert json.load(response) == {"instance": instance}
                    break
                except OSError:
                    time.sleep(0.2)
            else:
                raise TimeoutError("Frozen backend did not become ready")
            with urlopen(origin + "/api/health", timeout=5) as response:
                assert response.status == 200
            with urlopen(origin, timeout=5) as response:
                assert b"SpatialBridge smoke" in response.read()
            with urlopen(origin + "/api/projects", timeout=5) as response:
                assert response.status == 200
            # Native codecs and HDF5 are additionally exercised inside the frozen
            # interpreter via a dedicated self-test mode (see entry point).
            native = subprocess.run([str(executable), "--self-test"], cwd=temporary, capture_output=True, text=True, timeout=60)
            if native.returncode:
                raise RuntimeError(native.stdout + native.stderr)
            print(native.stdout, end="")
        finally:
            if process.stdin is not None:
                process.stdin.close()
            try:
                process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)
                raise RuntimeError("Frozen backend did not exit after parent pipe closed")
        if process.returncode != 0:
            raise RuntimeError(f"Frozen backend exited with {process.returncode}")
        print("Frozen backend smoke check passed")


if __name__ == "__main__":
    main()
