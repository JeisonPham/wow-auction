"use strict";

const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const observedNumber = n => n == null ? "—" : n.toLocaleString(undefined, {maximumFractionDigits: 1});
function itemHref(id) {
  return marketPrefix + "/item?" + new URLSearchParams({item: id, from: routePage?.from || view()});
}
function itemLink(id, name) {
  return '<a class="item-link" href="' + esc(itemHref(id)) + '">' + esc(name) + '</a>';
}

function itemBankroll(id) {
  const gold = saved.itemBudgets?.[id];
  return gold == null ? null : AuctionMath.scalar.gold_to_copper(Number(gold));
}
function saveItemBudget(id, input) {
  input.setCustomValidity("");
  if (input.value !== "" && !Number.isSafeInteger(AuctionMath.scalar.gold_to_copper(input.valueAsNumber)))
    input.setCustomValidity("Enter an amount within the supported copper range.");
  if (!input.reportValidity()) return false;
  if (input.value === "") {
    if (saved.itemBudgets) delete saved.itemBudgets[id];
  } else {
    (saved.itemBudgets ??= {})[id] = input.value;
  }
  return true;
}
function itemBudgetForm(item) {
  return `<form class="route-fields" data-item-budget="${item.id}">
    <label>Available gold<input id="item-budget" type="number" min="0" step="0.0001"
      placeholder="Unlimited" value="${esc(saved.itemBudgets?.[item.id] ?? "")}" aria-describedby="budget-note"></label>
    <button type="submit">Apply budget</button>
    <span class="hint" id="budget-note">Applies to this item’s optimal orders. Leave blank for unlimited gold.</span>
  </form>`;
}
function itemRoutePreferences() {
  return saved[routePage.from === "professions" ? "professions" : "opportunities"] || {calc:{}};
}
function itemRoutesPanel(item) {
  if (!item.routes.length) return "";
  const hasCrafts = item.routes.some(isCraft);
  const budget = itemBankroll(item.id);
  const p = itemRoutePreferences();
  const body = item.routes.map(route => {
    const link = `<a href="${esc(routeHref(item,route,routePage.from))}">${esc(routeLabel(route)+" · "+route.name)}</a>`;
    const order = orderEstimate(item,route,calc(item,route,p),budget);
    const metrics = hasCrafts ? `<td>${isCraft(route) ? orderStatus(order) : "—"}</td>
      <td>${money(order?.profit)}</td><td>${hourly(order?.hourlyMean)}</td><td>${orderDownside(order)}</td><td>${money(order?.recordedSpend)}</td>` : "";
    return `<tr><td>${link}</td>${metrics}</tr>`;
  }).join("");
  return `<section class="route-panel"><h2>Routes</h2>${hasCrafts ? itemBudgetForm(item) : ""}
    <div class="item-table-scroll"><table><thead><tr><th>Route</th>
    ${hasCrafts ? "<th>Optimal order</th><th>Expected order profit</th><th>Mean gold/hour</th><th>5th-percentile profit</th><th>Gold to set aside</th>" : ""}
    </tr></thead><tbody>${body}</tbody></table></div></section>`;
}

const saleForecastMethods = ["6-hour half-life", "3-hour half-life", "12-hour half-life", "Latest quote", "Trimmed seven-day average"];
function lastSaleQuote(model) {
  if (model?.last_quote_unit == null) return "";
  return "Latest forecast input · " + money(model.last_quote_unit) + " per unit · " +
    [model.last_quote_source, "hour starting " + timestamp(model.last_quote_at)].filter(Boolean).join(" · ");
}
function saleAskComparison(item) {
  const ask = item?.listing_detail?.lowest;
  const forecast = item?.sale_average?.unit;
  if (!(ask > 0 && forecast > 0) || item.listing_snapshot?.stale !== false) return "";
  const pct = Math.round(100 * (forecast - ask) / ask);
  return "Lowest scanned ask " + money(ask) + " per unit" +
    (pct ? " · forecast " + Math.abs(pct) + "% " + (pct > 0 ? "above" : "below") + " that ask" : "");
}
function saleForecastPanel(item) {
  const model = item.sale_average;
  if (!model?.half_life_hours) return "";
  const rows = (model.scores || []).map((score, index) =>
    `<tr><th scope="row">${saleForecastMethods[index]}</th><td>${score.weighted_error_pct.toFixed(1)}%</td><td>${score.over_reserve_pct.toFixed(1)}%</td></tr>`).join("");
  const spread = model.spread_pct == null ? "Default simulation spread until 12 comparisons are available" :
    "Historical simulation spread " + model.spread_pct.toFixed(1) + "%";
  return `<section class="route-panel"><h2>Sale price forecast</h2>
    <p>${money(model.unit)} per unit · ${model.horizon_hours}-hour selling horizon · ${model.half_life_hours}-hour half-life</p>
    <p>${model.hours} completed hours in the past week. In-game scans contribute the lowest buyout per unit. The forecast follows a lower median of the last three quotes immediately and smooths increases.</p>
    ${lastSaleQuote(model) ? "<p>" + esc(lastSaleQuote(model)) + "</p>" : ""}
    ${saleAskComparison(item) ? "<p>" + esc(saleAskComparison(item)) + "</p>" : ""}
    <p>${spread}. ${model.pairs} historical comparisons against later asking prices.</p>
    ${rows ? `<details><summary>Compare forecast accuracy</summary><p>Lower error is better. Overpricing counts twice. The last column counts forecasts that still exceeded the later quote after the 15% sale reserve.</p>
    <div class="item-table-scroll"><table><thead><tr><th>Method</th><th>Weighted error</th><th>Over reserve</th></tr></thead><tbody>${rows}</tbody></table></div></details>` : ""}</section>`;
}

