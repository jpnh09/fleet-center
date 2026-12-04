"""Long-term work zones (長期施工區) on provincial roads: reading pasted notices, a combined status and the
tractor-trailer lane rule, and matching against permit sections. No Frappe here, and nothing is fetched.

Gap this fills (RFC 0002): TDX road events show accidents and short controls, not month-long work zones such as
「台61線雙向214K至216K+400施工，自115年3月2日起至115年12月11日止，每日8時至17時，維持一車道通行」.
Three public sources are combined; each is pasted by a person (no new egress host):

* award   — 政府電子採購網決標公告: project name, 案號, estimated period; km only when it is in the title (預告)
* notice  — 公路局「施工路段查詢」: km range, start/end dates, daily hours, how traffic is kept (施工中)
* today   — 警察廣播電臺 same-day notice: today's km, lanes and hours (今日確認)

Rules (RFC 0002 §4): rather 「狀態不明」 than 「沒事」. Inside the announced period without a same-day notice the zone
stays 「施工中（今日未確認）」, never 「無施工」. Outside the daily hours it is 「狀態不明」 (cones and temporary speed
signs may stay overnight). 「維持一車道通行」 without a side is taken as the outer lane closed (車道待確認).
"""
import hashlib
import re
from datetime import date, datetime, time

try:
    from fleet_bridge.road_events_core import parse_km, road_key
except ImportError:  # offline tests put the package directory itself on sys.path
    from road_events_core import parse_km, road_key

_FULLWIDTH = str.maketrans("０１２３４５６７８９．＋－～：ＫＭｋｍ　", "0123456789.+-~:KMkm ")
_SUFFIX = "甲乙丙丁戊己庚辛"
_ROAD = re.compile(rf"(?:台|臺)\s*(\d+)\s*([{_SUFFIX}])?\s*線?")
_KM = r"(\d+(?:\.\d+)?)\s*(?:K|公里)(?:\s*\+\s*(\d+(?:\.\d+)?))?"
_KM_RANGE = re.compile(_KM + r"\s*(?:至|到|~|-|－|—|～)\s*(?:第\s*)?" + _KM)
_KM_ONE = re.compile(r"(?:第\s*)?" + _KM)
_DATE = re.compile(r"(?<![\d.])(\d{2,4})\s*(?:年|/|\.|-)\s*(\d{1,2})\s*(?:月|/|\.|-)\s*(\d{1,2})\s*日?")
# an end date without a year: 「自115年1月2日至12月31日」, 「115/12/3~1/8」
_DATE_TAIL = re.compile(r"(?:至|到|~|－|—|-)\s*(?:\d{1,2}\s*時\s*)?(?:(\d{1,2})\s*(?:月|/)\s*)?(\d{1,2})\s*日")
_CLOCK = r"(上午|下午|晚上|夜間|凌晨|中午)?\s*(\d{1,2})\s*(?:[:：]\s*(\d{2})|時\s*(?:(\d{1,2})\s*分)?|點\s*(?:(\d{1,2})\s*分)?)"
_HOURS = re.compile(_CLOCK + r"\s*起?\s*(?:至|到|~|-|－|—)\s*(?:翌日|隔日|次日)?\s*" + _CLOCK)
_HOURS_SHORT = re.compile(r"每日\s*(上午|下午)?\s*(\d{1,2})\s*(?:至|到|~|-|－|—)\s*(下午|晚上)?\s*(\d{1,2})\s*[時點]")
_DIRECTION = re.compile(r"雙向|南下|北上|南向|北向|東向|西向|東行|西行|往[^\s，。；,]{1,6}方向")
_ALL_DAY = re.compile(r"全日|全天|24\s*小時|二十四小時")
_CASE_NO = re.compile(r"(?:標案案號|案號)\s*[:：]?\s*([A-Za-z0-9][A-Za-z0-9\-_.]{2,40})")
_MAINTAIN = re.compile(r"維持([^，。；,;]{0,14}?)通行")
_FULL_CLOSURE = re.compile(r"全線封閉|道路封閉|全封閉|雙向封閉|封閉道路|禁止(?:車輛)?通行|封路|改道行駛|改道通行|道路中斷"
                           r"|封閉主線|主線(?:雙向)?車道(?:全線)?封閉|全路段封閉|全橋封閉|鐵門關閉|全線管制封閉|管制封閉|施工封閉")
