// Chess Practice Coach v4 - engine host (offscreen document).
// Runs two bundled Stockfish builds as Web Workers and speaks UCI to both.
// Engine #1 sf17 = Stockfish 17.1 NNUE (wasm, strongest).
// Engine #2 sf10 = Stockfish 10 (wasm, tiny + fast start) used when #1 cannot start.
"use strict";

const ENGINE_DEFS = {
  sf17: { path: "engine/sf17/stockfish.js", hash: 128, threads: 1 },
  sf10: { path: "engine/sf10/stockfish.js", hash: 32, threads: 1 }
};

const engines = {};   // id -> { worker, ready, initErr, running, pending, waiters }

function getEngine(id) {
  if (engines[id]) return engines[id];
  const def = ENGINE_DEFS[id];
  if (!def) return null;
  const e = { id, worker: null, ready: false, initErr: null, running: null, pending: null, waiters: [], lastUse: 0, opts: {} };
  engines[id] = e;
  try {
    e.worker = new Worker(chrome.runtime.getURL(def.path));
  } catch (err) {
    e.initErr = "worker failed: " + String(err && err.message || err);
    return e;
  }
  e.worker.onerror = ev => {
    e.initErr = "worker error: " + String((ev && ev.message) || "unknown");
    e.ready = false;
    flushWaiters(e, e.initErr);
  };
  e.worker.onmessage = ev => {
    const raw = typeof ev.data === "string" ? ev.data : "";
    if (!raw) return;
    raw.split(/\r?\n/).forEach(one => { if (one.trim()) handleLine(e, one); });
  };
  post(e, "uci");
  return e;
}

function post(e, cmd) {
  try { e.worker.postMessage(cmd); } catch (err) { e.initErr = String(err && err.message || err); }
}

function flushWaiters(e, err) {
  const w = e.waiters; e.waiters = [];
  w.forEach(fn => fn(err));
}

function handleLine(e, rawLine) {
  const line = String(rawLine || "").trim();
  if (!line) return;
  const om = line.match(/^option name (.+?) type /);
  if (om) { e.opts[om[1]] = true; return; }
  if (line === "uciok") {
    const def = ENGINE_DEFS[e.id] || {};
    // only send options the engine actually advertises: some single-threaded
    // builds (Stockfish 10) stop answering after an unknown setoption
    if (e.opts["Hash"]) post(e, "setoption name Hash value " + (def.hash || 64));
    // no Threads: these wasm builds are single-threaded, and Stockfish 10 stops
    // answering "isready" if it is sent a Threads option
    if (e.opts["MultiPV"]) post(e, "setoption name MultiPV value 1");
    post(e, "isready");
    return;
  }
  if (line === "readyok") {
    if (!e.ready) {
      e.ready = true;
      flushWaiters(e, null);
      startPending(e);
    }
    return;
  }
  if (line.startsWith("info ") && e.running) {
    const job = e.running;
    const dm = line.match(/\bdepth (\d+)\b/);
    const sm = line.match(/\bscore (cp|mate) (-?\d+)(?: (?:lowerbound|upperbound))?/);
    const pm = line.match(/\bpv ((?:[a-h][1-8][a-h][1-8][qrbn]?\s*)+)/);
    const nm = line.match(/\bnodes (\d+)/);
    if (nm) job.nodes = +nm[1];
    if (!sm || /lowerbound|upperbound/.test(line)) return;
    const depth = dm ? +dm[1] : job.depth;
    const score = { kind: sm[1], v: +sm[2] };
    const pv = pm ? pm[1].trim() : job.pv;
    if (depth < job.depth) return;           // ignore stale lower-depth lines
    job.depth = depth; job.score = score; job.pv = pv;
    if (!job.sentPartial || depth >= job.sentDepth + 2) {
      job.sentPartial = true; job.sentDepth = depth;
      send(job, { type: "partial", id: job.id, engine: e.id, move: (pv || "").split(/\s+/)[0], depth, score, pv, nodes: job.nodes || 0 });
    }
    return;
  }
  if (line.startsWith("bestmove")) {
    const job = e.running;
    e.running = null;
    const mv = (line.split(/\s+/)[1] || "").trim();
    if (job && !job.cancelled && mv && mv !== "(none)") {
      send(job, { type: "final", id: job.id, engine: e.id, move: mv, depth: job.depth, score: job.score, pv: job.pv, nodes: job.nodes || 0, ms: Date.now() - job.startedAt });
    } else if (job && !job.cancelled) {
      send(job, { type: "error", id: job.id, engine: e.id, error: "no move" });
    }
    startPending(e);
  }
}

function send(job, msg) {
  try { job.port.postMessage(msg); } catch (_) { /* port gone */ }
}

function startPending(e) {
  if (!e.ready || e.running || !e.pending) return;
  const job = e.pending;
  e.pending = null;
  e.running = job;
  job.startedAt = Date.now();
  post(e, "ucinewgame");
  post(e, "position fen " + job.fen);
  if (job.maxDepth && job.maxDepth > 0) post(e, "go depth " + job.maxDepth);
  else post(e, "go movetime " + job.movetime);
}

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== "engine") return;
  port.onMessage.addListener(m => {
    if (!m || typeof m !== "object") return;
    if (m.type === "analyze") {
      const id = m.engine || "sf17";
      const e = getEngine(id);
      if (!e) { port.postMessage({ type: "error", id: m.id, engine: id, error: "unknown engine" }); return; }
      if (e.initErr) { port.postMessage({ type: "error", id: m.id, engine: id, error: e.initErr }); return; }
      if (e.running) { e.running.cancelled = true; post(e, "stop"); }
      e.pending = {
        id: m.id,
        fen: m.fen,
        movetime: Math.max(50, Math.min(20000, m.movetime | 0 || 500)),
        maxDepth: m.depth | 0 || 0,
        port,
        depth: 0,
        sentDepth: -2,
        pv: "",
        score: null
      };
      if (!e.ready) {
        // wait for init, but do not hang forever
        const t = setTimeout(() => { port.postMessage({ type: "error", id: m.id, engine: id, error: "engine init timeout" }); e.pending = null; }, 12000);
        e.waiters.push(err => {
          clearTimeout(t);
          if (err) { port.postMessage({ type: "error", id: m.id, engine: id, error: err }); e.pending = null; }
          else startPending(e);
        });
      } else {
        startPending(e);
      }
    } else if (m.type === "cancel") {
      Object.keys(engines).forEach(k => {
        const e = engines[k];
        e.pending = null;
        if (e.running) { e.running.cancelled = true; post(e, "stop"); }
      });
    } else if (m.type === "status") {
      const out = {};
      Object.keys(ENGINE_DEFS).forEach(k => {
        const e = engines[k];
        out[k] = !e ? "cold" : e.initErr ? ("error: " + e.initErr) : e.ready ? "ready" : "starting";
      });
      port.postMessage({ type: "status", status: out });
    }
  });
  const status = {};
  Object.keys(ENGINE_DEFS).forEach(k => { status[k] = engines[k] && engines[k].ready ? "ready" : "cold"; });
  port.postMessage({ type: "hello", status });
});