// The calendar and price model group numeric timestamps by day and hour.
// Shift each observation by its own offset only for these wall-clock groupings.
const localWallSeconds = t => t - new Date(t * 1000).getTimezoneOffset() * 60;
const itemHistoryCache = new WeakMap();
function itemCalendarHistory(item, zone) {
  const asOf = report.prepared_at ?? report.generated_at;
  const cached = itemHistoryCache.get(item);
  if (cached?.zone === zone && cached.asOf === asOf && cached.hours === item.hours && cached.covered === report.covered_hours) return cached;
  let calendar, daily;
  if (zone === "UTC") {
    calendar = {...report.empty_calendar, ...item.calendar};
    daily = item.charts?.daily;
  } else {
    const empty = new Set(report.covered_hours);
    const hours = (item.hours || []).map(([time, price, units, listings]) => {
      empty.delete(time);
      return [localWallSeconds(time), price, units, listings];
    });
    // Match omissions before conversion: the two fall-back hours can have different stock.
    for (const t of empty) hours.push([localWallSeconds(t), null, 0, 0]);
    calendar = AuctionMath.call("weekdayCalendar", hours);
    if (item.charts?.daily) daily = AuctionMath.call("daily", hours, localWallSeconds(asOf) * 1000);
  }
  const history = {calendar, daily, zone, asOf, hours:item.hours, covered:report.covered_hours};
  itemHistoryCache.set(item, history);
  return history;
}

function weekCalendar(cells, zone) {
  const head = weekdays.map(day => '<th scope="col">' + day.slice(0,3) + '</th>').join("");
  const body = Array.from({length:24}, (_,hour) => {
    const columns = weekdays.map((day, index) => {
      const cell = cells[index*24 + hour];
      if (!cell) return '<td class="unobserved" aria-label="No observation">—</td>';
      const [price,units,listings,prices,stocks,counts] = cell;
      const coverage = day + " " + clockHour(hour) + " " + zone + " · " + prices + " price, " + counts + " listing-count and " + stocks + " unit observations";
      return '<td title="' + esc(coverage) + '"><span>' + money(price) + '</span><small>' +
        observedNumber(listings) + ' listings · ' + observedNumber(units) + ' units</small></td>';
    }).join("");
    return '<tr><th scope="row">' + clockHour(hour) + '</th>' + columns + '</tr>';
  }).join("");
  return '<section class="route-panel week-calendar"><h2>Weekday and hour</h2>' +
    '<p>Median unit price, auction listings and listed units over the last 28 days in ' + esc(zone) + '. A dash means no observation for that measure. Zero means a scan found no stock.</p>' +
    (Object.keys(cells).length ? "" : "<p>No price or listing observations in the last 28 days.</p>") +
    '<div class="item-table-scroll" tabindex="0" aria-label="Weekday and hour table"><table><thead><tr><th scope="col">Local hour</th>' +
    head + '</tr></thead><tbody>' + body + '</tbody></table></div></section>';
}

