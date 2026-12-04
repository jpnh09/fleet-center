"""Long-term work zones (長期施工區, RFC 0002): a person pastes the public notices, the zone's combined status is
worked out every morning and on every save, and permits whose authorised sections touch it are alerted when that
changes. No outbound calls: all three sources are pasted from a browser."""
import json

import frappe
from frappe.utils import escape_html, getdate, nowdate

from fleet_bridge import work_zones_core as core
from fleet_bridge.road_events import _field, _now, _now_str, _require_manager
from fleet_bridge.road_limits import PERMIT, _points, _resolve

ZONE = "Fleet Work Zone"
DAILY_HOUR = 5             # re-judge every zone once a day from 05:00 Taipei, before the first trucks leave
DAY_CACHE = "fleet_work_zone_day"
NOTICE_FIELDS = ("road", "direction", "km_start", "km_end", "start_date", "end_date", "daily_start", "daily_end")
TODAY_FIELDS = ("road", "direction", "km_start", "km_end", "today_start", "today_end")  # place: only filled when empty
SOURCES = {"award": "https://web.pcc.gov.tw/prkms/tender/common/basic/indexTenderBasic",
           "notice": "https://www.thb.gov.tw/NewsConstructionRoad.aspx?n=353", "today": "https://www.pbs.gov.tw/"}


SOURCE_FIELDS = [
    _field("source_section", "來源", "Section Break", collapsible=1),
    _field("source", "建立方式", "Select", options="人工\n警廣", default="人工", in_standard_filter=1, read_only=1),
    _field("pbs_uid", "警廣編號", "Data", search_index=1, read_only=1),
    _field("pbs_source", "通報單位", "Data", read_only=1),
    _field("pbs_last_seen", "警廣最後列出（台北）", "Datetime", read_only=1),
    _field("pbs_hash", "警廣內容指紋", "Data", hidden=1, read_only=1)]


def install():
    """Idempotent: the work-zone DocType (people write it; results are read-only; 警廣 rows are written by the import)."""
    if frappe.db.exists("DocType", ZONE):
        from fleet_bridge.road_events import _ensure_fields
        _ensure_fields(ZONE, SOURCE_FIELDS)
        frappe.db.commit()
        return
    ro = dict(read_only=1)
    frappe.get_doc(dict(doctype="DocType", name=ZONE, module="Fleet Bridge", custom=1, autoname="hash",
        track_changes=1, title_field="title", fields=[
            _field("title", "工程名稱", "Data", reqd=1, in_list_view=1),
            _field("active", "啟用", "Check", default="1"),
            _field("road", "道路", "Data", in_list_view=1, in_standard_filter=1,
                   description="例如 台61。空白時從下方貼上的公告文字帶入。"),
            _field("direction", "方向", "Data"),
            _field("km_start", "起點里程（公里）", "Float", precision="3", in_list_view=1),
            _field("km_end", "終點里程（公里）", "Float", precision="3"),
            _field("source_url", "公告網址", "Data", options="URL"),
            _field("award_section", "預告：決標公告", "Section Break", collapsible=1),
            _field("award_text", "決標公告文字", "Small Text",
                   description="貼政府電子採購網決標公告的工程名稱、案號、履約期間。只有這一段時狀態是「預告」。"),
            _field("case_no", "標案案號", "Data"),
            _field("notice_section", "確認：公路局施工路段查詢", "Section Break"),
            _field("notice_text", "施工路段公告文字", "Small Text",
                   description="貼公路局「施工路段查詢」的那一段，例如「台61線雙向214K至216K+400施工，自115年3月2日起至"
                               "115年12月11日止，每日8時至17時，維持一車道通行」。存檔時會帶入道路、里程、日期與時段。"),
            _field("start_date", "施工開始", "Date", in_list_view=1),
            _field("end_date", "施工結束", "Date", in_list_view=1),
            _field("daily_start", "每日開始（HH:MM）", "Data"),
            _field("daily_end", "每日結束（HH:MM）", "Data"),
            _field("notice_impact", "公告判定（曳引車）", "Data", **ro),
            _field("notice_reason", "公告判定說明", "Data", **ro),
            _field("notice_pending", "車道待確認", "Check", **ro),
            _field("today_section", "當日：警廣即時路況通報", "Section Break"),
            _field("today_text", "當日通報文字", "Small Text",
                   description="貼當天的警廣通報。只在「通報日期」當天有效，隔天自動回到依公告判定。"),
            _field("today_date", "通報日期", "Date", description="空白時存檔填今天。"),
            _field("today_start", "通報開始（HH:MM）", "Data"),
            _field("today_end", "通報結束（HH:MM）", "Data"),
            _field("today_impact", "通報判定（曳引車）", "Data", **ro),
            _field("today_reason", "通報判定說明", "Data", **ro),
            _field("today_pending", "通報車道待確認", "Check", **ro),
            _field("result_section", "目前狀態", "Section Break"),
            _field("status_stage", "階段", "Data", in_list_view=1, in_standard_filter=1, **ro),
            _field("status_label", "狀態", "Data", **ro),
            _field("status_impact", "曳引車判定（時段內）", "Data", in_list_view=1, **ro),
            _field("status_reason", "判定說明", "Small Text", **ro),
            _field("permit_count", "相關通行證", "Int", in_list_view=1, **ro),
            _field("permits_json", "相關通行證明細", "Code", options="JSON", **ro),
            _field("checked_at", "判定時間（台北）", "Datetime", **ro),
            _field("notes", "備註", "Small Text"),
            _field("notified_key", "已通知", "Data", hidden=1, **ro),
            _field("prev_today_json", "前一次通報", "Code", hidden=1, **ro),
            *SOURCE_FIELDS],
        permissions=[dict(role="System Manager", read=1, write=1, create=1, delete=1)])).insert()
    frappe.db.commit()


