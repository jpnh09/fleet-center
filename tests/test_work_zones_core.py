"""Offline tests for work_zones_core (long-term work zones, RFC 0002).
Run: python -I tests/test_work_zones_core.py   (from the repository root)
The first notice is the public Highway Bureau example quoted in docs/rfc/0002; the others are synthetic."""
import sys
import unittest
from datetime import date, datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src" / "apps" / "fleet_bridge" / "fleet_bridge"))
import limits_core  # noqa: E402
import work_zones_core as core  # noqa: E402

THB = "台61線雙向214K至216K+400施工，自115年3月2日起至115年12月11日止，每日8時至17時，維持一車道通行。"


class ParseTests(unittest.TestCase):
    def test_highway_bureau_notice(self):
        n = core.parse_notice(THB)
        self.assertEqual(n["road_key"], "台61")
        self.assertEqual(n["direction"], "雙向")
        self.assertEqual((n["km_start"], n["km_end"]), (214.0, 216.4))
        self.assertEqual((n["start_date"], n["end_date"]), (date(2026, 3, 2), date(2026, 12, 11)))
        self.assertEqual((n["daily_start"], n["daily_end"]), ("08:00", "17:00"))
        self.assertEqual(n["lane_impact"], "等同封閉")
        self.assertTrue(n["lane_pending"])

    def test_km_formats(self):
        self.assertEqual(core.parse_km_range("213.975公里～216.4公里"), (213.975, 216.4))
        self.assertEqual(core.parse_km_range("２１６Ｋ＋４００至２１４Ｋ"), (214.0, 216.4))
        self.assertEqual(core.parse_km_range("台61線214K+102高架橋"), (214.102, 214.102))
        self.assertEqual(core.parse_km_range("沒有里程"), (None, None))

    def test_roads(self):
        self.assertEqual(core.parse_road("臺17線"), "台17")
        self.assertEqual(core.parse_road("台 9 戊 線"), "台9戊")
        self.assertEqual(core.parse_road("國道1號"), "")
        self.assertEqual(core.normalize_road("臺61線"), "台61")

    def test_dates(self):
        self.assertEqual(core.parse_dates("2026/03/02～2026/12/11"), (date(2026, 3, 2), date(2026, 12, 11)))
        self.assertEqual(core.parse_dates("115.3.2起"), (date(2026, 3, 2), None))
        self.assertEqual(core.parse_dates("115年2月30日"), (None, None))
        # wordings seen in the 警廣 feed (2026-12-03)
        cases = {"自115年1月2日至12月31日止": (date(2026, 1, 2), date(2026, 12, 31)),
                 "115/12/3(四)~115/1/8(五)": (date(2026, 12, 3), date(2027, 1, 8)),
                 "時間:115年10月12日 9時-116年10月20日 17時": (date(2026, 10, 12), date(2027, 10, 20)),
                 "時間:至119年3月1日": (None, date(2030, 3, 1)),
                 "自115年12月3日當日9時起至17時止": (date(2026, 12, 3), date(2026, 12, 3)),
                 "於115年12月11日09:00至17:00止": (date(2026, 12, 11), date(2026, 12, 11)),
                 "於115年12月2日至4日每日22時": (date(2026, 12, 2), date(2026, 12, 4)),
                 "自115年12月6、12、13日每日8時起": (date(2026, 12, 6), date(2026, 12, 13)),
                 "自115年11月30日及12月1、2、30日每日21時": (date(2026, 11, 30), date(2026, 12, 30)),
                 "於115年8月1日起，每日": (date(2026, 8, 1), None)}
        for text, expected in cases.items():
            self.assertEqual(core.parse_dates(text), expected, text)

    def test_hours(self):
        self.assertEqual(core.parse_hours("08:00~17:00"), ("08:00", "17:00"))
        self.assertEqual(core.parse_hours("下午2時至5時"), ("14:00", "17:00"))
        self.assertEqual(core.parse_hours("夜間22時至翌日6時"), ("22:00", "06:00"))
        self.assertEqual(core.parse_hours("上午9時30分至下午4時"), ("09:30", "16:00"))
        self.assertEqual(core.parse_hours("全日管制"), ("00:00", "23:59"))
        self.assertEqual(core.parse_hours("維持一車道"), (None, None))
        self.assertEqual(core.parse_hours("每日8至17時"), ("08:00", "17:00"))
        self.assertEqual(core.parse_hours("每日21時起至隔日6時止"), ("21:00", "06:00"))

    def test_case_number(self):
        self.assertEqual(core.parse_notice("標案案號：114070090 台61線…")["case_no"], "114070090")


