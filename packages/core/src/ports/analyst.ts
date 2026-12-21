/** Bound to the requester by the API. No model-selected host or credentials. */
export type CodebaseAnalyst = (question: string, signal: AbortSignal) => Promise<string>;

/** The requester cannot access the analyst. Never expose upstream error text. */
export class AnalystAccessError extends Error {}
