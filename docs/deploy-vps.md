# Deploying Bottles on a VPS

Single-command self-hosting (**Rust Axum server + SQLite + React/PixiJS/WASM PWA**). Runs comfortably on a **$4–$6/mo Droplet** (512 MB–1 GB RAM) using the prebuilt image from GitHub Actions, either behind an existing reverse proxy (shared VPS) or with its own built-in Caddy HTTPS proxy.

## 1. On the VPS

```bash
git clone git@github.com:ItsChoudhry/bottles_puzzle_game.git bottles
cd bottles
cp .env.example .env
```

### Option A — Shared VPS (another app already owns ports 80 / 443)

1. Start Bottles (binds `127.0.0.1:8082` by default, no `:80`/`:443` conflict):
   ```bash
   docker compose pull && docker compose up -d
   ```
2. Point your existing reverse proxy at Bottles:
   - **If your existing Caddy/Nginx runs directly on the host:** proxy to `127.0.0.1:8082`.
   - **If your existing Caddy runs in Docker (e.g. another Compose project):**
     Find its network name (`docker network ls`), then create a small `docker-compose.override.yml` in this folder so `bottles-app` always joins that network:
     ```yaml
     services:
       app:
         networks:
           - default
           - proxy

     networks:
       proxy:
         external: true
         name: <existing_caddy_network_name>
     ```
     Re-run `docker compose up -d`, and add this site block to your existing `Caddyfile` (then reload Caddy):
     ```caddy
     bottles.your-domain.com {
         encode zstd gzip

         header {
             X-Content-Type-Options "nosniff"
             X-Frame-Options "DENY"
             Referrer-Policy "same-origin"
             -Server
         }

         reverse_proxy bottles-app:8080 {
             header_up X-Forwarded-Proto {scheme}
             header_up X-Forwarded-Host {host}
         }
     }
     ```

### Option B — Dedicated VPS (nothing else on ports 80 / 443)

Set `DOMAIN=your-domain.com` in `.env` and start with the built-in Caddy profile:
```bash
docker compose --profile caddy pull && docker compose --profile caddy up -d
```

Verify it's live:
```bash
curl -s http://127.0.0.1:8082/api/v1/health
# or: curl -s https://your-domain.com/api/v1/health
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
