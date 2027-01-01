/** What the forms for a new evaluation have in common. */

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId } from "react";
import { useNavigate } from "react-router";
import { Field } from "@/components/field";
import { Segments } from "@/components/filters";
import { OptionCards } from "@/components/option-cards";
import { Section } from "@/components/page";
import { Input } from "@/components/ui/input";
import { post } from "@/lib/api";
import { useFilters } from "@/lib/filters";
import type { EvaluationsPath } from "./actions";

/** Starts it and goes to its page. */
export function useCreate<T>(path: EvaluationsPath, pageOf: (id: string) => string) {
  const client = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: (input: T) => post<{ id: string }>(path, input),
    onSuccess: async ({ id }) => {
      await navigate(pageOf(id));
      void client.invalidateQueries({ queryKey: [path] });
    },
  });
}

const QUESTION = "What do you want to know?";
/** What the model is tried as. `like` in the address is an earlier evaluation, and no longer fits. */
export function KindChoice<T extends string>({
  options,
  kind,
}: {
  /** The usual one is the first. */
  options: { value: T; label: string; text: string }[];
  kind: T;
}) {
  const { set } = useFilters();
  return (
    <Section title={QUESTION}>
      <OptionCards
        label={QUESTION}
        options={options}
        value={kind}
        onChange={(kind) =>
          set({ like: undefined, kind: kind === options[0]!.value ? undefined : kind })
        }
      />
    </Section>
  );
}

const TRIES = [1, 2, 3, 4, 5].map((tries) => ({ value: String(tries), label: String(tries) }));
export const TriesField = ({
  label,
  hint = "More tries give a more reliable result, but cost more.",
  tries,
  onChange,
}: {
  label: string;
  hint?: string;
  tries: number;
  onChange: (tries: number) => void;
}) => (
  <Field label={label} hint={hint}>
    <Segments
      label={label}
      options={TRIES}
      value={String(tries)}
      onChange={(value) => onChange(Number(value))}
    />
  </Field>
);

export function NameField({
  hint = "",
  usual,
  name,
  onChange,
}: {
  /** What a name is good for here. */
  hint?: string;
  /** What it is called without one. */
  usual: string | undefined;
  name: string;
  onChange: (name: string) => void;
}) {
  const id = useId();
  return (
    <Field
      label="Name"
      htmlFor={id}
      hint={`Optional. ${hint && `${hint} `}If you leave it empty, it gets the name of the model.`}
    >
      <Input
        id={id}
        maxLength={120}
        autoComplete="off"
        className="bg-card"
        placeholder={usual}
        value={name}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}
