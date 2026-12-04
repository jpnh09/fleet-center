"""警廣即時路況: store the reports an office PC relays every hour, and turn the dated work notices into work zones.

The server never calls the source (it answers only Taiwanese addresses). The relay runs on the office PC and sends
the JSON over SSH with a key that can do nothing else; on the server a fixed script checks it and runs
`bench execute fleet_bridge.pbs_events.import_file`. See deploy notes in the README."""
import json
import os
from datetime import timedelta

import frappe
from frappe.utils import get_datetime, getdate

from fleet_bridge import pbs_core as core
from fleet_bridge import work_zones as zones
from fleet_bridge.road_events import _field, _now, _now_str, _require_manager

REPORT = "Fleet PBS Report"
ROAD_SETTINGS = "Fleet Road Info Settings"   # holds 「也要看的市區大路」 (big_city_roads)
STATUS_KEY = "fleet_pbs_status"
BASELINE_KEY = "fleet_pbs_baseline_done"
STALE_HOURS = 3            # the relay runs hourly; older than this the page warns that it stopped
KEEP_DAYS = 7              # reports no longer listed are kept this long for the list, then deleted
ENDED_ZONE_DAYS = 30       # 警廣 zones past their end date are deleted after this
MAX_FILE = 8 * 1024 * 1024
DROP_DIR = "/tmp"
REPORT_FIELDS = ["uid", "kind", "source", "region", "area", "road_key", "direction", "comment", "happened_at",
                 "modified_at", "lat", "lon"]


def install():
    """Idempotent: the report table (written only by the import) and the work-zone source fields."""
    zones.install()
    if frappe.db.exists("DocType", REPORT):
        return
    ro = dict(read_only=1)
    frappe.get_doc(dict(doctype="DocType", name=REPORT, module="Fleet Bridge", custom=1, autoname="field:uid",
        track_changes=0, fields=[
            _field("uid", "警廣編號", "Data", unique=1, **ro),
            _field("kind", "類別", "Data", in_list_view=1, in_standard_filter=1, **ro),
            _field("region", "區域", "Data", in_standard_filter=1, **ro),
            _field("road_key", "道路", "Data", in_list_view=1, in_standard_filter=1, search_index=1, **ro),
            _field("area", "地點", "Data", **ro),
            _field("direction", "方向", "Data", **ro),
            _field("comment", "路況說明", "Small Text", **ro),
            _field("source", "通報單位", "Data", in_list_view=1, **ro),
            _field("happened_at", "發生時間", "Data", in_list_view=1, **ro),
            _field("modified_at", "來源修改時間", "Data", **ro),
            _field("lat", "緯度", "Float", precision="6", **ro),
            _field("lon", "經度", "Float", precision="6", **ro),
            _field("first_seen", "首次收到（台北）", "Datetime", **ro),
            _field("last_seen", "最後列出（台北）", "Datetime", search_index=1, **ro),
            _field("zone", "長期施工區", "Data", **ro)],
        permissions=[dict(role="System Manager", read=1)])).insert()
    frappe.db.commit()


def import_file(path):
    """Entry point for the server-side relay script (bench execute, as Administrator). Only a JSON file the
    script wrote under /tmp is accepted. Returns a short summary that the script prints for the relay log."""
    real = os.path.realpath(path or "")
    if os.path.dirname(real) != DROP_DIR or not os.path.basename(real).startswith("fleet-pbs-") \
            or not real.endswith(".json"):
        raise ValueError("只接受轉送程式寫入的 /tmp/fleet-pbs-*.json")
    if os.path.getsize(real) > MAX_FILE:
        raise ValueError("檔案過大")
    with open(real, encoding="utf-8") as handle:
        payload = json.load(handle)
    result = ingest(payload)
    return json.dumps(result, ensure_ascii=False)


