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

function weekCalendar(item) {
  const cells = {...report.empty_calendar, ...item.calendar};
  const head = weekdays.map(day => '<th scope="col">' + day.slice(0,3) + '</th>').join("");
  const body = Array.from({length:24}, (_,hour) => {
    const columns = weekdays.map((day, index) => {
      const cell = cells[index*24 + hour];
      if (!cell) return '<td class="unobserved" aria-label="No observation">—</td>';
      const [price,units,listings,prices,stocks,counts] = cell;
      const coverage = day + " " + utcHour(hour) + " UTC · " + prices + " price, " + counts + " listing-count and " + stocks + " unit observations";
      return '<td title="' + esc(coverage) + '"><span>' + money(price) + '</span><small>' +
        observedNumber(listings) + ' listings · ' + observedNumber(units) + ' units</small></td>';
    }).join("");
    return '<tr><th scope="row">' + utcHour(hour) + '</th>' + columns + '</tr>';
  }).join("");
  return '<section class="route-panel week-calendar"><h2>Weekday and hour</h2>' +
    '<p>Median unit price, auction listings and listed units over the last 28 days, in UTC. A dash means no observation for that measure. Zero means a scan found no stock.</p>' +
    (Object.keys(cells).length ? "" : "<p>No price or listing observations in the last 28 days.</p>") +
    '<div class="item-table-scroll" tabindex="0" aria-label="Weekday and hour table"><table><thead><tr><th scope="col">UTC</th>' +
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
  let trend = "";
  if (item.charts?.daily) {
    const key = "item-detail/" + item.id;
    prepareTiming(key, [], null, false);
    trend = '<section class="route-panel"><h2>Daily price trend</h2>' +
      dailyPriceChart([], key, key, item.charts.daily) + '</section>';
  }
  page.innerHTML = '<div class="item-report"><p class="route-subtitle">Item #' + item.id + ' · '+esc(report.region)+' / '+esc(report.market)+'</p>' +
    '<dl class="route-metrics">'+fact("Latest unit quote",money(item.estimate))+fact("Forecast auction price",item.sale_average ? money(item.sale_average.unit) + " · " + item.sale_average.hours + " sampled hours" : "Needs three sampled hours in the last seven days")+fact("Lowest listed ask",money(detail?.lowest))+
    fact("Unit-weighted mean ask",money(detail?.mean))+fact("Auction listings",observedNumber(detail?.count))+fact("Listed units",observedNumber(book?.available))+'</dl>'+
    '<p class="hint">'+esc(priceObservation(item))+(item.estimate_at ? ' · '+esc(timestamp(item.estimate_at)) : '')+'</p>'+
    (item.vendor_buy != null || item.vendor_sell != null ? '<p>Vendor purchase · '+money(item.vendor_buy)+' &nbsp; Vendor payout · '+money(item.vendor_sell)+'</p>' : '') +
    marketSimulationButton(item,0)+saleForecastPanel(item)+itemRoutesPanel(item)+supplyDemandPanel(item)+listingPanel(item)+weekCalendar(item)+trend+'</div>';
  bindSupplyDemand(page,item);
  if (inspectingAsk) page.querySelector(".sd-control input")?.focus({preventScroll:true});
}
