import type { AgentTool as PiTool } from "@earendil-works/pi-agent-core";
import { jsonSchema, tool, type JSONSchema7, type ToolSet } from "ai";
import { z } from "zod";
import { traced } from "../../ports/tracing";
import { toStrictSchema, type AgentTool } from "../loop";

export const result = (text: string, isError = false) => ({
  content: [{ type: "text" as const, text }],
  details: null,
  isError,
});

export function declareTool(
  declarations: ToolSet,
  definition: Pick<AgentTool, "name" | "description" | "schema" | "strict">,
  execute: (toolCallId: string, args: unknown) => Promise<ReturnType<typeof result>>,
): PiTool {
  const { name, description, schema, strict = false } = definition;
  declarations[name] = tool({
    description,
    strict,
    inputSchema: jsonSchema(toStrictSchema(z.toJSONSchema(schema)) as JSONSchema7),
  });
  return {
    name,
    label: name,
    description,
    parameters: toStrictSchema(z.toJSONSchema(schema, { io: "input" })) as object,
    // Pi can coerce inputs. Enforce the original schema before coercion. Zod says what it
    // expected in each field, and never the value it got.
    prepareArguments(input) {
      const validation = schema.safeParse(input);
      if (!validation.success) {
        const problems = validation.error.issues
          .slice(0, 6)
          .map(({ path, message }) => `${path.join(".") || "(root)"}: ${message}`);
        throw new Error(`Invalid arguments. ${problems.join("; ")}`);
      }
      return input;
    },
    execute: (toolCallId, args) =>
      traced({ name, type: "tool", key: toolCallId, input: () => args }, async (span) => {
        const output = await execute(toolCallId, args);
        span.add({
          output: () => output.content.map(({ text }) => text).join("\n"),
          ...(output.isError && { error: "tool_error" }),
        });
        return output;
      }),
  };
}
