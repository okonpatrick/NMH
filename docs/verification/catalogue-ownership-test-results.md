# Catalogue ownership verification receipt

Tested branch: `sprint/month-02-2-d88b9711`

Tested source revision: `f1ec8d3bf7b1692147e3b06818a49336cec83448`

Reviewed head: `86ed78c7161625d16a6629a722b1e08801c6cc06`

The relevant test, route, service, and OpenAPI source files are unchanged between the tested source revision and the reviewed head. `git diff f1ec8d3..86ed78c -- test/shops.test.js test/catalogue.test.js test/authorization.test.js test/database.integration.test.js src/http/routes.js src/modules/shops/index.js src/modules/catalogue/index.js docs/api/openapi.yaml` has no output.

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

The source files and this receipt should be included together when the submitted snapshot is reviewed. This receipt records observed results; it does not replace the linked executable sources. The complete executable files are UTF-8 text already tracked by this repository, and should be included directly rather than represented by a binary archive.

## Review source identity

At the reviewed head, the authoritative source files have these SHA-256 hashes:

| SHA-256 | File |
| --- | --- |
| `6650571c6684dec69d524ef92f3e72845c73e0adc5b7ddf91e1fdc549ec137ed` | `test/shops.test.js` |
| `1696b127392114a2393e527ce11c8f56626d14ba735eff09aac6363fb162f85c` | `test/catalogue.test.js` |
| `6a65a7b3719cd54e7e7735bd012cad69de130178542d44a259f0372e637914a9` | `test/authorization.test.js` |
| `d7efbfc13f58875fad6bbba56d3ddb97744c2288c6bb32cbe87bd7cece0b69bd` | `test/database.integration.test.js` |
| `52e91459cae263d08de3e53c540689aa769d0124e4618a489add40e3827f973a` | `src/http/routes.js` |
| `ab0eb6226dde0e979db8b4de41fd184869e2caeb0a6389af44b0e49b80747921` | `src/modules/shops/index.js` |
| `0cfa6eba903f619ccda6efcf532763acbabdd4b75ddfabd7525546684f419df8` | `src/modules/catalogue/index.js` |
| `4446dd41d0b1930a669029f93ebfb2b92c9fe0a3b3e73f05f36832f5b99a143a` | `docs/api/openapi.yaml` |

Complete files on GitHub: [tests and routes](https://github.com/okonpatrick/NMH/tree/86ed78c7161625d16a6629a722b1e08801c6cc06), [OpenAPI](https://github.com/okonpatrick/NMH/blob/86ed78c7161625d16a6629a722b1e08801c6cc06/docs/api/openapi.yaml).