let listingPage = 0;
function listingPanel(item) {
  const book = item.listing_snapshot;
  if (!book) return '<section class="route-panel"><h2>Auction listings</h2><p>No listing snapshot has been recorded.</p></section>';
  const tiers = item.listing_detail?.tiers ?? [];
  const size = 40;
  listingPage = Math.min(listingPage, Math.max(0, Math.ceil(tiers.length/size)-1));
  const start = listingPage*size;
  const body = tiers.slice(start,start+size).map(([stack,buyout,count,unit,units,total]) =>
    '<tr>' + [money(unit),observedNumber(stack),money(buyout),observedNumber(count),observedNumber(units),observedNumber(total)].map(v=>'<td>'+v+'</td>').join("")+'</tr>'
  ).join("");
  const pages = tiers.length > size ? '<div class="listing-pager"><button data-list-page="prev" ' + (!start ? "disabled" : "") +
    '>Previous</button><span>' + (start+1) + '–' + Math.min(start+size,tiers.length) + ' of ' + tiers.length +
    '</span><button data-list-page="next" ' + (start+size>=tiers.length ? "disabled" : "") + '>Next</button></div>' : '';
  return '<section class="route-panel"><h2>Auction listings</h2><p>' + esc(book.source) + ' · ' + esc(timestamp(book.observed_at)) +
    (book.stale ? ' · Stale' : '') + '</p>' + (body ? '<div class="item-table-scroll"><table><thead><tr>' +
      ["Unit price","Stack size","Stack buyout","Listings","Units","Cumulative units"].map(v=>'<th scope="col">'+v+'</th>').join("") +
      '</tr></thead><tbody>'+body+'</tbody></table></div>'+pages :
      '<p>'+(book.available === 0 ? "This scan found no listings." : "This scan recorded stock without individual stack prices.")+'</p>') + '</section>';
}

const listingPeriodDate = hour => new Date(localWallSeconds(hour * 3600) * 1000).toISOString().slice(0, 10);
function listingDateBoundary(value, daysLater = 0) {
  const [year, month, day] = value.split("-").map(Number);
  // The archive samples on whole epoch hours. Include samples starting inside the local date.
  return Math.ceil(new Date(year, month - 1, day + daysLater).getTime() / 3600000);
}
function listingRangeStart(end, days) {
  if (days === 1) return end - 24;
  const date = new Date(end * 3600000);
  date.setDate(date.getDate() - days);
  return Math.ceil(date.getTime() / 3600000);
}
function listingOffsets(start, end) {
  return Array.from({length:end - start}, (_, i) => -new Date((start + i) * 3600000).getTimezoneOffset());
}
let inspectedListingPeriod;

function listingHistoryPanel(zone) {
  return `<section class="route-panel listing-history" aria-labelledby="listing-history-title">
    <h2 id="listing-history-title">Listings over time</h2>
    <div class="listing-filters">
      <label>Measure<select id="lh-measure"><option value="listings">Auction listings</option><option value="units">Listed units</option></select></label>
      <label>Time range<select id="lh-range"><option value="1">Last 24 hours</option><option value="7" selected>Last 7 days</option><option value="14">Last 14 days</option><option value="28">Last 28 days</option><option value="custom">Custom dates</option></select></label>
      <label>Interval<select id="lh-interval"><option value="1">Hourly</option><option value="6" selected>6 hours</option><option value="24">Daily</option><option value="168">Weekly</option></select></label>
      <label>Show<select id="lh-stat"><option value="median">Median</option><option value="min">Minimum</option><option value="max">Maximum</option></select></label>
      <label hidden>From (local date)<input id="lh-from" type="date"></label><label hidden>Through (local date)<input id="lh-through" type="date"></label>
    </div>
    <p class="hint" data-coverage></p>
    <figure class="listing-figure">
      <figcaption><strong data-value></strong><span data-period-label></span></figcaption>
      <div class="sd-grid"><div class="sd-y" aria-hidden="true"><span></span><span></span><span>0</span></div>
        <div class="listing-plot"><svg viewBox="0 0 1000 160" preserveAspectRatio="none" role="img">
          <path></path></svg><i class="sd-guide"></i><i class="sd-dot"></i></div>
        <div class="sd-x" aria-hidden="true"><span></span><span></span><span></span></div></div>
      <label class="listing-inspect">Inspect period (${esc(zone)})<input id="lh-inspect" type="range" min="0" step="1"></label>
    </figure></section>`;
}

