import type { ChatEvaluationKind, ChatSetup } from "@af/admin-api";
import { modelName } from "@af/core/model-name";
import { CostOf } from "@/components/evaluations/cost";
import { StartBox, StartLine } from "@/components/evaluations/start-box";
import type { Json } from "@/lib/api";
import { chatsOf } from "@/lib/chat-evaluations/names";
import { chatEstimate, costParts, usedBy } from "@/lib/chat-evaluations/use";
import { count, formatNumber, formatShort } from "@/lib/format";

type Test = Json<ChatSetup>["tests"][number];

/** What is chosen in the form. */
export interface Chosen {
  kind: ChatEvaluationKind;
  tests: Test[];
  tries: number;
  /** Null: the model is tried as a judge itself. */
  model: string | null;
  /** Null: only short chats, where nobody is played. */
  person: string | null;
  judge: string | null;
}

/** What is about to start, and the button that starts it. */
export function Start({
  setup: { labelled, judging },
  chosen,
  missing,
  pending,
  error,
}: {
  setup: Json<ChatSetup>;
  chosen: Chosen;
  /** Why it cannot start like this. */
  missing: string | undefined;
  pending: boolean;
  error: Error | null;
}) {
  const { kind, tests, tries, model, person, judge } = chosen;
  const long = tests.filter((test) => test.long).length;
  const graded = Array.from({ length: labelled }, () => ({ use: judging }));
  const all = kind === "judges" ? graded : tests;
  const answers = model ?? judge;
  return (
    <StartBox
      label="This evaluation"
      size={count(all.length * tries, kind === "judges" ? "grading" : "chat")}
      missing={missing}
      pending={pending}
      error={error}
      lines={
        <>
          {person && <StartLine label="Person">{modelName(person)}</StartLine>}
          {model && judge && <StartLine label="Judge">{modelName(judge)}</StartLine>}
          <StartLine label="Tries">{formatNumber(tries)}</StartLine>
        </>
      }
    >
      <p className="text-muted-foreground">
        {answers && modelName(answers)} on{" "}
        {kind === "judges"
          ? count(labelled, "graded chat")
          : chatsOf({ short: tests.length - long, long })}
        {tries > 1 && `, ${tries} times each`}
      </p>
      <Takes tests={all} roles={{ model, person, judge }} tries={tries} />
    </StartBox>
  );
}

/** What it will take. What only a part takes is not shown, because it reads like the price of it all. */
function Takes({
  tests,
  roles,
  tries,
}: {
  tests: Pick<Test, "use">[];
  roles: Parameters<typeof costParts>[0];
  tries: number;
}) {
  const { use, unknown } = chatEstimate(tests, tries);
  return (
    <p className="text-muted-foreground">
      {unknown ? (
        <>
          The cost is not known yet
          <span className="max-sm:hidden">
            , because{" "}
            {unknown === tests.length
              ? "none of these chats has run before"
              : `${formatNumber(unknown)} of these ${count(tests.length, "chat")} ${unknown === 1 ? "has" : "have"} not run before`}
          </span>
          .
        </>
      ) : (
        <>
          About {formatShort(usedBy(use))} tokens, or <CostOf parts={costParts(roles, use)} />.
        </>
      )}
    </p>
  );
}
