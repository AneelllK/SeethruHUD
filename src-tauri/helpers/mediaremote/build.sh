#!/bin/sh
# Builds the MediaRemote adapter helper from the vendored sources in this directory.
# Output: build/libMediaRemoteAdapter.dylib (universal arm64 + x86_64, ad-hoc signed).
# Needs only the Command Line Tools (clang + SDK); no CMake, no Xcode, no network.
# Called by src-tauri/build.rs; safe to run by hand. Skips the work when up to date.
set -eu
cd "$(dirname "$0")"

OUT=build
LIB="$OUT/libMediaRemoteAdapter.dylib"
SOURCES="src/adapter/env.m src/adapter/get.m src/adapter/globals.m src/adapter/keys.m
 src/adapter/now_playing.m src/adapter/repeat.m src/adapter/seek.m src/adapter/send.m
 src/adapter/shuffle.m src/adapter/speed.m src/adapter/stream.m
 src/private/MediaRemote.m src/utility/Debounce.m src/utility/helpers.m"

if [ -f "$LIB" ] && [ -z "$(find src include build.sh -type f -newer "$LIB" 2>/dev/null | head -n 1)" ]; then
  exit 0
fi

mkdir -p "$OUT"
# shellcheck disable=SC2086
/usr/bin/clang -dynamiclib -fobjc-arc -fvisibility=default -O2 \
  -mmacosx-version-min=14.2 -arch arm64 -arch x86_64 \
  -Iinclude -Isrc $SOURCES \
  -framework Foundation -framework AppKit -framework UniformTypeIdentifiers \
  -install_name @rpath/libMediaRemoteAdapter.dylib \
  -o "$LIB"
/usr/bin/codesign --force --sign - "$LIB"
