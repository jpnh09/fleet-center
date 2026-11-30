"""Offline tests for limits_core (provincial height / weight limit signs).
Run: python -I tests/test_limits_core.py   (from the repository root)
Fixtures are a few rows copied from the Highway Bureau open data (2026-11, Big5), plus synthetic edge cases."""
import codecs
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src" / "apps" / "fleet_bridge" / "fleet_bridge"))
import limits_core as core  # noqa: E402

FIXTURES = Path(__file__).resolve().parent / "fixtures"
HEADER = "公路編號,公路編碼,隸屬縣市,管養單位,管養工務段,調查日期,坐標-X-TWD97,坐標-Y-TWD97,坐標-E-WGS84,坐標-N-WGS84,起點樁號,隸屬鄉鎮,隸屬村里,坐標Z,設置位置,編號,種類,性質,牌面內容,現況,是否為公路局設置,備註,牌面方向"


def row(road="台1", km="10K+000", value="4.6", remark="", lon="120.5", lat="23.5"):
    return f"{road},P0010,某縣,某處,某段,2026/1/1,0,0,{lon},{lat},{km},某鄉,某村,0,右側,S0001,禁制,限3,{value},良好,是,{remark},順向"


class LimitValueTests(unittest.TestCase):
    def test_values(self):
        cases = {("4.1", "height"): 4.1, ("4.6M", "height"): 4.6, ("限高4.2公尺", "height"): 4.2, ("0", "height"): None,
                 ("", "height"): None, ("3.5/4.0", "height"): None, ("25", "height"): None,
                 ("42", "weight"): 42.0, ("20T", "weight"): 20.0, ("總重 43公噸", "weight"): 43.0, ("0", "weight"): None}
        for (text, kind), expected in cases.items():
            self.assertEqual(core.parse_limit_value(text, kind), expected, (text, kind))


class RealFileTests(unittest.TestCase):
    def test_big5_height_rows(self):
        records, invalid, columns = core.parse_limit_signs((FIXTURES / "thb_height_sample_big5.csv").read_bytes(), "height")
        self.assertEqual((len(records), invalid), (6, 0))
        self.assertTrue(set(core.REQUIRED_COLUMNS) <= set(columns))
        by_km = {(r["road_key"], r["km"]): r for r in records}
        self.assertTrue(by_km[("台1", 265.798)]["side_facility"])            # 機車道施工限高
        self.assertIsNone(by_km[("台1", 361.011)]["limit_value"])            # 牌面內容 0 → unknown
        self.assertEqual(by_km[("台1", 35.511)]["limit_value"], 4.1)
        self.assertTrue(by_km[("台15", 16.159)]["side_facility"])           # quoted remark with commas: 左側,涵洞限高,2.3
        self.assertEqual(by_km[("台15", 16.159)]["limit_value"], 2.3)
        self.assertTrue(all(r["lat"] and r["lon"] for r in records))

    def test_big5_weight_rows(self):
        records, invalid, _ = core.parse_limit_signs((FIXTURES / "thb_weight_sample_big5.csv").read_bytes(), "weight")
        self.assertEqual(invalid, 0)
        self.assertTrue(records and all(r["kind"] == "weight" and r["limit_value"] for r in records))


class ParseAndValidateTests(unittest.TestCase):
    def test_bom_bad_rows_and_coordinates(self):
        text = "\n".join([HEADER, row(), row(road="", km="1K"), row(lon="200"), row(value="0"), row() + ",extra,cells"])
        records, invalid, columns = core.parse_limit_signs(codecs.BOM_UTF8 + text.encode("utf-8"), "height")
        self.assertEqual((len(records), invalid), (3, 2))
        self.assertIsNone(records[1]["lat"])
        self.assertIsNone(records[2]["limit_value"])
        self.assertEqual(core.parse_limit_signs(b"", "height"), ([], 0, []))
        with self.assertRaises(ValueError):
            core.parse_limit_signs(b"x", "length")

    def test_validate_import(self):
        good = "\n".join([HEADER] + [row(km=f"{i}K") for i in range(250)]).encode("utf-8")
        records, invalid, columns = core.parse_limit_signs(good, "height")
        self.assertIsNone(core.validate_import(records, invalid, columns, "height"))
        self.assertIn("缺少欄位", core.validate_import(records, invalid, ["公路編號"], "height"))
        self.assertIn("少於", core.validate_import(records[:10], 0, columns, "height"))
        self.assertIn("無法讀取", core.validate_import(records, 50, columns, "height"))
        no_coords = [dict(r, lat=None) for r in records]
        self.assertIn("座標", core.validate_import(no_coords, 0, columns, "height"))

    def test_parse_routes(self):
        self.assertEqual(core.parse_routes("台1, 臺17線、台19｜溪湖－竹塘\n台26"), {"台1", "台17", "台19", "台26"})
        self.assertEqual(core.parse_routes(""), set())
        b1 = "台2｜關渡－萬里、基隆新北市界－瑞濱－蘇澳\n台3｜土城（土城交流道）－大溪、東勢－台中"
        self.assertEqual(core.parse_routes(b1), {"台2", "台3"})            # 、 inside a segment is not a route

    def test_default_b1_routes_give_29_keys(self):
        import road_events_core
        self.assertEqual(len(core.parse_routes(road_events_core.DEFAULT_B1_ROUTES)), 29)


