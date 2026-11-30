"""Provincial height / weight limit signs: CSV upload (owner downloads it from the Highway Bureau in a browser
every month), storage, dashboard data and a permit-route check. No outbound calls."""
import json
import os

import frappe
from frappe.utils import escape_html, get_datetime, getdate, now_datetime, nowdate

from fleet_bridge import limits_core as core
from fleet_bridge.road_events import SETTINGS, _ensure_fields, _field, _now_str, _require_manager

SIGN = "Fleet Road Limit Sign"
PERMIT = "Fleet Permit Route"
IMPORT = "Fleet Road Limit Import"
KMPOST = "Fleet Road Km Post"
KMPOST_KIND = "kmpost"
STALE_DAYS = 35            # monthly data: remind after about five weeks
MAX_UPLOAD = {"height": 5 * 1024 * 1024, "weight": 5 * 1024 * 1024, KMPOST_KIND: 60 * 1024 * 1024}
SIGN_FIELDS = ["kind", "sign_id", "road", "road_key", "county", "town", "village", "km", "lat", "lon", "limit_value",
               "limit_known", "limit_text", "direction", "position", "remark", "status", "survey_date", "side_facility"]
KMPOST_FIELDS = ["road", "road_key", "km", "county", "town", "village", "lat", "lon"]
IMPORT_KINDS = {"height": "限高標誌", "weight": "限重標誌", KMPOST_KIND: "里程牌"}
SOURCES = {"height": "https://data.gov.tw/dataset/146233", "weight": "https://data.gov.tw/dataset/169930",
           KMPOST_KIND: "https://data.gov.tw/dataset/7040"}


