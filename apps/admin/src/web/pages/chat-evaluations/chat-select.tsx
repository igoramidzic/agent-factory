import type { ChatEvaluationRef } from "@af/admin-api";
import { modelName } from "@af/core/model-name";
import { SubjectSelect } from "@/components/evaluations/document";
import type { Json } from "@/lib/api";
import { chatsOf, chatTitleOf } from "@/lib/chat-evaluations/names";
import { formatDate } from "@/lib/format";
import { grouped } from "@/lib/utils";

/** Chooses an evaluation, under the model that answered in it. */
export const ChatSelect = <T extends Json<ChatEvaluationRef>>({
  label,
  value,
  options,
  about,
  onChange,
}: {
  label: string;
  /** Null: none is chosen yet. */
  value: string | null;
  options: T[];
  /** What else to say of one. */
  about?: (one: T) => string;
  onChange: (id: string) => void;
}) => (
  <SubjectSelect
    label={label}
    value={value}
    groups={[...grouped(options, ({ model }) => modelName(model!))].map(([model, some]) => ({
      label: model,
      options: some.map((one) => ({
        id: one.id,
        name: chatTitleOf({ ...one, kind: "chats" }),
        about: [
          formatDate(one.createdAt),
          chatsOf(one.chats),
          !one.finished && "not finished",
          about?.(one),
        ],
      })),
    }))}
    onChange={onChange}
  />
);
