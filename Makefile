# One command for local checks and CI. CI calls exactly these targets.
.PHONY: ci lint typecheck test build compile format

ci: lint typecheck test

lint:
	npx biome check .

typecheck:
	npx tsc -p tsconfig.json --noEmit

test:
	npx vitest run

build:
	npx tsc -p tsconfig.build.json

format:
	npx biome format --write .
