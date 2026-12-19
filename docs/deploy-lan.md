# Home LAN Deployment Guide

> **Audience:** Home LAN (phone / tablet / desktop on local Wi-Fi).
> **Privacy:** No telemetry, zero ads, local SQLite storage.

---

## Run Modes

Browser Service Workers (offline caching and standalone PWA support) require a **secure context** (`https://` or `http://localhost`). Bottles supports two home-LAN run modes:

| Mode | Command | URL | Profile Sync | Offline PWA |
|---|---|---|---|---|
| **1. Simple HTTP** | `docker compose up -d` | `http://<host-lan-ip>:8080` | Yes | No (LAN required) |
| **2. Full PWA HTTPS** | `docker compose --profile pwa up -d` | `https://bottles.home.arpa` | Yes | Yes |

> Because Caddy runs under `profiles: ["pwa"]`, plain `docker compose up -d` only binds port `:8080` and never conflicts with existing `:80`/`:443` services on your host.

---

## Mode 1: Simple Plain HTTP (`:8080`)

Best for the quickest setup on home Wi-Fi.

1. Start the server with Docker Compose:
   ```bash
   docker compose up -d
   ```
   *(Or without Docker, build locally and run directly:)*
   ```bash
   make build
   make serve
   ```
2. Find your host machine's LAN IP:
   ```bash
   ip -4 -o addr show scope global | awk '{print $2, $4}'   # use the address before the "/"
   ```
3. On your phone or tablet (connected to the same Wi-Fi), open:
   ```text
   http://<host-lan-ip>:8080
   ```
4. Play! Gameplay, Web Audio, `localStorage` save/resume, and LAN profile sync (`/api/v1/profile/{name}`) all work immediately. You can still bookmark or add a home-screen shortcut in Safari/Chrome, though offline Service Worker caching requires Mode 2.

---

## Mode 2: Full PWA via Caddy HTTPS (`tls internal`)

Caddy terminates HTTPS using its internal local Certificate Authority (`Caddyfile.lan`, defaulting to `bottles.home.arpa`) and reverse-proxies to `bottles:8080`.

### 1. Point `bottles.home.arpa` to your host LAN IP
Add a local DNS record on your router / Pi-hole / AdGuard Home (or `/etc/hosts` on desktop clients) mapping:
```text
<host-lan-ip>  bottles.home.arpa
```
*(To use a different local domain, set `BOTTLES_DOMAIN=bottles.lan` in your shell or `.env` before starting Compose.)*

### 2. Start Bottles + Caddy
```bash
docker compose --profile pwa up -d
```

### 3. Export Caddy's Local Root Certificate
Wait a few seconds for Caddy to generate its local CA, then export `root.crt`:
```bash
docker compose --profile pwa cp caddy:/data/caddy/pki/authorities/local/root.crt ./bottles-caddy-root.crt
```
*(Keep `bottles-caddy-root.crt` on your household devices only and delete temporary copies when done.)*

### 4. Trust the Root CA on Your Mobile Device

#### iOS / iPadOS (Safari)
1. Transfer `bottles-caddy-root.crt` to your iPhone/iPad (e.g., via AirDrop or by serving it temporarily over Python HTTP on LAN).
2. Tap the file -> allow downloading the configuration profile.
3. Open **Settings -> General -> VPN & Device Management**, tap the downloaded **Caddy Local Authority** profile, and tap **Install**.
4. **Important final step:** Open **Settings -> General -> About -> Certificate Trust Settings** and toggle **ON** full trust for **Caddy Local Authority**.

#### Android (Chrome)
1. Copy `bottles-caddy-root.crt` to your phone (Downloads folder).
2. Open **Settings -> Security & privacy -> More security settings -> Encryption & credentials -> Install a certificate -> CA certificate** (wording varies slightly by vendor).
3. Confirm the warning ("Install anyway") and select `bottles-caddy-root.crt`.

### 5. Open & "Add to Home Screen"

- **iOS / iPadOS Safari:**
  1. Navigate to `https://bottles.home.arpa`.
  2. Tap the **Share** button (square with upward arrow).
  3. Tap **Add to Home Screen**, confirm the name **Bottles**, and tap **Add**.
- **Android Chrome:**
  1. Navigate to `https://bottles.home.arpa`.
  2. Tap the **⋮** menu -> **Install app** (or **Add to Home screen**).

Once installed, Bottles launches full-screen without browser chrome and caches the app shell, art, WASM engine, and all 1,390 Release 1 levels for offline play.

---

## LAN Profile Sync (No PIN)

1. Open **Settings** (gear icon) inside Bottles.
2. Under **LAN Profile Sync**, enter a profile name (`1–64` characters: letters, numbers, `_`, or `-`, e.g. `wife` or `livingroom`).
3. Tap **Sync Now** (Bottles also syncs automatically on launch and after level completion when a profile name is set).
4. Enter the exact same profile name on another device on the same LAN. The server (`sort-server`) merges progress monotonically in SQLite WAL (`./data/runtime/bottles.db`):
   - **Solved levels:** union of all cleared levels, keeping lowest `bestMoves`, lowest `bestTimeMs`, and earliest `solvedAt`.
   - **Attempt stats:** maximum fail/restart counters per slot.
   - **Settings & in-progress game:** newest `updatedAt` wins.

---

## Configuration & Backups

- **`BOTTLES_DB_PATH`** (default `./data/runtime/bottles.db` locally, `/app/data/runtime/bottles.db` in Docker): SQLite WAL database path (parent directory created automatically).
- **`BOTTLES_WEB_DIR`** (default `web/dist` locally, `/app/web/dist` in Docker): Built frontend bundle directory.
- **`BOTTLES_ADDR`** (default `0.0.0.0:8080`): Bind address and port.
- **Health check endpoint:** `GET /api/v1/health` -> `200 OK` `{ "status": "ok" }`.

To back up your progress safely while the server is running:
```bash
sqlite3 data/runtime/bottles.db ".backup data/runtime/bottles-backup.db"
```
