"use strict";

function priceDepthPanel() {
  return `<section class="route-panel price-depth" aria-labelledby="pd-title">
    <h2 id="pd-title">Price depth over time</h2>
    <p class="hint">Each column shows the latest stock observation in its interval. The listings chart sets the date range.</p>
    <div class="depth-controls">
      <label>Time per column<select id="pd-interval"><option value="chart">Match listings chart</option><option value="1">1 hour</option><option value="6">6 hours</option><option value="24">1 day</option><option value="168">1 week</option></select></label>
      <label>Price per row<select id="pd-band"><option value="auto">Auto (up to 6 bands)</option><option value="exact">Exact asks</option><option value="1">1 copper</option><option value="10">10 copper</option><option value="100">1 silver</option><option value="500">5 silver</option><option value="1000">10 silver</option><option value="10000">1 gold</option></select></label>
      <label>Color by<select id="pd-measure"><option value="units">Listed units</option><option value="auctions">Auction count</option></select></label>
      <label>Units to buy<input id="pd-quantity" type="number" min="1" max="10000" step="1" value="10"></label>
    </div>
    <div class="depth-key hint"><span><i></i> Fewer to more</span><span>0 = empty</span><span>? = detail unavailable</span><span>— = no scan</span></div>
    <div class="item-table-scroll" tabindex="0" aria-label="Price depth by time in PST"><table class="depth-grid"><thead></thead><tbody></tbody></table></div>
    <p class="hint" data-depth-empty hidden>No price breakdown was recorded in this range.</p>
    <div class="depth-pages">
      <div data-time-pager><button id="pd-prev" type="button">Earlier</button><span data-depth-pages></span><button id="pd-next" type="button">Later</button></div>
      <div data-price-pager hidden><button id="pd-lower" type="button">Lower asks</button><span data-price-pages></span><button id="pd-higher" type="button">Higher asks</button></div>
    </div>
    <p data-depth-detail aria-live="polite"></p>
  </section>`;
}

// A legacy ladder could combine different stacks at the same unit price. Its
// cumulative quantities are exact, but cannot generally reconstruct buyouts or counts.
function depthObservation(row, books) {
  const [at, , stock, count, reference] = row;
  const levels = Array.isArray(reference) ? reference : books?.[reference];
  const scan = {at, stock, count, tiers:[], lots:null};
  if (!levels?.length || levels.at(-1)[0] !== stock || !stock) return scan;
  const knownStacks = levels.every(level => level.length >= 4);
  const singles = stock === count && levels.every(([,buyout,size]) => buyout % size === 0);
  if (knownStacks || singles) scan.lots = [];
  let previous = 0;
  for (const [cumulative, buyout, size, auctions] of levels) {
    const units = cumulative - previous, price = buyout / size;
    const n = auctions ?? (singles ? units : null);
    scan.tiers.push({price, units, auctions:n, cumulative});
    if (knownStacks) scan.lots.push([size, buyout, units / size]);
    else if (singles) scan.lots.push([1, price, units]);
    previous = cumulative;
  }
  return scan;
}

// Use one observation per period. Adding snapshots together would count stock
// that stayed listed across several hours more than once.
function depthPeriods(item, covered, bins) {
  const hours = new Map(covered.map(at => [at / 3600, [at, null, 0, 0]]));
  for (const row of item.hours || []) hours.set(row[0] / 3600, row);
  return bins.map(({start,hours:length}) => {
    let quote;
    for (let h = start + length - 1; h >= start; h--) {
      const row = hours.get(h);
      if (row?.[2] != null) return {start, hours:length, scan:depthObservation(row,item.level_books)};
      if (row && !quote) quote = row;
    }
    return {start, hours:length, scan:quote ? depthObservation(quote,item.level_books) : null};
  });
}