# ---------------------------------------------------------------- form

def _typed(doc, before, field):
    """True when a person changed this field in this save (so a pasted notice does not overwrite it)."""
    if before is None:
        return False
    return (before.get(field) or None) != (doc.get(field) or None)


def _zone_dict(doc):
    z = {k: doc.get(k) for k in ("award_text", "direction", "km_start", "km_end", "start_date", "end_date", "daily_start",
                                 "daily_end", "notice_impact", "notice_reason", "notice_pending", "today_date",
                                 "today_start", "today_end", "today_impact", "today_reason", "today_pending")}
    z["road_key"] = core.normalize_road(doc.get("road")) if doc.get("road") else ""
    if z["km_start"] in (0, None) and not doc.get("km_end"):
        z["km_start"] = z["km_end"] = None  # Float columns store an empty value as 0
    return z


def validate_zone(doc, method=None):
    """Read the pasted notices into the fields; times and km must make sense."""
    before = None if doc.is_new() else doc.get_doc_before_save()
    for prefix, fields in (("notice", NOTICE_FIELDS), ("today", TODAY_FIELDS)):
        text = doc.get(f"{prefix}_text")
        if not text:
            for k in (f"{prefix}_impact", f"{prefix}_reason"):
                doc.set(k, "")
            doc.set(f"{prefix}_pending", 0)
            continue
        changed = before is None or (before.get(f"{prefix}_text") or "") != text
        if not changed:
            continue
        if prefix == "today" and before is not None and before.get("today_text"):
            doc.prev_today_json = json.dumps({k: before.get(k) for k in ("today_start", "today_end", "today_impact")},
                                             ensure_ascii=False, default=str)
        if prefix == "today" and not _typed(doc, before, "today_date"):
            doc.today_date = nowdate()
        parsed = core.parse_notice(text)
        keep = {f for f in fields if _typed(doc, before, f)} | {f for f in fields if before is None and doc.get(f)}
        current = {f: doc.get(f) for f in fields}
        current["road_key"] = doc.get("road")
        merged = core.merge_notice(current, parsed, prefix, keep={"road_key" if f == "road" else f for f in keep})
        doc.road = merged["road_key"] or doc.road
        for f in fields:
            if f != "road":
                doc.set(f, merged.get(f))
        for k in ("impact", "reason", "pending"):
            doc.set(f"{prefix}_{k}", merged[f"{prefix}_{k}"])
    if doc.award_text and not doc.case_no:
        doc.case_no = core.parse_notice(doc.award_text)["case_no"]
        if not doc.road:
            doc.road = core.parse_road(doc.award_text)
        if doc.km_start in (None, 0) and not doc.km_end:
            low, high = core.parse_km_range(doc.award_text)
            if low is not None:
                doc.km_start, doc.km_end = low, high
    if doc.road:
        doc.road = core.normalize_road(doc.road)
    for f in ("daily_start", "daily_end", "today_start", "today_end"):
        if doc.get(f) and core._as_time(doc.get(f)) is None:
            frappe.throw(f"{doc.meta.get_label(f)} 要寫成 HH:MM，例如 08:00。")
    if doc.km_start and doc.km_end and doc.km_end < doc.km_start:
        doc.km_start, doc.km_end = doc.km_end, doc.km_start
    if doc.start_date and doc.end_date and getdate(doc.end_date) < getdate(doc.start_date):
        frappe.throw("施工結束不能早於施工開始。")
    if not (doc.award_text or doc.notice_text or doc.today_text or doc.start_date):
        frappe.throw("請至少貼一段公告（決標公告、施工路段查詢或警廣通報），或填施工起訖日期。")


