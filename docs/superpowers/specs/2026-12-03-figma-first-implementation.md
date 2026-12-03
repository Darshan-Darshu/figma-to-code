# Figma-First Planning: Initial Implementation

## Input Policy

Select Figma screen frames before opening the code editor. Figma is required;
API catalogs and annotations are optional. Existing annotation screen groups
retain their owned states. Unannotated frames become generation-only screens
with neutral routes reviewed in the plan; the annotation store is not changed.
Navigation to an unselected screen remains a dependency to resolve, not an
instruction to silently expand scope.

Figma-only output preserves the design and basic local interactions grounded
in component identity. Recognized TextField/Input/Textarea and Checkbox/Switch/
Toggle components receive editable-value or checked-state acceptance contracts.
Arbitrary layer names do not create controls, business rules or backend calls.

## Planning And Approval

Planning receives effective design contracts including hierarchy, exact text,
dimensions, typography, layout and tokens; complete supplied screen behavior;
API schemas and linked/unlinked status; registries, documents and clarifications.
Canvas text, font, fill and geometry edits feed the same effective projection
used by generation. Missing resources are reported rather than assumed.

Unlinked APIs are reference candidates, not executable integrations. The model
is instructed to propose mappings for explicit individual approval. This initial
implementation does not yet provide a structured mapping-proposal acceptance
editor; use supplied annotations to establish executable API bindings.

Model-proposed critical gaps become answerable questions. Non-route answers
are not written as routes. Review sees the actual draft; failed review or
reported contradictions prevents publication.

The reviewed model is persisted in `planning/artifact.json` with an integrity
hash and source fingerprint. Approval renders contracts, task contexts and
documents from that artifact, preserving enrichment. Generation consumes it
directly. Relevant source changes invalidate approval; changed decisions require
replanning. Reopening unchanged input preserves the reviewed artifact.

## Generation Checks

The existing harness receives reviewed knowledge, requirements and task criteria.
It retains build, DOM measurement and decoded PNG gates. Initial screenshots
are captured before interactions. Basic local controls are tested for value
editing or both toggle states. Browser scenarios reset state between screens;
hidden elements do not count as visible. Runtime console/page/request failures
prevent verification. Exit zero alone cannot display Verified. An occupied,
unverified server on port 5173 is rejected rather than trusted.

## Remaining Milestone Work

- Structured API mapping proposals and individual acceptance.
- Complete isolated action/query scenarios with approved API fixtures,
  loading/success/failure/validation/permission outcomes and owned-state captures.
- Safe target-readable asset delivery and matching references for edited frames.
- Whole-record context chunking/retrieval. Currently contexts over 120,000
  characters fail explicitly and ask for a smaller scope instead of truncating.
- Expanded visual measurement and calibrated real Figma-to-browser benchmarks.

The current browser smoke tests exercise annotation authoring and desktop/mobile
frame selection. They do not certify production generated-app fidelity.