function depthBands(periods, setting) {
  const prices = new Set();
  for (const {scan} of periods) for (const tier of scan?.tiers || []) prices.add(tier.price);
  const sorted = [...prices].sort((a,b) => a-b);
  const bands = [];
  const index = new Map();
  const width = Number(setting) || 0;
  const groupSize = setting === "auto" ? Math.ceil(sorted.length / 6) : 1;
  for (const [i,price] of sorted.entries()) {
    const low = width ? Math.floor(price / width) * width : sorted[i - i % groupSize];
    const high = width ? low + width : price;
    if (bands.at(-1)?.low === low) bands.at(-1).high = high;
    else bands.push({low,high});
    index.set(price,bands.length - 1);
  }
  for (const {scan} of periods) {
    if (!scan || (!scan.tiers.length && scan.stock !== 0)) continue;
    scan.cells = new Map();
    for (const tier of scan.tiers) {
      const band = index.get(tier.price);
      let cell = scan.cells.get(band);
      if (!cell) {
        cell = {units:0, auctions:0};
        scan.cells.set(band,cell);
      }
      cell.units += tier.units;
      cell.auctions = cell.auctions == null || tier.auctions == null ? null : cell.auctions + tier.auctions;
    }
    // If all units fall in one band, a reported total also gives its auction count.
    if (scan.cells.size === 1 && scan.count != null) scan.cells.values().next().value.auctions = scan.count;
  }
  return bands;
}

