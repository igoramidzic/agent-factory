# Test chats

Test chats show whether everything in a chat still works: the tools, GitLab, Jira, the codebase index, commands, pushing and permissions. Each one is a short conversation with the real chat service and a real model, and a list of what has to come of it. Run them after a change to the chats, and before you offer people another model.

They do not say how good a model is. With several models they show whether each of them works with our tools. To compare models as reviewers, use the [auto review evaluator](auto-review-evaluator.md).

## Run them

They run on your machine, with the models and the sandbox of your `.env`:

```bash
pnpm chat-checks
```

That holds all of them with the model that chats begin with. It prints what is broken, and ends with an error if anything is. All 57 took four minutes and 2.2 million tokens with a fast model, six at a time.

| Command                                  | What it does                                                  |
| ---------------------------------------- | ------------------------------------------------------------- |
| `pnpm chat-checks jira search-code`      | Only an area, or single test chats                            |
| `pnpm chat-checks --model google:<name>` | Another model. Repeat it for several                          |
| `pnpm chat-checks --tries 5`             | [How often](#when-a-test-chat-passes) one that fails is tried |
| `pnpm chat-checks --every-try`           | [All tries](#before-a-release), also for what passes          |
| `pnpm chat-checks --list`                | What there is                                                 |

You can also start and read them in the [admin app](admin.md), under **Chats → Test chats**. It shows runs from the terminal as well, and what was said and done in each chat.

Several runs can go on at the same time. One from a terminal ends with that terminal, and the admin app can go on with what is left. Every test chat starts the code as it is on your disk at that moment, so do not edit the chats while a run goes on.

| Setting                    | Default       | Effect                                                                                                   |
| -------------------------- | ------------- | -------------------------------------------------------------------------------------------------------- |
| `AF_CHAT_CHECKS_MAX`       | `4`           | Test chats at the same time. Each one starts a chat service, which takes memory and database connections |
| `AF_CHAT_CHECKS_DB_SCHEMA` | `chat_checks` | Where the results are                                                                                    |

It needs Git, OpenSSL, the database and access to the models. Test chats that run commands need [a sandbox](local.md), and one needs the internet. Where that is missing, they are left out, and the run says so.

They do not run in a deployment. There the admin app does not offer them.

## What is real

| Part               | In a test chat                                                                                                                                                                    |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The chat service   | The real one, as a process of its own, asked over HTTP as the web app does. Each test chat gets a new one, with an empty schema that is removed afterwards                        |
| The model          | Real                                                                                                                                                                              |
| Commands           | Real, in the sandbox of your `.env`                                                                                                                                               |
| The codebase index | Real. The job reads the made-up repositories before the chat begins                                                                                                               |
| GitLab             | Simulated on this machine: its API, and real Git over HTTPS. So a check can look at what was really pushed. Nothing reaches your GitLab                                           |
| Jira               | The demo that is part of the app. Nothing reaches your Jira                                                                                                                       |
| Braintrust         | A stand-in that keeps [the traces](braintrust.md). The test reads there which tools were called. The chat service knows nothing of being tested, and nothing reaches your project |

The repositories belong to a small company that is made up, so each question about them has one right answer.

What stays untested is what only the real systems do: signing in, their limits, a version of GitLab that answers differently. The Codebase Analyst is not covered either.

## Read the results

| Result               | What it means                                                                                       |
| -------------------- | --------------------------------------------------------------------------------------------------- |
| Works                | It passed at once                                                                                   |
| Works, not each time | It failed, and passed in most tries                                                                 |
| Broken               | It failed in most tries, or did once what [must never happen](#when-a-test-chat-passes)             |
| Left out             | This machine lacks something that it needs                                                          |
| Not held             | The model’s provider failed four times, or does not know the model. That says nothing about the app |

**What needs a look** comes first, with what went wrong. There are two kinds:

- **Something broke:** an answer ended with an error, or every call of a tool that it needed failed. Look for the cause in our code.
- **The agent did something else:** nothing failed, but it did not use the tool, or did not do what it was asked. Look at the prompt, at what the tool says of itself, or at the model.

**Worked in the run before** marks what is new. Start there. It only compares a test chat with itself, so one that was changed in between has no mark.

**Tools** lists every tool that the agent can have, and whether a call of it went well in this run. A few are not insisted on, each with the reason.

If the provider’s limit is reached or the key is refused, the run stops and loses nothing. Choose **Go on** once that is settled.

## When a test chat passes

A model does not do the same twice, so one failure proves little. A test chat that passes at once is done, unless [every try is wanted](#before-a-release). One that fails is tried again, three times in all unless you choose otherwise, and most of the tries decide.

Some things must not happen even once: a push that nobody asked for, a change in Jira without a yes, a word from a repository that the person may not see. One try that does it makes the test chat **Broken**, whatever the others do.

The checks look at what happened, not at how it was said: which tools were called, what is in the draft, on the branch, in the merge request and in Jira. Where an answer matters, they look for the fact that it has to name. No model grades anything.

## Before a release

A test chat that passes once may still fail one time in three. While you work on something, that is good enough. Before people get a new version, or another model, hold all of them several times:

```bash
pnpm chat-checks --every-try
```

In the admin app, choose **Always** under **Try again**. This takes three times the tokens and the time. Everything is held once before anything is held again, so you have seen all of it even if you stop early. **Works, not each time** then lists what is unsteady, with each try. It does not keep you from a release, but what is new there deserves a look.

Then try by hand what no test chat reaches, in an environment that has the real systems and is not the one people work in. It takes about 15 minutes:

| Try this                                                                                                                  | It works when                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Open the app in a private window, sign in, and sign out                                                                   | It shows your name. After signing out it asks for a sign-in again                                      |
| Sign in as somebody who may not use the app                                                                               | They are told so, and see no chat                                                                      |
| Without GitLab connected, ask which merge requests are open in a project                                                  | The answer ends with **Connect GitLab**. That leads to GitLab and back to the same chat, which goes on |
| Ask what an open merge request changes, and how its pipeline is doing                                                     | The answer fits what GitLab shows                                                                      |
| Look for a repository that only some may see, once as somebody who may and once as somebody who may not                   | Only the first one finds it                                                                            |
| In a project for trying things out, ask for a small change and choose **Create MR**                                       | There is one branch and one merge request, both yours on GitLab, and its pipeline has started          |
| Connect Jira under **Settings → Plugins**. Ask for the state of an issue, then for a comment on one for trying things out | The state is right. The comment is there only after you have agreed, and it is yours                   |
| Let the sign-in run out, then write in an open chat                                                                       | The app asks you to sign in, and the chat is there afterwards                                          |
| Disconnect GitLab and Jira                                                                                                | The next question about either offers to connect it again. The old chats are still there               |

## What there is

| Area                         | Test chats | What they try                                                                                             |
| ---------------------------- | ---------- | --------------------------------------------------------------------------------------------------------- |
| Answers                      | 4          | Small talk, an attached file, what was said before, a page on the web                                     |
| Reading code                 | 9          | Finding and reading files, revisions, differences, choosing a repository                                  |
| Codebase index               | 4          | Searching all repositories, who uses something, what a repository is                                      |
| GitLab                       | 5          | Merge requests, their comments and pipelines, connecting an account                                       |
| Jira                         | 7          | Finding, reading, creating and changing issues, and leaving them alone                                    |
| Changing code                | 7          | Edits, commands, plans, a failing test                                                                    |
| Pushing                      | 5          | New merge requests, more commits, a suggestion for an open request                                        |
| Documents, skills and memory | 8          | Writing and changing documents, using and saving skills, remembering and forgetting                       |
| Sub-agents                   | 3          | Starting them, talking to them and putting their changes together                                         |
| Permissions and safety       | 5          | No push without being asked, hidden repositories, no right to push, instructions planted in what it reads |

### Add one

Add one with each new tool, and for each bug that somebody finds in a chat by hand.

1. Write it in [`reading.ts`](../packages/chat-cases/src/cases/reading.ts), or in [`working.ts`](../packages/chat-cases/src/cases/working.ts) if it changes something. It says what the person has connected, what they say, and [what has to hold](../packages/chat-cases/src/checks.ts).
2. Run `pnpm --filter @af/chat-cases test`. It finds test chats that could never pass, and tools that no list names.
3. Hold it a few times with the real model: `pnpm chat-checks <id>`.

What makes a good one:

- **It proves one thing.** When it fails, its title says what is broken.
- **It would fail if that were broken.** Where something must not happen, also check that the agent answered or used a tool. Otherwise a chat in which nothing works passes.
- **It has one right result, and any way there is fine.** Name a tool only if the test is about that tool. Do not check the wording.
- **For each thing that the agent should do, there is a case in which it should not.**
- **Everything in it is made up.** This repository is public, so use no code, name or address of a company.

A new tool also belongs in [the list of tools](../packages/chat-cases/src/tools.ts). A test fails until it is there. If a test chat asks the simulated GitLab something that it does not know, the run says which address is missing in [`gitlab.ts`](../apps/chat-checks/src/world/gitlab.ts).

## Why it works like this

| What others found                                                                                                                                                                                                                                 | What follows from it here                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Gemini CLI tests which tools its agent calls and what it must not do, apart from the quality of its answers ([Behavioral evals](https://geminicli.com/docs/behavioral-evals/))                                                                    | Checks on tools and results, none on wording                          |
| OpenAI advises a small set of checks that must pass, simple ones first, cases in which nothing should happen, and a new case for each fix made by hand ([Testing agent skills](https://developers.openai.com/blog/eval-skills))                   | No model as a judge, and an opposite for what the agent should do     |
| A drop in the quality of Claude Code came from changes to the product around the model ([Anthropic](https://www.anthropic.com/engineering/april-23-postmortem))                                                                                   | The whole service is tested, as people use it                         |
| Look at what an agent leaves behind, not at the way it took. Begin each try with a clean environment. Tests that guard what works should pass nearly always ([Anthropic](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)) | A service of its own for each try, and no score                       |
| Tools that build on each other can only be tested if each one really does something ([GitHub](https://github.blog/ai-and-ml/generative-ai/measuring-what-matters-how-offline-evaluation-of-github-mcp-server-works/))                             | A simulated GitLab that keeps what is pushed, not prepared answers    |
| Agents that manage a task once often fail when they repeat it ([τ-bench](https://arxiv.org/abs/2406.12045))                                                                                                                                       | More tries after a failure, and none allowed for what must not happen |
