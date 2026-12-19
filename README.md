# Bottles

A cosy, ad-free bottle-sorting puzzle web app built with Rust (WebAssembly + Axum), TypeScript, React 19, PixiJS v8, Web Audio, and SQLite.

No ads, no coins, no energy timers, and no paywalls — just 359 handcrafted levels you can play on any phone, tablet, or desktop browser with synced progress across devices.

---

## Features

- **359-level campaign** weaving standard 4-unit flasks and tall 12-unit flasks together by difficulty, with automatic layout rotation on retries and replays.
- **Rich puzzle mechanics:** hidden `?` mystery layers, zip-wrapped bottles, clay-crusted bottles, plaster-covered bottles, and tall flasks — all verified solvable without helpers by the built-in Rust solver.
- **Balanced per-attempt helpers:** `1` Undo, `3` Shuffles (moves a bottle's bottom colour run to the top), `1` Extra Bottle, and unlimited Restarts.
- **Responsive touch feel:** simultaneous overlapping pours, smooth tilt-and-stream animations, gentle liquid slosh, procedural glass rendering, colour-blind liquid symbols, reduced-motion support, and optional haptics.
- **Audio:** Web Audio pour synthesis, completion chimes, and calm generative apothecary ambience with independent SFX & music volume controls.
- **Multi-user accounts & sync:** create a lightweight account (name + PIN) right in **Settings → Save Progress** to sync progress across Chrome, Safari, phones, and tablets via `HttpOnly` session cookies and SQLite WAL.
- **Installable PWA:** works great on mobile Safari/Chrome with offline asset caching over HTTPS.

---

## Architecture

| Path | Description |
|---|---|
| `crates/sort-engine` | Deterministic Rust puzzle engine, validator, solver, and `wasm-bindgen` bindings (`web/src/wasm-pkg/`). |
| `crates/sort-server` | Axum HTTP server serving the compiled SPA, name + PIN authentication (`HttpOnly` sessions), and monotonic progress sync backed by SQLite WAL. |
| `web/` | React 19 + TypeScript + Vite frontend, PixiJS v8 procedural bottle/liquid renderer, SVG icons, backgrounds, and Web Audio synth. |
| `data/levels/` | Canonical level data (`by-id/`, `campaign.json`, `journey.json`, `daily.json`, `coverage.json`). |
| `.github/workflows/ci.yml` | Runs Rust tests, frontend tests, production builds, and publishes `linux/amd64` container images to GHCR on push to `main`. |

---

## Deploying on a VPS (Docker Compose + Caddy HTTPS)

Runs comfortably on a small VPS (512 MB–1 GB RAM) using the prebuilt image from GitHub Actions.

1. Point a domain `A` record at your VPS IP (ports `80` and `443` open) and install Docker:
   ```bash
   curl -fsSL https://get.docker.com | sh
   ```
2. Clone the repository and configure `.env`:
   ```bash
   git clone git@github.com:ItsChoudhry/bottles_puzzle_game.git bottles
   cd bottles
   cp .env.example .env
   ```
   Edit `.env` and set your `DOMAIN` (`APP_IMAGE` defaults to `ghcr.io/itschoudhry/bottles_puzzle_game:latest`):
   ```env
   DOMAIN=bottles.example.com
   APP_IMAGE=ghcr.io/itschoudhry/bottles_puzzle_game:latest
   ```
3. Pull and start the app container (binds `127.0.0.1:8082` by default so it coexists cleanly with an existing reverse proxy on `:80`/`:443`):
   ```bash
   docker compose pull && docker compose up -d
   ```
   *(On a dedicated single-app VPS with nothing else on `:80`/`:443`, start with the built-in Caddy HTTPS proxy instead: `docker compose --profile caddy up -d`.)*
4. Verify the deployment:
   ```bash
   curl -s http://127.0.0.1:8082/api/v1/health
   ```

### Updating, PIN Resets & Backups

- **Update after pushing to `main`:**
  ```bash
  docker compose pull && docker compose up -d
  ```
  *(Player accounts and progress live in the `bottles_data` Docker volume and are preserved across updates.)*
- **Reset a forgotten PIN:**
  ```bash
  docker compose exec app /app/sort-server reset-pin <name> <new-pin>
  ```
- **Back up SQLite database:**
  ```bash
  docker compose exec app cp /data/bottles.db /data/bottles-backup.db
  docker compose cp app:/data/bottles-backup.db ./bottles-backup-$(date +%F).db
  ```

See [`docs/deploy-vps.md`](docs/deploy-vps.md) for the full VPS guide and [`docs/deploy-lan.md`](docs/deploy-lan.md) for home Wi-Fi / LAN hosting.

---

## Local Development

**Prerequisites:** Rust (`rustup target add wasm32-unknown-unknown`), `wasm-bindgen-cli` (`0.2.130`), and Node.js 22+.

```bash
# Build WASM engine bindings
make wasm

# Run Rust + frontend unit tests
make test

# Verify all 1,390 level layouts validate & solve cleanly without helpers
make check-all

# Start Vite dev server (http://localhost:5173)
make dev

# Production build (WASM + web/dist + sort-server) and run locally on :8080
VITE_SYNC_ENABLED=true make build
make serve
```