class RouteConflictTests(unittest.TestCase):
    signs = [
        {"kind": "height", "road_key": "台1", "km": 35.5, "limit_value": 4.1, "side_facility": False},
        {"kind": "height", "road_key": "台1", "km": 70.0, "limit_value": 4.3, "side_facility": False},
        {"kind": "height", "road_key": "台1", "km": 71.0, "limit_value": 2.3, "side_facility": True},
        {"kind": "height", "road_key": "台1", "km": 361.0, "limit_value": None, "side_facility": False},
        {"kind": "height", "road_key": "台61", "km": 3.0, "limit_value": 3.0, "side_facility": False},
        {"kind": "weight", "road_key": "台1", "km": 297.7, "limit_value": 15.0, "side_facility": False},
        {"kind": "weight", "road_key": "台1", "km": 323.0, "limit_value": 42.0, "side_facility": False},
    ]

    def test_height_with_margin(self):
        found = core.route_conflicts(self.signs, {"台1"}, height_m=4.2, margin_m=0.1)
        self.assertEqual([(s["km"], s["level"]) for s in found], [(35.5, "red"), (71.0, "yellow"), (361.0, "yellow")])
        self.assertIn("含裕度 0.1 m", found[0]["reason"])
        self.assertIn("側向設施", found[1]["reason"])
        self.assertEqual(found[2]["reason"], "限高值不明")                     # unknown is never passable
        self.assertNotIn(70.0, [s["km"] for s in found])                     # 4.3 clears 4.2 + 0.1 exactly
        self.assertEqual(len(core.route_conflicts(self.signs, {"台1"}, height_m=4.2, margin_m=0.2)), 4)

    def test_weight_and_other_routes(self):
        found = core.route_conflicts(self.signs, {"台1"}, weight_t=40)
        self.assertEqual([(s["km"], s["reason"]) for s in found], [(297.7, "限重 15 t，車重 40 t")])
        self.assertEqual(core.route_conflicts(self.signs, {"台17"}, height_m=4.5), [])
        self.assertEqual(core.route_conflicts(self.signs, {"台1"}), [])



class PermitAlertTests(unittest.TestCase):
    a = {"level": "red", "kind": "height", "road_key": "台1", "road": "台1", "km": 35.511, "sign_id": "S1", "limit_value": 4.1,
         "county": "桃園市", "town": "中壢區", "reason": "限高 4.1 m，車高 4.2 m"}
    b = {"level": "red", "kind": "height", "road_key": "台17", "road": "台17", "km": 100.97, "sign_id": "S2", "limit_value": 3.6,
         "county": "雲林縣", "town": "口湖鄉", "reason": "限高 3.6 m，車高 4.2 m"}
    y = {"level": "yellow", "kind": "height", "road_key": "台1", "road": "台1", "km": 71.0, "sign_id": "S3", "limit_value": None}

    def test_fingerprint(self):
        f = core.conflict_fingerprint([self.a, self.b, self.y])
        self.assertEqual(f, core.conflict_fingerprint([self.y, self.b, self.a]))          # order does not matter
        self.assertEqual(f, core.conflict_fingerprint([self.a, self.b]))                  # yellow does not count
        self.assertNotEqual(f, core.conflict_fingerprint([self.a]))
        self.assertNotEqual(f, core.conflict_fingerprint([self.a, dict(self.b, limit_value=3.5)]))
        self.assertEqual(core.conflict_fingerprint([self.y]), "")
        self.assertEqual(core.conflict_fingerprint([]), "")

    def test_alert_lines(self):
        lines = core.alert_lines([self.a, self.y, self.b])
        self.assertEqual(lines, ["台1 35.511K 桃園市中壢區：限高 4.1 m，車高 4.2 m", "台17 100.97K 雲林縣口湖鄉：限高 3.6 m，車高 4.2 m"])
        many = [dict(self.a, km=float(i)) for i in range(8)]
        self.assertEqual(core.alert_lines(many)[-1], "另有 3 處")

    def test_new_conflicts(self):
        keys = core.conflict_keys([self.a])
        self.assertEqual(core.new_conflicts([self.a, self.b, self.y], keys), [self.b])
        self.assertEqual(core.new_conflicts([self.a], core.conflict_keys([self.a, self.b])), [])   # fewer: no alert
        self.assertEqual(core.new_conflicts([self.a], None), [self.a])
        # duplicate rows keep the fingerprint made before 2026-11-27 (list, not set)
        self.assertNotEqual(core.conflict_fingerprint([self.a, self.a]), core.conflict_fingerprint([self.a]))


