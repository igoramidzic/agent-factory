import { PlusIcon } from "lucide-react";
import { Link, matchPath, Outlet, useLocation } from "react-router";
import { RunnerNotice, useRunner } from "@/components/evaluation-bits";
import { LinkTabs } from "@/components/link-tabs";
import { Page, PageHeader } from "@/components/page";
import { Button } from "@/components/ui/button";
import { to } from "@/lib/links";

/** In the order in which one needs them: try something, decide, and look into why. */
const TABS = [
  { value: "evaluations", label: "Evaluations", to: to.evaluations() },
  { value: "report", label: "Report", to: to.report() },
  { value: "models", label: "Models", to: to.models },
  { value: "instructions", label: "Instructions", to: to.instructions() },
  { value: "tests", label: "Test pull requests", to: to.tests() },
  { value: "grading", label: "Grading", to: to.grading() },
];

/** Where a page of one evaluation, or of a part of it, belongs. */
export const ABOVE = { label: "Evaluator", to: to.evaluations() };

/**
 * All that there is to the evaluator, in one place. The routes of its tabs are inside this one, so
 * that only what is below the tabs changes with them.
 */
export function Frame() {
  const { pathname } = useLocation();
  const tab = TABS.find(({ to }) => matchPath(to, pathname)) ?? TABS[0]!;
  const { data: runner } = useRunner();
  const possible = runner?.state !== "off" && runner?.state !== "new";
  return (
    <Page title={tab === TABS[0] ? "Evaluator" : tab.label}>
      <div className="grid gap-6 print:hidden">
        <PageHeader
          title="Evaluator"
          description="Models review pull requests in which the bugs are known. That shows which of them finds the most, how often it is wrong, and how big a change it can handle."
          actions={
            possible && (
              <Button asChild>
                <Link to={to.newEvaluation()}>
                  <PlusIcon />
                  New evaluation
                </Link>
              </Button>
            )
          }
        />
        <RunnerNotice />
        <LinkTabs tabs={TABS} value={tab.value} label="Views of the evaluator" />
      </div>
      <div
        key={tab.value}
        className="grid animate-reveal grid-cols-[minmax(0,1fr)] gap-6 motion-reduce:animate-none print:block print:animate-none"
      >
        <Outlet />
      </div>
    </Page>
  );
}