class LaneTests(unittest.TestCase):
    def check(self, text, impact, pending=False):
        got = core.lane_impact(text)
        self.assertEqual((got[0], got[2]), (impact, pending), (text, got))

    def test_rules(self):
        self.check("外側車道封閉施工", "等同封閉")
        self.check("封閉內側車道，維持外側車道通行", "無影響")
        self.check("內側路肩施工", "無影響")
        self.check("外側路肩施工，車道不封閉", "通過時注意")
        self.check("路肩施工", "通過時注意")
        self.check("雙向封閉，請改道", "等同封閉")
        self.check("維持一車道通行", "等同封閉", True)
        self.check("交替通行", "等同封閉", True)
        self.check("維持雙向通行", "狀態不明")
        self.check("施工", "狀態不明")
        self.check("", "狀態不明")
        self.check("封閉台61線平面側車道外車道", "等同封閉")
        self.check("封閉主線車道進行平交路口改善工程，側車道維持1汽車道", "等同封閉")
        self.check("採全橋封閉施工", "等同封閉")
        self.check("每整點放行10分鐘", "通過時注意")
        self.check("封閉東向車道進行橋梁改善工程，調撥西向車道雙向通行", "通過時注意")
        self.check("封閉上匝道進行隔音牆施工作業", "通過時注意")
        self.check("路段多有工程車輛出入", "通過時注意")
        self.check("雙向半半施工，維持雙向車輛可正常通行", "等同封閉", True)


class StatusTests(unittest.TestCase):
    def zone(self, **extra):
        z = core.merge_notice({"notice_text": THB}, core.parse_notice(THB), "notice")
        z.update(extra)
        return z

    def test_award_only_is_preview(self):
        s = core.zone_status({"award_text": "台61線標誌架改善工程"}, datetime(2026, 1, 5, 10))
        self.assertEqual((s["stage"], s["impact"]), ("預告", "狀態不明"))

    def test_before_and_after_period(self):
        self.assertEqual(core.zone_status(self.zone(), datetime(2026, 2, 1, 10))["stage"], "預告")
        s = core.zone_status(self.zone(), datetime(2026, 12, 12, 10))
        self.assertEqual(s["stage"], "已結束")

    def test_in_period_without_radio_is_not_clear(self):
        s = core.zone_status(self.zone(), datetime(2026, 6, 1, 10))
        self.assertEqual((s["stage"], s["impact"]), ("施工中", "等同封閉"))
        self.assertIn("今日未確認", s["label"])
        self.assertTrue(s["lane_pending"])

    def test_outside_hours_is_unknown(self):
        s = core.zone_status(self.zone(), datetime(2026, 6, 1, 22))
        self.assertEqual((s["stage"], s["impact"]), ("施工中", "狀態不明"))
        self.assertIn("交通錐", s["reason"])
        s = core.zone_status(self.zone(), datetime(2026, 6, 1, 22), ignore_hours=True)
        self.assertEqual(s["impact"], "等同封閉")

    def test_radio_notice_today_wins(self):
        radio = "台61線南下214K至215K內側車道施工，09:00~16:00"
        z = core.merge_notice(self.zone(today_date="2026-06-01"), core.parse_notice(radio), "today")
        s = core.zone_status(z, datetime(2026, 6, 1, 10))
        self.assertEqual((s["stage"], s["impact"]), ("今日確認", "無影響"))
        self.assertEqual(core.zone_status(z, datetime(2026, 6, 1, 16, 30))["impact"], "狀態不明")
        self.assertEqual((z["km_start"], z["km_end"]), (214.0, 216.4))  # today's stretch does not shrink the zone
        # yesterday's notice no longer counts
        self.assertEqual(core.zone_status(z, datetime(2026, 6, 2, 10))["stage"], "施工中")

    def test_overnight_hours(self):
        self.assertTrue(core.in_daily_hours(datetime(2026, 6, 1, 23), "22:00", "06:00"))
        self.assertTrue(core.in_daily_hours(datetime(2026, 6, 1, 5), "22:00", "06:00"))
        self.assertFalse(core.in_daily_hours(datetime(2026, 6, 1, 12), "22:00", "06:00"))
        self.assertIsNone(core.in_daily_hours(datetime(2026, 6, 1, 12), None, None))

    def test_typed_values_win(self):
        z = core.merge_notice({"km_start": 200.0, "km_end": 201.0}, core.parse_notice(THB), "notice", keep={"km_start", "km_end"})
        self.assertEqual((z["km_start"], z["km_end"]), (200.0, 201.0))
        self.assertEqual(z["start_date"], date(2026, 3, 2))
        # a later notice (工期延長) replaces what an earlier one filled in
        z = core.merge_notice(z, core.parse_notice(THB.replace("12月11日", "12月31日")), "notice")
        self.assertEqual(z["end_date"], date(2026, 12, 31))


