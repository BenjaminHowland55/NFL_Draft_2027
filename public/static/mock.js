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
   and the team takes the highest score.

   Trades use the Jimmy Johnson chart. 2028 picks are valued from where the team picks this year (see
   futureValues): a bad team's 2028 pick is worth more than a good team's. The team moving up pays a little over the chart; see Engine.evaluate and
   Engine.rules for what computer teams will offer or accept. */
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

  // Jimmy Johnson trade value chart, picks 1-132 as published; after that it steps down evenly to 224.
  var JJ = [0, 3000, 2600, 2200, 1800, 1700, 1600, 1500, 1400, 1350, 1300, 1250, 1200, 1150, 1100, 1050, 1000,
    950, 900, 875, 850, 800, 780, 760, 740, 720, 700, 680, 660, 640, 620, 600, 590,
    580, 560, 550, 540, 530, 520, 510, 500, 490, 480, 470, 460, 450, 440, 430, 420, 410, 400,
    390, 380, 370, 360, 350, 340, 330, 320, 310, 300, 292, 284, 276, 270,
    265, 260, 255, 250, 245, 240, 235, 230, 225, 220, 215, 210, 205, 200, 195, 190, 185, 180, 175, 170,
    165, 160, 155, 150, 145, 140, 136, 132, 128, 124, 120, 116,
    112, 108, 104, 100, 96, 92, 88, 86, 84, 82, 80, 78, 76, 74, 72, 70, 68, 66, 64, 62, 60, 58, 56, 54,
    52, 50, 49, 48, 47, 46, 45, 44, 43, 42, 41, 40];
  function chart(n) {
    if (n < JJ.length) return JJ[n];
    if (n <= 146) return 40 - 0.5 * (n - 132);
    return Math.max(1, Math.round((32.6 - 0.4 * (n - 147)) * 10) / 10);
  }
  // 2028 picks. Teams drift back toward the middle: only about a third of a team's distance from average
  // carries over to the next season (year-to-year win% correlation ~0.35). So a team picking #1 now projects
  // to about #11 in 2028 and the team picking #32 to about #22, with a wide spread around that (sd ~8.6 picks).
  // Each pick is valued across that whole range, then discounted for the year's wait so an average team's
  // 2028 1st is worth pick 28 (a late 1st, roughly how teams have traded future 1sts in recent years).
  var CARRY_OVER = 0.35, SPREAD = 8.6, AVG_FUTURE_1ST = 28;
  function futureValues(slots) {           // slots: team -> its 1-32 spot in this year's order
    function ev(proj, round) {
      var tot = 0, w = 0;
      for (var x = 1; x <= 32; x++) {
        var k = Math.exp(-0.5 * Math.pow((x - proj) / SPREAD, 2));
        tot += k * chart((round - 1) * 32 + x); w += k;
      }
      return tot / w;
    }
    function proj(s) { return 16.5 + CARRY_OVER * (s - 16.5); }
    var discount = chart(AVG_FUTURE_1ST) / ev(16.5, 1);
    var out = {};
    Object.keys(slots).forEach(function (t) {
      out[t] = [0];
      for (var r = 1; r <= 7; r++) out[t].push(Math.max(1, Math.round(ev(proj(slots[t]), r) * discount)));
    });
    return out;
  }
  // The 2027 pick whose chart value is closest to v (for "about pick N" hints)
  function equivPick(v) {
    var best = 1;
    for (var n = 1; n <= 257; n++) if (Math.abs(chart(n) - v) < Math.abs(chart(best) - v)) best = n;
    return best;
  }
  var TRADE_RATE = [0, 0.12, 0.07, 0.05, 0.04, 0.03, 0.03, 0.03];   // chance of a computer-computer trade per pick
  var OFFER_WINDOW = [0, 12, 14, 18, 20, 20, 20, 20];              // how far back a team trading up can come from
  // Quarterbacks drive trades at the top. 2016-2025: about 10 of 13 trade-ups into the top 10 were for a QB
  // (Goff, Wentz, Trubisky, Mahomes, Darnold, Allen, Rosen, Lance, Young, McCarthy; not: Bush, Anderson, Hunter).
  var TOP_ZONE = 10;              // picks where non-QB trade-ups are rare
  var TOP_NON_QB = 0.8;          // how much less a team wants to move into the top 10 for anyone but a QB
  var TOP_RATE = { qb: 0.17, other: 0.24 };   // computer-computer trade chance at a top-10 pick, with / without a QB suitor
  var QB_EXTRA = 0.08;            // a team moving up for a QB pays this much more over the chart

  function gauss() {
    var u = 1 - Math.random(), v = Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
  function sum(list, f) { var s = 0; for (var i = 0; i < list.length; i++) s += f(list[i]); return s; }
  var ORD = ["", "1st", "2nd", "3rd", "4th", "5th", "6th", "7th"];

  function Engine(data, opts) {
    this.data = data;
    this.style = STYLES[opts.style] || STYLES.balanced;
    this.noise = NOISE[opts.noise] || NOISE.normal;
    this.isUser = opts.isUser || function () { return false; };
    // All 7 rounds exist for trading; only the first `rounds` are drafted.
    this.all = buildPicks(data, 7, opts.slotOrder);
    this.all.forEach(function (p) { p.id = "p" + p.pick; p.year = 2027; p.team0 = p.team; });
    this.picks = this.all.filter(function (p) { return p.round <= opts.rounds; });
    this.future = [];
    var self = this;
    // Each team's spot in this year's order (the custom order if there is one) projects its 2028 picks
    var slots = {};
    (opts.slotOrder || data.order.filter(function (p) { return p.round === 1 && !p.comp; }).map(function (p) { return p.from; }))
      .forEach(function (t, i) { slots[t] = i + 1; });
    Object.keys(data.teams).forEach(function (t) { if (!slots[t]) slots[t] = 16.5; });
    var fv = futureValues(slots);
    Object.keys(data.teams).forEach(function (t) {
      for (var r = 1; r <= 7; r++) self.future.push({ id: "f" + t + r, year: 2028, round: r, from: t, team: t, team0: t, val: fv[t][r] });
    });
    this.byId = {};
    this.all.concat(this.future).forEach(function (a) { self.byId[a.id] = a; });
    this.trades = [];
    this.seen = {};
    for (var i = 0; i < data.players.length; i++) {
      var r0 = data.players[i].rank;
      this.seen[r0] = r0 * Math.exp(gauss() * this.noise.board);   // this draft's read on each player
    }
    this.reset();
  }

  Engine.prototype.reset = function () {
    var self = this;
    this.cur = 0;
    this.taken = {};
    this.needs = {};
    this.drafted = {};
    Object.keys(this.data.teams).forEach(function (t) {
      self.needs[t] = {};
      (self.data.needs[t] || []).forEach(function (n) { self.needs[t][n[0]] = n[1]; });
      self.drafted[t] = {};
    });
    this.all.concat(this.future).forEach(function (a) { a.team = a.team0; a.traded = false; a.player = null; a.by = null; a.target = null; });
    this.trades = [];
  };

  Engine.prototype.available = function () {
    var taken = this.taken;
    return this.data.players.filter(function (p) { return !taken[p.rank]; });
  };

  // Scores for the top available players, from `team`'s point of view. noisy: add the team's own disagreement.
  Engine.prototype.scores = function (team, round, noisy) {
    var cands = [], players = this.data.players;
    for (var i = 0; i < players.length && cands.length < 60; i++) {
      if (!this.taken[players[i].rank]) cands.push(players[i]);
    }
    if (!cands.length) return [];
    var seen = {}, best = Infinity;
    for (var k = 0; k < cands.length; k++) {
      var v = this.seen[cands[k].rank] * (noisy ? Math.exp(gauss() * this.noise.pick) : 1);
      seen[cands[k].rank] = v;
      if (v < best) best = v;
    }
    var fade = ROUND_FADE[Math.min(round, 7)];
    var needs = this.needs[team], drafted = this.drafted[team];
    var out = [];
    for (var j = 0; j < cands.length; j++) {
      var pl = cands[j];
      var need = needs[pl.pos] || 0;
      var s = Math.pow((seen[pl.rank] + 4) / (best + 4), -VALUE_CURVE);
      s *= 1 + (POS_VALUE[pl.pos] - 1) * fade * this.style.pos;
      s *= 1 + this.style.need * need;
      if (pl.pos === "QB") {
        // Teams with a starting QB don't spend early picks on another one.
        s *= need >= 0.5 ? 1.25 : (round <= 2 ? 0.4 : round <= 4 ? 0.7 : 0.9);
      }
      var n = drafted[pl.pos] || 0;
      if (n) s *= Math.pow(round <= 3 ? 0.55 : 0.75, n);
      out.push({ player: pl, score: s });
    }
    out.sort(function (a, b) { return b.score - a.score; });
    return out;
  };

  Engine.prototype.choose = function (pick) {
    // A team that just traded up takes the player it moved up for.
    if (pick.target && !this.taken[pick.target]) {
      for (var i = 0; i < this.data.players.length; i++) if (this.data.players[i].rank === pick.target) return this.data.players[i];
    }
    var s = this.scores(pick.team, pick.round, true);
    return s.length ? s[0].player : null;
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

  // Rewind to pick index i: that pick and everything after it are undone, along with trades made after it.
  Engine.prototype.rewind = function (i) {
    var kept = this.picks.slice(0, i).map(function (p) { return [p, p.player, p.by]; });
    var trades = this.trades.filter(function (t) { return t.at <= i; });
    this.reset();
    for (var k = 0; k < trades.length; k++) this.execute(trades[k]);
    for (var j = 0; j < kept.length; j++) this.apply(kept[j][0], kept[j][1], kept[j][2]);
  };

  // ---------------- trades
  Engine.prototype.value = function (a) { return a.year === 2028 ? a.val : chart(a.pick); };

  Engine.prototype.label = function (a) {
    if (a.year === 2028) return "2028 " + ORD[a.round] + (a.from !== a.team ? " (" + this.data.teams[a.from].nick + ")" : "");
    return "Pick " + a.pick + " (Rd " + a.round + ")";
  };

  // Picks a team can still trade: unused 2027 picks and its 2028 picks.
  Engine.prototype.assets = function (team) {
    var out = this.all.filter(function (p) { return p.team === team && !p.player; });
    return out.concat(this.future.filter(function (f) { return f.team === team; }));
  };

  Engine.prototype.nextPick = function (team, after) {
    for (var i = this.cur; i < this.all.length; i++) {
      var p = this.all[i];
      if (p.team === team && !p.player && p.pick > after) return p;
    }
    return null;
  };

  // Rules for the team moving up (the one getting the best pick): returns a reason it won't do it, or null.
  //   at most 3 picks; never more than two picks from rounds 1-3 of the same year;
  //   a 2028 1st only for a big jump (into the top 10, or 10+ spots within round 1).
  Engine.prototype.rules = function (gives, toPick) {
    if (gives.length > 3) return "Teams don't give up more than 3 picks to move up.";
    var top = {};
    for (var i = 0; i < gives.length; i++) {
      var a = gives[i];
      if (a.round <= 3) top[a.year] = (top[a.year] || 0) + 1;
    }
    if ((top[2027] || 0) > 2 || (top[2028] || 0) > 2) return "No team gives up three picks from rounds 1-3 of the same year.";
    var future1 = gives.some(function (a) { return a.year === 2028 && a.round === 1; });
    if (future1) {
      var own = gives.filter(function (a) { return a.year === 2027; }).map(function (a) { return a.pick; });
      var from = own.length ? Math.min.apply(null, own) : 999;
      var big = toPick && toPick.year === 2027 && (toPick.pick <= 10 || (toPick.round === 1 && from - toPick.pick >= 10));
      if (!big) return "A 2028 1st only goes into a deal to jump into the top 10 (or 10+ spots in round 1).";
    }
    return null;
  };

  // The premium the team giving up the best pick wants on top of the chart.
  Engine.prototype.premium = function (best) {
    if (best.year !== 2027) return 0.06;
    return 0.06 + (best.pick <= 5 ? 0.12 : best.pick <= 10 ? 0.06 : best.pick <= 32 ? 0.02 : 0);
  };

  // Would computer team `cpu` give `cpuGives` for `cpuGets`? -> { ok, reason }
  Engine.prototype.evaluate = function (cpu, cpuGives, cpuGets, otherAssets) {
    var self = this;
    if (!cpuGives.length || !cpuGets.length) return { ok: false, reason: "Add at least one pick on each side." };
    var give = sum(cpuGives, function (a) { return self.value(a); });
    var get = sum(cpuGets, function (a) { return self.value(a); });
    var bestGive = cpuGives.reduce(function (m, a) { return self.value(a) > self.value(m) ? a : m; });
    var bestGet = cpuGets.reduce(function (m, a) { return self.value(a) > self.value(m) ? a : m; });
    var movingUp = this.value(bestGet) > this.value(bestGive);
    var need;
    if (movingUp) {
      var rule = this.rules(cpuGives, bestGet);
      if (rule) return { ok: false, reason: rule };
      need = give * 1.03;   // they're moving up: they still want a small discount on the chart
    } else {
      need = give * (1 + this.premium(bestGive));   // they're moving down: they want a premium
    }
    if (get >= need) return { ok: true, reason: "Deal. " + this.data.teams[cpu].name + " accept." };
    var short = Math.ceil(need - get);
    var hint = "";
    if (otherAssets) {
      var add = otherAssets.filter(function (a) { return cpuGets.indexOf(a) < 0 && self.value(a) >= short; })
                           .sort(function (a, b) { return self.value(a) - self.value(b); })[0];
      if (add) hint = " Adding " + this.label(add) + " would get it done.";
    }
    return { ok: false, reason: this.data.teams[cpu].nick + " want about " + short + " more points on the chart." + hint };
  };

  // The package a team trading up offers: its pick `swap` plus up to 2 more, worth at least `target`, following
  // the rules. Most deals are "your pick + one more"; a third pick only when two can't get close, and a 2028 1st
  // only when nothing else works.
  Engine.prototype.package = function (team, swap, target, toPick, cap) {
    cap = cap || 1.3;
    var self = this;
    var base = this.value(swap);
    function search(pool, maxExtra) {
      var best = null, bestTotal = Infinity;
      function consider(list) {
        var total = base + sum(list, function (a) { return self.value(a); });
        if (total < target || total >= bestTotal - 0.01) return;
        var gives = [swap].concat(list);
        if (self.rules(gives, toPick)) return;
        best = gives; bestTotal = total;
      }
      consider([]);
      for (var i = 0; i < pool.length; i++) {
        consider([pool[i]]);
        if (maxExtra > 1) for (var j = i + 1; j < pool.length; j++) consider([pool[i], pool[j]]);
      }
      return best && { gives: best, total: bestTotal };
    }
    var all = this.assets(team).filter(function (a) { return a !== swap; });
    var noFuture1 = all.filter(function (a) { return !(a.year === 2028 && a.round === 1); });
    var tries = [[noFuture1, 1, 1.15], [noFuture1, 2, cap], [all, 1, cap], [all, 2, cap]];
    for (var k = 0; k < tries.length; k++) {
      var r = search(tries[k][0], tries[k][1]);
      if (r && r.total <= target * tries[k][2]) return r.gives;
    }
    return null;   // no sane package
  };

  Engine.prototype.bestAvailable = function (pos) {
    var players = this.data.players;
    for (var i = 0; i < players.length; i++) if (players[i].pos === pos && !this.taken[players[i].rank]) return players[i];
    return null;
  };

  // How badly `team` wants to move up to pick `to` (its own next pick is `own`): 0 = not at all.
  //   need at the target's position + "he won't last to my pick". Teams that need a quarterback chase the best
  //   one left if he's worth a pick anywhere near here, harder when another QB-needy team picks in between.
  //   Moving into the top 10 for anyone but a QB is rare.
  Engine.prototype.desire = function (team, to, own) {
    var s = this.scores(team, to.round, false);
    if (!s.length) return { desire: 0 };
    var self = this, gap = own.pick - to.pick;
    function wontLast(pl) { return Math.max(0, Math.min(1, (own.pick - self.seen[pl.rank]) / (gap + 1))) * 0.8; }
    var target = s[0].player;
    var d = (this.needs[team][target.pos] || 0) + wontLast(target);
    var qbNeed = this.needs[team].QB || 0;   // fades once the team takes a QB
    if (qbNeed >= 0.5) {
      var qb = this.bestAvailable("QB");
      if (qb && this.seen[qb.rank] <= to.pick * 1.3 + 6) {
        var rival = false;
        for (var i = this.cur; i < this.all.length && this.all[i].pick < own.pick; i++) {
          var q = this.all[i];
          if (q.pick > to.pick && !q.player && q.team !== team && (this.needs[q.team].QB || 0) >= 0.5) { rival = true; break; }
        }
        var dq = 0.35 + qbNeed + wontLast(qb) + (rival ? 0.4 : 0);
        if (dq > d) { target = qb; d = dq; }
      }
    }
    if (target.pos !== "QB" && to.pick <= TOP_ZONE) d *= TOP_NON_QB;
    return { desire: d, target: target };
  };

  Engine.prototype.suitors = function (to, exclude) {
    var out = [], seenTeam = {}, win = OFFER_WINDOW[Math.min(to.round, 7)];
    for (var i = this.cur + 1; i < this.all.length; i++) {
      var p = this.all[i];
      if (p.pick > to.pick + win) break;
      if (p.player || seenTeam[p.team] || p.team === to.team || exclude(p.team)) continue;
      seenTeam[p.team] = true;
      var d = this.desire(p.team, to, p);
      if (d.desire > 0) out.push({ team: p.team, own: p, desire: d.desire, target: d.target });
    }
    out.sort(function (a, b) { return b.desire - a.desire; });
    return out;
  };

  Engine.prototype.execute = function (t) {
    var self = this;
    t.aGives.forEach(function (id) { self.byId[id].team = t.b; self.byId[id].traded = true; });
    t.bGives.forEach(function (id) { self.byId[id].team = t.a; self.byId[id].traded = true; });
    if (t.target && t.by !== "user") self.byId[t.bGives[0]].target = t.target;
    this.trades.push(t);
  };

  // What a team moving up offers for `pick`: a QB costs extra.
  Engine.prototype.offerFor = function (s, pick, jitter) {
    var qb = s.target && s.target.pos === "QB";
    var target = this.value(pick) * (1 + this.premium(pick) + (qb ? QB_EXTRA : 0)) * jitter;
    return this.package(s.team, s.own, target, pick, qb ? 1.45 : 1.3);
  };

  // Offers to the user's team on the clock at `pick`: any team may want to trade up into it, including other
  // teams the user runs (trades work the same however many teams the user picks).
  Engine.prototype.offers = function (pick) {
    var self = this;
    var suitors = this.suitors(pick, function () { return false; }).filter(function (s) { return s.desire >= 0.7; });
    var qbSuitor = suitors.some(function (s) { return s.target.pos === "QB"; });
    var chance = 0.2 * (pick.round >= 4 ? 0.5 : 1);
    if (pick.pick <= TOP_ZONE) chance *= qbSuitor ? 2 : 0.6;
    else if (qbSuitor) chance *= 1.4;
    if (!suitors.length || Math.random() > Math.min(chance, 0.85)) return [];
    var want = Math.random() < 0.35 ? 2 : 1, out = [];
    for (var i = 0; i < suitors.length && out.length < want; i++) {
      var pack = this.offerFor(suitors[i], pick, 0.97 + Math.random() * 0.06);
      if (pack) out.push({ team: suitors[i].team, gives: pack, target: suitors[i].target });
    }
    return out.map(function (o) {
      return { at: self.cur, a: o.team, b: pick.team, aGives: o.gives.map(function (a) { return a.id; }), bGives: [pick.id],
               by: "offer", target: o.target ? o.target.rank : null };
    });
  };

  // Maybe a computer team trades up into computer pick `pick` before it's made. Returns the trade or null.
  Engine.prototype.cpuTrade = function (pick) {
    var top = pick.pick <= TOP_ZONE;
    if (!top && Math.random() > TRADE_RATE[Math.min(pick.round, 7)]) return null;
    var self = this;
    var suitors = this.suitors(pick, function (t) { return self.isUser(t); }).filter(function (s) { return s.desire >= 1; });
    if (!suitors.length) return null;
    var s = suitors[0];
    if (top && Math.random() > (s.target.pos === "QB" ? TOP_RATE.qb : TOP_RATE.other)) return null;
    var pack = this.offerFor(s, pick, 1 + Math.random() * 0.04);
    if (!pack) return null;
    var t = { at: this.cur, a: s.team, b: pick.team, aGives: pack.map(function (a) { return a.id; }), bGives: [pick.id],
              by: "cpu", target: s.target.rank };
    this.execute(t);
    return t;
  };

  // The draft order. With a custom team order, each round's regular picks are re-sorted by where the
  // pick's original team now sits; compensatory picks stay at the end of their round.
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
  window.MockEngine.chart = chart;
  window.MockEngine.equivPick = equivPick;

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
  function pts(v) { return Math.round(v).toLocaleString("en-US"); }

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
    resultTeam: null,
    offers: [],
    offeredAt: {}
  };

  function userCount() { return Object.keys(state.users).length; }

  // ---------------- setup screen
  var setup = $("#mk-setup"), room = $("#mk-room"), results = $("#mk-results");

  function setupCard(p, i, total, editable) {
    var sel = !!state.users[p.team];
    var card = h("li", { class: "mk-card" + (sel ? " is-mine" : "") + (editable ? "" : " is-later"),
                         draggable: state.editing && editable ? "true" : null },
      h("button", { type: "button", class: "mk-card-btn", "aria-pressed": sel ? "true" : "false",
                    onclick: function () { toggleTeam(p.team); } },
        h("span", { class: "mk-pick", text: String(p.pick) }),
        logo(p.team, 36),
        h("span", { class: "mk-card-name" },
          h("span", { class: "mk-team", text: teamName(p.team) }),
          editable ? (p.from !== p.team ? h("span", { class: "mk-via", text: "via " + TEAMS[p.from].nick }) : null)
                   : h("span", { class: "mk-via", text: "First pick: round " + p.round }),
          sel ? h("span", { class: "mk-you", text: "Your team" }) : null)),
      state.editing && editable ? h("span", { class: "mk-move" },
        h("button", { type: "button", class: "mk-arrow", "aria-label": "Move " + teamName(p.from) + "'s pick earlier",
                      disabled: i === 0, onclick: function () { moveSlot(i, i - 1); } }, "‹"),
        h("button", { type: "button", class: "mk-arrow", "aria-label": "Move " + teamName(p.from) + "'s pick later",
                      disabled: i === total - 1, onclick: function () { moveSlot(i, i + 1); } }, "›")) : null);
    if (state.editing && editable) {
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
    return card;
  }

  function renderSetup() {
    var grid = $("#mk-grid");
    grid.textContent = "";
    var order = buildPicks(D, 7, state.custom ? state.slots : null);
    var r1 = order.filter(function (p) { return p.round === 1 && !p.comp; });
    r1.forEach(function (p, i) { grid.appendChild(setupCard(p, i, r1.length, true)); });
    // Teams without a first-round pick: one more card each, at their first pick
    var inR1 = {}, seen = {};
    r1.forEach(function (p) { inR1[p.team] = true; });
    order.forEach(function (p) {
      if (!inR1[p.team] && !seen[p.team]) { seen[p.team] = true; grid.appendChild(setupCard(p, -1, 0, false)); }
    });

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
    grid.classList.toggle("is-editing", state.editing);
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
    var card = document.querySelectorAll("#mk-grid .mk-card")[to];
    if (card) { var b = card.querySelector(".mk-arrow:not([disabled])"); if (b) b.focus(); }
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
             slotOrder: state.custom ? state.slots : null, isUser: function (t) { return !!state.users[t]; } };
  }

  function startDraft() {
    state.engine = new Engine(D, opts());
    state.paused = false;
    state.filter = "ALL";
    state.search = "";
    state.offers = [];
    state.offeredAt = {};
    $("#mk-search").value = "";
    $("#mk-speed").value = $("#mk-speed-setup").value;
    $("#mk-propose").hidden = userCount() === 0;
    show(room);
    renderFilters();
    renderBoard();
    renderTrades();
    renderOffers();
    renderAvailable();
    step();
  }

  function show(section) {
    [setup, room, results].forEach(function (s) { s.hidden = s !== section; });
    window.scrollTo(0, 0);
  }

  function current() { var e = state.engine; return e.picks[e.cur] || null; }
  function isUser(p) { return !!(p && state.users[p.team]); }

  function cpuPick(p) {
    var e = state.engine;
    if (e.cpuTrade(p)) { renderTrades(); }
    var c = e.choose(p);
    if (!c) return false;
    e.apply(p, c, "cpu");
    return true;
  }

  function step() {
    clearTimeout(state.timer);
    var e = state.engine;
    var p = current();
    if (!p) { finish(); return; }
    if (isUser(p)) {
      if (!state.offeredAt[p.pick]) {
        state.offeredAt[p.pick] = true;
        state.offers = e.offers(p);
      }
    } else {
      state.offers = [];
    }
    renderClock();
    renderOffers();
    if (isUser(p) || state.paused) { renderAvailable(); return; }
    var delay = SPEED[$("#mk-speed").value];
    if (delay === 0) {
      // Instant: run every computer pick up to the next user pick, then draw once.
      while ((p = current()) && !isUser(p)) { if (!cpuPick(p)) break; }
      renderBoard();
      renderAvailable();
      if (!current()) { finish(); return; }
      step();
      return;
    }
    renderAvailable();
    state.timer = setTimeout(function () {
      var pick = current();
      if (!cpuPick(pick)) { finish(); return; }
      renderBoard();
      renderAvailable();
      step();
    }, delay);
  }

  function draftPlayer(player) {
    var p = current();
    if (!isUser(p)) return;
    state.engine.apply(p, player, "user");
    state.offers = [];
    renderBoard();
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
                                              (p.traded ? " · acquired in a trade" : p.from !== p.team ? " · via " + TEAMS[p.from].nick : "") }),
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
    var note = p.traded ? " ⇄" : "";
    return h("li", { class: "mk-slot" + (isUser(p) ? " is-mine" : "") + (p.traded ? " is-traded" : ""), "data-pick": p.pick,
                     title: p.traded ? "Traded during this draft" : null },
      h("span", { class: "mk-slot-num", text: String(p.pick) }),
      logo(p.team, 24),
      h("span", { class: "mk-slot-body" },
        p.player ? h("span", { class: "mk-slot-player", text: p.player.name })
                 : h("span", { class: "mk-slot-team", text: TEAMS[p.team].nick + (!p.traded && p.from !== p.team ? " (via " + TEAMS[p.from].nick + ")" : "") + note }),
        p.player ? h("span", { class: "mk-slot-meta", text: p.player.pos + " · " + p.player.school + note }) : null));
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

  // ---------------- trades in the room
  function assetList(ids) {
    var e = state.engine;
    return ids.map(function (id) { return e.label(e.byId[id]); }).join(", ");
  }

  function tradeLine(t) {
    return h("li", null,
      h("span", { class: "mk-trade-at", text: state.engine.all[t.at] ? "At pick " + state.engine.all[t.at].pick + ":" : "" }),
      " ", h("strong", { text: TEAMS[t.a].nick }), " get ", assetList(t.bGives), ". ",
      h("strong", { text: TEAMS[t.b].nick }), " get ", assetList(t.aGives), ".");
  }

  function renderTrades() {
    var e = state.engine, box = $("#mk-trades");
    box.hidden = !e.trades.length;
    $("#mk-trades-count").textContent = e.trades.length === 1 ? "1 trade" : e.trades.length + " trades";
    var list = $("#mk-trades-list");
    list.textContent = "";
    e.trades.slice().reverse().forEach(function (t) { list.appendChild(tradeLine(t)); });
  }

  function renderOffers() {
    var box = $("#mk-offers"), e = state.engine;
    box.textContent = "";
    box.hidden = !state.offers.length;
    state.offers.forEach(function (o, i) {
      var give = o.aGives.map(function (id) { return e.byId[id]; }), get = o.bGives.map(function (id) { return e.byId[id]; });
      var vGive = sum(give, function (a) { return e.value(a); }), vGet = sum(get, function (a) { return e.value(a); });
      box.appendChild(h("div", { class: "mk-offer" },
        logo(o.a, 40),
        h("div", { class: "mk-offer-text" },
          h("p", { class: "mk-offer-title", text: teamName(o.a) + " want to trade up" }),
          h("p", null, "You get ", h("strong", { text: assetList(o.aGives) }), " (" + pts(vGive) + " pts)"),
          h("p", { class: "muted" }, "You give " + assetList(o.bGives) + " (" + pts(vGet) + " pts)")),
        h("div", { class: "mk-offer-btns" },
          h("button", { type: "button", class: "mk-btn mk-btn-go", onclick: function () { acceptOffer(i); } }, "Accept"),
          h("button", { type: "button", class: "mk-btn", onclick: function () { state.offers.splice(i, 1); renderOffers(); } }, "Decline"))));
    });
  }

  function acceptOffer(i) {
    var o = state.offers[i];
    state.engine.execute(o);
    state.offers = [];
    afterTrade();
  }

  function afterTrade() {
    clearTimeout(state.timer);
    renderTrades();
    renderBoard();
    step();
  }

  // Build-your-own trade dialog
  var dlg = $("#mk-trade");
  var trade = { mine: null, them: null, give: {}, get: {} };

  function teamOptions(list, selected) {
    return list.map(function (t) { return h("option", { value: t, selected: t === selected ? "selected" : null, text: teamName(t) }); });
  }

  // The other side can be any team (even one you also run); it decides on the chart either way.
  function fillThem() {
    var e = state.engine, themSel = $("#mk-trade-them");
    var others = Object.keys(TEAMS).filter(function (t) { return t !== trade.mine && e.assets(t).length; })
                       .sort(function (a, b) { return teamName(a) < teamName(b) ? -1 : 1; });
    if (others.indexOf(trade.them) < 0) trade.them = others[0];
    themSel.textContent = "";
    teamOptions(others, trade.them).forEach(function (o) { themSel.appendChild(o); });
  }

  function openTrade() {
    var e = state.engine, p = current();
    var users = Object.keys(state.users).filter(function (t) { return e.assets(t).length; });
    if (!users.length) return;
    clearTimeout(state.timer);
    users = sortedTeams(users);
    trade.mine = p && state.users[p.team] ? p.team : users[0];
    // Default partner: the computer team on the clock, else the next team to pick after mine
    trade.them = p && p.team !== trade.mine ? p.team : null;
    if (!trade.them) {
      for (var i = e.cur; i < e.all.length; i++) if (e.all[i].team !== trade.mine && !e.all[i].player) { trade.them = e.all[i].team; break; }
    }
    trade.give = {}; trade.get = {};
    var mineSel = $("#mk-trade-mine");
    mineSel.textContent = "";
    teamOptions(users, trade.mine).forEach(function (o) { mineSel.appendChild(o); });
    fillThem();
    renderTrade();
    $("#mk-trade-result").textContent = "";
    dlg.showModal();
  }

  function assetBoxes(team, chosen, side) {
    var e = state.engine, wrap = h("div", { class: "mk-assets" });
    [2027, 2028].forEach(function (year) {
      var list = e.assets(team).filter(function (a) { return a.year === year; });
      if (!list.length) return;
      wrap.appendChild(h("p", { class: "mk-assets-year", text: year === 2027 ? "2027 picks" : "2028 picks" }));
      list.forEach(function (a) {
        var id = side + "-" + a.id;
        wrap.appendChild(h("label", { class: "mk-asset", for: id },
          h("input", { type: "checkbox", id: id, checked: chosen[a.id] ? "checked" : null,
                       onchange: function (ev) { if (ev.target.checked) chosen[a.id] = true; else delete chosen[a.id]; renderTradeTotals(); } }),
          h("span", { text: e.label(a) }),
          a.year === 2028 ? h("span", { class: "mk-asset-eq", text: "≈ pick " + equivPick(e.value(a)) }) : null,
          h("span", { class: "mk-asset-val", text: pts(e.value(a)) })));
      });
    });
    return wrap;
  }

  function renderTrade() {
    $("#mk-trade-give").textContent = "";
    $("#mk-trade-get").textContent = "";
    $("#mk-trade-give").appendChild(assetBoxes(trade.mine, trade.give, "g"));
    $("#mk-trade-get").appendChild(assetBoxes(trade.them, trade.get, "t"));
    $("#mk-trade-them-logo").textContent = "";
    $("#mk-trade-them-logo").appendChild(logo(trade.them, 28));
    $("#mk-trade-mine-logo").textContent = "";
    $("#mk-trade-mine-logo").appendChild(logo(trade.mine, 28));
    renderTradeTotals();
  }

  function chosenAssets(map) { var e = state.engine; return Object.keys(map).map(function (id) { return e.byId[id]; }); }

  function renderTradeTotals() {
    var e = state.engine;
    var give = sum(chosenAssets(trade.give), function (a) { return e.value(a); });
    var get = sum(chosenAssets(trade.get), function (a) { return e.value(a); });
    $("#mk-trade-give-total").textContent = pts(give) + " pts";
    $("#mk-trade-get-total").textContent = pts(get) + " pts";
    var diff = get - give;
    $("#mk-trade-balance").textContent = !give && !get ? "Pick what each side gives."
      : (diff >= 0 ? "You come out " + pts(diff) + " points ahead on the chart." : "You give " + pts(-diff) + " more points than you get.");
    $("#mk-trade-result").textContent = "";
    $("#mk-trade-result").className = "mk-trade-result";
  }

  $("#mk-trade-mine").addEventListener("change", function (ev) { trade.mine = ev.target.value; trade.give = {}; trade.get = {}; fillThem(); renderTrade(); });
  $("#mk-trade-them").addEventListener("change", function (ev) { trade.them = ev.target.value; trade.get = {}; renderTrade(); });
  $("#mk-trade-send").addEventListener("click", function () {
    var e = state.engine;
    var mineGives = chosenAssets(trade.give), theyGive = chosenAssets(trade.get);
    var r = e.evaluate(trade.them, theyGive, mineGives, e.assets(trade.mine));
    var out = $("#mk-trade-result");
    out.textContent = r.reason;
    out.className = "mk-trade-result " + (r.ok ? "is-ok" : "is-no");
    if (r.ok) {
      e.execute({ at: e.cur, a: trade.mine, b: trade.them, aGives: mineGives.map(function (a) { return a.id; }),
                  bGives: theyGive.map(function (a) { return a.id; }), by: "user" });
      trade.give = {}; trade.get = {};
      setTimeout(function () { dlg.close(); }, 1100);
    }
  });
  $("#mk-trade-close").addEventListener("click", function () { dlg.close(); });
  dlg.addEventListener("close", function () { state.offers = state.offers.filter(function (o) { return state.engine.byId[o.bGives[0]].team === o.b; }); afterTrade(); });
  $("#mk-propose").addEventListener("click", openTrade);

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
        state.offers = [];
        renderBoard();
        renderTrades();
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
    state.resultTeam = users.length && users.length < 32 ? sortedTeams(users)[0] : null;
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
    var t = state.resultTeam;
    if (t) {
      var mine = e.picks.filter(function (p) { return p.team === t && p.player; });
      body.appendChild(h("div", { class: "mk-result-head" }, logo(t, 64),
        h("div", null, h("h2", { text: teamName(t) }),
          h("p", { class: "muted", text: mine.length + (mine.length === 1 ? " pick" : " picks") + (state.users[t] ? " · drafted by you" : " · drafted by the computer") }))));
      body.appendChild(mine.length ? pickTable(mine, false)
        : h("p", { class: "muted", text: "No picks in the rounds drafted" + (e.trades.some(function (x) { return x.a === t || x.b === t; }) ? " after trades." : ".") }));
    } else {
      body.appendChild(pickTable(e.picks.filter(function (p) { return p.player; }), true));
    }
    var trades = e.trades.filter(function (x) { return !t || x.a === t || x.b === t; });
    if (trades.length) {
      body.appendChild(h("h3", { class: "block-title mk-result-trades", text: trades.length === 1 ? "Trade" : "Trades" }));
      body.appendChild(h("ul", { class: "mk-trades-list" }, trades.map(tradeLine)));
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
        withTeam ? h("td", { class: "mk-team-cell" }, logo(p.team, 24), h("span", { text: TEAMS[p.team].nick + (p.traded ? " ⇄" : "") }))
                 : h("td", { class: "muted", text: "Round " + p.round + (p.traded ? " · via trade" : "") }),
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
    var trades = e.trades.filter(function (x) { return !t || x.a === t || x.b === t; }).map(function (x) {
      return "Trade: " + TEAMS[x.a].nick + " get " + assetList(x.bGives) + "; " + TEAMS[x.b].nick + " get " + assetList(x.aGives);
    });
    var text = (t ? teamName(t) + " · " : "") + "My 2027 mock draft (Ben's Big Board)\n" + lines.concat(trades).join("\n");
    var btn = $("#mk-copy");
    (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(function () {
      btn.textContent = "Copied";
    }, function () { btn.textContent = "Couldn't copy"; });
    setTimeout(function () { btn.textContent = "Copy picks"; }, 1800);
  });

  renderSetup();
})();
