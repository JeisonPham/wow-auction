# WoW Auction Monitor

A local auction scanner and market dashboard for WoW Forever. The scanner evaluates 2,051 catalog recipes across 14 professions and class skill lines, including recipes your characters have never learned. The default market is **Forever-US / Normal-Alliance**.

## Choose a server and faction

Use **Auction house** in the dashboard header to switch markets. A standard installation includes **Normal Alliance**, **Normal Horde**, **PvP Alliance**, and **PvP Horde** in the configured region. Each market has its own prices, listings, characters, opportunities, scan queue, calendars, and supply-and-demand history. Switching on an item or route page keeps its address in the new market so you can compare it in another tab.

`WOW_REGION` and `WOW_MARKET` select the default market at `/`. Use `WOW_MARKETS` in the **server’s `.env`** to set the additional markets. Unqualified entries use the default region. A region prefix selects another region, and a blank list serves only the default. This example enables four markets across two regions.

```dotenv
WOW_REGION=Forever-US
WOW_MARKET=Normal-Alliance
WOW_MARKETS=Normal-Horde,PvP-Horde,Forever-EU/Roleplay PvP-Alliance
```

Run `docker compose up -d --build --wait` after editing the server settings. The current Docker volume keeps the original market’s data. Additional markets have their own directories. Changing the default or disabling and later re-enabling a market preserves its saved data.

On the **gaming PC**, put the same three settings in `client.env` and run `python3 start.py client` (Windows: `py -3 start.py client`). The launcher installs the updated add-on. Run `/wamsync full` at the faction capital on each character you want to scan, then `/reload`. One uploader sends the markets with saved data and downloads the matching queues. A TSM AppHelper file that omits its region is assigned only to the client’s primary region. For an exact custom upload URL, set `WOW_MARKETS` explicitly if the endpoint accepts more than one market.

Bookmarks include the market, for example `/m/Forever-US/PvP-Horde/item?item=2770`. `GET /api/markets` lists the configured markets and URL prefixes. These prefixes also work for API reads such as `/m/Forever-US/PvP-Horde/api/report`. Unprefixed requests use the default market. The bundled uploader sends the region and market with each request.

The catalog and built-in data providers target **WoW Forever**. Blizzard and Broker coverage varies by region and ruleset. You can configure a Blackwater market for supported provider prices. The in-game scanner collects Alliance and Horde capital auctions. Use `/wamsync status` to see the market identified in game.

## Upload from your gaming PC to a hosted REST API

**WoW Auction Sync** scans the auction house and shows opportunities in-game. To send a scan to your online database, type `/reload` after the scan finishes. WoW writes the results to disk, and the Python uploader on your gaming PC sends them to your server over HTTPS. The client connects to the scanner’s REST API. The bundled server handles storage and displays the latest accepted snapshot on your dashboard.

### Connect to your server