_HELD = re.compile(r"機動管制|機動性管制|放行|管制通行|交管人員|旗手|指揮通行")
_CONTRAFLOW = re.compile(r"封閉[東西南北]向|封閉[東西南北][上下行]線|[調撥].{0,8}雙向通行|供雙向(?:車輛)?(?:\d車道)?通行")
_NEARBY = re.compile(r"工程車輛(?:進出|出入)|避車彎|移動性施工|移動式施工|機具進出")
_REDUCED = re.compile(r"一車道|1車道|單線|單車道|單向通行|縮減|縮減車道|封閉一車道|封閉車道|佔用車道|占用車道|車道封閉|車道管制|交替通行|輪流通行|半半施工")

STAGES = ("預告", "施工中", "今日確認", "已結束")
TRUCK_IMPACTS = ("等同封閉", "通過時注意", "無影響", "狀態不明")
ALERT_IMPACTS = ("等同封閉", "通過時注意")


def _str(value):
    return "" if value is None else str(value).strip()


def _norm(text):
    return _str(text).translate(_FULLWIDTH).replace("臺", "台")


def _km(whole, metres):
    km = float(whole)
    if metres:
        km += float(metres) / 1000
    return round(km, 3)


def parse_road(text):
    """First provincial road in the text → '台61' (road_key form), else ''."""
    match = _ROAD.search(_norm(text))
    return road_key(f"台{match.group(1)}{match.group(2) or ''}") if match else ""


def parse_km_range(text):
    """(low, high) from '214K至216K+400', '213.975公里～216.4公里' or a single '214K+102'; (None, None) if none."""
    norm = _norm(text)
    match = _KM_RANGE.search(norm)
    if match:
        a, b = _km(match.group(1), match.group(2)), _km(match.group(3), match.group(4))
        return min(a, b), max(a, b)
    match = _KM_ONE.search(norm)
    if match:
        km = _km(match.group(1), match.group(2))
        return km, km
    return None, None


def _to_date(year, month, day):
    year = int(year)
    if year < 1911:  # 民國
        year += 1911
    try:
        return date(year, int(month), int(day))
    except ValueError:
        return None


_CLOCK_ANY = r"(?:\d{1,2}\s*[:：]\s*\d{2}|\d{1,2}\s*時(?:\s*\d{1,2}\s*分)?)"
_SAME_DAY = re.compile(r"\s*(?:\(.\))?\s*(?:上午|下午|晚上)?\s*" + _CLOCK_ANY + r"\s*起?\s*(?:至|到|~|-|－|—)\s*(?:翌日|隔日|次日)?"
                       r"\s*(?:上午|下午|晚上)?\s*" + _CLOCK_ANY + r"\s*止?")
_DAY_LIST = re.compile(r"(?:(\d{1,2})\s*月\s*)?(\d{1,2}(?:\s*[、,]\s*\d{1,2})+)\s*日")


def _day_list_end(start, window):
    """Last day of a list such as 「115年12月6、12、13日」 or 「115年11月30日及12月1、2、…30日」."""
    month, last = start.month, None
    for m in _DAY_LIST.finditer(window):
        month = int(m.group(1)) if m.group(1) else month
        day = int(re.split(r"\s*[、,]\s*", m.group(2))[-1])
        try:
            last = date(start.year + (1 if month < start.month else 0), month, day)
        except ValueError:
            return None
    return last if last and last >= start else None