let depthSelection;
function bindPriceDepth(page, item) {
  const panel = page.querySelector(".price-depth");
  const table = panel.querySelector(".depth-grid");
  const metric = $("pd-measure"), quantity = $("pd-quantity");
  const interval = $("pd-interval"), band = $("pd-band");
  const previous = $("pd-prev"), next = $("pd-next");
  const lower = $("pd-lower"), higher = $("pd-higher");
  const key = [report.region, report.market, item.id].join("/");
  if (depthSelection?.key !== key) depthSelection = {key};
  metric.value = saved.depthMeasure === "auctions" ? "auctions" : "units";
  quantity.value = saved.depthQuantity || 10;
  if ([...interval.options].some(o => o.value === saved.depthInterval)) interval.value = saved.depthInterval;
  if ([...band.options].some(o => o.value === saved.depthBand)) band.value = saved.depthBand;
  const pageSize = 32, rowsPerPage = 12;
  const day = new Intl.DateTimeFormat(undefined,{timeZone:pstZone, month:"short",day:"numeric"});
  const hour = new Intl.DateTimeFormat(undefined,{timeZone:pstZone, hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
  const month = new Intl.DateTimeFormat(undefined,{timeZone:pstZone,month:"short",year:"numeric"});
  const dayNumber = new Intl.DateTimeFormat(undefined,{timeZone:pstZone,day:"numeric"});
  const hourNumber = new Intl.DateTimeFormat(undefined,{timeZone:pstZone,hour:"2-digit",hourCycle:"h23"});
  let chartBins, chartStep, periods, bands, selected, firstBand, peak;

  function inspect() {
    for (const button of panel.querySelectorAll("[data-depth-index]"))
      button.setAttribute("aria-pressed",String(Number(button.dataset.depthIndex) === selected));
    const {start,scan} = periods[selected];
    const time = scan?.at ?? start*3600;
    const parts = [day.format(time*1000) + " " + hour.format(time*1000) + " PST"];
    if (!scan) parts.push("No scan");
    else if (scan.stock == null) parts.push("Price quote only");
    else if (!scan.stock) parts.push("Sold out");
    else {
      parts.push(observedNumber(scan.stock) + " units listed");
      if (scan.count != null) parts.push(observedNumber(scan.count) + " auctions");
      if (scan.tiers.length) parts.push("Lowest ask " + money(scan.tiers[0].price));
      const need = quantity.valueAsNumber;
      if (quantity.value && quantity.validity.valid) {
        if (need > scan.stock) parts.push("Too few units to buy " + need);
        else if (scan.tiers.length) {
          const marginal = scan.tiers.find(tier => tier.cumulative >= need);
          parts.push("Unit #" + need + " at " + money(marginal.price));
          if (scan.lots) {
            const quote = AuctionMath.call("quoteStacks",scan.lots,need);
            if (quote && Number.isSafeInteger(quote.cost))
              parts.push("Batch buyout " + money(quote.cost) + " for " + observedNumber(quote.units) + " units");
          } else parts.push("Stack sizes unavailable");
        } else parts.push("Price breakdown unavailable");
      }
    }
    panel.querySelector("[data-depth-detail]").textContent = parts.join(" · ");
  }

  function headerMarkup(slice,first) {
    const subdaily = (interval.value === "chart" ? chartStep : Number(interval.value)) < 24;
    const groups = [];
    const headers = slice.map(({start,hours},i) => {
      const ms = start * 3600000;
      const group = (subdaily ? day : month).format(ms);
      if (groups.at(-1)?.label === group) groups.at(-1).span++;
      else groups.push({label:group,span:1});
      const end = (start + hours - 1) * 3600000;
      let label = day.format(ms) + " " + hour.format(ms);
      if (hours > 1) label += " – " + day.format(end) + " " + hour.format(end);
      label = esc(label + " PST");
      return '<th scope="col"><button type="button" data-depth-index="'+(first+i)+'" title="'+label+'" aria-label="'+label+'">'+
        esc((subdaily ? hourNumber : dayNumber).format(ms))+'</button></th>';
    });
    const groupHeaders = groups.map(({label,span}) => '<th scope="colgroup" colspan="'+span+'">'+esc(label)+'</th>');
    const colgroups = groups.map(({span}) => '<colgroup span="'+span+'"></colgroup>');
    return '<colgroup></colgroup>'+colgroups.join("")+'<thead><tr><th scope="col" rowspan="2">Unit ask<small>'+
      (subdaily ? "Hour" : "Day")+' · PST</small></th>'+groupHeaders.join("")+'</tr><tr>'+headers.join("")+'</tr></thead>';
  }

  function timePageEnd() {
    // Count pages back from the latest interval so the most recent page is full.
    return periods.length - Math.floor((periods.length - 1 - selected) / pageSize) * pageSize;
  }
  function draw() {
    const end = timePageEnd(), first = Math.max(0,end-pageSize);
    const slice = periods.slice(first,end);
    const field = metric.value;
    const priceLabel = price => {
      if (band.value === "exact" && !Number.isInteger(price)) {
        const copper = Number((price % 100).toFixed(6));
        return money(Math.floor(price)).replace(/\d+c$/, copper + "c");
      }
      return money(price).replace(/ 0c$/, "");
    };
    const visibleBands = bands.slice(firstBand,firstBand + rowsPerPage);
    const rows = visibleBands.map(({low,high},i) => {
      const label = low === high ? priceLabel(low) : priceLabel(low) + (Number(band.value) ? "–<" : "–") + priceLabel(high);
      const cells = slice.map(({scan}) => {
        if (!scan) return '<td class="depth-gap">—</td>';
        const cell = scan.cells?.get(firstBand + i);
        const value = cell ? cell[field] : (scan.cells ? 0 : null);
        if (value == null) return '<td class="depth-unknown">?</td>';
        const shade = value ? 12 + 68 * Math.sqrt(value/peak[field]) : 0;
        return '<td'+(shade >= 50 ? ' class="depth-dense"' : '')+' style="--depth-fill:'+shade.toFixed(1)+'%">'+observedNumber(value)+'</td>';
      });
      return '<tr><th scope="row">'+esc(label)+'</th>'+cells.join("")+'</tr>';
    }).reverse();
    table.innerHTML = headerMarkup(slice,first)+'<tbody>'+rows.join("")+'</tbody>';
    panel.querySelector("[data-depth-empty]").hidden = !!bands.length;
    previous.disabled = first === 0;
    next.disabled = end === periods.length;
    panel.querySelector("[data-time-pager]").hidden = periods.length <= pageSize;
    panel.querySelector("[data-depth-pages]").textContent = (first+1)+"–"+(first+slice.length)+" of "+periods.length+" intervals";
    lower.disabled = firstBand === 0;
    higher.disabled = firstBand + rowsPerPage >= bands.length;
    panel.querySelector("[data-price-pager]").hidden = bands.length <= rowsPerPage;
    panel.querySelector("[data-price-pages]").textContent = (firstBand+1)+"–"+(firstBand+visibleBands.length)+" of "+bands.length+" bands";
    inspect();
  }

  function remember(index) {
    selected = index;
    const {start,scan} = periods[index];
    depthSelection.hour = scan ? Math.floor(scan.at / 3600) : start;
  }
  table.onclick = event => {
    const button = event.target.closest("[data-depth-index]");
    if (button) {
      remember(Number(button.dataset.depthIndex));
      inspect();
    }
  };

  function revealColumn() {
    const scroller = panel.querySelector(".item-table-scroll");
    if (scroller.scrollWidth <= scroller.clientWidth) return;
    const button = panel.querySelector('[data-depth-index][aria-pressed=true]').getBoundingClientRect();
    const left = panel.querySelector("th[rowspan]").getBoundingClientRect().right;
    const right = scroller.getBoundingClientRect().right;
    if (button.left < left) scroller.scrollLeft += button.left - left;
    else if (button.right > right) scroller.scrollLeft += button.right - right;
  }
  function turnTime(direction) {
    const end = timePageEnd();
    remember(direction < 0 ? end - pageSize - 1 : end);
    draw();
    revealColumn();
  }
  function turnPrice(direction) {
    firstBand += direction * rowsPerPage;
    depthSelection.price = bands[firstBand].low;
    draw();
  }
  function regroupPrices() {
    bands = depthBands(periods,band.value);
    const index = bands.findLastIndex(b => b.low <= depthSelection.price);
    firstBand = Math.floor(Math.max(0,index) / rowsPerPage) * rowsPerPage;
    peak = {units:1,auctions:1};
    for (const {scan} of periods) for (const cell of scan?.cells?.values() || []) {
      peak.units = Math.max(peak.units,cell.units);
      peak.auctions = Math.max(peak.auctions,cell.auctions ?? 0);
    }
    draw();
  }
  function regroupTime() {
    panel.hidden = !chartBins.length;
    if (panel.hidden) return;
    const last = chartBins.at(-1);
    const bins = interval.value === "chart" || Number(interval.value) === chartStep ? chartBins :
      AuctionMath.call("listingHistory",[],[],chartBins[0].start,last.start+last.hours-1,Number(interval.value));
    periods = depthPeriods(item,report.covered_hours || [],bins);
    selected = periods.findIndex(p => p.start <= depthSelection.hour && depthSelection.hour < p.start+p.hours);
    if (selected < 0) selected = periods.findLastIndex(p => p.scan?.tiers.length || p.scan?.stock === 0);
    if (selected < 0) selected = periods.length-1;
    regroupPrices();
    revealColumn();
  }
  previous.onclick = () => turnTime(-1);
  next.onclick = () => turnTime(1);
  lower.onclick = () => turnPrice(-1);
  higher.onclick = () => turnPrice(1);
  interval.onchange = () => { saved.depthInterval = interval.value; save(); regroupTime(); };
  band.onchange = () => {
    saved.depthBand = band.value;
    save();
    delete depthSelection.price;
    regroupPrices();
  };
  metric.onchange = () => { saved.depthMeasure = metric.value; save(); draw(); };
  quantity.oninput = () => {
    if (quantity.value && quantity.validity.valid) { saved.depthQuantity = quantity.valueAsNumber; save(); }
    inspect();
  };
  return (bins,step) => {
    chartBins = bins;
    chartStep = step;
    regroupTime();
  };
}
