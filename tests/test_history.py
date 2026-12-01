import importlib.util
import sqlite3
from contextlib import closing
import unittest
from pathlib import Path

module = importlib.util.spec_from_file_location(
    "price_archive", Path(__file__).resolve().parents[1] / "src/service/history.py")
history = importlib.util.module_from_spec(module)
module.loader.exec_module(history)


def sale_quotes(db, hour):
    return {item: quotes for item, quotes, _ in history.sale_history(db, hour)}


class HourlyArchiveTests(unittest.TestCase):
    def test_sale_floor_uses_matching_stacks_and_preserves_checked_average(self):
        with closing(sqlite3.connect(":memory:")) as db, db:
            history.migrate(db)
            t = 10 * 3600
            scan = (1,t,5,10005,3,3,[[2,5,2],[3,10000,1]],2)
            history.store(db,[scan, (2,t,4,10005,3,3,[],2), (3,t,4,5,2,2,[],1)],0)
            self.assertEqual(sale_quotes(db,11),{1:[(10,2.5)],3:[(10,2.5)]})
            self.assertEqual(history.fetch(db,{"items":[[1,1]],"floor":None},10,10)["items"][1][0][1],3335)
            points = history.archive(db,[1,2,3],10,10)["items"]
            self.assertEqual(points[1][0][7],2.5)
            self.assertIsNone(points[2][0][7])
            # A corrected ladder can have the same total, timestamp and quantity.
            before = db.execute("SELECT revision FROM sale_edits WHERE hour=10").fetchone()
            history.store(db,[(1,t,5,10005,3,3,[[2,7,2],[3,9998,1]],2)],0)
            self.assertNotEqual(db.execute("SELECT revision FROM sale_edits WHERE hour=10").fetchone(),before)
            self.assertEqual(sale_quotes(db,11)[1],[(10,3.5)])
            # A newer price-only feed must use its own scalar, never the older scan's floor.
            history.store(db,[(1,t+1,2,700,1,None,[])],0)
            self.assertEqual(next(history.sale_history(db,11)),(1,[(10,700)],2))

    def test_retention_repeated_snapshots_source_priority_and_coverage(self):
        with closing(sqlite3.connect(":memory:")) as db, db:
            db.executescript(history.SCHEMA)
            h = 3600
            def record(samples, first=10):
                history.store(db, samples, first)
            def quote(need=1):
                return history.fetch(db, {"items": [[1, need]], "floor": 0}, 10, 20)["items"][1]
            # Latest observed scalar and latest order book may come from different sources.
            record([(1, 10*h, 3, 7, 2, 4, [[4, 7, 2]]),
                    (1, 10*h+3, 2, 80, 1, None, []),
                    (1, 10*h+3, 1, 90, 1, None, [])])
            self.assertEqual(quote(3), [[10*h, 80, 11]])
            self.assertEqual(quote(5), [[10*h, 80, None]])
            # A full scan includes items absent from the auction house.
            record([(0, 10*h+5, 4, 0, 0, 0, []), (0, 11*h, 4, 0, 0, 0, [])])
            self.assertEqual(quote(), [[10*h, None, None], [11*h, None, None]])
            later = (1, 10*h+5, 5, 4, 1, 1, [[1, 4, 1]])
            record([later, later])
            self.assertEqual(quote()[0], [10*h, 4, 4])
            record([(1, 9*h, 5, 1, 1, None, [])], first=11)
            self.assertEqual(db.execute("SELECT count(*) FROM prices").fetchone()[0], 0)
            self.assertEqual(quote(), [[11*h, None, None]])

    def test_sale_history_deduplicates_and_excludes_open_hours(self):
        with closing(sqlite3.connect(":memory:")) as db, db:
            db.executescript(history.SCHEMA)
            hour = 300
            def quote(item, h, price, second=0):
                return (item, h*3600+second, 4, price, 1, 1, [[1,price,1]])
            samples = [quote(1, h, 20) for h in range(hour-5, hour-1)]
            samples += [quote(1,hour-1,2000), quote(1,hour,5000),
                        quote(1,hour-169,4000), quote(2,hour-2,10), quote(2,hour-1,20)]
            # Repeated scans in one hour replace the observation. Only one vote survives.
            samples += [quote(1,hour-1,3000,s) for s in range(1,6)]
            history.store(db,samples,0)
            self.assertEqual(sale_quotes(db,hour)[1][-1], (hour-1,3000))
            self.assertEqual(len(sale_quotes(db,hour)[1]), 6)
            history.store(db,[quote(1,hour,100,1), quote(1,hour+1,100)],0)
            self.assertEqual(sale_quotes(db,hour+2)[1][-2:], [(hour,100), (hour+1,100)])
            self.assertEqual(sale_quotes(db,hour+1+history.KEEP_HOURS+1), {})

    def test_sale_history_window_and_sold_out_hours(self):
        with closing(sqlite3.connect(":memory:")) as db, db:
            db.executescript(history.SCHEMA)
            hour = 300
            history.store(db, [(1,h*3600,3,p,1,1,[[1,p,1]]) for h,p in
                               [(131,1),(132,10),(133,20),(134,30),(135,1000),(136,3000)]],0)
            history.store(db,[(0,135*3600+5,4,0,0,0,[]),(1,136*3600+5,4,0,0,0,[])],0)
            self.assertEqual(sale_quotes(db,hour)[1], [(131,1),(132,10),(133,20),(134,30)])
            self.assertEqual(sale_quotes(db,134+history.KEEP_HOURS+1), {})

    def test_sale_cache_tracks_closed_hour_corrections_and_coverage(self):
        with closing(sqlite3.connect(":memory:")) as db, db:
            history.migrate(db)
            def revisions():
                return list(db.execute("SELECT hour,revision FROM sale_edits WHERE hour<12 ORDER BY hour"))
            sample = (1, 36000, 3, 10, 1, 1, [])
            history.store(db, [sample], 0)
            saved = revisions()
            history.store(db, [sample,(1,12*3600,3,90,1,1,[])], 0)
            self.assertEqual(revisions(),saved)
            history.store(db, [(1,36001,3,30,1,1,[])], 0)
            self.assertNotEqual(revisions(),saved)
            saved = revisions()
            history.store(db, [(0,36002,4,0,0,0,[])], 0)
            self.assertNotEqual(revisions(),saved)
            self.assertEqual(list(history.sale_history(db,12)),[])

    def test_archived_counts_migrate_and_retain_unknowns(self):
        old_schema = history.SCHEMA.replace("lots TEXT, listings INTEGER", "lots TEXT")
        with closing(sqlite3.connect(":memory:")) as db, db:
            db.executescript(old_schema)
            db.execute("INSERT INTO depth VALUES(1,10,36000,4,12,NULL)")
            db.commit()
            history.migrate(db)
            history.store(db, [(2,36000,4,80,4,4,[[4,20,1]],1),
                               (0,39600,4,0,0,0,[],0),
                               (1,43200,2,100,1,None,[],None)],10)
            data = history.archive(db,[1,2],10,12)
            self.assertEqual(data["coverage"],[39600])
            self.assertEqual(data["coverage_depth"],[[39600,39600,4]])
            self.assertEqual(data["items"][1], [[36000,None,12,None,None,36000,4],[43200,100.,None,None,None]])
            self.assertEqual(data["items"][2], [[36000,20.,4,1,0,36000,4]])
            self.assertEqual(data["level_books"][2], [[[4,20,1]]])

    def test_complete_scan_and_later_targeted_empty_keep_their_scan_identity(self):
        with closing(sqlite3.connect(":memory:")) as db, db:
            db.executescript(history.SCHEMA)
            history.store(db, [(0,36010,4,0,0,0,[]), (1,36012,5,0,0,0,[]),
                              (2,36001,3,10,1,1,[[1,10,1]])], 10)
            data = history.archive(db, [1,2],10,10)
            self.assertEqual(data["coverage_depth"], [[36000,36010,4]])
            self.assertEqual(data["items"][1], [[36000,None,0,0,None,36012,5]])
            self.assertEqual(data["items"][2], [])
