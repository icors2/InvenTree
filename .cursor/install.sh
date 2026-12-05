#!/usr/bin/env bash
# Cursor Cloud Agent — one-time (idempotent) repository bootstrap.
# Installs system + Python + frontend deps, SQLite data dirs, migrations.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "${REPO_ROOT}"

# shellcheck disable=SC1091
source "${REPO_ROOT}/.cursor/cloud-env.sh"

echo "==> InvenTree cloud install (repo: ${REPO_ROOT})"

install_apt_if_missing() {
  local missing=()
  for pkg in "$@"; do
    if ! dpkg-query -W -f='${Status}' "${pkg}" 2>/dev/null | grep -q "ok installed"; then
      missing+=("${pkg}")
    fi
  done
  if ((${#missing[@]})); then
    echo "==> Installing apt packages: ${missing[*]}"
    sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq
    sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "${missing[@]}"
  fi
}

# Match .devcontainer/Dockerfile system dependencies used for backend + WeasyPrint.
install_apt_if_missing \
  python3-dev python3-venv \
  libldap2-dev libsasl2-dev \
  libpango-1.0-0 libcairo2 \
  poppler-utils

# Node 22 + Yarn are expected on Cursor cloud images; ensure yarn exists.
if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: node is not available. Cloud images should provide Node 22+." >&2
  exit 1
fi
if ! command -v yarn >/dev/null 2>&1; then
  echo "==> Installing yarn via npm"
  sudo npm install -g yarn
fi

echo "==> Python $(python3 --version), Node $(node --version), Yarn $(yarn --version)"

if [[ ! -d "${INVENTREE_DATA_DIR}/venv" ]]; then
  echo "==> Creating virtualenv at dev/venv"
  python3 -m venv "${INVENTREE_DATA_DIR}/venv" --upgrade-deps
fi

# shellcheck disable=SC1091
source "${INVENTREE_DATA_DIR}/venv/bin/activate"

pip install --disable-pip-version-check -U pip setuptools wheel
pip install --disable-pip-version-check -U invoke Pillow

echo "==> invoke dev.setup-dev"
invoke dev.setup-dev

echo "==> Database migrations (SQLite)"
invoke update --skip-backup --no-frontend --no-backend --skip-static

echo "==> Frontend package install (yarn)"
invoke int.frontend-install

echo "==> Cloud install finished"
