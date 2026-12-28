import { PlusIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { RunnerNotice, useRunner } from "@/components/experiment-bits";
import { LinkTabs } from "@/components/link-tabs";
import { Page, PageHeader } from "@/components/page";
import { Button } from "@/components/ui/button";
import { to } from "@/lib/links";

const TABS = [
  { value: "experiments", label: "Experiments", to: to.experiments() },
  { value: "models", label: "Models", to: to.models },
  { value: "tests", label: "Test pull requests", to: to.tests() },
  { value: "grading", label: "Grading", to: to.grading() },
];

/** Where a page of one experiment, or of a part of it, belongs. */
export const ABOVE = { label: "Experiments", to: to.experiments() };

/** The four views of the experiments. */
export function Frame({
  tab,
  title,
  children,
}: {
  tab: (typeof TABS)[number]["value"];
  /** Of the window. */
  title: string;
  children: ReactNode;
}) {
  const { data: runner } = useRunner();
  const possible = runner?.state !== "off" && runner?.state !== "new";
  return (
    <Page title={title}>
      <PageHeader
        title="Experiments"
        description="Models review pull requests in which the bugs are known. That shows which of them finds the most, how often it is wrong, and how big a change it can handle."
        actions={
          possible && (
            <Button asChild>
              <Link to={to.newExperiment()}>
                <PlusIcon />
                New experiment
              </Link>
            </Button>
          )
        }
      />
      <RunnerNotice />
      <LinkTabs tabs={TABS} value={tab} label="Views of the experiments" />
      {children}
    </Page>
  );
}
