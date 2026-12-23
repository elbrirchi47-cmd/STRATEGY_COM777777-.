# TS47 Apex Nexus

The page can run its local browser demo on GitHub Pages. To keep the demo strategy engine running after the page is closed, run the included Node.js service on an always-on host:

```sh
node server.js
```

Open `http://127.0.0.1:3000`. The service has no npm dependencies and saves its paper state to `data/autonomous-state.json`. Set `PORT`, `HOST`, or `STATE_FILE` to customize its listener and storage location. By default it binds to localhost.

Server controls require an `API_TOKEN` of at least 32 characters. Without it, the dashboard is read-only and control requests are rejected. Generate a random secret (for example with `openssl rand -hex 32`), set it in the server environment, then enter it in the dashboard's access field; it is kept in memory only and is never saved in browser storage. If exposing the service remotely, use HTTPS behind an authenticated reverse proxy and restrict network access.

The API exposes `GET /api/health`, `GET /api/state`, `GET /api/session`, and authenticated `POST /api/control`.

This service is **paper simulation only**. It generates synthetic prices and simulated trades/transfers; it does not connect to brokers, exchanges, wallets, or blockchains, and cannot execute real transactions or withdrawals. No trading credentials are accepted or stored. Real financial execution requires a separately designed and secured integration with a chosen provider.

Run the backend tests with:

```sh
node --test
```