def install():
    """Idempotent: the sign table and the import log (read-only in the desk; written only by import_limits)."""
    read_only = [dict(role="System Manager", read=1)]
    if not frappe.db.exists("DocType", SIGN):
        frappe.get_doc(dict(doctype="DocType", name=SIGN, module="Fleet Bridge", custom=1, autoname="hash",
            track_changes=0, fields=[
                _field("kind", "類別", "Select", options="height\nweight", in_list_view=1, in_standard_filter=1),
                _field("road", "公路編號", "Data", in_list_view=1, in_standard_filter=1),
                _field("road_key", "道路比對鍵", "Data", search_index=1),
                _field("km", "里程（公里）", "Float", in_list_view=1),
                _field("limit_value", "限制值", "Float", in_list_view=1),
                _field("limit_known", "限制值可判讀", "Check"),
                _field("limit_text", "牌面內容", "Data"),
                _field("county", "縣市", "Data"),
                _field("town", "鄉鎮", "Data"),
                _field("lat", "緯度", "Float", precision="6"),
                _field("lon", "經度", "Float", precision="6"),
                _field("direction", "牌面方向", "Data"),
                _field("position", "設置位置", "Data"),
                _field("remark", "備註", "Data"),
                _field("side_facility", "可能是側向設施", "Check"),
                _field("status", "現況", "Data"),
                _field("survey_date", "調查日期", "Data"),
                _field("sign_id", "標誌編號", "Data"),
                _field("import_name", "匯入批次", "Data")],
            permissions=read_only)).insert()
    if not frappe.db.exists("DocType", IMPORT):
        frappe.get_doc(dict(doctype="DocType", name=IMPORT, module="Fleet Bridge", custom=1, autoname="hash",
            track_changes=0, fields=[
                _field("kind", "類別", "Select", options="height\nweight", in_list_view=1),
                _field("imported_at", "匯入時間（台北）", "Datetime", in_list_view=1),
                _field("imported_by", "匯入者", "Data", in_list_view=1),
                _field("file_name", "檔名", "Data"),
                _field("file_url", "檔案", "Data"),
                _field("record_count", "標誌數", "Int", in_list_view=1),
                _field("invalid_count", "無法讀取列數", "Int"),
                _field("unknown_count", "限制值不明", "Int"),
                _field("side_count", "可能是側向設施", "Int")],
            permissions=read_only)).insert()
    if not frappe.db.exists("DocType", PERMIT):
        frappe.get_doc(dict(doctype="DocType", name=PERMIT, module="Fleet Bridge", custom=1, autoname="field:permit_no",
            track_changes=1, fields=[
                _field("permit_no", "通行證號", "Data", reqd=1, unique=1, in_list_view=1),
                _field("plate", "車號", "Data", in_list_view=1, in_standard_filter=1),
                _field("trailer", "板台", "Data"),
                _field("valid_until", "有效期限", "Date", in_list_view=1),
                _field("active", "啟用自動檢查", "Check", default="1"),
                _field("routes", "核定路線", "Small Text", reqd=1,
                       description="逗號分隔，或每行一條；可直接貼「台1｜區段」。只比對省道限高、限重標誌。"),
                _field("loaded_height_m", "裝載後高度（公尺）", "Float", precision="2"),
                _field("gross_weight_t", "總重或總聯結重量（公噸）", "Float", precision="2"),
                _field("margin_m", "安全裕度（公尺）", "Float", precision="2", default="0.1"),
                _field("notes", "備註", "Small Text"),
                _field("result_section", "自動檢查結果", "Section Break"),
                _field("checked_at", "檢查時間（台北）", "Datetime", read_only=1, in_list_view=1),
                _field("red_count", "過不去", "Int", read_only=1, in_list_view=1),
                _field("yellow_count", "請確認", "Int", read_only=1),
                _field("result_json", "檢查明細", "Code", options="JSON", read_only=1),
                _field("result_fingerprint", "結果指紋", "Data", hidden=1, read_only=1),
                _field("notified_fingerprint", "已通知指紋", "Data", hidden=1, read_only=1)],
            permissions=[dict(role="System Manager", read=1, write=1, create=1, delete=1)])).insert()
    if not frappe.db.exists("DocType", KMPOST):
        frappe.get_doc(dict(doctype="DocType", name=KMPOST, module="Fleet Bridge", custom=1, autoname="hash",
            track_changes=0, fields=[
                _field("road", "公路編號", "Data", in_list_view=1, in_standard_filter=1),
                _field("road_key", "道路比對鍵", "Data", search_index=1),
                _field("km", "里程（公里）", "Float", precision="3", in_list_view=1),
                _field("county", "縣市", "Data", in_list_view=1),
                _field("town", "鄉鎮", "Data", in_list_view=1),
                _field("village", "村里", "Data"),
                _field("lat", "緯度", "Float", precision="6"),
                _field("lon", "經度", "Float", precision="6"),
                _field("import_name", "匯入批次", "Data")],
            permissions=read_only)).insert()
    _ensure_fields(SIGN, [_field("village", "村里", "Data")])
    _set_options(IMPORT, "kind", "\n".join(IMPORT_KINDS))
    _ensure_fields(PERMIT, [
        _field("outside_count", "核定區段外（不計）", "Int", read_only=1,
               description="在核定路線的道路上、但不在核定區段內的標誌數；不列入過不去與請確認。"),
        _field("sections_json", "區段換算", "Code", options="JSON", read_only=1),
        _field("notified_keys", "已通知項目", "Long Text", hidden=1, read_only=1)])
    _relabel_permit_routes()
    frappe.db.commit()


def _set_options(doctype, fieldname, options):
    doc = frappe.get_doc("DocType", doctype)
    for field in doc.fields:
        if field.fieldname == fieldname and field.options != options:
            field.options = options
            doc.save()
            return


def _relabel_permit_routes():
    description = ("每行一條：「台19｜溪湖－竹塘、自強大橋－朴子－台南」（區段用、分開，地名用－連接；也可寫里程，如 "
                   "台17｜100K－150K）。可以直接貼通行證「限定運送路線」的文字，存檔時會自動整理。只寫「台1」＝整條路。"
                   "區段的地名換不到里程時，那條路整條檢查。")
    name = frappe.db.get_value("DocField", {"parent": PERMIT, "fieldname": "routes"}, "name")
    if name and frappe.db.get_value("DocField", name, "description") != description:
        frappe.db.set_value("DocField", name, "description", description)
        frappe.clear_cache(doctype=PERMIT)


