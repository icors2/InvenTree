# Shell environment for Chris O'Neal's InvenTree fork (SQLite dev, no Postgres/Redis).
# Source from repo root:  source .cursor/cloud-env.sh

# Resolve repo root (this file lives in .cursor/)
if [[ -n "${BASH_SOURCE[0]:-}" ]]; then
  _CURSOR_ENV_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
else
  _CURSOR_ENV_DIR="$(cd "$(dirname "$0")" && pwd)"
fi
export INVENTREE_REPO_ROOT="$(cd "${_CURSOR_ENV_DIR}/.." && pwd)"
unset _CURSOR_ENV_DIR

export INVENTREE_DATA_DIR="${INVENTREE_REPO_ROOT}/dev"
mkdir -p \
  "${INVENTREE_DATA_DIR}" \
  "${INVENTREE_DATA_DIR}/media" \
  "${INVENTREE_DATA_DIR}/static" \
  "${INVENTREE_DATA_DIR}/backup" \
  "${INVENTREE_REPO_ROOT}/config"

export INVENTREE_DB_ENGINE=sqlite3
export INVENTREE_DB_NAME="${INVENTREE_DATA_DIR}/database.sqlite3"
export INVENTREE_MEDIA_ROOT="${INVENTREE_DATA_DIR}/media"
export INVENTREE_STATIC_ROOT="${INVENTREE_DATA_DIR}/static"
export INVENTREE_BACKUP_DIR="${INVENTREE_DATA_DIR}/backup"
export INVENTREE_DEBUG=True
export INVENTREE_SITE_URL=http://localhost:8000
export INVENTREE_CORS_ORIGIN_ALLOW_ALL=True
export INVENTREE_PLUGINS_ENABLED=True

# Prefer project venv when present (install.sh creates dev/venv)
if [[ -f "${INVENTREE_DATA_DIR}/venv/bin/activate" ]]; then
  # shellcheck disable=SC1091
  source "${INVENTREE_DATA_DIR}/venv/bin/activate"
fi

export PATH="${INVENTREE_DATA_DIR}/venv/bin:${PATH}"
