# Agent handoff — Chris O'Neal InvenTree fork

This document orients **human developers and AI agents** (Cursor cloud agents, local agents, or other automation) working in **https://github.com/icors2/InvenTree** (`master`). It is specific to this fork; upstream is **https://github.com/inventree/InvenTree**.

**Do not commit secrets, internal hostnames, company part numbers, or private BOM data** — this repository is public.

---

## Repository layout

| Path | Purpose |
|------|---------|
| `src/backend/InvenTree/` | Django project root (`manage.py` lives here) |
| `src/backend/requirements*.txt` | Locked production/dev Python deps (edit `.in` files; pre-commit compiles) |
| `src/frontend/` | React 19 + Mantine + Vite SPA (`yarn`, Playwright tests in `tests/`) |
| `docs/docs/` | User/developer documentation sources (Zensical/MkDocs) |
| `tasks.py` | Invoke task runner — primary CLI for setup, migrate, test, servers |
| `config/` | Local install config (gitignored contents except `README`; see `config/README`) |
| `dev/` | Local runtime data: SQLite DB, venv, static/media (gitignored) |
| `.devcontainer/` | VS Code devcontainer (PostgreSQL + Redis); **not** used by Cursor cloud setup |
| `.cursor/` | Cursor cloud agent environment (`environment.json`, install/start scripts) |
| `contrib/` | Packaging, containers, installers |

Backend and frontend are **independent toolchains**. Know which layer you are changing before running lint or tests.

---

## Local / agent setup (SQLite)

The **recommended path for agents and lightweight dev** is SQLite with Django’s development server — no Postgres or Redis required. Django-Q uses the ORM broker by default.

### Prerequisites

- **Python 3.12** (matches CI and `.devcontainer/Dockerfile`)
- **Node.js 22+** and **Yarn 1.x** for frontend work
- **Invoke** tasks (installed into `dev/venv` by setup scripts)

### One-time bootstrap

From the repository root:

```bash
# Cloud agents run this automatically via .cursor/environment.json
bash .cursor/install.sh
```

Manual equivalent:

```bash
source .cursor/cloud-env.sh    # exports SQLite paths under dev/
python3 -m venv dev/venv --upgrade-deps
source dev/venv/bin/activate
pip install -U invoke Pillow
invoke dev.setup-dev
invoke update --skip-backup --no-frontend --no-backend --skip-static
invoke int.frontend-install
invoke migrate --detect
```

Create an admin user when you need to log in:

```bash
source .cursor/cloud-env.sh
invoke superuser
```

### Run services

```bash
source .cursor/cloud-env.sh

# Terminal 1 — Django (port 8000)
invoke dev.server -a 0.0.0.0:8000

# Terminal 2 — Vite HMR (port 5173), when editing frontend
invoke dev.frontend-server

# Terminal 3 — background worker (pricing, scheduled tasks, post-import validation)
invoke worker
```

Health check (no worker required for the HTTP probe):

```bash
invoke server-health -a http://127.0.0.1:8000
```

### Build frontend (optional)

```bash
source .cursor/cloud-env.sh
invoke int.frontend-build    # production bundle into backend static tree
# or full compile pipeline:
invoke int.frontend-compile
```

### Backend tests

Always prefer `--keepdb` for speed (reuses the test database):

```bash
source .cursor/cloud-env.sh
invoke dev.test --keepdb --runtest=users.test_api.UserAPITests.test_api_url
invoke dev.test --keepdb --runtest=company.test_api
invoke dev.test --keepdb --coverage
```

Migration tests need a fresh DB — do **not** use `--keepdb`:

```bash
invoke dev.test --migrations
```

Frontend E2E (Playwright) starts its own servers; see `CONTRIBUTING.md`.

### Environment variables

`.cursor/cloud-env.sh` sets SQLite and data paths under `dev/`. Override via the same `INVENTREE_*` variables documented in `docs/docs/start/config.md`. Environment variables take precedence over `config/config.yaml`.