def parse_dates(text):
    """(start, end) dates from 「自115年3月2日起至115年12月11日止」 or '2026/3/2～2026/12/11'. One date → (d, None).
    An end without a year takes the start's year (「自115年1月2日至12月31日」). An end before the start by under a
    year is read as the next year (「115/12/3~115/1/8」 is a typo for 116/1/8)."""
    norm = _norm(text)
    matches = [(m, _to_date(*m.groups())) for m in _DATE.finditer(norm)]
    matches = [(m, d) for m, d in matches if d]
    if not matches:
        return None, None
    first_match, start = matches[0]
    if len(matches) == 1 and re.search(r"(?:至|到|~)\s*$", norm[:first_match.start()]):
        return None, start  # 「時間：至119年3月1日」: only the end is given
    end = matches[1][1] if len(matches) > 1 else None
    after = norm[first_match.end():]
    if end is None and (re.match(r"\s*(?:\(.\))?\s*當日", after) or _SAME_DAY.match(after)):
        return start, start  # 「自115年12月3日當日9時起至17時止」, 「於115年12月11日09:00至17:00止」: one day
    if end is None:
        listed = _day_list_end(start, norm[first_match.start():first_match.end() + 100].split("每日")[0])
        if listed:
            return start, listed
    if end is None:
        tail = _DATE_TAIL.match(norm, first_match.end()) or _DATE_TAIL.search(norm[first_match.end():first_match.end() + 12])
        if tail:
            try:
                end = date(start.year, int(tail.group(1) or start.month), int(tail.group(2)))
            except ValueError:
                end = None
    if end and end < start:
        try:
            later = end.replace(year=end.year + 1) if end.year <= start.year else None
        except ValueError:
            later = None
        end = later if later and (later - start).days < 400 else None
    return start, end


def _clock(period, hour, minute_a, minute_b, minute_c):
    hour, minute = int(hour), int(minute_a or minute_b or minute_c or 0)
    if period in ("下午", "晚上", "夜間") and hour < 12:
        hour += 12
    if period in ("凌晨",) and hour == 12:
        hour = 0
    if hour == 24 and minute == 0:
        hour, minute = 23, 59
    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        return None
    return f"{hour:02d}:{minute:02d}"


def parse_hours(text):
    """('08:00', '17:00') from 「每日8時至17時」, '08:00~17:00', 「下午2時至5時」 (the second clock inherits 下午),
    ('00:00', '23:59') for 全日／24小時; (None, None) when the notice gives no daily hours."""
    norm = _norm(text)
    match = _HOURS.search(norm)
    if match:
        g = match.groups()
        second_period = g[5] or (g[0] if g[0] in ("下午", "晚上") else None)
        start, end = _clock(*g[0:5]), _clock(second_period, *g[6:10])
        if start and end and start != end:
            return start, end
    match = _HOURS_SHORT.search(norm)
    if match:
        start = _clock(match.group(1), match.group(2), None, None, None)
        end = _clock(match.group(3) or (match.group(1) if match.group(1) == "下午" else None), match.group(4), None, None, None)
        if start and end and start != end:
            return start, end
    if _ALL_DAY.search(norm):
        return "00:00", "23:59"
    return None, None


def normalize_road(text):
    """'臺61線', '台61' → '台61'; other names are kept as road_key() gives them."""
    return parse_road(text) or road_key(_norm(text))


def parse_direction(text):
    match = _DIRECTION.search(_norm(text))
    return match.group(0) if match else ""


def lane_impact(text):
    """(impact, reason, lane_pending) for a tractor-trailer from the lane wording of one notice.
    Same rule as the TDX lane rule: outer lane or all lanes closed = 等同封閉; outer shoulder only = 通過時注意;
    inner lanes / inner shoulder only = 無影響; nothing readable = 狀態不明. 「維持外側車道通行」 means the outer lane
    stays open, so 「維持…通行」 phrases are read apart from what is closed."""
    norm = _norm(text)
    if not norm:
        return "狀態不明", "沒有公告文字", False
    kept = " ".join(_MAINTAIN.findall(norm))
    closed = _MAINTAIN.sub(" ", norm)
    if _FULL_CLOSURE.search(closed):
        return "等同封閉", "公告寫道路封閉或禁止通行", False
    if re.search(r"匝道", closed) and re.search(r"封閉", closed):
        return "通過時注意", "匝道封閉；主線未寫封閉，請確認是否會用到這個匝道", False
    if re.search(r"(?:最)?外側車道|慢車道|外線車道|外車道", closed):
        return "等同封閉", "封到外側車道", False
    if _HELD.search(norm):
        return "通過時注意", "機動管制：依現場指揮或放行時段通行", False
    if _CONTRAFLOW.search(norm):
        return "通過時注意", "單向封閉，調撥對向車道雙向通行", False
    outer_kept = bool(re.search(r"外側|慢車道|外線|外車道", kept))
    outer_shoulder = bool(re.search(r"外側路肩|右側路肩", closed)) or (
        "路肩" in closed and not re.search(r"內側路肩|左側路肩", closed))
    if outer_shoulder:
        return "通過時注意", "外側路肩施工", False
    if re.search(r"內側|內線|內車道|快車道|中央分隔|左側", closed) or outer_kept:
        return "無影響", "只封內側（外側車道維持通行）" if outer_kept else "只封內側車道或內側路肩", False
    if _REDUCED.search(norm):
        return "等同封閉", "只寫縮減或維持一車道通行，沒寫哪一側；保守視為封到外側（車道待確認）", True
    if _NEARBY.search(norm):
        return "通過時注意", "工程車輛進出或移動式施工", False
    if kept:
        return "狀態不明", f"公告寫「維持{kept.strip()}通行」，沒寫封閉哪個車道", False
    return "狀態不明", "公告沒寫車道", False


