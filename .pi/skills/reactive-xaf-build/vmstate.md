---
name: reactive-xaf-build/vmstate
description: Use when changing how the VM probe's answer reads — the Hyper-V EnabledState number to state-name mapping, the number-to-name helper and the C11-C14 probe-output parser.
---

# vmstate.ts — how the VM probe's answer reads

Companion of `.pi/extensions/reactive-xaf-build/vmstate.ts`. Split out of
`publish.ts` at the 400-line cap; the gate that reads the answer is described in
[publish.md](publish.md).

## What it carries

- **`parseVmStates(stdout)`** — the probe's answer as a `Map<name, state>`, one
  entry per line that matches `C11`-`C14` (the host's own line is ignored). The
  read is split on `/\r?\n/`: pwsh writes CRLF and terminates the last line, and
  a bare `"\n"` split leaves the `\r` on every line, where the anchored
  `(.*)$` never matches (JS `$` without `/m` is end-of-input).
- **`vmStateName(raw)`** and **`VM_STATE_BY_ENABLED_STATE`** — the number
  Hyper-V reports as `EnabledState`, named the way the gate compares it:
  2 Running, 3 Off, 4 Stopping, 6 Saved, 9 Paused, 10 Starting, 32773 Saving,
  32774 Pausing, 32775 Resuming. A number with no name stays as it is, so
  `planVms` refuses it by that number.
