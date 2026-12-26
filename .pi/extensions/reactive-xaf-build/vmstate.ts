/**
 * reactive-xaf-build/vmstate — how the VM probe's answer reads.
 *
 * Hyper-V answers the probe with Msvm_ComputerSystem.EnabledState, a number;
 * the gate compares the state names Get-VM used to print, so the numbers are
 * named here. A number with no name stays as it is and `planVms` refuses it
 * by that number.
 *
 * Split out of publish.ts, which sits at the 400-line cap.
 */

const VM_STATE_BY_ENABLED_STATE: Record<number, string> = {
  2: "Running", 3: "Off", 4: "Stopping", 6: "Saved", 9: "Paused", 10: "Starting",
  32773: "Saving", 32774: "Pausing", 32775: "Resuming",
};

function vmStateName(raw: string): string {
  const n = Number(raw);
  return Number.isFinite(n) ? VM_STATE_BY_ENABLED_STATE[n] ?? raw : raw;
}

/** pwsh writes CRLF on Windows and terminates the last line: the read is split
 *  on it. A bare "\n" split leaves the \r on every line, where the anchored
 *  `(.*)$` never matches (JS `$` without /m is end-of-input) — a complete read
 *  parsed as no agents at all and a healthy lab refused to publish. Same
 *  convention as azdo.ts's STATUS/CANCEL parse. */
export function parseVmStates(stdout: string): Map<string, string> {
  const states = new Map<string, string>();
  for (const line of stdout.split(/\r?\n/)) {
    const m = line.match(/^(C1[1-4])=(.*)$/);
    if (m) states.set(m[1], vmStateName(m[2].trim()));
  }
  return states;
}
