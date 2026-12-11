/**
 * The parts of the client that run in a browser: no file system, no terminal.
 * They import only the API contract, so a web bundle carries none of the server.
 */
export * from "./account";
export { createClient } from "./client";
export type * from "./client";
export * from "./errors";
export * from "./follow";