function bindListingHistory(page, item, zone) {
  const panel = page.querySelector(".listing-history");
  const measure = $("lh-measure"), range = $("lh-range"), interval = $("lh-interval"), stat = $("lh-stat");
  const from = $("lh-from"), through = $("lh-through"), slider = $("lh-inspect");
  const plot = panel.querySelector(".listing-plot"), figure = panel.querySelector("figure");
  const last = Math.floor((report.prepared_at ?? report.generated_at) / 3600);
  const earliest = last - 28 * 24 + 1;
  const key = [report.region, report.market, item.id].join("/");
  const settings = saved.listingHistory ?? {};
  for (const select of [measure, range, interval, stat]) {
    if ([...select.options].some(o => o.value === settings[select.id])) select.value = settings[select.id];
  }
  const firstDate = listingPeriodDate(earliest), lastDate = listingPeriodDate(last);
  const boundedDate = (value, fallback) => value >= firstDate && value <= lastDate ? value : fallback;
  through.value = boundedDate(settings.through, lastDate);
  from.value = boundedDate(settings.from, listingPeriodDate(listingRangeStart(last + 1, 7)));
  if (from.value > through.value) from.value = through.value;
  from.min = firstDate;
  through.max = lastDate;
  const coverage = panel.querySelector("[data-coverage]");
  const guide = plot.querySelector(".sd-guide"), dot = plot.querySelector(".sd-dot");
  let bins, start, end, peak;
  const midpoint = bin => bin.start + bin.hours / 2;
  const position = hour => (hour - start) / (end - start);
  const format = {month:"short", day:"numeric", hour:"2-digit", minute:"2-digit", hourCycle:"h23"};
  const axisTime = new Intl.DateTimeFormat(undefined, format);
  const detailTime = new Intl.DateTimeFormat(undefined, {...format, timeZoneName:"shortOffset"});
  const unitLabel = value => measure.value === "units" ? (value === 1 ? "unit" : "units") : (value === 1 ? "listing" : "listings");

  function inspect(index, remember) {
    const bin = bins[index], value = bin[stat.value];
    if (remember) inspectedListingPeriod = {key, hour:midpoint(bin)};
    const label = value == null ? "No observation" : observedNumber(value) + " " + unitLabel(value);
    const period = detailTime.format(bin.start * 3600000) + (bin.hours === 1 ? "" : " – " + detailTime.format((bin.start + bin.hours - 1) * 3600000));
    const detail = period + " · " + bin.count + " of " + bin.hours + (bin.hours === 1 ? " hour observed" : " hours observed");
    panel.querySelector("[data-value]").textContent = label;
    panel.querySelector("[data-period-label]").textContent = detail;
    slider.value = index;
    slider.setAttribute("aria-valuetext", label + ", " + detail);
    guide.style.left = dot.style.left = (100 * position(midpoint(bin))) + "%";
    dot.hidden = value == null;
    if (value != null) dot.style.top = (100 * (1 - value / peak)) + "%";
  }

  function draw() {
    const custom = range.value === "custom";
    from.parentElement.hidden = through.parentElement.hidden = !custom;
    from.max = through.value;
    through.min = from.value;
    stat.disabled = interval.value === "1";
    start = Math.max(earliest, custom ? listingDateBoundary(from.value) : listingRangeStart(last + 1, Number(range.value)));
    end = custom ? Math.min(last + 1, listingDateBoundary(through.value, 1)) : last + 1;
    const units = measure.value === "units";
    const samples = (item.hours || []).map(([t, , stock, count]) => [t, units ? stock : (count ?? (stock === 0 ? 0 : null))]);
    bins = AuctionMath.call("listingHistory", samples, report.covered_hours || [], start, end - 1,
      Number(interval.value), listingOffsets(start, end));
    const count = bins.reduce((total, bin) => total + bin.count, 0);
    const metric = measure.selectedOptions[0].textContent;
    figure.hidden = !count;
    coverage.textContent = count ? count + " of " + (end - start) + " hours observed · Gaps mark missing observations." :
      "No " + (units ? "listed-unit" : "auction-count") + " observations in this period. " +
      (units ? "Try a wider time range." : "Try Listed units or a wider time range.");
    if (!count) return;

    peak = Math.max(1, Math.ceil(Math.max(...bins.map(b => b[stat.value] ?? 0))));
    const ticks = panel.querySelectorAll(".sd-y span");
    ticks[0].textContent = observedNumber(peak);
    ticks[1].textContent = observedNumber(peak / 2);
    const labels = panel.querySelectorAll(".sd-x span");
    labels[0].textContent = axisTime.format(start * 3600000);
    labels[1].textContent = axisTime.format(Math.floor((start + end) / 2) * 3600000);
    labels[1].hidden = end - start < 3;
    labels[2].textContent = axisTime.format(end * 3600000);
    const svg = plot.querySelector("svg");
    svg.setAttribute("aria-label", metric + " over time in " + zone + ", " + interval.selectedOptions[0].textContent);
    let path = "", previousKnown = false;
    for (const bin of bins) {
      const value = bin[stat.value];
      if (value != null) {
        const x = (1000 * position(midpoint(bin))).toFixed(2), y = (160 * (1 - value / peak)).toFixed(2);
        // A round-capped zero-length segment keeps an isolated observation visible.
        path += (previousKnown ? "L" : "M") + x + " " + y + (previousKnown ? "" : "h0");
      }
      previousKnown = value != null;
    }
    svg.querySelector("path").setAttribute("d", path);
    slider.max = bins.length - 1;
    const pinned = inspectedListingPeriod?.key === key ? inspectedListingPeriod.hour : null;
    const match = pinned == null ? -1 : bins.findIndex(b => pinned >= b.start && pinned < b.start + b.hours);
    inspect(match >= 0 ? match : bins.findLastIndex(b => b.count), false);
  }
  panel.querySelector(".listing-filters").onchange = () => {
    if (!from.value) from.value = firstDate;
    if (!through.value) through.value = lastDate;
    if (range.value === "custom" && (!from.reportValidity() || !through.reportValidity())) return;
    saved.listingHistory = {from:from.value, through:through.value};
    for (const select of [measure, range, interval, stat]) saved.listingHistory[select.id] = select.value;
    save();
    draw();
  };
  slider.oninput = () => inspect(slider.valueAsNumber, true);
  plot.onpointermove = plot.onpointerdown = event => {
    const rect = plot.getBoundingClientRect();
    if (!rect.width) return;
    const hour = start + (end - start) * (event.clientX - rect.left) / rect.width;
    const index = bins.findIndex(b => hour < b.start + b.hours);
    inspect(index < 0 ? bins.length - 1 : index, true);
  };
  draw();
}

