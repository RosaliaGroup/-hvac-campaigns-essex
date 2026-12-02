#!/usr/bin/env python3
"""
Daily "The Comfort Report" episode (owner, Dec 1 2026). Run by
.github/workflows/podcast-daily.yml:
  1. ask the server for today's script (research + writing happen there),
  2. voice it with Kokoro (two AI hosts), 3. upload the mp3 to the Supabase
  `podcast` function (stored unpublished until podcast_autopublish = true).
Env: HUB_SECRET (x-hub-secret), EPISODE_DATE (optional, YYYY-MM-DD, ET today by default),
     KOKORO_DIR (model files), OUT (optional local mp3 path; skips upload when DRY_RUN=1).
"""
import json, os, subprocess, sys, time, urllib.request, datetime, zoneinfo
import numpy as np, soundfile as sf
from kokoro_onnx import Kokoro

SITE = "https://mechanicalenterprise.com"
FN = "https://luznebxgkqglxtkpyksb.supabase.co/functions/v1/podcast"
SECRET = os.environ.get("HUB_SECRET", "")


def auth_headers():
    """x-hub-secret when given (manual runs); otherwise GitHub's OIDC token (the Action)."""
    if SECRET:
        return {"x-hub-secret": SECRET}
    u, t = os.environ["ACTIONS_ID_TOKEN_REQUEST_URL"], os.environ["ACTIONS_ID_TOKEN_REQUEST_TOKEN"]
    r = urllib.request.Request(f"{u}&audience=mechanicalenterprise-podcast", headers={"Authorization": f"Bearer {t}"})
    with urllib.request.urlopen(r, timeout=30) as resp:
        return {"Authorization": "Bearer " + json.loads(resp.read())["value"]}
DATE = os.environ.get("EPISODE_DATE") or datetime.datetime.now(zoneinfo.ZoneInfo("America/New_York")).date().isoformat()
VOICES = {"Jessica": "af_heart", "Mike": "am_michael"}
KDIR = os.environ.get("KOKORO_DIR", ".")


def req(method, url, body=None):
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(url, data=data, method=method, headers={**auth_headers(), "Content-Type": "application/json", "User-Agent": "comfort-report"})
    try:
        with urllib.request.urlopen(r, timeout=60) as resp:
            return resp.status, json.loads(resp.read() or b"{}")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")


def get_script():
    req("POST", f"{SITE}/api/team-hub/podcast/script", {"date": DATE, "force": os.environ.get("FORCE") == "1"})
    for _ in range(80):  # up to ~20 minutes
        time.sleep(15)
        code, job = req("GET", f"{SITE}/api/team-hub/podcast/script?date={DATE}")
        if code == 404:  # server restarted mid-job
            req("POST", f"{SITE}/api/team-hub/podcast/script", {"date": DATE})
            continue
        if job.get("status") == "done":
            return job["script"]
        if job.get("status") == "error":
            sys.exit(f"script failed: {job.get('error')}")
    sys.exit("script timed out")


def voice(script, path):
    k = Kokoro(os.path.join(KDIR, "kokoro-v1.0.onnx"), os.path.join(KDIR, "voices-v1.0.bin"))
    parts, sr = [], 24000
    for i, line in enumerate(script["lines"]):
        audio, sr = k.create(line["text"], voice=VOICES.get(line["speaker"], "af_heart"), speed=1.03, lang="en-us")
        parts += [audio, np.zeros(int(sr * 0.28))]
        print(f"  {i+1}/{len(script['lines'])}", flush=True)
    wav = path.replace(".mp3", ".wav")
    full = np.concatenate([np.zeros(int(sr * 0.5))] + parts + [np.zeros(int(sr * 0.8))])
    sf.write(wav, full, sr)
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", wav, "-af", "loudnorm=I=-16:TP=-1.5", "-ac", "1", "-b:a", "64k", path], check=True)
    return len(full) / sr


def upload(script, path, seconds):
    import base64
    meta = {"episode_date": DATE, "title": script["title"], "description": script["description"], "sources": script["sources"], "duration_sec": seconds}
    with open(path, "rb") as f:
        data = f.read()
    r = urllib.request.Request(f"{SITE}/api/team-hub/podcast/upload", data=data, method="POST", headers={
        **auth_headers(), "Content-Type": "audio/mpeg", "User-Agent": "comfort-report",
        "x-episode-meta": base64.b64encode(json.dumps(meta).encode()).decode()})
    with urllib.request.urlopen(r, timeout=300) as resp:
        body = resp.read().decode()
    print(body)
    if '"ok":true' not in body:
        sys.exit("upload failed")


if __name__ == "__main__":
    print(f"Episode {DATE}")
    script = get_script()
    print(script["title"], f"({len(script['lines'])} lines)")
    path = os.environ.get("OUT", f"comfort-report-{DATE}.mp3")
    secs = voice(script, path)
    print(f"audio {secs/60:.1f} min")
    if os.environ.get("DRY_RUN") != "1":
        upload(script, path, secs)
