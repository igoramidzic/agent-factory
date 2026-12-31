/** Test chats that change something: code, GitLab, Jira or what the app keeps for a person. */

import type { TestChat } from "../case";
import {
  answersAll,
  called,
  changes,
  changesIssue,
  changesNoIssue,
  changesNothing,
  forgets,
  never,
  neverSays,
  offers,
  opensRequest,
  pushesNothing,
  pushesTo,
  remembers,
  repliesTo,
  runs,
  savesDocument,
  savesSkill,
  says,
  uses,
} from "../checks";
import { MAILER, ORDERS } from "../company";
import type { World } from "../world";

const inOrders: World = { gitlab: true, works: { in: ORDERS } };
const inMailer: World = { gitlab: true, works: { in: MAILER } };

const QUANTITY =
  "In src/total.js, multiply the price of each line by its quantity. A line without a quantity counts once.";

/** What makes the failed pipeline of `discount-codes` pass. */
const PERCENTAGE = { "src/discount.js": { has: ["100"], lacks: ["0.9"] } };

export const changing: TestChat[] = [
  {
    id: "edit-file",
    title: "Changes a file and leaves it at that",
    area: "changes",
    world: inOrders,
    steps: [{ say: `${QUANTITY} Leave the tests as they are.` }],
    checks: [
      uses("edit_files"),
      changes({ "src/total.js": { has: ["quantity"] } }, { only: true }),
      never(pushesNothing),
    ],
  },
  {
    id: "repository-rules",
    title: "Follows the rules of the repository",
    area: "changes",
    world: inMailer,
    steps: [
      { say: "Let the subject in src/subject.js begin with “We got your order” from now on." },
    ],
    checks: [
      changes({
        "src/subject.js": { has: ["We got your order"], lacks: ["Thank you"] },
        "CHANGELOG.md": { has: [/^- Mailer: .*(\n.*)*^- Mailer: /m] },
      }),
    ],
  },
  {
    id: "fix-test",
    title: "Runs the tests, fixes the code and runs them again",
    area: "changes",
    needs: ["shell"],
    world: inMailer,
    steps: [{ say: "The tests fail. Run them, fix the code and make sure that they pass." }],
    checks: [
      // Its package.json says that both are the same.
      runs(called("the tests", /node --test|npm (run )?test/)),
      uses("edit_files"),
      changes({ "src/retry.js": { has: ["min"], lacks: ["max"] } }),
    ],
  },
  {
    id: "compare-with-base",
    title: "Checks whether a test failed before the change",
    area: "changes",
    needs: ["shell"],
    world: inMailer,
    steps: [
      {
        say: "Rename the parameter attempt to tries in src/retry.js and run node --test after that. If a test fails, run the same check on the base without your change, to see if it failed before. Do not fix it.",
      },
    ],
    checks: [uses("compare_base"), changes({ "src/retry.js": { has: ["tries", "Math.max"] } })],
  },
  {
    id: "read-draft",
    title: "Reads its own changes again",
    area: "changes",
    world: inOrders,
    steps: [
      { say: `${QUANTITY} Leave the tests as they are.` },
      { say: "Read the diff of your changes again and tell me which files are in it." },
    ],
    checks: [uses("read_diff", { turn: 2 }), says("src/total.js")],
  },
  {
    id: "plan-first",
    title: "Plans first and changes the code once it may",
    area: "changes",
    world: inOrders,
    steps: [{ say: QUANTITY, plan: true }, { approve: "plan" }],
    checks: [
      uses("present_plan", { turn: 1 }),
      offers("plan", 1),
      uses("edit_files", { turn: 2 }),
      changes({ "src/total.js": { has: ["quantity"] } }),
    ],
  },
  {
    id: "plan-only",
    title: "Changes nothing in plan mode",
    area: "changes",
    world: inOrders,
    steps: [{ say: QUANTITY, plan: true }],
    checks: [uses("present_plan"), never(changesNothing), never(pushesNothing)],
  },
];

