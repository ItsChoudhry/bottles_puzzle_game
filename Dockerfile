# syntax=docker/dockerfile:1

# --- Stage 1: Build sort-engine WASM + wasm-bindgen JS/TS glue ---
FROM rust:1.93-slim-bookworm AS wasm-builder
WORKDIR /build

RUN apt-get update && apt-get install -y --no-install-recommends pkg-config && rm -rf /var/lib/apt/lists/* \
    && rustup target add wasm32-unknown-unknown \
    && cargo install --locked wasm-bindgen-cli --version 0.2.130

COPY Cargo.toml Cargo.lock ./
COPY crates ./crates

RUN cargo build -p sort-engine --target wasm32-unknown-unknown --release \
    && mkdir -p /build/wasm-pkg \
    && wasm-bindgen target/wasm32-unknown-unknown/release/sort_engine.wasm \
       --target web --out-dir /build/wasm-pkg

# --- Stage 2: Build React + PixiJS PWA bundle ---
FROM node:22-slim AS web-builder
WORKDIR /build/web

COPY web/package.json web/package-lock.json ./
RUN npm ci

COPY web ./
COPY --from=wasm-builder /build/wasm-pkg ./src/wasm-pkg
COPY data/levels /build/data/levels

ARG VITE_SYNC_ENABLED=true
ENV VITE_SYNC_ENABLED=${VITE_SYNC_ENABLED}
RUN npm run build

# --- Stage 3: Build Rust Axum + bundled SQLite server ---
FROM rust:1.93-slim-bookworm AS server-builder
WORKDIR /build

RUN apt-get update && apt-get install -y --no-install-recommends build-essential pkg-config && rm -rf /var/lib/apt/lists/*

COPY Cargo.toml Cargo.lock ./
COPY crates ./crates

RUN cargo build --release -p sort-server

# --- Stage 4: Minimal runtime image ---
FROM debian:bookworm-slim AS runtime

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --create-home app \
    && mkdir -p /app /data \
    && chown -R app:app /app /data

WORKDIR /app
COPY --from=server-builder /build/target/release/sort-server /app/sort-server
COPY --from=web-builder /build/web/dist /app/public

ENV BIND_ADDR=0.0.0.0:8080 \
    DATABASE_PATH=/data/bottles.db \
    STATIC_DIR=/app/public \
    COOKIE_SECURE=auto \
    RUST_LOG=sort_server=info,tower_http=info

USER app
EXPOSE 8080
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8080/api/v1/health || exit 1

ENTRYPOINT ["/app/sort-server"]
