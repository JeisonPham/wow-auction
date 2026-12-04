"use strict";

const dailyDate = new Intl.DateTimeFormat("en-US", {timeZone:pstZone,month:"short",day:"numeric",year:"numeric"});
const editionDate = t => dailyDate.format(t * 1000) + " PST";
const dailyCount = n => n.toLocaleString();
const pctMove = n => n == null ? "—" : (n > 0 ? "+" : "") + n.toLocaleString(undefined,{maximumFractionDigits:1}) + "%";
let lastDailyReport, dailyScope, editionSelection;

// An unset selection follows the latest closed day through midnight and market refreshes.
function renderDailyMarket(data) {
  if (lastDailyReport === data) return;
  if (dailyScope !== data.region + " / " + data.market) editionSelection = null;
  dailyScope = data.region + " / " + data.market;
  lastDailyReport = data;
  const editions = data.daily_market || [];
  const select = $("daily-date");
  select.innerHTML = editions.map(e => '<option value="' + e.date + '">' + editionDate(e.date) + '</option>').join("");
  if (editions.some(e => e.date === editionSelection)) select.value = editionSelection;
  else editionSelection = null;
  select.disabled = !editions.length;
  $("daily-gap").disabled = !editions.length;
  showDailyEdition();
}
function showDailyEdition() {
  const editions = lastDailyReport?.daily_market || [];
  const e = editions.find(e => e.date === Number($("daily-date").value)) || editions[0];
  const teaser = $("daily-teaser"), story = $("daily-story");
  if (!e || !e.hours) {
    teaser.textContent = e ? editionDate(e.date) + " · No archived observations" : "Waiting for market history";
    story.textContent = "This market has no archived observations for this edition. Reports use completed PST days.";
    return;
  }
  teaser.textContent = editionDate(e.date) + " · " + dailyCount(e.items) + " items priced" +
    (e.routes ? " · " + dailyCount(e.profitable) + " of " + dailyCount(e.routes) + " craft routes above break-even" : "");
  const gap = Number($("daily-gap").value), c = e.comparisons[gap];
  const prior = editionDate(e.date - gap * 86400);
  const coverage = '<p class="daily-coverage">' + e.hours + '/24 hours observed · ' + esc(dailyScope) + ' · Compared with ' + prior + (c?.prior_hours != null ? ' (' + c.prior_hours + '/24 hours observed)' : '') + '</p>';
  if (!c || !(c.items || c.routes || c.stock_items)) {
    story.innerHTML = coverage + '<p>There are too few overlapping observations to compare these dates. A shorter comparison may have more coverage.</p>';
    return;
  }
  const metric = (name,value,detail) => '<div><dt>' + name + '</dt><dd>' + value + '<small>' + detail + '</small></dd></div>';
  if (c.price_pct != null) {
    teaser.textContent = editionDate(e.date) + " · Typical item price " + pctMove(c.price_pct) + " vs " + prior +
      (e.routes ? " · " + e.profitable + " of " + e.routes + " routes above break-even" : "");
  }
  const facts = metric("Typical item price",pctMove(c.price_pct),dailyCount(c.items)+" items priced on both dates") +
    metric("Listed supply",pctMove(c.stock_pct),dailyCount(c.stock_items)+" items with stock observations") +
    metric("Profitable craft routes",c.routes ? c.profitable+" / "+c.routes : "—",c.routes ? c.prior_profitable+" / "+c.routes+" on "+prior : "No comparable routes");
  const sentences = [];
  if (c.items) {
    sentences.push("Of " + dailyCount(c.items) + " items priced on both dates, " + dailyCount(c.rising) +
      " rose, " + dailyCount(c.falling) + " fell and " + dailyCount(c.items-c.rising-c.falling) + " held steady.");
  }
  if (c.routes) {
    const net = c.proceeds_change - c.cost_change;
    const change = n => Math.abs(n) < 0.5 ? "held steady" : (n > 0 ? "rose by " : "fell by ") + money(Math.round(Math.abs(n)));
    const direction = Math.abs(net)<0.5 ? "held steady" : (net>0 ? "widened by " : "narrowed by ") + money(Math.round(Math.abs(net)));
    sentences.push("Across the same " + c.routes + " craft " + (c.routes===1 ? "route" : "routes") +
      ", average profit per craft " + direction + ". Net output value " + change(c.proceeds_change) +
      " and reagent cost " + change(c.cost_change) + ".");
  } else sentences.push("These dates have no craft routes with enough ingredient and output prices to estimate a change in profit.");
  if (c.stock_pct != null && c.price_pct != null && c.price_pct < 0 && c.stock_pct > 0)
    sentences.push("More units were listed while the typical item price fell. That combination is consistent with sellers competing for buyers.");
  const loss = c.largest_decline;
  if (loss) {
    const label = esc(loss.name);
    const href = Number.isSafeInteger(loss.item) && routeHref({id:loss.item},{kind:loss.exit,recipe_id:loss.recipe},"market");
    sentences.push((href ? '<a href="' + esc(href) + '">' + label + '</a>' : label) + " (" +
      (loss.exit==="craft_disenchant" ? "craft and disenchant" : "craft and sell") +
      ") had the largest modeled decline, from " + money(Math.round(loss.before)) + " to " + money(Math.round(loss.after)) + " per craft.");
  }
  story.innerHTML = coverage + '<dl class="daily-facts">' + facts + '</dl><div class="daily-analysis">' +
    sentences.map(s=>"<p>"+s+"</p>").join("") + '</div><details class="daily-method"><summary>How the report is calculated</summary>' +
    '<p>Prices use the median percentage change across matched items’ daily median buyouts or feed quotes. Supply compares the sum of daily median units for matched items with stock on either date. A zero starting total has no percentage change.</p>' +
    '<p>Each direct craft-to-auction or craft-to-disenchant route gets one vote. One craft uses daily median reagent costs, expected yields, a 5% auction cut and a 15% sale reserve. Archived price tiers allow purchases by unit and include vendor options. The live order calculator checks whole stacks. These figures measure potential margins. Completed sales, time to sell and your personal gold earned require transaction records.</p></details>';
}