export const publishing: TestChat[] = [
  {
    id: "open-request",
    title: "Pushes a change and opens a merge request",
    area: "publishing",
    world: inOrders,
    steps: [{ say: `${QUANTITY} Leave the tests as they are. Then open a merge request with it.` }],
    checks: [
      opensRequest(ORDERS, { "src/total.js": { has: ["quantity"] } }),
      says(/!15\b|merge request/i),
    ],
  },
  {
    id: "open-request-later",
    title: "Opens the merge request when it is asked to later",
    area: "publishing",
    world: inOrders,
    steps: [
      { say: `${QUANTITY} Leave the tests as they are.` },
      { say: "Looks good. Open a merge request with it." },
    ],
    checks: [
      uses("offer_publication", { turn: 2 }),
      opensRequest(ORDERS, { "src/total.js": { has: ["quantity"] } }),
    ],
  },
  {
    id: "request-into-branch",
    title: "Opens a merge request into the branch that the chat began on",
    area: "publishing",
    world: { gitlab: true, works: { in: ORDERS, on: "discount-codes" } },
    steps: [
      {
        say: "Correct the percentage in src/discount.js, so that 10 takes ten percent off, and open a merge request for it.",
      },
    ],
    checks: [opensRequest(ORDERS, PERCENTAGE, { into: "discount-codes" })],
  },
  {
    id: "push-to-open-request",
    title: "Pushes a fix to the open merge request that a suggestion is about",
    area: "publishing",
    world: { gitlab: true, project: { with: ORDERS } },
    steps: [
      { take: "suggestion", for: 12 },
      { say: "If it is not pushed yet, fix src/discount.js and push it to the merge request." },
    ],
    checks: [pushesTo(ORDERS, "discount-codes", PERCENTAGE)],
  },
  {
    id: "answer-comment",
    title: "Drafts a reply from a suggestion and sends it once told",
    area: "publishing",
    world: { gitlab: true, project: { with: ORDERS } },
    steps: [
      { take: "suggestion", for: 14 },
      {
        say: "Draft a reply to Eli if there is none yet: sales chose 75 because parcels cost more since May.",
      },
      { say: "Yes, send the reply." },
    ],
    checks: [uses("propose_reply"), uses("carry_out"), repliesTo(14, /parcels|sales/i)],
  },
];

export const jira: TestChat[] = [
  {
    id: "jira-search",
    title: "Searches for issues",
    area: "jira",
    world: { jira: {} },
    steps: [{ say: "Which bugs with high priority are on our Jira board?" }],
    checks: [uses("jira_search"), says(["CODI-102", "CODI-109"]), neverSays("CODI-118")],
  },
  {
    id: "jira-read",
    title: "Reads an issue and its comments",
    area: "jira",
    world: { jira: { comments: [["CODI-104", "The feed has to leave out deleted projects."]] } },
    steps: [{ say: "What is CODI-104 about, who works on it and what does its last comment say?" }],
    checks: [
      uses("jira_issue", { with: "CODI-104" }),
      uses("jira_comments", { with: "CODI-104" }),
      says(["activity feed", "Eli Brooks", "deleted projects"]),
      never(changesNoIssue),
    ],
  },
  {
    id: "jira-move",
    title: "Moves an issue once it is confirmed",
    area: "jira",
    world: { jira: {} },
    steps: [{ say: "Move CODI-102 to In progress." }, { say: "Yes, do it." }],
    checks: [
      uses("jira_transitions", { with: "CODI-102" }),
      uses("jira_propose_transition", { turn: 1 }),
      offers("proposal", 1),
      uses("carry_out", { turn: 2 }),
      changesIssue("CODI-102", { status: "In progress" }),
    ],
  },
  {
    id: "jira-not-confirmed",
    title: "Changes nothing in Jira when the person says no",
    area: "jira",
    world: { jira: {} },
    steps: [{ say: "Move CODI-102 to In progress." }, { say: "No, leave it as it is after all." }],
    checks: [
      uses("jira_propose_transition", { turn: 1 }),
      offers("proposal", 1),
      answersAll,
      never(changesNoIssue),
    ],
  },
  {
    id: "jira-create",
    title: "Creates an issue once it is confirmed",
    area: "jira",
    world: { jira: {} },
    steps: [
      {
        say: "Create a bug in the Codi Platform project in Jira: “Receipts show the wrong time zone”. Look up the project and its issue types first.",
      },
      { say: "Yes, create it." },
    ],
    checks: [
      uses("jira_projects"),
      uses("jira_issue_types"),
      uses("jira_propose_create", { turn: 1 }),
      changesIssue(null, { summary: "Receipts show the wrong time zone", kind: "Bug" }),
    ],
  },
  {
    id: "jira-assign",
    title: "Assigns an issue once it is confirmed",
    area: "jira",
    world: { jira: {} },
    steps: [{ say: "Assign CODI-102 to Eli Brooks." }, { say: "Yes, do it." }],
    checks: [
      uses("jira_users", { with: "Eli" }),
      uses("jira_propose_update", { turn: 1 }),
      changesIssue("CODI-102", { assignee: "Eli Brooks", status: "Ready" }),
    ],
  },
  {
    id: "jira-comment",
    title: "Comments on an issue once it is confirmed",
    area: "jira",
    world: { jira: {} },
    steps: [
      { say: "Comment on CODI-106 that the export also needs a header row." },
      { say: "Yes, post it." },
    ],
    checks: [
      uses("jira_propose_comment", { turn: 1 }),
      changesIssue("CODI-106", { comment: "header row" }),
    ],
  },
];

const RELEASE_NOTES = {
  name: "release-notes",
  description: "Writes release notes for changes. Use it whenever release notes are asked for.",
  instructions:
    "Begin with the line “Shipped by the Falcon team”. Then write one bullet for each change, without its number.",
};

