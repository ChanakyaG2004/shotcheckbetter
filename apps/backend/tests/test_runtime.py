import json
import os
import subprocess
import sys
import time
from pathlib import Path

import httpx


def test_dynamic_port_process_lock_and_parent_shutdown(tmp_path: Path) -> None:
    environment = {
        key: value for key, value in os.environ.items() if not key.startswith("SHOTCHECK_")
    }
    environment.update(
        {
            "SHOTCHECK_DATA_DIR": str(tmp_path),
            "SHOTCHECK_PORT": "0",
            "SHOTCHECK_API_TOKEN": "runtime-test-token",
            "SHOTCHECK_PARENT_WATCH": "true",
            "SHOTCHECK_READY_FILE": str(tmp_path / "first-ready.json"),
        }
    )
    process = subprocess.Popen(
        [sys.executable, "-m", "shotcheck"],
        env=environment,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    try:
        deadline = time.monotonic() + 20
        connection: httpx.Client | None = None
        while time.monotonic() < deadline:
            assert process.poll() is None, process.stdout.read().decode() if process.stdout else ""
            ready = tmp_path / "first-ready.json"
            if ready.exists():
                try:
                    port = json.loads(ready.read_text())["port"]
                    with httpx.Client(base_url=f"http://127.0.0.1:{port}") as client:
                        response = client.get(
                            "/api/health", headers={"Authorization": "Bearer runtime-test-token"}
                        )
                        if response.status_code == 200:
                            connection = client
                            assert client.get("/api/libraries").status_code == 401
                            break
                except (httpx.TransportError, json.JSONDecodeError):
                    pass
            time.sleep(0.05)
        assert connection is not None, "Backend did not become healthy"
        second = subprocess.run(
            [sys.executable, "-m", "shotcheck"],
            env={**environment, "SHOTCHECK_READY_FILE": str(tmp_path / "second-ready.json")},
            capture_output=True,
            text=True,
            timeout=20,
        )
        assert second.returncode == 1
        assert "Another ShotCheck backend" in second.stderr
        assert process.stdin is not None
        process.stdin.close()
        assert process.wait(timeout=15) == 0
        assert not (tmp_path / "first-ready.json").exists()
        assert (tmp_path / "shotcheck.sqlite3").exists()
    finally:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
