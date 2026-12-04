"""Market-local SQLite archive. Invoked by the server with validated observations or item IDs."""
import bisect
import json
import math
import sqlite3
from contextlib import closing
import sys
import time
from itertools import groupby

HOUR = 3600
KEEP_HOURS = 28 * 24
MAX = (1 << 53) - 1

# Full and targeted scans (4 and 5) archive the value of every listed unit.
# For a sale, compare with the lowest unit buyout in that exact observation.
# Blizzard, Broker and TSM already supply a unit quote. A legacy single listing
# also has an unambiguous unit price even if its ladder was never recorded.
SALE_UNIT = """CASE WHEN p.source IN (4,5) THEN
    CASE WHEN (p.at,p.source) = (d.at,d.source) THEN
        CASE WHEN d.lots IS NOT NULL THEN
            1.0 * json_extract(d.lots,'$[0][1]') / json_extract(d.lots,'$[0][2]')
        WHEN d.listings=1 OR d.available=1 THEN p.unit END
    END ELSE p.unit END"""

SCHEMA = """
CREATE TABLE IF NOT EXISTS prices (
 item INTEGER, hour INTEGER, at INTEGER, source INTEGER, unit REAL,
 PRIMARY KEY(item,hour)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS prices_hour ON prices(hour);
CREATE TABLE IF NOT EXISTS depth (
 item INTEGER, hour INTEGER, at INTEGER, source INTEGER, available INTEGER, lots TEXT, listings INTEGER,
 PRIMARY KEY(item,hour)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS depth_hour ON depth(hour);
CREATE TABLE IF NOT EXISTS sale_edits(hour INTEGER PRIMARY KEY, revision INTEGER NOT NULL);

"""

# A changed open hour cannot invalidate forecasts until it closes. Historical
# corrections, including a backfilled full scan, invalidate their hour immediately.
for table, changed in (("prices", "OLD.unit != NEW.unit"),
                       ("depth", "(OLD.at,OLD.source,OLD.available) IS NOT (NEW.at,NEW.source,NEW.available)")):
    for event, condition in (("INSERT", ""), ("UPDATE", "WHEN " + changed)):
        SCHEMA += f"""
        CREATE TRIGGER IF NOT EXISTS sale_{table}_{event} AFTER {event} ON {table} {condition}
        BEGIN
          INSERT INTO sale_edits VALUES (NEW.hour,1)
            ON CONFLICT(hour) DO UPDATE SET revision=revision+1;
        END;
        """

# Existing archives already have the original triggers. Also invalidate a fit if
# a correction changes the winning source or its price ladder at the same mean.
for table, columns, changed in [
    ("prices", "at,source", "(OLD.at,OLD.source) IS NOT (NEW.at,NEW.source)"),
    ("depth", "lots,listings", "(OLD.lots,OLD.listings) IS NOT (NEW.lots,NEW.listings)"),
]:
    SCHEMA += f"""
        CREATE TRIGGER IF NOT EXISTS sale_quote_{table} AFTER UPDATE OF {columns} ON {table}
        WHEN {changed} BEGIN
          INSERT INTO sale_edits VALUES (NEW.hour,1)
            ON CONFLICT(hour) DO UPDATE SET revision=revision+1;
        END;
    """


def store(db, samples, first):
    # At equal times the scanner's source precedence decides. A repeat replaces the
    # same row, so rereading a saved snapshot never contributes an extra day.
    db.execute("DELETE FROM sale_edits WHERE hour < ?", (first,))
    prices, depth = [], []
    for item, at, source, total, units, available, lots, *counts in samples:
        hour = at // HOUR
        if hour < first:
            continue
        if total and units:
            prices.append((item, hour, at, source, total / units))
        if available is not None:
            depth.append((item, hour, at, source, available,
                          json.dumps(lots, separators=(",", ":")) if lots else None,
                          counts[0] if counts else (0 if available == 0 else None)))
    for table, rows, values in (("prices", prices, "unit=excluded.unit"),
                                ("depth", depth, "available=excluded.available,lots=excluded.lots,listings=excluded.listings")):
        db.execute(f"DELETE FROM {table} WHERE hour < ?", (first,))
        if rows:
            params = ",".join("?" for _ in rows[0])
            db.executemany(f"INSERT INTO {table} VALUES ({params}) ON CONFLICT(item,hour) DO UPDATE SET "
                           f"at=excluded.at,source=excluded.source,{values} "
                           f"WHERE (excluded.at,excluded.source) >= ({table}.at,{table}.source)", rows)