class PermitTests(unittest.TestCase):
    def setUp(self):
        self.lines = limits_core.parse_route_lines("台61｜200K－230K\n台17")
        self.ranges = {"台61": [(199.0, 231.0)]}
        self.zone = {"road_key": "台61", "km_start": 214.0, "km_end": 216.4}

    def test_overlap(self):
        self.assertIn("重疊", core.zone_hits_permit(self.zone, self.lines, self.ranges))
        far = {**self.zone, "km_start": 300.0, "km_end": 305.0}
        self.assertIsNone(core.zone_hits_permit(far, self.lines, self.ranges))

    def test_whole_road_and_unknown_km(self):
        self.assertEqual(core.zone_hits_permit({"road_key": "台17", "km_start": 5.0}, self.lines, self.ranges), "整條路檢查")
        self.assertIn("里程不明", core.zone_hits_permit({"road_key": "台61"}, self.lines, self.ranges))
        self.assertIsNone(core.zone_hits_permit({"road_key": "台1", "km_start": 5.0}, self.lines, self.ranges))

    def test_alert_key_changes_only_on_meaningful_change(self):
        s = core.zone_status(StatusTests.zone(StatusTests()), datetime(2026, 6, 1, 10))
        key = core.alert_key(s, ["30B0001"])
        self.assertTrue(key)
        self.assertEqual(key, core.alert_key(core.zone_status(StatusTests.zone(StatusTests()), datetime(2026, 7, 1, 10)),
                                             ["30B0001"]))
        self.assertNotEqual(key, core.alert_key(s, ["30B0001", "30B0002"]))
        self.assertEqual(core.alert_key(s, []), "")
        calm = dict(s, impact="無影響")
        self.assertEqual(core.alert_key(calm, ["30B0001"]), "")
        self.assertEqual(core.alert_key(dict(s, stage="已結束"), ["30B0001"]), "")

    def test_place_and_changes(self):
        self.assertEqual(core.zone_place({"road_key": "台61", "direction": "雙向", "km_start": 214.0, "km_end": 216.4}),
                         "台61 雙向 214–216.4K")
        self.assertEqual(core.today_changes(None, {}), ["新增管制"])
        self.assertEqual(core.today_changes({"today_start": "08:00", "today_impact": "無影響"},
                                            {"today_start": "08:00", "today_impact": "等同封閉"}),
                         ["曳引車判定：無影響 → 等同封閉"])


if __name__ == "__main__":
    unittest.main()
