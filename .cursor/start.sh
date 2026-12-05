#!/usr/bin/env bash
# Cursor Cloud Agent — start Django dev server on boot (SQLite, no worker).
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "${REPO_ROOT}"

# shellcheck disable=SC1091
source "${REPO_ROOT}/.cursor/cloud-env.sh"

if [[ ! -d "${INVENTREE_DATA_DIR}/venv" ]]; then
  echo "Missing dev/venv — run .cursor/install.sh first" >&2
  exit 1
fi

# shellcheck disable=SC1091
source "${INVENTREE_DATA_DIR}/venv/bin/activate"

echo "==> Waiting for database"
invoke wait

echo "==> Starting Django dev server on 0.0.0.0:8000"
exec invoke dev.server -a 0.0.0.0:8000 --no-threading