def parse_notice(text):
    """One pasted notice (any of the three sources) → the fields it states. Missing ones are None / ''."""
    low, high = parse_km_range(text)
    start, end = parse_dates(text)
    day_start, day_end = parse_hours(text)
    impact, reason, pending = lane_impact(text)
    case = _CASE_NO.search(_norm(text))
    return {"road_key": parse_road(text), "direction": parse_direction(text), "km_start": low, "km_end": high,
            "start_date": start, "end_date": end, "daily_start": day_start, "daily_end": day_end,
            "lane_impact": impact, "lane_reason": reason, "lane_pending": pending,
            "case_no": case.group(1) if case else ""}


def _as_date(value):
    if value in (None, ""):
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(_str(value)[:10])
    except ValueError:
        return None


def _as_time(value):
    text = _str(value)
    if not text:
        return None
    try:
        hour, minute = text.split(":")[:2]
        return time(int(hour), int(minute))
    except ValueError:
        return None


def in_daily_hours(now, start, end):
    """True inside the daily working hours (an end before the start runs past midnight). None when unknown."""
    a, b = _as_time(start), _as_time(end)
    if a is None or b is None:
        return None
    t = now.time()
    return a <= t <= b if a <= b else (t >= a or t <= b)


def zone_status(zone, now, ignore_hours=False):
    """Combined status of one zone at `now` (Taipei, naive) → dict(stage, label, impact, reason, lane_pending, note).
    ignore_hours=True gives the in-hours reading for the whole day; alerts use it so they do not flip at 17:00.

    zone keys: award_text, start_date, end_date, daily_start, daily_end, notice_impact, notice_reason, notice_pending,
    today_date, today_impact, today_reason, today_pending, today_start, today_end."""
    today = now.date()
    start, end = _as_date(zone.get("start_date")), _as_date(zone.get("end_date"))
    if not start and not end:
        if _str(zone.get("award_text")):
            return _status("預告", "預告：已決標，這一段未來可能施工", "狀態不明", "只有決標公告，開工日與管制方式未公告", False,
                           "請留意公路局施工路段查詢或警廣通報")
        return _status("預告", "資料不足：沒有工期", "狀態不明", "沒有施工起訖日期", False, "")
    if start and today < start:
        return _status("預告", f"預告：{start.isoformat()} 開工", zone.get("notice_impact") or "狀態不明",
                       zone.get("notice_reason") or "", bool(zone.get("notice_pending")), "尚未開工")
    if end and today > end:
        return _status("已結束", f"已過公告工期（{end.isoformat()}）", "狀態不明", "依公告已完工；可能延長工期，未必已撤離",
                       False, "")
    if _as_date(zone.get("today_date")) == today:
        hours = None if ignore_hours else in_daily_hours(now, zone.get("today_start") or zone.get("daily_start"),
                                                         zone.get("today_end") or zone.get("daily_end"))
        impact, reason = zone.get("today_impact") or "狀態不明", zone.get("today_reason") or ""
        pending = bool(zone.get("today_pending"))
        if hours is False:
            return _status("今日確認", "今日有通報，現在在通報時段外", "狀態不明",
                           "時段外：交通錐與臨時限速牌可能留在現場", False, f"通報判定：{impact}（{reason}）")
        return _status("今日確認", "今日確認：依警廣通報", impact, reason, pending, "")
    hours = None if ignore_hours else in_daily_hours(now, zone.get("daily_start"), zone.get("daily_end"))
    impact, reason = zone.get("notice_impact") or "狀態不明", zone.get("notice_reason") or ""
    pending = bool(zone.get("notice_pending"))
    if hours is False:
        return _status("施工中", "施工期間，現在在公告時段外", "狀態不明", "時段外：交通錐與臨時限速牌可能留在現場", False,
                       f"時段內判定：{impact}（{reason}）")
    return _status("施工中", "施工中（今日未確認）", impact, reason, pending,
                   "今日沒有警廣通報，不可視為無施工")


