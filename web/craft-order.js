"use strict";

function craftOrderModel(item, route, settings, book = listingBook) {
  route = route.baseRoute || route;
  return {
    itemId:item.id, routeId:routeKey(item,route), order: true,
    settings, destroys: destroys(route),
    chained: !!route.stages?.length,
    target: AuctionMath.scalar.default_target(route.quantity, settings.batch),
    yield: craftYield(item, route, settings),
    lines: route.inputs.map((line) => {
      const entry = book.get(line.id);
      return {
        id: line.id,
        name: line.name,
        quantity: line.quantity,
        max_stack: line.max_stack || settings.stack,
        bound: line.source === "bound" || entry?.auctionable === false,
        vendor:
          entry?.vendor_buy ??
          (line.source === "vendor" ? line.unit_cost : null),
      };
    }),
  };
}

// The optimizer always uses market books, independently of the batch preview's price basis.
function optimizerModel(item, route, settings, bankroll, book = listingBook) {
  return {...craftOrderModel(item,route,settings,book),optimize:true,bankroll};
}

function orderInputTable(lines) {
  return lines
    .map((line) => {
      const snapshot = line.snapshot;
      let market = "Awaiting listings";
      if (line.bound) market = "Bound item";
      else if (snapshot === null) market = "No recorded snapshot";
      else if (snapshot) {
        market =
          snapshot.available.toLocaleString() +
          " units · " +
          esc(snapshot.source) + (snapshot.stale ? " · Stale" : "") +
          "<br><small>" +
          esc(timestamp(snapshot.observed_at)) +
          "</small>";
        if (line.expired) market += "<br>Excluded from the recommended order";
        else if (snapshot.lots.length) {
          const low = AuctionMath.call("lowest", snapshot.lots);
          market += "<br>From " + money(low) + " per unit";
        } else if (snapshot.available) market += "<br>Stack prices unavailable";
      }
      return (
        "<tr><td>" +
        esc(line.name) +
        "</td><td>" +
        line.quantity.toLocaleString() +
        "</td><td>" +
        market +
        "</td><td>" +
        money(line.vendor) +
        "</td></tr>"
      );
    })
    .join("");
}

function resolveOrderListings(model, show, book = listingBook) {
  const lines = model.lines;
  const sales = model.optimize && model.yield.marketSale ? model.yield.saleItems : [];
  const inputs = lines.map(line => {
    const snapshot = line.bound ? null : book.get(line.id)?.listing_snapshot ?? null;
    return {...line, snapshot, expired: model.optimize && snapshot?.stale === true};
  });
  if (show) $("sim-inputs").innerHTML = orderInputTable(inputs);
  if (model.optimize && model.yield.marketSale) {
    model.yield.refreshSale = true;
    model.yield.saleItems = sales.map(line => ({
      ...line, unit_cost: book.get(line.id)?.sale_average?.unit ?? null,
      spread_pct: book.get(line.id)?.sale_average?.spread_pct ?? null,
    }));
    if (show) $("sim-sales").textContent = "Auction sale estimates · " + sales.map(line => {
      const average = book.get(line.id)?.sale_average;
      return line.name + " · " + (average ? money(average.unit) + " sale forecast (" +
        average.hours + " sampled hours)" + (lastSaleQuote(average) ? " · " + lastSaleQuote(average) : "") : "Waiting for three completed hourly observations");
    }).join(" | ");
  }
  const unknown = inputs.filter(
    (line) =>
      line.vendor == null &&
      (line.bound ||
        !line.snapshot || line.expired ||
        (line.snapshot.available > 0 && !line.snapshot.lots.length)),
  );
  if (unknown.length) {
    const missing = unknown
      .filter((line) => !line.bound)
      .map((line) => line.name);
    const bound = unknown.filter((line) => line.bound).map((line) => line.name);
    throw Error(
      [
        missing.length
          ? (model.optimize ? "Fresh" : "Recorded") + " stack prices needed for " +
            missing.join(", ") +
            ". Upload an auction scan or refresh Blizzard listings."
          : "",
        bound.length
          ? "This plan requires bound reagents with no purchase source: " +
            bound.join(", ") +
            "."
          : "",
      ]
        .filter(Boolean)
        .join(" "),
    );
  }
  return inputs.map(({ snapshot, expired, ...line }) => ({
    ...line,
    lots: expired ? [] : snapshot?.lots || [],
  }));
}

