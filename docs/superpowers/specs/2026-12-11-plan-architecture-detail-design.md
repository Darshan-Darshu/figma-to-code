# Richer plan context for the generation agent

Date: 2026-12-11

Updated: 2026-12-12, framework-native planning and final validation.

Behavior groups stay. The YAML `todos` list contains file TODOs grouped by `behavior`. Under each `## Behavior <id>`, `Decision`, `Goal`, and optional `Depends on` precede 1 to 4 file TODOs. Version-2 generation implements all TODOs in YAML order, then performs one whole-application validation. Behavior goals remain coverage criteria, not intermediate validation tasks.

`implementation-plan.md` carries an `## Architecture` section and a prose `Write` recipe on each file TODO. Generation receives both. Implementation and paired tests stay within their declared ownership; packages come from the approved configuration, not model suggestions. Native structural mount checks complement the production build, automated tests, screen checks, and complete-source application review.

Plans with no `## Architecture` section keep the current owned-file rules.

## Architecture

`## Architecture` is a reserved H2. It has:

- `Shell:` one project path
- `Tree:` one bullet per file, including the shell and every `Files` path
- `Mounts:` one bullet per UI screen, `screenId: Component from path at /route in shell`
- `How to write:` prose for state, API flow, styling, and what the shell renders

No code fence.

The writer emits plain labels on separate lines. `Shell` is the project-relative UI source file that renders the screens, not a terminal shell. A new project may plan this file; an unresolved consequential choice between existing files requires evidence or a question, not a guessed default.

Architecture parsing also accepts horizontal indentation, an optional list marker, bold labels (`**Shell:**` or `**Shell**:`), and inline-code paths. The same formatting support applies to Tree, Mounts, and How to write. It preserves the original Markdown for generation and does not relax TODO or Decision parsing. Missing, empty, duplicate, or invalid Shell fields fail; an empty Shell cannot consume the next field. Tree and Mount paths remain project-relative, and all tree, mount, and Write consistency checks remain required.

The writer receives a literal Architecture and Write format template with placeholders explicitly identified as non-evidence. A missing Shell diagnostic explains the expected syntax and the UI mounting role. Corrections remain bounded to the initial draft and two correction turns; no paths or mounts are inserted automatically.

## File todos

Each file todo keeps `Use`, `Files`, and `Goal`. `Use` stays a short citation. `Write` adds:

- `Exports:`
- `Data:`
- `Mount:` the shell and screen for root wiring; `<ChildExport> from <owned-source> in <immediate-consumer>` for a child; `none` for helpers, templates, and styles
- `Constraints:`

A screen behavior's `Goal` says the shell renders that screen. `Write` does not replace the todo list.

The planner rejects a new version-2 plan when Architecture is incomplete, a scoped screen has no root Mount, mounts are ambiguous, the shell or a declared source/test path is absent from Tree, a child relation references an undeclared source/consumer or forms a disconnected cycle, a Write label is empty, or Architecture/Write contains a code fence. A child names its immediate consumer, not an unrelated root screen. Existing root-oriented prose recipes remain readable.

Keep one implementation source per TODO plus its optional paired test. Split Angular component TypeScript, template, stylesheet, and routing work into separate TODOs. Shared routing and test suites have one owner. Template/style TODOs can cite the component test owner or give a specific style/configuration-only test rationale.

## Final validation grammar

New plans use `testingPolicy: integrated-final`, inline test cases, one final Validation section containing build, test, read, and a measurement per scoped screen. A read bullet must use the literal format `read: <outcome>. Decision: <declared-id>. Files: <path>, <path>`. Each read check cites one declared decision; use separate bullets instead of decision ranges. Prose such as "upholding DEC-01 through DEC-05 across these files" is not structured metadata and remains rejected with a canonical-format diagnostic.

## Framework contracts

The existing adapter registry owns React, Vue 3, Next.js App Router, and Angular standalone conventions. The active writer receives the selected adapter rules and approved testing profile as trusted compiler metadata, separate from read-source evidence. Fallback prompts also honor the selected framework. Next.js may use React components without switching to a React/Vite project. Common framework labels normalize to canonical IDs; AngularJS is not Angular and remains unsupported.

For new approvals, frontend profiles record pinned Vitest/DOM development dependencies and exact nonwatch commands. React, Vue, and Next.js use a dedicated Vitest configuration; Vue uses the scaffold's Vue plugin. Angular's pinned CLI scaffold selects its native Vitest test builder and the adapter's component filename convention. Runner execution uses `npm exec --no` to prohibit implicit downloads. Missing runner packages/configuration are infrastructure failures, not successful tests or permission to repair unrelated source. Existing runner configs are preserved. Legacy approved configurations keep their recorded script-based testing policy; Replan is needed to opt into a new approved profile.

React/Vue readiness checks include package dependencies, not merely their shared Vite config filenames. A conflicting existing framework blocks with a matching-framework/new-folder explanation; no conversion or overwrite is automatic. New candidates persist framework and contract version. Retry revalidates candidates and discards incompatible write evidence while preserving valid research, usage, elapsed time, and retry budgets. Ordinary source fingerprint changes still require explicit Replan.

## Generation

For version-2 plans, mounting is checked only after all implementation TODOs. Evidence comes from the declared screen source and approved Architecture Tree files, not unrelated test exports. Complete saved source reads are bounded to 2,000,000 characters for this structural check; overflow blocks explicitly rather than truncating evidence.

- React uses imported/rendered components and exports from the declared screen source.
- Vue accepts implicit SFC exports, script setup, ordinary component registration aliases, and kebab-case template usage.
- Next.js recognizes App Router pages, default exports, route groups/dynamic routes, and ancestor layouts rendering children without requiring the layout to name the page component.
- Angular recognizes standalone selector/template composition and native router/outlet composition, including the bootstrap/provider connection and supported lazy component exports. Include existing bootstrap, provider, route, and external template files in Architecture Tree when they supply required evidence.

These are bounded structural checks, not a general interpreter for arbitrary dynamic framework code. Unsupported wiring needs explicit, verifiable native composition; comments, unused imports, wrong route paths, disconnected route declarations, and exports found only in tests do not establish mounting. Production build and whole-application review remain mandatory; relevant visual/runtime checks remain required by the approved plan. No intermediate build, diagnostics, or behavior-review gates are added to version-2 TODO generation.

## Legacy behavior

Older behavior-generation plans retain the existing `report_goal` protocol and shell/export checks. They are not silently rewritten into a new approved artifact. Version-2 final application validation uses native mount evidence, preserves completed implementation TODOs during final repair, and reruns the final checks after a real repair. Unknown or incompatible execution contracts must block explicitly rather than silently skipping checks.
