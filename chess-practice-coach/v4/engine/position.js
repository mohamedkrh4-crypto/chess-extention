// Position safety layer. Gets the real position from the page's own board object
// (through bridge.js), cross-checks it against the pieces drawn on screen, and
// refuses to hand the engine a position that is not a legal chess position.
(function () {
  "use strict";
  var B = function () { return window.__cpcBuiltin && window.__cpcBuiltin._test; };

  function siteFen() {
    try {
      document.dispatchEvent(new CustomEvent("cpc-fen-req"));
      var raw = document.documentElement.getAttribute("data-cpc-fen");
      if (!raw) return null;
      var o = JSON.parse(raw);
      if (!o || typeof o.fen !== "string") return null;
      var p = o.fen.trim().split(/\s+/);
      if (p.length < 4 || (p[1] !== "w" && p[1] !== "b")) return null;
      return { fen: o.fen.trim(), turn: p[1] };
    } catch (_) { return null; }
  }

  function grid(fen) {
    var rows = fen.split(" ")[0].split("/");
    if (rows.length !== 8) return null;
    var g = [];
    for (var i = 0; i < 8; i++) {
      var row = [], n = 0;
      for (var j = 0; j < rows[i].length; j++) {
        var ch = rows[i][j];
        if (ch >= "1" && ch <= "8") { for (var k = 0; k < +ch; k++) row.push(""); }
        else if ("pnbrqkPNBRQK".indexOf(ch) >= 0) row.push(ch);
        else return null;
      }
      if (row.length !== 8) return null;
      g.push(row);                       // g[0] = rank 8
    }
    return g;
  }

  // returns {ok, fen, why}; may repair castling flags, ep square and side to move
  function validate(fen, allowFlip) {
    var parts = String(fen || "").trim().split(/\s+/);
    if (parts.length < 2) return { ok: false, why: "bad fen" };
    var g = grid(parts[0]);
    if (!g) return { ok: false, why: "bad placement" };
    var wk = 0, bk = 0, flat = [].concat.apply([], g);
    flat.forEach(function (c) { if (c === "K") wk++; if (c === "k") bk++; });
    if (wk !== 1 || bk !== 1) return { ok: false, why: "kings: " + wk + "/" + bk };
    for (var f = 0; f < 8; f++) if (/p/i.test(g[0][f] + g[7][f])) return { ok: false, why: "pawn on back rank" };
    if (flat.filter(function (c) { return c === "P"; }).length > 8 || flat.filter(function (c) { return c === "p"; }).length > 8) return { ok: false, why: "too many pawns" };

    // castling flags must match king and rook homes
    var cs = parts[2] && parts[2] !== "-" ? parts[2] : "", out = "";
    var has = function (rk, fl, c) { return g[rk][fl] === c; };
    if (cs.indexOf("K") >= 0 && has(7, 4, "K") && has(7, 7, "R")) out += "K";
    if (cs.indexOf("Q") >= 0 && has(7, 4, "K") && has(7, 0, "R")) out += "Q";
    if (cs.indexOf("k") >= 0 && has(0, 4, "k") && has(0, 7, "r")) out += "k";
    if (cs.indexOf("q") >= 0 && has(0, 4, "k") && has(0, 0, "r")) out += "q";

    var turn = parts[1] === "b" ? "b" : "w";
    // ep square must be a real one: empty, right rank, enemy pawn just in front of it
    var ep = parts[3] && parts[3] !== "-" ? parts[3] : "-";
    if (ep !== "-") {
      var ef = ep.charCodeAt(0) - 97, er = +ep[1];
      var ok = ef >= 0 && ef < 8 && ((turn === "w" && er === 6) || (turn === "b" && er === 3));
      if (ok) {
        var rowIdx = 8 - er;                           // index of ep rank in g
        var pawnRow = turn === "w" ? rowIdx + 1 : rowIdx - 1;
        ok = !g[rowIdx][ef] && g[pawnRow][ef] === (turn === "w" ? "p" : "P");
      }
      if (!ok) ep = "-";
    }
    var tail = (parts[4] || "0") + " " + (parts[5] || "1");
    function mk(t, e) { return parts[0] + " " + t + " " + (out || "-") + " " + e + " " + tail; }

    // the side that just moved cannot be in check
    var t = B();
    if (t) {
      try {
        var st = t.parseFen(mk(turn, ep));
        var mover = turn === "w" ? "b" : "w";
        if (t.inCheck(st, mover)) {
          if (!allowFlip) return { ok: false, why: "side not to move is in check" };
          var st2 = t.parseFen(mk(mover, "-"));
          if (t.inCheck(st2, turn)) return { ok: false, why: "both kings in check" };
          return { ok: true, fen: mk(mover, "-"), turn: mover, flipped: true };
        }
      } catch (_) {}
    }
    return { ok: true, fen: mk(turn, ep), turn: turn };
  }

  function legalUci(fen, uci) {
    var t = B();
    if (!t || !uci) return true;                     // cannot check, do not block
    try {
      var st = t.parseFen(fen);
      var u = String(uci).toLowerCase();
      return t.legalMoves(st).some(function (m) {
        var s = t.toUci(m).toLowerCase();
        return s === u;
      });
    } catch (_) { return true; }
  }

  function placementOf(fen) { return String(fen).split(" ")[0]; }

  // domFen: {fen, turn} read from the screen. domPlacement: placement string drawn on screen.
  function resolve(domFen, domPlacement) {
    var site = siteFen();
    if (site && placementOf(site.fen) === domPlacement) {
      var v = validate(site.fen, false);
      if (v.ok) return { fen: v.fen, turn: v.turn, source: "site" };
    }
    var d = validate(domFen.fen, true);
    if (d.ok) return { fen: d.fen, turn: d.turn, source: "screen", mismatch: !!site };
    return { fen: domFen.fen, turn: domFen.turn, source: "bad", bad: true, why: d.why, mismatch: !!site };
  }

  window.__cpcPos = { siteFen: siteFen, validate: validate, legalUci: legalUci, resolve: resolve, siteTurn: function (domPlacement) { var s = siteFen(); return s && placementOf(s.fen) === domPlacement ? s.turn : null; } };
})();
