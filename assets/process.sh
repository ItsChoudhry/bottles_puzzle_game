#!/usr/bin/env bash
set -euo pipefail

# Idempotent asset post-processing pipeline for "Bottles"
# Reads raw assets from assets/generated/ and source SVGs from assets/svg/
# Outputs optimised runtime assets into web/public/art/.

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"

GEN_BG_DIR="$SCRIPT_DIR/generated/bg"
GEN_TITLE_DIR="$SCRIPT_DIR/generated/title"
SVG_MECH_DIR="$SCRIPT_DIR/svg/mechanics"
SVG_UI_DIR="$SCRIPT_DIR/svg/ui"

OUT_BG_DIR="$ROOT_DIR/web/public/art/bg"
OUT_TITLE_DIR="$ROOT_DIR/web/public/art/title"
OUT_MECH_DIR="$ROOT_DIR/web/public/art/mechanics"
OUT_UI_DIR="$ROOT_DIR/web/public/art/ui"

WEBP_QUALITY="${WEBP_QUALITY:-85}"
MAX_BG_2X_BYTES="${MAX_BG_2X_BYTES:-256000}" # 250 KiB budget per @2x background

if ! command -v magick >/dev/null 2>&1; then
  echo "error: ImageMagick 'magick' binary not found in PATH" >&2
  exit 1
fi

mkdir -p \
  "$GEN_BG_DIR" "$GEN_TITLE_DIR" \
  "$SVG_MECH_DIR" "$SVG_UI_DIR" \
  "$OUT_BG_DIR" "$OUT_TITLE_DIR" \
  "$OUT_MECH_DIR" "$OUT_UI_DIR"

shopt -s nullglob

encode_bg_webp() {
  local src="$1"
  local w="$2"
  local h="$3"
  local out="$4"
  local max_bytes="$5"

  local tmp
  tmp="$(mktemp "${out}.tmp.XXXXXX.webp")"
  trap 'rm -f "${tmp:-}"' RETURN

  local q
  for q in "$WEBP_QUALITY" 80 76 72; do
    magick "$src" \
      -strip \
      -filter Lanczos \
      -resize "${w}x${h}^" \
      -gravity center \
      -extent "${w}x${h}" \
      -unsharp 0x0.5+0.4+0.02 \
      -quality "$q" \
      -define webp:method=6 \
      "$tmp"

    local size
    size="$(wc -c < "$tmp")"
    if [[ "$max_bytes" -eq 0 || "$size" -le "$max_bytes" ]]; then
      mv -f "$tmp" "$out"
      chmod 0644 "$out"
      printf '  [bg] %s (%dx%d, q=%s, %d B)\n' "${out#"$ROOT_DIR/"}" "$w" "$h" "$q" "$size"
      return 0
    fi
  done

  # Fallback: keep lowest-tried quality and warn
  local final_size
  final_size="$(wc -c < "$tmp")"
  mv -f "$tmp" "$out"
  chmod 0644 "$out"
  printf '  [bg] %s (%dx%d, q=72, %d B) [WARN: exceeds %d B budget]\n' \
    "${out#"$ROOT_DIR/"}" "$w" "$h" "$final_size" "$max_bytes" >&2
}

encode_title_webp() {
  local src="$1"
  local max_w="$2"
  local max_h="$3"
  local out="$4"

  local tmp
  tmp="$(mktemp "${out}.tmp.XXXXXX.webp")"
  trap 'rm -f "${tmp:-}"' RETURN

  magick "$src" \
    -strip \
    -fuzz 2% \
    -trim +repage \
    -filter Lanczos \
    -resize "${max_w}x${max_h}" \
    -quality "$WEBP_QUALITY" \
    -define webp:method=6 \
    -define webp:alpha-quality=95 \
    "$tmp"

  local size
  size="$(wc -c < "$tmp")"
  mv -f "$tmp" "$out"
  chmod 0644 "$out"
  printf '  [title] %s (fit %dx%d, %d B)\n' "${out#"$ROOT_DIR/"}" "$max_w" "$max_h" "$size"
}

