"use strict";

function priceDepthPanel() {
  return `<section class="route-panel price-depth" aria-labelledby="pd-title">
    <h2 id="pd-title">Price depth over time</h2>
    <p class="hint">Stock at each unit ask. Each column uses the latest stock observation in the interval selected above.</p>
    <div class="depth-controls">
      <label>Color by<select id="pd-measure"><option value="units">Listed units</option><option value="auctions">Auction count</option></select></label>
      <label>Units to buy<input id="pd-quantity" type="number" min="1" max="10000" step="1" value="10"></label>
    </div>
    <div class="depth-key hint"><span><i></i> Fewer to more</span><span>0 = empty</span><span>? = detail unavailable</span><span>— = no scan</span></div>
    <div class="item-table-scroll" tabindex="0" aria-label="Price depth by time in PST"><table class="depth-grid"><thead></thead><tbody></tbody></table></div>
    <p class="hint" data-depth-empty hidden>No price breakdown was recorded in this range.</p>
    <div class="depth-pages"><button id="pd-prev" type="button">Earlier</button><span data-depth-pages></span><button id="pd-next" type="button">Later</button></div>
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
      if (row?.[2] != null) return {start, scan:depthObservation(row,item.level_books)};
      if (row && !quote) quote = row;
    }
    return {start, scan:quote ? depthObservation(quote,item.level_books) : null};
  });
}

function depthBands(periods) {
  const prices = new Set();
  for (const {scan} of periods) for (const tier of scan?.tiers || []) prices.add(tier.price);
  const sorted = [...prices].sort((a,b) => a-b);
  const width = Math.ceil(sorted.length / 12);
  const bands = [];
  const index = new Map();
  for (let i=0; i<sorted.length; i+=width) {
    const group = sorted.slice(i,i+width);
    for (const price of group) index.set(price,bands.length);
    bands.push({low:group[0],high:group.at(-1)});
  }
  for (const {scan} of periods) {
    if (!scan || (!scan.tiers.length && scan.stock !== 0)) continue;
    scan.cells = bands.map(() => ({units:0, auctions:0}));
    for (const tier of scan.tiers) {
      const cell = scan.cells[index.get(tier.price)];
      cell.units += tier.units;
      cell.auctions = cell.auctions == null || tier.auctions == null ? null : cell.auctions + tier.auctions;
    }
    // If all units fall in one band, a reported total also gives its auction count.
    const occupied = scan.cells.filter(cell => cell.units);
    if (occupied.length === 1 && scan.count != null) occupied[0].auctions = scan.count;
  }
  return bands;
}

let depthSelection;
function bindPriceDepth(page, item) {
  const panel = page.querySelector(".price-depth");
  const metric = $("pd-measure"), quantity = $("pd-quantity");
  const previous = $("pd-prev"), next = $("pd-next");
  const key = [report.region, report.market, item.id].join("/");
  if (depthSelection?.key !== key) depthSelection = {key};
  metric.value = saved.depthMeasure === "auctions" ? "auctions" : "units";
  quantity.value = saved.depthQuantity || 10;
  const pageSize = 8;
  const day = new Intl.DateTimeFormat(undefined,{timeZone:pstZone, month:"short",day:"numeric"});
  const hour = new Intl.DateTimeFormat(undefined,{timeZone:pstZone, hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
  let periods, bands, selected, first, peak;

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

  function draw() {
    const slice = periods.slice(first,first+pageSize);
    const headers = slice.map(({start},i) => {
      const ms = start * 3600000;
      return '<th scope="col"><button type="button" data-depth-index="'+(first+i)+'">'+esc(day.format(ms))+'<small>'+esc(hour.format(ms))+'</small></button></th>';
    });
    panel.querySelector("thead").innerHTML = '<tr><th scope="col">Unit ask<small>Time in PST</small></th>'+headers.join("")+'</tr>';
    const field = metric.value;
    const rows = bands.map(({low,high},index) => {
      const label = low === high ? money(low) : money(low) + " – " + money(high);
      const cells = slice.map(({scan}) => {
        if (!scan) return '<td class="depth-gap">—</td>';
        const value = scan.cells?.[index][field];
        if (value == null) return '<td class="depth-unknown">?</td>';
        const shade = value ? 12 + 68 * Math.sqrt(value/peak[field]) : 0;
        return '<td'+(shade >= 50 ? ' class="depth-dense"' : '')+' style="--depth-fill:'+shade.toFixed(1)+'%">'+observedNumber(value)+'</td>';
      });
      return '<tr><th scope="row">'+esc(label)+'</th>'+cells.join("")+'</tr>';
    }).reverse();
    panel.querySelector("tbody").innerHTML = rows.join("");
    panel.querySelector("[data-depth-empty]").hidden = !!bands.length;
    previous.disabled = first === 0;
    next.disabled = first + pageSize >= periods.length;
    panel.querySelector("[data-depth-pages]").textContent = (first+1)+"–"+(first+slice.length)+" of "+periods.length+" intervals";
    inspect();
  }
  function select(index) {
    selected = index;
    depthSelection.hour = periods[index].start;
    inspect();
  }
  panel.querySelector("thead").onclick = event => {
    const button = event.target.closest("[data-depth-index]");
    if (button) select(Number(button.dataset.depthIndex));
  };
  function turn(direction) {
    first += direction * pageSize;
    selected = direction < 0 ? Math.min(first+pageSize,periods.length)-1 : first;
    depthSelection.hour = periods[selected].start;
    draw();
  }
  previous.onclick = () => turn(-1);
  next.onclick = () => turn(1);
  metric.onchange = () => { saved.depthMeasure = metric.value; save(); draw(); };
  quantity.oninput = () => {
    if (quantity.value && quantity.validity.valid) { saved.depthQuantity = quantity.valueAsNumber; save(); }
    inspect();
  };
  return bins => {
    panel.hidden = !bins.length;
    if (!bins.length) return;
    periods = depthPeriods(item,report.covered_hours || [],bins);
    bands = depthBands(periods);
    peak = {units:1,auctions:1};
    for (const {scan} of periods) for (const cell of scan?.cells || []) {
      peak.units = Math.max(peak.units,cell.units);
      peak.auctions = Math.max(peak.auctions,cell.auctions ?? 0);
    }
    selected = bins.findIndex(b => b.start <= depthSelection.hour && depthSelection.hour < b.start+b.hours);
    if (selected < 0) selected = periods.findLastIndex(p => p.scan?.tiers.length || p.scan?.stock === 0);
    if (selected < 0) selected = periods.length-1;
    first = Math.floor(selected/pageSize)*pageSize;
    draw();
  };
}