def zone_on_update(doc, method=None):
    evaluate(doc.name)
    for field in ("status_stage", "status_label", "status_impact", "status_reason", "permit_count", "permits_json",
                  "checked_at", "notified_key"):
        doc.set(field, frappe.db.get_value(ZONE, doc.name, field))


def permit_changed(doc, method=None):
    """A permit was saved: its routes may now touch other zones."""
    evaluate_all()


# ---------------------------------------------------------------- judging

def _permits(cache):
    """Active, unexpired permits with their resolved sections."""
    if not frappe.db.exists("DocType", PERMIT):
        return []
    today = getdate(nowdate())
    points = _points()
    out = []
    for p in frappe.get_all(PERMIT, filters={"active": 1}, fields=["name", "permit_no", "plate", "routes", "valid_until"],
                            limit_page_length=0):
        if p.valid_until and getdate(p.valid_until) < today:
            continue
        lines, ranges, _report = _resolve(p.routes, points, cache)
        out.append((p, lines, ranges))
    return out


def evaluate(name, permits=None, now=None):
    """Work out one zone's status and the permits it touches; alert when that changed. Returns the alert key."""
    doc = frappe.get_doc(ZONE, name)
    now = now or _now().replace(tzinfo=None)
    zone = _zone_dict(doc)
    if not doc.active:
        frappe.db.set_value(ZONE, name, {"status_stage": "未啟用", "status_label": "未啟用", "status_impact": "",
                                         "status_reason": "", "permit_count": 0, "permits_json": "[]",
                                         "checked_at": _now_str()}, update_modified=False)
        return ""
    if permits is None:
        permits = frappe.flags.get("fleet_zone_permits")
    if permits is None:
        permits = _permits({})
    hits = []
    for p, lines, ranges in permits:
        note = core.zone_hits_permit(zone, lines, ranges)
        if note:
            hits.append({"name": p.name, "permit_no": p.permit_no, "plate": p.plate or "", "note": note})
    status = core.zone_status(zone, now)
    day = core.zone_status(zone, now, ignore_hours=True)
    key = core.alert_key(day, [h["permit_no"] for h in hits])
    values = {"status_stage": status["stage"], "status_label": status["label"], "status_impact": day["impact"],
              "status_reason": "；".join(x for x in (status["reason"], status["note"]) if x),
              "permit_count": len(hits), "permits_json": json.dumps(hits, ensure_ascii=False), "checked_at": _now_str()}
    if key and key != doc.notified_key:
        batch = frappe.flags.get("fleet_zone_alerts")
        if frappe.flags.get("fleet_zone_silent"):
            pass  # first 警廣 import: baseline, no alerts
        elif batch is not None:
            batch.append((doc.name, core.zone_place(zone) or doc.title, doc.title, day, hits))
        else:
            _alert(doc, zone, day, hits)
    values["notified_key"] = key  # '' when ended, harmless or off-route: the next real change alerts again
    frappe.db.set_value(ZONE, name, values, update_modified=False)
    return key


def _alert(doc, zone, status, hits):
    from fleet_bridge.notification_dispatch import recipients
    place = core.zone_place(zone) or doc.title
    head = "預告" if status["stage"] == "預告" else f"曳引車{status['impact']}"
    title = escape_html(f"長期施工 {place}：{head}，影響 {len(hits)} 張通行證")
    lines = [doc.title, status["label"]]
    if status["stage"] != "預告":
        lines.append(f"判定：{status['impact']}（{status['reason']}）")
    if status["stage"] == "今日確認" and doc.prev_today_json:
        try:
            lines += core.today_changes(json.loads(doc.prev_today_json),
                                        {k: doc.get(k) for k in ("today_start", "today_end", "today_impact")})
        except ValueError:
            pass
    lines += [h["permit_no"] + (f"（{h['plate']}）" if h["plate"] else "") + f"：{h['note']}" for h in hits[:8]]
    if len(hits) > 8:
        lines.append(f"另有 {len(hits) - 8} 張")
    body = "<br>".join(escape_html(x) for x in lines if x) + \
        "<br>公告是計畫，不等於現場實況；請依核定路線與現場判斷。"
    for user in recipients():
        frappe.get_doc({"doctype": "Notification Log", "type": "Alert", "for_user": user, "from_user": "Administrator",
                        "document_type": ZONE, "document_name": doc.name, "title": title,
                        "description": body}).insert(ignore_permissions=True)


