import { Link } from "react-router";
import { TEXT_LINK } from "@/components/code";
import { OfArea } from "@/components/of-area";
import { Page } from "@/components/page";
import { ChooseRepositories } from "@/components/repository-choice";
import { to } from "@/lib/links";

export function IndexSettingsPage() {
  return (
    <Page title="Settings" tab="Codebase index settings">
      <OfArea area="index">
        <ChooseRepositories
          area="index"
          taken={
            <>
              The next{" "}
              <Link to={to.runs} className={TEXT_LINK}>
                run
              </Link>{" "}
              goes by what is saved here.
            </>
          }
        />
      </OfArea>
    </Page>
  );
}
