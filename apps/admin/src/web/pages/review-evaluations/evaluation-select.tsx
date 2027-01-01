import type { EvaluationRef } from "@af/admin-api";
import { SubjectSelect } from "@/components/evaluations/document";
import type { Json } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { calledAlone, titleOf } from "@/lib/review-evaluations/names";
import { versionOf } from "@/lib/review-evaluations/tables";
import type { NameOf } from "@/lib/review-evaluations/versions";
import { grouped } from "@/lib/utils";

/** Chooses an evaluation, under the version of the instructions that it tried. */
export const EvaluationSelect = <T extends Json<EvaluationRef>>({
  label,
  value,
  options,
  nameOf,
  about,
  onChange,
}: {
  label: string;
  /** Null: none is chosen yet. */
  value: string | null;
  options: T[];
  nameOf: NameOf;
  /** What else to say of one. */
  about?: (one: T) => string;
  onChange: (id: string) => void;
}) => (
  <SubjectSelect
    label={label}
    value={value}
    groups={[...grouped(options, (one) => versionOf(one, nameOf))].map(
      ([version, evaluations]) => ({
        label: version,
        options: evaluations.map((one) => ({
          id: one.id,
          name: titleOf(one),
          about: [
            one.name && calledAlone(one),
            formatDate(one.createdAt),
            !one.finished && "not finished",
            about?.(one),
          ],
        })),
      }),
    )}
    onChange={onChange}
  />
);
