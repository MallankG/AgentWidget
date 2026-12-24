import { useId, useState } from "react";
import type { Question, QuestionAnswer } from "@agentwidget/protocol";
import { reveal } from "../logic/text.ts";

export interface Pick { chosen: number[]; other: boolean; text: string }
export const emptyPicks = (questions: readonly Question[]): Pick[] =>
  questions.map((q) => ({ chosen: [], other: q.options.length === 0, text: "" }));

/** Null until every question has an answer. Labels go back exactly as the agent sent them. */
export function toAnswers(questions: readonly Question[], picks: readonly Pick[]): QuestionAnswer[] | null {
  const answers = questions.map((q, i) => {
    const { chosen, other, text } = picks[i]!;
    const labels = [...chosen].sort((a, b) => a - b).map((n) => q.options[n]!.label);
    const own = text.trim();
    return { complete: other ? own !== "" : labels.length > 0, value: { question: q.question, answers: other ? [...labels, own] : labels } };
  });
  return answers.every((a) => a.complete) ? answers.map((a) => a.value) : null;
}

interface Props {
  questions: readonly Question[];
  picks: readonly Pick[];
  onChange: (picks: Pick[]) => void;
  disabled: boolean;
  /** False when this agent cannot take an answer from here: show, do not ask. */
  editable: boolean;
  /** Called before a text box needs the keyboard. */
  onTextInput: () => Promise<void>;
}

export function Questions({ questions, picks, onChange, disabled, editable, onTextInput }: Props) {
  const change = (at: number, pick: Partial<Pick>) =>
    onChange(picks.map((p, i) => (i === at ? { ...p, ...pick } : p)));
  return questions.map((q, i) => (
    <QuestionField key={i} question={q} pick={picks[i]!} disabled={disabled} editable={editable}
      onChange={(p) => change(i, p)} onTextInput={onTextInput} />
  ));
}

function QuestionField({ question: q, pick, onChange, disabled, editable, onTextInput }: {
  question: Question; pick: Pick; disabled: boolean; editable: boolean;
  onChange: (pick: Partial<Pick>) => void; onTextInput: () => Promise<void>;
}) {
  const name = useId();
  const [box, setBox] = useState<HTMLInputElement | null>(null);
  const type = q.multiSelect ? "checkbox" : "radio";

  if (!editable) return (
    <div className="question">
      <p className="question-text">{reveal(q.question)}</p>
      <ul className="plain">{q.options.map((o, i) => <li key={i}>{reveal(o.label)}{o.description && <small>{reveal(o.description)}</small>}</li>)}</ul>
    </div>
  );

  const toggle = (n: number) => onChange(q.multiSelect
    ? { chosen: pick.chosen.includes(n) ? pick.chosen.filter((c) => c !== n) : [...pick.chosen, n] }
    : { chosen: [n], other: false });

  return (
    <fieldset className="question" disabled={disabled}>
      <legend className="question-text">
        {q.header && <span className="question-header">{reveal(q.header)}</span>}
        {reveal(q.question)}
        {q.multiSelect && <small>Pick any that fit</small>}
      </legend>
      {q.options.map((o, n) => (
        <label key={n} className="option">
          <input type={type} name={name} checked={pick.chosen.includes(n)} onChange={() => toggle(n)} />
          <span>{reveal(o.label)}{o.description && <small>{reveal(o.description)}</small>}</span>
        </label>
      ))}
      {q.options.length > 0 && (
        <label className="option">
          <input type={type} name={name} checked={pick.other}
            onChange={(e) => {
              onChange(q.multiSelect ? { other: e.target.checked } : { chosen: [], other: true });
            }} />
          <span>Other</span>
        </label>
      )}
      {pick.other && (
        <input ref={setBox} type="text" className="text" aria-label={`Your own answer to: ${reveal(q.question)}`} placeholder="Type your answer"
          value={pick.text} onChange={(e) => onChange({ text: e.target.value })}
          onPointerDown={() => void onTextInput().then(() => box?.focus())} onFocus={() => void onTextInput()} />
      )}
    </fieldset>
  );
}
