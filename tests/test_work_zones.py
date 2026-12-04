"""Offline checks for work_zones.py (form parsing, judging, alert dedupe) with an in-memory frappe stub.
Run: python -I tests/test_work_zones.py   (from the repository root)
The real check still runs on the server after deployment."""
import json
import sys
import types
import unittest
from datetime import date, datetime
from pathlib import Path

PKG = Path(__file__).resolve().parents[1] / "src" / "apps" / "fleet_bridge"
THB = "台61線雙向214K至216K+400施工，自115年3月2日起至115年12月11日止，每日8時至17時，維持一車道通行。"
NOW = [datetime(2026, 6, 1, 10, 0)]


class Throw(Exception):
    pass


class _dict(dict):
    __getattr__ = dict.get

    def __setattr__(self, key, value):
        self[key] = value


class Meta:
    def get_label(self, field):
        return field


class ZoneDoc(_dict):
    """Enough of a Frappe Document for validate_zone / evaluate."""
    meta = Meta()

    def is_new(self):
        return self.get("_before") is None

    def get_doc_before_save(self):
        return self.get("_before")

    def set(self, key, value):
        self[key] = value


STORE, ALERTS, PERMITS = {}, [], []


def make_frappe():
    f = types.ModuleType("frappe")
    f._dict = _dict
    f.session = _dict(user="manager@x")
    f.get_roles = lambda: ["System Manager"]
    f.PermissionError = Throw
    f.flags = _dict()

    def throw(msg, exc=Throw):
        raise exc(msg)
    f.throw = throw
    f.whitelist = lambda **kw: (lambda fn: fn)
    f.get_doc = lambda doctype, name=None: STORE[name] if isinstance(doctype, str) else _insert(doctype)
    f.get_all = lambda doctype, **kw: _get_all(doctype, **kw)

    class DB:
        exists = staticmethod(lambda doctype, name=None: True)
        commit = staticmethod(lambda: None)

        @staticmethod
        def set_value(doctype, name, values, update_modified=True):
            STORE[name].update(values)

        @staticmethod
        def get_value(doctype, name, field):
            return STORE[name].get(field)
    f.db = DB()

    class Cache:
        data = {}

        def get_value(self, k):
            return self.data.get(k)

        def set_value(self, k, v):
            self.data[k] = v
    cache = Cache()
    f.cache = lambda: cache
    utils = types.ModuleType("frappe.utils")
    utils.escape_html = lambda s: str(s).replace("<", "&lt;").replace(">", "&gt;")
    utils.getdate = lambda v: v if isinstance(v, date) else date.fromisoformat(str(v)[:10])
    utils.nowdate = lambda: NOW[0].date().isoformat()
    utils.now_datetime = lambda: NOW[0]
    utils.get_datetime = lambda v: v
    f.utils = utils
    return f, utils


def _insert(values):
    if values.get("doctype") == "Notification Log":
        ALERTS.append(values)
    return types.SimpleNamespace(insert=lambda **kw: None)


def _get_all(doctype, **kw):
    if doctype == "Fleet Permit Route":
        return [_dict(p) for p in PERMITS]
    if doctype == "Fleet Work Zone":
        return list(STORE) if kw.get("pluck") else [_dict(v) for v in STORE.values()]
    return []


frappe, utils = make_frappe()
sys.modules["frappe"] = frappe
sys.modules["frappe.utils"] = utils
# the real road_events / road_limits import much more of frappe; give work_zones only what it uses from them
road_events = types.ModuleType("fleet_bridge.road_events")
road_events._field = lambda fieldname, label, fieldtype, **extra: dict(fieldname=fieldname, label=label, fieldtype=fieldtype, **extra)
road_events._now = lambda: NOW[0]
road_events._now_str = lambda: NOW[0].strftime("%Y-%m-%d %H:%M:%S")
road_events._require_manager = lambda: None
road_limits = types.ModuleType("fleet_bridge.road_limits")
road_limits.PERMIT = "Fleet Permit Route"
road_limits._points = lambda keys=None: []
dispatch = types.ModuleType("fleet_bridge.notification_dispatch")
dispatch.recipients = lambda: ["manager@x"]
pbs_events = types.ModuleType("fleet_bridge.pbs_events")
pbs_events.feed_status = lambda: {"last_import": None, "stale": True}
sys.path.insert(0, str(PKG))
import fleet_bridge  # noqa: E402
from fleet_bridge import limits_core, work_zones_core  # noqa: E402


def _resolve(routes, points=None, cache=None):
    lines = limits_core.parse_route_lines(routes)
    ranges = {k: [(lo, hi)] for k, v in lines.items() for s in v["sections"]
              for lo, hi in [tuple(sorted(limits_core._km_point(p) for p in (s[0], s[-1])))] if None not in (lo, hi)}
    return lines, ranges, []


road_limits._resolve = _resolve
sys.modules.update({"fleet_bridge.road_events": road_events, "fleet_bridge.road_limits": road_limits,
                    "fleet_bridge.notification_dispatch": dispatch, "fleet_bridge.pbs_events": pbs_events})
fleet_bridge.road_events, fleet_bridge.road_limits = road_events, road_limits
from fleet_bridge import work_zones as wz  # noqa: E402

assert work_zones_core is wz.core


def new_zone(**values):
    doc = ZoneDoc(title="台61線改善工程", active=1, **values)
    wz.validate_zone(doc)
    return doc


def save(doc, **changes):
    """Edit an existing zone the way the form does: values changed, then validate against the stored copy."""
    before = ZoneDoc({k: v for k, v in doc.items() if k != "_before"})
    doc = ZoneDoc(before, **changes)
    doc["_before"] = before
    wz.validate_zone(doc)
    doc.pop("_before")
    return doc


