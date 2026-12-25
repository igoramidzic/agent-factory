/**
 * The parts of the client that run in a browser: no file system, no terminal.
 * They import only the API contract, so a web bundle carries none of the server.
 */
export * from "./account";
export { createClient } from "./client";
export type * from "./client";
export * from "./errors";
export * from "./follow";
export type { Dictation, DictationCut, DictationHandlers } from "./transcription";
export {
  conversationEventSchema,
  type ChatTurn,
  type MessageTurn,
  type ChatProject,
  type Project,
  type SaveProjectRequest,
  type WorkspaceEnvironment,
  type WorkspaceRoute,
  managedWorkspaceRoute,
  workspaceRouteSchema,
  type SaveEnvironmentRequest,
  type ChatIntent,
  type ChatAttachment,
  type ImplementationPlan,
  draftEventSchema,
  publicationActionSchema,
  publicationSchema,
  publicationEventSchema,
  type Publication,
  type PublicationAction,
  type PublicationEvent,
  type PublicationEvidence,
  draftActionSchema,
  draftSchema,
  type Draft,
  type DraftAction,
  type DraftRevision,
  type DraftEvent,
  executionPayloadSchema,
  setupExplanation,
  type SetupFailure,
  type ExecutionPayload,
  type ExecutionResult,
  type ExecutionCommand,
  type ConversationEvent,
  type ConversationPayloads,
  type ConversationTiming,
  type FileCitation,
  type DiscoveryRepository,
  type RepositoryRevision,
  type RepositoryTool,
  type RepositoryToolActivity,
} from "@af/core/api-contract";
