#!/bin/sh
# Pull the built blog from the public `site` branch. No GitHub credentials needed.
# Triggered immediately after pushing `site` via a restricted SSH deploy key,
# with cron (*/10 * * * * /opt/blog/sync.sh) kept as a fallback.
set -eu
DIR=/opt/blog/site
REPO=https://github.com/Waldo0926/waldo0926.github.io.git
LOCK=/tmp/blog-sync.lock

if command -v flock >/dev/null 2>&1; then
  exec 9>"$LOCK"
  flock -n 9 || exit 0
fi

if [ ! -d "$DIR/.git" ]; then
  git clone --depth 1 --branch site "$REPO" "$DIR"
  exit 0
fi

LOCAL_SHA=$(git -C "$DIR" rev-parse HEAD 2>/dev/null || true)
REMOTE_SHA=$(git ls-remote --heads "$REPO" site 2>/dev/null | awk 'NR==1 { print $1 }' || true)
if [ -n "$LOCAL_SHA" ] && [ -n "$REMOTE_SHA" ] && [ "$LOCAL_SHA" = "$REMOTE_SHA" ]; then
  exit 0
fi

git -C "$DIR" fetch --depth 1 --quiet origin site
git -C "$DIR" reset --hard --quiet FETCH_HEAD
