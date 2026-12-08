# Summary-budget contract fixtures (E03-D.1, R12)

Language-neutral, machine-readable fixtures for the `report.summaryBudget`
contract. The file `cases.json` is data-only: it contains no prose inside the
contract objects themselves. Every field inside `extension` is a schema field
with a fixed enum value (`policy`, `status`, `unit`) or a number, so the
fixtures assert the contract in a language-neutral way. Case-level keys such as
`name`, `category` and `semanticSample` are consumed by this harness only.

## Coverage

| category          | case                                                            | reader result |
|-------------------|-----------------------------------------------------------------|---------------|
| valid             | `valid-within-budget`                                           | `valid`       |
| infeasible        | `valid-infeasible-may-exceed-maxima` (contract permits exceeding | `valid`     |
|                   | the maxima when infeasible)                                     |               |
| non-bmp           | `non-bmp-counted-in-utf16-code-units`                           | `valid`       |
| malformed         | `malformed-section-sums-mismatch`                               | `malformed`   |
| status-integrity  | `status-integrity-total-chars-contradicts-within-budget`        | `malformed`   |
| status-integrity  | `status-integrity-semantic-chars-contradicts-within-budget`     | `malformed`   |
| missing           | `missing-report-extension`                                      | `missing`     |
| unknown-version   | `unknown-schema-version`                                        | `unknown-version` |
| legacy            | `legacy-null-limits-valid` (null limits / dropped units remain   | `valid`     |
| legacy            | unknown, never silently coerced to zero)                        |               |
| legacy            | `legacy-unknown-limits-within-budget-valid`                     | `valid`       |

## UTF-16 accounting convention

`semanticSample` pins the measurement unit: `extension.semanticChars` must
equal `semanticSample.length` (JavaScript UTF-16 code units). For the fixture
sample of five 🚀 plus `ok` that is `5 * 2 + 2 = 12` — not 7 code points and
not 20 UTF-8 bytes. The test recomputes this from the sample, so a future
switch to another unit breaks the suite.

## Report emission rule

Each case also pins `buildCompactionReport` behaviour: the extension is
emitted into `report.summaryBudget` only when the strict reader returns
`valid` **and** `totalChars === reportSummaryChars`. `missing`,
`unknown-version`, and every `malformed`/status-integrity case are never
emitted — readers never see a contradictory report.