class RouteLineTests(unittest.TestCase):
    def test_lines(self):
        lines = core.parse_route_lines("台19｜溪湖－竹塘、自強大橋－朴子－台南\n臺17線\n台19｜95K-100K+500\n台1, 台3｜x－y")
        self.assertEqual(lines["台19"]["sections"], [["溪湖", "竹塘"], ["自強大橋", "朴子", "台南"], ["95K", "100K+500"]])
        self.assertFalse(lines["台19"]["whole"])
        self.assertTrue(lines["台17"]["whole"] and lines["台1"]["whole"] and lines["台3"]["whole"])
        self.assertEqual(core.parse_route_lines("台1｜新北桃園市界－楓港（與台74甲線叉路口人行陸橋限高4.1公尺、禁行）")["台1"]["sections"],
                         [["新北桃園市界", "楓港"]])                                   # the 、 inside a note is not a section
        self.assertEqual(core.parse_route_lines("台2|關渡－萬里")["台2"]["sections"], [["關渡", "萬里"]])

    def test_permit_text_both_styles(self):
        box = "\n".join([
            "一　車輛裝載後(超寬)過多,行駛時應加派有閃燈之前導車及後護車,否則通行證無效",
            "        二　台1線：新北桃園市界－桃園－新竹－屏東",
            "        －楓港（與台74甲線叉路口人行陸橋限高4.1公尺、禁行）",
            "        三　甲南—【台17】—王功—【台17】—橋頭、台南—【台17】—高雄—【台17】—水底寮(東石南橋寬約",
            "        6公尺；茄萣橋限重15公噸，禁行)。",
            "        四　溪湖─【台19】─竹塘、褒忠─【台19】─朴子",
            "        五　沿海三路/沿海二路—大業北路—台機路",
            "        六　台29線：大發工業區、河堤路",
            "        七　二城—【台9】—蘇澳",
            "        八　108年12月23日以後安朔~草埔台9線修正為台9戊線",
            "        九　台19線：自強大橋－朴子－台南",
            "        --以下空白--", "17.8 公噸"])
        self.assertEqual(core.routes_from_permit_text(box).splitlines(), [
            "台1｜新北桃園市界－桃園－新竹－屏東－楓港",
            "台17｜甲南－王功－橋頭、台南－高雄－水底寮",
            "台19｜溪湖－竹塘、褒忠－朴子、自強大橋－朴子－台南",
            "台29｜大發工業區、河堤路",
            "台9｜二城－蘇澳",                                                       # 二城 at a line start is a place
            "台9戊｜安朔－草埔"])
        self.assertTrue(core.looks_like_permit_text(box))
        self.assertFalse(core.looks_like_permit_text("台1｜桃園－新竹\n台17"))
        self.assertEqual(core.routes_from_permit_text("每次運送限裝載1件"), "")


def pt(road, km, county, town, village="", lat=None, lon=None):
    return {"road_key": road, "km": km, "county": county, "town": town, "village": village, "lat": lat, "lon": lon}


