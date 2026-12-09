// Chess Practice Coach - built-in fallback engine (engine priority #3).
// Pure JavaScript alpha-beta search. No WASM, no worker, no network: if the
// Stockfish builds cannot start, this still returns a legal move instantly.
(function () {
  "use strict";
  var FILES = "abcdefgh";
  var START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
  var MATE = 30000;

  var KN = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
  var BD = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
  var RD = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  var KD = BD.concat(RD);

  var VAL = { p: 100, n: 320, b: 335, r: 500, q: 950, k: 0 };

  // Piece-square tables, a8..h1 order (white's point of view).
  var PST = {
    p: [0, 0, 0, 0, 0, 0, 0, 0,
        60, 60, 60, 60, 60, 60, 60, 60,
        12, 16, 22, 32, 32, 22, 16, 12,
        6, 8, 14, 28, 28, 14, 8, 6,
        0, 0, 4, 22, 22, 4, 0, 0,
        6, -6, -10, 2, 2, -10, -6, 6,
        6, 10, 10, -22, -22, 10, 10, 6,
        0, 0, 0, 0, 0, 0, 0, 0],
    n: [-50, -40, -30, -30, -30, -30, -40, -50,
        -40, -20, 0, 2, 2, 0, -20, -40,
        -30, 4, 12, 16, 16, 12, 4, -30,
        -30, 2, 16, 22, 22, 16, 2, -30,
        -30, 0, 16, 22, 22, 16, 0, -30,
        -30, 4, 12, 16, 16, 12, 4, -30,
        -40, -20, 0, 2, 2, 0, -20, -40,
        -50, -40, -30, -30, -30, -30, -40, -50],
    b: [-20, -10, -10, -10, -10, -10, -10, -20,
        -10, 2, 0, 0, 0, 0, 2, -10,
        -10, 4, 10, 12, 12, 10, 4, -10,
        -10, 0, 12, 14, 14, 12, 0, -10,
        -10, 6, 6, 14, 14, 6, 6, -10,
        -10, 0, 10, 12, 12, 10, 0, -10,
        -10, 0, 0, 0, 0, 0, 0, -10,
        -20, -10, -10, -10, -10, -10, -10, -20],
    r: [0, 0, 0, 2, 2, 0, 0, 0,
        6, 12, 12, 12, 12, 12, 12, 6,
        -4, 0, 0, 0, 0, 0, 0, -4,
        -4, 0, 0, 0, 0, 0, 0, -4,
        -4, 0, 0, 0, 0, 0, 0, -4,
        -4, 0, 0, 0, 0, 0, 0, -4,
        -4, 0, 0, 0, 0, 0, 0, -4,
        0, 0, 0, 6, 6, 0, 0, 0],
    q: [-20, -10, -10, -4, -4, -10, -10, -20,
        -10, 0, 0, 0, 0, 0, 0, -10,
        -10, 0, 4, 4, 4, 4, 0, -10,
        -4, 0, 4, 6, 6, 4, 0, -4,
        0, 0, 4, 6, 6, 4, 0, -4,
        -10, 4, 4, 4, 4, 4, 0, -10,
        -10, 0, 4, 0, 0, 0, 0, -10,
        -20, -10, -10, -4, -4, -10, -10, -20],
    k: [-30, -40, -40, -50, -50, -40, -40, -30,
        -30, -40, -40, -50, -50, -40, -40, -30,
        -30, -40, -40, -50, -50, -40, -40, -30,
        -30, -40, -40, -50, -50, -40, -40, -30,
        -20, -30, -30, -40, -40, -30, -30, -20,
        -10, -20, -20, -20, -20, -20, -20, -10,
        20, 20, 0, 0, 0, 0, 20, 20,
        20, 30, 10, 0, 0, 10, 30, 20]
  };

  function isWhite(p) { return p === p.toUpperCase(); }
  function colorOf(p) { return isWhite(p) ? "w" : "b"; }
  function inside(f, r) { return f >= 0 && f < 8 && r >= 0 && r < 8; }
  function sqName(f, r) { return FILES[f] + (r + 1); }

  function parseFen(fen) {
    var parts = String(fen || START).trim().split(/\s+/);
    var rows = parts[0].split("/");
    var b = [];
    for (var r = 0; r < 8; r++) b.push(new Array(8).fill(null));
    for (var i = 0; i < 8; i++) {
      var rank = 7 - i;
      var row = rows[i] || "8";
      var f = 0;
      for (var j = 0; j < row.length; j++) {
        var ch = row[j];
        if (ch >= "1" && ch <= "8") f += +ch;
        else if (f < 8) b[rank][f++] = ch;
      }
    }
    return {
      b: b,
      turn: parts[1] === "b" ? "b" : "w",
      castling: parts[2] && parts[2] !== "-" ? parts[2] : "",
      ep: parts[3] && parts[3] !== "-" ? parts[3] : "-"
    };
  }

  function kingSquare(st, side) {
    var want = side === "w" ? "K" : "k";
    for (var r = 0; r < 8; r++) for (var f = 0; f < 8; f++) if (st.b[r][f] === want) return [f, r];
    return null;
  }

  function attacked(st, f, r, by) {
    var b = st.b;
    var isBy = function (p) { return p && colorOf(p) === by; };
    // pawns: a white pawn on (f+-1, r-1) attacks (f,r)
    var pdir = by === "w" ? -1 : 1;
    for (var d = 0; d < 2; d++) {
      var df = d === 0 ? -1 : 1;
      var tf = f + df, tr = r + pdir;
      if (inside(tf, tr)) {
        var pp = b[tr][tf];
        if (pp && colorOf(pp) === by && pp.toLowerCase() === "p") return true;
      }
    }
    for (var i = 0; i < KN.length; i++) {
      var nf = f + KN[i][0], nr = r + KN[i][1];
      if (inside(nf, nr)) {
        var np = b[nr][nf];
        if (np && colorOf(np) === by && np.toLowerCase() === "n") return true;
      }
    }
    for (var k = 0; k < KD.length; k++) {
      var kf = f + KD[k][0], kr = r + KD[k][1];
      if (inside(kf, kr)) {
        var kp = b[kr][kf];
        if (kp && colorOf(kp) === by && kp.toLowerCase() === "k") return true;
      }
    }
    for (var a = 0; a < RD.length; a++) {
      var rf = f + RD[a][0], rr = r + RD[a][1];
      while (inside(rf, rr)) {
        var rp = b[rr][rf];
        if (rp) {
          if (colorOf(rp) === by && (rp.toLowerCase() === "r" || rp.toLowerCase() === "q")) return true;
          break;
        }
        rf += RD[a][0]; rr += RD[a][1];
      }
    }
    for (var c = 0; c < BD.length; c++) {
      var bf = f + BD[c][0], br = r + BD[c][1];
      while (inside(bf, br)) {
        var bp = b[br][bf];
        if (bp) {
          if (colorOf(bp) === by && (bp.toLowerCase() === "b" || bp.toLowerCase() === "q")) return true;
          break;
        }
        bf += BD[c][0]; br += BD[c][1];
      }
    }
    return false;
  }

  function inCheck(st, side) {
    var k = kingSquare(st, side);
    if (!k) return false;
    return attacked(st, k[0], k[1], side === "w" ? "b" : "w");
  }

  function genMoves(st, capturesOnly) {
    var b = st.b, turn = st.turn, out = [];
    var mine = function (p) { return p && colorOf(p) === turn; };
    function add(f, r, tf, tr, promo, extra) {
      var target = b[tr][tf];
      if (capturesOnly && !target && !promo) return;
      var m = { f: f, r: r, tf: tf, tr: tr, promo: promo || "", cap: target || null };
      if (extra) for (var key in extra) m[key] = extra[key];
      out.push(m);
    }
    for (var r = 0; r < 8; r++) {
      for (var f = 0; f < 8; f++) {
        var p = b[r][f];
        if (!p || !mine(p)) continue;
        var t = p.toLowerCase();
        if (t === "p") {
          var dir = turn === "w" ? 1 : -1;
          var startR = turn === "w" ? 1 : 6;
          var lastR = turn === "w" ? 7 : 0;
          var r1 = r + dir;
          if (inside(f, r1) && !b[r1][f]) {
            if (r1 === lastR) {
              var prs = ["q", "r", "b", "n"];
              for (var i2 = 0; i2 < 4; i2++) add(f, r, f, r1, prs[i2]);
            } else if (!capturesOnly) {
              add(f, r, f, r1, "");
              if (r === startR && !b[r + 2 * dir][f]) add(f, r, f, r + 2 * dir, "", { double: true });
            }
          }
          for (var dd = 0; dd < 2; dd++) {
            var cf = f + (dd === 0 ? -1 : 1), cr = r + dir;
            if (!inside(cf, cr)) continue;
            var target = b[cr][cf];
            if (target && !mine(target)) {
              if (cr === lastR) {
                var prs2 = ["q", "r", "b", "n"];
                for (var i3 = 0; i3 < 4; i3++) add(f, r, cf, cr, prs2[i3]);
              } else add(f, r, cf, cr, "");
            } else if (!target && st.ep !== "-" && st.ep === sqName(cf, cr)) {
              out.push({ f: f, r: r, tf: cf, tr: cr, promo: "", cap: "p", epCapture: true });
            }
          }
        } else if (t === "n" || t === "k") {
          var dirs = t === "n" ? KN : KD;
          for (var q = 0; q < dirs.length; q++) {
            var tf2 = f + dirs[q][0], tr2 = r + dirs[q][1];
            if (!inside(tf2, tr2)) continue;
            var tg = b[tr2][tf2];
            if (tg && mine(tg)) continue;
            add(f, r, tf2, tr2, "");
          }
        } else {
          var rays = t === "b" ? BD : t === "r" ? RD : KD;
          for (var y = 0; y < rays.length; y++) {
            var sf = f + rays[y][0], sr = r + rays[y][1];
            while (inside(sf, sr)) {
              var s2 = b[sr][sf];
              if (s2) {
                if (!mine(s2)) add(f, r, sf, sr, "");
                break;
              }
              add(f, r, sf, sr, "");
              sf += rays[y][0]; sr += rays[y][1];
            }
          }
        }
      }
    }
    // castling
    var opp = turn === "w" ? "b" : "w";
    var home = turn === "w" ? 0 : 7;
    var king = turn === "w" ? "K" : "k";
    var rook = turn === "w" ? "R" : "r";
    if (!capturesOnly && b[home][4] === king && !attacked(st, 4, home, opp)) {
      var kRight = turn === "w" ? "K" : "k";
      var qRight = turn === "w" ? "Q" : "q";
      if (st.castling.indexOf(kRight) >= 0 && b[home][7] === rook && !b[home][5] && !b[home][6] &&
          !attacked(st, 5, home, opp) && !attacked(st, 6, home, opp)) {
        out.push({ f: 4, r: home, tf: 6, tr: home, promo: "", castle: "K" });
      }
      if (st.castling.indexOf(qRight) >= 0 && b[home][0] === rook && !b[home][1] && !b[home][2] && !b[home][3] &&
          !attacked(st, 3, home, opp) && !attacked(st, 2, home, opp)) {
        out.push({ f: 4, r: home, tf: 2, tr: home, promo: "", castle: "Q" });
      }
    }
    return out;
  }

  function makeMove(st, m) {
    var b = st.b;
    var piece = b[m.r][m.f];
    var undo = {
      piece: piece,
      cap: b[m.tr][m.tf],
      capF: m.tf,
      capR: m.tr,
      castling: st.castling,
      ep: st.ep,
      castle: m.castle || null
    };
    b[m.tr][m.tf] = m.promo ? (isWhite(piece) ? m.promo.toUpperCase() : m.promo) : piece;
    b[m.r][m.f] = null;
    if (m.epCapture) {
      undo.capR = m.r;
      undo.cap = b[m.r][m.tf];
      b[m.r][m.tf] = null;
    }
    if (m.castle) {
      var home = m.r;
      if (m.castle === "K") { b[home][5] = b[home][7]; b[home][7] = null; }
      else { b[home][3] = b[home][0]; b[home][0] = null; }
    }
    // castling rights
    var c = st.castling;
    if (piece === "K") c = c.replace(/[KQ]/g, "");
    if (piece === "k") c = c.replace(/[kq]/g, "");
    if (piece === "R" && m.f === 0 && m.r === 0) c = c.replace("Q", "");
    if (piece === "R" && m.f === 7 && m.r === 0) c = c.replace("K", "");
    if (piece === "r" && m.f === 0 && m.r === 7) c = c.replace("q", "");
    if (piece === "r" && m.f === 7 && m.r === 7) c = c.replace("k", "");
    if (undo.cap === "R" && m.tf === 0 && m.tr === 0) c = c.replace("Q", "");
    if (undo.cap === "R" && m.tf === 7 && m.tr === 0) c = c.replace("K", "");
    if (undo.cap === "r" && m.tf === 0 && m.tr === 7) c = c.replace("q", "");
    if (undo.cap === "r" && m.tf === 7 && m.tr === 7) c = c.replace("k", "");
    st.castling = c;
    st.ep = m.double ? sqName(m.tf, (m.r + m.tr) / 2) : "-";
    st.turn = st.turn === "w" ? "b" : "w";
    return undo;
  }

  function unmakeMove(st, m, undo) {
    var b = st.b;
    b[m.r][m.f] = undo.piece;
    b[m.tr][m.tf] = m.epCapture ? null : undo.cap;
    if (m.epCapture) b[m.r][m.tf] = undo.cap;
    if (m.castle) {
      var home = m.r;
      if (m.castle === "K") { b[home][7] = b[home][5]; b[home][5] = null; }
      else { b[home][0] = b[home][3]; b[home][3] = null; }
    }
    st.castling = undo.castling;
    st.ep = undo.ep;
    st.turn = st.turn === "w" ? "b" : "w";
  }

  function legalMoves(st) {
    var side = st.turn;
    var moves = genMoves(st, false), out = [];
    for (var i = 0; i < moves.length; i++) {
      var m = moves[i];
      var undo = makeMove(st, m);
      if (!inCheck(st, side)) out.push(m);
      unmakeMove(st, m, undo);
    }
    return out;
  }

  function evaluate(st) {
    var score = 0;
    for (var r = 0; r < 8; r++) {
      for (var f = 0; f < 8; f++) {
        var p = st.b[r][f];
        if (!p) continue;
        var t = p.toLowerCase();
        var v = VAL[t] + PST[t][isWhite(p) ? (7 - r) * 8 + f : r * 8 + f];
        score += isWhite(p) ? v : -v;
      }
    }
    return st.turn === "w" ? score : -score;
  }

  function moveScore(m) {
    var s = 0;
    if (m.cap) s += 10 * VAL[m.cap.toLowerCase()];
    if (m.promo) s += VAL[m.promo] || 0;
    if (m.castle) s += 40;
    return s;
  }

  function order(moves) {
    moves.sort(function (a, b) { return moveScore(b) - moveScore(a); });
    return moves;
  }

  function quiesce(st, alpha, beta, depth) {
    var stand = evaluate(st);
    if (depth <= 0) return stand;
    if (stand >= beta) return beta;
    if (stand > alpha) alpha = stand;
    var moves = order(genMoves(st, true));
    var side = st.turn;
    for (var i = 0; i < moves.length; i++) {
      var m = moves[i];
      var undo = makeMove(st, m);
      if (inCheck(st, side)) { unmakeMove(st, m, undo); continue; }
      var v = -quiesce(st, -beta, -alpha, depth - 1);
      unmakeMove(st, m, undo);
      if (v >= beta) return beta;
      if (v > alpha) alpha = v;
    }
    return alpha;
  }

  function search(st, depth, alpha, beta, ply, ctx) {
    if (ctx.stop) return 0;
    if ((ctx.nodes++ & 1023) === 0 && Date.now() > ctx.deadline) ctx.stop = true;
    if (ctx.stop) return 0;
    if (depth <= 0) return quiesce(st, alpha, beta, 3);
    var moves = legalMoves(st);
    if (!moves.length) return inCheck(st, st.turn) ? -MATE + ply : 0;
    order(moves);
    var best = -Infinity, side = st.turn;
    for (var i = 0; i < moves.length; i++) {
      var m = moves[i];
      var undo = makeMove(st, m);
      var v = -search(st, depth - 1, -beta, -alpha, ply + 1, ctx);
      unmakeMove(st, m, undo);
      if (ctx.stop) return best === -Infinity ? 0 : best;
      if (v > best) best = v;
      if (v > alpha) alpha = v;
      if (alpha >= beta) break;
    }
    return best;
  }

  function toUci(m) {
    return sqName(m.f, m.r) + sqName(m.tf, m.tr) + (m.promo || "");
  }

  function bestMove(fen, opts) {
    opts = opts || {};
    var t0 = Date.now();
    var timeMs = Math.max(30, Math.min(2000, opts.timeMs || 250));
    var maxDepth = Math.max(1, Math.min(6, opts.depth || 5));
    var st = parseFen(fen);
    var ctx = { deadline: t0 + timeMs, nodes: 0, stop: false };
    var root = legalMoves(st);
    if (!root.length) return null;
    order(root);
    var best = root[0], bestScore = 0, reached = 0;
    for (var d = 1; d <= maxDepth; d++) {
      var alpha = -Infinity, localBest = null, localScore = -Infinity;
      for (var i = 0; i < root.length; i++) {
        var m = root[i];
        var undo = makeMove(st, m);
        var v = -search(st, d - 1, -Infinity, -alpha, 1, ctx);
        unmakeMove(st, m, undo);
        if (ctx.stop) break;
        if (v > localScore) { localScore = v; localBest = m; }
        if (v > alpha) alpha = v;
      }
      if (localBest && !ctx.stop) {
        best = localBest; bestScore = localScore; reached = d;
        // keep the best move first for the next iteration
        var idx = root.indexOf(localBest);
        if (idx > 0) { root.splice(idx, 1); root.unshift(localBest); }
      }
      if (ctx.stop) break;
      if (bestScore > MATE - 100) break;
    }
    return {
      uci: toUci(best),
      score: { kind: Math.abs(bestScore) > MATE - 100 ? "mate" : "cp", v: Math.abs(bestScore) > MATE - 100 ? Math.round((MATE - Math.abs(bestScore)) / 2) * (bestScore > 0 ? 1 : -1) : bestScore },
      depth: reached || 1,
      ms: Date.now() - t0,
      engine: "builtin"
    };
  }

  function perft(fen, depth) {
    var st = parseFen(fen);
    function walk(d) {
      if (d === 0) return 1;
      var moves = legalMoves(st), n = 0;
      for (var i = 0; i < moves.length; i++) {
        var m = moves[i];
        var undo = makeMove(st, m);
        n += walk(d - 1);
        unmakeMove(st, m, undo);
      }
      return n;
    }
    return walk(depth);
  }

  window.__cpcBuiltin = {
    bestMove: bestMove,
    parseFen: parseFen,
    legalMoves: legalMoves,
    perft: perft,
    version: "4.0",
    _test: { parseFen: parseFen, makeMove: makeMove, unmakeMove: unmakeMove, genMoves: genMoves, legalMoves: legalMoves, inCheck: inCheck, attacked: attacked, kingSquare: kingSquare, toUci: toUci, evaluate: evaluate }
  };
})();
