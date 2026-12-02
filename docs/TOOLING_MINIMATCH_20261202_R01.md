# Minimatch security correction after PR270

PR270 merged as `4718e53ed936db19716b58c7eaf722af8e47ad1b` with the
reviewed tree, but its complete dependency audit failed. Its runtime audit
passed. The failure remains recorded in
[CI run 46848487002](https://github.com/Finanzaagevolaimpresa/CRM/actions/runs/46848487002).

The corrective candidate pins the genuine published `minimatch` 11.0.8,
the first version outside all three affected ranges:

| Advisory | Affected versions | First patched version |
| --- | --- | --- |
| [GHSA-cf2h-pxjq-68xw](https://github.com/advisories/GHSA-cf2h-pxjq-68xw) | 11.0.0–11.0.6 | 11.0.7 |
| [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4) | 7.4.0–11.0.7 | 11.0.8 |
| [GHSA-hqmv-qgp3-jx75](https://github.com/advisories/GHSA-hqmv-qgp3-jx75) | 11.0.3–11.0.7 | 11.0.8 |

Official npm metadata and tarball integrity were checked on 2 December 2026.
The Node requirement remains `20 || >=22`, compatible with repository Node22.
Only the minimatch lock entry changes; the other package entries, published
glob aliases, consumer hashes and inventory size are unchanged. The existing
lint adapters retain their behavior and fail-closed version checks; their
qualified matcher pin advances to 11.0.8. No runtime application code changes.
The historical [PR260 qualification](TOOLING_GLOB_REPLACEMENT_20261117_R01.md)
remains preserved as the earlier result, not a qualification of this new pin.

## Executable evidence

`tests/lint-minimatch-compat.test.ts` exercises literal escaping, compilation
of a long wildcard path and repeated large expanded patterns with a bounded
heap. All three counterexamples fail on 11.0.5 and pass on 11.0.8. Literal
backslashes are checked explicitly with POSIX path semantics; Windows
normalizes them as separators. The cache counterexample uses letter
alternatives because large numeric ranges can bypass expansion entirely.

The same file retains parity checks and actual legacy ESLint rule denials.
The existing glob qualifier covers the real parser, import resolver, directory
links, case-sensitive denials and immutable consumer source hashes on both
Windows and Linux. It is not replaced by the new security counterexamples.

Canonical npm11.16.0 passes both runtime and complete audits at the existing
low threshold on the corrected lock. The gate, inventory parser, OSV fallback,
thresholds, diagnostic sanitizer and workflow conditions are unchanged.
The earlier `PUBLIC_FINDING_INVALID` was not reproduced against the current
official npm response for the old lock; no unproven diagnostic fix is included.

Final acceptance still requires the exact pushed commit's full CI, including
Contracts, confidential documents, Docker packaging and compatibility, plus
the existing independent reviewer. Local results do not replace those gates.

## Scope and return

This candidate changes no migrations, roles, providers, contract behavior or
production data. Production stays on PR269/schema78 during qualification.
Reverting this isolated change restores the known vulnerable tooling and the
audit failure; it must not be presented as a secure production return.
Merge and production operations require explicit authority aligned with the
new candidate, followed by the previously required release and return gates.
