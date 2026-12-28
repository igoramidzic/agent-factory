import type { ConversationTiming, FileCitation } from "../api-contract";
import { analystTool } from "./analyst";
import { keepChecklist } from "./checklist";
import type { Consent } from "./consent";
import { documentTools } from "./documents";
import { connectGitLabTool, gitlabTools } from "./gitlab";
import { jiraTools } from "./jira";
import type { AgentTool } from "./loop";
import { memoryTool } from "./memory";
import { workInRepository } from "./move";
import { proposalTool } from "./proposals";
import { publicationTool } from "./publication-offer";
import { replyTool } from "./request-work";
import { planTools } from "./plan";
import { offeredSkillsTool } from "./skill";
import { skillWriterTools } from "./skill-writer";
import { parentAgentTools, parentMessageTool } from "./subagents";
import type { Progress, Turn } from "./turn";
import { webFetchTool } from "./web";
import { commandTools, editTools } from "./work-tools";

/**
 * Every tool of one turn. `reading` shares the turn's reading limit and goes when that is used
 * up. `acting` stays, so that the turn can still finish what it read for.
 */
export function turnTools(
  turn: Turn,
  progress: Progress,
  consent: Consent,
  timing: ConversationTiming,
  /** What earlier answers cited and still stands. */
  earlier: readonly FileCitation[],
) {
  const { input, repo, analyst, request, subagents, parentAgent, documents } = turn;
  const { skillWriter, offeredSkills, memories, proposals, moveTo } = turn;
  const { signal, onActivity: report } = input;
  const { track } = repo;
  const reading: AgentTool[] = [...repo.tools];
  const acting: AgentTool[] = [];

  if (typeof analyst === "function") reading.push(analystTool(analyst, signal, timing, track));
  const plugin = turn.jira === "disconnected" ? undefined : turn.jira;
  if (plugin) {
    const jira = jiraTools(plugin, signal, track, report);
    reading.push(...jira.reading);
    if (!turn.planning) acting.push(...jira.proposing);
  }
  if (turn.gitlab === "disconnected") acting.push(connectGitLabTool(progress));
  else if (turn.gitlab) reading.push(...gitlabTools(turn.gitlab, signal, track));
  if (turn.web) reading.push(webFetchTool(turn.web, signal, track));
  if (request?.propose) acting.push(replyTool({ ...request, propose: request.propose }, report));

  const publication = publicationTool(turn, progress, consent);
  if (publication) acting.push(publication);
  acting.push(...editTools(turn, progress, consent), ...commandTools(turn, progress));
  if (turn.canMove && moveTo)
    acting.push(
      workInRepository({
        contexts: turn.contexts,
        moveTo,
        busy: () => progress.batched || !!progress.pending || !!progress.moved,
        onMoved: (name) => (progress.moved = name),
        report,
      }),
    );
  if (subagents)
    acting.push(
      ...parentAgentTools(subagents, {
        work: turn.execute || turn.editing,
        ...(turn.editing && { confirmEdit: () => consent.edit() }),
        report,
      }),
    );
  if (parentAgent) acting.push(parentMessageTool(parentAgent, report));

  const { evidence, knownPaths } = repo;
  const { draft, contexts } = turn;
  const { repositoryName } = input;
  const files =
    documents &&
    documentTools(documents, report, {
      evidence,
      earlier,
      knownPaths,
      repositoryName,
      contexts,
      ...(draft && { draft }),
    });
  if (files) acting.push(...(turn.planning ? [files.read] : [files.write, files.edit, files.read]));
  const planner = turn.planning ? planTools(progress, report) : undefined;
  if (planner) acting.push(planner.tool);
  const checklist = turn.checklist && keepChecklist(turn.checklist);
  if (checklist) acting.push(checklist.tool);
  if (skillWriter) acting.push(...skillWriterTools(skillWriter, report));
  if (offeredSkills)
    acting.push(
      offeredSkillsTool(offeredSkills, {
        jira: !!plugin,
        onUse: (skill) => consent.take(skill),
        report,
      }),
    );
  if (memories && memories !== "off" && memories.change)
    acting.push(
      memoryTool(
        // The tool keeps the list current as it changes it.
        { ...memories, change: memories.change },
        { report, confirm: (changes) => consent.remember(changes) },
      ),
    );
  if (proposals)
    acting.push(
      proposalTool(proposals, { asked: (proposal) => consent.carryOut(proposal), report }),
    );
  /** What shows a long call while the model still writes it. */
  const writing = planner ?? files;
  return { reading, acting, writing, checklist };
}
