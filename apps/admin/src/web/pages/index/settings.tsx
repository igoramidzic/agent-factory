import { Link } from "react-router";
import { TEXT_LINK } from "@/components/code";
import { OfArea } from "@/components/of-area";
import { Page, PageHeader } from "@/components/page";
import { ChooseRepositories } from "@/components/repository-choice";
import { to } from "@/lib/links";

export function IndexSettingsPage() {
  return (
    <Page title="Codebase index settings">
      <PageHeader
        title="Settings"
        description="Choose the groups and repositories that the codebase index reads. Chats find only what is in it."
      />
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
