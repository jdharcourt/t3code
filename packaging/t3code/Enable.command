#!/bin/bash
set -eu
cd "$(dirname "$0")"
/usr/bin/osascript -e 'display dialog "Trust future GitHub Actions releases from jdharcourt/t3code? This adds a login item that checks every five minutes and replaces your custom frontend and cloud bridge. Updates run with T3 permissions and reload open windows. Use Disable.command to stop." buttons {"Cancel", "Enable"} default button "Cancel" cancel button "Cancel"'
exec python3 -I automatic.py enable
