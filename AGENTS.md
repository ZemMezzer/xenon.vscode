# Extension validation

This repository owns the VS Code client, its launch configuration, TextMate grammar, semantic token scope mappings, client behavior and package. Check editor changes against the pinned compiler selected in `engineering/compiler-revision.txt`.

- Consume vocabulary, feature IDs, source fixtures, edit sequences and shared semantic expectations from that compiler checkout. Keep editor-specific assertions and lexical overlays here. Regenerate vocabulary after updating the pin and review the grammar diff.
- Give each confirmed editor defect a regression test that invokes the affected editor command or provider in a real Extension Host. For highlighting, also check real TextMate scopes and semantic token mappings. Exercise document changes, the language server launcher and the installed package.
- Run `npm ci` and `pwsh -File engineering/check-editor.ps1 -Compiler <compiler-checkout>` before accepting an integration change. Inspect fresh per-feature evidence and development and installed host receipts. Investigate FAIL, MISSING and NOT_RUN for each required observation.
- Keep the extension workflow responsible for compatibility when changing its supported Xenon commit. A new client or client behavior can consume Xenon's protocol and metadata with its own tests. Compiler CI stays independent.

Require **Required extension validation** and **Review editor coverage exceptions** on the protected extension branch. Changes to lexical exclusions require an independent maintainer review on the current PR revision. Packaging during validation produces a local VSIX of the manifest version under test.
