/** Event payloads are not part of the API contract, so every field is read defensively. */
export type Payload = Record<string, unknown>;

/** The first of these fields that holds some text. */
export function str(p: Payload, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = p[key];
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return undefined;
}

/** The first of these fields that holds a number. */
export function num(p: Payload, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const value = p[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return undefined;
}

export const isRecord = (value: unknown): value is Payload =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The objects in a list, or none if it is not one. */
export const records = (value: unknown): Payload[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];
