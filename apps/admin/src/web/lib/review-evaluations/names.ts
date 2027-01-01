/** What models and evaluations of auto review are called. */

import type { Contender } from "@af/admin-api";
import { modelName, modelNames } from "@af/core/model-name";
import { count } from "../format";

export const contenderKey = ({ model, effort }: Contender) => `${model} ${effort ?? ""}`;

/**
 * How to call each of these models. How much one thinks is said only where that is all that tells it
 * from another.
 */
export function namesOf(contenders: Contender[]): (contender: Contender) => string {
  const names = modelNames(contenders.map(({ model }) => model));
  const several = ({ model, effort }: Contender) =>
    contenders.some((one) => one.model === model && one.effort !== effort);
  return (contender) => {
    const { model, effort } = contender;
    const name = names.get(model) ?? modelName(model);
    return effort && several(contender) ? `${name} (${effort})` : name;
  };
}

/** One model that stands by itself. There is no other one to tell how much it thinks from. */
export const calledAlone = ({ model, effort }: Contender): string =>
  effort ? `${modelName(model)} (${effort})` : modelName(model);

/** An evaluation without a name of its own is called after its model. */
export const titleOf = ({ name, ...contender }: Contender & { name: string }): string =>
  name || calledAlone(contender);

/** What it takes in: "Claude Opus 5.6 (low), 30 pull requests, 2 tries each". */
export const sizeOf = ({
  name,
  cases,
  repeats,
  ...contender
}: Contender & { name: string; cases: number; repeats: number }): string =>
  [
    // Else it is called like this already.
    ...(name ? [calledAlone(contender)] : []),
    count(cases, "pull request"),
    ...(repeats > 1 ? [`${repeats} tries each`] : []),
  ].join(", ");
