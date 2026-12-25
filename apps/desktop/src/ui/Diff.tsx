import { reveal } from "../logic/text.ts";
import type { Run } from "../logic/diff.ts";

const SPOKEN = { add: "Added: ", del: "Removed: ", same: "", head: "" } as const;
const MARK = { add: "+ ", del: "- ", same: "  ", head: "" } as const;

/** `marked` adds + and - for plain file diffs; patches already carry their own. */
export function Diff({ runs, marked }: { runs: readonly Run[]; marked: boolean }) {
  return (
    <div className="diff" dir="ltr">
      {runs.map((run, i) => (
        <div key={i} className={`run run-${run.kind}`}>
          {SPOKEN[run.kind] && <span className="sr-only">{SPOKEN[run.kind]}</span>}
          {run.lines.map((line) => (marked ? MARK[run.kind] : "") + reveal(line)).join("\n")}
        </div>
      ))}
    </div>
  );
}