def budget(lots, available, need, floor, price):
    if available is not None and need > available:
        return None
    if not lots:
        return None if price is None or price * need > MAX else math.ceil(price * need)
    # The archive stores the same ordered cumulative price levels as the dashboard.
    levels = json.loads(lots)
    rank = max(need, (available * floor + 99) // 100)
    _, total, size = levels[bisect.bisect_left(levels, [rank])][:3]
    value = (need * total + size - 1) // size
    return value if value <= MAX else None


def fetch(db, query, first, last):
    result = {}
    coverage = {hour: (at, source) for hour, at, source in db.execute(
        "SELECT hour,at,source FROM depth WHERE item=0 AND hour BETWEEN ? AND ?", (first, last))}
    for item, need in query["items"]:
        key = (item, first, last)
        prices = dict(db.execute("SELECT hour,unit FROM prices WHERE item=? AND hour BETWEEN ? AND ?", key))
        depths = {hour: (at, source, available, lots) for hour, at, source, available, lots in db.execute(
            "SELECT hour,at,source,available,lots FROM depth WHERE item=? AND hour BETWEEN ? AND ?", key)}
        rows = []
        for hour in sorted(prices.keys() | depths.keys() | coverage.keys()):
            at, source, available, lots = depths.get(hour, (0, 0, None, None))
            if coverage.get(hour, (0, 0)) > (at, source):
                available, lots = 0, None
            unit = prices.get(hour)
            if available == 0:
                rows.append([hour * HOUR, None, None])
                continue
            purchase = (budget(lots, available, need, query["floor"], unit)
                        if query["floor"] is not None else (None if unit is None or need * unit > MAX else math.ceil(need * unit)))
            rows.append([hour * HOUR, unit, purchase])
        result[item] = rows
    return dict(days=28, timezone="Etc/GMT+8", timezone_label="PST", items=result)


def archive(db, items, first, last):
    """One sparse market read. Complete-scan empty hours are shared by all items."""
    db.execute("CREATE TEMP TABLE selected(id INTEGER PRIMARY KEY)")
    db.executemany("INSERT INTO selected VALUES (?)", ((item,) for item in items))
    coverage = {h: (at, src) for h, at, src in db.execute(
        "SELECT hour,at,source FROM depth WHERE item=0 AND hour BETWEEN ? AND ?", (first, last))}
    samples = {}
    # Identical price ladders are common across hourly checks. Keep each ladder once per item.
    levels_by_item, ladder_indices = {}, {}
    for item, hour, unit, sale in db.execute(
            f"""SELECT p.item,p.hour,p.unit,{SALE_UNIT} FROM selected JOIN prices p ON p.item=id
                LEFT JOIN depth d ON (d.item,d.hour)=(p.item,p.hour) WHERE p.hour BETWEEN ? AND ?""",
            (first, last)):
        row = [hour*HOUR, unit, None, None, None]
        # Optional slot 7 overrides the unit quote for auction proceeds and backtests.
        if sale != unit:
            row.extend([None, None, sale])
        samples.setdefault(item, {})[hour] = row
    for item, hour, at, source, units, lots, listings in db.execute(
            "SELECT item,hour,at,source,available,lots,listings FROM selected JOIN depth ON item=id "
            "WHERE hour BETWEEN ? AND ?", (first, last)):
        row = samples.setdefault(item, {}).setdefault(hour, [hour*HOUR, None, None, None, None])
        if coverage.get(hour, (0, 0)) > (at, source):
            units, lots, listings = 0, None, 0
            at, source = coverage[hour]
        index = None
        if lots:
            indices = ladder_indices.setdefault(item, {})
            books = levels_by_item.setdefault(item, [])
            if lots not in indices:
                indices[lots] = len(books)
                books.append(json.loads(lots))
            index = indices[lots]
        row[2:7] = [units, 0 if units == 0 else listings, index, at, source]
    for hours in samples.values():
        for hour, row in hours.items():
            if hour in coverage and row[2] is None:
                row[5:7] = coverage[hour]
                row[2] = 0
            if row[2] == 0:
                row[1:5] = [None, 0, 0, None]
    # The daily brief can reuse closed days when only today's listings are updated.
    midnight_pst = (last - 8) // 24 * 24 + 8
    closed_edits = list(db.execute("SELECT hour,revision FROM sale_edits WHERE hour>=? AND hour<? ORDER BY hour",
                                   (midnight_pst - 27 * 24, midnight_pst)))
    return {"closed_edits": closed_edits, "coverage": sorted(h*HOUR for h in coverage), "level_books": levels_by_item,
            "coverage_depth": [[h*HOUR, *observation] for h, observation in sorted(coverage.items())],
            "items": {item: [row for hour, row in sorted(hours.items())
                             if row[2] != 0 or tuple(row[5:7]) != coverage.get(hour)] for item, hours in samples.items()}}


def migrate(db):
    db.executescript(SCHEMA)
    if "listings" not in {col[1] for col in db.execute("PRAGMA table_info(depth)")}:
        # An archive made before counts were recorded still knows its prices and listed units.
        db.execute("BEGIN IMMEDIATE")
        if "listings" not in {col[1] for col in db.execute("PRAGMA table_info(depth)")}:
            db.execute("ALTER TABLE depth ADD COLUMN listings INTEGER")
        db.commit()


def sale_history(db, hour):
    """Stream one item's eligible quotes per line, using the source's observation hour."""
    rows = db.execute(f"""
        SELECT p.item, p.hour, {SALE_UNIT}, p.source FROM prices p
        LEFT JOIN depth d ON d.item=p.item AND d.hour=p.hour
        LEFT JOIN depth coverage ON coverage.item=0 AND coverage.hour=p.hour
        WHERE p.hour >= ? AND p.hour < ? AND p.unit > 0
          AND (d.available IS NULL OR d.available > 0)
          AND (coverage.at IS NULL OR (d.at,d.source) >= (coverage.at,coverage.source))
        ORDER BY p.item,p.hour
    """, (hour - KEEP_HOURS, hour))
    for item, group in groupby(rows, key=lambda row: row[0]):
        quotes = []
        for _, h, unit, source in group:
            if unit is not None:
                quotes.append((h, unit))
                last_source = source
        if quotes:
            yield item, quotes, last_source


def main():
    mode, path = sys.argv[1:]
    payload = json.load(sys.stdin)
    end = int(time.time()) // HOUR
    first = end - KEEP_HOURS + 1
    with closing(sqlite3.connect(path, timeout=10)) as db, db:
        migrate(db)
        if mode == "record":
            store(db, payload, first)
        else:
            db.execute("BEGIN")
            if mode == "sale-history":
                hour, previous = payload
                revisions = list(db.execute("SELECT hour,revision FROM sale_edits WHERE hour>=? AND hour<? ORDER BY hour",
                                            (hour-KEEP_HOURS, hour)))
                signature = [hour, *[list(pair) for pair in revisions]]
                print(json.dumps(signature, separators=(",", ":")))
                if signature == previous:
                    return
                for series in sale_history(db, hour):
                    print(json.dumps(series, separators=(",", ":")))
                return
            elif mode == "archive":
                data = archive(db, payload, first, end)
            else:
                data = fetch(db, payload, first, end)
            json.dump(data, sys.stdout, separators=(",", ":"))


if __name__ == "__main__":
    main()