def _file_bytes(file_url, limit):
    """Bytes of an uploaded private/public File, looked up by its URL (never an arbitrary path)."""
    name = frappe.db.get_value("File", {"file_url": file_url}, "name")
    if not name:
        frappe.throw("找不到上傳的檔案，請重新上傳。")
    path = frappe.get_doc("File", name).get_full_path()
    if not os.path.isfile(path) or os.path.getsize(path) > limit:
        frappe.throw(f"檔案不存在或超過 {limit // (1024 * 1024)} MB。")
    with open(path, "rb") as handle:
        return handle.read(), os.path.basename(path)


@frappe.whitelist(methods=["POST"])
def import_limits(kind, file_url):
    """Replace all stored signs of one kind with an uploaded Highway Bureau CSV, in one transaction.
    A file that looks wrong (missing columns, too few rows, too many bad rows) is rejected and nothing changes."""
    _require_manager()
    if kind not in IMPORT_KINDS:
        frappe.throw("類別只能是限高、限重或里程牌。")
    raw, file_name = _file_bytes(file_url, MAX_UPLOAD[kind])
    if kind == KMPOST_KIND:
        return _import_km_posts(raw, file_name, file_url)
    records, invalid, columns = core.parse_limit_signs(raw, kind)
    error = core.validate_import(records, invalid, columns, kind)
    if error:
        frappe.throw(error)
    log = frappe.get_doc(dict(doctype=IMPORT, kind=kind, imported_at=_now_str(), imported_by=frappe.session.user,
                              file_name=file_name, file_url=file_url, record_count=len(records), invalid_count=invalid,
                              unknown_count=sum(r["limit_value"] is None for r in records),
                              side_count=sum(r["side_facility"] for r in records))).insert(ignore_permissions=True)
    frappe.db.delete(SIGN, {"kind": kind})
    now, user = now_datetime(), frappe.session.user
    columns_db = ["name", "creation", "modified", "owner", "modified_by", "import_name", *SIGN_FIELDS]
    values = []
    for r in records:
        row = {**r, "limit_known": 1 if r["limit_value"] is not None else 0, "side_facility": 1 if r["side_facility"] else 0}
        # NOT NULL numeric columns: unknown values are stored as 0 with limit_known / coordinates checked on read
        row.update({k: row[k] if row[k] is not None else 0 for k in ("km", "lat", "lon", "limit_value")})
        values.append([frappe.generate_hash(length=12), now, now, user, user, log.name, *[row[f] for f in SIGN_FIELDS]])
    frappe.db.bulk_insert(SIGN, columns_db, values)
    frappe.db.commit()
    checked, failing = check_all_permits()
    return {"kind": kind, "records": len(records), "invalid": invalid, "unknown": log.unknown_count,
            "side": log.side_count, "permits_checked": checked, "permits_failing": failing}


def _import_km_posts(raw, file_name, file_url):
    """Replace all km posts (used only to turn permit section names into mileage), then re-check the permits."""
    points, invalid, columns, missing = core.parse_km_posts(raw)
    error = core.validate_km_posts(points, invalid, columns, missing)
    if error:
        frappe.throw(error)
    log = frappe.get_doc(dict(doctype=IMPORT, kind=KMPOST_KIND, imported_at=_now_str(), imported_by=frappe.session.user,
                              file_name=file_name, file_url=file_url, record_count=len(points), invalid_count=invalid,
                              unknown_count=sum(p["lat"] is None for p in points), side_count=0)).insert(ignore_permissions=True)
    frappe.db.delete(KMPOST)
    now, user = now_datetime(), frappe.session.user
    columns_db = ["name", "creation", "modified", "owner", "modified_by", "import_name", *KMPOST_FIELDS]
    values = [[frappe.generate_hash(length=12), now, now, user, user, log.name,
               *[(p[f] if p[f] is not None else 0) for f in KMPOST_FIELDS]] for p in points]
    for start in range(0, len(values), 5000):
        frappe.db.bulk_insert(KMPOST, columns_db, values[start:start + 5000])
    frappe.db.commit()
    checked, failing = check_all_permits()
    return {"kind": KMPOST_KIND, "records": len(points), "invalid": invalid, "unknown": log.unknown_count, "side": 0,
            "roads": len({p["road_key"] for p in points}), "permits_checked": checked, "permits_failing": failing}