class FormTests(unittest.TestCase):
    def test_paste_fills_fields(self):
        doc = new_zone(notice_text=THB)
        self.assertEqual((doc.road, doc.direction, doc.km_start, doc.km_end), ("台61", "雙向", 214.0, 216.4))
        self.assertEqual((doc.start_date, doc.end_date), (date(2026, 3, 2), date(2026, 12, 11)))
        self.assertEqual((doc.daily_start, doc.daily_end, doc.notice_impact, doc.notice_pending), ("08:00", "17:00", "等同封閉", 1))

    def test_typed_values_win_on_new_and_edit(self):
        doc = new_zone(notice_text=THB, km_start=214.5, km_end=215.0)
        self.assertEqual((doc.km_start, doc.km_end), (214.5, 215.0))
        doc = save(doc, notice_text=THB.replace("12月11日", "12月31日"), daily_end="16:00")
        self.assertEqual(doc.end_date, date(2026, 12, 31))   # the new notice extends the period
        self.assertEqual(doc.daily_end, "16:00")             # typed in the same save: kept

    def test_today_notice(self):
        doc = new_zone(notice_text=THB)
        doc = save(doc, today_text="台61線南下214K至215K外側車道施工，09:00~15:00")
        self.assertEqual((doc.today_date, doc.today_start, doc.today_end, doc.today_impact), ("2026-06-01", "09:00", "15:00", "等同封閉"))
        self.assertEqual((doc.km_start, doc.km_end), (214.0, 216.4))
        doc = save(doc, today_text="台61線南下214K內側車道施工，10:00~12:00")
        self.assertEqual(json.loads(doc.prev_today_json)["today_impact"], "等同封閉")
        self.assertEqual(doc.today_impact, "無影響")

    def test_award_only(self):
        doc = new_zone(award_text="標案案號：114070090 台61線214K+102高架橋等4座橋梁補強工程")
        self.assertEqual((doc.case_no, doc.road, doc.km_start), ("114070090", "台61", 214.102))

    def test_rejects(self):
        with self.assertRaises(Throw):
            new_zone()
        with self.assertRaises(Throw):
            new_zone(notice_text=THB, daily_start="8點")
        with self.assertRaises(Throw):
            new_zone(start_date="2026-05-01", end_date="2026-04-01")
        self.assertEqual(new_zone(road="臺17線", start_date="2026-05-01").road, "台17")


class JudgeTests(unittest.TestCase):
    def setUp(self):
        STORE.clear(), ALERTS.clear(), PERMITS.clear()
        NOW[0] = datetime(2026, 6, 1, 10, 0)
        PERMITS.append({"name": "P1", "permit_no": "30B0001", "plate": "TRK-0001", "routes": "台61｜200K－230K",
                        "valid_until": "2027-01-01"})
        doc = new_zone(notice_text=THB)
        doc.name = "Z1"
        STORE["Z1"] = doc

    def test_alert_once_then_on_change(self):
        wz.evaluate("Z1")
        z = STORE["Z1"]
        self.assertEqual((z.status_stage, z.status_impact, z.permit_count), ("施工中", "等同封閉", 1))
        self.assertEqual(len(ALERTS), 1)
        self.assertIn("曳引車等同封閉", ALERTS[0]["title"])
        self.assertIn("30B0001（TRK-0001）", ALERTS[0]["description"])
        wz.evaluate("Z1")
        NOW[0] = datetime(2026, 6, 1, 22, 0)    # outside hours: shown as unknown, but no new alert
        wz.evaluate("Z1")
        self.assertEqual(STORE["Z1"].status_label, "施工期間，現在在公告時段外")
        self.assertEqual(len(ALERTS), 1)
        PERMITS.append({"name": "P2", "permit_no": "30B0002", "plate": "", "routes": "台61", "valid_until": None})
        wz.evaluate("Z1")
        self.assertEqual(len(ALERTS), 2)

    def test_off_route_expired_and_ended(self):
        PERMITS[0]["routes"] = "台61｜300K－305K"
        wz.evaluate("Z1")
        self.assertEqual((STORE["Z1"].permit_count, len(ALERTS)), (0, 0))
        PERMITS[0].update(routes="台61", valid_until="2026-05-01")
        wz.evaluate("Z1")
        self.assertEqual(len(ALERTS), 0)
        PERMITS[0]["valid_until"] = None
        NOW[0] = datetime(2026, 12, 20, 10)
        wz.evaluate("Z1")
        self.assertEqual((STORE["Z1"].status_stage, len(ALERTS)), ("已結束", 0))

    def test_scheduler_once_a_day_after_five(self):
        NOW[0] = datetime(2026, 6, 2, 4, 59)
        wz.scheduler_tick()
        self.assertEqual(len(ALERTS), 0)
        NOW[0] = datetime(2026, 6, 2, 5, 0)
        wz.scheduler_tick()
        self.assertEqual(len(ALERTS), 1)
        STORE["Z1"].notified_key = ""
        wz.scheduler_tick()                       # same day: not run again
        self.assertEqual(len(ALERTS), 1)

    def test_overview(self):
        wz.evaluate("Z1")
        STORE["Z1"].update(permits_json=json.dumps([{"permit_no": "30B0001"}]))
        out = wz.work_zones_overview()
        self.assertEqual(out["zones"][0]["place"], "台61 雙向 214–216.4K")
        self.assertEqual(out["zones"][0]["status"]["stage"], "施工中")


if __name__ == "__main__":
    unittest.main()
