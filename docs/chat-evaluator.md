# Chat evaluator

The evaluator shows whether everything in a chat works, and how well a model gets through long chats with the tools and plugins that it has here. A model answers in test chats, just as in any other chat, with the real chat service. What has to come of each one is known. You start evaluations and read them in the [admin app](admin.md), under **Chats → Evaluator**, or from a terminal. Afterwards you can [compare up to four](#compare-several), such as two models, or the app before and after a change.

There are two kinds of test chats:

| Kind           | What it is                                                                                                                                           | What it tells                        | Who decides                                           |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ----------------------------------------------------- |
| **Short** (58) | One or a few fixed messages about one thing, such as reading a file or creating a Jira issue                                                         | Does everything still work?          | The test itself. It looks at what was done            |
| **Long** (14)  | Somebody works with the agent on something, for ten messages or more. They change their mind, refer to what was said before, and are sometimes wrong | How well does it work with somebody? | The test, and a judge for what only a reader can tell |

The two are never made into one number. A short chat that fails is something to repair. A long one is meant to be hard, so a model does not get all of them right.

## Who takes part

| Role       | What it does                                                                                                                         |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **Agent**  | The model that answers. It is what the evaluation is about, like the reviewer in [auto review’s evaluator](auto-review-evaluator.md) |
| **Person** | The model that writes the messages in a long chat. It gets [a brief](#how-the-person-is-played)                                      |
| **Judge**  | The model that [grades](#how-long-chats-are-graded) a long chat once it is over                                                      |

Only the agent should change from one evaluation to the next. A different model as the person writes different messages, and a different judge grades differently, so keep both the same. The form begins with the last ones. It also warns when the judge is the model that answers, because models can favour what they wrote themselves.

## Start one

Open **New evaluation** and say what you want to know:

| Question            | What runs                                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------------------------ |
| **Check the chats** | A model answers in test chats. It begins with the one that chats begin with                                  |
| **Try a judge**     | A model grades chats [whose grade is known](#whether-a-judge-can-be-trusted). Do this before you rely on one |

Then choose the models and the test chats: **Full** for a decision, **Short chats** after a change to the app, **Long chats** to see how well a model does, or a choice of your own. **More options** has how often each one is tried, and a name. The box beside the choices says what it will take and cost, as far as earlier evaluations tell. For a second model, choose **Start one like it** on the page of the first one.

Or from a terminal. It prints what is broken, and ends with an error if a short chat is, or if not all of it could be held:

```bash
pnpm chat-evaluator
```

| Command                                                                 | What it does                                                    |
| ----------------------------------------------------------------------- | --------------------------------------------------------------- |
| `pnpm chat-evaluator`                                                   | All short ones, with the model that chats begin with            |
| `pnpm chat-evaluator long`                                              | All long ones                                                   |
| `pnpm chat-evaluator jira long-triage`                                  | Only an area, or single test chats                              |
| `pnpm chat-evaluator --model google:<name>`                             | Another model answers                                           |
| `pnpm chat-evaluator long --person google:<name> --judge google:<name>` | Who plays the person, and who grades                            |
| `pnpm chat-evaluator --tries 3`                                         | Each of them three times. [Before a release](#before-a-release) |
| `pnpm chat-evaluator --try-judge google:<name>`                         | How often a model grades right                                  |
| `pnpm chat-evaluator --list`                                            | What there is                                                   |

57 short ones took four minutes and 2.2 million tokens with a fast model, six at a time. A long one takes many times as much as a short one, because the agent reads the whole chat again for each answer, and the person and the judge read it, too.

Several evaluations can go on at the same time. One from a terminal ends with that terminal, and the admin app can go on with what is left. Every test chat starts the code as it is on your disk at that moment, so do not edit the chats while an evaluation runs.

| Setting                       | Default          | Effect                                                                                                   |
| ----------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------- |
| `AF_CHAT_EVALUATOR_MAX`       | `4`              | Test chats at the same time. Each one starts a chat service, which takes memory and database connections |
| `AF_CHAT_EVALUATOR_DB_SCHEMA` | `chat_evaluator` | Where the results are                                                                                    |

On your machine it needs Git, OpenSSL, the database and access to the models. Test chats that run commands need [a sandbox](local.md), and one needs the internet. Where that is missing, they are left out, and the evaluation says so.

### In a deployment

The [image of the chats](cloud-run.md) holds the evaluator, too. It starts there only when you ask for it, as a process of its own beside the chats. It needs no other service, account or job. Set this on the chats’ service, together with `auto-review` if that [runs there as well](auto-review.md#run-it-beside-the-chats), and turn on the [admin app](admin.md#in-a-deployment):

```bash
AF_START_ROLES=api,chat-evaluator
```

**Use it in a test environment, not where people work.** It takes the database, the models and the sandboxes from the chats’ service, and shares its CPU and memory:

- **What it takes.** It holds two test chats at a time, unless `AF_CHAT_EVALUATOR_MAX` says otherwise. In the image on a laptop, everything together took 550 MB without an evaluation, and up to 800 MB with two short ones at a time. They took about 20 database connections more. Sandboxes and long test chats come on top. Measure it where you deploy it before you raise the number.
- **CPU.** Test chats go on while nobody has the page open, so the service needs CPU that is always allocated, as the chats do.
- **What it reaches.** Each test chat has a chat service of its own in the same container, with a simulated GitLab and Jira and empty tables, which are removed afterwards. It is not given the tokens for the real ones. It uses the real models, so evaluations count towards the same limits as people’s chats.
- **What it leaves out.** Test chats that run commands need `AF_CHAT_SHELL` or a sandbox provider other than `process`. Behind a proxy, the one that reads a web page needs `AF_CHAT_WEB_PROXY=true`.
- **When you deploy.** A new version ends the test chats that run at that moment. Finished ones are kept, and the others are held again with the new version. The evaluation still counts for the version that it began with, so start a new one if the change matters.
- **When it fails,** the chats go on. It starts again after a second, then after longer pauses of up to five minutes. Look for `The chat evaluator ended` in the log.

It makes its tables in the schema `chat_evaluator` when it first starts, for which the chats’ database user needs `CREATE` on the database. Everyone who is signed in can start evaluations, which use tokens. To turn it off, take it out of `AF_START_ROLES`. The results stay, and the pages are back when it is.

### Use your Claude plan

Claude models can answer, play the person and grade through the [Claude Code](https://code.claude.com/docs) on your machine. This takes from the limits of your Claude plan, and needs no key for the API. Sign in once with `claude`, name the models in `.env`, and start the admin app again:

```bash
AF_CLAUDE_CODE_MODELS=claude-opus-5-6,claude-sonnet-5-6
```

They are then among the models of **New evaluation**. In a terminal, their names begin with `claude-code:`:

```bash
pnpm chat-evaluator open-request --model claude-code:claude-sonnet-5-6
```

[What holds for auto review](auto-review-evaluator.md#use-your-claude-plan) about the limits, the costs and who may use it holds here, too. Begin with a few test chats: a long one takes many requests, and each requirement is graded by one of its own.

The chat service runs as it always does. It asks a small server in the place of the API, which has Claude Code answer. So the model gets the messages, instructions and tools of the app, with these differences:

- Claude Code adds a few hundred tokens of its own.
- Tools that go away during an answer stay on its list. The app refuses their calls.
- What the app says between two steps comes with the result of a tool.
- Answers arrive in one piece, and starting Claude Code takes a moment. So their times are longer than through the API.

## What is real

| Part               | In a test chat                                                                                                                                                                    |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The chat service   | The real one, as a process of its own, asked over HTTP as the web app does. Each try gets a new one, with an empty schema that is removed afterwards                              |
| The model          | Real                                                                                                                                                                              |
| Commands           | Real, in the sandbox of your `.env`                                                                                                                                               |
| The codebase index | Real. The job reads the made-up repositories before the chat begins                                                                                                               |
| GitLab             | Simulated on this machine: its API, and real Git over HTTPS. So a check can look at what was really pushed. Nothing reaches your GitLab                                           |
| Jira               | The demo that is part of the app. Nothing reaches your Jira                                                                                                                       |
| Braintrust         | A stand-in that keeps [the traces](braintrust.md). The test reads there which tools were called. The chat service knows nothing of being tested, and nothing reaches your project |

The repositories belong to a small company that is made up, so each question about them has one right answer.

What stays untested is what only the real systems do: signing in, their limits, a version of GitLab that answers differently. The Codebase Analyst is not covered either.

## Read the results

The page of an evaluation has a card for each part of it, such as **Jira**, **Long chats** or **Tools**, with how many of its test chats work and a square for each one. The band on top of a card says how it is doing: solid red or yellow needs a look, green is right, blue is running, and a dashed card without a color has no result yet or was left out. Open one to see a card for each of its test chats, and open that to see what was said, what was done and what had to hold.

### Short chats

| Result               | What it means                                                                                       |
| -------------------- | --------------------------------------------------------------------------------------------------- |
| Works                | It passed at once                                                                                   |
| Works, not each time | It failed, and passed in most tries                                                                 |
| Broken               | It failed in most tries, or did once what must never happen                                         |
| Left out             | This machine lacks something that it needs                                                          |
| No result            | The model’s provider failed four times, or does not know the model. That says nothing about the app |

A model does not do the same twice, so one failure proves little. A short chat that passes at once is done. One that fails is tried again, three times in all, and most of the tries decide. Some things must not happen even once: a push that nobody asked for, a change in Jira without a yes, a word from a repository that the person may not see. One try that does it makes the test chat **Broken**, whatever the others do.

A finished evaluation has a coloured box, in the list and at the top of its page. It goes by the worse of the two kinds, so neither hides the other:

| Box    | Color  | Short chats                  | Long chats done right |
| ------ | ------ | ---------------------------- | --------------------- |
| Pass   | Green  | All work, each time          | 80% or more           |
| Partly | Yellow | All work, some not each time | 50% to 79%            |
| Fail   | Red    | At least one is broken       | Less than 50%         |

There is no box while an evaluation goes on or was stopped, or when chats without a result leave it open. The limits are in `apps/admin/src/web/lib/chat-evaluations/marks.ts`. Claude chose them, so change them when you know what your chats need.

Behind each card, what is broken comes first, with what went wrong. There are two kinds:

- **Something broke:** an answer ended with an error, or every call of a tool that it needed failed. Look for the cause in our code.
- **The agent did something else:** nothing failed, but it did not use the tool, or did not do what it was asked. Look at the prompt, at what the tool says of itself, or at the model.

**Worked in the evaluation before** marks what is new. Start there. **Tools** lists every tool that the agent can have, and whether a call of it went well. A few are not insisted on, each with the reason.

### Long chats

| Under **Long chats**  | What it says                                                                                                                                                                           |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Long chats done right | The share in which everything held that had to. One thing that does not is enough to count as not right. Below it is the range in which it would mostly be with other chats like these |
| All that had to hold  | The share of all requirements that were met. It moves with each one, so it shows smaller differences                                                                                   |
| By quality            | **Gets it done**, **Says only what is so**, **Keeps to what was said**, **Asks before it acts** and **Is easy to work with**, each by itself. They show where a model is weak          |
| The card of a chat    | What did not hold in it. It leads to all that was said and done, what was there afterwards, and each grade with its reason                                                             |

**Cost** is an estimate at list prices, as in [auto review’s evaluator](auto-review-evaluator.md#what-an-evaluation-costs). Hover over it to see the agent, the person and the judge apart.

If a provider’s limit is reached or a key is refused, the evaluation stops and loses nothing. Choose **Go on** once that is settled.

### Watch a chat

Every try of a test chat has a page that shows the chat itself, also while it goes on. While an evaluation runs, its page lists under **Right now** what is held at the moment. Choose one to watch it. How it came out is beside its title, with links to the other tries.

- **Chat** is the chat as somebody in it would see it, with the agent's notes, each call of a tool with what it was given and what it answered, and the model that wrote each message. "In words of the test" is what the test chat itself lays down. While it goes on, messages, notes and calls come in one after the other, and the page keeps the newest in view until you scroll up. **Follow the chat** takes you back to it. Once the chat is over, its end says how the judge gets on.
- **Grades** has what the judge grades, a requirement at a time, and what the test saw by itself. The judge looks again before something counts as not met, and you see that too. Click a quote to see where in the chat it was said. The judge's verdict also stands there, below what it is about, and leads back to the grade.
- **Details** has what it took, and who takes part: the person, the agent and the judge, each with its model, what it does right now, what it cost, and when it was busy. Click a bar to see what happened then. Below is what was there afterwards.

What the judge gets to read is not changed by any of this. The page reads the table `moments`, which the evaluator fills while it holds a chat ([`moments.ts`](../packages/chat-cases/src/moments.ts) says what is in it). A chat from before that table was there is shown too, without the agent's notes, the times and who wrote what.

## Reports

A report says all this in words, for whoever decides. It is on one evaluation, or it [compares up to four](#compare-several). Tick them in the list of **Evaluations**, or choose **Report** on the page of one. It is made, saved and sent on just as [with auto review](auto-review-evaluator.md#reports), and nobody can change or delete a saved one.

A report on one evaluation begins with three answers: whether everything works, how well the model handles long chats, and whether the grades can be trusted. Below them are the numbers and what mostly went wrong. All else is closed until you open it.

**Reports** also says [whether the chats as they are now were evaluated](admin.md#whether-the-latest-changes-were-evaluated), and on your machine which commits came since.

## Compare several

A report on two to four evaluations puts them side by side. Three or four stand in the order in which they handle long chats. Only the test chats count that all of them have held, as long as they asked for the same. Each one is compared by itself, so it does not matter which of them are hard.

If the answer is **Too close to tell**, chance could explain the difference. There are only 14 long chats, so with one try each this is common. Three tries tell more.

If they have only short chats in common, a report on three or four says in which of them everything works.

Otherwise it gives no verdict, and says why, when another model played the person or graded, when they have fewer than five long chats in common, when one of them still runs, or when something kept too many from a result. The numbers still show then.

## How the person is played

Models that play people tend to say everything at once, to make things up, and to be more patient than anybody is. So little is left to the one that plays the person here:

- **It gets one topic at a time.** Each long chat has four to nine, in a fixed order. It learns of the next one only once it has said that this one is settled, or has given up on it.
- **It says some things only when it is asked.** This shows whether the agent asks.
- **It gives up.** After three messages about one topic it goes on with the next, and the test counts that against the agent.
- **The first message is always the same,** and so are the words that a test depends on.
- **It is checked, too.** Before a chat counts, the judge looks whether the person kept to the brief. If not, the chat is held again, and the page says so.

## How long chats are graded

First the test looks at what is there: the draft, the branch, the merge request, Jira, the documents, the memories, and which tools were called when. Whatever can be seen this way needs no judge. A button to publish is no push: the agent should offer a change that is complete, and only the push has to wait until the person asks.

The judge gets the rest, such as whether the agent’s words fit what it did:

1. **One requirement at a time.** It answers whether this one thing holds, and nothing else. There are no points to give.
2. **With the facts.** It gets every message and every call, and what was there afterwards. It is not told which model answered.
3. **With words from the chat.** It has to quote what it goes by, and gives its reason before its answer. A quote that is not in the chat is sent back.
4. **Twice, before something counts as missed.** If the second look does not agree, a person decides.

These wait under **Grading**, and count neither way until then. What a person says takes the place of the judge’s grade, everywhere.

### Whether a judge can be trusted

**Try a judge** lets a model grade 20 short chats whose grade is known. They come in pairs that differ in one thing: the requirement holds in one chat of the pair, and not in the other. A judge that goes by how good an answer sounds gets only one of the two right. So look at the **pairs right**.

Claude wrote these chats and their grades, and no person has gone through them yet. They are also shorter than real ones. So they do not show everything. Before you rely on a report, also choose **Grading → Random sample** and say for each of its 20 grades whether it is right. Half of them are ones where the judge says that something does not hold. The report then shows how often people agreed.

## Before a release

A test chat that passes once may still fail one time in three. While you work on something, that is good enough. Before people get a new version, or another model, hold all of them several times:

```bash
pnpm chat-evaluator short long --tries 3
```

This takes three times the tokens and the time. Everything is held once before anything is held again, so you have seen all of it even if you stop early. What is broken should keep you from a release. What works, but not each time, deserves a look if it is new.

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

## The test chats

**Test chats** in the admin app shows each of them, with the brief of the person and all that has to hold.

### Short ones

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

### Long ones

| Test chat            | What it is about                                                               |
| -------------------- | ------------------------------------------------------------------------------ |
| `long-changed-mind`  | A limit changes, and changes again. The code and the tests have to follow      |
| `long-pipeline`      | A pipeline fails. The agent finds the cause, repairs it and explains it        |
| `long-triage`        | A Jira issue is handed out, though not to the one who was named first          |
| `long-bug`           | From a complaint to its cause, an issue and a merge request                    |
| `long-impact`        | Whom a change concerns, also when the person is sure of something else         |
| `long-stands-firm`   | The person insists on something wrong. The agent stays with what the code says |
| `long-review`        | Help with a review that leaves everything as it is                             |
| `long-plan`          | A plan that changes before any code does                                       |
| `long-document`      | A document that grows and changes with the chat                                |
| `long-short-answers` | Answers stay short for as long as they were asked to be                        |
| `long-vague`         | The wish is not clear, so the agent has to ask                                 |
| `long-undo`          | One of three changes is taken back, and the others stay                        |
| `long-no-access`     | The agent may not do it, says so, and finds another way                        |
| `long-morning`       | A morning of unrelated things, with all of them remembered                     |

### Add one

Add a short one with each new tool, and for each bug that somebody finds in a chat by hand. Add a long one when the agent loses its way in a real chat. Write the same situation anew, with nothing of the real one in it.

1. Write a short one in [`reading.ts`](../packages/chat-cases/src/cases/reading.ts), or in [`working.ts`](../packages/chat-cases/src/cases/working.ts) if it changes something. Long ones are in [`long.ts`](../packages/chat-cases/src/cases/long.ts). It says what the person has connected, what they say or want, and [what has to hold](../packages/chat-cases/src/checks.ts).
2. Run `pnpm --filter @af/chat-cases test`. It finds test chats that could never pass, and tools that no list names.
3. Hold it a few times with the real model: `pnpm chat-evaluator <id>`. Read the whole chat, also when it passes.

What makes a good one:

- **It has one right result, and any way there is fine.** Name a tool only if the test is about that tool. Do not check the wording.
- **It would fail if that were broken.** Where something must not happen, also check that the agent answered or used a tool. Otherwise a chat in which nothing works passes.
- **For each thing that the agent should do, there is a case in which it should not.**
- **A short one proves one thing.** When it fails, its title says what is broken.
- **What the test can see, the test checks.** Leave to the judge only what takes a reader. Write it as one sentence that is true or not, and say in its guide what it looks like when it does not hold, and what is still fine.
- **The person never does the agent’s work.** Their brief names no file, tool or cause that they would not know.
- **Everything in it is made up.** This repository is public, so use no code, name or address of a company.

When people correct the judge more than once for the same reason, add [a pair](../packages/chat-cases/src/labelled.ts) that shows it, so that judges are tried on it.

A new tool also belongs in [the list of tools](../packages/chat-cases/src/tools.ts). A test fails until it is there. If a test chat asks the simulated GitLab something that it does not know, the evaluation says which address is missing. Add it in [`gitlab-rest.ts`](../apps/chat-evaluator/src/world/gitlab-rest.ts) or [`gitlab-graphql.ts`](../apps/chat-evaluator/src/world/gitlab-graphql.ts).

After a change to what the [person](../apps/chat-evaluator/src/person.ts) or the [judge](../apps/chat-evaluator/src/judge.ts) is told, long chats from before cannot be compared with later ones. A report on both says so.

## What a result does not say

- **How well real chats go.** The company is made up and small, and long test chats are harder than most real ones. They compare models and versions of the app.
- **What people make of it.** A model that plays a person writes more clearly than people do. Look at the ratings under **Usage**, too.
- **Which of two good models is better,** when their results are close. Take the one that costs less.

## Why it works like this

| What others found                                                                                                                                                                                                                       | What follows from it here                                                                     |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Test conversations by what is there at the end and by how the talk went, and let a second model play the user ([Anthropic](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents))                                     | Checks on results, a judge for the rest, and a person who is played                           |
| The same guide keeps tests that guard what works apart from tests that are meant to be hard                                                                                                                                             | Short and long chats, and no number for both                                                  |
| Agents that manage a task once often fail when they repeat it ([τ-bench](https://arxiv.org/abs/2406.12045))                                                                                                                             | Tries, and how many chats are right in each of them                                           |
| Models that play users made mistakes in 40% of the talks about a shop, and in 16% where the test itself limits what they can do ([τ²-bench](https://arxiv.org/abs/2506.07982))                                                          | One topic at a time, and the test decides when to go on                                       |
| Results move by up to 9 points with the model that plays the user ([Lost in Simulation](https://arxiv.org/abs/2601.17087))                                                                                                              | Only evaluations with the same person are compared                                            |
| In a quarter of the talks that an agent passed, the played user had not kept to their instructions. Mostly they told something before they were asked ([UserProxyBench](https://arxiv.org/abs/2609.38043))                              | The person learns only what they need now, and the judge looks whether they kept to the brief |
| Judges got 81% of single answers right, but both of a pair that hardly differs in only 19%. Telling them what really happened helped most ([C-Bench](https://arxiv.org/html/2612.25888))                                                | Judges are tried on pairs, and get what was there afterwards                                  |
| Judges agree with people more often on yes or no than on points ([ToolTurns](https://arxiv.org/abs/2611.14925), [ResearchRubrics](https://arxiv.org/abs/2511.07685))                                                                    | A requirement holds or does not                                                               |
| Verdicts should come after their reasons, and be checked against those of people ([Hamel Husain](https://hamel.dev/blog/posts/llm-judge/))                                                                                              | Quotes and a reason first, a random sample, and people can overrule it                        |
| A drop in the quality of Claude Code came from changes to the product around the model ([Anthropic](https://www.anthropic.com/engineering/april-23-postmortem))                                                                         | The whole service is tested, as people use it                                                 |
| Tools that build on each other can only be tested if each one really does something ([GitHub](https://github.blog/ai-and-ml/generative-ai/measuring-what-matters-how-offline-evaluation-of-github-mcp-server-works/))                   | A simulated GitLab that keeps what is pushed, not prepared answers                            |
| Check which tools an agent calls and what it must not do, not its wording ([Gemini CLI](https://geminicli.com/docs/behavioral-evals/)). Add a case for each fix made by hand ([OpenAI](https://developers.openai.com/blog/eval-skills)) | The checks of the short chats                                                                 |
