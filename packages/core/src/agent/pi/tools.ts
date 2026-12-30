import type { AgentTool as PiTool } from "@earendil-works/pi-agent-core";
import { jsonSchema, tool, type JSONSchema7, type ToolSet } from "ai";
import { z } from "zod";
import { traced } from "../../ports/tracing";
import { toStrictSchema, type AgentTool } from "../loop";

/** The input of a tool as the model is told of it. */
export const inputOf = (schema: z.ZodType) => toStrictSchema(z.toJSONSchema(schema)) as JSONSchema7;

/** Offers a tool to the model, and to Pi as what carries out its calls. */
export function declareTool(declarations: ToolSet, definition: AgentTool): PiTool {
  const { name, description, schema, strict = false } = definition;
  declarations[name] = tool({
    description,
    strict,
    inputSchema: jsonSchema(inputOf(schema)),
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
        const { content, isError = false } = await definition.run(schema.parse(args), toolCallId);
        span.add({ output: () => content, ...(isError && { error: "tool_error" }) });
        return { content: [{ type: "text", text: content }], details: null, isError };
      }),
  };
}