def ingest(payload, now=None):
    """Store one feed snapshot. Reports are upserted by UID; dated work notices become or update 警廣 work zones;
    zones whose UID left the feed keep their dates (absent ≠ ended). The first import is a silent baseline."""
    now = now or _now()
    now_str = now.strftime("%Y-%m-%d %H:%M:%S")
    reports, invalid = core.parse_payload(payload)
    big = core.big_road_names(frappe.db.get_single_value(ROAD_SETTINGS, "big_city_roads"))
    listed = len(reports)
    reports = [r for r in reports if core.big_road(r, big)]
    first = not frappe.db.get_default(BASELINE_KEY)
    stats = {"reports": len(reports), "small_roads_skipped": listed - len(reports), "invalid": invalid,
             "new_reports": 0, "zones_new": 0, "zones_updated": 0, "zones_failed": 0, "today_matched": 0,
             "baseline": first}
    existing = {r.name: r for r in frappe.get_all(REPORT, fields=["name", "modified_at", "zone"], limit_page_length=0)}
    fresh, changed = [], []
    for row in reports:
        if row["uid"] not in existing:
            fresh.append(row)
        elif existing[row["uid"]].modified_at != row["modified_at"]:
            changed.append(row)
    _insert_reports(fresh, now_str)
    for row in changed:
        frappe.db.set_value(REPORT, row["uid"], {k: _db(row[k]) for k in REPORT_FIELDS if k != "uid"},
                            update_modified=False)
    if reports:
        frappe.db.sql(f"update `tab{REPORT}` set last_seen=%s where name in %s", (now_str, tuple(r["uid"] for r in reports)))
    stats["new_reports"] = len(fresh)
    frappe.db.commit()

    frappe.flags.fleet_zone_permits = zones._permits({})
    frappe.flags.fleet_zone_alerts = []
    frappe.flags.fleet_zone_silent = first
    try:
        _sync_zones(reports, now, now_str, stats)
        _match_today(reports, now, stats)
        zones.send_batch(frappe.flags.fleet_zone_alerts, "警廣施工")
    finally:
        frappe.flags.fleet_zone_permits = frappe.flags.fleet_zone_alerts = frappe.flags.fleet_zone_silent = None
    _retire(now, stats)
    if first:
        frappe.db.set_default(BASELINE_KEY, now_str)
    status = {"last_import": now_str, **stats}
    frappe.db.set_default(STATUS_KEY, json.dumps(status, ensure_ascii=False))
    frappe.db.commit()
    return status


def _db(value):
    return 0 if value is None else value  # NOT NULL Float columns; a missing position is stored as 0


def _insert_reports(rows, now_str):
    if not rows:
        return
    user = "Administrator"
    columns = ["name", "creation", "modified", "owner", "modified_by", *REPORT_FIELDS, "first_seen", "last_seen"]
    values = [[r["uid"], now_str, now_str, user, user, *[_db(r[k]) for k in REPORT_FIELDS], now_str, now_str] for r in rows]
    for start in range(0, len(values), 1000):
        frappe.db.bulk_insert(REPORT, columns, values[start:start + 1000])


def _sync_zones(reports, now, now_str, stats):
    by_uid = {z.pbs_uid: z for z in frappe.get_all(zones.ZONE, filters={"source": "警廣"},
                                                    fields=["name", "pbs_uid", "pbs_hash"], limit_page_length=0)}
    for row in reports:
        if core.zone_candidate(row) is None:
            continue
        digest = core.row_hash(row)
        zone = by_uid.get(row["uid"])
        frappe.db.savepoint("fleet_pbs_zone")
        try:
            if zone and zone.pbs_hash == digest:
                frappe.db.set_value(zones.ZONE, zone.name, "pbs_last_seen", now_str, update_modified=False)
            elif zone:
                doc = frappe.get_doc(zones.ZONE, zone.name)
                doc.update({"title": core.zone_title(row), "notice_text": core.notice_text(row), "pbs_hash": digest,
                            "pbs_last_seen": now_str, "pbs_source": row["source"], "active": 1})
                doc.save(ignore_permissions=True)
                stats["zones_updated"] += 1
            else:
                doc = frappe.get_doc({"doctype": zones.ZONE, "title": core.zone_title(row), "active": 1,
                                      "source": "警廣", "pbs_uid": row["uid"], "pbs_hash": digest,
                                      "pbs_source": row["source"], "pbs_last_seen": now_str,
                                      "notice_text": core.notice_text(row)})
                doc.insert(ignore_permissions=True)
                frappe.db.set_value(REPORT, row["uid"], "zone", doc.name, update_modified=False)
                stats["zones_new"] += 1
        except Exception:
            frappe.db.rollback(save_point="fleet_pbs_zone")
            stats["zones_failed"] += 1
            frappe.log_error(title="Fleet PBS zone import failed", message=f"{row['uid']}\n{row['comment'][:500]}")


