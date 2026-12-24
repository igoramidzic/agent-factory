import type { AgentTool as PiTool } from "@earendil-works/pi-agent-core";
import { jsonSchema, tool, type JSONSchema7, type ToolSet } from "ai";
import { z } from "zod";
import { toStrictSchema } from "../loop";

export const result = (text: string, isError = false) => ({
  content: [{ type: "text" as const, text }],
  details: null,
  isError,
});

/**
 * `strict` has the provider hold the model to the schema. It compiles all strict schemas of
 * a request into one grammar and refuses the request when that is too large, so leave it off
 * for tools whose number grows. Every call is checked against the schema here either way.
 */
export function declareTool(
  declarations: ToolSet,
  definition: { name: string; description: string; schema: z.ZodType },
  execute: PiTool["execute"],
  strict = true,
): PiTool {
  const { name, description, schema } = definition;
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
    // Pi can coerce inputs. Enforce the original schema before coercion,
    // returning field names without copying invalid values into errors.
    prepareArguments(input) {
      const validation = schema.safeParse(input);
      if (!validation.success) {
        const fields = validation.error.issues
          .slice(0, 6)
          .map((issue) => issue.path.join(".") || "(root)")
          .join(", ");
        throw new Error(`Invalid arguments at ${fields}. Check the tool schema.`);
      }
      return input;
    },
    execute,
  };
}
