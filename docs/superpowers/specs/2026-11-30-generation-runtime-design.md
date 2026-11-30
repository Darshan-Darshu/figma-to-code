# Generation runtime

The generator is one session. The VS Code extension remains the only process that edits files, reads diagnostics, runs the terminal, and drives the browser. The model implements one unit at a time. It does not decide that a failed tool succeeded, and it does not decide that a screen matches Figma.

## Runtime

Scaffold is unchanged: create, install, structure, config, and the empty build. A failed scaffold step stops the run. Retry continues at that step.

Each later task is a unit. Its state is `pending`, `implementing`, `gate_failed`, `measuring`, `correcting`, `passed`, `stuck`, or `blocked`. A failed tool call or a failed gate does not start the next unit. A missed file is not a finished dependency. Three identical failures, or three cycles with no edit, or 24 cycles, stops the unit as stuck and leaves the files in place.

Tool results keep `ok` and `text`, and add `code`:

- `ok` — the tool applied or returned data
- `rejected` — the path, command, or whole-file edit was refused
- `not_found` — the patch search missed
- `ambiguous` — the patch search matched more than once
- `timeout`
- `crash`
- `failed` — the command or check failed

Only `ok` can mark a file written or a gate passed. The session classifies a result when the extension does not send a code. A rejected patch is stored and included in the next prompt. The same rejection is not treated as progress.

During implementing, the model may read files, read the design contract, and patch. During correcting, the session puts the current files and the first issue in the prompt, and the model returns one patch. `edit_file` creates a file that does not yet exist. An existing file changes only with `apply_patch`. A deterministic repair may still rewrite a file it owns. The model does not run the build, the browser, or diagnostics. The session runs those.

The prompt is a priority budget. Higher sections stay. Lower sections drop when the budget is full. A section that must stay and does not fit keeps its tail, so the end of a long error remains. The correction prompt keeps the latest issue, then rejected attempts, then the current files. The write prompt keeps the tool contract, the task and its design contract, and the latest observation, and drops older turns. A missed file does not count as written. If nothing has been written, the run stops. If an earlier file exists, the run enters correction and does not start the next unit.

After a unit's files exist, the session reads diagnostics for those files, then runs the project build, then the spec checks. An error in a file that belongs to a later unit does not fail this unit. An error in this unit enters correction before the next unit starts. The browser runs only after the build and the spec checks for that screen. Measurement runs after the browser has opened the page. The vision judge runs only when measurement cannot name a node.

## Design contract

A deterministic compiler reads the frame tree before any CSS is written. It records the frame size and background, unique colors, type styles, spacing values, radii, and shadows, and the auto-layout of each node. The session writes those unique values into `src/lib/tokens/tokens.css` as custom properties before the first screen unit. The scaffold comment does not satisfy that unit. A missing token value blocks the next unit, including when the project build is failing in a later file. A saved plan that still lists `fill #091c61 on 5401:10221` is written as the custom property for `#091c61`. A child is positioned only when its parent has no auto-layout. Component name and variants are kept. Images and SVGs keep their size.

Direct children of the frame are sections. The task graph inserts one task per `section`, `cards`, or `chart` region before the screen shell. The shell and the header or sidebar stay on the screen task. The prompt for a section task implements that section and tells the model to mark the root with its class and `data-node`. Regions remain the fallback description when a frame has no contract.

## Measurement

Playwright opens the screen at the frame size, waits for fonts, and disables animation. It reads `[data-node]` boxes and computed font size, color, padding, and gap.

The gate compares those numbers with the contract:

- position and size within 4px
- gap and padding within 2px
- font size exact
- token colors exact, whether the page reports hex or rgb

The correction turn receives the first issue, `{ node, property, expected, actual, delta }`, then the session measures again. When the boxes and styles match and the two screenshots are PNG files of the same size whose bytes differ, the vision judge may describe that difference. A judge match does not override it, and the judge is not called when the box or style check already named the node. When no measurement is available, the existing screenshot judge remains the fallback.

## Left unchanged

Planning, annotation, Vue, Angular, and Next.js stay as they are. The `task` command still checks one named task. The `run` command is this session. Figma MCP, Code Connect, and a design-mode click handler are not part of this runtime. The local contract is the source for component names and node measurements.