function renderItemPage() {
  const item = listingBook.get(routePage.item);
  const page = $("routePage");
  document.querySelector("h1").textContent = item?.name || (report ? "Item unavailable" : "Item details");
  document.title = (item?.name || "Item details") + " · WoW Auction Monitor";
  if (!item) {
    page.innerHTML = '<p role="status">' + (report ? "This item is absent from the latest market report." : offline || "Preparing market data…") + '</p>';
    return;
  }
  rows = [{i:item}];
  const fact = (label,value) => '<div><dt>'+label+'</dt><dd>'+value+'</dd></div>';
  const book = item.listing_snapshot, detail = item.listing_detail;
  const inspectingAsk = document.activeElement?.matches(".sd-control input");
  const listingFocus = document.activeElement?.closest(".listing-history") && document.activeElement.id;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "local time";
  const history = itemCalendarHistory(item, zone);
  let trend = "";
  if (history.daily) {
    const key = "item-detail/" + item.id;
    prepareTiming(key, [], null, false);
    trend = '<section class="route-panel"><h2>Daily price trend</h2>' +
      dailyPriceChart([], key, key, history.daily, zone) + '</section>';
  }
  page.innerHTML = '<div class="item-report"><p class="route-subtitle">Item #' + item.id + ' · '+esc(report.region)+' / '+esc(report.market)+'</p>' +
    '<dl class="route-metrics">'+fact("Latest unit quote",money(item.estimate))+fact("Forecast auction price",item.sale_average ? money(item.sale_average.unit) + " · " + item.sale_average.hours + " sampled hours" : "Needs three sampled hours in the last seven days")+fact("Lowest listed ask",money(detail?.lowest))+
    fact("Unit-weighted mean ask",money(detail?.mean))+fact("Auction listings",observedNumber(detail?.count))+fact("Listed units",observedNumber(book?.available))+'</dl>'+
    '<p class="hint">'+esc(priceObservation(item))+(item.estimate_at ? ' · '+esc(timestamp(item.estimate_at)) : '')+'</p>'+
    (item.vendor_buy != null || item.vendor_sell != null ? '<p>Vendor purchase · '+money(item.vendor_buy)+' &nbsp; Vendor payout · '+money(item.vendor_sell)+'</p>' : '') +
    marketSimulationButton(item,0)+listingHistoryPanel(zone)+saleForecastPanel(item)+itemRoutesPanel(item)+supplyDemandPanel(item)+listingPanel(item)+weekCalendar(history.calendar, zone)+trend+'</div>';
  bindListingHistory(page,item,zone);
  bindSupplyDemand(page,item);
  if (listingFocus) $(listingFocus)?.focus({preventScroll:true});
  if (inspectingAsk) page.querySelector(".sd-control input")?.focus({preventScroll:true});
}
