export type LineKind = "same" | "add" | "del" | "head";
/** Neighbouring lines of one kind, kept together so huge diffs stay light to draw. */
export interface Run { kind: LineKind; lines: string[] }

function push(runs: Run[], kind: LineKind, line: string): void {
  const last = runs.at(-1);
  if (last?.kind === kind) last.lines.push(line);
  else runs.push({ kind, lines: [line] });
}

const split = (text: string): string[] => {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop(); // the newline that ends the file
  return lines;
};

/** Above this many cells we show "all old, then all new" rather than freeze. */
const MAX_CELLS = 4_000_000;

/** Line by line difference. Never drops a line of either side. */
export function diffLines(before: string, after: string): Run[] {
  const a = split(before);
  const b = split(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;

  const runs: Run[] = [];
  for (let i = 0; i < start; i++) push(runs, "same", a[i]!);
  const x = a.slice(start, a.length - end);
  const y = b.slice(start, b.length - end);

  if (x.length * y.length > MAX_CELLS) {
    for (const line of x) push(runs, "del", line);
    for (const line of y) push(runs, "add", line);
  } else {
    // Longest common run of lines, filled from the end.
    const w = y.length + 1;
    const best = new Uint32Array((x.length + 1) * w);
    for (let i = x.length - 1; i >= 0; i--) {
      for (let j = y.length - 1; j >= 0; j--) {
        best[i * w + j] = x[i] === y[j]
          ? best[(i + 1) * w + j + 1]! + 1
          : Math.max(best[(i + 1) * w + j]!, best[i * w + j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) { push(runs, "same", x[i]!); i++; j++; }
      else if (i < x.length && (j >= y.length || best[(i + 1) * w + j]! >= best[i * w + j + 1]!)) push(runs, "del", x[i++]!);
      else push(runs, "add", y[j++]!);
    }
  }
  for (let i = a.length - end; i < a.length; i++) push(runs, "same", a[i]!);
  return runs;
}

/** Colours a patch by its line marks. Every line is kept exactly, marks included. */
export function patchRuns(patch: string): Run[] {
  const runs: Run[] = [];
  for (const line of split(patch)) {
    const kind: LineKind = /^(\*\*\* |@@|diff |index |--- |\+\+\+ )/.test(line) ? "head"
      : line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "same";
    push(runs, kind, line);
  }
  return runs;
}
