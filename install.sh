#!/usr/bin/env bash
# Links extension/ into Firefox's own extension folder, where Arch's build needs no signature.
#   ./install.sh                  install
#   ./install.sh --remove-vimium  install, then take Vimium out of every Firefox profile
#   ./install.sh --match-times    run after changing manifest.json or the files directly beside it
#   ./install.sh --uninstall      remove the link
set -euo pipefail

here="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
dir="${FIREFOX_DIR:-/usr/lib/firefox}/browser/extensions"
link="$dir/searcher@local"
sudo="sudo"
[ -w "${FIREFOX_DIR:-/usr/lib/firefox}" ] && sudo=""

# At startup Firefox compares the folder's modified time with manifest.json's. If they differ, it
# reloads the extension on every launch, so make them the same.
match_times() { touch -r "$here/extension/manifest.json" "$here/extension"; }

if [ "${1:-}" = "--match-times" ]; then
  match_times
  exit
fi

if [ "${1:-}" = "--uninstall" ]; then
  [ -L "$link" ] && $sudo rm "$link"
  echo "Removed. Quit Firefox (Ctrl+Q) and start it again."
  exit
fi

$sudo mkdir -p "$dir"
$sudo ln -sfn "$here/extension" "$link"
echo "Linked $link -> $here/extension"
match_times

if [ "${1:-}" = "--remove-vimium" ]; then
  xpi='{d7742d87-e61d-4b78-b8a1-b469842139fa}.xpi'
  backup="${XDG_DATA_HOME:-$HOME/.local/share}/searcher/removed"
  shopt -s nullglob
  for f in "${FIREFOX_PROFILES:-${XDG_CONFIG_HOME:-$HOME/.config}/mozilla/firefox}"/*/extensions/"$xpi" \
    "$HOME"/.mozilla/firefox/*/extensions/"$xpi"; do
    # Moved, not deleted: put it back to have Vimium again.
    mkdir -p "$backup"
    mv "$f" "$backup/$(basename "$(dirname "$(dirname "$f")")")-vimium.xpi"
    echo "Moved Vimium to $backup"
  done
fi

echo "Now quit Firefox with Ctrl+Q and start it again, twice: it may find the extension on the first"
echo "start and run it only from the second. It then asks once for access to all sites."
echo "Closing a window isn't enough while another is open, on any virtual desktop."
if pid=$(pgrep -xo firefox); then
  echo "Firefox is running now (process $pid, started $(ps -o lstart= -p "$pid"))."
  echo "If this still prints the same process after restarting, it hasn't quit: pgrep -xo firefox"
fi
