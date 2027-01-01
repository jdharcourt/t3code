#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
src=cloud-agent.mjs
if [[ ! -f "$src" || ! -f cloud-agent.sha256 ]]; then
  echo "Keep the installer, bridge and checksum together in the extracted folder." >&2
  exit 1
fi
expected=$(cat cloud-agent.sha256)
actual=$(shasum -a 256 "$src")
[[ "$expected" == "${actual%% *}" ]] || { echo "Bridge checksum mismatch." >&2; exit 1; }
support="$HOME/Library/Application Support"
dir="$support/Waypost/web"
if [[ ! -f "$dir/$src" ]]; then dir="$support/T3 Code Frontend/web"; fi
dest="$dir/$src"
if [[ ! -f "$dir/index.html" || ! -f "$dest" || -L "$dest" || -L "$dir" ]]; then
  echo "No existing T3 cloud bridge found in the Waypost or T3 Code Frontend folder." >&2
  exit 1
fi
if cmp -s "$src" "$dest"; then echo "This bridge is already installed."; exit 0; fi
backup=$(mktemp -d "$support/T3-bridge-backup.XXXXXXXX")
cp -p "$dest" "$backup/$src"
cmp "$dest" "$backup/$src"
tmp=$(mktemp "$dir/.cloud-agent.XXXXXXXX")
trap 'rm -f "$tmp"' EXIT
cp "$src" "$tmp"
cmp "$src" "$tmp"
mv -f "$tmp" "$dest"
echo "Installed $dest"
echo "Previous bridge saved in $backup"
echo "After active turns finish, quit and reopen T3 to load the update."
