.DEFAULT_GOAL := check

# The three check tiers (ADR 0162). The make check-fast steps run in one shell, which stops at the first failure.
# Then scripts/check-lanes.py runs the tests as lanes at the same time: make check runs the tests of the changed area,
# and make check-full runs each test. scripts/check-evidence.sh prints the Check Evidence Line at the end.
.PHONY: check-fast check check-full
BASE ?= origin/main
# More Web test files for make check, for example TESTS="test/browser-source/menu.integration.test.ts".
TESTS ?=
# These node-contract files need the release package, so scripts/check-lanes.py runs them after it builds the package.
CHECK_PACKAGE_CONTRACT_FILES = test/node-contract/protocol-http.integration.test.ts test/node-contract/production-build.test.ts
CHECK_FAST_STEPS = scripts/verify-web-source-guards.sh; \
	cargo fmt --all -- --check; \
	cargo clippy --workspace --all-targets --all-features -- -D warnings; \
	pnpm install --frozen-lockfile; \
	pnpm --dir apps/web run typecheck; \
	pnpm --dir apps/web exec vitest run --project node-contract $(foreach file,$(CHECK_PACKAGE_CONTRACT_FILES),--exclude $(file)); \
	cargo run --quiet --locked -p storyos-contracts -- check; \
	cargo metadata --no-deps --format-version 1 | python3 scripts/verify-workspace-boundaries.py; \
	python3 scripts/verify-transaction-control-receivers.py; \
	python3 scripts/verify-store-test-leads.py; \
	cargo run --quiet --locked -p storyos-literal-guard -- --tracing; \
	git diff --check "$$(git merge-base $(BASE) HEAD)" --

check-fast:
	@scripts/check-evidence.sh $@ sh -exc '$(CHECK_FAST_STEPS)'

check:
	@scripts/check-evidence.sh $@ sh -exc '$(CHECK_FAST_STEPS); \
		python3 scripts/check-lanes.py --changed $(BASE) $(TESTS)'

check-full:
	@scripts/check-evidence.sh $@ sh -exc '$(CHECK_FAST_STEPS); python3 scripts/check-lanes.py --whole'

.PHONY: release-package release-package-linux generate-contracts
# A fresh checkout has no Web dependencies, so the goal installs them and checks the types first.
release-package:
	pnpm install --frozen-lockfile
	pnpm --dir apps/web run typecheck
	python3 scripts/package-release.py

# The same package for Linux x86_64 (ADR 0104). The Rust build and the checks run in containers.
# It is not a step of a check tier, because the build needs many minutes.
release-package-linux:
	pnpm install --frozen-lockfile
	pnpm --dir apps/web run typecheck
	python3 scripts/package-release.py --target linux-x86_64

generate-contracts:
	cargo run --quiet -p storyos-contracts -- generate

.PHONY: verify-personal-instance
# Runs the scripts of deploy/personal-instance/ in an Ubuntu 24.04 container with the Linux package of the commit
# (issue 1855). It builds that package only when its archive is absent. It needs the network for the packages of
# Caddy and of the PostgreSQL client, so it is not a step of make check-full.
verify-personal-instance:
	test -f target/storyos-linux-x86_64-$$(git rev-parse --short=12 HEAD).tar.gz || $(MAKE) release-package-linux
	sh scripts/verify-personal-instance.sh

.PHONY: generate-persistence-catalog
# Rewrites generated/persistence-catalog/ from a new database that the committed migrations activate (ADR 0079).
# The goal packages the release first, so commit the migration change before you run it.
generate-persistence-catalog: release-package
	scripts/dev-postgres.sh with env STORYOS_UPDATE_GENERATED=1 cargo test --locked -p storyos-adapter-postgres --all-features --lib -- --ignored --exact persistence_catalog_tests::the_committed_persistence_catalog_matches_the_activated_schema
