import type { Contender, Setup } from "@af/admin-api";
import { Model } from "@/components/chat-bits";
import { Panel } from "@/components/page";
import { Body, Cell, Column, Head, Row, Table } from "@/components/table";
import { Checkbox } from "@/components/ui/checkbox";
import type { Json } from "@/lib/api";
import { contenderKey } from "@/lib/experiments";

/** Which models take part, and with how much effort. */
export function ModelChoice({
  setup: { models, efforts, inUse },
  judging,
  chosen,
  onChange,
}: {
  setup: Json<Setup>;
  judging: boolean;
  chosen: Contender[];
  onChange: (chosen: Contender[]) => void;
}) {
  const levels = judging ? [null] : efforts;
  const has = new Set(chosen.map(contenderKey));
  /** In the order of the table, whatever was clicked first. */
  const toggle = (contender: Contender, on: boolean) =>
    onChange(
      models
        .flatMap((model) => levels.map((effort) => ({ model, effort })))
        .filter((one) =>
          contenderKey(one) === contenderKey(contender) ? on : has.has(contenderKey(one)),
        ),
    );
  return (
    <Panel>
      <Table>
        <Head>
          <Row>
            <Column>Model</Column>
            {levels.map((effort) => (
              <Column key={effort} className="w-28 text-center max-sm:w-16">
                {effort ? (
                  <>
                    <span className="capitalize">{effort}</span>
                    <span className="max-sm:sr-only"> effort</span>
                  </>
                ) : (
                  "Try it"
                )}
              </Column>
            ))}
          </Row>
        </Head>
        <Body>
          {models.map((model) => (
            <Row key={model}>
              <Cell className="min-w-36">
                <Model model={model} />
                {!judging && inUse?.model === model && (
                  <p className="text-muted-foreground">
                    Reviews real requests, with {inUse.effort} effort
                  </p>
                )}
              </Cell>
              {levels.map((effort) => {
                const contender = { model, effort };
                return (
                  <Cell key={effort} className="p-0">
                    <label className="flex cursor-pointer justify-center px-2 py-3">
                      <Checkbox
                        aria-label={effort ? `${model} with ${effort} effort` : model}
                        checked={has.has(contenderKey(contender))}
                        onCheckedChange={(on) => toggle(contender, on === true)}
                      />
                    </label>
                  </Cell>
                );
              })}
            </Row>
          ))}
        </Body>
      </Table>
    </Panel>
  );
}
