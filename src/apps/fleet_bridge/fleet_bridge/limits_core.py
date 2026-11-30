"""Provincial height / weight limit signs (Highway Bureau open data) and permit-route checks. No Frappe here.

Source CSVs (政府資料開放授權條款第1版, monthly): 省道車輛高度限制圖資 (data.gov.tw 146233) and 省道車輛重量限制標誌
(data.gov.tw 169930). The Highway Bureau download host answers programs with a bot-check page, so the owner downloads
the files in a browser and uploads them; nothing here fetches anything.

First draft by Gemini (parsers, limit-value rules); reviewed against the real 2026-11 files (1,494 height signs,
72 weight signs, Big5) and adapted: shared road_key/parse_km, sign position/remark/town, side-facility flag,
import validation and route parsing.
"""
import codecs
import csv
import io
import math
import re

try:
    from fleet_bridge.road_events_core import parse_km, road_key
except ImportError:  # offline tests put the package directory itself on sys.path
    from road_events_core import parse_km, road_key

LON_MIN, LON_MAX, LAT_MIN, LAT_MAX = 118.0, 123.0, 21.0, 27.0
_EPS = 1e-9
_FULLWIDTH = str.maketrans("０１２３４５６７８９．＋－ＫＭＴｍｔ　", "0123456789.+-KMTmt ")
REQUIRED_COLUMNS = ("公路編號", "牌面內容", "坐標-E-WGS84", "坐標-N-WGS84")
# Remarks that point to a structure beside the main carriageway (motorcycle underpass, culvert, side road, U-turn,
# level crossing...). Such signs are still listed, but as 「可能是側向設施」 instead of a red main-line conflict.
SIDE_KEYWORDS = ("機車道", "涵洞", "側向", "迴車", "連通", "人行", "平交道", "便道", "側車道")
MIN_ROWS = {"height": 200, "weight": 20}
KIND_LABELS = {"height": "限高", "weight": "限重"}


def _str(value):
    return "" if value is None else str(value).strip()


