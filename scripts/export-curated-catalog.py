#!/usr/bin/env python3
"""Export the curated Android SERVERS catalog snapshot from trends.db (read-only).

Usage: scripts/export-curated-catalog.py [DB_PATH] [OUT_PATH] [MAX_SERVERS]
Selection: all WHITELIST entries, then servers with approved video threads,
online players, and votes, up to MAX_SERVERS (default 800). Every non-whitelist
server must mention a supported 26.3/26.4 version in its metadata/name.
No secrets, private URLs, excerpts or tokens are copied.
"""
import json
import re
import sqlite3
import sys
from collections import defaultdict
from pathlib import Path

DB = Path(sys.argv[1] if len(sys.argv) > 1 else Path.home() / "Проекты/rustdroid-server/data/trends.db")
OUT = Path(sys.argv[2] if len(sys.argv) > 2 else Path(__file__).resolve().parents[1] / "android/app/src/main/assets/servers-curated.json")
MAX_SERVERS = int(sys.argv[3]) if len(sys.argv) > 3 else 800

SUPPORTED_RE = re.compile(r"(?<![0-9.])26\.(?:3|4)(?:\.[0-9]+)?(?![0-9])")
DISCORD_RE = re.compile(r"(?:https?://)?(?:www\.)?(?:discord\.gg|discord(?:app)?\.com/invite)/([A-Za-z0-9-]{2,64})")
REGION_MAP = {"europe": "EU", "eu": "EU", "us_east": "US", "us_west": "US", "us": "US",
              "asia": "ASIA", "russia": "RU", "ru": "RU", "cis": "RU", "ru/cis": "RU", "global": "GLOBAL"}
SOURCE_REGION = {"CZECHCRAFT": "EU", "TELEGRAM": "RU", "2CH": "RU", "MODRINTH": "GLOBAL",
                 "MINEHUT": "GLOBAL", "REDDIT": "GLOBAL", "YOUTUBE": "GLOBAL", "TIKTOK": "GLOBAL"}
ALLOWED_GENRES = {"SMP", "SURVIVAL", "PVP", "ANARCHY", "PRIVATE", "MINIGAMES", "RPG",
                  "SKYBLOCK", "MODDED", "CREATIVE", "HARDCORE", "ROLEPLAY", "TECH", "OTHER"}
VIDEO_SOURCES = {"youtube", "tiktok", "telegram"}


def clean(value, limit):
    return re.sub(r"\s+", " ", str(value or "")).strip()[:limit]


def discord_code(raw):
    text = clean(raw, 300)
    if not text:
        return ""
    m = DISCORD_RE.search(text)
    if m:
        return m.group(1)
    return text if re.fullmatch(r"[A-Za-z0-9-]{2,64}", text) else ""


def version_text(row, meta):
    vals = []
    for key in ("version", "version_name", "server_version"):
        if meta.get(key):
            vals.append(str(meta[key]))
    for key in ("supportedGameVersions", "supported_game_versions"):
        value = meta.get(key)
        if isinstance(value, (list, tuple)):
            vals.extend(str(v) for v in value if v)
        elif value:
            vals.append(str(value))
    text = " ".join(vals)
    tokens = list(dict.fromkeys(m.group(0) for m in SUPPORTED_RE.finditer(text)))
    if tokens:
        return clean(", ".join(tokens), 32)
    # Keep a short name hint only when metadata had no supported entry; the
    # Android parser caps snippets at 32 chars, so never truncate the version.
    hint = [m.group(0) for m in SUPPORTED_RE.finditer(row["name"] or "")]
    return clean(", ".join(dict.fromkeys(hint)), 32)


def is_supported(row, meta):
    if meta.get("supported") is False:
        return False
    text = " ".join(
        [str(meta.get(k) or "") for k in ("version", "version_name", "server_version")]
        + [str(x) for k in ("supportedGameVersions", "supported_game_versions")
           for x in (meta.get(k) if isinstance(meta.get(k), (list, tuple)) else [meta.get(k)] or []) if x]
    )
    return bool(SUPPORTED_RE.search(text) or SUPPORTED_RE.search(row["name"]))


def meta_online(meta):
    for key in ("playersOnline", "players", "online"):
        value = meta.get(key)
        if isinstance(value, bool):
            continue
        if isinstance(value, int) and value >= 0:
            return value
    return 0