def send_batch(batch, label):
    """One summary alert for the zones that changed in one import (instead of one alert per zone)."""
    if not batch:
        return
    from fleet_bridge.notification_dispatch import recipients
    permits = sorted({h["permit_no"] for *_rest, hits in batch for h in hits})
    title = escape_html(f"{label}：{len(batch)} 處施工影響 {len(permits)} 張通行證")
    lines = []
    for _name, place, title_text, status, hits in batch[:12]:
        head = "預告" if status["stage"] == "預告" else f"曳引車{status['impact']}"
        lines.append(f"{place}｜{head}｜{title_text}｜{'、'.join(h['permit_no'] for h in hits[:5])}"
                     + (f" 等 {len(hits)} 張" if len(hits) > 5 else ""))
    if len(batch) > 12:
        lines.append(f"另有 {len(batch) - 12} 處，請看道路情報 → 長期施工")
    body = "<br>".join(escape_html(x) for x in lines) + "<br>公告是計畫，不等於現場實況；請依核定路線與現場判斷。"
    for user in recipients():
        frappe.get_doc({"doctype": "Notification Log", "type": "Alert", "for_user": user, "from_user": "Administrator",
                        "document_type": ZONE, "document_name": batch[0][0], "title": title,
                        "description": body}).insert(ignore_permissions=True)


def evaluate_all():
    if not frappe.db.exists("DocType", ZONE):
        return 0
    permits = _permits({})
    now = _now().replace(tzinfo=None)
    names = frappe.get_all(ZONE, pluck="name", limit_page_length=0)
    frappe.flags.fleet_zone_alerts = []
    try:
        for name in names:
            evaluate(name, permits, now)
        send_batch(frappe.flags.fleet_zone_alerts, "長期施工重新判定")
    finally:
        frappe.flags.fleet_zone_alerts = None
    frappe.db.commit()
    return len(names)


def scheduler_tick():
    """Called every minute with the road sync; re-judges all zones once a day from 05:00 (dates move the stage).
    Running twice is harmless: alerts go out only when a zone's alert key changes."""
    if not frappe.db.exists("DocType", ZONE):
        return
    now = _now()
    day = now.strftime("%Y-%m-%d")
    if now.hour < DAILY_HOUR or frappe.cache().get_value(DAY_CACHE) == day:
        return
    frappe.cache().set_value(DAY_CACHE, day)
    evaluate_all()


# ---------------------------------------------------------------- dashboard API

@frappe.whitelist(methods=["GET"])
def work_zones_overview():
    """All zones with their status at this moment (the stored status is from the last judging)."""
    _require_manager()
    if not frappe.db.exists("DocType", ZONE):
        return {"installed": False}
    now = _now().replace(tzinfo=None)
    rows = frappe.get_all(ZONE, order_by="active desc, modified desc", limit_page_length=0, fields=[
        "name", "title", "active", "road", "direction", "km_start", "km_end", "start_date", "end_date", "daily_start",
        "daily_end", "award_text", "case_no", "notice_impact", "notice_reason", "notice_pending", "today_date",
        "today_start", "today_end", "today_impact", "today_reason", "today_pending", "permit_count", "permits_json",
        "checked_at", "source_url", "source", "pbs_source", "pbs_last_seen"])
    zones = []
    for r in rows:
        z = {**r, "road_key": r.road}
        if z["km_start"] in (0, None) and not z["km_end"]:
            z["km_start"] = z["km_end"] = None
        status = core.zone_status(z, now) if r.active else {"stage": "未啟用", "label": "未啟用", "impact": "",
                                                              "reason": "", "lane_pending": False, "note": ""}
        zones.append({"name": r.name, "title": r.title, "active": r.active, "place": core.zone_place(z),
                      "period": " – ".join(str(x) for x in (r.start_date, r.end_date) if x),
                      "hours": f"{r.daily_start}–{r.daily_end}" if r.daily_start and r.daily_end else "",
                      "case_no": r.case_no or "", "today": str(r.today_date) if r.today_date else "",
                      "status": status, "permits": json.loads(r.permits_json or "[]"),
                      "checked_at": str(r.checked_at)[:16] if r.checked_at else None, "source_url": r.source_url or "",
                      "source": r.source or "人工", "pbs_source": r.pbs_source or "",
                      "pbs_last_seen": str(r.pbs_last_seen)[:16] if r.pbs_last_seen else ""})
    order = {"今日確認": 0, "施工中": 1, "預告": 2, "已結束": 3, "未啟用": 4}
    zones.sort(key=lambda z: (order.get(z["status"]["stage"], 9), -len(z["permits"])))
    from fleet_bridge.pbs_events import feed_status
    return {"installed": True, "zones": zones, "sources": SOURCES, "now": now.strftime("%Y-%m-%d %H:%M"),
            "pbs": feed_status()}


@frappe.whitelist(methods=["POST"])
def recheck_zones():
    _require_manager()
    return {"checked": evaluate_all()}