---

## Cursor cloud agents

- **Configuration:** `.cursor/environment.json` runs `bash .cursor/install.sh` on environment build and `bash .cursor/start.sh` on agent boot (Django on `0.0.0.0:8000`).
- **Data directory:** `dev/` (venv, SQLite file, static/media) — ephemeral on cloud VMs except what the environment snapshot caches after `install`.
- **Branching:** Create a branch per task, e.g. `cursor/<short-description>-50cb`.
- **Pull requests:** Open PRs against **`icors2/InvenTree` `master`**, not upstream `inventree/InvenTree`.
- **Upstream:** Periodically merge or rebase from `inventree/InvenTree` to pick up security fixes; resolve conflicts in a dedicated sync PR when possible.
- **Scope:** Prefer tooling/docs-only PRs unless the task explicitly changes application code. Follow `AGENTS.md` / `CONTRIBUTING.md` (no AI-opened issues; human review expected before merge).

---

## Invoke cheat sheet

Run `invoke --list` and `invoke --help <task>` for full detail.

| Task | Use |
|------|-----|
| `invoke dev.setup-dev` | Venv deps + `prek` git hooks |
| `invoke update` | Full install, backup, migrate, static/frontend (production-like) |
| `invoke migrate --detect` | Apply migrations; create new ones when models changed |
| `invoke dev.server` | Django dev server |
| `invoke dev.frontend-server` | Vite dev server |
| `invoke worker` | Django-Q2 cluster |
| `invoke dev.test --keepdb` | Backend unit tests |
| `invoke int.frontend-install` | `yarn install` |
| `invoke int.frontend-build` | Production frontend build |
| `invoke version` | Installed/version diagnostics |
| `invoke dev.setup-test` | Clone demo dataset (heavy; needs network) |

Invoke namespace syntax uses hyphens on the CLI (`dev.setup-dev`, `int.frontend-build`).

---

## Coding conventions and lint

Defined in **`CONTRIBUTING.md`** (authoritative). Summary:

- **Python:** Ruff lint + format (`ruff check` / `ruff format` on `src/backend/`), Google docstrings, `ty` for types.
- **Templates:** djLint.
- **Frontend:** Biome (`yarn biome check` in `src/frontend/`).
- **Git hooks:** `prek` (installed by `invoke dev.setup-dev`) runs pre-commit checks — do not skip intentionally.
- **Dependencies:** Edit `src/backend/requirements.in` or `requirements-dev.in`; let pre-commit regenerate locked `.txt` files.

Security reports: see `SECURITY.md` and `docs/docs/concepts/threat_model.md`.

---

## Chris's deployment (generic)

Chris runs a **self-hosted development instance** on a **home-lab Debian VM** (details intentionally omitted from the repo).

| Component | Pattern |
|-----------|---------|
| Database | **SQLite** (single-file, suitable for solo/low-concurrency dev) |
| Web service | **systemd user unit** `inventree-dev` — Django dev server via `invoke dev.server -a 0.0.0.0:8000` |
| Worker | **systemd user unit** `inventree-worker` — `invoke worker` for Django-Q background tasks |
| BOM data | Bulk manufacturing BOM (assemblies, piece parts, hardware, raw material) imported via an **external, idempotent script** outside this repo, matching parts by **IPN** |

### InvenTree rules that matter for BOM import

1. **BOM cycles are forbidden** — circular assembly references fail validation; structure imports must be acyclic.
2. **Bulk imports often bypass model `save()` hooks** — pricing updates, BOM validation, and related signals may not run during import; run **`invoke worker`** and/or trigger normal API/worker flows so pricing and BOM checks complete.
3. **SQLite concurrency** — one writer at a time; avoid heavy parallel writes against the same DB (see `docs/docs/concepts/concurrency.md`).

Production-style installs would use PostgreSQL and separate static/media storage; that is **not** required for agent development in this fork.

---

## Shop floor placard barcodes (cycle counts)

