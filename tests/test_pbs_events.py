"""Offline checks for the 警廣 feed: pbs_core on a real sample, and pbs_events.ingest with an in-memory frappe stub.
Run: python -I tests/test_pbs_events.py   (from the repository root)
The fixture is 62 rows of the public feed (data.gov.tw 15221, 政府資料開放授權條款第1版) fetched on 2026-12-03."""
import copy
import json
import sys
import types
import unittest
from datetime import date, datetime
from pathlib import Path

PKG = Path(__file__).resolve().parents[1] / "src" / "apps" / "fleet_bridge"
SAMPLE = json.loads((Path(__file__).resolve().parent / "fixtures" / "pbs_sample_20261203.json").read_text(encoding="utf-8"))
NOW = [datetime(2026, 12, 3, 14, 0)]


class Throw(Exception):
    pass


class _dict(dict):
    __getattr__ = dict.get

    def __setattr__(self, key, value):
        self[key] = value


class Meta:
    def get_label(self, field):
        return field


TABLES = {"Fleet PBS Report": {}, "Fleet Work Zone": {}}
DEFAULTS, ALERTS, PERMITS, ERRORS = {}, [], [], []
SAVEPOINTS = {}
SINGLES = {}


class ZoneDoc(_dict):
    meta = Meta()

    def is_new(self):
        return self.get("_before") is None

    def get_doc_before_save(self):
        return self.get("_before")

    def set(self, key, value):
        self[key] = value

    def update(self, values):
        dict.update(self, values)
        return self

    def _run(self):
        wz.validate_zone(self)
        self.pop("_before", None)
        TABLES["Fleet Work Zone"][self.name] = _dict({k: v for k, v in self.items()})
        wz.zone_on_update(self)

    def insert(self, **kw):
        self.name = self.get("name") or f"WZ{len(TABLES['Fleet Work Zone']) + 1:04d}"
        self["_before"] = None
        self._run()
        return self

    def save(self, **kw):
        self["_before"] = _dict(TABLES["Fleet Work Zone"][self.name])
        self._run()
        return self


def _match(row, filters):
    for key, cond in (filters or {}).items():
        value = row.get(key)
        if isinstance(cond, list):
            op, arg = cond
            if op == "in" and value not in arg:
                return False
            if op == "<" and not (value is not None and str(value) < str(arg)):
                return False
        elif value != cond:
            return False
    return True


def make_frappe():
    f = types.ModuleType("frappe")
    f._dict = _dict
    f.session = _dict(user="Administrator")
    f.get_roles = lambda: ["System Manager"]
    f.PermissionError = Throw
    f.flags = _dict()
    f.throw = lambda msg, exc=Throw: (_ for _ in ()).throw(exc(msg))
    f.whitelist = lambda **kw: (lambda fn: fn)
    f.log_error = lambda **kw: ERRORS.append(kw)

    def get_doc(doctype, name=None):
        if isinstance(doctype, dict):
            if doctype.get("doctype") == "Notification Log":
                ALERTS.append(doctype)
                return types.SimpleNamespace(insert=lambda **kw: None)
            return ZoneDoc(doctype)
        return ZoneDoc(copy.deepcopy(TABLES[doctype][name]))
    f.get_doc = get_doc

    def get_all(doctype, filters=None, fields=None, pluck=None, **kw):
        if doctype == "Fleet Permit Route":
            return [_dict(p) for p in PERMITS]
        rows = [_dict(dict(r, name=n)) for n, r in TABLES.get(doctype, {}).items() if _match(r, filters)]
        return [r[pluck] for r in rows] if pluck else rows
    f.get_all = get_all
    f.delete_doc = lambda doctype, name, **kw: TABLES[doctype].pop(name)

    class DB:
        exists = staticmethod(lambda doctype, name=None: True)
        commit = staticmethod(lambda: None)
        get_default = staticmethod(lambda k: DEFAULTS.get(k))
        get_single_value = staticmethod(lambda doctype, field: SINGLES.get(field))
        set_default = staticmethod(lambda k, v: DEFAULTS.__setitem__(k, v))

        @staticmethod
        def savepoint(name):
            SAVEPOINTS[name] = copy.deepcopy(TABLES)

        @staticmethod
        def rollback(save_point=None):
            TABLES.update(copy.deepcopy(SAVEPOINTS[save_point]))

        @staticmethod
        def set_value(doctype, name, field, value=None, update_modified=True):
            values = field if isinstance(field, dict) else {field: value}
            TABLES[doctype][name].update(values)

        @staticmethod
        def get_value(doctype, name, field):
            return TABLES[doctype][name].get(field)

        @staticmethod
        def bulk_insert(doctype, columns, values):
            for v in values:
                TABLES[doctype][v[0]] = _dict(zip(columns, v))

        @staticmethod
        def sql(query, values=None):
            if query.startswith("update"):
                stamp, names = values
                for n in names:
                    TABLES["Fleet PBS Report"][n]["last_seen"] = stamp
                return []
            counts = {}
            for r in TABLES["Fleet PBS Report"].values():
                counts[r["kind"]] = counts.get(r["kind"], 0) + 1
            return list(counts.items())

        @staticmethod
        def delete(doctype, filters):
            for n in [n for n, r in TABLES[doctype].items() if _match(r, {k: [c[0], c[1].strftime("%Y-%m-%d %H:%M:%S")]
                                                                          for k, c in filters.items()})]:
                TABLES[doctype].pop(n)
    f.db = DB()
    utils = types.ModuleType("frappe.utils")
    utils.escape_html = lambda s: str(s).replace("<", "&lt;").replace(">", "&gt;")
    utils.getdate = lambda v: v.date() if isinstance(v, datetime) else v if isinstance(v, date) else date.fromisoformat(str(v)[:10])
    utils.get_datetime = lambda v: v if isinstance(v, datetime) else datetime.fromisoformat(str(v))
    utils.nowdate = lambda: NOW[0].date().isoformat()
    utils.now_datetime = lambda: NOW[0]
    f.utils = utils
    return f, utils


