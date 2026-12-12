"use strict";

// Keep the private roster out of market snapshots and shared filter settings.
window.characterPanel = (() => {
  const panel = document.getElementById("character-panel");
  const url = new URL(location.href);
  const result = url.searchParams.get("bnet");
  if (result) {
    url.searchParams.delete("bnet");
    history.replaceState(history.state, "", url.href);
  }
  const messages = {
    expired: "The sign-in link expired. Start again from this browser.",
    cancelled: "Battle.net sign-in was cancelled.",
    failed: "Battle.net couldn’t load your roster. Try signing in again.",
    offline: "Can’t reach the character service. Manual filters are available.",
  };
  let notice = Object.hasOwn(messages, result) ? messages[result] : "";
  let account, selected, currentView, currentMarket, expires, loading, generation = 0;
  const sessions = window.BroadcastChannel && new BroadcastChannel("wam-battlenet");
  if (sessions) {
    sessions.onmessage = () => {
      if (!panel.hidden) load();
    };
    if (result === "ok") sessions.postMessage("signed-in");
  }

  function changed() {
    window.dispatchEvent(new Event("characterchange"));
  }
  function inMarket(character) {
    const split = currentMarket.lastIndexOf("-");
    const ruleset = currentMarket.slice(0, split).replaceAll("-", " ");
    const faction = currentMarket.slice(split + 1);
    return (!character.ruleset || character.ruleset === ruleset) &&
      (!character.faction || faction === "Blackwater" || character.faction === faction);
  }
  function detail() {
    if (!selected) return "Choose a character to filter by level and profession skills.";
    const ranks = Object.entries(selected.professions || {}).map(([name, rank]) => name + " " + rank);
    const details = [];
    details.push(selected.level ? "Level " + selected.level : "Character level unavailable");
    if (ranks.length) details.push(ranks.join(" · "));
    else if (selected.professions) details.push("No trained professions reported");
    else details.push("Profession ranks unavailable. Set a profession and skill below.");
    if (!selected.ruleset || !selected.faction) details.push("Market unconfirmed");
    return details.join(" · ");
  }
  function render() {
    panel.replaceChildren();
    if (notice) {
      const message = document.createElement("p");
      message.className = "character-notice";
      message.setAttribute("role", "status");
      message.textContent = notice;
      panel.append(message);
    }
    if (!account) {
      if (!loading) addButton("Retry", load);
      return;
    }
    if (!account.enabled && !account.signed_in) {
      panel.insertAdjacentHTML("beforeend", '<details><summary>Set up Battle.net character import</summary>' +
        '<p>Register <code>/auth/battlenet/callback</code> on your dashboard’s HTTPS domain in the ' +
        '<a href="https://develop.battle.net/access/clients" target="_blank" rel="noopener noreferrer">Battle.net developer portal</a>. ' +
        'On the server, set <code>WOW_BLIZZARD_CLIENT_ID</code>, <code>WOW_BLIZZARD_CLIENT_SECRET</code> and the full callback URL in <code>WOW_BATTLENET_REDIRECT_URI</code>. Restart the dashboard to enable sign-in.</p></details>');
      return;
    }
    const info = document.createElement("span");
    info.className = "character-info";
    info.setAttribute("aria-live","polite");
    if (!account.signed_in) {
      addButton("Sign in with Battle.net", login, true);
      info.textContent = "Use your WoW Forever characters to filter crafting opportunities.";
      panel.append(info);
      return;
    }
    const local = account.session_region === account.region;
    if (local && account.characters.length) {
      const label = document.createElement("label");
      label.textContent = "Battle.net character";
      const select = document.createElement("select");
      select.id = "character";
      select.add(new Option("No character filter", ""));
      const others = document.createElement("optgroup");
      others.label = "Other auction houses";
      others.disabled = true;
      for (const c of account.characters) {
        const text = [c.name, c.level && "Lvl " + c.level, c.class, c.ruleset, c.faction].filter(Boolean).join(" · ");
        const option = new Option(text, String(c.id));
        if (inMarket(c)) select.add(option);
        else others.append(option);
      }
      const available = select.options.length > 1;
      if (others.children.length) select.append(others);
      select.value = selected ? String(selected.id) : "";
      label.append(select);
      panel.append(label);
      const describe = () => {
        info.textContent = available ? detail() : "Your characters are on other auction houses. Switch markets above.";
        if (selected) {
          const note = document.createElement("small");
          note.textContent = "Access and learned recipes come from the shared in-game roster.";
          info.append(note);
        }
      };
      select.onchange = () => {
        selected = account.characters.find(c => String(c.id) === select.value && inMarket(c));
        describe();
        changed();
      };
      describe();
    } else if (local) info.textContent = "Battle.net returned no WoW Forever characters for " + account.region + ".";
    else info.textContent = "Your current Battle.net roster is for " + account.session_region + ".";
    panel.append(info);
    if (account.enabled) addButton(local ? "Refresh characters" : "Load " + account.region, login);
    addButton("Sign out", logout);
  }
  function addButton(text, action, primary = false) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = text;
    if (primary) button.className = "character-login";
    button.onclick = action;
    panel.append(button);
  }
  async function load() {
    if (loading) return;
    const ticket = ++generation;
    loading = true;
    try {
      const response = await fetch(marketPrefix + "/api/characters", {cache:"no-store"});
      if (!response.ok) throw Error();
      const fresh = await response.json();
      if (ticket !== generation) return;
      if (notice === messages.offline) notice = "";
      account = fresh;
      clearTimeout(expires);
      if (fresh.signed_in) expires = setTimeout(load, (fresh.expires_in + 1) * 1000);
    } catch {
      if (ticket !== generation) return;
      account = null;
      notice = messages.offline;
    } finally {
      if (ticket === generation) {
        loading = false;
        const previous = selected;
        selected = previous && account?.characters.find(c => c.id === previous.id && inMarket(c));
        render();
        if (previous && JSON.stringify(previous) !== JSON.stringify(selected)) changed();
      }
    }
  }
  async function action(path) {
    ++generation;
    loading = true;
    for (const button of panel.querySelectorAll("button")) button.disabled = true;
    try {
      const response = await fetch(marketPrefix + "/auth/battlenet/" + path, {
        method:"POST", cache:"no-store", headers:{"X-WoW-Character":"1","X-WoW-View":currentView},
      });
      const data = await response.json();
      if (!response.ok) throw Error(data.error);
      return data;
    } catch (error) {
      notice = error.message || "Couldn’t connect to Battle.net. Try again.";
      render();
    } finally {
      loading = false;
    }
  }
  async function login() {
    const data = await action("login");
    if (data?.url) location.assign(data.url);
  }
  async function logout() {
    const data = await action("logout");
    if (data?.signed_in !== false) return;
    clearTimeout(expires);
    selected = undefined;
    account = {enabled:account.enabled, signed_in:false, characters:[]};
    notice = "";
    sessions?.postMessage("signed-out");
    render();
    changed();
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && !panel.hidden) load();
  });
  window.addEventListener("pageshow", event => {
    if (event.persisted && !panel.hidden) load();
  });
  return {
    update(view, report) {
      currentView = view;
      const hidden = view === "market" || !!routePage || !report;
      const opening = panel.hidden && !hidden;
      panel.hidden = hidden;
      if (hidden) return;
      currentMarket = report.market;
      if (opening) load();
    },
    get active() { return !!selected; },
    clear() {
      if (selected) {
        selected = undefined;
        render();
      }
    },
    matches(route, skills) {
      if (!selected) return true;
      if (selected.level && (route.required_character_level == null ||
          route.required_character_level > selected.level)) return false;
      if (!selected.professions) return true;
      return Object.entries(skills).every(([name, rank]) =>
        rank != null && Object.hasOwn(selected.professions, name) && selected.professions[name] >= rank);
    },
  };
})();
