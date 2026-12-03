#!/bin/zsh
set -euo pipefail

reviewer_dir="${0:A:h:h}"
label="local.github-reviewer"
plist="$HOME/Library/LaunchAgents/$label.plist"
log_dir="$HOME/Library/Logs/github-reviewer"
launcher="$HOME/.local/bin/github-reviewer-launcher"
env_file="$HOME/.config/github-reviewer/reviewer.env"
domain="gui/$(id -u)"

if [[ ! -f "$env_file" ]]; then
  print -r -- "missing $env_file; copy reviewer.env.example there and fill it in first" >&2
  exit 78
fi

if [[ ! -d "$reviewer_dir/node_modules" ]]; then
  npm ci --prefix "$reviewer_dir"
fi
if [[ ! -d "$reviewer_dir/.runtime/node_modules" ]]; then
  npm ci --prefix "$reviewer_dir/.runtime"
fi

mkdir -p "$log_dir" "${plist:h}" "${launcher:h}"
cp "$reviewer_dir/run-github-reviewer.sh" "$launcher"
chmod +x "$launcher"
cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$label</string>
  <key>ProgramArguments</key>
  <array>
    <string>$launcher</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>GITHUB_REVIEWER_DIR</key>
    <string>$reviewer_dir</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>30</integer>
  <key>StandardOutPath</key>
  <string>$log_dir/out.log</string>
  <key>StandardErrorPath</key>
  <string>$log_dir/err.log</string>
</dict>
</plist>
PLIST

if launchctl print "$domain/$label" >/dev/null 2>&1; then
  launchctl bootout "$domain/$label"
  while launchctl print "$domain/$label" >/dev/null 2>&1; do
    sleep 1
  done
fi
launchctl bootstrap "$domain" "$plist"
print -r -- "started $label from $reviewer_dir"
