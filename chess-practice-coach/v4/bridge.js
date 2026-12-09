// Runs in the page itself (not the extension sandbox) so it can ask chess.com's own
// board object what position it is showing. Read only: it never moves a piece.
(function () {
  "use strict";
  if (window.__cpcBridge) return;
  window.__cpcBridge = true;
  document.addEventListener("cpc-fen-req", function () {
    var out = {};
    try {
      var b = document.querySelector("wc-chess-board") || document.querySelector("chess-board");
      var g = b && b.game;
      if (g && typeof g.getFEN === "function") out.fen = g.getFEN();
    } catch (e) { out.err = String(e); }
    document.documentElement.setAttribute("data-cpc-fen", JSON.stringify(out));
  });
})();
