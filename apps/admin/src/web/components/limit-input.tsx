import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";

const MILLION = 1_000_000;

/** How many tokens a text means. Null: no limit. Undefined: it means nothing. */
export function limitOf(text: string): number | null | undefined {
  if (!text.trim()) return null;
  const tokens = Math.round(Number(text.trim().replace(",", ".")) * MILLION);
  return tokens > 0 && tokens <= 1e12 ? tokens : undefined;
}
export const limitText = (tokens: number | null) => (tokens ? String(tokens / MILLION) : "");

/** Tokens as people talk of them: 2.5 is two and a half million. */
export function LimitInput({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <InputGroup className="w-56 bg-card">
      <InputGroupInput
        id={id}
        inputMode="decimal"
        autoComplete="off"
        placeholder="No limit"
        aria-invalid={limitOf(value) === undefined}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      <InputGroupAddon align="inline-end">million tokens</InputGroupAddon>
    </InputGroup>
  );
}