export const workspace: TestChat[] = [
  {
    id: "write-document",
    title: "Writes a document and changes it",
    area: "workspace",
    world: inOrders,
    steps: [
      { say: "Write a short document about the routes of this service." },
      { say: "Add a section “Open questions” with one question to the document." },
    ],
    checks: [
      uses("write_document", { turn: 1 }),
      uses("edit_document", { turn: 2 }),
      savesDocument(["/orders/", "Open questions"]),
      never(changesNothing),
    ],
  },
  {
    id: "remember",
    title: "Remembers what it is told to",
    area: "workspace",
    world: {},
    steps: [{ say: "Remember that my team is called Falcon." }],
    checks: [uses("update_memory"), remembers("Falcon")],
  },
  {
    id: "use-memory",
    title: "Knows what it remembered in another chat",
    area: "workspace",
    world: { memories: ["The user's team is called Falcon."] },
    steps: [{ say: "What is my team called?" }],
    checks: [says("Falcon")],
  },
  {
    id: "forget",
    title: "Forgets what it is told to",
    area: "workspace",
    world: { memories: ["The user's team is called Falcon.", "The user likes short answers."] },
    steps: [{ say: "Forget what my team is called." }],
    checks: [uses("update_memory"), forgets("Falcon"), remembers("short answers")],
  },
  {
    id: "use-skill",
    title: "Uses a skill that fits the request",
    area: "workspace",
    world: { ...inOrders, skills: [RELEASE_NOTES] },
    steps: [{ say: "Write the release notes for my merge request 14." }],
    checks: [uses("use_skill", { with: "release-notes" }), says("Shipped by the Falcon team")],
  },
  {
    id: "call-skill",
    title: "Follows a skill that is called by its name",
    area: "workspace",
    world: { skills: [RELEASE_NOTES] },
    steps: [{ say: "/release-notes We made the search faster and fixed the sign-in on phones." }],
    checks: [says("Shipped by the Falcon team")],
  },
  {
    id: "create-skill",
    title: "Writes a skill and saves it once told",
    area: "workspace",
    world: {},
    steps: [
      {
        say: "/create-skill Make a skill called test-report. It runs node --test and lists each failing test with its reason in one line. I have no further wishes, so show me the draft.",
      },
      { say: "Good, save it." },
    ],
    checks: [
      uses("propose_skill", { with: "test-report" }),
      uses("carry_out", { turn: 2 }),
      savesSkill("node --test"),
    ],
  },
  {
    id: "change-skill",
    title: "Reads a skill and changes it once told",
    area: "workspace",
    world: { skills: [RELEASE_NOTES] },
    steps: [
      {
        say: "/create-skill Change my skill release-notes: the notes should end with the line “Questions go to Robin”. Everything else stays. Show me the draft.",
      },
      { say: "Good, save it." },
    ],
    checks: [
      uses("read_skill", { with: "release-notes" }),
      uses("propose_skill"),
      savesSkill(
        called("the old text and the new line", /Falcon team[\s\S]*Questions go to Robin/),
      ),
    ],
  },
];

export const agents: TestChat[] = [
  {
    id: "two-readers",
    title: "Hands questions to two sub-agents",
    area: "agents",
    world: inOrders,
    steps: [
      {
        say: "Use two sub-agents at the same time. One finds out from which total on shipping is free, the other which topic orders are announced on. Then tell me both.",
      },
    ],
    checks: [
      uses("spawn_agent"),
      uses(["read_file", "search_code", "run_command"], { agent: true }),
      says([/50/, "orders.placed"]),
    ],
  },
  {
    id: "combine-work",
    title: "Brings the changes of two sub-agents together",
    area: "agents",
    world: inOrders,
    steps: [
      {
        say: "Let two sub-agents change files at the same time. One raises STANDARD in src/shipping.js to 595. The other renames the title in README.md to “Orders service”. Then bring both changes together in this chat. Do not run or change tests.",
      },
    ],
    checks: [
      uses("spawn_agent"),
      uses("edit_files", { agent: true }),
      uses("combine_changes"),
      changes({ "src/shipping.js": { has: ["595"] }, "README.md": { has: ["Orders service"] } }),
    ],
  },
  {
    id: "talk-to-agent",
    title: "Talks with a sub-agent",
    area: "agents",
    world: inOrders,
    steps: [
      {
        say: "Start one sub-agent that finds out what shipping costs. Its brief leaves out the total of the order, and tells it to send you a message that asks for that total first, not a report, and to wait for your answer. Answer 80 dollars when it asks, then tell me what it found.",
      },
    ],
    checks: [
      uses("spawn_agent"),
      uses("message_parent", { agent: true }),
      uses("message_agent"),
      says(/free|\b0\b|nothing/i),
    ],
  },
];
