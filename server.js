"use strict";

const http = require("node:http");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "127.0.0.1";
const STATE_FILE = path.resolve(process.env.STATE_FILE || path.join(__dirname, "data", "autonomous-state.json"));
const TICK_MS = 1100;
const MAX_BODY_BYTES = 8192;
const SPIN_TOTAL = 20000;
const API_TOKEN = process.env.API_TOKEN || "";

function validBearerToken(request, expectedToken) {
  const authorization = request.headers.authorization || "";
  if (!authorization.startsWith("Bearer ")) return false;
  const actual = Buffer.from(authorization.slice(7));
  const expected = Buffer.from(expectedToken);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function createInitialState() {
  const now = Date.now();
  return {
    mode: "PAPER_SIMULATION_ONLY",
    running: true,
    autoSpin: true,
    volatility: 1.2,
    price: 100,
    prices: Array.from({ length: 55 }, (_, i) => 100 + Math.sin(i / 5) * 1.6),
    positions: [],
    closedTrades: 0,
    winningTrades: 0,
    realizedPnl: 0,
    spin: {
      totalSupply: SPIN_TOTAL,
      accounts: [
        { id: "PLATEFORME", balance: 11000 },
        { id: "SCOUT-01", balance: 3000 },
        { id: "SCOUT-02", balance: 2000 },
        { id: "PART-01", balance: 2000 },
        { id: "PART-02", balance: 2000 }
      ],
      history: []
    },
    events: [],
    lastSpinAt: now,
    updatedAt: new Date(now).toISOString(),
    ticks: 0,
    nextPositionId: 1
  };
}

function loadState(filePath) {
  try {
    const saved = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (saved?.mode === "PAPER_SIMULATION_ONLY" && saved?.spin?.totalSupply === SPIN_TOTAL) {
      return { ...createInitialState(), ...saved };
    }
  } catch (error) {
    if (error.code !== "ENOENT") console.error("Could not load saved simulation state:", error);
  }
  return createInitialState();
}

function saveState(filePath, state) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.tmp`;
  fs.writeFileSync(temporaryPath, JSON.stringify(state), { mode: 0o600 });
  fs.renameSync(temporaryPath, filePath);
}

function ema(values, period) {
  const smoothing = 2 / (period + 1);
  return values.reduce((result, value, index) => {
    result.push(index === 0 ? value : value * smoothing + result[index - 1] * (1 - smoothing));
    return result;
  }, []);
}

function positionPnl(position, price) {
  const direction = position.direction === "LONG" ? 1 : -1;
  return direction * position.size * ((price - position.entry) / position.entry) * 12;
}

function recordEvent(state, message, now) {
  state.events.unshift({ at: new Date(now).toISOString(), message });
  state.events.length = Math.min(state.events.length, 50);
}

function advanceState(state, now = Date.now(), random = Math.random) {
  if (!state.running) return state;

  state.price = Math.max(40, state.price + (random() - 0.495) * state.volatility);
  state.prices.push(state.price);
  if (state.prices.length > 70) state.prices.shift();
  state.ticks++;

  const shortEma = ema(state.prices, 8).at(-1);
  const longEma = ema(state.prices, 20).at(-1);
  if (state.positions.length < 6 && random() < 0.25) {
    const direction = shortEma >= longEma ? "LONG" : "SHORT";
    const position = {
      id: `PAPER-${state.nextPositionId++}`,
      direction,
      entry: state.price,
      size: 300 + Math.round(random() * 400),
      openedAt: new Date(now).toISOString()
    };
    state.positions.push(position);
    recordEvent(state, `Position ${direction} ${position.id} ouverte (simulation)`, now);
  }

  state.positions = state.positions.filter(position => {
    const pnl = positionPnl(position, state.price);
    if (pnl < 18 && pnl > -24) return true;
    state.closedTrades++;
    state.winningTrades += pnl >= 0 ? 1 : 0;
    state.realizedPnl += pnl;
    recordEvent(state, `Position ${position.id} clôturée (${pnl.toFixed(2)} € simulés)`, now);
    return false;
  });

  if (state.autoSpin && now - state.lastSpinAt >= 15000) {
    const accounts = state.spin.accounts;
    const source = accounts[Math.floor(random() * accounts.length)];
    const destinations = accounts.filter(account => account !== source);
    const destination = destinations[Math.floor(random() * destinations.length)];
    const amount = Math.min(Math.floor(50 + random() * 200), source.balance);
    if (amount > 0) {
      source.balance -= amount;
      destination.balance += amount;
      state.spin.history.unshift({
        at: new Date(now).toISOString(),
        from: source.id,
        to: destination.id,
        amount
      });
      state.spin.history.length = Math.min(state.spin.history.length, 100);
      recordEvent(state, `Flux SPIN simulé : ${amount} ${source.id} → ${destination.id}`, now);
    }
    state.lastSpinAt = now;
  }

  state.updatedAt = new Date(now).toISOString();
  return state;
}

function sendJson(response, status, value) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(JSON.stringify(value));
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", chunk => {
      body += chunk;
      if (Buffer.byteLength(body) > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("Request body too large"), { statusCode: 413 }));
        request.destroy();
      }
    });
    request.on("end", () => {
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(Object.assign(new Error("Invalid JSON body"), { statusCode: 400 }));
      }
    });
    request.on("error", reject);
  });
}

function createServer({ stateFile = STATE_FILE, apiToken = API_TOKEN } = {}) {
  if (apiToken && apiToken.length < 32) throw new Error("API_TOKEN must contain at least 32 characters");
  let state = loadState(stateFile);
  const persist = () => saveState(stateFile, state);
  const loop = setInterval(() => {
    advanceState(state);
    try {
      persist();
    } catch (error) {
      console.error("Could not persist autonomous simulation state:", error);
    }
  }, TICK_MS);
  loop.unref();

  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
    if (request.method === "GET" && url.pathname === "/favicon.ico") {
      response.writeHead(204);
      return response.end();
    }
    if (request.method === "GET" && url.pathname === "/api/health") {
      return sendJson(response, 200, { ok: true, mode: state.mode, running: state.running });
    }
    if (request.method === "GET" && url.pathname === "/api/session") {
      return sendJson(response, 200, {
        tokenConfigured: Boolean(apiToken),
        authenticated: Boolean(apiToken && validBearerToken(request, apiToken))
      });
    }
    if (request.method === "GET" && url.pathname === "/api/state") {
      return sendJson(response, 200, state);
    }
    if (request.method === "POST" && url.pathname === "/api/control") {
      if (!apiToken) {
        return sendJson(response, 503, { error: "Controls disabled: configure API_TOKEN on the server" });
      }
      if (!validBearerToken(request, apiToken)) {
        return sendJson(response, 401, { error: "A valid bearer token is required" });
      }
      try {
        const body = await readJson(request);
        const allowed = {
          start: () => { state.running = true; },
          pause: () => { state.running = false; },
          "spin-on": () => { state.autoSpin = true; },
          "spin-off": () => { state.autoSpin = false; }
        };
        if (typeof body.action !== "string" || !allowed[body.action]) {
          return sendJson(response, 400, { error: "Unsupported control action" });
        }
        allowed[body.action]();
        state.updatedAt = new Date().toISOString();
        persist();
        return sendJson(response, 200, { ok: true, running: state.running, autoSpin: state.autoSpin });
      } catch (error) {
        return sendJson(response, error.statusCode || 500, { error: error.message || "Control request failed" });
      }
    }
    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      response.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff"
      });
      return fs.createReadStream(path.join(__dirname, "index.html")).pipe(response);
    }
    return sendJson(response, 404, { error: "Not found" });
  });

  server.on("close", () => clearInterval(loop));
  server.state = state;
  return server;
}

if (require.main === module) {
  const server = createServer();
  server.listen(PORT, HOST, () => {
    console.log(`Apex Nexus paper simulation listening on http://${HOST}:${PORT}`);
  });
  const shutdown = () => {
    saveState(STATE_FILE, server.state);
    server.close(() => process.exit(0));
  };
  if (API_TOKEN && API_TOKEN.length < 32) {
    throw new Error("API_TOKEN must contain at least 32 characters");
  }
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

module.exports = { advanceState, createInitialState, createServer, loadState, positionPnl, saveState };
