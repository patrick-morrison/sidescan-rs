#!/bin/bash
set -eu
cd "$(dirname "$0")"
export PATH="$HOME/.cargo/bin:$PATH"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-${TMPDIR:-/tmp}/sl2-tauri-build}"
node build.mjs --desktop
(cd src-tauri && cargo build --release --locked "$@")
contents="SL2 Viewer.app/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources"
cp src-tauri/Info.plist "$contents/Info.plist"
cp src-tauri/icons/icon.icns "$contents/Resources/icon.icns"
cp "$CARGO_TARGET_DIR/release/sl2-viewer" "$contents/MacOS/sl2-viewer.new"
mv "$contents/MacOS/sl2-viewer.new" "$contents/MacOS/sl2-viewer"
codesign --force --sign - --timestamp=none "SL2 Viewer.app"
codesign --verify --deep --strict "SL2 Viewer.app"
du -sh "SL2 Viewer.app"
