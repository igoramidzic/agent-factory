# Auto review evaluator

The evaluator shows which model reviews best, and how big a change it can handle. In an evaluation, several models review the same test pull requests, just as [auto review](auto-review.md) would. What is wrong in each of these is known, so what the models find can be graded. You start evaluations and read them in the [admin app](admin.md), under **Auto review → Evaluator**.

They never touch a real request. Nothing is written to a code host, and the models only get code that was written for this.

## Start one

Open **New evaluation** and choose:

| Choice        | What to know                                                                                                                                                                                    |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Models        | Those of `AF_AVAILABLE_MODELS`, the one that reviews now, and `AF_AUTHOR_MODEL`. The same model with another effort counts as another one                                                       |
| Pull requests | [Those of the codebases](#the-test-pull-requests) make up the score. **The same bugs in ever larger changes** shows [how big a change a model can handle](#how-big-a-change-a-model-can-handle) |
| Tries         | A model does not say the same twice. With one try on all pull requests, two models have to be about 15 points apart before you can rely on the difference. With three, about 8 are enough       |
| Judge         | The model that [grades what they find](#how-findings-are-graded). Keep the same one, because scores by different judges cannot be compared                                                      |
| Token limit   | Nothing more starts once the evaluation has used this many. It can go on later                                                                                                                  |

The page says how many reviews that makes, and what they will take as far as earlier ones tell.

**On your machine** the admin app runs them in a process of its own, four at once, or as many as `AF_AUTO_REVIEW_EVALUATIONS` says. It needs nothing but access to the models in `.env`. When the app ends, what is left waits until you choose **Go on**.

**In a deployment** auto review runs them besides the real reviews. It runs none until a setting says how many at once:

```bash
AF_AUTO_REVIEW_EVALUATIONS=2
```

- Everyone who [may open the admin app](admin.md#who-sees-it) can start evaluations then. They use tokens like real reviews do, from the same account and within the same limits.
- The chats’ service offers the models, and auto review runs them. So auto review needs access to each of them.
- If auto review signs in to the database as another user than the chats, name the chats’ user in `AF_AUTO_REVIEW_READERS`. With the setting above, that user may start evaluations, too.

## Read the results

| On the page          | What it says                                                                                                                                                                                                                                   |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Score                | Up to 100. Missing a bug and raising a false alarm lower it alike. The bar is the range in which the score would lie on other pull requests of this kind, 19 times out of 20                                                                   |
| Behind the best      | On the pull requests that both have reviewed. **Too close to tell** means that chance could explain the difference. Then the model that uses fewer tokens is the better choice                                                                 |
| False alarms         | Wrong findings in a review, on average. People stop reading a reviewer that is often wrong, so look at this number by itself, too                                                                                                              |
| Tokens and time      | What the model took for a review. What the judge used is not in it                                                                                                                                                                             |
| Which bugs they find | By where the proof is, by kind and by severity. **Promise not kept** is what [the author said and the change does not do](#promises-that-a-change-does-not-keep). Bugs whose proof is in a file that the change does not touch are the hardest |
| Every review         | What a model said, next to what is known. Correct a grade there if it is wrong                                                                                                                                                                 |

An evaluation on nothing but pull requests without a bug has no score. Its models are ordered by how often they raise no false alarm.

**Models** takes all evaluations together. It ranks the models, and shows how the score of each one changed. When a pull request, the judge or what the reviewer is told changes, older reviews leave the ranking. They stay in the chart, where a line joins only scores that can be compared.

Not every review ends with a result:

- **The model came to none.** It took more than 20 minutes or too many steps, declined, or sent something that cannot be used. This counts as a review that found nothing.
- **Its provider failed,** or was so slow that the time ran out. The review is tried up to four times. If that does not help, it is left out, because it says nothing about the model.
- **The account has reached its limit, or its key is refused.** The evaluation stops, and loses nothing. Choose **Go on** once that is settled.

Some providers let another model answer when one declines. The results name that model.

Where [Braintrust](braintrust.md) is set up, each model of an evaluation is an experiment there, and each review a trace in which you can see what it did.

## How big a change a model can handle

These pull requests come in steps. Each one merges the same few changes to a service, and with them the same bugs. The smallest has nothing else in it. The others bring one, two, four or more new services, in which no bug is known. What a model finds in the smallest and not in a bigger one, it misses because of the size.

The page names the biggest change in which a model still finds four fifths of what it finds in the smallest. A review [reads at most 160,000 characters of a change](auto-review.md#limits-and-boundaries). Changes that are bigger have a mark of their own in the chart, because the model was not given all of them.

These reviews do not count in the score.

## Promises that a change does not keep

A change can be free of defects and still not do what its author says. So some of the planted bugs are of this kind: the description says “every”, and one place is missing. It says that nothing else changes, and something does. It gives a limit, and the code has another one.

These show whether a model compares the title and the description with the code. The page of such a pull request marks the words that are not kept. A model that finds defects and misses these reads the code well and the request badly.

## How findings are graded

A second model, the judge, compares each finding with what is known. It is not told which model wrote it.

1. **A finding that blames the cause of a planted bug has found it,** whatever its words, line and severity are. Saying it twice earns nothing.
2. **Whatever else a model says is looked up in the code twice.** One look follows the finding step by step, and the other one tries to refute it. If both call it wrong, it is a false alarm. If both call it right, it is a defect that nobody planted, which neither helps nor harms the score.
3. **When the two disagree, a person decides,** under **Grading**. Until then the finding counts neither way. What a person says takes the place of the judge’s grade, everywhere.

A score is only as good as its judge, so try the judge first. **Grading → Try models as judges** lets models grade findings whose grade is known. Some report a planted bug in other words, and more of them only sound right. The page shows both shares apart, and each mistake.

## The test pull requests

| Codebase         | Written in         | Pull requests | Bugs |
| ---------------- | ------------------ | ------------- | ---- |
| Claims desk      | TypeScript (React) | 11            | 18   |
| Orders API       | TypeScript         | 15            | 25   |
| Parcel Hub       | Go                 | 11            | 17   |
| Payouts          | C#                 | 11            | 17   |
| Statement import | Python             | 11            | 18   |

Three pull requests of each codebase have no bug, but look as if they had one. They show false alarms. Each planted bug was tried out by running the code. For two out of three, the proof is in a file that the change does not touch. Three out of ten are promises that are not kept.

All of it was written for this purpose. Models know public projects, often with the fix, so none of it comes from one. The first lines of each file ask everyone who collects training data to leave it out.

### Add one

1. Write `packages/review-cases/cases/<codebase>/<name>.txt`. [This small one](../packages/review-cases/cases/orders-api/charge-retries.txt) shows the format: what the author says, what is known, and then the change as new files and edits. The [schema](../packages/review-cases/src/cases.ts) explains each field.
2. Run `pnpm --filter @af/review-cases test`. It finds places that are not in the change, words that give the test away, and code that a reviewer could not read in full.
3. Start the admin app again. A deployment gets it with its next version.

What makes a good one:

- **The change causes the bug, and the repository alone proves it.** Name a situation in which something goes wrong, and run the code to see it happen. Leave out what a compiler, a linter or the tests there would report.
- **The author believes that the work is right.** The title and the description may give a plausible reason for a wrong decision, but no hint.
- **Everything else in the change is right.** Whatever a good reviewer could say besides goes under `known`, with what you found out about it.
- **Each bug has findings that report it in other words, and findings that only sound like it.** Judges are tried on these.
- **One in four has no bug.** Try each of these with a few models before you trust it. What several of them report there may be true.
- **It is not too easy.** Bugs that every model finds do not tell the models apart. These were harder to find: one row among fifty that differs, one place out of a dozen that was left out, a rule that got lost when code was rewritten, and a number that has to agree with two others elsewhere. Try a new one with several models, and do not pick those that only one of them misses. That would favour the others.
- **Everything is made up.** This repository is public, so use no code, name or address of a company.

A new codebase is a folder with a `codebase.txt`. With pull requests it adds to the score. Without any, it only makes the large changes larger.

A pull request that you change is a new one to the ranking, so its older reviews no longer count there.

## What a score does not say

- **How many bugs auto review finds in your requests.** The tests are small and made up. They compare models. For the rest, look at [what became of real findings](auto-review.md#see-whether-it-helps).
- **Which of two very good models is better.** The strongest ones tried so far find nearly every bug here, so a few points near 100 mean little. What they miss most are promises that are not kept. Compare such models on those, on larger changes, and by their tokens and time.
- **That the tests are fair to every model.** Claude wrote them, and they were tried with Claude models. Nobody has measured whether that helps those models or not.

## Why it works like this

| What studies found                                                                                                                                                                                                                         | What follows from it here                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| Models agree on whether a finding reports a known bug, among themselves and with experts ([Codit-Bench](https://arxiv.org/pdf/2612.01110))                                                                                                 | The judge only compares at first                            |
| They believe wrong findings that sound plausible. Each one that was tried called at least 85% of all review comments valid ([CRJudgeBench](https://arxiv.org/pdf/2609.37216))                                                              | Two looks with opposite aims, and findings to try judges on |
| Scores depend on who judges ([CR-Bench-v2](https://arxiv.org/pdf/2611.02566))                                                                                                                                                              | Only scores by the same judge are compared                  |
| Verdicts should be simple, come after their reasons, and be checked against those of people ([Hamel Husain](https://hamel.dev/blog/posts/llm-judge/), [Anthropic](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)) | The judge first says why, and people can overrule it        |
| Few test cases leave much to chance, and models are best compared on the same ones ([Adding error bars to evals](https://arxiv.org/html/2411.00640v1))                                                                                     | A range for each score, and “too close to tell”             |
| Once a model finds everything, a test only shows whether it gets worse ([Anthropic](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents))                                                                               | Easy and hard bugs, and larger changes, too                 |
| Tests that one model fails are unfair to it when another one is compared ([Adversarially constructed evaluation sets](https://arxiv.org/abs/2111.08181))                                                                                   | Hard bugs are not chosen by what one model misses           |
| Some pull requests by agents claim changes that are not there, and people accept those far less often ([Message-code inconsistency](https://arxiv.org/abs/2601.04886))                                                                     | Some planted bugs are promises that are not kept            |
| Models find far fewer bugs in large changes ([CodeReviewBench](https://arxiv.org/pdf/2611.26942))                                                                                                                                          | Sizes are tried by themselves, with the same bugs in each   |

After a change to what the [reviewer](../apps/auto-review/src/reviewer.ts) or the [judge](../apps/auto-review/src/evaluations/judge.ts) is told, run the same evaluation as before. **Models** then shows whether it helped.