echo "Processing backgrounds from ${GEN_BG_DIR#"$ROOT_DIR/"}..."
bg_count=0
for src in "$GEN_BG_DIR"/*.{png,jpg,jpeg,webp,PNG,JPG,JPEG,WEBP}; do
  [[ -f "$src" ]] || continue
  base="$(basename "$src")"
  stem="${base%.*}"

  if [[ "$stem" == *-portrait ]]; then
    scene="${stem%-portrait}"
    encode_bg_webp "$src" 540 960 "$OUT_BG_DIR/${scene}-portrait@1x.webp" 0
    encode_bg_webp "$src" 1080 1920 "$OUT_BG_DIR/${scene}-portrait@2x.webp" "$MAX_BG_2X_BYTES"
  elif [[ "$stem" == *-landscape ]]; then
    scene="${stem%-landscape}"
    encode_bg_webp "$src" 960 540 "$OUT_BG_DIR/${scene}-landscape@1x.webp" 0
    encode_bg_webp "$src" 1920 1080 "$OUT_BG_DIR/${scene}-landscape@2x.webp" "$MAX_BG_2X_BYTES"
  else
    scene="$stem"
    encode_bg_webp "$src" 540 960 "$OUT_BG_DIR/${scene}-portrait@1x.webp" 0
    encode_bg_webp "$src" 1080 1920 "$OUT_BG_DIR/${scene}-portrait@2x.webp" "$MAX_BG_2X_BYTES"
    encode_bg_webp "$src" 960 540 "$OUT_BG_DIR/${scene}-landscape@1x.webp" 0
    encode_bg_webp "$src" 1920 1080 "$OUT_BG_DIR/${scene}-landscape@2x.webp" "$MAX_BG_2X_BYTES"
  fi
  bg_count=$((bg_count + 1))
done
if [[ "$bg_count" -eq 0 ]]; then
  echo "  (no raw backgrounds found)"
fi

echo "Processing title art from ${GEN_TITLE_DIR#"$ROOT_DIR/"}..."
title_count=0
for src in "$GEN_TITLE_DIR"/*.{png,jpg,jpeg,webp,PNG,JPG,JPEG,WEBP}; do
  [[ -f "$src" ]] || continue
  base="$(basename "$src")"
  stem="${base%.*}"
  encode_title_webp "$src" 512 256 "$OUT_TITLE_DIR/${stem}@1x.webp"
  encode_title_webp "$src" 1024 512 "$OUT_TITLE_DIR/${stem}@2x.webp"
  title_count=$((title_count + 1))
done
if [[ "$title_count" -eq 0 ]]; then
  echo "  (no raw title art found)"
fi

sync_svg_dir() {
  local src_dir="$1"
  local out_dir="$2"
  local label="$3"
  local count=0

  for svg in "$src_dir"/*.svg; do
    [[ -f "$svg" ]] || continue
    local name size
    name="$(basename "$svg")"
    size="$(wc -c < "$svg")"
    if grep -qiE '<image|data:image' "$svg"; then
      echo "error: [$label] $name contains embedded raster image" >&2
      exit 1
    fi
    if [[ "$size" -gt 3072 ]]; then
      echo "  [$label] WARN: $name is ${size} B (> 3072 B soft limit)" >&2
    fi
    cp -f "$svg" "$out_dir/$name"
    printf '  [%s] %s (%d B)\n' "$label" "${out_dir#"$ROOT_DIR/"}/$name" "$size"
    count=$((count + 1))
  done

  if [[ "$count" -eq 0 ]]; then
    echo "  (no $label SVGs found)"
  fi
}

echo "Syncing SVGs from ${SCRIPT_DIR#"$ROOT_DIR/"}/svg/..."
sync_svg_dir "$SVG_MECH_DIR" "$OUT_MECH_DIR" "mechanics"
sync_svg_dir "$SVG_UI_DIR" "$OUT_UI_DIR" "ui"

echo "Done."
