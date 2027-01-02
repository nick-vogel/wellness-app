# e2e scan fixtures

NOT recorded responses. These are the synthetic Open Food Facts products the
Playwright specs drive, one file per barcode, served by `POST /api/scan` when
`WELLNESS_SCAN_FIXTURE_DIR` points here (`playwright.config.ts` sets it).

They live apart from `../openfoodfacts/`, which holds REAL recorded responses
that the unit tests assert against. Mixing the two would let an invented product
answer a test whose whole value is that the data is real.

A barcode with no file here is served as a MISS, which is what Open Food Facts
answers for an unknown barcode: HTTP 404 with `status: 0`.
