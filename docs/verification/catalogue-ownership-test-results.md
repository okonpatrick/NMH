# Catalogue ownership verification receipt

Tested branch: `sprint/month-02-2-d88b9711`

Tested source revision: `a5211d6fd5d4c649ed919fcd8674c52f0fea452d`

This revision is the tested source snapshot. A later evidence/documentation commit may add only verification packaging; it must not be presented as the source revision that produced this run.

## Environment

- Docker Desktop: `4.102.0`
- Docker Engine: `29.10.1`
- Database container: `nmh-postgres-test`
- Container image: `postgres:18`
- PostgreSQL: `18.7`
- Database: disposable `nmh_test` (the database name contains `test`)
- `TEST_DATABASE_URL`: set only in the test process; credentials are intentionally not recorded here

## Commands

From the repository root:

```powershell
node --test --test-concurrency=1 test/database.integration.test.js
node --test --test-concurrency=1
python -m openapi_spec_validator docs/api/openapi.yaml
git diff --check
```

## Results

| Check | Result |
| --- | --- |
| PostgreSQL integration | 1 passed, 0 failed, 0 skipped |
| Full Node suite | 50 passed, 0 failed, 0 skipped |
| OpenAPI validation | `docs/api/openapi.yaml: OK` |
| Whitespace/diff check | passed |

The PostgreSQL run applied migrations `001`–`006` and exercised the database API fixture in the test. No skip is present in this result.

## Review source manifest

The following complete files are part of this branch and are the authoritative source for the claims above:

- Unit, service, and HTTP tests: [test/shops.test.js](../../test/shops.test.js), [test/catalogue.test.js](../../test/catalogue.test.js), [test/authorization.test.js](../../test/authorization.test.js)
- Real PostgreSQL/API integration: [test/database.integration.test.js](../../test/database.integration.test.js)
- HTTP route boundary: [src/http/routes.js](../../src/http/routes.js)
- Shop and catalogue implementations: [src/modules/shops/index.js](../../src/modules/shops/index.js), [src/modules/catalogue/index.js](../../src/modules/catalogue/index.js)
- Published API contract: [docs/api/openapi.yaml](../api/openapi.yaml)
- Verification narrative: [sprint-month-02-2-catalogue-ownership.md](./sprint-month-02-2-catalogue-ownership.md)

The source files and this receipt should be included together when the submitted snapshot is reviewed. This receipt records observed results; it does not replace the linked executable sources.

For snapshot systems that do not expose repository files reliably, the same listed executable tests and implementation sources are packaged as [catalogue-ownership-review-sources.zip](./catalogue-ownership-review-sources.zip). The archive is review packaging; the repository files remain the authoritative versions.