def _match_today(reports, now, stats):
    """An undated work report today on the stretch of a dated zone is that zone's same-day notice (今日確認)."""
    today = now.strftime("%Y-%m-%d")
    todays = [r for r in reports if r["kind"] == "道路施工" and r["happened_at"].startswith(today) and r["road_key"]
              and core.zone_candidate(r) is None]
    if not todays:
        return
    candidates = frappe.get_all(zones.ZONE, filters={"active": 1, "road": ["in", sorted({r["road_key"] for r in todays})]},
                                fields=["name", "road", "km_start", "km_end", "today_text", "today_date"],
                                limit_page_length=0)
    for zone in candidates:
        z = {"road_key": zone.road, "km_start": zone.km_start or None, "km_end": zone.km_end or None}
        rows = [r for r in todays if core.same_place(z, r)]
        if not rows:
            continue
        text = "\n".join(core.notice_text(r) for r in rows[:3])
        if zone.today_text == text and str(zone.today_date or "") == today:
            continue
        doc = frappe.get_doc(zones.ZONE, zone.name)
        doc.update({"today_text": text, "today_date": today})
        doc.save(ignore_permissions=True)
        stats["today_matched"] += 1


def _retire(now, stats):
    """Old reports go; a 警廣 zone with no end date that has not been listed for a few days is switched off;
    警廣 zones ended a month ago are deleted (people's own zones are never touched)."""
    frappe.db.delete(REPORT, {"last_seen": ["<", now - timedelta(days=KEEP_DAYS)]})
    off = 0
    for z in frappe.get_all(zones.ZONE, filters={"source": "警廣", "active": 1},
                            fields=["name", "end_date", "pbs_last_seen"], limit_page_length=0):
        if not z.end_date and z.pbs_last_seen and get_datetime(z.pbs_last_seen) < now - timedelta(days=core.MISSING_DAYS):
            frappe.db.set_value(zones.ZONE, z.name, {"active": 0, "notes": f"警廣已 {core.MISSING_DAYS} 天以上未列出，自動停用"},
                                update_modified=False)
            off += 1
    cutoff = getdate(now) - timedelta(days=ENDED_ZONE_DAYS)
    gone = frappe.get_all(zones.ZONE, filters={"source": "警廣", "end_date": ["<", cutoff]}, pluck="name", limit_page_length=0)
    for name in gone:
        frappe.delete_doc(zones.ZONE, name, ignore_permissions=True, force=True)
    stats.update(zones_switched_off=off, zones_deleted=len(gone))


def feed_status():
    """Last relay import and whether it is overdue (for the page)."""
    raw = frappe.db.get_default(STATUS_KEY)
    if not raw:
        return {"last_import": None, "stale": True, "stale_hours": STALE_HOURS}
    status = json.loads(raw)
    age = (_now() - get_datetime(status["last_import"])).total_seconds() / 3600
    return {**status, "age_hours": round(age, 1), "stale": age > STALE_HOURS, "stale_hours": STALE_HOURS}


@frappe.whitelist(methods=["GET"])
def pbs_overview(kind="", region="", q="", on_routes=0, limit=300):
    """Reports for the 警廣 list: filtered, newest first, at most `limit` rows; counts per kind."""
    _require_manager()
    if not frappe.db.exists("DocType", REPORT):
        return {"installed": False}
    filters = {}
    if kind in core.KINDS:
        filters["kind"] = kind
    if region in core.REGIONS:
        filters["region"] = region
    or_filters = None
    q = (q or "").strip()[:40]
    if q:
        or_filters = [[REPORT, f, "like", f"%{q}%"] for f in ("comment", "area", "road_key", "source")]
    roads = None
    if str(on_routes) in ("1", "true"):
        roads = sorted({key for _p, lines, _r in zones._permits({}) for key in lines})
        filters["road_key"] = ["in", roads or ["-"]]
    rows = frappe.get_all(REPORT, filters=filters, or_filters=or_filters, order_by="happened_at desc",
                          limit_page_length=max(1, min(int(limit or 300), 500)),
                          fields=["uid", "kind", "region", "road_key", "area", "direction", "comment", "source",
                                  "happened_at", "lat", "lon", "zone", "last_seen"])
    for r in rows:
        if not (r.lat and r.lon):
            r.lat = r.lon = None
        r.last_seen = str(r.last_seen)[:16] if r.last_seen else ""
    counts = dict(frappe.db.sql(f"select kind, count(*) from `tab{REPORT}` group by kind"))
    return {"installed": True, "rows": rows, "counts": counts, "status": feed_status(), "route_roads": roads,
            "source": "https://data.gov.tw/dataset/15221"}
