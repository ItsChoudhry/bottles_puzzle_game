# Deploying Bottles on a VPS

Single-command self-hosting (**Rust Axum server + SQLite + React/PixiJS/WASM PWA + Caddy auto-HTTPS**). Runs comfortably on a **$4–$6/mo Droplet** (512 MB–1 GB RAM) using the prebuilt image from GitHub Actions.

## 1. On the VPS
Point a domain `A` record at your VPS IP (ports **80** and **443** open), install Docker (`curl -fsSL https://get.docker.com | sh`), then clone the repository:

```bash
git clone git@github.com:ItsChoudhry/bottles_puzzle_game.git bottles
cd bottles
cp .env.example .env
```

Edit `.env` and set your `DOMAIN`:
```env
DOMAIN=your-domain.com
APP_IMAGE=ghcr.io/itschoudhry/bottles_puzzle_game:latest
```

Pull and start:
```bash
docker compose pull && docker compose up -d
```

*(If you prefer building locally on a 2 GB+ / ARM64 VPS instead of pulling, run `docker compose up -d --build`.)*

Verify it's live:
```bash
curl -s https://your-domain.com/api/v1/health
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
