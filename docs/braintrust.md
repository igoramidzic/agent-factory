# Braintrust

The services can record what the agent does in [Braintrust](https://www.braintrust.dev): the turns of chats, the reviews of auto review, the summaries of the codebase index, and every call of a model or a tool within them. It is off until a project is named.

```dotenv
AF_BRAINTRUST_PROJECT=<PROJECT>
BRAINTRUST_API_KEY=<KEY>
```

Set both for each service that should record: the chats, auto review and the job of the index. They can share a project, and `metadata.service` tells them apart. The project is made if it is not there. Restart the service, whose log then says `Recording traces in Braintrust`, or what is wrong with the settings.

| Setting                 | What it is for                                                                                                                                               |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `AF_BRAINTRUST_PROJECT` | The name of the project. Unset, nothing is sent                                                                                                              |
| `BRAINTRUST_API_KEY`    | A key that may write to the project. It is never passed on to commands                                                                                       |
| `BRAINTRUST_API_URL`    | The API of your data plane. `https://api.braintrust.dev` unless set, `https://api-eu.braintrust.dev` in the EU, or the address of one that you host yourself |
| `BRAINTRUST_ORG_NAME`   | Only for a key that belongs to several organizations                                                                                                         |
| `AF_BRAINTRUST_CONTENT` | `true` also sends [the words](#send-the-words-too)                                                                                                           |

## What is recorded

| Trace                     | One for each                                         | Within it                                                                    |
| ------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------- |
| `Chat turn`               | Message in a chat, until its answer                  | Models, tools, commands, sub-agents, pushes, checks of what was asked for    |
| `Side chat`               | Question in a side chat                              | The model                                                                    |
| `Review question`         | Private question about a merge request               | The model                                                                    |
| `Chat feedback`           | Chat that was rated as a whole                       | The rating                                                                   |
| `Name a chat`             | New chat                                             | The model                                                                    |
| `Look at an open request` | Merge request that a project's suggestions looked at | The model                                                                    |
| `Memory settings`         | Message to the assistant on the memory page          | The model, without a word of either                                          |
| `Clean up dictation`      | Dictated message                                     | The model, without a word of either                                          |
| `Review`                  | Commit that auto review looked at                    | The search for defects, the check of each finding, what became of them later |
| `Sum up a repository`     | Repository that the codebase index described         | The model                                                                    |

A turn that waits for a command or a push, or that another process takes over, stays one trace. Each call of a model has its tokens, the time to its first token, its effort, and how it ended. Costs are not sent.

Evaluations [of auto review](auto-review-evaluator.md) and [of the chats](chat-evaluator.md) become experiments in Braintrust. Each evaluation is one, named after it and its model, and each of its trials is a row. The admin app stays the place to choose a model by: its score is that of all test cases together, while Braintrust averages the scores of single trials.

## Scores

All go from 0 to 1.

| Score                | On               | What it says                                                                           |
| -------------------- | ---------------- | -------------------------------------------------------------------------------------- |
| `Response rating`    | `Chat turn`      | What the person thought of the answer: bad 0, fine 0.5, good 1                         |
| `Chat rating`        | `Chat feedback`  | The same about the whole chat                                                          |
| `Findings confirmed` | `Review`         | How many findings the reviewer kept after it checked them                              |
| `Findings accepted`  | `Review`         | Of the findings that people reacted to in some way, how many they fixed or agreed with |
| `Findings fixed`     | `Review`         | How many findings were fixed, once the request is merged                               |
| `Reactions`          | `Review`         | How many of the reactions were good ones                                               |
| `Score`              | Trial            | Bugs found, weighed against false alarms (F1)                                          |
| `Bugs found`         | Trial            | How many of the planted bugs were found                                                |
| `Findings right`     | Trial            | How many findings were no false alarms                                                 |
| `Grades right`       | Trial of a judge | How often it agrees with the grades that are known                                     |

The last three scores of a `Review` come later and change for about a week, on the trace of the request's last review. Taking back a rating takes back its score.

## What is sent

Without `AF_BRAINTRUST_CONTENT`, Braintrust gets facts, numbers and scores: the internal IDs of chats and people, names of repositories, models, tools, skills and evaluations, numbers of merge requests, commits, settings, how things ended, and the reasons that someone picked with a rating. An error is a fixed code, never its text. Names and email addresses of people are not sent. To find out who a user ID is, look it up in the factory's database.

### Send the words too

`AF_BRAINTRUST_CONTENT=true` adds what people write, what models are told and answer, and what tools are given and return. That makes it possible to read a trace, and to build datasets from it. Decide on this with whoever is responsible for the data, because the prompts of chats also hold:

- source code of the repositories, and output of commands
- memories, personal skills and the instructions of projects
- Jira issues, merge requests and their discussions

Everybody who can read the project in Braintrust can then read these, whether or not they may open the chat or the repository.

Some things stay out even then: dictation, the assistant on the memory page, the thinking of models, and pictures and other files, of which only the type is named. Lines that look like a credential are replaced, but that is no guarantee. Long texts are cut.

## When Braintrust cannot be reached

Work never waits for Braintrust and never fails with it. Traces are sent in the background, a few times if need be, and then dropped. What waits is kept in memory, up to a limit, and a service that is told to stop takes up to five seconds to send the rest. The log says at most every ten minutes how much was lost, with the status and never with the text of an answer.

The service needs a way to the host of `BRAINTRUST_API_URL` on port 443, through the proxy if there is one. Nothing is sent from browsers.

## Add a trace

Wrap the work in `traced` from `@af/core`, or use `startSpan` when it has several ends. Models and tools below it are recorded by themselves.

```ts
await traced({ name: "Name a chat", input: () => prompt, facts: { chat: id } }, async (span) => {
  const title = await generateTaskTitle(model, prompt, ticket, signal);
  span.add({ output: () => title, facts: { usable: !!title } });
  return title;
});
```

- Words go into `input`, `output` and `expected`, as functions, which are only called where a deployment records words. `facts` are always sent, so they hold IDs, names, settings and fixed codes.
- Set `private: true` for work whose words must never be sent.
- Give the span a `trace`, and a `key` below that, if another process has to find it again. `amendSpan` adds to it later.
- `recordTraces` from `@af/tracing/testing` is a stand-in for Braintrust in tests.

`@af/tracing` uses the [REST API](https://www.braintrust.dev/docs/api-reference) and not Braintrust's SDK. The first write of a span with the SDK replaces the whole row, while here several processes write to one trace in any order.
