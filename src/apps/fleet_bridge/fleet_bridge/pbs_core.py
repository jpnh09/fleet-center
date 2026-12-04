"""警廣即時路況 (Police Broadcasting Service road reports, data.gov.tw 15221) without Frappe: checking a payload,
normalising rows, and picking the dated work notices that become long-term work zones.

Source: https://rtr.pbs.gov.tw/NMP103_PbsWS/resources/roadData/opendata (政府資料開放授權條款第1版). It answers only
Taiwanese addresses, so an office PC in Taiwan fetches it every hour and hands the JSON to the server; the server
never calls it. Each response holds the 1,000 most recently modified reports nationwide (freeway and city traffic
centres, the Highway Bureau maintenance offices, listeners). The Highway Bureau's notices carry the whole period
(「自115年3月2日起至115年12月11日止，每日8時至17時…」), which is what work_zones_core reads.
"""
import hashlib
import math
import re

try:
    from fleet_bridge import work_zones_core as wz
    from fleet_bridge.road_events_core import big_road_names, on_big_road, road_key
except ImportError:  # offline tests put the package directory itself on sys.path
    import work_zones_core as wz
    from road_events_core import big_road_names, on_big_road, road_key

KINDS = ("道路施工", "事故", "阻塞", "交通障礙", "交通管制", "號誌故障", "災變", "其他")
REGIONS = {"N": "北", "M": "中", "S": "南", "E": "東"}
ZONE_KINDS = ("道路施工", "交通管制")
MAX_ROWS = 5000
MIN_ROWS = 50            # the feed always holds hundreds; fewer means a broken or truncated download
MISSING_DAYS = 3         # an undated zone not listed for this long is switched off (absent ≠ ended for dated ones)
_FREEWAY = re.compile(r"國道\s*([0-9０-９一二三四五六七八九十]+)\s*號?(甲|乙)?")
_TAG = re.compile(r"<br\s*/?>", re.IGNORECASE)


def _str(value, limit=None):
    text = "" if value is None else str(value).strip()
    return text[:limit] if limit else text


def _float(value):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _road(area, comment):
    """'(西濱快速)-台61線' → '台61'; '中山高速公路-國道１號' → '國道1號'; city areas → ''."""
    for text in (area, comment):
        key = wz.parse_road(text)
        if key:
            return key
        match = _FREEWAY.search(wz._norm(text))
        if match:
            return road_key(f"國道{match.group(1)}號{match.group(2) or ''}")
    return ""


def normalize(item):
    """One feed item → a report dict, or None when it has no UID."""
    if not isinstance(item, dict):
        return None
    uid = _str(item.get("UID"), 40)
    if not uid:
        return None
    area, comment = _str(item.get("areaNm"), 140), _TAG.sub("\n", _str(item.get("comment"), 2000)).strip()
    day, clock = _str(item.get("happendate"), 10), _str(item.get("happentime"), 8)[:5]
    lat, lon = _float(item.get("y1")), _float(item.get("x1"))
    if lat is None or lon is None or not (21.0 <= lat <= 27.0 and 118.0 <= lon <= 123.0):
        lat = lon = None
    return {"uid": uid, "kind": _str(item.get("roadtype"), 20) or "其他", "source": _str(item.get("srcdetail"), 80),
            "region": _str(item.get("region"), 2), "area": area, "road_key": _road(area, comment),
            "street": _str(item.get("road"), 60),
            "direction": _str(item.get("direction"), 20), "comment": comment,
            "happened_at": f"{day} {clock}" if re.fullmatch(r"\d{4}-\d{2}-\d{2}", day) and re.fullmatch(r"\d{2}:\d{2}", clock)
            else (day if re.fullmatch(r"\d{4}-\d{2}-\d{2}", day) else ""),
            "modified_at": _str(item.get("modDttm"), 19), "lat": lat, "lon": lon}


def big_road(row, big=()):
    """Keep a report only on a freeway, provincial highway, expressway, county road, 「…大道」 or one of the owner's
    extra big city roads (owner, 2026-12-04: lanes and ordinary streets are not needed)."""
    return bool(row.get("road_key")) or on_big_road((row.get("area"), row.get("street"), row.get("comment")), big)


def parse_payload(obj):
    """Feed JSON → (reports, invalid_count). Raises ValueError for a payload that is not the 警廣 feed."""
    if not isinstance(obj, dict) or not isinstance(obj.get("result"), list):
        raise ValueError("不是警廣即時路況的格式（缺 result 清單）")
    items = obj["result"]
    if len(items) > MAX_ROWS:
        raise ValueError(f"筆數 {len(items)} 超過上限 {MAX_ROWS}")
    reports, invalid, seen = [], 0, set()
    for item in items:
        row = normalize(item)
        if row is None or row["uid"] in seen:
            invalid += 1
            continue
        seen.add(row["uid"])
        reports.append(row)
    if len(reports) < MIN_ROWS:
        raise ValueError(f"只讀到 {len(reports)} 筆，少於 {MIN_ROWS} 筆，可能下載不完整")
    return reports, invalid


def notice_text(row):
    """The text a work zone keeps: place line plus the notice itself."""
    head = " ".join(x for x in (row["area"], row["direction"]) if x)
    return f"{head}\n{row['comment']}" if head else row["comment"]


def zone_candidate(row):
    """Parsed notice for a dated work or control notice (it becomes a work zone), else None."""
    if row["kind"] not in ZONE_KINDS or not row["comment"]:
        return None
    parsed = wz.parse_notice(notice_text(row))
    if parsed["start_date"] is None and parsed["end_date"] is None:
        return None
    if not parsed["road_key"]:
        parsed["road_key"] = row["road_key"]
    return parsed


def zone_title(row):
    """Short title: the road (or area) and the first clause of the notice, without the leading 「雙向在…之間」."""
    text = re.sub(r"^\s*(?:[東西南北]向|南下|北上|雙向)?\s*在[\d.]+公里(?:到[\d.]+公里之間)?", "", row["comment"])
    first = re.split(r"[，。,\n]", text.strip(" .，"), maxsplit=1)[0].strip(" .")
    place = row["road_key"] or row["area"]
    if place and wz.parse_road(first) == place:
        place = ""  # the clause already starts with the road
    return f"{place} {first}"[:120].strip() or row["uid"]


def row_hash(row):
    return hashlib.sha256("\n".join((row["area"], row["direction"], row["comment"])).encode("utf-8")).hexdigest()[:24]


def same_place(zone, row):
    """True when an undated report today is on the stretch of a dated zone (same road, overlapping km)."""
    if not zone.get("road_key") or zone.get("road_key") != row.get("road_key"):
        return False
    low, high = wz.parse_km_range(row["comment"])
    zl, zh = zone.get("km_start"), zone.get("km_end") if zone.get("km_end") is not None else zone.get("km_start")
    if low is None or zl is None:
        return False
    return low <= zh + 0.5 and high >= zl - 0.5