frappe, utils = make_frappe()
sys.modules["frappe"] = frappe
sys.modules["frappe.utils"] = utils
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
sys.path.insert(0, str(PKG))
import fleet_bridge  # noqa: E402
from fleet_bridge import limits_core  # noqa: E402


def _resolve(routes, points=None, cache=None):
    return limits_core.parse_route_lines(routes), {}, []


road_limits._resolve = _resolve
sys.modules.update({"fleet_bridge.road_events": road_events, "fleet_bridge.road_limits": road_limits,
                    "fleet_bridge.notification_dispatch": dispatch})
from fleet_bridge import pbs_core as core  # noqa: E402
from fleet_bridge import pbs_events as pe  # noqa: E402
from fleet_bridge import work_zones as wz  # noqa: E402


class CoreTests(unittest.TestCase):
    def test_payload(self):
        reports, invalid = core.parse_payload(SAMPLE)
        self.assertEqual((len(reports), invalid), (62, 0))
        with self.assertRaises(ValueError):
            core.parse_payload({"result": SAMPLE["result"][:10]})
        with self.assertRaises(ValueError):
            core.parse_payload([1, 2])

    def test_highway_bureau_notice_becomes_zone(self):
        reports, _ = core.parse_payload(SAMPLE)
        row = next(r for r in reports if "214公里到216.4公里" in r["comment"])
        self.assertEqual(row["road_key"], "台61")
        parsed = core.zone_candidate(row)
        self.assertEqual((parsed["start_date"], parsed["end_date"]), (date(2026, 3, 2), date(2026, 12, 11)))
        self.assertEqual((parsed["km_start"], parsed["km_end"]), (214.0, 216.4))
        self.assertEqual(parsed["lane_impact"], "等同封閉")
        self.assertNotIn("雙向在", core.zone_title(row))

    def test_freeway_and_city_roads(self):
        self.assertEqual(core.normalize({"UID": "x", "areaNm": "中山高速公路-國道１號", "comment": "施工"})["road_key"], "國道1號")
        self.assertEqual(core.normalize({"UID": "x", "areaNm": "臺中市-太平區", "comment": "三民路 施工"})["road_key"], "")
        self.assertIsNone(core.normalize({"areaNm": "x"}))
        row = core.normalize({"UID": "y", "comment": "a<br>b", "x1": "999", "y1": "25"})
        self.assertEqual((row["comment"], row["lat"], row["lon"]), ("a\nb", None, None))

    def test_same_place(self):
        zone = {"road_key": "台61", "km_start": 214.0, "km_end": 216.4}
        self.assertTrue(core.same_place(zone, {"road_key": "台61", "comment": "南下在215公里到216公里之間.外側.施工"}))
        self.assertFalse(core.same_place(zone, {"road_key": "台61", "comment": "南下在230公里.施工"}))
        self.assertFalse(core.same_place(zone, {"road_key": "台17", "comment": "南下在215公里.施工"}))


class BigRoadTests(unittest.TestCase):
    def test_small_streets_dropped_big_roads_kept(self):
        rows = {r["uid"]: r for r in core.parse_payload(copy.deepcopy(SAMPLE))[0]}
        kept = {u for u, r in rows.items() if core.big_road(r)}
        self.assertEqual(len(kept), 49)
        dropped = [rows[u] for u in rows if u not in kept]
        self.assertTrue(all(not r["road_key"] for r in dropped))
        self.assertTrue(all(core.big_road(r) for r in rows.values() if r["road_key"]))

    def test_owner_extra_roads(self):
        row = {"road_key": "", "area": "", "street": "軍功路", "comment": "軍功路往潭子方向松竹路前  外  自來水施工"}
        self.assertFalse(core.big_road(row))
        self.assertTrue(core.big_road(row, core.big_road_names("環中路、軍功路")))

    def test_import_honours_setting(self):
        for t in TABLES.values():
            t.clear()
        DEFAULTS.clear()
        SINGLES["big_city_roads"] = "\n".join(r["street"] or r["comment"][:4] for r in core.parse_payload(copy.deepcopy(SAMPLE))[0])
        status = pe.ingest(copy.deepcopy(SAMPLE))
        SINGLES.clear()
        self.assertEqual(status["small_roads_skipped"], 0)
        self.assertEqual(status["reports"], 62)


