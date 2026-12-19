WASM_TARGET := wasm32-unknown-unknown
WASM_OUT := web/src/wasm-pkg

.PHONY: wasm dev test build serve check-all

wasm:
	cargo build -p sort-engine --target $(WASM_TARGET) --release
	wasm-bindgen --target web --out-dir $(WASM_OUT) target/$(WASM_TARGET)/release/sort_engine.wasm

dev: wasm
	cd web && npm run dev

test:
	cargo test --workspace
	if [ -f web/package.json ]; then cd web && npm test; fi

check-all:
	cargo run --release -p sort-engine --example check_all

build: wasm
	cd web && npm run build
	cargo build --release -p sort-server

serve:
	cargo run --release -p sort-server
