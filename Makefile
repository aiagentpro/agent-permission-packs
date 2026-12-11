# One command for local checks and CI. CI calls exactly these targets.
.PHONY: ci lint typecheck test build compile compile-check readme readme-check site contributors-check parity golden-update format

ci: lint typecheck test compile-check readme-check contributors-check parity

lint:
	npx biome check .

typecheck:
	npx tsc -p tsconfig.json --noEmit

test:
	npx vitest run

compile:
	npx tsx tools/scripts/compile.ts

compile-check:
	npx tsx tools/scripts/compile.ts --check

readme:
	npx tsx tools/scripts/readme.ts

readme-check:
	npx tsx tools/scripts/readme.ts --check

site:
	npx tsx tools/scripts/site.ts

contributors-check:
	npx tsx tools/scripts/check-contributors.ts

parity:
	npx tsx tools/scripts/parity.ts

golden-update:
	UPDATE_GOLDEN=1 npx vitest run src/compilers

build:
	npx tsc -p tsconfig.build.json

format:
	npx biome format --write .
