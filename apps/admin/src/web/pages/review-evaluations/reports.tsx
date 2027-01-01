/** The reports on evaluations of auto review. */

import type { EvaluationRef, ReviewReport } from "@af/admin-api";
import { LatestPanel, useReviewStatus } from "@/components/evaluations/latest";
import {
  NewReportPage,
  ReportPage,
  ReportsPage,
  type Evaluator,
  type SubjectChoice,
} from "@/components/evaluations/reports";
import type { Json } from "@/lib/api";
import { reviewReportOf } from "@/lib/evaluations/reports";
import { to } from "@/lib/links";
import { useVersionNames } from "@/lib/review-evaluations/versions";
import { EvaluationSelect } from "./evaluation-select";
import { TargetsButton } from "./targets";

/** Goes by the day of the instructions, which it has to ask for. */
function Choose({ options, ...choice }: SubjectChoice) {
  const nameOf = useVersionNames();
  return (
    nameOf && (
      <EvaluationSelect
        {...choice}
        nameOf={nameOf}
        options={options as (Json<EvaluationRef> & { shared: number })[]}
      />
    )
  );
}

const REVIEWS: Evaluator = {
  api: "/evaluations",
  of: "on auto review",
  to: {
    reports: to.reports(),
    report: to.report,
    write: to.newReport,
    evaluation: to.evaluation,
    begin: to.newEvaluation(),
  },
  made: (content) => reviewReportOf(content as Json<ReviewReport>),
  choose: (choice) => <Choose {...choice} />,
  unit: "pull request",
  says: "A report on one evaluation says how well a model reviews, what it misses, and how far the grades can be trusted.",
  actions: (content) => {
    const report = content as Json<ReviewReport>;
    return (
      report.kind === "comparison" &&
      report.comparison.about === "instructions" && (
        <TargetsButton targets={report.comparison.targets} />
      )
    );
  },
};

export const ReviewReportsPage = () => (
  <ReportsPage evaluator={REVIEWS} latest={<LatestPanel all={[useReviewStatus()]} />} />
);
export const NewReviewReportPage = () => <NewReportPage evaluator={REVIEWS} />;
export const ReviewReportPage = () => <ReportPage evaluator={REVIEWS} />;
