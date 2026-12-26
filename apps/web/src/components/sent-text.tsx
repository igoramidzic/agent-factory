import {
  composerMentions,
  isBuiltInSkill,
  planMention,
  skillCommand,
  type ComposerMention,
} from "@af/core/api-contract";
import { createContext, Fragment, useContext, type ComponentProps, type ReactNode } from "react";
import type { ExtraProps } from "react-markdown";
import { Markdown } from "@/components/markdown";
import { MentionChip } from "@/components/mention-chip";
import { useSkills } from "@/hooks/use-skills";

/** Shows a skill beside the chat. Null where messages cannot use one. */
export const OpenSkill = createContext<((name: string) => void) | null>(null);

type Drawn = (mentions: ComposerMention[]) => ReactNode;

/** A name the reader wrote a skill for, as long as they still have one by it. */
function SavedSkill({ name, children }: { name: string; children: (known: boolean) => ReactNode }) {
  return children(!!useSkills().data?.some((skill) => skill.name === name));
}

/** Draws a message with what it mentions. Only one that starts with a name looks up the skills. */
function Mentions({ text, children }: { text: string; children: Drawn }) {
  const plan = planMention(text);
  const name = plan ? undefined : skillCommand(text);
  if (useContext(OpenSkill) === null || name === undefined)
    return children(plan ? [plan, ...composerMentions(text)] : composerMentions(text));
  if (isBuiltInSkill(name)) return children(mentionsIn(text, name));
  return (
    <SavedSkill name={name}>
      {(known) => children(mentionsIn(text, known ? name : undefined))}
    </SavedSkill>
  );
}

function mentionsIn(text: string, skill: string | undefined): ComposerMention[] {
  const mentions = composerMentions(text);
  if (skill) mentions.unshift({ index: text.indexOf("/"), raw: "/" + skill, title: skill, skill });
  return mentions;
}

function SkillLink({ name }: { name: string }) {
  const open = useContext(OpenSkill);
  return (
    <button
      type="button"
      title="Open skill"
      onClick={() => open?.(name)}
      className="inline max-w-full cursor-pointer text-left underline-offset-4 outline-none focus-visible:ring-1 focus-visible:ring-ring [&:hover_[data-chip]>span]:underline"
    >
      <MentionChip skill={name} />
    </button>
  );
}

/** A skill's name in a line of plain text, which opens it where it can. */
export function SkillName({ name }: { name: string }) {
  const open = useContext(OpenSkill);
  if (!open) return name;
  return (
    <button
      type="button"
      title="Open skill"
      onClick={() => open(name)}
      className="underline decoration-muted-foreground/60 underline-offset-4 outline-none hover:text-foreground hover:decoration-current focus-visible:ring-1 focus-visible:ring-ring"
    >
      {name}
    </button>
  );
}

const Mention = ({
  skill,
  title,
  ...chip
}: Pick<ComposerMention, "skill" | "plugin" | "command" | "title">) =>
  skill ? <SkillLink name={skill} /> : <MentionChip {...chip} path={title} />;

/** The text in order, with something else in place of each mention. */
function pieces<Piece>(
  text: string,
  mentions: ComposerMention[],
  words: (text: string) => Piece,
  mention: (mention: ComposerMention) => Piece,
): Piece[] {
  const parts: Piece[] = [];
  let at = 0;
  for (const found of mentions) {
    if (found.index > at) parts.push(words(text.slice(at, found.index)));
    parts.push(mention(found));
    at = found.index + found.raw.length;
  }
  if (at < text.length) parts.push(words(text.slice(at)));
  return parts;
}

/** A message as it was written, with the chips it had in the message box. */
export function SentText({ text }: { text: string }) {
  return (
    <Mentions text={text}>
      {(mentions) =>
        pieces<ReactNode>(
          text,
          mentions,
          (words) => words,
          (mention) => <Mention {...mention} />,
        ).map((piece, index) => <Fragment key={index}>{piece}</Fragment>)
      }
    </Mentions>
  );
}

type Element = NonNullable<ExtraProps["node"]>;
type Child = Element["children"][number];

// One component for good, so that a chip is not replaced with each render. Markdown makes no
// buttons of its own, and shows HTML as text.
const components = {
  button: ({ value }: ComponentProps<"button">) => (
    <Mention {...(JSON.parse(String(value)) as ComposerMention)} />
  ),
};

// Markdown would read a path such as src/__tests__/a.ts as bold text, so each mention is held
// by a mark while the rest is formatted. The characters around it are ones nobody can type.
const mark = (index: number) => `\uE000${index}\uE001`;
const MARK = /\uE000(\d+)\uE001/g;

const chips = (mentions: ComposerMention[]) => (tree: Pick<Element, "children">) => {
  const written = (text: string) =>
    text.replace(MARK, (all, index: string) => mentions[Number(index)]?.raw ?? all);
  function visit(node: Child, plain: boolean): Child[] {
    if (node.type === "element") {
      const inside = plain || ["code", "a"].includes(node.tagName);
      node.children = node.children.flatMap((child) => visit(child, inside));
    }
    if (node.type !== "text") return [node];
    if (plain) return [{ ...node, value: written(node.value) }];
    const marks = [...node.value.matchAll(MARK)].flatMap(({ 0: raw, 1: at, index }) => {
      const mention = mentions[Number(at)];
      return mention ? [{ ...mention, raw, index }] : [];
    });
    return pieces<Child>(
      node.value,
      marks,
      (value) => ({ type: "text", value }),
      (mention) => ({
        type: "element",
        tagName: "button",
        properties: { value: JSON.stringify(mention) },
        children: [],
      }),
    );
  }
  tree.children = tree.children.flatMap((child) => visit(child, false));
};

/** The same for a message that is shown formatted. */
export function SentMarkdown({ text }: { text: string }) {
  return (
    <Mentions text={text}>
      {(mentions) => {
        if (!mentions.length) return <Markdown text={text} />;
        const marked = pieces(
          text,
          mentions,
          (words) => words,
          (mention) => mark(mentions.indexOf(mention)),
        ).join("");
        return (
          <Markdown text={marked} links={{ components, rehypePlugins: [[chips, mentions]] }} />
        );
      }}
    </Mentions>
  );
}
