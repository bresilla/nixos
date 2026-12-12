SHELL := /bin/sh
HIVE ?= hive.netbird
HIVE_ROOT ?= /home/bresilla/shared-ui

.PHONY: build dev bun-test hive-stage hive-build

build:
	nix-build tests/package.nix --out-link result

dev:
	bun dev/preview.ts

bun-test: build
	SITE_UI=$(CURDIR)/result bun test tests/ui.test.ts

hive-stage:
	ssh $(HIVE) 'test -f $(HIVE_ROOT)/candidate/flake.lock'
	set -e; for service in bank cast cert gate info silo veco warp apps lib ui; do rsync -a --delete --exclude artifacts --exclude result --exclude 'result-*' --exclude __pycache__ ../$$service $(HIVE):$(HIVE_ROOT)/candidate/services/; done

hive-build: hive-stage
	ssh $(HIVE) 'nix build path:$(HIVE_ROOT)/candidate\#nixosConfigurations.hive.config.system.build.toplevel --no-update-lock-file --no-write-lock-file --out-link $(HIVE_ROOT)/result --print-out-paths'
