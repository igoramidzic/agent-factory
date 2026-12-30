import { OfArea } from "@/components/of-area";
import { Page } from "@/components/page";
import { ChooseRepositories } from "@/components/repository-choice";

export function ReviewSettingsPage() {
  return (
    <Page
      title="Settings"
      tab="Auto review settings"
      note="The account of auto review needs access to what is chosen."
    >
      <OfArea area="reviews">
        <ChooseRepositories
          area="reviews"
          taken="It counts within seconds. A review that already runs still ends."
        />
      </OfArea>
    </Page>
  );
}
