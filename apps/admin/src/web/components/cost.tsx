import type { EvaluationKind, Tokens } from "@af/admin-api";
import { modelName } from "@af/core/model-name";
import { Explained } from "@/components/state";
import { formatDollars, formatShort } from "@/lib/format";
import { costOf } from "@/lib/prices";

/** What an evaluation costs at list prices. On hover it says what is for the reviewer and the judge. */
export function Cost({
  kind,
  model,
  judge,
  tokens,
  judgeTokens,
  lost = 0,
}: {
  kind: EvaluationKind;
  model: string;
  judge: string | null;
  /** Of all that the model did, and of all that the one did that graded it. */
  tokens: Tokens;
  judgeTokens: Tokens;
  /** Tokens of tries that came to nothing. Nobody keeps which model read or wrote them. */
  lost?: number;
}) {
  const parts = [
    { label: kind === "judges" ? "Judge" : "Reviewer", model, cost: costOf(model, tokens) },
    ...(judge ? [{ label: "Judge", model: judge, cost: costOf(judge, judgeTokens) }] : []),
  ];
  const known = parts.flatMap(({ cost }) => cost ?? []);
  const total = known.reduce((sum, cost) => sum + cost, 0);
  return (
    <Explained
      text={
        <span className="grid gap-1.5">
          {parts.map(({ label, model, cost }) => (
            <span key={label} className="flex justify-between gap-6">
              <span>
                {label}, {modelName(model)}
              </span>{" "}
              <span className="tabular-nums">
                {cost === null ? "price not known" : formatDollars(cost)}
              </span>
            </span>
          ))}
          <span className="opacity-70">
            At the list prices of the providers.
            {lost > 0 &&
              ` ${formatShort(lost)} tokens of tries that came to nothing are not in it.`}
          </span>
        </span>
      }
    >
      <span className="tabular-nums">
        {known.length === parts.length ? formatDollars(total) : "Not known"}
      </span>
    </Explained>
  );
}