class PlaceTests(unittest.TestCase):
    points = [pt("台19", km, "彰化縣", "彰化市", "富貴里") for km in (0.5, 1.0, 2.0)] + \
        [pt("台19", km, "彰化縣", "溪湖鎮", "大突里") for km in (20.0, 22.0, 24.5)] + \
        [pt("台19", km, "彰化縣", "竹塘鄉", "竹塘村") for km in (40.0, 43.0)] + \
        [pt("台19", km, "雲林縣", "崙背鄉", "大有村") for km in (47.0, 49.0)] + \
        [pt("台19", km, "雲林縣", "東區", "中山里") for km in (60.0,)] + [pt("台19", 61.0, "嘉義市", "東區", "中山里")] + \
        [pt("台19", 90.0, "嘉義縣", "朴子市", "大鄉里"), pt("台19", 120.0, "臺南市", "安南區", "城中里"),
         pt("台19", 132.0, "臺南市", "北區", "大港里")] + \
        [pt("台1", km, "新北市", "樹林區", lat=25.0, lon=121.40 + km / 100) for km in (25.0, 26.0, 27.0)] + \
        [pt("台1", km, "桃園市", "龜山區", lat=25.0, lon=121.40 + km / 100) for km in (28.0, 29.0)] + \
        [pt("台31", km, "桃園市", "大園區", lat=25.0 + (km - 3) / 100, lon=121.68) for km in (1.0, 2.0, 3.0, 4.0, 5.0, 6.0)]
    index = core.place_index(points)

    def test_places(self):
        loc = lambda road, name: core.locate_place(self.index, road, name)
        self.assertEqual(loc("台19", "溪湖"), (20.0, 24.5, "鄉鎮"))
        self.assertEqual(loc("台19", "竹塘")[:2], (40.0, 43.0))                   # town wins over its village
        self.assertEqual(loc("台19", "大突")[:2], (20.0, 24.5))                   # village
        self.assertEqual(loc("台19", "台南"), (120.0, 132.0, "縣市"))             # 臺南市 written 台南
        self.assertEqual(loc("台19", "95.5K"), (95.5, 95.5, "里程"))
        self.assertIsNone(loc("台19", "東區"))                                     # same town name in two counties
        self.assertIsNone(loc("台19", "中山"))                                     # same village name in two towns
        self.assertIsNone(loc("台19", "自強大橋"))
        self.assertIsNone(loc("台99", "溪湖"))
        self.assertEqual(loc("台1", "新北桃園市界"), (27.0, 28.0, "縣市界"))
        self.assertEqual(loc("台31", "台1線叉路口")[:2], (3.0, 3.0))               # 台31 posts near 台1 at km 28 (lon 121.68)
        self.assertIsNone(loc("台31", "台4線叉路口"))                              # no points for 台4

    def test_resolve(self):
        lines = core.parse_route_lines("台19｜溪湖－竹塘、崙背－朴子－台南\n台1｜新北桃園市界－龜山\n台17")
        ranges, report = core.resolve_sections(lines, self.index)
        self.assertEqual(ranges["台19"], [(19.0, 44.0), (46.0, 133.0)])          # widened by PAD_KM, merged per road
        self.assertEqual(ranges["台1"], [(26.0, 30.0)])
        self.assertNotIn("台17", ranges)
        self.assertEqual([r["status"] for r in report], ["placed", "placed", "placed", "whole"])
        ranges, report = core.resolve_sections(core.parse_route_lines("台19｜溪湖－竹塘、自強大橋－朴子"), self.index)
        self.assertNotIn("台19", ranges)                                         # one unplaced end: whole road
        self.assertEqual(report[1]["status"], "unplaced")
        self.assertIn("自強大橋 換不到里程", report[1]["note"])
        self.assertTrue(all("台19 整條路檢查" in r["note"] for r in report))
        ranges, report = core.resolve_sections(core.parse_route_lines("台19｜溪湖－台南－竹塘"), self.index)
        self.assertNotIn("台19", ranges)                                         # 台南 is not between 溪湖 and 竹塘
        self.assertIn("可能是同名地點", report[0]["note"])

    def test_in_sections(self):
        ranges = {"台19": [(19.0, 44.0)]}
        self.assertTrue(core.in_sections({"road_key": "台19", "km": 30.0}, ranges))
        self.assertFalse(core.in_sections({"road_key": "台19", "km": 1.0}, ranges))
        self.assertTrue(core.in_sections({"road_key": "台19", "km": None}, ranges))   # no mileage: kept
        self.assertTrue(core.in_sections({"road_key": "台19", "km": 0}, ranges))      # stored 0 = unknown: kept
        self.assertTrue(core.in_sections({"road_key": "台17", "km": 1.0}, ranges))    # road checked whole
        self.assertEqual(core.roads_needed(core.parse_route_lines("台31｜台4線叉路口－台66線叉路口")), {"台31", "台4", "台66"})


class KmPostTests(unittest.TestCase):
    def test_parse_and_validate(self):
        head = "公路編號,起點樁號,隸屬縣市,隸屬鄉鎮,隸屬村里,坐標-E-WGS84,坐標-N-WGS84"
        rows = [f"台19,{i}K+000,彰化縣,溪湖鎮,大突里,120.48,23.96" for i in range(3005)] + ["台19,,彰化縣,溪湖鎮,,120.4,23.9"]
        points, invalid, columns, missing = core.parse_km_posts("\n".join([head] + rows).encode("cp950"))
        self.assertEqual((len(points), invalid, missing), (3005, 1, []))
        self.assertEqual(points[7], {"road": "台19", "road_key": "台19", "km": 7.0, "county": "彰化縣", "town": "溪湖鎮",
                                     "village": "大突里", "lat": 23.96, "lon": 120.48})
        self.assertIsNone(core.validate_km_posts(points, invalid, columns, missing))
        self.assertIn("少於", core.validate_km_posts(points[:10], 0, columns, []))
        _, _, _, missing = core.parse_km_posts("公路編號,隸屬縣市\n台1,新北市".encode("utf-8"))
        self.assertEqual(missing, ["起點樁號", "隸屬鄉鎮"])
        self.assertIn("缺少欄位", core.validate_km_posts([], 0, [], missing))


if __name__ == "__main__":
    unittest.main()
