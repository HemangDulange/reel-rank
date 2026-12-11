# Reel Rank v2: one entry point for humans and CI.
SHELL := /bin/bash
PY ?= python3
VENV := .venv
VPY := $(VENV)/bin/python
WEB := web

.PHONY: install install-web install-py test test-web test-py e2e lint dev dev-web dev-api bench clean

install: install-web install-py

install-web:
	cd $(WEB) && npm ci --no-fund --no-audit

install-py:
	@if [ -f api/requirements.txt ]; then \
		$(PY) -m venv $(VENV) && $(VPY) -m pip install -q --upgrade pip && \
		$(VPY) -m pip install -q -r api/requirements.txt -r api/requirements-dev.txt; \
	else echo "no Python packages yet"; fi

test: test-web test-py

test-web:
	cd $(WEB) && npx tsc --noEmit && npx vitest run

test-py:
	@if [ -d api ]; then $(VPY) -m pytest -q; else echo "no Python tests yet"; fi

e2e:
	cd $(WEB) && npx playwright test

lint:
	cd $(WEB) && npx tsc --noEmit
	@if [ -d api ]; then $(VPY) -m ruff check . && $(VPY) -m ruff format --check .; fi

dev:
	@if [ -d api ]; then $(MAKE) -j2 dev-api dev-web; else cd $(WEB) && VITE_TMDB_MOCK=1 npx vite; fi

dev-web:
	cd $(WEB) && npx vite

dev-api:
	$(VPY) -m uvicorn api.app.main:app --reload --port 8000

bench:
	@if [ -d bench ] && ls bench/*.py >/dev/null 2>&1; then for f in bench/*.py; do echo "== $$f"; $(VPY) $$f || exit 1; done; else echo "no benchmarks yet"; fi

clean:
	rm -rf $(WEB)/dist $(WEB)/dist-e2e $(WEB)/test-results .pytest_cache .ruff_cache