def _decode(raw):
    if raw.startswith(codecs.BOM_UTF8):
        return raw.decode("utf-8-sig")
    for encoding in ("utf-8", "cp950", "big5"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    return raw.decode("cp950", errors="replace")


def parse_limit_value(text, kind):
    """Number from 牌面內容 (height in m, weight in t). None when missing, zero, absurd or ambiguous
    (two different numbers on one sign) — the caller reports those as 「限制值不明」, never as passable."""
    cleaned = _str(text).translate(_FULLWIDTH)
    if not cleaned:
        return None
    if kind == "height":
        tagged = re.findall(r"(\d+(?:\.\d+)?)\s*(?:公尺|米|m(?![A-Za-z0-9]))", cleaned, re.IGNORECASE) \
            or re.findall(r"限高\s*(\d+(?:\.\d+)?)", cleaned)
        ceiling = 20.0
    else:
        tagged = re.findall(r"(\d+(?:\.\d+)?)\s*(?:公噸|噸|t(?![A-Za-z0-9]))", cleaned, re.IGNORECASE) \
            or re.findall(r"(?:限重|總重)\s*(\d+(?:\.\d+)?)", cleaned)
        ceiling = 200.0
    tokens = tagged or re.findall(r"(?<![A-Za-z0-9.])\d+(?:\.\d+)?(?![A-Za-z0-9.])", cleaned)
    values = {round(float(t), 3) for t in tokens if math.isfinite(float(t)) and 0.0 < float(t) <= ceiling}
    return values.pop() if len(values) == 1 else None


def _coords(lon_text, lat_text):
    try:
        lon, lat = float(_str(lon_text).translate(_FULLWIDTH)), float(_str(lat_text).translate(_FULLWIDTH))
    except ValueError:
        return None, None
    if not (math.isfinite(lon) and math.isfinite(lat) and LON_MIN <= lon <= LON_MAX and LAT_MIN <= lat <= LAT_MAX):
        return None, None
    return round(lat, 6), round(lon, 6)


def is_side_facility(remark):
    return any(word in _str(remark) for word in SIDE_KEYWORDS)


def parse_limit_signs(raw, kind):
    """CSV bytes → (records, invalid_count, columns). kind is 'height' or 'weight'. A bad row is counted, never fatal."""
    if kind not in KIND_LABELS:
        raise ValueError(f"unknown kind {kind}")
    if not isinstance(raw, (bytes, bytearray)) or not bytes(raw).strip():
        return [], 0, []
    reader = csv.DictReader(io.StringIO(_decode(bytes(raw)), newline=""))
    if not reader.fieldnames:
        return [], 0, []
    reader.fieldnames = [_str(h).lstrip("﻿") for h in reader.fieldnames]
    records, invalid = [], 0
    for row in reader:
        if None in row:  # more cells than columns
            invalid += 1
            continue
        row = {_str(k): _str(v) for k, v in row.items()}
        road = row.get("公路編號", "")
        if not road:
            invalid += 1
            continue
        lat, lon = _coords(row.get("坐標-E-WGS84"), row.get("坐標-N-WGS84"))
        value = parse_limit_value(row.get("牌面內容"), kind)
        remark = row.get("備註", "")
        records.append({
            "kind": kind, "sign_id": row.get("編號", ""), "road": road, "road_key": road_key(road.translate(_FULLWIDTH)),
            "county": row.get("隸屬縣市", ""), "town": row.get("隸屬鄉鎮", ""), "village": row.get("隸屬村里", ""),
            "km": parse_km(row.get("起點樁號", "").translate(_FULLWIDTH)), "lat": lat, "lon": lon,
            "limit_value": value, "limit_text": row.get("牌面內容", ""), "direction": row.get("牌面方向", ""),
            "position": row.get("設置位置", ""), "remark": remark, "status": row.get("現況", ""),
            "survey_date": row.get("調查日期", ""), "side_facility": is_side_facility(remark)})
    return records, invalid, list(reader.fieldnames)


def validate_import(records, invalid, columns, kind):
    """Error text for a file that should not replace the stored signs, else None."""
    missing = [c for c in REQUIRED_COLUMNS if c not in columns]
    if missing:
        return f"檔案缺少欄位：{'、'.join(missing)}（請確認下載的是公路局「省道車輛{'高度' if kind == 'height' else '重量'}限制」CSV）"
    if len(records) < MIN_ROWS[kind]:
        return f"只讀到 {len(records)} 筆，少於 {MIN_ROWS[kind]} 筆，可能下載不完整或選錯檔案。"
    if invalid > 0.05 * (len(records) + invalid):
        return f"{invalid} 列無法讀取（超過 5%），未匯入。"
    if sum(r["lat"] is None for r in records) > 0.1 * len(records):
        return "超過一成的標誌沒有有效座標，未匯入。"
    return None


def parse_routes(text):
    """'台1, 台17' or lines '台1｜區段' → set of road keys."""
    return set(parse_route_lines(text))


def route_conflicts(signs, routes, height_m=None, weight_t=None, margin_m=0.0):
    """Signs on `routes` (road keys) that the load does not clear, or whose limit is unknown.
    Each result has `reason` and `level`: 'red' (main line), 'yellow' (side facility or unknown limit)."""
    out = []
    need_h = None if height_m is None else float(height_m) + float(margin_m or 0)
    for sign in signs or ():
        if sign.get("road_key") not in routes:
            continue
        kind, value = sign.get("kind"), sign.get("limit_value")
        if kind == "height" and need_h is not None:
            if value is None:
                reason = "限高值不明"
            elif value + _EPS < need_h:
                reason = f"限高 {value:g} m，車高 {float(height_m):g} m" + (f"（含裕度 {float(margin_m):g} m）" if margin_m else "")
            else:
                continue
        elif kind == "weight" and weight_t is not None:
            if value is None:
                reason = "限重值不明"
            elif value + _EPS < float(weight_t):
                reason = f"限重 {value:g} t，車重 {float(weight_t):g} t"
            else:
                continue
        else:
            continue
        side = bool(sign.get("side_facility"))
        out.append({**sign, "reason": reason + ("；備註看起來是側向設施" if side else ""),
                    "level": "yellow" if side or value is None else "red"})
    out.sort(key=lambda s: (s["level"] != "red", s.get("road_key") or "", s.get("km") if s.get("km") is not None else 1e9))
    return out


def conflict_keys(conflicts):
    """Sorted keys of the red (main-line) conflicts, one per sign row (duplicates kept: the fingerprint stored
    before 2026-11-27 was made from exactly this list)."""
    return sorted(f"{c.get('kind')}|{c.get('road_key')}|{c.get('km')}|{c.get('sign_id')}|{c.get('limit_value')}"
                  for c in conflicts or () if c.get("level") == "red")


def conflict_fingerprint(conflicts):
    """Stable text for the set of red (main-line) conflicts; '' when there are none."""
    import hashlib
    keys = conflict_keys(conflicts)
    return hashlib.sha256("\n".join(keys).encode("utf-8")).hexdigest()[:32] if keys else ""


def new_conflicts(conflicts, notified_keys):
    """Red conflicts that were not in the last notified set — a permit is alerted only for these."""
    seen = set(notified_keys or ())
    return [c for c in conflicts or () if c.get("level") == "red" and conflict_keys([c])[0] not in seen]


def alert_lines(conflicts, limit=5):
    """Short lines for an alert: the first red conflicts by road and mileage."""
    red = [c for c in conflicts or () if c.get("level") == "red"]
    lines = [f"{c.get('road')} {c.get('km'):g}K {c.get('county', '')}{c.get('town', '')}：{c.get('reason')}"
             if c.get("km") is not None else f"{c.get('road')} {c.get('county', '')}：{c.get('reason')}" for c in red[:limit]]
    if len(red) > limit:
        lines.append(f"另有 {len(red) - limit} 處")
    return lines


# ---------------------------------------------------------------- authorised sections (核定區段)
# A permit authorises sections of a road, e.g. 「台19｜溪湖－竹塘、自強大橋－朴子－台南」. Signs outside every authorised
# section of their road are not on the permitted route. Section ends are place names; they are turned into mileage
# with points that carry road, km, county, town and village (the Highway Bureau km posts, plus the signs themselves).
# Rules (owner, 2026-11-27): when an end cannot be placed, or an intermediate place falls outside the section, the
# whole road is checked; ranges are widened by PAD_KM; a sign without mileage is always kept. So the result never
# lists fewer signs than the permitted route could meet — only signs on roads or stretches the permit does not cover
# are left out, and their number is shown.

PAD_KM = 1.0
JUNCTION_KM = 0.6          # km posts of two roads this close (straight line) are taken as their junction
JUNCTION_SPREAD_KM = 3.0   # junction posts spread over more than this: the roads meet twice or run side by side
VILLAGE_SPREAD_KM = 20.0   # one village name spread this far along a road: ambiguous
_SUFFIX = "甲乙丙丁戊己庚辛"
_ROAD = rf"台\d+[{_SUFFIX}]?"
_SPLIT_PLACES = re.compile(r"[－—─~～\-]+")
_NOTE = re.compile(r"[（(][^（）()]*[）)]")
_CN = "一二三四五六七八九"


def _norm(text):
    return re.sub(r"\s+", "", _str(text).translate(_FULLWIDTH)).replace("臺", "台")


def _km_point(token):
    """'95K', '95.3', '95K+300' → km; None for a place name."""
    text = _norm(token).upper()
    return parse_km(text) if re.fullmatch(r"\d+(?:\.\d+)?K?(?:\+\d+(?:\.\d+)?)?", text) else None


def _place(token):
    return _NOTE.sub("", _norm(token)).strip("。．.，,；;")


def parse_route_lines(text):
    """Route text → {road_key: {"road": name, "whole": bool, "sections": [[place, ...], ...]}}.
    '台1, 台17' names whole roads; '台19｜溪湖－竹塘、自強大橋－朴子－台南' names sections (、 between sections,
    － between places; a place may be a mileage like 95K). Several roads before one ｜ are taken whole."""
    out = {}
    for line in _str(text).replace("|", "｜").splitlines():
        head, _, tail = line.partition("｜")
        roads = [r.strip() for r in re.split(r"[,，、]+", head) if r.strip()]
        sections = []
        if tail.strip() and len(roads) == 1:
            for part in _NOTE.sub("", tail).split("、"):
                places = [_place(t) for t in _SPLIT_PLACES.split(part)]
                if any(places):
                    sections.append([t for t in places if t])
        for road in roads:
            key = road_key(road.translate(_FULLWIDTH))
            entry = out.setdefault(key, {"road": key, "whole": False, "sections": []})
            if sections:
                entry["sections"].extend(sections)
            else:
                entry["whole"] = True
    return out


def _cn_numeral(n):
    tens, ones = divmod(n, 10)
    return ("" if tens == 0 else ("十" if tens == 1 else _CN[tens - 1] + "十")) + ("" if ones == 0 else _CN[ones - 1])


def _permit_items(text):
    """Numbered items of a permit's route box (一、二、…), wrapped lines joined. A line starts a new item only when
    it begins with the next expected numeral, so place names such as 二城 or 七股 at a line start are kept."""
    items, number = [], 1
    for raw in _str(text).split("以下空白")[0].splitlines():
        line = raw.strip().replace("　", " ")
        if not line:
            continue
        marker = _cn_numeral(number)
        if line.startswith(marker):
            items.append(line[len(marker):].strip())
            number += 1
        elif items:
            items[-1] += line
        else:
            items.append(line)
    return [re.sub(r"\s+", "", item) for item in items]


def routes_from_permit_text(text):
    """The 限定運送路線 box of a permit (pasted, or read from its PDF) → 「台X｜A－B、C－D」 lines in order of first
    mention. Both styles on current permits are read: 「台19線：溪湖－竹塘、自強大橋－朴子－台南」 and
    「溪湖─【台19】─竹塘、褒忠─【台19】─朴子」. Notes in brackets and items that name no provincial road (city streets,
    conditions) are dropped. Returns '' when nothing is found."""
    order, sections = [], {}

    def add(road, places):
        places = [p for p in (_place(x) for x in places) if p]
        if not places:
            return
        key = road_key(road)
        if key not in sections:
            order.append(key)
            sections[key] = []
        sections[key].append(places)

    for item in _permit_items(text):
        item = _NOTE.sub("", item.translate(_FULLWIDTH).replace("臺", "台"))
        item = re.split(r"[。；;]", item)[0]
        # 「108年12月23日以後安朔~草埔台9線修正為台9戊線」: that stretch is still permitted, under its new number
        renamed = re.search(rf"(?:以後|起)?([^\d~～\-－—年月日]+?)[~～\-－—]([^\d~～\-－—]+?)({_ROAD})線修正為({_ROAD})線", item)
        if renamed:
            add(renamed.group(4), [renamed.group(1), renamed.group(2)])
            continue
        style_a = re.search(rf"({_ROAD})線[：:](.+)$", item)
        if style_a:
            for part in style_a.group(2).split("、"):
                add(style_a.group(1), _SPLIT_PLACES.split(part))
            continue
        if "【台" not in item:
            continue
        pieces = re.split(rf"[－—─~～\-]*【({_ROAD})】[－—─~～\-]*", item)
        places, roads = pieces[0::2], pieces[1::2]
        current, current_road = None, None
        for i, road in enumerate(roads):
            start = places[i].split("、")[-1]
            end_parts = places[i + 1].split("、")
            if current is None or road != current_road or start != current[-1]:
                if current:
                    add(current_road, current)
                current, current_road = [start], road
            current.append(end_parts[0])
            if len(end_parts) > 1:  # 、 ends this section; the next one starts at the last name
                add(current_road, current)
                current = None
        if current:
            add(current_road, current)
    return "\n".join(f"{key}｜{'、'.join('－'.join(s) for s in sections[key])}" for key in order)


def place_index(points):
    """Points with road_key, km, county, town, village and optionally lat/lon → {road_key: [points by km]}."""
    index = {}
    for p in points or ():
        if p.get("road_key") and p.get("km") is not None:
            index.setdefault(p["road_key"], []).append(p)
    for pts in index.values():
        pts.sort(key=lambda p: p["km"])
    return index


def _bare(value, suffixes):
    value = _norm(value)
    return value[:-1] if len(value) > 2 and value[-1] in suffixes else value


def _distance_km(a, b):
    dx = (a["lon"] - b["lon"]) * 111.32 * math.cos(math.radians((a["lat"] + b["lat"]) / 2))
    return math.hypot(dx, (a["lat"] - b["lat"]) * 110.57)


def _junction(index, road, other):
    mine = [p for p in index.get(road, ()) if p.get("lat") is not None and p.get("lon") is not None]
    grid = {}
    for q in index.get(other, ()):
        if q.get("lat") is not None and q.get("lon") is not None:
            grid.setdefault((round(q["lat"], 2), round(q["lon"], 2)), []).append(q)
    near = []
    for p in mine:
        cell = (round(p["lat"], 2), round(p["lon"], 2))
        others = [q for dy in (-0.01, 0, 0.01) for dx in (-0.01, 0, 0.01)
                  for q in grid.get((round(cell[0] + dy, 2), round(cell[1] + dx, 2)), ())]
        if others and min(_distance_km(p, q) for q in others) <= JUNCTION_KM:
            near.append(p["km"])
    if not near or max(near) - min(near) > JUNCTION_SPREAD_KM:
        return None
    return min(near), max(near), f"與{other}交會"


def _boundary(points, name):
    match = re.fullmatch(r"(.+?)(?:縣市|市縣|縣|市)界", name)
    if not match:
        return None
    both = match.group(1)
    counties = {_bare(p.get("county"), "縣市") for p in points}
    for i in range(1, len(both)):
        x, y = both[:i], both[i:]
        if x in counties and y in counties:
            kms = [km for p, q in zip(points, points[1:])
                   if {_bare(p.get("county"), "縣市"), _bare(q.get("county"), "縣市")} == {x, y} for km in (p["km"], q["km"])]
            if kms:
                return min(kms), max(kms), "縣市界"
    return None


def locate_place(index, road, token):
    """(low_km, high_km, how) for one place on one road, or None when it cannot be placed safely."""
    km = _km_point(token)
    if km is not None:
        return km, km, "里程"
    name = _place(token)
    points = index.get(road) or []
    if not name or not points:
        return None
    junction = re.fullmatch(rf"與?({_ROAD})線?(?:叉路口|交叉口|交岔路口|叉口|路口)", name)
    if junction:
        return _junction(index, road, road_key(junction.group(1)))
    found = _boundary(points, name)
    if found:
        return found
    for field, suffixes, owners, how in (("town", "鄉鎮市區", ("county",), "鄉鎮"),
                                         ("village", "村里", ("county", "town"), "村里"), ("county", "縣市", (), "縣市")):
        hits = [p for p in points if name in (_norm(p.get(field)), _bare(p.get(field), suffixes))]
        if not hits:
            continue
        kms = [p["km"] for p in hits]
        if len({tuple(_norm(p.get(o)) for o in owners) for p in hits}) > 1:
            return None  # the same name in two counties (or towns) along this road
        if field == "village" and max(kms) - min(kms) > VILLAGE_SPREAD_KM:
            return None
        return min(kms), max(kms), how
    return None


def _merge(spans):
    out = []
    for lo, hi in sorted(spans):
        if out and lo <= out[-1][1]:
            out[-1] = (out[-1][0], max(out[-1][1], hi))
        else:
            out.append((lo, hi))
    return out


def resolve_sections(lines, index, pad_km=PAD_KM):
    """parse_route_lines() result → (ranges, report).
    ranges: {road_key: [(low, high), ...]} for roads whose every section was placed; other roads are checked whole.
    report: one row per section (road, section, status placed/whole/unplaced, low, high, note) for the permit page."""
    ranges, report = {}, []
    for key, entry in lines.items():
        if entry["whole"] or not entry["sections"]:
            report.append({"road": key, "section": "", "status": "whole", "low": None, "high": None,
                           "note": "沒有寫區段，整條路檢查"})
            continue
        spans, rows, failed = [], [], False
        for places in entry["sections"]:
            spots = [locate_place(index, key, p) for p in places]
            row = {"road": key, "section": "－".join(places), "status": "placed", "low": None, "high": None, "note": ""}
            missing = [p for p, s in ((places[0], spots[0]), (places[-1], spots[-1])) if s is None]
            if missing:
                row.update(status="unplaced", note=f"{'、'.join(dict.fromkeys(missing))} 換不到里程")
            else:
                low = round(max(0.0, min(spots[0][0], spots[-1][0]) - pad_km), 3)
                high = round(max(spots[0][1], spots[-1][1]) + pad_km, 3)
                stray = [p for p, s in zip(places[1:-1], spots[1:-1]) if s and (s[1] < low or s[0] > high)]
                if stray:
                    row.update(status="unplaced", note=f"{'、'.join(stray)} 不在 {low:g}–{high:g}K 之間，可能是同名地點")
                else:
                    row.update(low=low, high=high, note="、".join(dict.fromkeys(f"{p}：{s[2]}" for p, s in
                                                                              zip(places, spots) if s and p in (places[0], places[-1]))))
                    spans.append((low, high))
            failed = failed or row["status"] != "placed"
            rows.append(row)
        if failed:
            for row in rows:
                row["note"] = (row["note"] + "；" if row["note"] else "") + f"{key} 整條路檢查"
        else:
            ranges[key] = _merge(spans)
        report.extend(rows)
    return ranges, report


def looks_like_permit_text(text):
    """True for text pasted from a permit's route box rather than typed 「台X｜…」 lines."""
    return bool(re.search(rf"【\s*{_ROAD}\s*】|{_ROAD}線[：:]", _norm(text)))


def roads_needed(lines):
    """Road keys whose points are needed to place these sections: the routes and the roads named in 叉路口 ends."""
    keys = set(lines)
    for entry in lines.values():
        for places in entry["sections"]:
            for place in places:
                junction = re.fullmatch(rf"與?({_ROAD})線?(?:叉路口|交叉口|交岔路口|叉口|路口)", _place(place))
                if junction:
                    keys.add(road_key(junction.group(1)))
    return keys


KM_POST_COLUMNS = {"road": ("公路編號",), "km": ("起點樁號", "樁號", "里程"), "county": ("隸屬縣市",), "town": ("隸屬鄉鎮",),
                   "village": ("隸屬村里",), "lon": ("坐標-E-WGS84", "經度"), "lat": ("坐標-N-WGS84", "緯度")}
MIN_KM_POSTS = 3000


def parse_km_posts(raw):
    """Highway Bureau 省道里程坐標(里程牌標誌) CSV (data.gov.tw 7040) → (points, invalid_count, columns, missing).
    A point is road, road_key, km, county, town, village, lat, lon. Rows without road or mileage are counted invalid."""
    if not isinstance(raw, (bytes, bytearray)) or not bytes(raw).strip():
        return [], 0, [], list(KM_POST_COLUMNS)
    reader = csv.DictReader(io.StringIO(_decode(bytes(raw)), newline=""))
    columns = [_str(h).lstrip("﻿") for h in reader.fieldnames or ()]
    reader.fieldnames = columns
    pick = {key: next((c for c in names if c in columns), None) for key, names in KM_POST_COLUMNS.items()}
    missing = [KM_POST_COLUMNS[k][0] for k in ("road", "km", "county", "town") if not pick[k]]
    if missing:
        return [], 0, columns, missing
    points, invalid = [], 0
    for row in reader:
        if None in row:
            invalid += 1
            continue
        get = lambda key: _str(row.get(pick[key])) if pick[key] else ""
        road, km = get("road"), parse_km(get("km").translate(_FULLWIDTH))
        if not road or km is None:
            invalid += 1
            continue
        lat, lon = _coords(get("lon"), get("lat")) if pick["lon"] and pick["lat"] else (None, None)
        points.append({"road": road, "road_key": road_key(road.translate(_FULLWIDTH)), "km": km, "county": get("county"),
                       "town": get("town"), "village": get("village"), "lat": lat, "lon": lon})
    return points, invalid, columns, []


def validate_km_posts(points, invalid, columns, missing):
    if missing:
        return f"檔案缺少欄位：{'、'.join(missing)}（請確認下載的是公路局「省道里程坐標(里程牌標誌)」CSV）"
    if len(points) < MIN_KM_POSTS:
        return f"只讀到 {len(points)} 筆里程牌，少於 {MIN_KM_POSTS} 筆，可能下載不完整或選錯檔案。"
    if invalid > 0.05 * (len(points) + invalid):
        return f"{invalid} 列無法讀取（超過 5%），未匯入。"
    return None


def in_sections(sign, ranges):
    """True when the sign is on a checked stretch: its road has no ranges (checked whole), it has no usable mileage,
    or its mileage is inside one of the ranges."""
    spans = (ranges or {}).get(sign.get("road_key"))
    km = sign.get("km")
    if spans is None or not km:
        return True
    return any(lo - _EPS <= km <= hi + _EPS for lo, hi in spans)