1. Get the **server URL**, **upload token**, **region**, and **market** from your host. The upload token is the password the API uses to accept uploads. If you host the bundled scanner yourself, use the value of `WOW_UPLOAD_TOKEN` from the server’s `.env` beside `start.py`. For a new server, follow [Host on a domain](#host-on-a-domain).
2. On the gaming PC, extract the **full scanner source package** and open the folder containing `start.py`. The launcher runs with Python 3. The add-on reads auction listings in WoW, and the client uploads those saved listings, stack sizes and buyouts as soon as you reload or log out. TSM Desktop is optional.
3. Create a plain-text file named **`client.env`** beside `start.py` on the gaming PC. For the bundled scanner, use the following example. Replace `auction.example.com` with your domain and use the region and markets you play on, as configured on your server.

```dotenv
WOW_SERVER_URL=https://auction.example.com
WOW_REGION=Forever-US
WOW_MARKET=Normal-Alliance
```

Use **one** URL setting in `client.env`, according to what your host gave you.

| What your host gave you | URL setting | What the uploader does |
| --- | --- | --- |
| The base URL of the bundled scanner | `WOW_SERVER_URL=https://auction.example.com` | Uploads to `/api/scans` and downloads the server’s targeted scan queue. |
| An exact upload endpoint, including its path | `WOW_UPLOAD_URL=https://auction.example.com/api/scans` | Posts to that exact address. Use the full path your host supplied. |

### Install or update the gaming PC add-on

From the folder containing `start.py`, run the command for your gaming PC. When prompted for **API bearer token**, paste just the token value. For unattended use, you can set `WOW_UPLOAD_TOKEN` in your private `client.env` or set `WOW_UPLOAD_TOKEN_FILE` to the path of a file containing the token.

| Platform | Install the add-on and keep uploading | Install the add-on for offline play |
| --- | --- | --- |
| Windows PowerShell | `py -3 start.py client` | `py -3 start.py install` |
| macOS or Linux | `python3 start.py client` | `python3 start.py install` |

Client mode installs or updates **WoW Auction Sync** before starting the uploader. The terminal prints the add-on folder. It preserves your scan queue and saved scans. Leave the terminal running while you play. For future updates, extract the new package and restart the uploader with the same command. Use `Ctrl+C` to stop it.

For a custom WoW installation, set `WOW_GAME_DIR` in `client.env` or pass `--wow-dir` with the game folder or its parent. You can also supply the URL directly on the command line. This Windows example uses a custom game location.

```powershell
py -3 start.py client --wow-dir "D:\Games\World of Warcraft" --server "https://auction.example.com"
```

For a host that gave you an exact endpoint, use `--upload-url "https://auction.example.com/api/scans"`. Add `--once` to send the current saved snapshot and exit.

### Save your first scan

1. Start WoW, enable **WoW Auction Sync** in the AddOns list, and visit your faction capital’s auction house. If you installed an update while logged in, type `/reload` to load it. Open the auction house and type `/wamsync opportunities`. The panel uses a recent full scan or requests one, then automatically searches for missing route prices across every page. Keep the auction house open while **Checking route prices** runs.
2. Watch **routes priced** in the panel. When chat says **Scan complete. Type /reload to save.**, type `/reload`. Results appear in-game before this step. Reloading writes the scan to `WowAuctionSync.lua` so the uploader can read it.
3. Check the uploader terminal. It polls for file changes every 15 seconds by default. With the bundled server, **accepted revision** means the server saved the upload. **unchanged revision** means the same snapshot was already there. An upload-only host may return **uploaded revision**.
4. Open your bundled dashboard at `https://auction.example.com/`. Check **Last upload** for the receipt time, then open **Market prices**, find an item you scanned, and check its **Last check**, **Checked units**, and **Checked average**. For a second confirmation, open `https://auction.example.com/api/status` and match `upload_revision` to the number in your terminal. For a custom upload-only API, use its receipt and the verification view your host provides.

**During play**, use **Recheck route** before buying or **Follow** to recheck the selected route about once a minute while the panel and auction house stay open. Type `/reload` after a completed recheck when you want the web dashboard to receive it. [In-game opportunity controls](#find-opportunities-at-the-auction-house)

### Enable Battle.net character sign-in

The dashboard can import the signed-in player’s WoW Forever characters for the selected region. The profession and material filters also work without signing in.

1. In the [Battle.net developer portal](https://develop.battle.net/access/clients), create a client or edit the one already used for auctions. Add the exact HTTPS redirect URL for your dashboard, for example `https://auction.example.com/auth/battlenet/callback`. Every market uses the same callback.
2. Run `python3 start.py --init-only` on the server to add missing settings to `.env`. Fill in `WOW_BLIZZARD_CLIENT_ID`, `WOW_BLIZZARD_CLIENT_SECRET` and `WOW_BATTLENET_REDIRECT_URI`. Use the full registered URL for the last setting. The same client credentials enable Blizzard auction updates. Leave the redirect URL blank to run auction updates alone.
3. Rebuild with `docker compose up -d --build --wait`, or restart the native server. Open the dashboard on the registered domain, choose **Opportunities** or **Professions**, and select **Sign in with Battle.net**. Grant access to your WoW profile, then choose a character. **Refresh characters** repeats the import.

The dashboard requests the `wow.profile` permission. It keeps a private roster in server memory for up to eight hours, identified by an HTTP-only browser cookie. The import process discards the access token after reading the roster. **Sign out** removes the dashboard session. Restarting the server also clears sessions. Choosing another region requires a new import.

Characters with a known different faction or ruleset appear under **Other auction houses**. Switch the auction house to use one of them. A character with missing market information is labeled **Market unconfirmed**. Battle.net can list a character before its profession profile is available. When that happens, the dashboard applies the available character level and you can enter a profession skill manually. [Forever profile availability](https://blizzard.pinta.land/forever/characters-and-guilds/)

### Connect the Blizzard Auction House API

1. Sign in to Battle.net, choose **Create New Client**, and enter a client name and intended use. Open **Manage Client** to copy the **Client ID** and **Client Secret**. The scanner uses the server-to-server client credentials flow. [Battle.net Developer Portal – API Access](https://develop.battle.net/access/clients)
2. On the **server**, run `python3 start.py --init-only` in the project folder. This adds the two fields to the private `.env` beside `start.py`, including on existing installations. Fill them in with your own values. Leaving both blank disables Blizzard pulls.

   ```dotenv
   WOW_BLIZZARD_CLIENT_ID=your_client_id
   WOW_BLIZZARD_CLIENT_SECRET=your_client_secret
   ```

3. Run `docker compose up -d --build --wait`. On the dashboard, **Blizzard Auction House** shows the item count, latest snapshot time, last check and any error. The same information is available under `blizzard` in `/api/status`. A successful pull needs only the server and the two credentials.
4. Open **Market prices** to see which source won for an item. The server checks Blizzard on startup and hourly, using the existing `WOW_REGION` and `WOW_MARKET`. Supported Forever markets are US, EU, KR and TW with Normal, PvP, Roleplay or Roleplay PvP rulesets and Alliance, Horde or Blackwater houses. For example, `Forever-US` and `Normal-Alliance` select ruleset 2 and house 111. [Forever auction endpoints](https://us.forums.blizzard.com/en/blizzard/t/wow-forever-api-what-works-so-far-plus-a-ts-client/60334) · [Ruleset and faction house IDs](https://hyjal.cc/auctions/us/pvp/alliance/item/279960/lodestone)

Blizzard’s planning quote is the **lowest listed buyout per unit** for the base item. The scanner divides a stack buyout by its quantity and reads the unit price directly for commodities. It skips bid-only listings and modified variants. Each quote uses the corresponding snapshot’s `Last-Modified` time. Unchanged snapshots, empty houses and failed requests preserve earlier quotes with their original timestamps. **Current listings** and TSM shopping ceilings continue to use in-game scans for purchasable quantities.

### Import Booty Bay Broker prices

The **server** can fetch Booty Bay Broker prices while your gaming PC is offline. The **gaming client** reads listings at the in-game auction house. Open **Market prices** to see both observations. **Latest available prices** compares the observation times from your scan, Blizzard, TSM and Broker for each item in the matching market. **Current listings** and TSM shopping ceilings use your in-game stack sizes, quantities and buyouts.

1. On the **server**, open the `.env` beside `compose.yaml`. Set `WOW_BROKER_URLS=auto` to build the watchlist from the bundled recipe catalog. This covers auctionable reagents, crafted outputs and disenchant materials, including unlearned recipes. The server checks shared reagents first and queries each distinct item once per pass. Booty Bay Broker requires prior written permission for automated collection with either automatic selection or a manual watchlist. [Booty Bay Broker terms, section 4](https://bootybaybroker.com/terms)

```dotenv
WOW_BROKER_URLS=auto
WOW_BROKER_DELAY_SECONDS=5
```

2. In the server project folder, run `docker compose up -d --build --wait`. Prices appear as individual pages complete. At the default five-second delay a single-market catalog pass takes at least 2 hours 48 minutes, plus request time. All enabled markets share the request delay and rate-limit backoff. The next pass starts an hour after completion. The server reads **Lowest buyout** and **Last seen** for its configured region, ruleset and faction. Missing listings leave previous observations at their original timestamps. A rate limit delays further requests, and an access denial pauses fetching until restart.
3. On the dashboard, **Booty Bay Broker prices** shows fresh coverage, the last server pull and any error. Use `docker compose logs -f dashboard` for the pull log. Expand an item to see its Broker buyout and observation time. A scan that finds zero stock updates the checked quantity. The latest recorded unit price remains available for planning.
4. On the **gaming PC**, run `py -3 start.py client` (macOS or Linux: `python3 start.py client`), scan at the auction house and type `/reload` to upload. The client uses the prices observed in WoW and works without TSM Desktop. To also upload existing TSM AppHelper estimates for planning, run `start.py client --include-tsm` with your usual Python command.

To track specific items, set `WOW_BROKER_URLS` to a space-separated list of English WoW Forever item-page URLs instead of `auto`. An empty setting disables Broker requests. For a one-time import of saved pages, `python3 start.py broker --html "Runecloth.html" --preview` shows the parsed copper price and timestamp locally. Omit `--preview` and supply the bundled server URL and upload token to send it. This manual uploader accepts the existing `client.env` settings. Older observations cannot overwrite newer prices. [Example item page](https://bootybaybroker.com/forever/item/14047/runecloth)

### Custom endpoint contract

The client sends an HTTPS POST to the exact URL with `Authorization: Bearer <token>` and `Content-Type: application/gzip`. The body is gzip-compressed JSON with `version`, `revision`, `region`, `market`, `snapshot`, and `targeted`. On success the API can return an empty 2xx response, such as `204 No Content`, or a JSON object with the matching numeric `revision` and an optional `status`. Return an HTTP error if the upload fails. The bundled scanner implements this contract at `POST /api/scans`. [Snapshot fields](wow-auction-monitor-rebuild-guide.md)

## Hosting the bundled scanner

### Test locally with Docker Compose

From the project folder with Docker running, initialize the server token on first use and start the dashboard.

```sh
python3 start.py --init-only
docker compose up -d --build --wait
```

On Windows, use `py -3 start.py --init-only`. Initialization finishes silently and creates `.env` beside `start.py` if the file is missing. Use its `WOW_UPLOAD_TOKEN` value at the gaming PC's bearer-token prompt. For subsequent server updates, run just the Compose command. The `--wait` flag makes the command return after the dashboard passes its health check.

Open **http://127.0.0.1:8765/**. For a local upload test, use **http://127.0.0.1:8765/api/scans** as the client's upload URL. Run `docker compose logs -f dashboard` to follow the logs, or `docker compose down` to stop the scanner and keep its data.

### Host on a domain

On the server, extract the project and run the two Docker Compose setup commands above. Initialization creates a private `.env` next to `start.py`. If you use a different region or market, set `WOW_REGION` and `WOW_MARKET` in that file before starting Compose. You can also start the server with `python3 start.py server`.

Point your domain’s DNS at the server. On that host, configure your HTTPS reverse proxy to forward the domain’s paths, including `/api/`, to `http://127.0.0.1:8765` and pass through the `Authorization` header. From the gaming PC, open `https://auction.example.com/healthz` using your own domain. The bundled service responds with `ok`. Give the gaming PC that domain’s base URL and the server’s upload token.

The bundled scanner stores the accepted snapshot at `/data/scan-upload.json.gz` inside the `dashboard-data` Docker volume for the original market. Each additional market uses `/data/markets/<region>/<market>/scan-upload.json.gz`. The server restores each market after a restart. Keep the same Compose project name when updating to reuse the volume. **Last upload** shows the server receipt time. **Estimate age** tracks the TSM estimate timestamp.

Set `WOW_PORT` in the server's `.env` to change the host port. The server also fetches public TSM estimates. Set `WOW_TSM_PUBLIC=0` to disable the public TSM feed. A native server uses `python3 start.py server --native` with Rust, curl and Python 3 with the standard sqlite3 module installed and stores data in `local-data/`.

### Optional Docker-hosted TSM Desktop

For an all-in-one installation, run `python3 start.py server --desktop` on the machine with the game files. Supply `--wow-dir` for a custom installation. Open **http://127.0.0.1:5800/**, sign in to TSM, select `/wow` and enable AppHelper. This optional image bundles the Linux amd64 desktop app, its browser and the watcher. It preserves the desktop profile in `tsm-profile`. Only the Forever `Interface/AddOns` mount is writable in the game directory. Set `WOW_TSM_PORT` to change the desktop port. [Browser sandbox profile sources](container/MOBY-LICENSE.txt)

## Browse crafts and plan professions

### Find opportunities at the auction house

On the gaming PC, install the updated **WoW Auction Sync** add-on using the [installation steps](#install-or-update-the-gaming-pc-add-on). At your faction capital auction house, click **Opportunities** or type `/wamsync opportunities`. It requests a full scan when you open it without a recent full snapshot. The results appear in-game as soon as the scan and calculations finish. Fresh scans update reagent costs immediately. To price auction sales, keep the PC uploader connected to the bundled server and type `/reload` after it writes the current hour’s sale averages. Vendor payouts are available directly in-game.

- **Scan all** reads the auction house and evaluates eligible recipes across the bundled catalog, including unlearned crafts. It checks craft → vendor, craft → auction, craft → disenchant, buy → vendor and buy → disenchant. The list includes losses and unpriced crafts. Select **All margins** to toggle profitable-only results. Search by name, profession, route or `chained`.
- After the bulk scan, **Checking route prices** searches distinct items missing usable prices, including recipe inputs, outputs and disenchant materials. Items shared by more recipes go first. If the bulk request times out, the add-on keeps the previous snapshot and starts those searches automatically. The panel updates during the checks. **X of Y routes priced** counts routes with both a batch cost and proceeds under your current filters. A confirmed sellout or insufficient stock can still leave a route unpriced.
- **Recheck route** searches the current listings for that route’s raw inputs and auction sale outputs. **Recheck page** checks the distinct items behind the eight visible rows. Use these between full scans. WoW throttles full scans and individual searches. Progress is reported every ten seconds while scanning. [Auction house replication](https://warcraft.wiki.gg/wiki/API_C_AuctionHouse.ReplicateItems)
- **Follow** requests a recheck of the selected route about once a minute while the panel and auction house are open. The add-on finishes each scan before starting another. Closing either window or using `/wamsync cancel` stops following. New checks replace older prices for just those items, including an explicit empty result when the auctions sold out. A reagent purchase quote expires after 15 minutes. The selected priced route shows the age of its oldest auction purchase quote.
- Set **Runs** for the batch size and **Min. profit (c)** for the copper to reserve across the batch. Select a route to see purchase quantities, production steps, projected profit, repeat gold/hour where applicable, and capped searches you can copy into TSM Shopping. Press Enter to apply a number. Confirm each purchase in-game and keep within the displayed stack quantity.

The in-game planner compares whole-stack costs with known vendor prices. It compares a direct recipe with locally priced intermediate crafts and disenchant steps up to three levels deep. For each reagent it considers the lowest unit-cost producer from the previous level and prices the combined shopping list against available stock. Other combinations can be cheaper. Auction exits use the server’s hourly sale forecast for each output, then deduct the 5% auction cut and 15% sale reserve. Craft output and disenchant materials use planning quantities and expected yields. In-game margins cover purchases for the selected batch and assume no mailing charges.

To publish the new prices to the web dashboard, type `/reload` after scanning and keep the updated PC uploader running. The uploader preserves each item’s search time, including when it groups a long sweep into the API’s 128-capture limit. Older uploads use the timestamps they recorded.

### Use the web dashboard

Open **Opportunities** or **Professions** to see all crafts the planner evaluates for your market, including unlearned recipes and crafts with insufficient reagent stock. **Profit per run** defaults to **All margins**. Choose **Profitable** for gains above zero, **Break-even** for zero profit, **Loss** for negative profit, or **Unknown** when the planner lacks a cost or sale value. Check the **Stock** column separately for reagent availability.

**Max. profession skill** limits recipes to a skill rank you enter. For example, choose Tailoring and enter 150 to find tailoring routes that require at most 150 Tailoring, including intermediate tailoring steps. With **All professions**, each required skill must fit under the limit. The list shows the highest required rank for each profession in a route. A skill limit excludes unknown ranks for the skills being checked and excludes routes with no skill requirement.

**Crafting material** matches a partial name, an exact item ID or a suggestion from the list. For example, typing `Linen Cloth` finds crafts that consume it directly or in an intermediate step. Matching ingredients appear below the item name. Combine material and skill filters with the existing profit, access and route controls. **Clear filters** also clears the character selection.

Picking a **Battle.net character** checks the character’s level and available profession ranks against the entire route, including disenchanting. For a character with known ranks, each required profession must be present and meet the requirement. Recipe ownership and **Ready now** still use the in-game roster uploaded for the market. [Set up character import](#enable-battlenet-character-sign-in)

**Price basis** defaults to **Monte Carlo forecast** in Opportunities and Professions. The table compares mean one-run profits and shows how often each route earns gold in 512 repeatable trials. The one-run forecast drives the margin filter. **Optimal order**, **Expected order profit** and **Mean gold/hour** use Monte Carlo trials of the recommended quantity against recorded reagent listings. Both overview tables assume unlimited purchasing gold. Reagent availability, whole-stack costs and the maximum craft count still limit each order. The hourly column also shows the standard deviation (SD). New Opportunities views sort by expected order profit. Use **Order risk** to keep orders that made gold in at least 90% of trials or whose 5th-percentile profit was positive. Sort by **5th-percentile order profit** to rank the downside for the entire order. Skipped orders contribute zero profit. Auction sales assume a buyer at the modeled price. Open a craft route to set **Available gold** for that item. **Find optimal craft quantity** also lets you adjust the maximum crafts or uncertainty settings. The price deviation defaults to 10% and follows your last simulation setting in this tab.

**Reagent purchase prices** in the default forecast use the freshest eligible in-game or Blizzard listings for each material. One craft is priced for the opportunities table. Opening the route and changing the batch size reprices the full quantity, including any excess units you must buy in a whole stack. The planner compares auction purchases with known vendor prices and can split the order. If there is no usable listing detail, a fresh unit quote can supply a labeled planning estimate. An observed shortage with no vendor leaves the forecast unpriced. The purchase breakdown shows the source, observation age and effective cost per required unit. **Latest available prices** keeps the original unit quote for comparison.

**Auction sale prices** use an item-specific forecast for each realm and faction. Each completed hour contributes at most one positive quote. For each detailed in-game scan, the server divides each stack buyout by its size and uses the lowest price per unit. A scan with only an aggregate price can contribute when it identifies a single listing or unit. Blizzard, Broker and TSM use their recorded unit quotes. The item page shows the last forecast input, its source and its hour. Sold-out and missing hours are skipped. With three qualifying hours in the past seven days, the server takes the median of the latest three readings. When that median falls below the forecast, it sets the forecast to the lower median. Increases are smoothed using elapsed hours. For example, after a steady 69s market, one 38s quote leaves the forecast at 69s. Two consecutive 38s quotes in distinct completed hours bring it to 38s.

The server replays up to 28 days of observations. At each historical hour it compares the available forecasts with the quote exactly **six hours later**. Set `WOW_SALE_HORIZON_HOURS` in the server’s `.env` (1–168, default 6) to match how long you usually wait to sell. After 12 matched forecast/observation pairs, it selects the 3-, 6- or 12-hour half-life with the lowest mean percentage error, counting overestimates twice. With fewer pairs it uses six hours. The item page compares these choices with the latest quote and the previous trimmed seven-day average. **Over reserve** counts forecasts whose price after the 15% reserve still exceeded the later quote. On auction-exit routes, **Historical profit checks** counts how often each method predicted a profitable craft at its historical reagent quote but the later output quote would have produced a loss after auction deductions. It requires matching quotes for all outputs, uses planned yields, and assumes stock availability and no postage. These comparisons measure asking prices. Completed sales and time to sell require transaction records.

For calibrated items, the default Monte Carlo sale spread is the root mean square of historical errors relative to the forecast price, capped at 100%. It retains all downward misses and limits upward misses to the historical 90th percentile so a rare high ask cannot dominate the spread. Sparse items use the dashboard’s price deviation (default 10%). Calibrated draws use a normal distribution truncated symmetrically around the forecast between zero and twice the forecast price, so widening uncertainty preserves its expected price. At the default setting, simulations use the measured spread directly. A 20% setting doubles it, and zero fixes prices. Vendor payouts are fixed.

Craft and disenchant proceeds, the quantity optimizer and TSM shopping ceilings use these historical estimates. Monte Carlo draws vary around each output’s forecast. Reagent purchases still use the selected input pricing basis. The scanner records listings and feed estimates, so the projected proceeds assume a buyer at the modeled price.

**Latest available prices** shows the underlying quotes. For each item, the server compares your full and targeted scans, Blizzard Auction House, TSM (public DBRecent and any uploaded Desktop AppHelper data), and Booty Bay Broker for the same market. The newest positive unit price wins, using the time the source observed it. At equal times, a targeted check wins, followed by a full scan, Blizzard, TSM Desktop, public TSM and Broker. A scan with zero stock updates availability and keeps the last known price for planning. Older prices retain their timestamps and show **Stale** after the server's freshness window (six hours by default). Open a route to see the price source and age for each auction reagent.

Pick **Craft → vendor**, **Craft → disenchant**, or **Craft → auction** in the route filter. The table shows the cost and profit per recipe run. Select the item name to open the route’s own page. You can bookmark the address or open several routes in separate tabs. The link identifies the item, recipe, sale method and direct or chained plan. Browser Back or the link above the title returns to your table with its filters and pagination. Eligible direct buy-to-vendor and buy-to-disenchant routes are also supported.

The route page shows the same optimal craft count, expected order profit, mean gold/hour and hourly standard deviation as the table. **Gold to set aside** shows the upfront cost of the optimal order at recorded prices, including postage for its maximum yield. **Reagent fill rate** shows how often the whole order fit the simulated supply and budget. The batch preview shows profit, total cost including postage, net proceeds and crafting time for your selected batch size. For auction crafts, the break-even ask is the minimum whole-copper price per planned piece that covers the batch after the 5% cut and 15% sale reserve when the planned output sells together. The timing breakdown also shows the hourly rate for completing one batch with cooldowns ready. **Production plan** lists the steps, output and character requirements. **Purchase breakdown** shows the amount and share of spending for each raw reagent. Batch settings, simulations, copied instructions and TSM shopping ceilings use this route’s effective batch size and price basis.

**Materials and outputs** includes a card for each distinct reagent, intermediate craft, disenchant material and finished item. Cards show current quotes, their sources, available stock and known vendor prices. **Hour of day** compares historical median unit prices across the 24 PST hours. **Daily trend** shows a median for each PST date over the last 28 dates, including today. Hover, tap or use the slider to inspect the price and number of sampled days or hours. Items without observations show a coverage message. The item charts use recorded auction unit prices, while the route comparison uses the selected batch and pricing basis.

### Daily market report

Open **Daily market report** on the Market prices homepage for your selected region and faction. The server prepares the seven latest completed PST days from that market’s hourly archive and switches editions after midnight PST. Choose **Previous day**, **One week earlier**, or **Three weeks earlier**. The report shows how many hours had observations and how many items and routes appear on both dates. A quiet or missing day stays visible with its coverage. A late scan can update a past edition.

The price indicator is the median percentage change in matched items’ daily median competitive quotes. Listed supply compares the sum of daily median units across matched items observed in stock on either date. Each direct craft-to-auction and craft-to-disenchant exit is repriced once per day using the current recipe catalog, expected yields, historical reagent price tiers, vendor options, the 5% auction cut and the 15% sale reserve. Costs can use unit quotes when depth is unavailable. The figures describe one planned craft and exclude postage. Both dates use the same pricing rules. The report breaks the change in average per-craft profit into output proceeds and reagent cost. It also counts how many of those same routes cleared break-even. A dated listing records an offer. Measuring realized gold per hour requires sales and play-time records.

### Open item prices and listings

**Listings over time** uses fixed Pacific Standard Time (PST) year-round, like the rest of the dashboard. Select the last 24 hours, 7, 14 or 28 days, or enter PST dates within the archive. View auction counts or listed units by hour, six-hour period, PST day or Monday-start week. Each group shows the median, minimum or maximum of its observed hours. Hover, tap or use the slider’s arrow keys to inspect a period. A verified empty scan counts as zero. Hours without a reading for the selected measure appear as gaps.

**Price depth over time** shares the listings graph’s PST date range. **Time per column** can follow the graph or use hourly, six-hour, daily or weekly intervals. Each column uses the last stock observation in that interval. **Price per row** starts with up to six bands. Choose exact asks to see individual prices, or choose a fixed width such as 5 silver. A row labeled `35s–<40s` includes 35 silver and ends just below 40 silver. Only bands with a recorded ask somewhere in the displayed date range appear. The grid shows up to 32 intervals and 12 price rows per page, with the lowest asks on the first page.

Switch **Color by** between listed units and auction counts. A zero means no stock at that price, a dash means no scan, and a question mark means the scan lacks the requested detail. Select a column and enter **Units to buy** to see the ask of the last unit needed and the batch buyout when the archive records purchasable stack sizes. The purchase can include extra units in a whole stack.

Choose **Prices and listings** in Market prices, **Item prices and listings** on a route, or a material’s name in the purchase breakdown or material cards. Each item has a bookmarkable page such as `/item?item=1001`. The page shows the latest quote and its source, the sale forecast, its sample count and its historical accuracy, the lowest and unit-weighted mean listing prices, vendor prices, and a table ordered by unit ask. Each row gives the stack buyout, stack size, listings, units and cumulative units. The listing snapshot has its own source, observation time and stale flag.

**Supply and demand** plots units against unit ask. Hover, tap, or use the keyboard slider to inspect a price. The solid line shows units listed at or below that price in the latest listing snapshot. The dashed line estimates demand from units that disappeared at or above that price per observed hour. The server compares priced stock from the same source in adjacent hourly records taken 30–90 minutes apart over the last 28 days. It includes intervals with zero removals and shows the number of qualifying pairs and their total duration. Cancellations, expirations and repricing can look like purchases, while new listings can hide sales. Supply can appear after one scan. A missing demand estimate means there is insufficient comparable history.

**Weekday and hour** compares the last 28 days in PST. For example, Monday at 18:00 shows the median observed unit price, number of listings and listed units across sampled Mondays at that PST hour. Hover over a populated cell for the sample counts. A verified empty scan contributes zero listings and zero units. A price feed with no stock information contributes only a price. Older archives retain their prices and units. Listing counts appear as sources record them, and a dash marks unavailable data. Below the calendar, hover or use the slider on **Daily price trend** to inspect the median price for a PST date.

### What gets prepared after an update

After a scan or price-feed update, the server prepares a complete dashboard for that market. It simulates unit prices for quoted items and prepares batch profit, target-quantity reagent costs and the optimal order for every craft route with the required prices. The optimal order includes craft count, expected profit, mean gold/hour and its standard deviation. Routes with missing data publish the reason. The server also prepares the one-run screening forecast, timing comparisons, order books, charts and calendars.

The full simulations use **5,000 trials**, **10% price and stock deviations**, a **one-run batch**, and the recipe’s recorded yield. The default optimizer compares **up to 100 crafts** with postage off and an unlimited gold budget, subject to observed stock. Results for identical inputs are reused across updates. The server publishes the new snapshot after the calculations finish. The previous snapshot stays available during the rebuild. The server saves the last complete snapshot in each market’s data directory and serves it on restart while the next version builds. A new installation needs one initial build.

The market homepage includes its first 40 alphabetized items in the HTML. Prices are visible as soon as the page renders, even while browser scripts load. Searching and paging load a compact price index. Opportunities and Professions load only items with routes and the simulation figures needed to rank them. The server compresses scripts, styles and the calculation engine for browsers that accept gzip. Versioned script and stylesheet URLs let the browser reuse files until their content changes. Opening an item or route fetches its prepared charts, material data and simulation results. The tab reuses visited pages from the same market update.

An open tab checks for updates every 30 seconds and on **Refresh**. The server can continue serving the previous completed snapshot during a rebuild. Personalized quantities, budgets and simulation settings use background browser calculations. Catalog-wide custom rankings can require the full dataset. **Draw fresh trials** runs an independent sample on demand.

### Price a purchase by its share of the auction house

In **Opportunities** or **Professions**, choose **Price basis → Quantity percentile** and set **Batch size (runs)**. Each reagent uses its required quantity across the batch and the most recent eligible in-game or Blizzard listing snapshot for that item. Open the route to see its percentile, listed units, source and age.

With **Minimum percentile → Auto**, the price is the buyout per unit of the last unit needed when listings are ordered from cheapest to most expensive. A stack of 20 counts as 20 units. If 80 ore are listed at 2c and 20 at 10c, buying 80 uses 2c per unit. Buying 81 reaches the 10c tier and budgets 810c for the batch. Choosing **P90** budgets at least the 90th unit's price even for a smaller order. This is a planning budget at the selected rate. **Current listings** calculates the cash for purchasable whole stacks and provides TSM shopping ceilings.

A known shortage gives an unknown margin unless a vendor can supply the reagent. Older scans that lack price levels, and items with no fresh listing detail, can use a labeled planning estimate. The freshness window is `WOW_MAX_AGE_SECONDS` (six hours by default). The per-item API is `GET /api/purchase-quote?item=2840&quantity=25&floor=50`. The optional floor is 0–100. A priced response includes available units, the chosen rank and percentile, the unit price and the batch budget in copper.

### Find the best observed hours to craft and sell

1. Rebuild the server with `docker compose up -d --build --wait` and keep it running. It records new in-game uploads and updates from each configured Blizzard, TSM and Booty Bay Broker feed while the dashboard is closed. History stays in the existing Docker data volume, separately for each market. It can start with observations already present in the server's saved source snapshots.
2. Open **Opportunities** or **Professions**, set your batch size and open a route. **Crafting and selling hours** loads automatically. The purchase window is the PST hour with the lowest median cost of that route's raw reagents. You can craft after buying them. For an auction sale, the selling window is the hour with the highest median estimated proceeds for the crafted item or its disenchant materials. A vendor pays the same at any hour.
3. Hover over or tap an hour on the interactive chart to see the median batch cost, projected sale proceeds and sampled days. When observations differ across days, the readout also shows the lowest and highest recorded values for that hour. Item unit-price charts show the same observed range. You can also drag the slider or use its arrow keys. The chart covers all 24 PST hours. Diamonds mark the best observed hours, gaps indicate missing observations, and dashed lines mark fixed vendor prices. Open **Hourly medians and sampled days** for the underlying values. A route needs a complete observed basket for each side being compared. Each eligible hour needs observations on at least three distinct days, and at least two eligible hours are required for a comparison. The dashboard shows partial coverage while history accumulates. To look up a single item's lowest and highest unit-price hours, expand it under **Market prices** to see the prepared hourly comparison.

The server keeps a rolling 28-day history. It uses the source's observation time and retains the newest price per item per hour with the same tie priority as the current market report. Repeated polls and uploads count once. Quantity-percentile comparisons apply the selected floor and batch size to archived stock and price levels. The selling-hour chart uses the same per-scan sale quotes as the auction forecast. The buying-hour chart uses observed purchase prices. Auction proceeds include the dashboard's 5% auction cut and 15% sale reserve. The projected margin combines the two hourly medians and deducts configured postage. You may need to hold inventory until the next selling window. The scanner observes listings and feed estimates, so the comparison measures asking prices and cannot establish completed sales or time to sell.

For integrations, `GET /api/price-history?items=2840:25,2770:10&floor=50` returns hourly rows per item as `[hour start in Unix seconds, unit price in copper, purchase budget in copper]`. Format the timestamps with the response’s `timezone` (the fixed-offset IANA zone `Etc/GMT+8`) and display its `timezone_label` (PST). Omit the floor to compare ordinary unit prices. A null budget marks unavailable pricing or insufficient observed supply for the selected percentile. An empty series means the server has no observations in the window.

### Buy reagents at a profitable price in TSM

1. Update the server, PC uploader and **WoW Auction Sync** add-on. Follow the [add-on installation steps](#install-or-update-the-gaming-pc-add-on), restart the uploader and type `/reload` to load the updated add-on. At the capital auction house run `/wamsync full`. After **Scan complete**, type `/reload` again to upload the listings. A targeted `/wamsync scan` also works when the queue covers the necessary items.
2. Open **Opportunities** or **Professions**, set **Price basis** to **Current listings** and set **Batch size (runs)**. The per-run profit filter, per-run ranking and shopping costs use that batch. The overview’s optimal-order columns use the optimizer’s craft limit and unlimited gold. The dashboard prices whole auction stacks, can buy the remaining reagent units from a vendor, and includes the selected postage. For auction sales it applies the auction cut and sale reserve to each output’s forecast. Disenchanting uses expected drops and variable-yield recipes use their planning quantity.
3. Open the route. Under **TSM shopping ceilings**, set **Minimum batch profit (copper)**. The default reserves one copper for the entire batch. For example, a 1g vendor payout with 20s of fixed costs and a 10s profit target leaves 70s for reagents. If the only purchase is 10 ore, the ceiling is 7s per ore. When a reagent uses both sources, the panel lists the vendor quantity and reserves its cost before calculating the auction ceiling. The TSM quantity covers the auction portion. With multiple auction reagents, the dashboard splits the same budget in proportion to the scanned cost of each purchase and rounds each ceiling down.
4. Use **Copy search** beside each reagent and paste it in TSM's Shopping search at the auction house. It matches the item name, applies the maximum unit price and includes the shopping quantity. Check the stack size before confirming each purchase. Buying extra units can exceed the batch budget. Refresh the scan and copy new searches if prices, quantities, or the target change. [TSM Shopping search filters](https://support.tradeskillmaster.com/addon/how-do-i-filter-items-in-my-groups-or-the-base-group)

**Current listings** requires auction quotes from the last 15 minutes, or sooner if the server expires quotes earlier. If a vendor can supply a reagent, the quote can use the vendor even when listings have expired. A reagent with insufficient fresh stock and no vendor gives an **Unknown** batch margin. When the scanned batch falls short of the target, the dashboard can still give a lower buy ceiling to shop for. A copied search keeps its numeric ceiling until you replace it. For large batches with many different stack sizes, the scanner estimates a purchasable combination by unit price and compares finishing stacks. Projected auction proceeds depend on finding a buyer at the modeled sale price.

Buying ceilings are available under **Current listings**.

**Max. character level** includes routes at or below your limit. It checks profession ranks, recipe and pattern learning levels, and disenchanting across every step. If a bind-on-pickup pattern comes only from quests in the catalog, the crafter must also meet the minimum level to accept a qualifying quest. Open a route to see the pattern and its recorded level requirements. A plain buy-to-vendor route is available at level 1. Routes with an unknown level are hidden while a limit is set. Clear the field to see them again.

Choose **Highest mean gold/hour** to rank crafts by the simulated hourly return from one optimal order at the recorded stock with unlimited gold. **Time / run** counts every intermediate craft, one final recipe cast and one disenchant per piece destroyed. A recipe that produces several pieces takes one cast. **Repeat gold/hour** divides net batch profit, including any configured postage, by the full cycle time until the next batch can start. For example, a craft earning 83 copper that takes five seconds and can start once a minute yields about 0.50 g/h on repeat. Timing only the first cast gives 5.98 g/h. Set **Batch size (runs)** in Opportunities or Professions to compare 1–10,000 repetitions of each route. With multiple runs, the **Batch estimate** column shows net profit, total time and known stock shortages for the previewed batch. The two views share this setting and remember it on reload in the same tab. On the route page, **Batch size override** changes just that route in the current view. Clear the override to follow the shared setting. Shopping quantities, postage, production steps, copied instructions and craft simulations use the effective batch size. Batch timing starts with cooldowns ready, includes waits between casts of the same recipe, and ends when the last action finishes. Cooldowns can overlap other work. Travel, switching characters, buying, mailing and selling time are excluded. Shared cooldown groups, character speed bonuses and extra disenchant rolls are outside this estimate. An unrecorded cast uses a flagged three-second estimate. Buy-to-vendor flips have no timed production step.

Vendor routes use the output’s vendor sell price. Disenchant routes use the expected sale value of the materials from all crafted outputs. Both auction exits allow for a 5% auction cut and a 15% sale reserve. Prices are in copper internally. Missing input prices leave the margin unknown. A listed auction price is an estimate of resale value, and disenchant drops vary per roll. See [catalog sources and coverage](src/data/SOURCES.md).

Select **Chained paths** to find ways to produce intermediate reagents. Open a route for a raw shopping list, ordered craft and disenchant steps, professions, and the final sale. The planner keeps a direct-purchase route for comparison and adds an intermediate route when it reduces the purchase cost or supplies missing stock. Repeated uses of the same reagent share the checked stock. Whole recipe batches and reusable surplus are counted within one final run.

The planner looks up to four intermediate sourcing levels deep. At each level it compares direct purchase with up to eight producers ranked by estimated unit cost, with up to 160 producer evaluations per final reagent. This bounds processing time on large markets and can miss other combinations. Disenchant steps use average yields. Extra crafts may be needed to finish an individual order. Expected materials reused later in the path are consumed once, and unused byproducts receive no sale credit. Batch quantities repeat the displayed plan. Price simulations vary reagent prices and the final craft’s output. Intermediate crafts follow the displayed run counts and disenchant materials use expected yields.

**Profession plans** shows the highest projected margin per craft for each profession matching the filters. Selecting **Highest mean gold/hour** or **Highest expected order profit** ranks the profession plans by the corresponding optimal-order estimate. Enter your expected training and pattern spending in gold to calculate the number of crafts needed to earn it back at that margin. This calculation assumes the same prices and enough stock and buyers. The planner prefers a character who already qualifies, then a character who can train without dropping a primary profession. If slots are full it identifies the alt option and what switching on the closest character would entail. A tradeable craft can go to a separate enchanter. A bound output needs both skills on its crafter.

## Connect your characters and check stock

After the [first upload](#save-your-first-scan), add character data if you want profession recommendations.

- On each main or alt, run `/wamsync roster`, including characters with free profession slots. If prompted, expand the Skills pane sections and repeat. Open each character’s own profession windows and run `/wamsync recipes` in each one. Type `/reload` to write those records for upload.
- To scan the bundled server’s suggested items, use the base URL connection and wait for the uploader to report **Updated queue** with a positive item count. Type `/reload` to load the queue, open the auction house, run `/wamsync scan`, and type `/reload` after completion to export the results. You can also run `/wamsync full` directly at the capital auction house for a full snapshot.

The in-game status bar shows elapsed time. The add-on posts progress to chat **every 10 seconds** while a scan is active. A full scan counts listing rows, then shows progress through any individual route checks. Use `/wamsync status` for an immediate update or the last outcome in the current session. Closing the auction house or using `/wamsync cancel` during automatic route checks keeps completed searches. An item that times out counts as skipped and retains its earlier observation. Cancelling a bulk snapshot or a manual targeted scan keeps the previous completed scan.

### Saved database and upload troubleshooting

WoW writes the add-on's account data on `/reload` or logout. Look in the active WoW installation on the gaming PC.

```text
_forever_/WTF/Account/<account>/SavedVariables/WowAuctionSync.lua
```

| What you see | What to check |
| --- | --- |
| **HTTP 401: invalid bearer token** | Use the value of the host’s upload token at the prompt, without the `WOW_UPLOAD_TOKEN=` prefix or the word `Bearer`. If the uploader uses a token file or an environment variable, check that value and restart the client. |
| **HTTP 404** or an unexpected HTML response | Check the URL setting. Use the domain root with `WOW_SERVER_URL`, or the exact upload path with `WOW_UPLOAD_URL`. On a self-hosted server, verify that the reverse proxy forwards `/api/scans`. |
| **HTTP 422** with a scope mismatch | Compare the client’s region and market with **Auction house** on the dashboard. HTTP 404 for a market means the server’s `WOW_MARKETS` list does not include it. |
| **No saved database in WowAuctionSync.lua** | Update the add-on and restart the uploader from the same extracted package. In WoW, run `/reload`, `/wamsync roster`, then `/reload` again. Check the file above for your active account. The uploader can skip an empty account file when another account has data for the selected market. |
| **Waiting for in-game data** | Run `/wamsync status` and compare its region and market with the uploader's settings. Confirm that `--wow-dir` points to the installation you play. After a roster capture or completed scan, use `/reload` and check the file path printed by the uploader. |
| **Waiting for TSM Desktop AppHelper prices** | Update the PC files and restart with `start.py client` to upload saved auction-house scans. If you opted into TSM estimates, confirm that AppHelper has synced the selected market. |
| A route still shows **Unknown** after upload | Choose **Latest available prices**. Open the route to identify a reagent with **No recorded auction price** or a missing sale value. In **Market prices**, compare **Latest unit price** with **Checked units** for that item. |
| **Scan complete** in chat but no new checked prices on the dashboard | Type `/reload` and keep the PC uploader running. After an upload receipt, open **Market prices** and check **Checked average** and **Checked units** for a scanned item. |

For an existing portable bundle, use `python3 client/sync.py sync --bundle scan.json.gz --server URL` with the server token in the environment.

## Simulate auction house reagent prices

### Estimate reagent cost for a finished quantity

Open a craft in **Opportunities** or **Professions**, choose **Estimate cost for a quantity**, and enter **Finished pieces wanted** (1–10,000). For example, enter 20 for twenty pieces of Heavy Dynamite. Every trial rolls the recipe’s output per cast until enough pieces have been produced. Chained routes use the displayed raw reagents per final cast and the plan’s expected intermediate yields.

Each run uses the newest recorded in-game or Blizzard listing snapshot for each reagent in the loaded dashboard update. The input table shows the source, observation time, available units, lowest ask and any vendor price. Older snapshots are marked **Stale** and can be used for forecasts. A snapshot with zero stock can yield a shortage. An unpriced reagent needs listing detail or a known vendor price.

Set the two spreads independently. The defaults use a 10% standard deviation for auction prices and listed stack counts, with 5,000 trials. Each trial draws a price multiplier and a stock multiplier per reagent and applies them across its price tiers. Prices use positive normal draws. Stock counts are rounded to whole stacks and floored at zero. Purchases take cheaper tiers first, compare the cost of a larger finishing stack, and use a fixed-price vendor when cheaper or needed to fill the order. Set both spreads to zero to keep the observed market fixed. Recipe output still varies when its minimum and maximum differ.

For small orders with mixed stack sizes, the estimator compares stack combinations. For large orders, it estimates the spend using the cheapest unit prices first. Results show the cost at current listings for the planned number of casts, the fraction of trials with enough reagents, and which reagents ran short. The median, middle 90% range and 95th-percentile budget cover **only orders that could be filled**. Costs cover purchasing reagents and exclude postage. You can query the simulation inputs using `GET /api/simulation-listings?items=2592,2838`. The endpoint includes the observation time and stale flag. `GET /api/reagent-listings?items=2592,2838` serves fresh snapshots only. Each lot contains the stack size, its full buyout in copper and the number of available stacks.

### Simulate a fixed number of crafts or a unit price

In **Market prices**, expand a reagent and select **Simulate latest unit quote** to vary its latest recorded price. The item page shows the separate forecast used for auction proceeds. In **Professions**, open a craft, set its batch size and mailing options, and select **Simulate craft batch**. The simulation opens with the prices shown in that report. Reopen it after a refresh to use newer quotes.

Choose a price deviation and a trial count, which default to 10% and 5,000 trials. Reagent draws use the purchase quote and the selected spread, redrawing nonpositive prices. Auction outputs use the smoothed forecast and the historical spread when available. The report shows the mean, median, 5th–95th percentile range, and distribution of simulated outcomes.

For a craft, set **Min. pieces per craft** and **Max. pieces per craft**. The simulator samples a whole number independently for every final craft in every trial, with equal odds across the range. Equal bounds give a fixed output. The add-on exports the recipe’s in-game limits when available. Start the updated client on the gaming PC, reload WoW, open the profession, run `/wamsync recipes`, then `/reload` to send them. Heavy Dynamite starts with its **1–5 pieces per craft** range. Three is its bundled planning quantity. The simulator assumes equal odds because its inputs provide bounds without probabilities. You can override the simulation bounds per recipe in the current tab.

One sampled price per reagent applies to the whole batch. Each trial samples auction sale prices as well as auction reagent prices. Each disenchant material has its own draw, weighted by its expected drop quantity. An item bought and sold in the same route shares the underlying price shock. Vendor purchases and sales use fixed prices. Auction proceeds include the route’s auction deductions and assume the output sells. It also adjusts return-mail stacks and the time for disenchanting the final pieces. The results show the batch output range, profit range and chance of positive profit. For timed routes, **Repeat gold/hour** divides total simulated net profit by total simulated cycle time, including cooldowns and yield-dependent disenchant time. The middle 90% of simulated batch rates shows how widely individual outcomes vary under the selected price deviation. The dialog also shows mean gold/hour for a batch that starts with cooldowns ready. Supply limits and disenchant material averages follow the displayed plan. The route table retains its planning quantity.

### Find the optimal number to craft

On a craftable item’s price page or any of its craft routes, enter **Available gold** and select **Apply budget**. The item page compares its routes at that budget, showing recommended crafts, expected order profit and mean gold/hour. Each route tests the full amount independently. Enter zero for zero spending or clear the field to use unlimited gold. The dashboard remembers the amount per item and market in this browser tab. When upgrading from a version with a single spending limit, enter your preferred amount on the items you want to budget.

Choose **Find optimal craft quantity** on the route to inspect the distribution or edit the same budget. Set **Maximum crafts** (1–10,000, default 100), the price and stock deviations, and **Trials**. The defaults are 10% for each deviation and 5,000 trials. The price setting scales the calibrated uncertainty of each auction output. Widen the spreads to test greater uncertainty or set them to zero to hold prices and stock fixed. The model does not infer the spread from the age of a quote.

**Find best quantity** compares every whole-craft count in the same simulated markets. Each trial samples auction stack buyouts, listed stack counts and auction sale prices. Buyouts round to whole copper and stack counts round to whole stacks. Each final craft rolls its output independently. Vendor buy and sell prices stay fixed. The optimizer finds the cheapest whole-stack purchase for each reagent, including vendor top-ups. It reserves enough gold for the order and maximum return postage, then charges actual postage for the pieces produced. Chained routes use their planned raw inputs and expected intermediate yields.

The largest candidate must fit fresh reagent stock and any gold budget at the observed stack prices. When a reagent book expires, the optimizer can still use a fixed vendor price. Without a vendor it waits for a fresh scan. The separate target-quantity cost simulation can still inspect an older book. Simulated listings can thin out. Each tier is capped at the number of stacks actually listed, including the cheapest tier. The optimizer picks the quantity with the highest average net profit in the selection trials, then evaluates that quantity on an independent set of trials of the same size. Each unaffordable or unfillable order is skipped before buying and contributes zero. Filled orders include both gains and losses. Ties favor fewer crafts, including zero. The result shows the middle 90% of profit outcomes, the chance of making gold, the chance of filling within budget, and average spending and proceeds for filled orders. For auction sales, each trial draws a price for each output around its forecast using the calibrated spread or the fallback price deviation. A zero deviation uses the forecast price. An auction exit needs qualifying history for every output. Auction exits assume the output sells at the simulated price after deductions.

**Expected order profit** is the mean net gold from executing that order once. **Mean gold/hour** and its **standard deviation** summarize the hourly outcomes of those same evaluation trials, including losses and skipped orders. For each trial, divide net gold by the greater of one hour and the order’s full cycle time, including craft and disenchant time and cooldowns. For example, a 36-second recipe earning 10g with stock for one craft shows **1 craft** and **10 g/h** at fixed prices. Its standard deviation is zero for a guaranteed fill with fixed yield. A two-hour order earning the same 10g gives 5 g/h. No additional restock is assumed.

Large mixed-stack comparisons may require a smaller craft limit or fewer trials.

### Size a craft order with the Kelly criterion

Open **Simulate craft batch** on a route with a sale value, enter your available **Starting gold for Kelly sizing**, and run the simulation. **Suggested spend at current quotes** shows the cost of the recommended whole batches and how much gold you would keep. **Full Kelly target** shows the percentage and gold amount before rounding and stock limits. A simulation batch of one lets you size the order in individual crafts.

For each trial the scanner divides its net profit by its cost to get the return per copper spent, including postage. It picks the fraction `f` from 0 to 1 that maximizes the average of `log(1 + f × return)`. Keeping all your gold is an option. If increasing the stake offers no expected log growth, the suggested spend is zero. A trial with zero cost has no percentage return, so sizing is unavailable for that simulation.

For the whole-batch recommendation, the scanner compares the feasible batch counts immediately below and above the Kelly target. It uses current reagent quotes, reserves return postage for the maximum craft yield and caps purchases at the gold entered and known reagent stock. Unchecked stock is assumed available. The sizing model scales the selected batch's percentage returns across the order. Changing the simulation batch size changes the number of independent craft yields in each sampled return. Each route is sized on its own against the gold entered.

## Verify the build

```sh
rustup target add wasm32-unknown-unknown
cargo test --locked
cargo build --locked
python3 -m unittest discover -s tests -v
python3 -m unittest discover -s client -v
node tests/price-simulation.cjs
node tests/shopping.cjs
node tests/optimal-order.cjs
node tests/history.cjs
lua addon/tests/scanner.lua
lua addon/tests/opportunities.lua
cargo build --release --locked
```

The native server build compiles the Rust calculation crate in `wasm/` for `wasm32-unknown-unknown` in release mode and embeds the resulting module. Both Dockerfiles install the Rust target. The dashboard loads `/auction.wasm` from the same server. JavaScript renders the interface and handles browser events and requests. The simulation and optimizer workers run independent instances of the same compiled module. Native builds require the Rust target shown above. After building the server, run `node tests/price-simulation.cjs`, `node tests/optimal-order.cjs`, `node tests/shopping.cjs` and `node tests/history.cjs` to check the compiled module.

The network integration test uses a temporary data directory and an ephemeral loopback port. It skips when the environment forbids opening a listener. `pandoc-lua` can also run the Lua fixture. Run `cargo test --locked live_forever_market -- --ignored` for a live public-feed check. The optional dashboard interaction fixture uses Node and jsdom 16.7, and runs with `node tests/dashboard.cjs` when jsdom is available.

See `wow-auction-monitor-rebuild-guide.md` for the API, configuration, wire format, pricing formulas and player workflow. Its original release checksum and test counts describe the reference release. This source package is an independent rebuild.