def _points(keys=None):
    """Places along roads (km posts, plus the signs' own town and village) for turning section names into mileage.
    Points stored without mileage (0) or coordinates are not used for that."""
    filters = {"road_key": ["in", sorted(keys)]} if keys else {}
    fields = ["road_key", "km", "county", "town", "lat", "lon"]
    rows = []
    for doctype, extra in ((KMPOST, ["village"]), (SIGN, ["village"])):
        if frappe.db.exists("DocType", doctype):
            rows += frappe.get_all(doctype, filters=filters, fields=fields + extra, limit_page_length=0)
    out = []
    for r in rows:
        if not r.km:
            continue
        if not (r.lat and r.lon):
            r["lat"] = r["lon"] = None
        out.append(r)
    return out


def _resolve(routes, points=None, cache=None):
    """(lines, ranges, report) for a route text; cached per text during a bulk re-check."""
    if cache is not None and routes in cache:
        return cache[routes]
    lines = core.parse_route_lines(routes)
    points = _points(core.roads_needed(lines)) if points is None else points
    ranges, report = core.resolve_sections(lines, core.place_index(points))
    result = (lines, ranges, report)
    if cache is not None:
        cache[routes] = result
    return result


def _signs():
    rows = frappe.get_all(SIGN, fields=SIGN_FIELDS, limit_page_length=0)
    for r in rows:
        r["limit_value"] = r.limit_value if r.limit_known else None
        r["side_facility"] = bool(r.side_facility)
        if not (r.lat and r.lon):
            r["lat"] = r["lon"] = None
    return rows


@frappe.whitelist(methods=["GET"])
def limits_overview(with_signs=0):
    """Last import per kind (and staleness); the signs themselves only when the map asks for them."""
    _require_manager()
    if not frappe.db.exists("DocType", SIGN):
        return {"installed": False}
    now = now_datetime()
    latest = {}
    for kind in IMPORT_KINDS:
        rows = frappe.get_all(IMPORT, filters={"kind": kind}, order_by="imported_at desc", limit=1,
                              fields=["imported_at", "file_name", "record_count", "unknown_count", "side_count", "imported_by"])
        if rows:
            row = rows[0]
            age = (now - get_datetime(row.imported_at)).days
            latest[kind] = {**row, "imported_at": str(row.imported_at)[:16], "age_days": age, "stale": age > STALE_DAYS}
        else:
            latest[kind] = None
    out = {"installed": True, "latest": latest, "stale_days": STALE_DAYS, "sources": SOURCES}
    if frappe.db.exists("DocType", PERMIT):
        today = getdate(nowdate())
        out["permits"] = []
        for p in frappe.get_all(PERMIT, order_by="active desc, red_count desc, permit_no", limit_page_length=0,
                                fields=["name", "permit_no", "plate", "trailer", "valid_until", "active", "routes",
                                        "loaded_height_m", "gross_weight_t", "checked_at", "red_count", "yellow_count",
                                        "outside_count", "sections_json"]):
            sections = json.loads(p.pop("sections_json") or "[]")
            out["permits"].append(dict(p, expired=bool(p.valid_until and getdate(p.valid_until) < today),
                                       valid_until=str(p.valid_until) if p.valid_until else None,
                                       checked_at=str(p.checked_at)[:16] if p.checked_at else None,
                                       whole_roads=sorted({r["road"] for r in sections if r["status"] != "placed"}),
                                       placed=sum(r["status"] == "placed" for r in sections), sections=len(sections)))
    if str(with_signs) in ("1", "true", "True"):
        out["signs"] = _signs()
    return out


