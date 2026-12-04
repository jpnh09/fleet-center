"""Office-PC relay for 警廣即時路況 (data.gov.tw 15221).

The source answers only Taiwanese addresses, so this PC fetches it and hands the JSON to the Fleet server over SSH.
The SSH key it uses can do one thing on the server: run the fixed import script (forced command), nothing else.

Run by Windows Task Scheduler every hour with pythonw.exe (no window). Standard library only.
  python -I pbs_relay.py            fetch and send once, print the server's answer
  python -I pbs_relay.py --dry-run  fetch and check only, send nothing
Config: relay.json next to this file (copy relay.example.json) ({"target": "user@host", "key": "C:/path/to/id_ed25519"}).
Log: %LOCALAPPDATA%\\FleetPbsRelay\\relay.log (last 2,000 lines kept).
"""
import gzip
import json
import os
import subprocess
import sys
import time
import urllib.request
from datetime import datetime
from pathlib import Path

SOURCE = "https://rtr.pbs.gov.tw/NMP103_PbsWS/resources/roadData/opendata"
MAX_BYTES = 8 * 1024 * 1024
MIN_ROWS = 50
SSH = r"C:\Windows\System32\OpenSSH\ssh.exe"
HERE = Path(__file__).resolve().parent
LOG_DIR = Path(os.environ.get("LOCALAPPDATA", str(HERE))) / "FleetPbsRelay"
LOG = LOG_DIR / "relay.log"
KEEP_LINES = 2000


def log(message):
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    line = f"{datetime.now():%Y-%m-%d %H:%M:%S} {message}"
    lines = LOG.read_text(encoding="utf-8").splitlines() if LOG.exists() else []
    lines = (lines + [line])[-KEEP_LINES:]
    LOG.write_text("\n".join(lines) + "\n", encoding="utf-8")
    if sys.stdout:
        try:
            print(line)
        except (OSError, ValueError):
            pass


def fetch():
    # no Accept header: the source answers 406 to 「Accept: application/json」
    request = urllib.request.Request(SOURCE, headers={"User-Agent": "fleet-center-relay/1"})
    last = None
    for attempt in range(3):
        try:
            with urllib.request.urlopen(request, timeout=40) as response:
                raw = response.read(MAX_BYTES + 1)
            if len(raw) > MAX_BYTES:
                raise ValueError("回應超過 8 MB")
            data = json.loads(raw.decode("utf-8"))
            rows = data.get("result") if isinstance(data, dict) else None
            if not isinstance(rows, list) or len(rows) < MIN_ROWS:
                raise ValueError(f"格式不對或筆數太少（{len(rows) if isinstance(rows, list) else '無 result'}）")
            return raw, len(rows)
        except Exception as error:  # network hiccups: two more tries, a minute apart
            last = error
            if attempt < 2:
                time.sleep(60)
    raise RuntimeError(f"抓取失敗：{last}")


def send(raw, config):
    payload = gzip.compress(raw, compresslevel=9)
    command = [SSH, "-i", config["key"], "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
               "-o", "ConnectTimeout=30", "-o", "ServerAliveInterval=30", config["target"]]
    result = subprocess.run(command, input=payload, capture_output=True, timeout=600,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    out = (result.stdout or b"").decode("utf-8", "replace").strip().splitlines()
    err = (result.stderr or b"").decode("utf-8", "replace").strip().splitlines()
    if result.returncode != 0:
        raise RuntimeError(f"伺服器匯入失敗（代碼 {result.returncode}）：{' | '.join((err or out)[-3:])}")
    return out[-1] if out else ""


def main(argv):
    config = json.loads((HERE / "relay.json").read_text(encoding="utf-8"))
    try:
        raw, rows = fetch()
        if "--dry-run" in argv:
            log(f"OK dry-run: {rows} 筆，{len(raw) // 1024} KB（未送出）")
            return 0
        answer = send(raw, config)
        log(f"OK {rows} 筆，{len(raw) // 1024} KB → {answer[:300]}")
        return 0
    except Exception as error:
        log(f"FAIL {error}")
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
