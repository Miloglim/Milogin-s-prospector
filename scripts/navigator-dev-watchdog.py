# -*- coding: utf-8 -*-
"""Keep the local Navigator development stack on 8798 healthy."""
import json
import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

DATABASE_ROOT = Path(r"D:\Navigator\Production\运价项目\Database")
SERVER = DATABASE_ROOT / "manual_server.py"
PYTHON = DATABASE_ROOT / ".runtime" / "python" / "python.exe"
PG_CTL = Path(r"C:\Program Files\PostgreSQL\18\bin\pg_ctl.exe")
PG_DATA = Path(r"C:\ProgramData\FreightRate\development\postgres-data")
PG_LOG = Path(r"C:\ProgramData\FreightRate\development\postgres.log")
PG_ENV = Path(r"C:\ProgramData\FreightRate\development\postgres.env")
WATCHDOG_LOG = Path(r"C:\ProgramData\FreightRate\development\dev-watchdog.log")
PORT = 8798
CENTER_AUTH_URL = "http://127.0.0.1:55847"
HEALTH_URL = f"http://127.0.0.1:{PORT}/api/health/live"
STARTUP_RETRY_COUNT = 90
RETRY_INTERVAL_SECONDS = 1


def trace(message: str) -> None:
    with WATCHDOG_LOG.open("a", encoding="utf-8") as handle:
        handle.write(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {message}\n")


def health_ok() -> bool:
    try:
        with urllib.request.urlopen(HEALTH_URL, timeout=5) as response:
            if response.status != 200:
                return False
            payload = json.load(response)
            return payload.get("data", payload).get("backend") == "postgres"
    except Exception:
        return False


def postgres_running() -> bool:
    return subprocess.run(
        [str(PG_CTL), "status", "-D", str(PG_DATA)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    ).returncode == 0


def log_tail(path: Path, lines: int = 12) -> str:
    try:
        content = path.read_text(encoding="utf-8", errors="replace").splitlines()
        return "\n".join(content[-lines:])
    except Exception:
        return ""


def start_postgres() -> None:
    trace("starting postgres on 55433")
    # Do not capture pg_ctl's pipes: the postgres child inherits them on
    # Windows and keeps them open, which makes subprocess.run wait forever.
    result = subprocess.run(
        [str(PG_CTL), "start", "-D", str(PG_DATA), "-l", str(PG_LOG), "-w", "-t", "30"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    if result.returncode != 0:
        raise RuntimeError(f"PostgreSQL 启动失败，日志：\n{log_tail(PG_LOG)}")
    trace("postgres started")


def clean_environment() -> dict[str, str]:
    env = {
        key: value for key, value in os.environ.items()
        if key not in {"NAVIGATOR_CENTER_AUTH_URL", "FRT_DB_URL", "FREIGHT_DATABASE_URL", "NAVIGATOR_AGENT_TOKEN"}
    }
    env.update({"FRT_ENVIRONMENT": "development", "NAVIGATOR_DEV_MODE": "1", "FREIGHT_STARTUP_BACKUP": "disabled"})
    return env


def start_server() -> None:
    command = [
        str(PYTHON), str(SERVER), "--daemon", "--host", "127.0.0.1", "--port", str(PORT),
        "--backend", "postgres", "--postgres-env-file", str(PG_ENV),
        "--center-auth-url", CENTER_AUTH_URL, "--dev-mode",
    ]
    trace("starting 8798 daemon")
    result = subprocess.run(
        command,
        cwd=str(DATABASE_ROOT),
        env=clean_environment(),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    trace(f"daemon command returned {result.returncode}")
    if result.returncode != 0:
        raise RuntimeError(f"8798 启动失败，日志：\n{log_tail(DATABASE_ROOT / 'manual.log')}")
    for _ in range(STARTUP_RETRY_COUNT):
        time.sleep(RETRY_INTERVAL_SECONDS)
        if health_ok():
            trace("8798 health ok")
            return
    raise RuntimeError(f"8798 启动后仍未通过健康检查：{HEALTH_URL}")


def main() -> None:
    trace("watchdog started")
    if not postgres_running():
        start_postgres()
    if health_ok():
        trace("8798 healthy")
        return
    start_server()


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        trace(f"watchdog failed: {error}")
        sys.exit(1)