class IngestTests(unittest.TestCase):
    def setUp(self):
        for t in TABLES.values():
            t.clear()
        DEFAULTS.clear(), ALERTS.clear(), PERMITS.clear(), ERRORS.clear(), SINGLES.clear()
        NOW[0] = datetime(2026, 12, 3, 14, 0)
        PERMITS.append({"name": "P1", "permit_no": "30B0001", "plate": "TRK-0001", "routes": "台61", "valid_until": None})

    def test_first_import_is_silent_then_changes_alert_once(self):
        status = pe.ingest(copy.deepcopy(SAMPLE))
        self.assertTrue(status["baseline"])
        self.assertEqual(status["reports"], 49)               # 13 of the 62 are lanes / ordinary streets
        self.assertEqual(status["small_roads_skipped"], 13)
        self.assertEqual(status["zones_failed"], 0, ERRORS)
        self.assertGreaterEqual(status["zones_new"], 30)
        self.assertEqual(ALERTS, [])
        zones = list(TABLES["Fleet Work Zone"].values())
        self.assertTrue(all(z["source"] == "警廣" and z["pbs_uid"] for z in zones))
        hit = [z for z in zones if z.get("permit_count")]
        self.assertTrue(hit and all(z["road"] == "台61" for z in hit))
        # same feed again: nothing new, no alerts
        status = pe.ingest(copy.deepcopy(SAMPLE))
        self.assertEqual((status["new_reports"], status["zones_new"], status["zones_updated"]), (0, 0, 0))
        self.assertEqual(ALERTS, [])
        # a new 台61 notice: one summary alert
        feed = copy.deepcopy(SAMPLE)
        feed["result"].append({"UID": "NEW-1", "roadtype": "道路施工", "srcdetail": "公路局雲嘉南區養護工程分局",
                               "areaNm": "(西濱快速)-台61線", "direction": "雙向", "happendate": "2026-12-03",
                               "happentime": "13:00:00.0", "modDttm": "2026-12-03 13:00:00",
                               "comment": "雙向在300公里到301公里之間護欄工程，自115年12月10日起至116年1月20日止，每日8時至17時，封閉外側車道。"})
        status = pe.ingest(feed)
        self.assertEqual(status["zones_new"], 1)
        self.assertEqual(len(ALERTS), 1)
        self.assertIn("警廣施工：1 處施工影響 1 張通行證", ALERTS[0]["title"])
        self.assertIn("預告", ALERTS[0]["description"])

    def test_changed_notice_updates_zone(self):
        pe.ingest(copy.deepcopy(SAMPLE))
        feed = copy.deepcopy(SAMPLE)
        item = next(i for i in feed["result"] if "214公里到216.4公里" in i["comment"])
        item["comment"] = item["comment"].replace("115年12月11日", "115年12月31日")
        item["modDttm"] = "2026-12-03 15:00:00"
        status = pe.ingest(feed)
        self.assertEqual(status["zones_updated"], 1)
        zone = next(z for z in TABLES["Fleet Work Zone"].values() if z["pbs_uid"] == item["UID"])
        self.assertEqual(str(zone["end_date"]), "2026-12-31")
        self.assertIn("115年12月31日", TABLES["Fleet PBS Report"][item["UID"]]["comment"])

    def test_retire_and_status(self):
        pe.ingest(copy.deepcopy(SAMPLE))
        zone = next(iter(TABLES["Fleet Work Zone"].values()))
        zone.update(end_date=None, pbs_last_seen="2026-11-20 10:00:00", active=1)
        old = next(iter(TABLES["Fleet PBS Report"].values()))
        old["last_seen"] = "2026-11-20 10:00:00"
        NOW[0] = datetime(2026, 12, 3, 15, 0)
        feed = copy.deepcopy(SAMPLE)
        feed["result"] = [i for i in feed["result"] if i["UID"] not in (zone["pbs_uid"], old["uid"])]
        status = pe.ingest(feed)
        self.assertEqual(TABLES["Fleet Work Zone"][zone["name"]]["active"], 0)
        self.assertGreaterEqual(status["zones_switched_off"], 1)
        self.assertNotIn(old["uid"], TABLES["Fleet PBS Report"])
        NOW[0] = datetime(2026, 12, 3, 19, 0)
        self.assertTrue(pe.feed_status()["stale"])

    def test_import_file_only_from_drop_dir(self):
        with self.assertRaises(ValueError):
            pe.import_file("/etc/passwd")
        with self.assertRaises(ValueError):
            pe.import_file("/tmp/../etc/fleet-pbs-x.json")


if __name__ == "__main__":
    unittest.main()
