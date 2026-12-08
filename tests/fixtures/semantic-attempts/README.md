# Shared semanticAttempts contract fixtures (E03-B/C.1 R09)

`cases.json` in this directory is the language-neutral reference for the
`details.report.semanticAttempts` extension of the compaction report
(`docs/lim-evaluation-contract.md`, revision 1). It is designed to be
consumed independently by:

- the TypeScript reader (`src/core/compaction-report.ts`, used by
  `tests/semantic-contract-fixtures.test.ts`), and
- the Python evaluation kit (`pi-session-eval/`), which MUST NOT be modified
  by this repository's work; kit-side adoption is a separate follow-up.

Each case has:

- `name`: stable identifier used in test names and kit reports;
- `extensionMode`: `absent` (the report has no `semanticAttempts` property at
  all), `null` (the property is present but explicitly `null`), or `object`;
- `extension`: the extension value for `object` mode (ignored otherwise);
- `report`: a minimal containing report (`semantic.status` plus the extension)
  for the cross-field validation layer;
- `expectedExtensionStatus`: what the extension-only reader must return:
  `missing`, `malformed`, `unknown-version`, or `valid`;
- `expectedCrossField`: what the cross-field validation against the containing
  report must return: `consistent`, `contradictory`, or `not-applicable`.

## Reader semantics these fixtures pin down

Two deliberately separate validation layers:

1. **Extension-only** (`readSemanticAttempts`): structure, allowlists,
   ordinal contiguity, attempt-count agreement, usage-coverage consistency,
   and cross-attempt invariants *within* the extension. It never looks at the
   containing report.
2. **Cross-field** (`validateSemanticAttemptsInReport`): compares a *valid*
   extension's `candidateDisposition` against the containing report's
   `semantic.status`. A malformed, missing or unknown-version extension is
   `not-applicable` here — an unreadable extension never invalidates an
   otherwise valid report.

## Documented interpretations (ambiguities, not contract changes)

The contract states reader categories but not every edge mapping. These
interpretations were chosen for the implementation and are pinned by the
fixtures below; they are documented here so the Python kit can mirror them
(or the contract can be revised) without silent divergence:

- A missing `semanticAttempts` property (and, by definition, a legacy report
  without the extension) is `missing` at layer 1.
- An explicitly `null` extension is **`malformed`**, not `missing`: `null`
  is a present-but-unusable value, while absence means "historical record".
- A positive-integer unsupported `schemaVersion` (e.g. 2, 7) is
  `unknown-version`; a non-positive-integer version (`0`, `-1`, `1.5`,
  `"1"`, `null`, a non-object extension) is `malformed`.
- Cross-attempt invariants within the extension (all `malformed` on violation):
  - `candidate-valid` carrying a failure code;
  - `candidate-valid` anywhere but the last attempt;
  - a `request-failed`/`candidate-rejected` attempt with `failureCode: null`;
  - a non-retryable attempt followed by another attempt;
  - `candidateDisposition` `accepted-for-commit` or `persistence-failed`
    without a final `candidate-valid` attempt.
- `usageComplete: true` is `malformed` whenever any dispatched request lacks
  a usage count, and vice versa (vacuously true for zero requests).
- Dispositions `rejected` and `no-candidate` carry no report-level implication
  at layer 2 → `not-applicable`.

These are proposals for shared interpretation only. Where the contract text
is silent, no field, status name or allowlist was changed; the contract
remains revision 1.