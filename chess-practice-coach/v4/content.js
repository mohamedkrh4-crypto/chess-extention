// Chess Practice Coach v4.7
// Local Stockfish hints, auto-play and shortcuts for chess.com practice-vs-computer,
// analysis, review and practice pages only. It is never injected on live game pages.
(function () {
  "use strict";
  const VERSION = "4.7";
  const PATH_OK = /^\/(play\/computer|analysis|game\/review|practice)/;
  // Also runs on the Chess with Friends site (whole site, every page).
  // Any *.vercel.app address works, as long as the page is the Chess with Friends site (it carries a marker tag).
  const IS_SITE = /(^|\.)vercel\.app$/.test(location.hostname) && !!document.querySelector('meta[name="cwf-site"]');
  if (!IS_SITE && !PATH_OK.test(location.pathname)) return;
  const IS_COMPUTER = IS_SITE || /^\/play\/computer/.test(location.pathname);
  if (window.__cpc4) return;
  window.__cpc4 = true;

  // -------------------------------------------------- single active instance
  // Reloading the extension while a chess.com tab is open orphans the old copy
  // of this script: its panel, timers and key listener stay alive next to the
  // new one (panels overlap and keys get eaten). The newest copy claims
  // ownership through a DOM attribute every script world can see; any older
  // copy that notices it lost ownership removes itself completely.
  const MY_ID = "i" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  document.documentElement.setAttribute("data-cpc-owner", MY_ID);
  const amOwner = () => document.documentElement.getAttribute("data-cpc-owner") === MY_ID;
  ["cpc-panel", "cpc-pill", "cpc-help", "cpc-overlay", "cpc-style"].forEach(id => {
    const el = document.getElementById(id);
    if (el && el.parentNode) el.parentNode.removeChild(el);
  });
  let dead = false;
  function suicide() {
    if (dead) return;
    dead = true;
    try { clearInterval(ivOverlay); } catch (_) {}
    try { clearInterval(ivOver); } catch (_) {}
    try { clearInterval(ivPromo); } catch (_) {}
    try { clearInterval(ivScope); } catch (_) {}
    try { mo.disconnect(); } catch (_) {}
    try { [panel, pill, helpBox, style, overlay].forEach(el => { if (el) el.remove(); }); } catch (_) {}
  }

  // ---------------------------------------------------------------- settings
  const DEF = {
    engineOn: true,
    hint: true,
    arrow: true,
    mineOnly: true,
    autoplay: false,
    think: 400,
    delay: 600,
    showEval: true,
    showPv: false,
    coach: true,
    blunder: true,
    beep: true,
    opening: true,
    turn: "auto",
    autoHide: true,
    panelHidden: false,
    fullHidden: false,
    compact: false,
    tab: "play",
    engines: { sf17: true, sf10: true, mini: true },
    order: ["sf17", "sf10", "mini"],
    keys: {
      playBest: "",
      toggleHint: "",
      toggleArrow: "",
      toggleAuto: "",
      analyze: "",
      cycleThink: "",
      togglePanel: "",
      settings: "",
      help: "",
      toggleMine: "",
      toggleEval: "",
      togglePv: "",
      toggleCoach: "",
      toggleBlunder: "",
      toggleIdle: "",
      toggleBeep: "",
      toggleOpening: "",
      toggleEngine: ""
    }
  };
  const clone = o => JSON.parse(JSON.stringify(o));
  let S = clone(DEF);

  function merge(base, extra) {
    if (!extra || typeof extra !== "object") return base;
    Object.keys(extra).forEach(k => {
      if (extra[k] && typeof extra[k] === "object" && !Array.isArray(extra[k]) && base[k] && typeof base[k] === "object") merge(base[k], extra[k]);
      else if (extra[k] !== undefined) base[k] = extra[k];
    });
    return base;
  }

  const save = () => { try { chrome.storage.local.set({ cpc4: S }); } catch (_) {} };

  function loadSettings(done) {
    try {
      chrome.storage.local.get(["cpc4", "cpc3"], r => {
        if (r && r.cpc4) merge(S, r.cpc4);
        else if (r && r.cpc3) {
          const o = r.cpc3;
          if (typeof o.hint === "boolean") S.hint = o.hint;
          if (typeof o.mineOnly === "boolean") S.mineOnly = o.mineOnly;
          if (typeof o.autoplay === "boolean") S.autoplay = o.autoplay;
          if (typeof o.showEval === "boolean") S.showEval = o.showEval;
          if (o.think) S.think = o.think;
          if (o.delay) S.delay = o.delay;
          if (o.turn) S.turn = o.turn;
        }
        if (!Array.isArray(S.order) || !S.order.length) S.order = ["sf17", "sf10", "mini"];
        // v4.4: keys start unbound so nothing fires by surprise mid-game;
        // he binds the ones he wants in the Keys tab. Cleared once per install.
        if (!S.keysReset44) {
          Object.keys(S.keys || {}).forEach(k => { S.keys[k] = ""; });
          S.keysReset44 = true;
          save();
        }
        done();
      });
    } catch (_) { done(); }
  }

  // ---------------------------------------------------------------- helpers
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const ENGINE_NAMES = { sf17: "Stockfish 17.1", sf10: "Stockfish 10", mini: "Built-in search" };

  // ---------------------------------------------------------------- board reading
  const FILES = "abcdefgh";
  const START_ROWS = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR";
  let boardCache = null, boardCacheAt = 0;
  function getBoard() {
    const now = Date.now();
    if (boardCache && boardCache.isConnected && now - boardCacheAt < 2000) return boardCache;
    let b = document.querySelector("wc-chess-board") || document.querySelector("chess-board") || document.querySelector("#board-single");
    if (!b) {
      const p = document.querySelector(".piece");
      if (p) {
        let el = p.parentElement;
        while (el && el.querySelectorAll(".piece").length < 2) el = el.parentElement;
        b = el || null;
      }
    }
    boardCache = b; boardCacheAt = now;
    return b;
  }
  const sqName = (f, r) => FILES[f] + (r + 1);

  function readPieces(board) {
    const grid = [];
    for (let r = 0; r < 8; r++) grid.push(new Array(8).fill(""));
    if (!board) return grid;
    board.querySelectorAll(".piece").forEach(p => {
      if (p.closest && p.closest(".promotion-window, .promotion-area")) return;
      const cls = p.classList;
      let pc = "", sq = "";
      for (const c of cls) {
        if (!pc && /^[wb][prnbqk]$/.test(c)) pc = c;
        else if (!sq && /^square-\d\d$/.test(c)) sq = c;
      }
      if (!pc || !sq) return;
      const f = +sq[7] - 1, r = +sq[8] - 1;
      if (f < 0 || f > 7 || r < 0 || r > 7) return;
      grid[r][f] = pc[0] === "w" ? pc[1].toUpperCase() : pc[1];
    });
    return grid;
  }

  const countPieces = g => g.reduce((n, row) => n + row.filter(Boolean).length, 0);

  function placement(grid) {
    const rows = [];
    for (let r = 7; r >= 0; r--) {
      let s = "", e = 0;
      for (let f = 0; f < 8; f++) {
        const c = grid[r][f];
        if (!c) e++;
        else { if (e) { s += e; e = 0; } s += c; }
      }
      if (e) s += e;
      rows.push(s);
    }
    return rows.join("/");
  }

  function plyCount() {
    // On the analysis board the move list keeps every move while he steps back
    // and forward, so the move that is selected is the real current ply.
    const sel = document.querySelector(".node-highlight-content.selected, .node.selected");
    if (sel) {
      const node = sel.closest ? sel.closest(".node") : null;
      const dn = node && node.getAttribute("data-node");
      if (dn && /^\d+-\d+$/.test(dn)) {
        const p = dn.split("-").map(Number);
        return 2 * p[0] + p[1] + 1;
      }
      const all = [...document.querySelectorAll(".node-highlight-content")];
      const i = all.indexOf(sel);
      if (i >= 0) return i + 1;
    }
    return document.querySelectorAll(".white-move .node-highlight-content, .black-move .node-highlight-content").length;
  }

  function highlights(board) {
    const out = [];
    if (!board) return out;
    board.querySelectorAll(".highlight").forEach(h => {
      let sq = "";
      for (const c of h.classList) if (/^square-\d\d$/.test(c)) sq = c;
      if (sq) out.push([+sq[7] - 1, +sq[8] - 1]);
    });
    return out;
  }

  // castling rights are tracked across snapshots, so a rook that moved away and
  // came back does not get a phantom castling right
  let rights = { K: true, Q: true, k: true, q: true };
  // Only trusted when watched from the starting position onwards without stepping back.
  // Otherwise (page opened mid-game, stepped back) the history is unknown, so none are claimed:
  // a missing right only costs strength, a phantom right could suggest an illegal castle.
  // (This is the fallback; normally the page's own position is used, see position.js.)
  let lastRightsPly = 0, rightsKnown = null;
  function updateRights(grid) {
    const pl = plyCount();
    const atStart = placement(grid) === START_ROWS;
    if (rightsKnown === null) rightsKnown = atStart;
    if (pl < lastRightsPly) rightsKnown = false;                              // stepped back
    lastRightsPly = pl;
    if (atStart) { rights = { K: true, Q: true, k: true, q: true }; rightsKnown = true; return; }
    if (grid[0][4] !== "K") { rights.K = false; rights.Q = false; }
    if (grid[0][7] !== "R") rights.K = false;
    if (grid[0][0] !== "R") rights.Q = false;
    if (grid[7][4] !== "k") { rights.k = false; rights.q = false; }
    if (grid[7][7] !== "r") rights.k = false;
    if (grid[7][0] !== "r") rights.q = false;
  }

  function sideToMove(board, grid) {
    const P = window.__cpcPos;
    const st = P && P.siteTurn(placement(grid));
    if (st) return st;
    return domSideToMove(board, grid);
  }
  function domSideToMove(board, grid) {
    if (placement(grid) === START_ROWS) return "w";
    // a selected move in the move list is the real current ply on the analysis board
    const sel = document.querySelector(".node-highlight-content.selected, .node.selected");
    if (sel) {
      const n = plyCount();
      if (n > 0) return n % 2 === 0 ? "w" : "b";
    }
    // stepping through the move list with nothing selected: the last-move
    // highlight tells whose move it was, so the other side is to move
    const colors = new Set();
    highlights(board).forEach(([f, r]) => {
      const c = grid[r][f];
      if (c) colors.add(c === c.toUpperCase() ? "w" : "b");
    });
    if (colors.size === 1) return colors.has("w") ? "b" : "w";
    const n2 = plyCount();
    if (n2 > 0) return n2 % 2 === 0 ? "w" : "b";
    return "w";
  }

  function epSquare(board, grid, turn) {
    const hl = highlights(board);
    if (hl.length !== 2) return "-";
    const mover = turn === "w" ? "b" : "w";
    for (const [f, r] of hl) {
      const c = grid[r][f];
      if (!c || c.toLowerCase() !== "p") continue;
      if ((c === c.toUpperCase() ? "w" : "b") !== mover) continue;
      const startRank = mover === "w" ? 1 : 6, endRank = mover === "w" ? 3 : 4;
      if (r !== endRank) continue;
      const other = hl.find(([ff, rr]) => ff === f && rr === startRank);
      if (other && !grid[startRank][f]) return sqName(f, mover === "w" ? 2 : 5);
    }
    return "-";
  }

  function buildFen(board, grid) {
    const dom = domFen(board, grid);
    const P = window.__cpcPos;
    if (!P) return dom;
    return P.resolve(dom, placement(grid));
  }
  function domFen(board, grid) {
    const turn = domSideToMove(board, grid);
    let c = rightsKnown === false ? "" : (rights.K ? "K" : "") + (rights.Q ? "Q" : "") + (rights.k ? "k" : "") + (rights.q ? "q" : "");
    return { fen: placement(grid) + " " + turn + " " + (c || "-") + " " + epSquare(board, grid, turn) + " 0 1", turn };
  }

  const mySide = board => {
    // On the friends site the board says which colour you are playing, even if you flipped the view.
    const my = board && board.dataset && board.dataset.my;
    if (my === "w" || my === "b") return my;
    return board && board.classList.contains("flipped") ? "b" : "w";
  };

  function positionKey() {
    const b = getBoard();
    if (!b) return "";
    const g = readPieces(b);
    return placement(g) + "|" + sideToMove(b, g) + "|" + plyCount();
  }

  // ---------------------------------------------------------------- overlay
  const NS = "http://www.w3.org/2000/svg";
  let overlay = null, hint = null;   // hint = {from, to, promo, color, provisional}
  const promoWindow = () => {
    const els = document.querySelectorAll(".promotion-window, .promotion-dialog, .promotion-modal");
    for (const el of els) {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (r.width > 4 && r.height > 4 && cs.display !== "none" && cs.visibility !== "hidden") return el;
    }
    return null;
  };
  function promoPieceEl(win, color, promo) {
    if (!win) return null;
    return win.querySelector(".promotion-piece." + color + promo) ||
      win.querySelector("." + color + promo) ||
      win.querySelector('[data-piece="' + color + promo + '"]') ||
      win.querySelector('[class*="' + color + promo + '"]');
  }

  function ensureOverlay() {
    if (overlay && overlay.isConnected) return overlay;
    overlay = document.createElementNS(NS, "svg");
    overlay.id = "cpc-overlay";
    overlay.style.cssText = "position:fixed;left:0;top:0;pointer-events:none;z-index:2147483000;display:none;overflow:visible";
    document.documentElement.appendChild(overlay);
    return overlay;
  }

  function boardGeom() {
    const b = getBoard();
    if (!b) return null;
    const r = b.getBoundingClientRect();
    if (r.width < 80) return null;
    const flipped = b.classList.contains("flipped");
    const s = r.width / 8;
    const xy = sq => {
      let f = sq.charCodeAt(0) - 97, rk = +sq[1] - 1;
      if (flipped) { f = 7 - f; rk = 7 - rk; }
      return [f * s, (7 - rk) * s];
    };
    return { rect: r, s, xy };
  }

  function renderOverlay() {
    const o = ensureOverlay();
    if (!hint) {
      if (o.style.display !== "none") o.style.display = "none";
      decoratePromo();
      return;
    }
    const g = boardGeom();
    if (!g || !S.hint) { o.style.display = "none"; decoratePromo(); return; }
    // guard: never draw a hint whose from-square does not hold a piece of the hinted side
    // (the real board animates pieces and updates classes before the visual settles)
    const bd = getBoard();
    if (bd) {
      const gr = readPieces(bd);
      const row = gr[+hint.from[1] - 1];
      const pc = row ? row[hint.from.charCodeAt(0) - 97] : "";
      const want = hint.color || sideToMove(bd, gr);
      const pcColor = pc ? (pc === pc.toUpperCase() ? "w" : "b") : "";
      if (!pc || pcColor !== want) { o.style.display = "none"; return; }
    }
    const { rect, s, xy } = g;
    o.style.display = "block";
    o.style.left = rect.left + "px";
    o.style.top = rect.top + "px";
    o.style.width = rect.width + "px";
    o.style.height = rect.width + "px";
    o.setAttribute("viewBox", "0 0 " + rect.width + " " + rect.width);
    const [fx, fy] = xy(hint.from);
    const [tx, ty] = xy(hint.to);
    const pad = s * 0.08;
    let svg = "";
    const promoOpen = !!(hint.promo && promoWindow());
    svg += '<rect x="' + (fx + pad) + '" y="' + (fy + pad) + '" width="' + (s - 2 * pad) + '" height="' + (s - 2 * pad) + '" rx="' + (s * 0.12) + '" fill="#2ecc71" opacity="0.42"/>';
    if (!promoOpen) {
      svg += '<rect x="' + (tx + pad) + '" y="' + (ty + pad) + '" width="' + (s - 2 * pad) + '" height="' + (s - 2 * pad) + '" rx="' + (s * 0.12) + '" fill="#e74c3c" opacity="0.42"/>';
    }
    if (S.arrow) {
      const cx1 = fx + s / 2, cy1 = fy + s / 2, cx2 = tx + s / 2, cy2 = ty + s / 2;
      const col = hint.provisional ? "#f1c40f" : "#2ecc71";
      svg += '<line x1="' + cx1 + '" y1="' + cy1 + '" x2="' + cx2 + '" y2="' + cy2 + '" stroke="' + col + '" stroke-width="' + (s * 0.14) + '" stroke-linecap="round" opacity="0.55"/>';
      svg += '<circle cx="' + cx2 + '" cy="' + cy2 + '" r="' + (s * 0.17) + '" fill="' + col + '" opacity="0.65"/>';
    }
    o.innerHTML = svg;
    decoratePromo();
  }

  function decoratePromo() {
    document.querySelectorAll(".cpc-promo").forEach(el => el.classList.remove("cpc-promo"));
    const w = promoWindow();
    if (!w || !hint || !hint.promo) return;
    const el = promoPieceEl(w, hint.color, hint.promo);
    if (el) el.classList.add("cpc-promo");
  }

  const ivOverlay = setInterval(renderOverlay, 120);
  const ivOver = setInterval(() => {
    if (!amOwner()) { suicide(); return; }
    checkGameOver();
  }, 1200);
  // When the promotion chooser closes (piece picked), always re-analyze the new position
  // without waiting for the Analyze button.
  let promoWasOpen = false;
  const ivPromo = setInterval(() => {
    const open = !!promoWindow();
    if (promoWasOpen && !open) {
      lastSig = "";
      lastPos = "";
      schedule(200);
      setTimeout(() => { if (S.hint || S.autoplay) { lastSig = ""; schedule(0); } }, 900);
    }
    promoWasOpen = open;
  }, 150);
  window.addEventListener("scroll", renderOverlay, true);
  window.addEventListener("resize", renderOverlay);

  // ---------------------------------------------------------------- styles
  const style = document.createElement("style");
  style.id = "cpc-style";
  style.textContent = `
  #cpc-panel .row{flex-wrap:wrap}
  #cpc-panel .row button{flex:1 1 44%}
  #cpc-panel .why{font-size:11.5px;color:#b9b5ae;margin-top:1px;min-height:0}
  #cpc-panel .evb{height:6px;border-radius:3px;background:#1b1a18;margin-top:6px;overflow:hidden;border:1px solid #3d3a37}
  #cpc-panel .evb i{display:block;height:100%;width:50%;background:#e9e7e3;transition:width .25s}
  #cpc-panel .op{font-size:11.5px;color:#9fb8a6;margin-top:2px;min-height:0}
  .cpc-promo{outline:4px solid #2ecc71!important;box-shadow:0 0 14px 4px #2ecc71!important;border-radius:6px;z-index:10}
  #cpc-panel{position:fixed;right:14px;bottom:14px;width:272px;z-index:2147483646;background:#262421;color:#e9e7e3;
    font:12.5px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;border-radius:10px;
    box-shadow:0 10px 30px rgba(0,0,0,.6);border:1px solid #3d3a37;overflow:hidden}
  #cpc-panel *{box-sizing:border-box}
  #cpc-panel .h{display:flex;align-items:center;gap:6px;padding:7px 9px;background:#312e2b;cursor:move;user-select:none}
  #cpc-panel .h b{font-size:12.5px;font-weight:600}
  #cpc-panel .dot{width:9px;height:9px;border-radius:50%;background:#888;flex:none}
  #cpc-panel .grow{flex:1}
  #cpc-panel .h a{color:#b9b5ae;text-decoration:none;cursor:pointer;padding:0 4px;font-size:13px}
  #cpc-panel .h a:hover{color:#fff}
  #cpc-panel .tabs{display:flex;background:#2b2825;border-bottom:1px solid #3d3a37}
  #cpc-panel .tabs a{flex:1;text-align:center;padding:6px 0;color:#a8a49d;cursor:pointer;font-size:11.5px;text-decoration:none}
  #cpc-panel .tabs a.on{color:#fff;background:#33302d;box-shadow:inset 0 -2px 0 #81b64c}
  #cpc-panel .body{padding:8px 9px 10px;max-height:70vh;overflow:auto}
  #cpc-panel .tab{display:none}
  #cpc-panel .tab.on{display:block}
  #cpc-panel label{display:flex;align-items:center;gap:6px;padding:2px 0;cursor:pointer;color:#ddd9d3}
  #cpc-panel label input[type=checkbox]{accent-color:#81b64c;margin:0}
  #cpc-panel select{background:#1f1d1b;color:#e9e7e3;border:1px solid #45413d;border-radius:5px;padding:1px 4px;font-size:11.5px}
  #cpc-panel button{background:#3a3632;color:#eee;border:1px solid #4d4843;border-radius:6px;padding:4px 8px;font-size:11.5px;cursor:pointer}
  #cpc-panel button:hover{background:#474340}
  #cpc-panel button.pri{background:#81b64c;border-color:#81b64c;color:#12100e;font-weight:600}
  #cpc-panel .row{display:flex;gap:6px;flex-wrap:wrap;margin:4px 0}
  #cpc-panel .st{margin-top:6px;padding:5px 7px;background:#1f1d1b;border-radius:6px;font-size:11.5px;color:#b8b4ad;min-height:18px}
  #cpc-panel .mv{margin-top:5px;font-size:13px;font-weight:600;color:#8fd45a;min-height:18px}
  #cpc-panel .eng{border:1px solid #3d3a37;border-radius:7px;padding:5px 7px;margin-bottom:5px;background:#2b2825}
  #cpc-panel .eng .top{display:flex;align-items:center;gap:6px}
  #cpc-panel .eng .nm{flex:1;font-weight:600;color:#e9e7e3}
  #cpc-panel .eng .sub{font-size:10.5px;color:#9c988f;margin-top:1px}
  #cpc-panel .eng .ok{color:#8fd45a}
  #cpc-panel .eng .bad{color:#e07b6a}
  #cpc-panel .eng .ar{display:flex;flex-direction:column;gap:1px}
  #cpc-panel .eng .ar a{color:#b9b5ae;cursor:pointer;font-size:9px;line-height:9px}
  #cpc-panel .krow{display:flex;align-items:center;gap:6px;padding:3px 0;border-bottom:1px solid #34302d}
  #cpc-panel .krow span{flex:1;color:#ddd9d3}
  #cpc-panel .krow kbd{background:#1f1d1b;border:1px solid #4d4843;border-radius:4px;padding:1px 6px;font:11px monospace;color:#f0eee9}
  #cpc-panel .cpc-note{position:static!important;inset:auto!important;transform:none!important;width:auto!important;height:auto!important;opacity:1!important;background:none!important;pointer-events:auto;color:#9c988f;font-size:11px;margin:4px 0 6px}
  #cpc-panel ul{margin:4px 0 4px 16px;padding:0}
  #cpc-panel li{margin:2px 0;color:#cfcbc4}
  #cpc-panel.cpc-compact{width:212px}
  #cpc-panel.cpc-compact .tabs{display:none}
  #cpc-panel.cpc-compact .tab[data-tab="play"] > *:not(.st):not(.mv){display:none}
  #cpc-panel.cpc-compact .tab:not([data-tab="play"]){display:none}
  #cpc-panel.cpc-compact .body{padding:6px 8px}
  #cpc-panel.cpc-flash{animation:cpcflash .45s ease-in-out 3}
  @keyframes cpcflash{0%,100%{box-shadow:0 10px 30px rgba(0,0,0,.6)}50%{box-shadow:0 0 0 3px #e74c3c,0 10px 30px rgba(0,0,0,.6)}}
  #cpc-pill{position:fixed;right:14px;bottom:14px;z-index:2147483646;background:#262421;color:#e9e7e3;border:1px solid #3d3a37;
    border-radius:20px;padding:6px 12px;font:12.5px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;cursor:pointer;
    box-shadow:0 6px 18px rgba(0,0,0,.5);display:none;align-items:center;gap:7px}
  #cpc-pill .dot{width:8px;height:8px;border-radius:50%;background:#888}
  #cpc-help{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);z-index:2147483647;background:#262421;color:#e9e7e3;
    border:1px solid #3d3a37;border-radius:12px;padding:16px 20px;width:430px;max-height:80vh;overflow:auto;
    font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;box-shadow:0 16px 50px rgba(0,0,0,.7);display:none}
  #cpc-help h3{margin:0 0 8px;font-size:14px}
  #cpc-help table{width:100%;border-collapse:collapse}
  #cpc-help td{padding:2px 4px;border-bottom:1px solid #34302d;vertical-align:top}
  #cpc-help td:first-child{width:96px}
  #cpc-help kbd{background:#1f1d1b;border:1px solid #4d4843;border-radius:4px;padding:1px 6px;font:11px monospace}
  `;
  document.documentElement.appendChild(style);

  // ---------------------------------------------------------------- panel
  const panel = document.createElement("div");
  panel.id = "cpc-panel";
  panel.innerHTML = `
    <div class="h" id="cpc-head">
      <b>♟ Chess Coach</b><span class="dot" id="cpc-dot" title="engine status"></span>
      <span class="grow"></span>
      <a id="cpc-compact" title="compact mode">▭</a><a id="cpc-min" title="collapse">–</a><a id="cpc-close" title="hide panel to a small pill">×</a>
    </div>
    <div class="tabs" id="cpc-tabs">
      <a data-tab="play" class="on">Play</a><a data-tab="eng">Engines</a><a data-tab="keys">Keys</a><a data-tab="help">Help</a>
    </div>
    <div class="body" id="cpc-bodyEl">
      <div class="tab on" data-tab="play">
        <div class="row"><button class="pri" id="cpc-analyze">Analyze now</button><button id="cpc-playbest">Play best</button><button id="cpc-copyfen">Copy FEN</button><button id="cpc-copypgn">Copy PGN</button></div>
        <label><input type="checkbox" id="cpc-engineon"> <b>Engine on</b> (off = everything pauses, keys still work)</label>
        <label><input type="checkbox" id="cpc-hint"> Show hint (green → red)</label>
        <label><input type="checkbox" id="cpc-arrow"> Draw arrow</label>
        <label><input type="checkbox" id="cpc-mine"> My turn only</label>
        <label><input type="checkbox" id="cpc-eval"> Show eval + depth</label>
        <label><input type="checkbox" id="cpc-pv"> Show best line</label>
        <label><input type="checkbox" id="cpc-coach"> Coach: grade my moves</label>
        <label><input type="checkbox" id="cpc-blunder"> Warn when a move loses material</label>
        <label><input type="checkbox" id="cpc-auto"> Auto play my moves</label>
        <label>Auto-play delay <select id="cpc-delay"></select></label>
        <label>Think <select id="cpc-think"></select></label>
        <label>My side <select id="cpc-turn">
          <option value="auto">Auto</option><option value="w">White</option><option value="b">Black</option></select></label>
        <label><input type="checkbox" id="cpc-beep"> Beep when it's my turn</label>
        <label><input type="checkbox" id="cpc-opening"> Show opening name</label>
        <label><input type="checkbox" id="cpc-autohide"> Hide panel when idle</label>
        <div class="st" id="cpc-status">starting…</div>
        <div class="mv" id="cpc-move"></div>
        <div class="op" id="cpc-open"></div>
        <div class="why" id="cpc-why"></div>
        <div class="evb" id="cpc-evb"><i></i></div>
      </div>
      <div class="tab" data-tab="eng">
        <div class="cpc-note">Tried top to bottom. If one fails, the next takes over.</div>
        <div id="cpc-engines"></div>
        <div class="row"><button id="cpc-testeng">Test all engines</button></div>
      </div>
      <div class="tab" data-tab="keys">
        <div class="cpc-note">No keys are bound until you bind them. Click set, then press the key you want. Esc cancels. Bind "Show / hide panel" before hiding everything, or click the extension icon to bring the panel back.</div>
        <div id="cpc-keys"></div>
        <div class="row"><button id="cpc-resetkeys">Clear all keys</button></div>
      </div>
      <div class="tab" data-tab="help">
        <div id="cpc-helptab"></div>
      </div>
    </div>`;
  document.documentElement.appendChild(panel);

  const pill = document.createElement("div");
  pill.id = "cpc-pill";
  pill.innerHTML = '<span class="dot" id="cpc-pilldot"></span><span>Coach</span>';
  document.documentElement.appendChild(pill);

  const helpBox = document.createElement("div");
  helpBox.id = "cpc-help";
  document.documentElement.appendChild(helpBox);

  const $ = sel => panel.querySelector(sel);
  const dot = $("#cpc-dot"), pillDot = pill.querySelector("#cpc-pilldot");
  const statusEl = $("#cpc-status"), moveEl = $("#cpc-move");
  const setDot = c => { dot.style.background = c; pillDot.style.background = c; };

  // tabs
  panel.querySelectorAll("#cpc-tabs a").forEach(a => {
    a.onclick = () => {
      S.tab = a.dataset.tab; save();
      panel.querySelectorAll("#cpc-tabs a").forEach(x => x.classList.toggle("on", x === a));
      panel.querySelectorAll(".tab").forEach(t => t.classList.toggle("on", t.dataset.tab === a.dataset.tab));
      if (a.dataset.tab === "keys") renderKeys();
      if (a.dataset.tab === "eng") renderEngines();
      if (a.dataset.tab === "help") renderHelpTab();
    };
  });

  // drag
  (function () {
    const head = $("#cpc-head");
    let drag = null;
    head.addEventListener("mousedown", e => {
      if (e.target.tagName === "A") return;
      const r = panel.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      e.preventDefault();
    });
    window.addEventListener("mousemove", e => {
      if (!drag) return;
      panel.style.left = Math.max(0, e.clientX - drag.dx) + "px";
      panel.style.top = Math.max(0, e.clientY - drag.dy) + "px";
      panel.style.right = "auto";
      panel.style.bottom = "auto";
    });
    window.addEventListener("mouseup", () => {
      if (drag) {
        const r = panel.getBoundingClientRect();
        S.panelPos = { left: Math.round(r.left), top: Math.round(r.top) };
        save();
      }
      drag = null;
    });
  })();

  // collapse / hide
  let collapsed = false;
  const bodyEl = $("#cpc-bodyEl"), tabsEl = $("#cpc-tabs");
  function setCollapsed(v) {
    collapsed = v;
    bodyEl.style.display = v ? "none" : "";
    tabsEl.style.display = v ? "none" : "";
    $("#cpc-min").textContent = v ? "+" : "–";
  }
  $("#cpc-min").onclick = () => { setCollapsed(!collapsed); touchIdle(); };
  $("#cpc-compact").onclick = () => {
    S.compact = !S.compact; save();
    panel.classList.toggle("cpc-compact", S.compact);
    touchIdle();
  };
  function flashPanel() {
    panel.classList.remove("cpc-flash");
    void panel.offsetWidth;
    panel.classList.add("cpc-flash");
    setTimeout(() => panel.classList.remove("cpc-flash"), 1600);
  }
  $("#cpc-close").onclick = () => { setPanelHidden(true); };

  // ---------------------------------------------------------------- page scope
  // chess.com is a single-page app: moving from the analysis board to a live
  // game does not reload the page, so the script has to switch itself off when
  // the URL leaves the pages it is meant for.
  const SCOPE_PATHS = [/^\/play\/computer/, /^\/analysis/, /^\/practice/];
  let scopeOff = false;
  function inScope() {
    if (IS_SITE) return true;
    const p = location.pathname || "";
    return SCOPE_PATHS.some(r => r.test(p));
  }
  function applyScope() {
    const ok = inScope();
    if (ok === !scopeOff) return;
    scopeOff = !ok;
    if (scopeOff) {
      try { stopAuto(); } catch (_) {}
      hint = null;
      renderOverlay();
      helpBox.style.display = "none";
      panel.style.display = "none";
      pill.style.display = "none";
    } else {
      lastSig = "";
      applyVisibility();
      schedule(200);
    }
  }
  window.addEventListener("popstate", applyScope);
  const ivScope = setInterval(applyScope, 900);

  function applyVisibility() {
    if (S.fullHidden) { panel.style.display = "none"; pill.style.display = "none"; }
    else if (S.panelHidden) { panel.style.display = "none"; pill.style.display = "flex"; }
    else { panel.style.display = ""; pill.style.display = "none"; }
  }
  function setPanelHidden(v) {
    S.panelHidden = v;
    if (!v) S.fullHidden = false;
    save();
    applyVisibility();
  }
  // full hide: nothing at all stays on screen. The way back is the bound
  // "Show / hide panel" key or a click on the extension icon.
  function setFullHidden(v) {
    S.fullHidden = v;
    save();
    applyVisibility();
  }
  pill.onclick = () => { setPanelHidden(false); setCollapsed(false); touchIdle(); };

  function setEngineOn(v) {
    S.engineOn = v;
    save();
    const cb = $("#cpc-engineon");
    if (cb) cb.checked = v;
    if (!v) {
      try { stopAuto(); } catch (_) {}
      hint = null;
      renderOverlay();
      moveEl.textContent = "";
      setWhy("");
      setDot("#888");
      statusEl.textContent = "Engine is off. Shortcuts still work.";
    } else {
      statusEl.textContent = "Engine on.";
      lastSig = "";
      connect().then(ok => {
        setDot(ok ? "#e6b800" : "#e74c3c");
        schedule(0);
      });
    }
  }

  // idle auto-hide (so the panel does not sit over the board)
  let idleTimer = null, hovering = false;
  function touchIdle() {
    clearTimeout(idleTimer);
    if (!S.autoHide || S.panelHidden || S.fullHidden || hovering) return;
    idleTimer = setTimeout(() => { setCollapsed(true); }, 9000);
  }
  panel.addEventListener("mouseenter", () => { hovering = true; clearTimeout(idleTimer); });
  panel.addEventListener("mouseleave", () => { hovering = false; touchIdle(); });

  // ---------------------------------------------------------------- settings UI
  const THINKS = [[150, "Instant"], [400, "Fast"], [800, "Strong"], [2000, "Deep"], [5000, "Max"]];
  const DELAYS = [[120, "0.12s"], [400, "0.4s"], [600, "0.6s"], [1000, "1s"], [2000, "2s"], [3000, "3s"]];
  const thinkSel = $("#cpc-think"), delaySel = $("#cpc-delay");
  THINKS.forEach(([v, l]) => thinkSel.add(new Option(l, v)));
  DELAYS.forEach(([v, l]) => delaySel.add(new Option(l, v)));

  const ACTIONS = [
    ["toggleEngine", "Engine on / off"],
    ["playBest", "Play the best move"],
    ["toggleHint", "Show / hide hint"],
    ["toggleArrow", "Show / hide arrow"],
    ["toggleAuto", "Auto play on / off"],
    ["analyze", "Analyze now"],
    ["cycleThink", "Cycle think time"],
    ["togglePanel", "Show / hide panel"],
    ["settings", "Open settings"],
    ["help", "Shortcuts list"],
    ["toggleMine", "My turn only on / off"],
    ["toggleEval", "Eval + depth on / off"],
    ["togglePv", "Best line on / off"],
    ["toggleCoach", "Coach grading on / off"],
    ["toggleBlunder", "Blunder warning on / off"],
    ["toggleIdle", "Hide panel when idle on / off"],
    ["toggleBeep", "Turn beep on / off"],
    ["toggleOpening", "Opening name on / off"]
  ];

  const TOGGLES = {
    toggleMine: ["mineOnly", "#cpc-mine"],
    toggleEval: ["showEval", "#cpc-eval"],
    togglePv: ["showPv", "#cpc-pv"],
    toggleCoach: ["coach", "#cpc-coach"],
    toggleBlunder: ["blunder", "#cpc-blunder"],
    toggleIdle: ["autoHide", "#cpc-autohide"],
    toggleBeep: ["beep", "#cpc-beep"],
    toggleOpening: ["opening", "#cpc-opening"]
  };

  function syncUI() {
    $("#cpc-engineon").checked = S.engineOn !== false;
    $("#cpc-hint").checked = S.hint;
    $("#cpc-arrow").checked = S.arrow;
    $("#cpc-mine").checked = S.mineOnly;
    $("#cpc-eval").checked = S.showEval;
    $("#cpc-pv").checked = S.showPv;
    $("#cpc-coach").checked = S.coach;
    $("#cpc-blunder").checked = S.blunder;
    $("#cpc-autohide").checked = S.autoHide;
    const beepEl = $("#cpc-beep");
    if (beepEl) beepEl.checked = !!S.beep;
    const openEl = $("#cpc-opening");
    if (openEl) openEl.checked = !!S.opening;
    if (!THINKS.some(([v]) => String(v) === String(S.think))) S.think = THINKS[1][0];
    thinkSel.value = String(S.think);
    delaySel.value = String(S.delay);
    $("#cpc-turn").value = S.turn;
    const auto = $("#cpc-auto");
    auto.checked = !!S.autoplay;
    auto.disabled = !IS_COMPUTER;
    auto.parentElement.title = IS_COMPUTER ? "" : "Auto play is available on play vs computer only";
    delaySel.disabled = !IS_COMPUTER;
    renderEngines();
    renderKeys();
    renderHelpTab();
  }

  const bind = (sel, key, ev) => {
    const el = $(sel);
    el.addEventListener(ev || "change", () => {
      S[key] = el.type === "checkbox" ? el.checked : el.value;
      if (key === "think" || key === "delay") S[key] = +S[key];
      save(); touchIdle();
      if (["hint", "arrow", "mineOnly", "turn"].includes(key)) { lastSig = ""; renderOverlay(); schedule(0); }
      if (key === "autoplay") { lastPlayed = ""; lastSig = ""; schedule(0); }
      if (key === "autoHide") touchIdle();
    });
  };
  bind("#cpc-hint", "hint");
  bind("#cpc-arrow", "arrow");
  bind("#cpc-mine", "mineOnly");
  bind("#cpc-eval", "showEval");
  bind("#cpc-pv", "showPv");
  bind("#cpc-coach", "coach");
  bind("#cpc-blunder", "blunder");
  bind("#cpc-autohide", "autoHide");
  bind("#cpc-think", "think");
  bind("#cpc-delay", "delay");
  bind("#cpc-turn", "turn");
  bind("#cpc-auto", "autoplay");
  bind("#cpc-beep", "beep");
  bind("#cpc-opening", "opening");
  $("#cpc-engineon").addEventListener("change", () => setEngineOn($("#cpc-engineon").checked));
  $("#cpc-auto").addEventListener("change", () => {
    if (S.autoplay && !S.engineOn) {
      S.autoplay = false;
      $("#cpc-auto").checked = false;
      save();
      statusEl.textContent = "Turn the engine on first.";
    }
  });
  const openChk = $("#cpc-opening");
  if (openChk) openChk.addEventListener("change", () => renderOpening());

  $("#cpc-analyze").onclick = () => { lastSig = ""; analyzeNow(true); touchIdle(); };
  $("#cpc-playbest").onclick = () => runAction("playBest");
  $("#cpc-copyfen").onclick = async () => {
    const b = getBoard(); if (!b) return;
    const g = readPieces(b); updateRights(g);
    const cf = buildFen(b, g);
    if (cf.bad || cf.mismatch) { statusEl.textContent = "Board is still moving, press Copy FEN again."; return; }
    const fen = cf.fen;
    try { await navigator.clipboard.writeText(fen); statusEl.textContent = "FEN copied: " + fen; }
    catch (_) { statusEl.textContent = fen; }
  };

  $("#cpc-copypgn").onclick = async () => {
    const pgn = buildPgn();
    if (!pgn) { statusEl.textContent = "No moves to copy yet."; return; }
    try { await navigator.clipboard.writeText(pgn); const _n = sanList().length;
    statusEl.textContent = "PGN copied (" + _n + (_n === 1 ? " move" : " moves") + ")."; }
    catch (_) { statusEl.textContent = pgn.slice(0, 120); }
  };

  function renderEngines() {
    const wrap = $("#cpc-engines");
    if (!wrap) return;
    wrap.innerHTML = S.order.map((id, i) => `
      <div class="eng" data-id="${id}">
        <div class="top">
          <input type="checkbox" data-eng="${id}" ${S.engines[id] ? "checked" : ""}>
          <span class="nm">${i + 1}. ${ENGINE_NAMES[id] || id}</span>
          <span class="ar"><a data-up="${id}">▲</a><a data-down="${id}">▼</a></span>
        </div>
        <div class="sub" data-st="${id}">${engineStatusText(id)}</div>
      </div>`).join("");
    wrap.querySelectorAll("input[data-eng]").forEach(cb => {
      cb.onchange = () => { S.engines[cb.dataset.eng] = cb.checked; save(); };
    });
    wrap.querySelectorAll("[data-up]").forEach(a => {
      a.onclick = () => moveEngine(a.dataset.up, -1);
    });
    wrap.querySelectorAll("[data-down]").forEach(a => {
      a.onclick = () => moveEngine(a.dataset.down, 1);
    });
  }

  function moveEngine(id, dir) {
    const i = S.order.indexOf(id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= S.order.length) return;
    const t = S.order[i]; S.order[i] = S.order[j]; S.order[j] = t;
    save(); renderEngines();
  }

  const engineState = { sf17: { ok: null, msg: "not used yet" }, sf10: { ok: null, msg: "not used yet" }, mini: { ok: true, msg: "always available" } };
  function engineStatusText(id) {
    const st = engineState[id];
    if (!st) return "";
    if (st.ok === true) return '<span class="ok">● ready</span> — ' + st.msg;
    if (st.ok === false) return '<span class="bad">● failed</span> — ' + st.msg;
    return '<span>○ ' + st.msg + '</span>';
  }
  function markEngine(id, ok, msg) {
    engineState[id] = { ok, msg };
    const el = panel.querySelector('[data-st="' + id + '"]');
    if (el) el.innerHTML = engineStatusText(id);
  }

  // keys tab
  let capturing = null;
  function renderKeys() {
    const wrap = $("#cpc-keys");
    if (!wrap) return;
    wrap.innerHTML = ACTIONS.map(([id, label]) => `
      <div class="krow"><span>${label}</span><kbd data-k="${id}">${capturing === id ? "press…" : (S.keys[id] || "—")}</kbd>
      <button data-set="${id}" style="padding:1px 6px">set</button></div>`).join("");
    wrap.querySelectorAll("[data-set]").forEach(b => {
      b.onclick = () => { capturing = b.dataset.set; renderKeys(); };
    });
  }

  function renderHelpTab() {
    const el = $("#cpc-helptab");
    if (!el) return;
    el.innerHTML = `
      <div class="cpc-note">Works on practice vs computer, analysis, review and practice pages only.</div>
      <ul>
        <li><b>Hints</b>: green square = piece to move, red = destination, arrow optional.</li>
        <li><b>Promotion</b>: the best piece is outlined in green and named in the panel.</li>
        <li><b>Keys</b>: nothing is bound at first, bind your own in the Keys tab so nothing surprises you mid-game.</li>
        <li><b>Engine on / off</b>: off pauses every hint and auto play; your keys still work.</li>
        <li><b>Hide</b>: × shrinks the panel to a pill. Your "Show / hide panel" key or a click on the extension icon hides it completely.</li>
        <li><b>Play best</b> plays the best move for you, including picking the promotion piece.</li>
        <li><b>Auto play</b> (practice only) plays every move of yours after the delay.</li>
        <li><b>Coach</b> grades your move against the engine's suggestion and warns when it loses material.</li>
        <li><b>Opening book</b>: the first few moves come back instantly, without searching.</li>
        <li><b>Opening name</b> appears under the move line as the game goes on.</li>
        <li><b>Beep</b> when it becomes your turn (works on play-vs-computer).</li>
        <li><b>Copy PGN</b> puts the whole game on the clipboard.</li>
        <li><b>Engines</b> are tried in your order; a failing engine hands over to the next.</li>
        <li>Everything runs inside the extension. No account, no key, no network.</li>
      </ul>
      <h3 style="margin-top:10px">Shortcuts</h3>
      <table>${ACTIONS.map(([id, label]) => `<tr><td><kbd>${S.keys[id] || "—"}</kbd></td><td>${label}</td></tr>`).join("")}</table>
      <div class="st" id="cpc-diag" style="white-space:pre-wrap;margin-top:8px"></div>
      <div class="row" style="margin-top:8px"><button id="cpc-diagcopy">Copy diagnostics</button><button id="cpc-helpclose">Close</button></div>`;
    const c = el.querySelector("#cpc-helpclose");
    if (c) c.onclick = () => showHelp(false);
    const diag = el.querySelector("#cpc-diag");
    if (diag) diag.textContent = diagnosticsText();
    const cp = el.querySelector("#cpc-diagcopy");
    if (cp) cp.onclick = () => {
      const txt = diagnosticsText();
      try { navigator.clipboard.writeText(txt); } catch (_) {}
      diag.textContent = txt + "\n\n(copied)";
    };
  }

  function diagnosticsText() {
    const b = getBoard();
    const g = b ? readPieces(b) : [];
    const engines = (S.order || []).map((id, i) => (i + 1) + ". " + (ENGINE_NAMES[id] || id) + " — " + (engineState[id] ? (engineState[id].ok === true ? "ready: " : engineState[id].ok === false ? "failed: " : "") + engineState[id].msg : "?")).join("\n");
    return [
      "Chess Coach " + VERSION + "  " + location.pathname,
      "board: " + (b ? b.tagName.toLowerCase() + (b.classList.contains("flipped") ? " (flipped)" : "") : "not found"),
      "pieces read: " + (g.length ? countPieces(g) : 0),
      "side to move: " + (b ? sideToMove(b, g) : "-"),
      "fen: " + (b && g.length ? buildFen(b, g).fen : "-"),
      "hint: " + (hint ? hint.from + "->" + hint.to + (hint.promo ? "=" + hint.promo : "") + (hint.provisional ? " (quick)" : "") : "none"),
      "engines:\n" + engines
    ].join("\n");
  }

  function showHelp(v) {
    helpBox.style.display = v ? "block" : "none";
    if (v) {
      helpBox.innerHTML = `<h3>♟ Chess Coach ${VERSION} — shortcuts</h3>
        <table>${ACTIONS.map(([id, label]) => `<tr><td><kbd>${S.keys[id] || "—"}</kbd></td><td>${label}</td></tr>`).join("")}</table>
        <p style="color:#9c988f;font-size:11.5px;margin:10px 0 0">Esc closes this. Bind keys in the Keys tab.</p>`;
    }
  }
  helpBox.addEventListener("click", () => showHelp(false));

  $("#cpc-resetkeys").onclick = () => { S.keys = clone(DEF.keys); save(); renderKeys(); renderHelpTab(); };
  $("#cpc-testeng").onclick = async () => {
    statusEl.textContent = "testing engines…";
    const fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    for (const id of ["sf17", "sf10", "mini"]) {
      const t0 = performance.now();
      try {
        const r = await runEngineOnce(id, fen, 400);
        markEngine(id, !!r, r ? (r.move + " · " + Math.round(performance.now() - t0) + "ms") : "no move");
      } catch (e) { markEngine(id, false, String(e && e.message || e)); }
    }
    statusEl.textContent = "engine test done";
  };

  // ---------------------------------------------------------------- openings + pgn
  function sanList() {
    const sels = [
      ".white-move .node-highlight-content, .black-move .node-highlight-content",
      ".node-highlight-content",
      ".main-line-ply .node-highlight-content",
      ".move .node-highlight-content",
      "[data-ply] .node-highlight-content"
    ];
    for (const sel of sels) {
      const nodes = [...document.querySelectorAll(sel)];
      const sans = nodes.map(n => (n.textContent || "").replace(/[+#?!]+$/, "").trim()).filter(t => t && t.length <= 6);
      if (sans.length) return sans;
    }
    return [];
  }

  const OPENING_TABLE = ("e4|King's Pawn\n" +
    "e4 e5|Open Game\n" +
    "e4 e5 Nf3|King's Knight Opening\n" +
    "e4 e5 Nf3 Nc6 Bb5|Ruy Lopez\n" +
    "e4 e5 Nf3 Nc6 Bc4|Italian Game\n" +
    "e4 e5 Nf3 Nc6 d4|Scotch Game\n" +
    "e4 e5 Nf3 Nf6|Petrov Defense\n" +
    "e4 e5 Nc3|Vienna Game\n" +
    "e4 e5 f4|King's Gambit\n" +
    "e4 e5 Bc4|Bishop's Opening\n" +
    "e4 c5|Sicilian Defense\n" +
    "e4 c5 Nf3 d6 d4 cxd4 Nxd4|Sicilian, Open\n" +
    "e4 c5 Nf3 Nc6|Sicilian, Old Sicilian\n" +
    "e4 e6|French Defense\n" +
    "e4 c6|Caro-Kann Defense\n" +
    "e4 d5|Scandinavian Defense\n" +
    "e4 Nf6|Alekhine Defense\n" +
    "e4 d6|Pirc Defense\n" +
    "e4 g6|Modern Defense\n" +
    "d4|Queen's Pawn\n" +
    "d4 d5 c4|Queen's Gambit\n" +
    "d4 d5 c4 e6|Queen's Gambit Declined\n" +
    "d4 d5 c4 dxc4|Queen's Gambit Accepted\n" +
    "d4 d5 c4 c6|Slav Defense\n" +
    "d4 d5 Nf3 Nf6 Bf4|London System\n" +
    "d4 Nf6 c4 g6|King's Indian Defense\n" +
    "d4 Nf6 c4 e6 Nc3 Bb4|Nimzo-Indian Defense\n" +
    "d4 Nf6 c4 e6|Queen's Indian Defense\n" +
    "d4 Nf6 c4 c5|Benoni Defense\n" +
    "d4 Nf6 Bf4|London System\n" +
    "d4 f5|Dutch Defense\n" +
    "c4|English Opening\n" +
    "Nf3|Reti Opening\n" +
    "g3|King's Fianchetto\n" +
    "b3|Nimzo-Larsen Attack\n" +
    "f4|Bird's Opening\n").split("\n").map(l => { const i = l.indexOf("|"); return [l.slice(0, i).split(" "), l.slice(i + 1)]; });

  function openingName() {
    const sans = sanList();
    let best = "", bestLen = 0;
    for (const [seq, name] of OPENING_TABLE) {
      if (seq.length > sans.length || seq.length <= bestLen) continue;
      let ok = true;
      for (let i = 0; i < seq.length; i++) if (sans[i] !== seq[i]) { ok = false; break; }
      if (ok) { best = name; bestLen = seq.length; }
    }
    return best;
  }

  function renderOpening() {
    const el = $("#cpc-open");
    if (!el) return;
    if (!S.opening) { el.textContent = ""; return; }
    const name = openingName();
    el.textContent = name ? "Opening: " + name : "";
  }

  function buildPgn() {
    const sans = sanList();
    if (!sans.length) return "";
    let out = "";
    for (let i = 0; i < sans.length; i += 2) out += (i / 2 + 1) + ". " + sans[i] + (sans[i + 1] ? " " + sans[i + 1] : "") + " ";
    return out.trim();
  }

  const PC_LONG = { K: "king", Q: "queen", R: "rook", B: "bishop", N: "knight", P: "pawn" };

  function explainMove(mv, grid, turn) {
    const from = mv.from, to = mv.to;
    const row = grid[+from[1] - 1];
    const p = row ? row[from.charCodeAt(0) - 97] : "";
    if (!p) return "";
    const up = p.toUpperCase();
    const trow = grid[+to[1] - 1];
    const target = trow ? trow[to.charCodeAt(0) - 97] : "";
    const bits = [];
    if (up === "K" && Math.abs(to.charCodeAt(0) - from.charCodeAt(0)) === 2) bits.push("castles to safety");
    if (target) bits.push("wins the " + PC_LONG[target.toUpperCase()]);
    if (mv.promo) bits.push("promotes to a " + PC_LONG[(mv.promo || "").toUpperCase()]);
    const home = turn === "w" ? "1" : "8";
    if ((up === "N" || up === "B") && from[1] === home && !target) bits.push("develops the " + PC_LONG[up]);
    if (!target && (to === "d4" || to === "d5" || to === "e4" || to === "e5")) bits.push("takes the centre");
    if (up === "R" && (to === "d1" || to === "d8" || to === "e1" || to === "e8") && !target) bits.push("takes the open file");
    if (!bits.length) {
      if (up === "Q") bits.push("brings the queen into play");
      else if (up === "K") bits.push("improves the king");
      else if (up === "P") bits.push("claims space");
      else bits.push("improves the " + PC_LONG[up]);
    }
    return bits.slice(0, 2).join(", ");
  }

  function setWhy(txt) {
    const el = $("#cpc-why");
    if (el) el.textContent = txt || "";
  }

  function setEvalBar(score, turn) {
    const bar = $("#cpc-evb");
    const fill = bar && bar.firstElementChild;
    if (!fill) return;
    let pct = 50;
    if (score && score.kind === "mate") pct = score.v > 0 ? 100 : 0;
    else if (score && typeof score.v === "number") {
      let v = score.v / 100;
      if (turn === "b") v = -v;
      pct = 50 + Math.max(-45, Math.min(45, v * 9));
    }
    if (pct >= 50) { fill.style.marginLeft = "0"; fill.style.width = pct.toFixed(1) + "%"; fill.style.background = "#e9e7e3"; }
    else { fill.style.marginLeft = pct.toFixed(1) + "%"; fill.style.width = (100 - pct).toFixed(1) + "%"; fill.style.background = "#4a4a4a"; }
  }

  // ---------------------------------------------------------------- opening book
  // A handful of sound first moves so the very first hint needs no search at all.
  const BOOK = {
    "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w": "e2e4",
    "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b": "e7e5",
    "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w": "g1f3",
    "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b": "b8c6",
    "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b": "d7d5",
    "rnbqkbnr/ppp1pppp/8/3p4/3P4/8/PPP1PPPP/RNBQKBNR w": "c2c4",
    "rnbqkbnr/pppppppp/8/8/2P5/8/PP1PPPPP/RNBQKBNR b": "e7e5",
    "rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b": "d7d5"
  };
  const bookMove = fen => BOOK[fen.split(" ").slice(0, 2).join(" ")] || null;

  // ---------------------------------------------------------------- engine bridge
  let port = null, jobSeq = 0, portReady = false;

  function connect() {
    if (port) return Promise.resolve(true);
    return new Promise(resolve => {
      try {
        chrome.runtime.sendMessage({ type: "ensure-engine" }, r => {
          if (!r || !r.ok) { setDot("#e74c3c"); resolve(false); return; }
          try {
            port = chrome.runtime.connect({ name: "engine" });
            port.onMessage.addListener(() => {});
            port.onDisconnect.addListener(() => { port = null; portReady = false; setDot("#e74c3c"); });
            resolve(true);
          } catch (e) { resolve(false); }
        });
      } catch (e) { resolve(false); }
    });
  }

  function runEngineOnce(id, fen, movetime, onPartial) {
    return new Promise((resolve, reject) => {
      if (!port) { reject(new Error("engine offline")); return; }
      const jobId = ++jobSeq;
      let done = false;
      const timer = setTimeout(() => { if (!done) { done = true; cleanup(); reject(new Error("timeout")); } }, movetime + 9000);
      const onMsg = m => {
        if (!m || m.id !== jobId) return;
        if (m.type === "partial") { if (onPartial) { try { onPartial(m); } catch (_) {} } return; }
        if (m.type === "final") { done = true; cleanup(); resolve(m); }
        else if (m.type === "error") { done = true; cleanup(); reject(new Error(m.error || "engine error")); }
      };
      function cleanup() { clearTimeout(timer); try { port.onMessage.removeListener(onMsg); } catch (_) {} }
      port.onMessage.addListener(onMsg);
      port.postMessage({ type: "analyze", engine: id, id: jobId, fen, movetime });
    });
  }

  async function engineChain(fen, opts) {
    const order = (S.order || []).filter(id => S.engines[id]);
    for (const id of order) {
      const t0 = performance.now();
      try {
        let r = null;
        if (id === "mini") {
          r = await new Promise(res => setTimeout(() => {
            try { res(window.__cpcBuiltin ? window.__cpcBuiltin.bestMove(fen, { timeMs: Math.max(150, Math.min(700, S.think / 2)) }) : null); }
            catch (e) { res(null); }
          }, 0));
        } else {
          r = await runEngineOnce(id, fen, (opts && opts.movetime) || S.think, opts && opts.onPartial);
        }
        if (r && !r.move && r.uci) r.move = r.uci;   // the built-in search names its move "uci"
        if (r && r.move) {
          markEngine(id, true, "last answer " + Math.round(performance.now() - t0) + "ms");
          return { move: r.move, engine: id, depth: r.depth || 0, score: r.score || null, pv: r.pv || "", ms: r.ms || Math.round(performance.now() - t0) };
        }
        markEngine(id, false, "no move");
      } catch (e) {
        markEngine(id, false, String(e && e.message || e));
      }
    }
    return null;
  }

  // ---------------------------------------------------------------- analysis
  let lastSig = "", lastPlayed = "", timer = null, analysing = false;
  let lastSuggested = null;   // {key, uci, fen}
  let provisionalTimer = null;

  const PIECE_NAME = { q: "Queen", r: "Rook", b: "Bishop", n: "Knight" };
  function fmtScore(s) {
    if (!s) return "";
    if (s.kind === "mate") return "#" + s.v;
    return (s.v >= 0 ? "+" : "") + (s.v / 100).toFixed(2);
  }
  const parseUci = u => (/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(u || "") ? { from: u.slice(0, 2), to: u.slice(2, 4), promo: u[4] || "", uci: u } : null);

  function setHint(mv, color, provisional) {
    hint = { from: mv.from, to: mv.to, promo: mv.promo, color, provisional: !!provisional };
    renderOverlay();
  }

  function describeMove(mv, engine, info) {
    const bits = [];
    bits.push(engine);
    if (info && info.depth) bits.push("d" + info.depth);
    if (info && info.ms != null) bits.push(Math.round(info.ms) + "ms");
    if (S.showEval && info && info.score) bits.push(fmtScore(info.score));
    let line = mv.from + " → " + mv.to;
    if (mv.promo) line += " = " + PIECE_NAME[mv.promo];
    return { line, meta: bits.join(" · ") };
  }

  let lastTurnSeen = "", audioCtx = null;
  function beep() {
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const t = audioCtx.currentTime;
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = "sine"; o.frequency.value = 880;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.11, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
      o.connect(g); g.connect(audioCtx.destination);
      o.start(t); o.stop(t + 0.22);
    } catch (_) {}
  }

  function gameOverShown() {
    return !!(document.querySelector(".game-over-modal, .game-over-modal-content, .modal-game-over, [data-cy='game-over-modal'], .board-modal-container.game-over"));
  }

  function applyGameOver() {
    if (hint) { hint = null; renderOverlay(); }
    if (moveEl.textContent) moveEl.textContent = "";
    if (statusEl.textContent !== "Game over.") statusEl.textContent = "Game over.";
    setWhy("");
    stopAuto();
  }

  function checkGameOver() {
    if (gameOverShown()) { applyGameOver(); return true; }
    return false;
  }

  function stopAuto() {
    if (!S.autoplay) return;
    S.autoplay = false;
    const cb = $("#cpc-auto");
    if (cb) cb.checked = false;
    save();
  }

  let readRetries = 0;
  async function analyzeNow(manual) {
    if (!inScope()) return;
    if (!S.engineOn) {
      if (manual) statusEl.textContent = "Engine is off. Turn it on in the Play tab.";
      return;
    }
    const board = getBoard();
    if (!board) { statusEl.textContent = "No chess board found on this page."; return; }
    const grid = readPieces(board);
    if (countPieces(grid) < 2) return;
    updateRights(grid);
    const cur = buildFen(board, grid);
    const { fen, turn } = cur;
    if (gameOverShown()) { applyGameOver(); return; }
    if (cur.bad || (cur.mismatch && readRetries < 6)) {
      // the screen and the page's own board disagree (piece still sliding) or the read is not a legal position
      readRetries++;
      if (readRetries < 12) { statusEl.textContent = "Reading the board…"; lastSig = ""; setTimeout(() => schedule(0), 250); return; }
      hint = null; renderOverlay(); moveEl.textContent = "";
      statusEl.textContent = "Could not read a legal position, so no hint (" + (cur.why || "mismatch") + ").";
      setDot("#e74c3c");
      return;
    }
    readRetries = 0;
    const mine = mySide(board);
    renderOpening();
    if (turn !== lastTurnSeen) {
      if (S.beep && lastTurnSeen && turn === mine) beep();
      lastTurnSeen = turn;
    }
    if (!manual && S.mineOnly && S.turn === "auto" && turn !== mine) {
      hint = null; renderOverlay(); moveEl.textContent = ""; setWhy("");
      return;
    }
    if (!(await connect())) { statusEl.textContent = "Engine did not start. Reload the extension."; setDot("#e74c3c"); return; }

    const keyAtStart = positionKey();
    analysing = true;
    statusEl.textContent = "thinking…";
    setDot("#e6b800");

    const bm = bookMove(fen);
    if (bm) {
      const bmv = parseUci(bm);
      if (bmv) {
        setHint(bmv, turn, false);
        moveEl.textContent = bmv.from + " → " + bmv.to + (bmv.promo ? " = " + PIECE_NAME[bmv.promo] : "");
        statusEl.textContent = "opening book";
        setWhy(explainMove(bmv, grid, turn));
        setEvalBar(null, turn);
        setDot("#2ecc71");
        lastSuggested = { key: keyAtStart, uci: bmv.uci, fen, score: null, ply: plyCount() };
        if (S.autoplay && IS_COMPUTER && turn === mine) maybeAutoplay(keyAtStart, bmv, turn);
        analysing = false;
        return;
      }
    }

    // provisional answer so a hint is on screen almost instantly
    clearTimeout(provisionalTimer);
    provisionalTimer = setTimeout(() => {
      if (!analysing || keyAtStart !== positionKey()) return;
      try {
        const quick = window.__cpcBuiltin && window.__cpcBuiltin.bestMove(fen, { timeMs: 120, depth: 3 });
        const qm = quick && parseUci(quick.uci);
        if (qm && !hint) {
          setHint(qm, turn, true);
          moveEl.textContent = qm.from + " → " + qm.to + (qm.promo ? " = " + PIECE_NAME[qm.promo] : "");
          setWhy(explainMove(qm, grid, turn));
          statusEl.textContent = "quick answer · refining…";
        }
      } catch (_) {}
    }, 220);

    const res = await engineChain(fen, {
      onPartial: m => {
        if (keyAtStart !== positionKey()) return;
        const pm = parseUci(m.move);
        if (!pm) return;
        if (!hint || hint.from !== pm.from || hint.to !== pm.to || hint.promo !== pm.promo) {
          setHint(pm, turn, true);
          moveEl.textContent = pm.from + " → " + pm.to + (pm.promo ? " = " + PIECE_NAME[pm.promo] : "");
          setWhy(explainMove(pm, grid, turn));
          statusEl.textContent = "d" + (m.depth || 0) + " · refining…";
        }
      }
    });
    analysing = false;
    clearTimeout(provisionalTimer);
    if (keyAtStart !== positionKey()) return;   // board moved on, this answer is stale

    if (!res) {
      let none = false;
      try { none = !window.__cpcBuiltin || !window.__cpcBuiltin.bestMove(fen, { timeMs: 80, depth: 2 }); } catch (_) {}
      if (none) { hint = null; renderOverlay(); moveEl.textContent = ""; statusEl.textContent = "No legal moves: game over (mate or stalemate)."; setWhy(""); stopAuto(); setDot("#2ecc71"); return; }
      statusEl.textContent = "No engine could answer. Check the Engines tab."; setDot("#e74c3c"); return;
    }
    const mv = parseUci(res.move);
    if (!mv) { statusEl.textContent = "Engine returned an unreadable move: " + res.move; setDot("#e74c3c"); return; }
    if (window.__cpcPos && !window.__cpcPos.legalUci(fen, res.move)) {
      statusEl.textContent = "Engine move was not legal on the position read, retrying…";
      lastSig = ""; setTimeout(() => schedule(350), 60);
      return;
    }

    const piece = grid[+mv.from[1] - 1] && grid[+mv.from[1] - 1][mv.from.charCodeAt(0) - 97];
    const own = piece && (turn === "w" ? piece === piece.toUpperCase() : piece === piece.toLowerCase());
    if (!own) {
      statusEl.textContent = "Board read looked off, retrying…";
      lastSig = "";
      setTimeout(() => schedule(350), 60);
      return;
    }

    setHint(mv, turn, false);
    const d = describeMove(mv, ENGINE_NAMES[res.engine] || res.engine, res);
    moveEl.textContent = d.line;
    setWhy(explainMove(mv, grid, turn));
    setEvalBar(res.score || null, turn);
    let status = d.meta;
    if (S.showPv && res.pv) status += " · " + res.pv.split(/\s+/).slice(0, 5).join(" ");
    statusEl.textContent = status;
    setDot("#2ecc71");
    lastSuggested = { key: keyAtStart, uci: mv.uci, fen, score: res.score || null, ply: plyCount() };

    if (res.engine !== "sf17" && res.engine !== "sf10") markEngine("mini", true, "answered " + Math.round(res.ms || 0) + "ms");
    if (S.autoplay && IS_COMPUTER && turn === mine) maybeAutoplay(keyAtStart, mv, turn);
  }

  function schedule(delay) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!S.engineOn || dead) return;
      const b = getBoard();
      if (!b) return;
      if (promoWindow()) { schedule(300); return; }   // wait for the chooser to close
      const g = readPieces(b);
      if (countPieces(g) < 2) return;
      const s = placement(g) + "|" + sideToMove(b, g) + "|" + plyCount();
      if (s === lastSig) return;
      lastSig = s;
      if (S.hint || S.autoplay) analyzeNow(false);
    }, delay);
  }

  // ---------------------------------------------------------------- coach
  function gridFromFen(fen) {
    const rows = (fen || "").split(" ")[0].split("/");
    const grid = [];
    for (let r = 0; r < 8; r++) grid.push(new Array(8).fill(""));
    if (rows.length !== 8) return grid;
    for (let i = 0; i < 8; i++) {
      const rank = 7 - i;
      let f = 0;
      for (const ch of rows[i]) {
        if (ch >= "1" && ch <= "8") f += +ch;
        else if (f < 8) { grid[rank][f] = ch === ch.toUpperCase() ? ch : ch.toLowerCase(); f++; }
      }
    }
    return grid;
  }

  async function gradeBlunder(newFen, before, key) {
    if (!S.blunder || !before || before.kind !== "cp") return;
    try {
      const res = await engineChain(newFen, { movetime: Math.min(450, S.think) });
      if (!res || !res.score || res.score.kind !== "cp") return;
      if (key && key !== positionKey()) return;
      const after = -res.score.v;                 // engine's score for him, negated
      const delta = before.v - after;
      if (delta >= 120) {
        const lost = (delta / 100).toFixed(1);
        let extra = "";
        try {
          const reply = parseUci(res.move);
          const g2 = gridFromFen(newFen);
          if (reply) {
            const row = g2[+reply.to[1] - 1];
            const victim = row ? row[reply.to.charCodeAt(0) - 97] : "";
            const mineColor = (S.turn === "b" ? "b" : S.turn === "w" ? "w" : "");
            const victimColor = victim ? (victim === victim.toUpperCase() ? "w" : "b") : "";
            if (victim && (!mineColor || victimColor === mineColor)) {
              extra = " - your " + PC_LONG[victim.toUpperCase()] + " on " + reply.to + " is hanging";
            }
          }
        } catch (_) {}
        moveEl.textContent = (moveEl.textContent || "") + "  ⚠ blunder (" + lost + " down)" + extra;
        flashPanel();
      }
    } catch (_) {}
  }

  function gradeMove() {
    if (!S.engineOn || !S.coach || !lastSuggested) return;
    if (typeof lastSuggested.ply === "number" && plyCount() !== lastSuggested.ply + 1) return;
    const board = getBoard();
    if (!board) return;
    const hl = highlights(board);
    if (hl.length !== 2) return;
    const [a, b] = hl;
    const played = sqName(a[0], a[1]) + sqName(b[0], b[1]);
    const best = lastSuggested.uci;
    if (!best) return;
    if (played === best.slice(0, 4)) {
      moveEl.textContent = "✓ your move was the engine's choice";
    } else {
      const bm = parseUci(best);
      const ev = lastSuggested.score ? " (" + fmtScore(lastSuggested.score) + ")" : "";
      moveEl.textContent = "↺ engine preferred " + (bm ? bm.from + "→" + bm.to : best) + ev;
    }
  }

  // ---------------------------------------------------------------- auto play
  const sleep2 = ms => new Promise(r => setTimeout(r, ms));
  let playing = false;

  function fire(el, type, x, y, pointer) {
    const o = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0, buttons: type.endsWith("down") ? 1 : 0, view: window };
    if (pointer) el.dispatchEvent(new PointerEvent(type, Object.assign({ pointerId: 1, pointerType: "mouse", isPrimary: true }, o)));
    else el.dispatchEvent(new MouseEvent(type, o));
  }
  function clickAt(x, y) {
    const el = document.elementFromPoint(x, y);
    if (!el) return false;
    fire(el, "pointerdown", x, y, true);
    fire(el, "mousedown", x, y);
    fire(el, "pointerup", x, y, true);
    fire(el, "mouseup", x, y);
    fire(el, "click", x, y);
    return true;
  }
  function dragAt(from, to) {
    const el = document.elementFromPoint(from[0], from[1]);
    if (!el) return false;
    fire(el, "pointerdown", from[0], from[1], true);
    fire(el, "mousedown", from[0], from[1]);
    const steps = 6;
    for (let i = 1; i <= steps; i++) {
      const x = from[0] + ((to[0] - from[0]) * i) / steps;
      const y = from[1] + ((to[1] - from[1]) * i) / steps;
      const over = document.elementFromPoint(x, y) || el;
      fire(over, "pointermove", x, y, true);
      fire(over, "mousemove", x, y);
    }
    const end = document.elementFromPoint(to[0], to[1]) || el;
    fire(end, "pointerup", to[0], to[1], true);
    fire(end, "mouseup", to[0], to[1]);
    return true;
  }
  function squareCenter(board, sq) {
    const r = board.getBoundingClientRect(), s = r.width / 8;
    let f = sq.charCodeAt(0) - 97, rk = +sq[1] - 1;
    if (board.classList.contains("flipped")) { f = 7 - f; rk = 7 - rk; }
    return [r.left + (f + 0.5) * s, r.top + (7 - rk + 0.5) * s];
  }
  async function pickPromotion(promo, color) {
    for (let i = 0; i < 16; i++) {
      const w = promoWindow();
      if (w) {
        decoratePromo();
        const el = promoPieceEl(w, color, promo);
        if (el) {
          await sleep2(90);
          const r = el.getBoundingClientRect();
          clickAt(r.left + r.width / 2, r.top + r.height / 2);
          return true;
        }
      }
      await sleep2(100);
    }
    return false;
  }
  async function waitChange(key, ms) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (positionKey() !== key) return true;
      await sleep2(70);
    }
    return false;
  }

  function gameOver() {
    return !!document.querySelector(".game-over-modal, .board-modal-container, .modal-game-over, .game-over-modal-content, .result-modal, .game-over-buttons, .board-modal");
  }

  async function playMove(mv, color) {
    const board = getBoard();
    if (!board) return false;
    const key = positionKey();
    const a = squareCenter(board, mv.from), b = squareCenter(board, mv.to);
    // the site sometimes swallows the first clicks (countdown, focus, animation),
    // so try click-click twice and then a drag before giving up
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt === 3) await sleep2(1800);   // a game that just started swallows clicks for a moment
      if (attempt < 2) {
        clickAt(a[0], a[1]);
        await sleep2(attempt === 0 ? 90 : 160);
        clickAt(b[0], b[1]);
      } else {
        dragAt(a, b);
      }
      if (mv.promo) await pickPromotion(mv.promo, color);
      if (await waitChange(key, 1500)) return true;
      await sleep2(250);
    }
    return false;
  }

  async function maybeAutoplay(keyAtStart, mv, turn) {
    if (playing || lastPlayed === keyAtStart) return;
    if (!S.autoplay || !IS_COMPUTER) return;
    const board = getBoard();
    if (!board || turn !== mySide(board)) return;
    if (gameOver()) return;
    playing = true;
    lastPlayed = keyAtStart;
    try {
      await sleep2(S.delay);
      if (!S.autoplay || positionKey() !== keyAtStart) return;
      const ok = await playMove(mv, turn);
      if (!ok) {
        statusEl.textContent = "Auto play could not move. Press N to try again.";
        lastPlayed = "";
      } else {
        statusEl.textContent = "auto played " + mv.from + "→" + mv.to;
      }
    } finally { playing = false; }
  }

  // ---------------------------------------------------------------- actions
  function bestMoveForNow() {
    if (hint && !hint.provisional) return hint;
    return null;
  }

  async function runAction(id) {
    if (id === "playBest") {
      if (!S.engineOn) { statusEl.textContent = "Engine is off. Turn it on in the Play tab."; return; }
      const board = getBoard();
      if (!board) return;
      let mv = bestMoveForNow();
      if (!mv) {
        // no hint on screen: compute one right now, then play it
        const grid = readPieces(board);
        updateRights(grid);
        const cur0 = buildFen(board, grid);
        const { fen, turn } = cur0;
        if (cur0.bad) { statusEl.textContent = "Could not read a legal position, so I did not move (" + (cur0.why || "?") + ")."; return; }
        if (!(await connect())) return;
        statusEl.textContent = "thinking before playing…";
        const key0 = positionKey();
        const res = await engineChain(fen, {
      onPartial: m => {
        if (key0 !== positionKey()) return;
        const pm = parseUci(m.move);
        if (!pm) return;
        if (!hint || hint.from !== pm.from || hint.to !== pm.to || hint.promo !== pm.promo) {
          setHint(pm, turn, true);
          moveEl.textContent = pm.from + " → " + pm.to + (pm.promo ? " = " + PIECE_NAME[pm.promo] : "");
          statusEl.textContent = "d" + (m.depth || 0) + " · refining…";
        }
      }
    });
        if (!res) { statusEl.textContent = "No engine could answer."; return; }
        mv = parseUci(res.move);
        if (!mv) return;
        if (window.__cpcPos && !window.__cpcPos.legalUci(fen, res.move)) { statusEl.textContent = "Engine move was not legal on the position read, so I did not move."; mv = null; return; }
        setHint(mv, turn, false);
      }
      const board2 = getBoard();
      const turn2 = (hint && hint.color) || mySide(board2);
      const ok = await playMove(mv, turn2);
      if (!ok) statusEl.textContent = "Could not play the move. Try clicking it yourself.";
      return;
    }
    if (id === "toggleEngine") { setEngineOn(!S.engineOn); return; }
    if (TOGGLES[id]) {
      const [key, sel] = TOGGLES[id];
      S[key] = !S[key];
      const el = $(sel);
      if (el) el.checked = S[key];
      save();
      if (key === "opening") renderOpening();
      renderOverlay();
      return;
    }
    if (id === "toggleHint") { S.hint = !S.hint; $("#cpc-hint").checked = S.hint; save(); renderOverlay(); return; }
    if (id === "toggleArrow") { S.arrow = !S.arrow; $("#cpc-arrow").checked = S.arrow; save(); renderOverlay(); return; }
    if (id === "toggleAuto") {
      if (!IS_COMPUTER) { statusEl.textContent = "Auto play is for practice vs computer only."; return; }
      if (!S.engineOn && !S.autoplay) { statusEl.textContent = "Turn the engine on first."; return; }
      S.autoplay = !S.autoplay; $("#cpc-auto").checked = S.autoplay; save();
      lastPlayed = ""; lastSig = ""; schedule(0);
      statusEl.textContent = S.autoplay ? "auto play on" : "auto play off";
      return;
    }
    if (id === "analyze") { lastSig = ""; analyzeNow(true); return; }
    if (id === "cycleThink") {
      const i = THINKS.findIndex(([v]) => v === S.think);
      S.think = THINKS[(i + 1) % THINKS.length][0];
      if (!THINKS.some(([v]) => String(v) === String(S.think))) S.think = THINKS[1][0];
    thinkSel.value = String(S.think); save();
      statusEl.textContent = "think: " + THINKS.find(([v]) => v === S.think)[1];
      return;
    }
    if (id === "togglePanel") {
      setFullHidden(!S.fullHidden);
      if (!S.fullHidden) { S.panelHidden = false; save(); applyVisibility(); setCollapsed(false); }
      return;
    }
    if (id === "settings") {
      setPanelHidden(false); setCollapsed(false);
      const a = panel.querySelector('#cpc-tabs a[data-tab="keys"]');
      if (a) a.click();
      return;
    }
    if (id === "help") { showHelp(helpBox.style.display !== "block"); return; }
  }

  // clicking the extension icon hides the panel completely or brings it back
  try {
    chrome.runtime.onMessage.addListener(m => {
      if (!m || m.type !== "cpc-toggle-panel") return;
      if (!amOwner() || dead) return;
      if (S.fullHidden) { S.panelHidden = false; save(); setFullHidden(false); setCollapsed(false); }
      else setFullHidden(true);
    });
  } catch (_) {}

  // ---------------------------------------------------------------- keyboard
  window.addEventListener("keydown", e => {
    if (!amOwner() || dead) return;
    if (capturing) {
      e.preventDefault(); e.stopPropagation();
      const k = e.key;
      if (k === "Escape") { capturing = null; renderKeys(); return; }
      if (k.length === 1) { S.keys[capturing] = k.toLowerCase(); save(); capturing = null; renderKeys(); renderHelpTab(); }
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (e.key === "Escape" && helpBox.style.display === "block") { showHelp(false); return; }
    for (const [action, binding] of Object.entries(S.keys)) {
      if (!binding) continue;
      if (String(binding).toLowerCase() === k) {
        e.preventDefault(); e.stopPropagation();
        runAction(action);
        return;
      }
    }
  }, true);

  // ---------------------------------------------------------------- watchers
  let rafPending = false, lastPos = "";
  const mo = new MutationObserver(() => {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      const b = getBoard();
      if (!b) return;
      const g = readPieces(b);
      updateRights(g);
      if (promoWindow()) { decoratePromo(); renderOverlay(); return; }
      const p = placement(g);
      if (p !== lastPos) {
        lastPos = p;
        lastSig = "";
        if (hint && hint.promo) {
          // the pawn has just landed on the last rank: keep the promotion hint
          // until the piece chooser opens (or 1.5s pass)
          const old = hint;
          setTimeout(() => {
            if (!promoWindow() && hint === old) { hint = null; renderOverlay(); }
          }, 1500);
        } else {
          hint = null;
          renderOverlay();
        }
        const plyNow = plyCount();
        const isHisMove = !!(lastSuggested && typeof lastSuggested.ply === "number" && plyNow === lastSuggested.ply + 1);
        if (isHisMove) {
          gradeMove();
          if (S.coach && S.blunder && lastSuggested.score) {
            const g2 = readPieces(b);
            const cf2 = buildFen(b, g2);
            const f2 = cf2.fen;
            const before = lastSuggested.score;
            const keyNow = positionKey();
            lastSuggested = null;
            if (!cf2.bad && !cf2.mismatch) gradeBlunder(f2, before, keyNow);   // never grade on a half-drawn board
          } else {
            lastSuggested = null;
          }
        }
        schedule(110);
      }
      decoratePromo();
    });
  });
  mo.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });

  // ---------------------------------------------------------------- boot
  loadSettings(() => {
    if (S.panelPos && typeof S.panelPos.left === "number") {
      const l = Math.max(0, Math.min(window.innerWidth - 120, S.panelPos.left));
      const t = Math.max(0, Math.min(window.innerHeight - 80, S.panelPos.top));
      panel.style.left = l + "px"; panel.style.top = t + "px";
      panel.style.right = "auto"; panel.style.bottom = "auto";
    }
    syncUI();
    panel.classList.toggle("cpc-compact", !!S.compact);
    if (S.tab && S.tab !== "play") {
      const a = panel.querySelector('#cpc-tabs a[data-tab="' + S.tab + '"]');
      if (a) a.click();
    }
    applyVisibility();
    if (S.autoHide) touchIdle();
    if (S.engineOn) {
      connect().then(ok => {
        if (ok) setDot("#e6b800");
        else { setDot("#e74c3c"); statusEl.textContent = "Engine did not start. Reload the extension."; }
        schedule(250);
      });
    } else {
      setDot("#888");
      statusEl.textContent = "Engine is off. Turn it on in the Play tab.";
    }
    window.__cpc = {
      version: VERSION,
      fen: () => { const b = getBoard(); if (!b) return ""; const g = readPieces(b); updateRights(g); return buildFen(b, g).fen; },
      turn: () => { const b = getBoard(); return b ? sideToMove(b, readPieces(b)) : ""; },
      key: () => positionKey(),
      hint: () => hint ? { from: hint.from, to: hint.to, promo: hint.promo, provisional: !!hint.provisional } : null,
      pieceAt: sq => { const b = getBoard(); if (!b) return ""; const g = readPieces(b); return g[+sq[1] - 1][sq.charCodeAt(0) - 97] || ""; },
      settings: S
    };
    window.addEventListener("beforeunload", () => { try { chrome.storage.local.set({ cpc4: S }); } catch (_) {} });
  });
})();