def main():
    con = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    metas = {}
    for r in con.execute("SELECT key, value FROM meta WHERE key LIKE '%_meta_%'"):
        key, idx = r["key"], r["key"].find("_meta_")
        if idx < 0:
            continue
        try:
            value = json.loads(r["value"])
        except Exception:
            continue
        if isinstance(value, dict):
            metas[r["key"][idx + 6:]] = value
    genres = defaultdict(list)
    for r in con.execute("SELECT server_id, genre FROM server_genres ORDER BY server_id, genre"):
        g = str(r["genre"]).upper()
        if g in ALLOWED_GENRES and g not in genres[r["server_id"]]:
            genres[r["server_id"]].append(g)
    video_counts = defaultdict(int)
    for r in con.execute(
        "SELECT server_id, COUNT(*) c FROM threads WHERE status='approved' AND lower(source) IN ('youtube','tiktok','telegram') GROUP BY server_id"
    ):
        video_counts[r["server_id"]] = r["c"]
    rows = con.execute("SELECT * FROM servers").fetchall()
    candidates = []
    for row in rows:
        meta = metas.get(row["slug"], {})
        kind = "WHITELIST" if clean(row["kind"], 16).upper() == "WHITELIST" else "PUBLIC"
        if kind != "WHITELIST" and not is_supported(row, meta):
            continue
        online = meta_online(meta) > 0
        disc = discord_code(row["discord_invite"] or meta.get("discordInvite") or meta.get("discord_invite"))
        apply_url = clean(row["apply_url"] or meta.get("applyUrl") or meta.get("apply_url"), 300)
        if not apply_url.startswith("https://") or " " in apply_url:
            apply_url = ""
        if kind == "WHITELIST" and not (disc or apply_url):
            continue
        g = list(genres.get(row["id"], []))
        if not g:
            lowered = (row["name"] or "").lower()
            for genre, words in (("SKYBLOCK", ("skyblock",)), ("PVP", ("pvp",)), ("ANARCHY", ("anarchy",)),
                                 ("SURVIVAL", ("survival",)), ("RPG", ("rpg",)), ("MINIGAMES", ("mini",)),
                                 ("TECH", ("tech", "factory")), ("MODDED", ("modded", "modpack"))):
                if any(w in lowered for w in words):
                    g.append(genre)
        g = (g or ["OTHER"])[:6]
        region = REGION_MAP.get(str(meta.get("region") or "").strip().lower())
        region = region or SOURCE_REGION.get(clean(row["source"], 24).upper(), "GLOBAL")
        entry = {
            "slug": clean(row["slug"], 64),
            "name": clean(row["name"], 64),
            "address": clean(row["address"], 253),
            "kind": kind,
            "discordInvite": disc,
            "applyUrl": apply_url,
            "members": int(meta.get("discordMembers") or meta.get("members") or 0),
            "genres": g,
            "version": version_text(row, meta),
            "region": region,
            "source": clean(row["source"], 24).upper() or "CZECHCRAFT",
            "attribution": clean(row["attribution"], 80) or "Data: Czech-Craft.eu",
            "votes": int(row["votes"] or 0),
            "online": online,
        }
        priority = (
            0 if kind == "WHITELIST" else 1,
            0 if video_counts.get(row["id"], 0) else 1,
            0 if online else 1,
            -int(row["votes"] or 0),
            entry["slug"],
        )
        candidates.append((priority, entry))
    candidates.sort(key=lambda item: item[0])
    selected = []
    seen_keys = set()
    for _, entry in candidates:
        key = entry["address"].lower() if entry["address"] else f"wl:{entry['slug']}"
        if key in seen_keys or len(selected) >= MAX_SERVERS:
            continue
        if entry["kind"] != "WHITELIST" and len(selected) >= MAX_SERVERS:
            break
        seen_keys.add(key)
        selected.append(entry)
    whitelist = [e for e in selected if e["kind"] == "WHITELIST"]
    # stable order: whitelist first, then priority order already sorted
    payload = {"v": 1, "note": "Curated 26.3/26.4 + whitelist catalog snapshot; generated from trends.db (read-only).", "servers": selected}
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    size = OUT.stat().st_size
    print(f"wrote {OUT}: {len(selected)} servers ({len(whitelist)} whitelist), {size} bytes")


if __name__ == "__main__":
    main()