@frappe.whitelist(methods=["GET"])
def route_check(height=None, weight=None, margin=0.1, routes=""):
    """Signs on the given routes (default: B1 routes from 道路情報設定) that a load of this height/weight does not clear."""
    _require_manager()
    def number(value, low, high, label):
        if value in (None, ""):
            return None
        try:
            value = float(value)
        except (TypeError, ValueError):
            frappe.throw(f"{label}要是數字。")
        if not low <= value <= high:
            frappe.throw(f"{label}要在 {low}～{high} 之間。")
        return value
    height = number(height, 0.5, 10, "車高（公尺）")
    weight = number(weight, 1, 300, "總重（公噸）")
    margin = number(margin, 0, 1, "安全裕度（公尺）") or 0.0
    if height is None and weight is None:
        frappe.throw("請輸入裝載後車高或總重。")
    text = (routes or "").strip() or (frappe.db.get_single_value(SETTINGS, "b1_routes") or "")
    if core.looks_like_permit_text(text):
        text = core.routes_from_permit_text(text) or text
    lines, ranges, report = _resolve(text)
    if not lines:
        frappe.throw("沒有可比對的路線。")
    every = core.route_conflicts(_signs(), set(lines), height, weight, margin)
    found = [c for c in every if core.in_sections(c, ranges)]
    return {"routes": sorted(lines), "conflicts": found, "red": sum(c["level"] == "red" for c in found),
            "yellow": sum(c["level"] == "yellow" for c in found), "outside": len(every) - len(found),
            "sections": report, "used_b1": not (routes or "").strip()}


# ---------------------------------------------------------------- permits

def validate_permit(doc, method=None):
    """Permit form: routes must name at least one road; height/weight in sensible ranges; at least one of them.
    Text pasted from a permit's route box is rewritten as 「台X｜區段」 lines."""
    if core.looks_like_permit_text(doc.routes):
        doc.routes = core.routes_from_permit_text(doc.routes) or doc.routes
    if not core.parse_routes(doc.routes):
        frappe.throw("核定路線至少要有一條（例如 台1, 台17）。")
    for field, low, high, label in (("loaded_height_m", 0.5, 10, "裝載後高度"), ("gross_weight_t", 1, 300, "總重"),
                                    ("margin_m", 0, 1, "安全裕度")):
        value = doc.get(field)
        if value not in (None, "", 0) and not low <= float(value) <= high:
            frappe.throw(f"{label}要在 {low}～{high} 之間。")
    if not doc.get("loaded_height_m") and not doc.get("gross_weight_t"):
        frappe.throw("請填裝載後高度或總重（至少一項）。")
    doc.permit_no = (doc.permit_no or "").strip()


def permit_on_update(doc, method=None):
    check_permit(doc.name)
    # the saved form shows the fresh result without a reload
    for field in ("checked_at", "red_count", "yellow_count", "outside_count", "result_json", "sections_json",
                  "result_fingerprint", "notified_fingerprint", "notified_keys"):
        doc.set(field, frappe.db.get_value(PERMIT, doc.name, field))


