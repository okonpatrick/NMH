# Catalogue ownership verification receipt

Branch: `sprint/month-02-2-d88b9711`

The commit and archive SHA-256 for the complete review snapshot are recorded
by `docs/verification/nmh-verification-sources.sha256.txt` after the changes
are committed. Run `npm run verification:package` from the clean branch HEAD;
the ZIP contains all tracked source files, including unchanged test sources.

## Environment and commands

- Windows; Node.js `v22.19.0`; npm `11.6.1`.
- `TEST_DATABASE_URL` is unset. `npm run test:db:up` cannot run because Docker
  is unavailable, and the local PostgreSQL port is not listening.

Commands executed from the repository root:

```powershell
node --test --test-concurrency=1 test/catalogue.test.js test/authorization.test.js test/openapi-contract.test.js test/database.integration.test.js
npm test
python -m openapi_spec_validator docs/api/openapi.yaml
git diff --check
```

## Results

| Check | Result |
| --- | --- |
| Focused catalogue, authorization, OpenAPI, and integration test files | 12 passed, 0 failed, 1 skipped |
| Full Node suite | TAP: 51 passed, 0 failed, 1 skipped; process exit status 1 |
| OpenAPI validation | `docs/api/openapi.yaml: OK` |
| Whitespace/diff check | passed |
| Live PostgreSQL integration | Not run; the database test is skipped without `TEST_DATABASE_URL` |

The aggregate Node runner exit status is anomalous: all TAP cases report
success or skip, and each of the 10 discovered test files passes when run
individually (with the database test skipped). This status remains unresolved
and is not reported as a successful full-suite command.

The PostgreSQL integration evidence is also incomplete in this environment.
`npm run test:db:up` reported that `docker` is not recognized. No database URL
was available, so no migration-backed result is claimed here. Use the
dedicated test database procedure in the [runbook](../operations/identity-authorization-runbook.md)
and replace this section with the current result once it has run.

## Complete source coverage

The review archive must be attached with its matching manifest and commit.
`git archive` includes complete tracked files rather than excerpts, including:

- [Shop unit and HTTP API tests](../../test/shops.test.js)
- [Catalogue unit and HTTP API tests](../../test/catalogue.test.js)
- [Authorization policy tests](../../test/authorization.test.js)
- [PostgreSQL integration tests](../../test/database.integration.test.js)
- [OpenAPI route and title-contract test](../../test/openapi-contract.test.js)
- [Shop and catalogue implementation](../../src/modules/shops/index.js), [catalogue implementation](../../src/modules/catalogue/index.js), and [API specification](../api/openapi.yaml)

The linked repository sources are authoritative. The archive manifest identifies
the exact committed HEAD and the SHA-256 of the full source snapshot.