function orderResults(result, trials, lines) {
  const stats = [
    ["Finished pieces wanted", result.target.toLocaleString()],
    [
      "Reagents at recorded listings (" +
        result.plannedRuns.toLocaleString() +
        " planned casts)",
      result.current == null ? "Insufficient stock" : money(result.current),
    ],
    [
      "Trials with enough reagents",
      result.filled.toLocaleString() +
        " / " +
        trials.toLocaleString() +
        " (" +
        result.fillPercent.toFixed(1) +
        "%)",
    ],
    [
      "Mean casts to reach target",
      result.runs.toLocaleString(undefined, { maximumFractionDigits: 2 }),
    ],
  ];
  let html = simulationStats(stats);
  if (result.filled) {
    html +=
      "<h3>Reagent cost for filled orders</h3>" +
      simulationStats([
        ["Median cost", money(result.median)],
        ["Mean cost", money(result.average)],
        ["Middle 90% of costs", money(result.p5) + " – " + money(result.p95)],
        ["95th-percentile budget", money(result.budget95)],
      ]) +
      simulationDistribution(result);
  } else {
    html += "<p>No trial could fill this order.</p>";
  }
  const shortages = lines.flatMap((line, i) =>
    result.shortages[i]
      ? [
          [
            line.name,
            result.shortagePercent[i].toFixed(1) + "% of trials",
          ],
        ]
      : [],
  );
  if (shortages.length)
    html += "<h3>Reagent shortages</h3>" + simulationStats(shortages);
  return html;
}

function craftCount(order) {
  return order.casts.toLocaleString() + (order.casts === 1 ? " craft" : " crafts");
}
function orderStatus(order) {
  if (!order) return "Simulating…";
  if (order.error) return '<span title="' + esc(order.error) + '">Unavailable</span>';
  return craftCount(order);
}
const trialPercentFormat = new Intl.NumberFormat(undefined, {minimumFractionDigits:1,maximumFractionDigits:3});
function orderPercent(value) {
  return Number.isFinite(value) ? trialPercentFormat.format(value) + "%" : "—";
}
function orderDownside(order) {
  if (!order?.casts || !Number.isFinite(order.p5)) return "—";
  const wins = Number.isFinite(order.winPercent) ? "<br><small>" + orderPercent(order.winPercent) + " profitable</small>" : "";
  return money(order.p5) + wins;
}
function optimizationResults(result) {
  const rates = [
    ["Mean gold/hour", hourly(result.hourlyMean)],
    ["Gold/hour standard deviation", hourly(result.hourlyStd)],
    ["Net profit standard deviation", money(result.profitStd)],
  ];
  if (!result.casts) {
    const reason = result.feasible
      ? "No quantity had a positive average profit across the simulated markets."
      : result.observedCap === 0 ? "The recorded listings and budget cannot cover one craft."
      : "No simulated market had enough affordable stock for one craft.";
    return "<h3>Recommended order</h3>" + simulationStats([["Crafts", "0"], ["Expected net profit", money(0)], ...rates]) + "<p>" + reason + "</p>";
  }
  const units = result.minPieces === result.maxPieces ? result.pieces.toLocaleString()
    : result.pieces.toLocaleString(undefined, {maximumFractionDigits: 2}) + " average (" + result.minPieces.toLocaleString() + "–" + result.maxPieces.toLocaleString() + " possible)";
  return "<h3>Recommended order</h3>" + simulationStats([
    ["Crafts", result.casts.toLocaleString()],
    ["Finished pieces per filled order", units],
    ["Expected net profit across all trials", money(result.profit)],
    ...rates,
    ["Middle 90% of net profits", money(result.p5) + " – " + money(result.p95)],
    ["Chance of positive profit", orderPercent(result.winPercent)],
    ["Chance of filling within budget", orderPercent(result.fillPercent)],
    ["Gold to set aside at recorded prices", money(result.recordedSpend)],
    ["Mean cost per filled order, including postage", money(result.cost)],
    ["Mean postage per filled order", money(result.postage)],
    ["Mean sale proceeds per filled order", money(result.out)],
  ]) + simulationDistribution(result);
}