Builtin barcode plugin for the mobile stock app and web scanner when scanning paper placards on the shop floor.

| Item | Value |
|------|--------|
| Plugin name | `ShopFloorBarcodePlugin` |
| Plugin slug | `shopfloorbarcode` |
| Code | `src/backend/InvenTree/plugin/builtin/barcodes/shop_floor_barcode.py` |
| Pip package (optional) | `contrib/plugins/inventree-shop-floor-barcodes/` |

### Enable on a dev instance

1. Ensure plugin support is on (`INVENTREE_PLUGINS_ENABLED=True` in `.cursor/cloud-env.sh`, or `plugins_enabled: True` in config).
2. Restart Django (and `invoke worker` if running).
3. In the admin UI, open **Plugin Config** and confirm **Shop Floor Placard Barcodes** (`shopfloorbarcode`) is active (builtin plugins load automatically; toggle off/on if you change settings).
4. Optional: under plugin settings, set **Order reference regex** (default `^[A-Z]{2,8}\d{7}-\d{3}-\d{2,4}$`). The entire trimmed scan must fully match.

No extra barcode global settings are required beyond normal InvenTree barcode support.

### Scan behaviour

POST `{"barcode": "<scan>"}` to `/api/barcode/scan/` (same as other barcode plugins).

- **Part placard** (barcode equals a Part **IPN**, case-insensitive, trimmed): response includes a normal `part` object (same shape as other part matches) so clients can navigate to the part.
- **Order placard** (matches the order regex): response includes `order_ref` (full barcode string), `match_type: "order_ref"`, and `success`. There is no `part` / `stockitem` key.
- **Location label** (trimmed scan equals a `StockLocation.name`, case-insensitive, unique): response includes a normal `stocklocation` object (same shape as other location matches). Ambiguous name matches return an `error`.

Example order scan response fields:

```json
{
  "order_ref": "FAB0018526-003-0102",
  "match_type": "order_ref",
  "success": "Recognized order reference barcode",
  "plugin": "ShopFloorBarcodePlugin",
  "barcode_data": "FAB0018526-003-0102",
  "barcode_hash": "..."
}
```

### Mobile app: store MO/SO on stock

Store the full order barcode on the **StockItem** metadata key `order_ref` (string).

The core API already supports this; permission is **`stock.change`** (stock adjustment / change role).

```http
PATCH /api/stock/<stock_item_pk>/metadata/
Content-Type: application/json

{
  "metadata": {
    "order_ref": "FAB0018526-003-0102"
  }
}
```

`metadata` is merged with existing keys on PATCH/PUT. Read with `GET /api/stock/<pk>/metadata/` or from the stock item detail payload when metadata is exposed.

### Tests

```bash
source .cursor/cloud-env.sh
invoke dev.test --keepdb --runtest=plugin.builtin.barcodes.test_shop_floor_barcode
```

### Pip install (outside this tree)

See `contrib/plugins/inventree-shop-floor-barcodes/README.md`.

---

## Open questions / next steps (suggestions)

- **BOM import tooling:** First-class plugin or documented `invoke`/management-command wrapper around the external IPN-based import, with worker-triggered validation passes.
- **Upstream sync:** Regular merge policy from `inventree/InvenTree`, with a checklist for breaking API/migration changes.
- **Worker in cloud agents:** Optional `start.sh` tmux session for `invoke worker` when tasks need background processing.
- **Plugin test parity:** CI enables `INVENTREE_PLUGINS_ENABLED`; cloud env enables plugins — document which test modules require the sample plugin.
- **Chris production path:** Whether dev SQLite + systemd pattern will move to PostgreSQL for multi-user use (out of scope for public repo docs).

---

## Quick links

- [CONTRIBUTING.md](CONTRIBUTING.md) — setup, tests, style
- [SECURITY.md](SECURITY.md)
- [Config reference](docs/docs/start/config.md)
- [SQLite limitations](docs/docs/start/processes.md#sqlite-limitations)
