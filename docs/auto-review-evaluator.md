# Auto review evaluator

The evaluator shows how well a model reviews, and how big a change it can handle. In an evaluation, one model reviews test pull requests, just as [auto review](auto-review.md) would, and another one judges what it finds. What is wrong in each of these pull requests is known, so the findings can be graded. You start evaluations and read them in the [admin app](admin.md), under **Auto review → Evaluator**. Afterwards you can [compare up to four](#compare-several), such as two models, or the instructions before and after a change.

They never touch a real request. Nothing is written to a code host, and the model only gets code that was written for this, and this repository as it was in December 2026.

## Start one

Open **New evaluation** and say what you want to know:

| Question             | What runs                                                                                                            |
| -------------------- | -------------------------------------------------------------------------------------------------------------------- |
| **Check a reviewer** | A model reviews. It begins with the one that reviews now                                                             |
| **Try a judge**      | A model [grades findings](#how-findings-are-graded) whose grade is known. It shows whether its grades can be trusted |

Then choose the model, who grades its findings and how thoroughly to test, and start it. For a second model, start another evaluation with the same choices: **Start one like it** on the page of the first one has them filled in. The rest is under **More options**, and has a good default:

| Choice         | What to know                                                                                                                                                                                                                                                                                                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model          | Those of `AF_AVAILABLE_MODELS`, the one that reviews now, `AF_AUTHOR_MODEL`, and on your machine [those of Claude Code](#use-your-claude-plan)                                                                                                                                                                                                                                              |
| Judge          | The model that [grades what the other one finds](#how-findings-are-graded). Keep the same one, because scores by different judges cannot be compared                                                                                                                                                                                                                                        |
| How thoroughly | **Quick** takes some of [each group](#the-test-pull-requests), for a first impression. **Full** takes all that make up the score, for a decision. With **My own choice** you pick them. The large ones take three to five times the tokens of the standard ones. **The same bugs in ever larger changes** shows [how big a change a model can handle](#how-big-a-change-a-model-can-handle) |
| Tries          | A model does not say the same twice. With one try on all pull requests, two evaluations have to be about 15 points apart before you can rely on the difference. With three, about 8 are enough                                                                                                                                                                                              |
| Token limit    | Nothing more starts once the evaluation has used this many. What runs already still ends, so with many at once it can use clearly more. It can go on later                                                                                                                                                                                                                                  |

The page says how many reviews that makes, and what they will take and [cost](#what-an-evaluation-costs) as far as earlier ones tell. Evaluations run in the order in which they were started. The list shows what runs now on top, and below it those in the queue, each marked as **Reviewer** or **Judge**. Both can be stopped there.

Below those are the past ones. They show **All**, or only **Reviewers** or **Judges**. The two kinds are not measured alike: a reviewer has a score, and a judge the share of known grades that it gave as well. A bar beside each goes up to 100.

**On your machine** the admin app runs them in a process of its own, 32 at once, or as many as `AF_AUTO_REVIEW_EVALUATIONS` says, up to 100. It needs nothing but access to the models in `.env`. When the app ends, what is left waits until you choose **Go on**.

Claude models can also run there [on your own plan](#use-your-claude-plan).

**In a deployment** auto review runs them besides the real reviews. It runs none until a setting says how many at once:

```bash
AF_AUTO_REVIEW_EVALUATIONS=2
```

- Everyone who [may open the admin app](admin.md#who-sees-it) can start evaluations then. They use tokens like real reviews do, from the same account and within the same limits.
- The chats’ service offers the models, and auto review runs them. So auto review needs access to each of them.
- If auto review signs in to the database as another user than the chats, name the chats’ user in `AF_AUTO_REVIEW_READERS`. With the setting above, that user may start evaluations, too.

While a provider says that it is too busy, half as many run, and then more again as reviews get through. A review that was turned away waits a minute, and that does not count as one of its tries. What it had used by then is lost. If this happens often, set a lower number.

### Use your Claude plan

On your machine, Claude models can review and judge through the [Claude Code](https://code.claude.com/docs) that is installed there. This takes from the limits of your Claude plan, and needs no key for the API. Sign in once with `claude`, name the models in `.env`, and start the admin app again:

```bash
AF_CLAUDE_CODE_MODELS=claude-opus-5-6,claude-sonnet-5-6
```

- **Only evaluations on your machine can use them.** Chats, real reviews and deployments cannot. A plan is for the person who has it.
- **They share its limits with all else that you do with Claude.** When a limit is reached, the evaluation stops and loses nothing that is finished. Choose **Go on** once the limit is reset. Start with **Quick**, because all pull requests can take more than a plan gives you in five hours.
- **It never pays with a key, and stops at the first sign that usage credits pay.** What ran until then can have used some. Turn usage credits off for your account to be sure.
- **32 reviews use it at once,** or as many as `AF_CLAUDE_CODE_MAX` says, within what `AF_AUTO_REVIEW_EVALUATIONS` allows for all of them. Each one is a process of its own, so set a lower number if your machine gets slow or you reach the limits of the plan too soon.
- **The dollars are what the same tokens cost at list prices.** Your plan does not charge them.
- **The model is told the same as through the API,** and gets the same tools. Claude Code adds a few hundred tokens of its own. Compare a model only with itself through the same way when a small difference matters.

These show whether a change to the instructions helps. For the model that you deploy, run the evaluation with that one.

## Read the results

| On the page                       | What it says                                                                                                                                                                                                                                   |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Score                             | Up to 100. Missing a bug and raising a false alarm lower it alike. Beside it is the range in which the score would lie on other pull requests of this kind, 19 times out of 20                                                                 |
| No result                         | How many reviews [came to none](#reviews-without-a-result) because of the model                                                                                                                                                                |
| False alarms                      | Wrong findings in a review, on average. People stop reading a reviewer that is often wrong, so look at this number by itself, too                                                                                                              |
| Tokens                            | What the model used for a review, on average. What the judge used is not in it                                                                                                                                                                 |
| Time                              | Half of the reviews took this long, or less. See [how long a review takes](#how-long-a-review-takes)                                                                                                                                           |
| Cost                              | An estimate of what all of the evaluation cost [at list prices](#what-an-evaluation-costs). Hover over it to see the reviewer and the judge apart                                                                                              |
| Which bugs it finds               | By where the proof is, by kind and by severity. **Promise not kept** is what [the author said and the change does not do](#promises-that-a-change-does-not-keep). Bugs whose proof is in a file that the change does not touch are the hardest |
| What it caught and what it missed | The planted bugs by kind of problem, such as **Security** or **Stored data**. See [what it caught](#what-it-caught-and-what-it-missed)                                                                                                         |

**By kind of pull request** shows the same for standard, large and infrastructure changes and those to a large repository, because a model can be good at one and poor at another.

An evaluation on nothing but pull requests without a bug has no score. Go by its false alarms.

**Report** has all this in words, for whoever decides. See [reports](#reports).

**Models** takes all evaluations together. It ranks the models, and shows how the score of each one changed. When a pull request, the judge or what the reviewer is told changes, older reviews leave the ranking. They stay in the chart, where a line joins only scores that can be compared.

### What it caught and what it missed

The page of an evaluation groups its results in two ways. What went worst comes first, and the groups start folded unless there are only a few results:

- **By kind of problem** says how many of the planted bugs of each kind were found. Open a kind to see its bugs, with what was missed first, and choose a bug to see the review. **Changes with nothing wrong** are the pull requests without a bug, on which a good review raises no false alarm.
- **By how the review went** has the pull requests themselves: those where it found none of the bugs, some or all of them, and those where it raised a false alarm though nothing is wrong. Choose a result to see what the model said next to what is known, and correct a grade there if it is wrong.

The groups that are open are in the address of the page, so a link shows others the same. An evaluation of a judge has its pull requests by whether it graded everything right.

### How long a review takes

A big change takes longer than a small one, so one time for all reviews would mostly say which pull requests were in the evaluation. The page of an evaluation shows the time by how many lines a pull request adds and removes: under 100, 100 to 499, 500 to 999, 1,000 to 4,999, and 5,000 or more. For each of these it says:

| Number         | What it says                                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| The large one  | The median: half of the reviews are done within this time. It is not an average, because a few slow reviews would pull that up |
| 9 of 10 within | How long it takes when it takes long. It only shows with ten reviews or more                                                   |
| Longest        | The slowest review                                                                                                             |
| Reviews        | How many there were. With only a few, one more can change the numbers a lot                                                    |

**By how the review went** has the time of each pull request. With several tries it is their median, and the text of each square says how long that try took. **Models** and [reports](#reports) put the times of several models beside each other. Evaluations from before this was shown have it, too. Reports that were saved before do not.

- The time is that of the reviewer, from its start to its result. Waiting for a turn and the work of the judge are not in it.
- Waiting for the provider is in it. The more reviews run at once, the longer each can take, so compare evaluations that ran with the same `AF_AUTO_REVIEW_EVALUATIONS`.
- A review that [came to no result](#reviews-without-a-result) because of the model counts with the time that it took.
- [The same bugs in ever larger changes](#how-big-a-change-a-model-can-handle) count here, though not in the score. Most of the changes with 5,000 lines or more are not read in full, so their time says less.

### What an evaluation costs

The dollars are an estimate at the standard prices of the providers, which `apps/admin/src/web/lib/prices.ts` lists. An account with prices of its own pays something else. Change that file when a price changes or a model is new. Until a model is in it, its cost is **Not known**.

It can be too low, because this is not in it:

- Writing to the cache of a provider, which Claude models charge a quarter more for than for other input.
- The higher price of some models for long prompts, such as Claude Haiku 5.5 above 100,000 tokens.
- Tries that came to nothing. Nobody keeps which model used their tokens, so the hover text says how many there were.

### Reviews without a result

Not every review ends with one:

- **The model came to none.** It took more than 20 minutes or too many steps, declined, or sent something that cannot be used. This counts as a review that found nothing.
- **Its provider failed,** or was so slow that the time ran out. The review is tried up to four times. If that does not help, it is left out, because it says nothing about the model.
- **The account has reached its limit, or its key is refused.** The evaluation stops, and loses nothing. Choose **Go on** once that is settled.

Some providers let another model answer when one declines. The results name that model.

Where [Braintrust](braintrust.md) is set up, each evaluation is an experiment there, and each review a trace in which you can see what it did.

## Reports

A report says in words what evaluations came to, for whoever decides. It is on one evaluation, or it [compares up to four](#compare-several).

1. Tick the evaluations in the list of **Evaluations**, or choose **Report** on the page of one. You can also begin with **Reports → New report** and choose them there.
2. Read it. Until it is saved, it is only a preview with the numbers of now, and changes with them.
3. Choose **Save the report**, and give it a name such as what it was made for. This waits until all of its evaluations are over.

**Reports** lists those that were saved, each with its answers. **Nobody can change or delete a saved report,** not even in the database without removing a guard there. It has all of its numbers and texts in it, so it stays the same when somebody corrects a grade or deletes the evaluation. If something new should count, save another one.

A report on one evaluation begins with two answers: how well the model reviews, and whether its grades can be trusted. Below them are the numbers and the gravest bugs that it missed. All else is closed until you open it, with a word on what it comes down to. Send a saved report on as a PDF, or as Markdown for a ticket. Both have everything in them.

Above the list, the page says [whether the latest instructions were evaluated](admin.md#whether-the-latest-changes-were-evaluated).

## Compare several

A report on two to four evaluations puts them side by side. With two of them, the newer one is held against the older one, whichever you choose first. Three or four stand in the order of their scores.

Only the pull requests that all of them have reviewed count, in the same version. So they need not have had the same choice: one with **Quick** goes with one with **Full**. The list says how many each has in common with those that you chose. Each pull request is compared by itself, so it does not matter which of them are hard.

What the report answers depends on what is not the same in them:

| What differs            | What it says                                                                                                                                        |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| The model or its effort | Which one reviews better. If that is **too close to tell**, chance could explain the difference, and the one with fewer tokens is the better choice |
| The instructions        | With two evaluations, [whether the new ones can replace the old ones](#decide-on-new-instructions). With more, which of them review best            |
| Both                    | Which one reviews better, but not whether the model or the instructions made the difference. Change one at a time to know                           |
| Neither                 | How much chance does                                                                                                                                |

Below that are the numbers of each, and the bugs that only some of them found. Of three or four, the best one is compared with each of the others, and all that are **too close to tell** from it are named with it.

It gives no verdict, and says why, when:

- they were judged by different models, or the judge was told something else
- they have fewer than five pull requests in common
- one of them still runs, or the instructions changed while it ran
- something other than the model kept too many reviews from a result

The numbers still show then.

### Decide on new instructions

New instructions can replace the old ones when they meet every target:

| Target              | At first             |
| ------------------- | -------------------- |
| Bugs found          | No fewer than before |
| False alarms        | No more than before  |
| Reviews that fail   | At most 2 of 100     |
| Tokens for a review | At most 10% more     |

**Targets** on that page changes them, for everyone. A target that is missed by so little that chance could have done it is named apart. More tries settle it.

One thing is a no whatever the targets say: a bug of high severity that the old instructions find in each of three tries, and the new ones in none. With fewer tries the page names it, and does not decide by it.

So before a release, run all pull requests with three tries, once before the change and once after it, with the model and the judge that you deploy.

## Which instructions an evaluation tried

A version is all that a model is told and given: its prompts, its tools and its limits. Whenever one of these changes, there is a new version, and nobody has to name it. It is called by the day on which it was new, and by a short ID that is the same everywhere.

**Instructions** lists the versions of the reviewer and those of the judge. It says which one is in use, and which evaluations tried it. The page of a version shows the whole text, and what is different from any other one. Each evaluation and report names the versions that it ran with.

Texts are kept since the end of December 2026. Of older versions there is only the ID.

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

A judge can be sure and wrong. **Grading → Random sample** picks twenty of its grades by chance. Say for each whether it is right, before you rely on a report. The report then shows how often people agreed with it.

A score is only as good as its judge, so try the judge first. **Try a judge** in a new evaluation lets a model grade findings whose grade is known. Some report a planted bug in other words, and more of them only sound right. Its page shows both shares apart, how many findings it graded right in each pull request, and how often it was wrong in which way. **See mistakes** leads to the findings themselves, a line each. Open one to read why the judge graded it so, and why that is wrong.

## The test pull requests

| Codebase         | Written in                     | Pull requests | Of these large | Bugs    |
| ---------------- | ------------------------------ | ------------- | -------------- | ------- |
| Agent Factory    | TypeScript, TypeScript (React) | 10            | –              | 21      |
| Claims desk      | TypeScript (React)             | 13            | 2              | 30      |
| Orders API       | TypeScript                     | 18            | 3              | 37      |
| Parcel Hub       | Go                             | 13            | 2              | 22      |
| Payouts          | C#                             | 12            | 1              | 23      |
| Statement import | Python                         | 13            | 2              | 30      |
| Ticket platform  | Terraform, Kubernetes, GitLab  | 12            | –              | 27      |
| **All**          |                                | **91**        | **10**         | **190** |

About one in four has no bug, but looks as if it had one. They show false alarms. For two out of three bugs, the proof is in a file that the change does not touch. Three out of ten are promises that are not kept. Each bug was tried out by running the code or the tools: Terraform with its real Google provider against a stand-in for Google Cloud, manifests on a small Kubernetes, pipelines step by step. Nothing ran on Google Cloud or GitLab itself.

| Group            | What it stands for                                                                                                                                                                 |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Standard         | An everyday change of less than 500 lines to a small codebase                                                                                                                      |
| Large            | 500 to 1,500 lines in one change, with several bugs in different places                                                                                                            |
| Infrastructure   | Terraform, Kubernetes, pipelines and scripts of a made-up company                                                                                                                  |
| Large repository | Small to large changes to this repository as it was in December 2026, with about 900 files. Some bugs were really made here and found later. The others were put into real changes |

All but the last group was written for this purpose. Models know public projects, often with the fix. This repository is public too, but its changes are from December 2026 and were rewritten for this, so models are unlikely to know them yet. The first lines of each file ask everyone who collects training data to leave it out.

### Add one

1. Write `packages/review-cases/cases/<codebase>/<name>.txt`. [This small one](../packages/review-cases/cases/orders-api/charge-retries.txt) shows the format: what the author says, what is known, and then the change as new files and edits. The [schema](../packages/review-cases/src/cases.ts) explains each field.
2. For a change to the real repository, name the commit that it is made on with `commit:`. Then run `pnpm --filter @af/review-cases pack-commits agent-factory ../..`, which puts the files of all these commits into one archive.
3. Run `pnpm --filter @af/review-cases test`. It finds places that are not in the change, words that give the test away, and code that a reviewer could not read in full.
4. Start the admin app again. A deployment gets it with its next version.

What makes a good one:

- **The change causes the bug, and the repository alone proves it.** Name a situation in which something goes wrong, and run the code to see it happen. Leave out what a compiler, a linter or the tests there would report.
- **The author believes that the work is right.** The title and the description may give a plausible reason for a wrong decision, but no hint.
- **Everything else in the change is right.** Whatever a good reviewer could say besides goes under `known`, with what you found out about it.
- **Each bug has findings that report it in other words, and findings that only sound like it.** Judges are tried on these.
- **One in four has no bug.** Try each of these with a few models before you trust it. What several of them report there may be true.
- **It is not too easy.** Bugs that every model finds do not tell the models apart. These were harder to find: one row among fifty that differs, one place out of a dozen that was left out, a rule that got lost when code was rewritten, and a number that has to agree with two others elsewhere. Try a new one with several models, and do not pick those that only one of them misses. That would favour the others.
- **Everything is made up,** or was public in this repository before. Use no code, name or address of a company.

A new codebase is a folder with a `codebase.txt`. All its changes are of one group if that says so with `group:`. Otherwise their size decides. With pull requests it adds to the score. Without any, it only makes the large changes larger.

A pull request that you change is a new one to the ranking, so its older reviews no longer count there.

## What a score does not say

- **How many bugs auto review finds in your requests.** Most tests are small and made up. They compare models. For the rest, look at [what became of real findings](auto-review.md#see-whether-it-helps).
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

After a change to what the [reviewer](../apps/auto-review/src/reviewer.ts) or the [judge](../apps/auto-review/src/evaluations/judge.ts) is told, run the same evaluation as before. A report on both then says whether it helped.