def check_permit(name, signs=None, points=None, cache=None):
    """Re-check one permit and store the result. Only signs inside the permit's authorised sections count (a road
    whose sections cannot all be placed is checked whole). Alerts for red problems that were not there at the last
    check. Returns the red count. Inactive or expired permits are stored as not checked."""
    p = frappe.db.get_value(PERMIT, name, ["permit_no", "plate", "routes", "loaded_height_m", "gross_weight_t", "margin_m",
                                          "active", "valid_until", "notified_fingerprint", "notified_keys"], as_dict=True)
    if not p:
        return 0
    expired = bool(p.valid_until and getdate(p.valid_until) < getdate(nowdate()))
    if not p.active or expired:
        frappe.db.set_value(PERMIT, name, {"checked_at": None, "red_count": 0, "yellow_count": 0, "outside_count": 0,
                                           "result_json": "[]", "result_fingerprint": ""}, update_modified=False)
        return 0
    signs = _signs() if signs is None else signs
    lines, ranges, report = _resolve(p.routes, points, cache)
    every = core.route_conflicts(signs, set(lines), p.loaded_height_m or None, p.gross_weight_t or None, p.margin_m or 0)
    found = [c for c in every if core.in_sections(c, ranges)]
    keep = ("level", "kind", "road", "road_key", "km", "county", "town", "direction", "position", "remark", "limit_value",
            "reason", "lat", "lon", "sign_id")
    red = sum(c["level"] == "red" for c in found)
    fingerprint = core.conflict_fingerprint(found)
    values = {"checked_at": _now_str(), "red_count": red, "yellow_count": len(found) - red,
              "outside_count": len(every) - len(found),
              "result_json": json.dumps([{k: c.get(k) for k in keep} for c in found], ensure_ascii=False),
              "sections_json": json.dumps(report, ensure_ascii=False), "result_fingerprint": fingerprint}
    if signs:  # with no sign data nothing is known; keep the last notified set
        new = core.new_conflicts(found, _notified_keys(p, every))
        if new:
            _alert_permit(name, p, new, red)
        values.update(notified_keys=json.dumps(core.conflict_keys(found), ensure_ascii=False),
                      notified_fingerprint=fingerprint)
    frappe.db.set_value(PERMIT, name, values, update_modified=False)
    return red


def _notified_keys(p, every):
    """Red items already alerted. Permits checked before section matching kept only a fingerprint of the
    whole-route result; if it still matches, everything in that result counts as already alerted."""
    if p.notified_keys:
        return json.loads(p.notified_keys)
    if p.notified_fingerprint and p.notified_fingerprint == core.conflict_fingerprint(every):
        return core.conflict_keys(every)
    return []


def _alert_permit(name, p, new, red):
    from fleet_bridge.notification_dispatch import recipients
    total = f"（共 {red} 處）" if red > len(new) else ""
    title = escape_html(f"通行證 {p.permit_no}{f'（{p.plate}）' if p.plate else ''}：新增 {len(new)} 處限高／限重過不去{total}")
    body = "<br>".join(escape_html(line) for line in core.alert_lines(new)) + \
        "<br>依公路局標誌清單比對核定區段，請依核定路線與現場確認。"
    for user in recipients():
        frappe.get_doc({"doctype": "Notification Log", "type": "Alert", "for_user": user, "from_user": "Administrator",
                        "document_type": PERMIT, "document_name": name, "title": title,
                        "description": body}).insert(ignore_permissions=True)


def check_all_permits():
    """Re-check every permit against the stored signs (after an import). Returns (checked, permits with red)."""
    if not frappe.db.exists("DocType", PERMIT):
        return 0, 0
    signs, points, cache = _signs(), _points(), {}
    names = frappe.get_all(PERMIT, pluck="name", limit_page_length=0)
    failing = sum(1 for name in names if check_permit(name, signs, points, cache))
    frappe.db.commit()
    return len(names), failing


@frappe.whitelist(methods=["POST"])
def recheck_permits():
    _require_manager()
    checked, failing = check_all_permits()
    return {"checked": checked, "failing": failing}


@frappe.whitelist(methods=["GET"])
def permit_result(name):
    """The stored result of one permit, in the same shape as route_check."""
    _require_manager()
    p = frappe.db.get_value(PERMIT, name, ["permit_no", "plate", "routes", "checked_at", "red_count", "yellow_count",
                                          "outside_count", "result_json", "sections_json"], as_dict=True)
    if not p:
        frappe.throw("找不到這張通行證。")
    return {"permit_no": p.permit_no, "plate": p.plate, "checked_at": str(p.checked_at)[:16] if p.checked_at else None,
            "routes": sorted(core.parse_routes(p.routes)), "used_b1": False, "red": p.red_count or 0,
            "yellow": p.yellow_count or 0, "outside": p.outside_count or 0,
            "sections": json.loads(p.sections_json or "[]"), "conflicts": json.loads(p.result_json or "[]")}
