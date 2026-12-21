/* Mock Draft Simulator (Ben's Big Board).
   Data: app/data/2027_mock.json (scripts/mock_data.py), embedded in the page as #mock-data.

   How the computer picks (Engine.choose): every available player near the top of the board gets a score
     board value  ((rank + 4) / (best available rank + 4)) ^ -1.8, using this draft's read on each player's
                  rank (consensus plus some uncertainty that grows with rank). Steep at the top like a draft
                  value chart, flatter later, so needs and position decide more as the draft goes on
     x positional value  premium spots (OT, EDGE, CB, WR) up, RB / LB / TE / IOL / SAF down; strongest early
     x team need         1 + strength x need weight (0-1 from team needs; a need fades once it's filled)
     x quarterback rule  QBs go early only to teams that need one
     x repeat penalty    second player at a position he already took this draft
     (the rank uncertainty is the randomness, so no two mocks are the same)
   and the team takes the highest score. */
(function () {
  "use strict";

  // ------------------------------------------------------------------ engine
  var POSITIONS = ["QB", "RB", "WR", "TE", "OT", "IOL", "EDGE", "IDL", "LB", "CB", "SAF"];
  var POS_VALUE = { QB: 1.0, OT: 1.15, EDGE: 1.15, CB: 1.08, WR: 1.07, IDL: 1.03, IOL: 0.93, TE: 0.92,
                    SAF: 0.92, LB: 0.86, RB: 0.83 };
  // Board value falls off like a draft value chart: steep at the top (#1 vs #4 is a big gap),
  // flatter later (#31 vs #34 is close, so needs and position can decide it).
  var VALUE_CURVE = 1.8;
  var ROUND_FADE = [0, 1, 0.8, 0.6, 0.45, 0.35, 0.3, 0.3];   // how much positional value matters by round
  var STYLES = {
    balanced: { need: 1.0, pos: 1.0 },
    bpa:      { need: 0.35, pos: 0.6 },
    needs:    { need: 1.9, pos: 1.0 }
  };
  // Randomness. board: how far this draft's read on a player can drift from consensus (scales with rank,
  // so a #80 prospect is far less certain than a #5). pick: each team's own small disagreement.
  var NOISE = { low: { board: 0.06, pick: 0.04 }, normal: { board: 0.15, pick: 0.08 }, high: { board: 0.3, pick: 0.15 } };

  function gauss() {
    var u = 1 - Math.random(), v = Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  function Engine(data, opts) {
    this.data = data;
    this.style = STYLES[opts.style] || STYLES.balanced;
    this.noise = NOISE[opts.noise] || NOISE.normal;
    this.picks = buildPicks(data, opts.rounds, opts.slotOrder);
    this.reset();
  }

  Engine.prototype.reset = function () {
    var self = this;
    this.cur = 0;
    this.taken = {};
    this.needs = {};
    this.drafted = {};
    // This draft's read on each player: consensus rank nudged up or down (see NOISE).
    this.seen = {};
    for (var i = 0; i < this.data.players.length; i++) {
      var r = this.data.players[i].rank;
      this.seen[r] = r * Math.exp(gauss() * this.noise.board);
    }
    Object.keys(this.data.teams).forEach(function (t) {
      self.needs[t] = {};
      (self.data.needs[t] || []).forEach(function (n) { self.needs[t][n[0]] = n[1]; });
      self.drafted[t] = {};
    });
    this.picks.forEach(function (p) { p.player = null; p.by = null; });
  };

  Engine.prototype.available = function () {
    var taken = this.taken;
    return this.data.players.filter(function (p) { return !taken[p.rank]; });
  };

  Engine.prototype.choose = function (pick) {
    var cands = [], players = this.data.players;
    for (var i = 0; i < players.length && cands.length < 60; i++) {
      if (!this.taken[players[i].rank]) cands.push(players[i]);
    }
    if (!cands.length) return null;
    var seen = {}, best = Infinity;
    for (var k = 0; k < cands.length; k++) {
      var v = this.seen[cands[k].rank] * Math.exp(gauss() * this.noise.pick);
      seen[cands[k].rank] = v;
      if (v < best) best = v;
    }
    var fade = ROUND_FADE[Math.min(pick.round, 7)];
    var needs = this.needs[pick.team], drafted = this.drafted[pick.team];
    var top = null, topScore = -1;
    for (var j = 0; j < cands.length; j++) {
      var pl = cands[j];
      var need = needs[pl.pos] || 0;
      var s = Math.pow((seen[pl.rank] + 4) / (best + 4), -VALUE_CURVE);
      s *= 1 + (POS_VALUE[pl.pos] - 1) * fade * this.style.pos;
      s *= 1 + this.style.need * need;
      if (pl.pos === "QB") {
        // Teams with a starting QB don't spend early picks on another one.
        s *= need >= 0.5 ? 1.25 : (pick.round <= 2 ? 0.4 : pick.round <= 4 ? 0.7 : 0.9);
      }
      var n = drafted[pl.pos] || 0;
      if (n) s *= Math.pow(pick.round <= 3 ? 0.55 : 0.75, n);
      if (s > topScore) { topScore = s; top = pl; }
    }
    return top;
  };

  Engine.prototype.apply = function (pick, player, by) {
    pick.player = player;
    pick.by = by;
    this.taken[player.rank] = true;
    var needs = this.needs[pick.team];
    if (needs[player.pos]) needs[player.pos] = needs[player.pos] * 0.25;
    this.drafted[pick.team][player.pos] = (this.drafted[pick.team][player.pos] || 0) + 1;
    this.cur += 1;
  };

  // Rewind to pick index i (that pick and everything after it are undone).
  Engine.prototype.rewind = function (i) {
    var kept = this.picks.slice(0, i).map(function (p) { return [p, p.player, p.by]; });
    this.reset();
    for (var k = 0; k < kept.length; k++) this.apply(kept[k][0], kept[k][1], kept[k][2]);
  };

  // The draft order for the chosen rounds. With a custom team order, each round's regular picks are
  // re-sorted by where the pick's original team now sits; compensatory picks stay at the end of their round.
  function buildPicks(data, rounds, slotOrder) {
    var idx = null;
    if (slotOrder) {
      idx = {};
      slotOrder.forEach(function (t, i) { idx[t] = i; });
    }
    var out = [];
    for (var r = 1; r <= rounds; r++) {
      var rp = data.order.filter(function (p) { return p.round === r; });
      if (idx) {
        var reg = rp.filter(function (p) { return !p.comp; });
        reg.sort(function (a, b) { return idx[a.from] - idx[b.from]; });
        rp = reg.concat(rp.filter(function (p) { return p.comp; }));
      }
      rp.forEach(function (p) {
        out.push({ pick: out.length + 1, round: r, team: p.team, from: p.from, comp: p.comp, player: null, by: null });
      });
    }
    return out;
  }

  window.MockEngine = Engine;
  window.MockEngine.POSITIONS = POSITIONS;

  // ------------------------------------------------------------------ page
  var root = document.getElementById("mock");
  if (!root) return;
  var D = JSON.parse(document.getElementById("mock-data").textContent);
  var STATIC = root.getAttribute("data-static");
  var REPORT = root.getAttribute("data-report");
  var TEAMS = D.teams;
  var BASE_SLOTS = D.order.filter(function (p) { return p.round === 1 && !p.comp; }).map(function (p) { return p.from; });
  var SPEED = { slow: 1400, normal: 600, fast: 150, instant: 0 };

  function $(sel, scope) { return (scope || document).querySelector(sel); }
  function h(tag, attrs) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === "text") e.textContent = v;
      else if (k === "class") e.className = v;
      else if (k.slice(0, 2) === "on") e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? "" : v);
    });
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c == null || c === false) continue;
      if (Array.isArray(c)) c.forEach(function (x) { if (x != null) e.appendChild(typeof x === "string" ? document.createTextNode(x) : x); });
      else e.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    }
    return e;
  }
  function logo(team, size) {
    return h("img", { class: "mk-logo", src: STATIC + TEAMS[team].logo, alt: "", width: size || 32, height: size || 32, loading: "lazy" });
  }
  function teamName(t) { return TEAMS[t].name; }

  var state = {
    users: {},                 // team abbr -> true when a person drafts for it
    slots: BASE_SLOTS.slice(), // original-team order (custom order moves these)
    custom: false,
    editing: false,
    engine: null,
    timer: null,
    paused: false,
    filter: "ALL",
    search: "",
    resultTeam: null
  };

  function userCount() { return Object.keys(state.users).length; }

  // ---------------- setup screen
  var setup = $("#mk-setup"), room = $("#mk-room"), results = $("#mk-results");

  function renderSetup() {
    var grid = $("#mk-grid");
    grid.textContent = "";
    var r1 = buildPicks(D, 1, state.custom ? state.slots : null).filter(function (p) { return !p.comp; });
    r1.forEach(function (p, i) {
      var sel = !!state.users[p.team];
      var card = h("li", {
        class: "mk-card" + (sel ? " is-mine" : ""),
        draggable: state.editing ? "true" : null,
        "data-slot": i
      },
        h("button", { type: "button", class: "mk-card-btn", "aria-pressed": sel ? "true" : "false",
                      onclick: function () { toggleTeam(p.team); } },
          h("span", { class: "mk-pick", text: String(p.pick) }),
          logo(p.team, 36),
          h("span", { class: "mk-card-name" },
            h("span", { class: "mk-team", text: teamName(p.team) }),
            p.from !== p.team ? h("span", { class: "mk-via", text: "via " + TEAMS[p.from].nick }) : null,
            sel ? h("span", { class: "mk-you", text: "Your team" }) : null)),
        state.editing ? h("span", { class: "mk-move" },
          h("button", { type: "button", class: "mk-arrow", "aria-label": "Move " + teamName(p.from) + "'s pick earlier",
                        disabled: i === 0, onclick: function () { moveSlot(i, i - 1); } }, "‹"),
          h("button", { type: "button", class: "mk-arrow", "aria-label": "Move " + teamName(p.from) + "'s pick later",
                        disabled: i === r1.length - 1, onclick: function () { moveSlot(i, i + 1); } }, "›")) : null);
      if (state.editing) {
        card.addEventListener("dragstart", function (e) { e.dataTransfer.setData("text/plain", String(i)); card.classList.add("is-dragging"); });
        card.addEventListener("dragend", function () { card.classList.remove("is-dragging"); });
        card.addEventListener("dragover", function (e) { e.preventDefault(); card.classList.add("is-over"); });
        card.addEventListener("dragleave", function () { card.classList.remove("is-over"); });
        card.addEventListener("drop", function (e) {
          e.preventDefault();
          var from = parseInt(e.dataTransfer.getData("text/plain"), 10);
          if (!isNaN(from)) moveSlot(from, i);
        });
      }
      grid.appendChild(card);
    });

    // Teams without a first-round pick
    var firstPick = {};
    buildPicks(D, 7, state.custom ? state.slots : null).forEach(function (p) { if (!(p.team in firstPick)) firstPick[p.team] = p.pick; });
    var inR1 = {};
    r1.forEach(function (p) { inR1[p.team] = true; });
    var others = Object.keys(TEAMS).filter(function (t) { return !inR1[t]; }).sort(function (a, b) { return firstPick[a] - firstPick[b]; });
    var box = $("#mk-others");
    box.textContent = "";
    if (others.length) {
      box.appendChild(h("span", { class: "mk-others-label", text: "No 1st-round pick:" }));
      others.forEach(function (t) {
        var sel = !!state.users[t];
        box.appendChild(h("button", { type: "button", class: "mk-chip" + (sel ? " is-mine" : ""), "aria-pressed": sel ? "true" : "false",
                                      onclick: function () { toggleTeam(t); } },
          logo(t, 22), h("span", { text: teamName(t) + " · #" + firstPick[t] })));
      });
    }

    var n = userCount();
    $("#mk-select-all").textContent = n === 32 ? "Clear all" : "Select all";
    $("#mk-count").textContent = n === 0 ? "No teams picked: the computer drafts for everyone."
      : n === 32 ? "You're drafting for all 32 teams."
      : "You're drafting for " + n + (n === 1 ? " team" : " teams") + ". The computer drafts for the other " + (32 - n) + ".";
    $("#mk-start").textContent = n === 0 ? "Watch the computer draft" : "Enter draft room";
    $("#mk-edit").setAttribute("aria-pressed", state.editing ? "true" : "false");
    $("#mk-edit").textContent = state.editing ? "Done" : "Customize order";
    $("#mk-reset").hidden = !state.custom;
    $("#mk-order-hint").hidden = !state.editing;
    $("#mk-grid").classList.toggle("is-editing", state.editing);
  }

  function toggleTeam(t) {
    if (state.users[t]) delete state.users[t]; else state.users[t] = true;
    renderSetup();
  }

  function moveSlot(from, to) {
    if (from === to || to < 0 || to >= state.slots.length) return;
    var s = state.slots.splice(from, 1)[0];
    state.slots.splice(to, 0, s);
    state.custom = state.slots.join() !== BASE_SLOTS.join();
    renderSetup();
    var btns = document.querySelectorAll("#mk-grid .mk-card")[to];
    if (btns) { var b = btns.querySelector(".mk-arrow:not([disabled])"); if (b) b.focus(); }
  }

  $("#mk-select-all").addEventListener("click", function () {
    if (userCount() === 32) state.users = {};
    else Object.keys(TEAMS).forEach(function (t) { state.users[t] = true; });
    renderSetup();
  });
  $("#mk-edit").addEventListener("click", function () { state.editing = !state.editing; renderSetup(); });
  $("#mk-reset").addEventListener("click", function () { state.slots = BASE_SLOTS.slice(); state.custom = false; renderSetup(); });
  $("#mk-start").addEventListener("click", startDraft);

  // ---------------- draft room
  function opts() {
    return { rounds: parseInt($("#mk-rounds").value, 10), style: $("#mk-style").value, noise: $("#mk-noise").value,
             slotOrder: state.custom ? state.slots : null };
  }

  function startDraft() {
    state.engine = new Engine(D, opts());
    state.paused = false;
    state.filter = "ALL";
    state.search = "";
    $("#mk-search").value = "";
    $("#mk-speed").value = $("#mk-speed-setup").value;
    show(room);
    renderFilters();
    renderBoard();
    renderAvailable();
    step();
  }

  function show(section) {
    [setup, room, results].forEach(function (s) { s.hidden = s !== section; });
    window.scrollTo(0, 0);
  }

  function current() { var e = state.engine; return e.picks[e.cur] || null; }
  function isUser(p) { return !!(p && state.users[p.team]); }

  function step() {
    clearTimeout(state.timer);
    var e = state.engine;
    var p = current();
    if (!p) { finish(); return; }
    renderClock();
    if (isUser(p) || state.paused) { renderAvailable(); return; }
    var delay = SPEED[$("#mk-speed").value];
    if (delay === 0) {
      // Instant: run every computer pick up to the next user pick, then draw once.
      while ((p = current()) && !isUser(p)) { var c = e.choose(p); if (!c) break; e.apply(p, c, "cpu"); }
      renderBoard();
      renderAvailable();
      if (!current()) { finish(); return; }
      renderClock();
      return;
    }
    renderAvailable();
    state.timer = setTimeout(function () {
      var pick = current();
      var c = e.choose(pick);
      if (!c) { finish(); return; }
      e.apply(pick, c, "cpu");
      renderBoardPick(e.cur - 1);
      step();
    }, delay);
  }

  function draftPlayer(player) {
    var p = current();
    if (!isUser(p)) return;
    state.engine.apply(p, player, "user");
    renderBoardPick(state.engine.cur - 1);
    step();
  }

  function renderClock() {
    var p = current(), box = $("#mk-clock");
    box.textContent = "";
    if (!p) return;
    var needs = (D.needs[p.team] || []).slice(0, 4).map(function (n) { return n[0]; });
    var mine = isUser(p);
    box.className = "mk-clock" + (mine ? " is-mine" : "");
    box.appendChild(logo(p.team, 56));
    box.appendChild(h("div", { class: "mk-clock-text" },
      h("p", { class: "mk-clock-pick", text: "Round " + p.round + " · Pick " + p.pick + (p.comp ? " (compensatory)" : "") +
                                              (p.from !== p.team ? " · via " + TEAMS[p.from].nick : "") }),
      h("p", { class: "mk-clock-team", text: teamName(p.team) }),
      h("p", { class: "mk-clock-needs" }, "Needs: ", needs.length ? needs.join(", ") : "—")));
    box.appendChild(h("p", { class: "mk-clock-status", text: mine ? "You're on the clock" : state.paused ? "Paused" : "On the clock" }));
    $("#mk-pause").textContent = state.paused ? "Resume" : "Pause";
    $("#mk-pause").hidden = mine;
    $("#mk-auto").hidden = !mine;
    var e = state.engine, hasUserPick = e.picks.slice(0, e.cur).some(function (q) { return q.by === "user"; });
    $("#mk-undo").hidden = !hasUserPick;
  }

  function boardRow(p) {
    var li = h("li", { class: "mk-slot" + (isUser(p) ? " is-mine" : ""), "data-pick": p.pick },
      h("span", { class: "mk-slot-num", text: String(p.pick) }),
      logo(p.team, 24),
      h("span", { class: "mk-slot-body" },
        p.player ? h("span", { class: "mk-slot-player", text: p.player.name })
                 : h("span", { class: "mk-slot-team", text: TEAMS[p.team].nick + (p.from !== p.team ? " (via " + TEAMS[p.from].nick + ")" : "") }),
        p.player ? h("span", { class: "mk-slot-meta", text: p.player.pos + " · " + p.player.school }) : null));
    return li;
  }

  function renderBoard() {
    var list = $("#mk-board-list"), e = state.engine;
    list.textContent = "";
    var round = 0;
    e.picks.forEach(function (p) {
      if (p.round !== round) { round = p.round; list.appendChild(h("li", { class: "mk-round", text: "Round " + round })); }
      list.appendChild(boardRow(p));
    });
    markCurrent();
  }

  function renderBoardPick(i) {
    var p = state.engine.picks[i];
    var old = document.querySelector('#mk-board-list [data-pick="' + p.pick + '"]');
    if (old) old.replaceWith(boardRow(p));
    markCurrent();
    renderAvailable();
  }

  function markCurrent() {
    var prev = document.querySelector("#mk-board-list .is-current");
    if (prev) prev.classList.remove("is-current");
    var p = current();
    if (!p) return;
    var li = document.querySelector('#mk-board-list [data-pick="' + p.pick + '"]');
    if (li) {
      li.classList.add("is-current");
      var list = $("#mk-board-list");
      var top = li.offsetTop - list.offsetTop - 140;
      if (Math.abs(list.scrollTop - top) > 40) list.scrollTop = top;
    }
  }

  function renderFilters() {
    var nav = $("#mk-filter");
    nav.textContent = "";
    ["ALL"].concat(POSITIONS).forEach(function (pos) {
      nav.appendChild(h("button", { type: "button", class: state.filter === pos ? "active" : null, "aria-pressed": state.filter === pos ? "true" : "false",
                                    onclick: function () { state.filter = pos; renderFilters(); renderAvailable(); } },
        pos === "ALL" ? "All" : pos));
    });
  }

  function renderAvailable() {
    var body = $("#mk-avail tbody"), p = current(), mine = isUser(p);
    var q = state.search.trim().toLowerCase();
    var rows = state.engine.available().filter(function (pl) {
      return (state.filter === "ALL" || pl.pos === state.filter) &&
             (!q || pl.name.toLowerCase().indexOf(q) >= 0 || pl.school.toLowerCase().indexOf(q) >= 0);
    }).slice(0, 150);
    var needs = {};
    if (p) (D.needs[p.team] || []).slice(0, 4).forEach(function (n) { needs[n[0]] = true; });
    body.textContent = "";
    rows.forEach(function (pl) {
      body.appendChild(h("tr", null,
        h("td", { class: "num rank", text: String(pl.rank) }),
        h("td", { class: "player-cell" },
          pl.report ? h("a", { class: "wl-report", href: REPORT + pl.report, target: "_blank", rel: "noopener", title: "My scouting report (opens in a new tab)", text: pl.name }) : pl.name,
          h("span", { class: "mk-sub", text: pl.school })),
        h("td", null, h("span", { class: "mk-pos" + (needs[pl.pos] ? " is-need" : ""), title: needs[pl.pos] ? "A need for the team on the clock" : null, text: pl.pos })),
        h("td", { class: "muted mk-hide-sm", text: pl.school }),
        h("td", { class: "muted mk-hide-sm", text: pl.yr || "—" }),
        h("td", { class: "num muted mk-hide-sm", text: pl.ht || "—" }),
        h("td", { class: "num muted mk-hide-sm", text: pl.wt ? String(pl.wt) : "—" }),
        h("td", { class: "num" }, mine ? h("button", { type: "button", class: "mk-draft-btn", onclick: function () { draftPlayer(pl); } }, "Draft") : null)));
    });
    if (!rows.length) body.appendChild(h("tr", null, h("td", { colspan: 8, class: "muted", text: "No players match." })));
    $("#mk-avail-count").textContent = state.engine.available().length + " available";
  }

  $("#mk-search").addEventListener("input", function (e) { state.search = e.target.value; renderAvailable(); });
  $("#mk-pause").addEventListener("click", function () { state.paused = !state.paused; step(); });
  $("#mk-speed").addEventListener("change", function () { if (!state.paused) step(); });
  $("#mk-auto").addEventListener("click", function () {
    var p = current();
    if (!isUser(p)) return;
    var c = state.engine.choose(p);
    if (c) draftPlayer(c);
  });
  $("#mk-undo").addEventListener("click", function () {
    var e = state.engine;
    for (var i = e.cur - 1; i >= 0; i--) {
      if (e.picks[i].by === "user") {
        e.rewind(i);
        state.paused = false;
        renderBoard();
        step();
        return;
      }
    }
  });
  $("#mk-quit").addEventListener("click", function () { clearTimeout(state.timer); show(setup); renderSetup(); });

  // ---------------- results
  function finish() {
    clearTimeout(state.timer);
    var users = Object.keys(state.users);
    state.resultTeam = users.length ? sortedTeams(users)[0] : null;
    show(results);
    renderResults();
  }

  function sortedTeams(list) {
    var first = {};
    state.engine.picks.forEach(function (p) { if (!(p.team in first)) first[p.team] = p.pick; });
    return list.slice().sort(function (a, b) { return (first[a] || 999) - (first[b] || 999); });
  }

  function renderResults() {
    var e = state.engine;
    var users = sortedTeams(Object.keys(state.users));
    var tabs = $("#mk-result-tabs");
    tabs.textContent = "";
    var all = sortedTeams(Object.keys(TEAMS));
    var showTabs = users.length && users.length <= 8 ? users : [];
    tabs.appendChild(h("button", { type: "button", class: state.resultTeam === null ? "active" : null,
                                   onclick: function () { state.resultTeam = null; renderResults(); } }, "Full draft"));
    showTabs.forEach(function (t) {
      tabs.appendChild(h("button", { type: "button", class: state.resultTeam === t ? "active" : null,
                                     onclick: function () { state.resultTeam = t; renderResults(); } }, TEAMS[t].nick));
    });
    var sel = h("select", { class: "mk-select", "aria-label": "Show a team's picks",
                            onchange: function (ev) { state.resultTeam = ev.target.value || null; renderResults(); } },
      h("option", { value: "", text: "Any team…" }),
      all.map(function (t) { return h("option", { value: t, selected: state.resultTeam === t && showTabs.indexOf(t) < 0 ? "selected" : null, text: teamName(t) }); }));
    tabs.appendChild(sel);

    var body = $("#mk-result-body");
    body.textContent = "";
    if (state.resultTeam) {
      var t = state.resultTeam;
      var mine = e.picks.filter(function (p) { return p.team === t && p.player; });
      body.appendChild(h("div", { class: "mk-result-head" }, logo(t, 64),
        h("div", null, h("h2", { text: teamName(t) }),
          h("p", { class: "muted", text: mine.length + (mine.length === 1 ? " pick" : " picks") + (state.users[t] ? " · drafted by you" : " · drafted by the computer") }))));
      body.appendChild(pickTable(mine, false));
    } else {
      body.appendChild(pickTable(e.picks.filter(function (p) { return p.player; }), true));
    }
  }

  function pickTable(picks, withTeam) {
    var rows = [], round = 0;
    picks.forEach(function (p) {
      if (withTeam && p.round !== round) {
        round = p.round;
        rows.push(h("tr", { class: "divider-row" }, h("td", { colspan: 6, text: "Round " + round })));
      }
      rows.push(h("tr", { class: isUser(p) ? "mk-row-mine" : null },
        h("td", { class: "num rank", text: String(p.pick) }),
        withTeam ? h("td", { class: "mk-team-cell" }, logo(p.team, 24), h("span", { text: TEAMS[p.team].nick })) : h("td", { class: "muted", text: "Round " + p.round }),
        h("td", { class: "player-cell" },
          p.player.report ? h("a", { class: "wl-report", href: REPORT + p.player.report, text: p.player.name }) : p.player.name),
        h("td", { text: p.player.pos }),
        h("td", { class: "muted", text: p.player.school }),
        h("td", { class: "num muted", title: "Consensus rank", text: "#" + p.player.rank })));
    });
    return h("div", { class: "table-scroll" }, h("table", { class: "rank-table" },
      h("thead", null, h("tr", null, h("th", { class: "num", text: "Pick" }), h("th", { text: withTeam ? "Team" : "Round" }),
        h("th", { text: "Player" }), h("th", { text: "Pos" }), h("th", { text: "School" }), h("th", { class: "num", text: "Board" }))),
      h("tbody", null, rows)));
  }

  $("#mk-again").addEventListener("click", startDraft);
  $("#mk-change").addEventListener("click", function () { show(setup); renderSetup(); });
  $("#mk-copy").addEventListener("click", function () {
    var e = state.engine, t = state.resultTeam;
    var lines = e.picks.filter(function (p) { return p.player && (!t || p.team === t); }).map(function (p) {
      return p.pick + ". " + TEAMS[p.team].nick + ": " + p.player.name + ", " + p.player.pos + ", " + p.player.school;
    });
    var text = (t ? teamName(t) + " · " : "") + "My 2027 mock draft (Ben's Big Board)\n" + lines.join("\n");
    var btn = $("#mk-copy");
    (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(function () {
      btn.textContent = "Copied";
    }, function () { btn.textContent = "Couldn't copy"; });
    setTimeout(function () { btn.textContent = "Copy picks"; }, 1800);
  });

  renderSetup();
})();
