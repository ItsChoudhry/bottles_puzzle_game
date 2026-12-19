# Deploying Bottles on a VPS

Runs **Rust Axum + SQLite + React/PixiJS/WASM PWA** behind **Nginx Proxy Manager** on a shared `proxy` Docker network. Uses the prebuilt image from GitHub Actions (`ghcr.io/itschoudhry/bottles_puzzle_game:latest`).

## 1. On the VPS

Make sure Nginx Proxy Manager is already running (so the `proxy` Docker network exists), then:

```bash
git clone https://github.com/ItsChoudhry/bottles_puzzle_game.git bottles
cd bottles
docker compose pull && docker compose up -d
```

In Nginx Proxy Manager (**Hosts → Proxy Hosts → Add Proxy Host**):
- **Domain Names:** `your-bottles.duckdns.org`
- **Scheme:** `http`
- **Forward Hostname / IP:** `bottles-app`
- **Forward Port:** `8080`
- **SSL tab:** Request a new SSL Certificate + Force SSL → Save

Verify locally:
```bash
curl -s http://127.0.0.1:8082/api/v1/health
```

## 2. How Players Save Progress
1. Open the game and go to **Settings → Save Progress**.
2. Type a **name** (2–24 chars) and a **PIN** (4+ chars) and tap **Create Account** (existing local progress is merged and saved right away).
3. On another device or after clearing cookies, tap **Settings → Save Progress**, enter the same name and PIN, and tap **Sign In**.
4. Once signed in, players can update their PIN anytime via **Settings → Save Progress → Change PIN**.

### Resetting a Forgotten PIN
```bash
docker compose exec app /app/sort-server reset-pin Sarah 1234
```
They can then sign in with `1234` and change it back in Settings.

## 3. Updates & Backups
- **Update (after pushing to `main` and CI finishes):**
  ```bash
  docker compose pull && docker compose up -d
  ```
  *(The SQLite database lives in the `bottles_data` Docker volume and is preserved.)*
- **Backup DB:**
  ```bash
  docker compose exec app cp /data/bottles.db /data/bottles-backup.db
  docker compose cp app:/data/bottles-backup.db ./bottles-backup-$(date +%F).db
  ```
