/** Parts of the chats' pages. */

/** Who, by name, with the address for those that share one. */
export function Person({
  person,
  email,
  subagent = false,
}: {
  person: string;
  email: string;
  subagent?: boolean;
}) {
  return (
    <span title={email} className="[overflow-wrap:anywhere]">
      {person || email}{" "}
      {subagent && <span className="block text-muted-foreground">a subagent</span>}
    </span>
  );
}

/** Where there is little room, the provider stands above the name of the model. */
export function Model({ model }: { model: string | null }) {
  if (!model) return <span className="text-muted-foreground">Default</span>;
  const name = model.indexOf(":") + 1;
  return (
    <span className="font-mono text-[0.8125rem] [overflow-wrap:anywhere]">
      {model.slice(0, name)}
      <wbr />
      <span className="sm:whitespace-nowrap">{model.slice(name)}</span>
    </span>
  );
}
