import { useMemo } from "react";
import type { RequestBody as Body } from "@agentwidget/protocol";
import { diffLines, patchRuns } from "../logic/diff.ts";
import { reveal, shortPath } from "../logic/text.ts";
import { Diff } from "./Diff.tsx";

/** The full request as plain text. Questions have their own form. */
export function RequestBody({ body }: { body: Exclude<Body, { type: "questions" }> }) {
  switch (body.type) {
    case "command": return (
      <>
        {body.reason && <p className="reason">{reveal(body.reason)}</p>}
        <pre className="code" dir="ltr">{reveal(body.command)}</pre>
      </>
    );
    case "file_edit": return <FileEdit {...body} />;
    case "patch": return <Diff runs={patchRuns(body.patch)} marked={false} />;
    case "plan": return <div className="prose">{reveal(body.plan)}</div>;
    case "tool": return (
      <>
        <p className="path">{reveal(body.tool)}</p>
        <pre className="code" dir="ltr">{reveal(body.input)}</pre>
      </>
    );
    case "notice": return <div className="prose">{reveal(body.message)}</div>;
  }
}

function FileEdit({ path, before, after }: Extract<Body, { type: "file_edit" }>) {
  const runs = useMemo(() => diffLines(before ?? "", after), [before, after]);
  return (
    <>
      <p className="path">{shortPath(path)}</p>
      <Diff runs={runs} marked />
    </>
  );
}