def _status(stage, label, impact, reason, pending, note):
    return {"stage": stage, "label": label, "impact": impact if impact in TRUCK_IMPACTS else "狀態不明",
            "reason": reason, "lane_pending": bool(pending), "note": note}


# ---------------------------------------------------------------- permits

def zone_hits_permit(zone, lines, ranges):
    """None when the zone is not on the permit's authorised route, else a short note.
    lines/ranges: limits_core.parse_route_lines() / resolve_sections() of the permit. A zone without mileage on a
    permitted road always counts (conservative), as does a road the permit names whole or whose sections were
    not all placed."""
    key = zone.get("road_key")
    if not key or key not in lines:
        return None
    low, high = zone.get("km_start"), zone.get("km_end")
    spans = (ranges or {}).get(key)
    if low is None:
        return "施工里程不明，整條路視為有關"
    if high is None:
        high = low
    if spans is None:
        return "整條路檢查"
    for lo, hi in spans:
        if low <= hi + 1e-9 and high >= lo - 1e-9:
            return f"與核定區段 {lo:g}–{hi:g}K 重疊"
    return None


def alert_key(status, permits):
    """What an alert is about. The same zone alerts again only when this changes (RFC §4: dedupe on change)."""
    if status["stage"] == "已結束" or not permits:
        return ""
    impact = status["impact"] if status["stage"] != "預告" else "預告"
    if status["stage"] != "預告" and impact not in ALERT_IMPACTS:
        return ""
    text = "|".join([status["stage"] if status["stage"] == "預告" else "期間", impact,
                     "待確認" if status["lane_pending"] else "", *sorted(permits)])
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:24]


def zone_place(zone):
    """'台61 雙向 214–216.4K' for titles and tables."""
    low, high = zone.get("km_start"), zone.get("km_end")
    km = "" if low is None else (f"{low:g}K" if high in (None, low) else f"{low:g}–{high:g}K")
    return " ".join(x for x in (zone.get("road_key") or "", zone.get("direction") or "", km) if x)


def merge_notice(zone, parsed, prefix, keep=()):
    """Copy the values parsed from a notice into the zone (prefix 'notice' or 'today'). Fields in `keep` (typed
    by a person in the same save) and values the notice does not state are left as they are."""
    out = dict(zone)
    for field in ("road_key", "direction", "km_start", "km_end"):
        # a same-day notice only fills the place when it is empty: today's stretch must not shrink the zone
        if field not in keep and parsed.get(field) not in (None, "") and (prefix == "notice" or out.get(field) in (None, "", 0)):
            out[field] = parsed[field]
    if prefix == "notice":
        for field in ("start_date", "end_date", "daily_start", "daily_end"):
            if field not in keep and parsed.get(field) not in (None, ""):
                out[field] = parsed[field]
    if prefix == "today" and not {"today_start", "today_end"} & set(keep):
        out["today_start"], out["today_end"] = parsed.get("daily_start"), parsed.get("daily_end")
    out[f"{prefix}_impact"], out[f"{prefix}_reason"] = parsed["lane_impact"], parsed["lane_reason"]
    out[f"{prefix}_pending"] = 1 if parsed["lane_pending"] else 0
    return out


def today_changes(before, after):
    """Lines that differ between yesterday's and today's 警廣 reading (RFC §5: list only the differences)."""
    lines = []
    if before is None:
        return ["新增管制"]
    for field, label in (("km_start", "起點"), ("km_end", "終點"), ("today_start", "開始時間"), ("today_end", "結束時間"),
                         ("today_impact", "曳引車判定")):
        if (before.get(field) or None) != (after.get(field) or None):
            lines.append(f"{label}：{before.get(field) or '—'} → {after.get(field) or '—'}")
    return lines
