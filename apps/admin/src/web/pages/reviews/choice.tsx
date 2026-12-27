import { OfArea } from "@/components/of-area";
import { Page, PageHeader } from "@/components/page";
import { ChooseRepositories } from "@/components/repository-choice";
import { to } from "@/lib/links";

export function ReviewChoicePage() {
  return (
    <Page title="Choose repositories">
      <PageHeader
        above={{ label: "What it watches", to: to.watched }}
        title="Choose repositories"
        description="The groups and repositories whose pull and merge requests get a review. The account of auto review needs access to them."
      />
      <OfArea area="reviews">
        <ChooseRepositories
          area="reviews"
          taken="Auto review goes by what is saved here within seconds. A review that already runs still ends."
        />
      </OfArea>
    </Page>
  );
}
