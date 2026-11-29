# One command for local checks and CI. CI calls exactly these targets.
.PHONY: ci lint typecheck test build compile compile-check golden-update format

ci: lint typecheck test compile-check

lint:
	npx biome check .

typecheck:
	npx tsc -p tsconfig.json --noEmit

test:
	npx vitest run

compile:
	npx tsx scripts/compile.ts

compile-check:
	npx tsx scripts/compile.ts --check

golden-update:
	UPDATE_GOLDEN=1 npx vitest run compilers

build:
	npx tsc -p tsconfig.build.json

format:
	npx biome format --write .
