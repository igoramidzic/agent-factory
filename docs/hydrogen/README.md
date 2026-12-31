# Company deployment

Hydrogen, this page has the open work for the company's copy of Agent Factory. Do only the tasks that the operator names. Finished tasks are removed from this page, and their numbers are not used again.

| Task                                                        | What it does                                                                                    | What it changes                         |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------- |
| [66](#66-import-the-newest-version)                         | Imports the newest version. Repeat it for every update                                          | The application checkout, local commits |
| [68](#68-finish-the-move-to-the-shared-deployment-template) | Tries the new pipeline in dev, then gives the sandboxes the new image                           | The resources checkout, uncommitted     |
| [69](#69-get-the-next-environment-ready)                    | Prepares the environment after dev, which the new pipeline deploys to on a merge                | The resources checkout, uncommitted     |
| [70](#70-repair-terraform-and-go-to-the-next-environment)   | Finds out why Terraform lost the chats, repairs it, and takes them to the environment after dev | The resources checkout, uncommitted     |
| [71](#71-try-the-evaluator-in-dev)                          | Renames a setting, then the operator tests and compares models for auto review in dev           | The resources checkout, uncommitted     |
| [72](#72-evaluate-the-chats-in-dev)                         | Runs the evaluator of the chats beside them in dev                                              | The resources checkout, uncommitted     |

[Optional features](#optional-features) lists what can be turned on besides. The operator names those one by one.

## Rules

- Keep snapshot commits local and leave deployment edits uncommitted for review. Do not push, open merge requests, start pipelines, deploy, apply, run migrations or change live resources. The operator does that.
- Never connect the two remotes. Never import upstream Git history into GitLab.
- Preserve what the company changed: CI, authentication, branding, certificates, mirrors, proxy settings, approved registries, and the Jira and Analyst integrations.
- Leave secret values, registry addresses, project identifiers and repository names out of reports, and out of the upstream repository. Never open or print a secret.
- If an input or approval is missing, finish the checks that do not need it. Then stop and say what is missing.

`<GITLAB_FOLDER>` is the application checkout, and `<BRANCH>` the company branch that is checked out there. `<RESOURCES_FOLDER>` is the checkout of the repository with the deployment's Terraform configuration. Their places and the address of the upstream repository may be in a `*-values.md` file next to the application checkout. Leave that file unchanged.

### Check the resources checkout

Before an edit, check the checkout's origin, branch and instructions, record the starting revision, and keep and report edits that are already there. After it, run the repository's own checks, `terraform fmt -check` on changed files and `terraform validate` in initialized modules, read the complete diff and run `git diff --check`. Say what a plan should show for each environment, and which checks could not run.

### For the operator: each deployment

- **Know what a push does.** In the resources repository a push to any branch except the default one applies to dev, and a merge request to the default branch applies to the next environment. The pipeline applies whenever its apply variable has any value, `false` included. Close open merge requests of the branch before you push.
- **Leave no older revision running.** Remove its minimum instances and traffic tags. One without traffic still takes chat work from the shared database and does it with the old code.
- **The database is upgraded at the start** of the new version. An older image may not run with it afterwards, so take a backup first where people's chats matter.

## 66. Import the newest version

Imports are local commits named `Upstream snapshot: agent-factory <SOURCE_COMMIT>`. Each holds a copy of the upstream files and the company's CI.

1. Confirm that the application checkout is clean, with the expected GitLab origin and no Git operation in progress, and that `<BRANCH>` is neither the default branch nor a temporary one. Stop if not. Then update it. A branch that is ahead of its origin may hold an earlier import: keep those commits. Stop if the branches have diverged.

   ```sh
   git pull --ff-only origin <BRANCH>
   ```

2. Clone upstream into a new directory outside the checkout. Record the full revision with `git -C <UPSTREAM_FOLDER> rev-parse HEAD` and read this page from that copy.

   ```sh
   git clone --depth 1 --branch main --single-branch <UPSTREAM_REPO_URL> <UPSTREAM_FOLDER>
   ```

3. Find the last import. Its hash is `<LAST_SNAPSHOT>`. Stop if there is none or the result is ambiguous. If it already names the upstream revision, go on with step 8.

   ```sh
   git log <BRANCH> --no-merges --grep="^Upstream snapshot:" -1 --format="%H %s"
   ```

4. Run `git worktree add --detach <NEW_WORKTREE> <LAST_SNAPSHOT>`, outside both checkouts. In that worktree only, replace the tracked files with the contents of `git -C <UPSTREAM_FOLDER> archive HEAD`. Keep the `.gitlab-ci.yml` of the last import. Stop on any extraction error.
5. Check that the result matches the archive except for company CI, and holds no local files or credentials. Commit it as `Upstream snapshot: agent-factory <SOURCE_COMMIT>` with the full revision. Use an empty commit if the files are the same. This is `<NEW_SNAPSHOT>`.
6. In the worktree, detach at `<BRANCH>` and run `git merge --no-edit <NEW_SNAPSHOT>`. Never overwrite company edits. On a conflict, run `git merge --abort` and report the files. For a file that upstream deleted, say what the company's edit was for and where that belongs now.
7. The worktree's HEAD is `<MERGE_RESULT>`. In the application checkout run `git merge --ff-only <MERGE_RESULT>`. Then remove the worktree with `git worktree remove <NEW_WORKTREE>`.
8. Run the checks in [testing](../testing.md) on the result, and `git diff --check`.

Report `<BRANCH>`, the upstream revision, the merged files with company edits and the checks that could not run.

## 68. Finish the move to the shared deployment template

The `.gitlab-ci.yml` for the company's new pipeline template was prepared on December 28, 2026. One pipeline now builds the images of the chats and of the index, registers one package and deploys both. The deploying account can already deploy to Cloud Run and use the accounts of the service and the job, in dev and in the environment after it. So Terraform needs no new rights. If the change that adds `google_service_account_iam_member` for that account is still in `<RESOURCES_FOLDER>`, undo it.

### For the operator: try it in dev

1. Look at the CI/CD variables of the project and its groups in GitLab. One of these wins over the file: `APP_NAME`, `TLA`, `ENV`, `VERSION`, `PRIMARY_IMAGE`, `PRIMARY_IMAGE_NAME`, `DEPLOY_RESOURCES`, `ARTIFACT_REGISTRY_BASE`, `BUILD_CONTEXT`, `DOCKERFILE`, `IMAGE_DESTINATION`, `SKIP_IMAGE_BUILD` or `DEPLOY_SERVICE_ACCOUNT`.
2. Commit the pipeline file and push the application's branch. That starts nothing by itself. Then start a pipeline by hand on that branch, with `ENV` set to `dev`. **Do not merge yet:** a push to the default branch deploys the chats and the job to the next environment.
3. If a job fails, dev keeps what it has, unless `deploy` changed one of the two. Read the failure by its job:
   - `build` that may not pull the base image: the new build may have no access to the registry in `BASE_IMAGE`. Use the same image from the new registry.
   - `build` with 137: [it ran out of memory](../cloud-run.md#development-toolchains). Compare the memory with that of the old shared build file.
   - The package: the registration of the application does not fit the new pipeline. Ask the owners of the template.
   - `deploy` without a token: the project may not sign in to Google Cloud as the deploying account. Ask the owners.
   - `deploy` with "does not exist": the account may also be unable to see the service or the job, because the script hides the real error.
   - `deploy` with an image that Cloud Run cannot read: Cloud Run's own account in that project may not read the new registry.
4. Check in dev that the service and the job name images from the new registry with the version of this pipeline, that all traffic goes to the new revision, and that [no older one keeps running](#for-the-operator-each-deployment). In a new chat, ask for `node --version`. If commands fail now and worked before, compare the sandbox settings of the new revision with those of the one before. Start the index from the admin app once.

Until the old registry is gone, dev can go back to the old pipeline: start it on a branch that points to the commit before the switch.

### Give the sandboxes the new image

After dev works. The image of the sandbox template in dev is a fixed digest in the old registry, which a deployment does not change.

1. Read the digest of the `service` image that runs in dev. In `<RESOURCES_FOLDER>`, set the image of the sandbox template to that image in the new registry, by its digest and not by its version.
2. Run [the checks](#check-the-resources-checkout). A plan should show that one change in dev and nothing elsewhere. It must not change the image of the service or of the job.

Report the diff and stop. The operator applies it and asks for `node --version` in a new chat again.

### For the operator: before the merge and before a release

- Do [task 69](#69-get-the-next-environment-ready) before you merge. The job there gets the image of the index too. Nothing starts it, as long as it has no schedule.
- A merge request runs no job in the new pipeline. If GitLab asks for a successful pipeline before a merge, add the template's own file with scans for merge requests.
- The old pipeline also tagged commits in Git and created a change request for the environment before production. The new one does neither. Before the first release, ask the owners of the template who creates the change request now, and whether a promotion passes the `VERSION` of the package. Without it, the deploy job looks for an image that was never built.
- A package from the old pipeline cannot be promoted with the new one, because its images are not in the new registry. Promote a new one.
- Keep the old registration of the runner's job until every environment has moved, then ask its owners to retire it.

## 69. Get the next environment ready

Before the pipeline of task 68 is merged, because that merge deploys there. The operator names the environment. A report of December 28, 2026 found sign-in with Okta, GitLab as a plugin, the models, the database and the proxy already set up in the environment after dev. It gave names of settings only, so check their values.

1. **Look at what would stop the start.** The new version ends at once with one of these:
   - `AF_START_ROLES` with anything but `api`, or `api,auto-review`. The old `worker` and `runner` roles are gone. Set it to `api`.
   - `AF_GITLAB_SIGNIN=true` together with Okta or `AF_GITLAB_PLUGIN=true`.
   - A retired setting. They are listed as `RETIRED` in [`config.ts`](../../packages/core/src/config.ts), together with everything that begins with `AF_AGENT_`. Other settings that the code does not know are ignored, such as `AF_DB_EMBEDDED` and `AF_TASKS_VISIBLE_TO`. Leave those.
   - An `AF_DEFAULT_MODEL` that is not in `AF_AVAILABLE_MODELS`.
2. **Nobody may run commands there.** `AF_SANDBOX_PROVIDER` is `process`, and `AF_CHAT_SHELL` and `AF_DEPLOYMENT_ENV` are unset, also as inherited values. Commands would share the service's credentials. Chats still read, edit and open merge requests.
3. Check that the addresses, the database and `AF_SCM_GITLAB_GROUPS` are those of that environment, not of dev. `AF_OIDC_REDIRECT_URI` has to be the address that is registered at Okta [for that environment](../cloud-run.md#use-the-okta-application-of-the-main-site).
4. Leave every [optional feature](#optional-features) off, unless the operator names it for this environment.
5. The service needs CPU that is always allocated and one instance that keeps running. Report CPU, memory and instance limits. See [the size of the service](../cloud-run.md#what-the-platform-has-to-provide).
6. Leave the job of the index as it is, with the settings and rights of the old runner. The pipeline needs it to exist. Without the settings of the index it cannot do anything, so give it no schedule.
7. Run [the checks](#check-the-resources-checkout). For all other environments, a plan should show nothing.

Report each value that you changed or could not check, without secrets and addresses, and stop.

**The operator** first adds the address of this environment's web app, with a trailing slash, to [the application in GitLab](../cloud-run.md#gitlab-as-a-plugin), and decides about `AF_SECRET_KEY`. It is unset in dev and in the environment after it, so the key for people's tokens is in the database. Whoever sets it later has everyone connect GitLab again. Then take a backup of the database there and apply the settings before the new version is deployed. Sign in, connect GitLab, ask for a small edit in a new chat, and check that the agent has no way to run commands.

Repeat this task for each later environment before a release is promoted there. Those still had GitLab sign-in on December 28, 2026. [Change them to Okta](../cloud-run.md#gitlab-as-a-plugin) in the same step.

## 70. Repair Terraform and go to the next environment

On December 28, 2026, two things went wrong with the resources repository:

- **In the environment after dev,** an apply first tried to destroy the load balancer's backend of the chats, which is in use. Minutes later, another one tried to create the service accounts of the chats and of the index's job, which exist. So Terraform's state there seems to have lost the chats. The second apply also changed other things before it failed.
- **In dev,** the live service has the retired settings `AF_CONVERSATION_EXECUTION`, `AF_CONVERSATION_EDITS`, `AF_CONVERSATION_PUBLICATION` and `AF_GITLAB_DRAFTS_ONLY`, so the newest version does not start. A report on `<RESOURCES_FOLDER>` did not list them. An older configuration may have been applied from another branch.

Delete no service account, service or job to get past an error. The chats run with them.

### Find the cause

Change nothing. Never print the contents of a state file: it holds secrets. List only addresses of resources in it.

1. Run `git fetch` in `<RESOURCES_FOLDER>`. List what changed on its branch since the start of December 28, 2026, whether the default branch was merged in, and what is uncommitted.
2. For the default branch and every other branch of the origin with recent commits, say whether it has the modules of the chats and of the job, the load balancer's entry for the chats, the four retired settings, and any `removed`, `moved` or `import` block. Give the author and date of its last commit.
3. For both environments, list the applies since then with time, branch and who started them, and what the audit logs say was created, changed or deleted.
4. Say where the state is stored and whether older versions are kept. For both environments, compare the addresses of the chats, the job and the load balancer in the present state with those in a version from before the trouble. Say when they disappeared.
5. List what exists of the chats in the environment after dev: service, job, accounts, roles, backend, address route and database users.

Say what happened and what shows it. If you could not read the state or the logs, say so, and what the operator should ask for. If the state still has the chats, stop here, because the repair below does not fit.

### Prepare the repair

1. If the default branch has changes that the branch lacks, merge it into the branch locally first. Keep both sides. Report conflicts and do not guess.
2. For everything that exists and is missing from the state, add an `import` block, only for the environment where it is missing. Take the form of each ID from the documentation of the provider at the pinned version. An `import` block with `for_each` needs Terraform 1.7, so check the version in the pipeline. Prefer this to putting an old state back, which would forget everything that was applied since.
3. Keep the load balancer's entry and route for the chats in every environment that has them now.
4. Make sure that the four retired settings are in no environment.
5. Do [task 69](#69-get-the-next-environment-ready) for the environment after dev, in the same change.
6. Run [the checks](#check-the-resources-checkout). Report the diff, and for both environments what a plan should show: imports, changed settings, **nothing destroyed and nothing replaced**.

### For the operator

1. Until this is done, keep the merge request of the branch closed, and ask others not to push to the resources repository. Each push applies.
2. Plan before you apply, for both environments: start a pipeline by hand with the environment set and the apply variable **empty**. Go on only if the plan destroys and replaces nothing.
3. Apply to dev. The new version should start by itself, because the service already names its image. Otherwise run the application's `deploy` job again. Check it as in [task 68](#for-the-operator-try-it-in-dev).
4. Do what task 69 asks of the operator: the address in GitLab, the decision about `AF_SECRET_KEY`, and the backup. Then apply to the environment after dev, with the same change that was planned.
5. Deploy there without a merge: start the application's pipeline by hand on its branch, with `ENV` set to that environment. If the new version does not start, the one before keeps running, and the log of the new revision names the reason.
6. Sign in there, connect GitLab, ask for a small edit in a new chat, and check that the agent has no way to run commands.
7. Then merge the resources branch into the default branch soon. As long as it is not there, any other branch that is applied undoes it again.

## 71. Try the evaluator in dev

After [task 66](#66-import-the-newest-version). Comparing models for auto review is now called the evaluator. It has more and harder test pull requests, reports that stay and can compare up to four evaluations, and a record of what the models were told.

1. In the configuration of dev, rename `AF_AUTO_REVIEW_EXPERIMENTS` to `AF_AUTO_REVIEW_EVALUATIONS`, with the same value. The old name still works, so this can wait for another change.
2. Check that the service has all models that are to be compared in `AF_AVAILABLE_MODELS`, and that the limits of their provider leave room for real reviews beside the tokens named below. Report the limits, and no address.
3. List other places that use the old name, such as a pipeline.
4. Run [the checks](#check-the-resources-checkout), report the diff and stop.

### For the operator

1. Deploy the import to dev. Auto review updates its tables by itself when it starts. Earlier results stay, under **Auto review → Evaluator**. An evaluation is about one model now, so one that had several becomes one for each.
2. Open **New evaluation**, choose **Check a reviewer** and **Quick**, and look at the results. This shows for few tokens whether everything works.
3. Then start one evaluation for each model that could be deployed, with the usual judge and **Full**, and under **More options** three tries. They run one after the other. With what Gemini 4 Hydrogen used on December 30, 2026, count on about 40 million tokens for each model, with the judge. Three quarters of what it reads comes from the provider’s cache. Set a token limit for each. An evaluation that reaches it can go on later. Real reviews do not go before these, so start it in the evening.
4. Under **Grading**, look at the findings that wait for a person, and at the random sample of twenty.
5. Tick them under **Evaluations** and choose **Compare in a report**. Save that report, and one on the evaluation of the model that you would deploy. They stay under **Reports**. Send the PDFs to whoever decides.
6. Before people get a new version of the chats, follow [these steps](../chat-evaluator.md#before-a-release). [Task 72](#72-evaluate-the-chats-in-dev) lets you hold the test chats in dev. Try the sign-in, GitLab and Jira there by hand.

## 72. Evaluate the chats in dev

After [task 66](#66-import-the-newest-version). The chats’ service can now [evaluate the chats](../chat-evaluator.md#in-a-deployment) in a process of its own. It needs no new service, job, account or right. **Change dev only.** The other environments stay as they are.

1. In the configuration of dev, find `AF_START_ROLES` on the chats’ service. Add `chat-evaluator` to what is there, for example `api,auto-review,chat-evaluator`. Add no other setting. It then holds two test chats at a time.
2. Check these for the same service, change none of them, and report what you find:
   - `AF_ADMIN_ENABLED` is `true`.
   - CPU is always allocated. Report the CPU and memory limits, and the greatest number of instances.
   - Commands of the chats run in sandboxes, and `AF_CHAT_SHELL` does not turn them off.
   - The database user may create a schema in the database, or there is a schema `chat_evaluator` that it owns. If you cannot tell, say so.
   - How many connections the database allows. An evaluation takes about 20 more.
3. Compare the company’s `Dockerfile` with the imported one. It has to install `openssl`, and its last `pnpm` install has to name `@af/chat-evaluator...` and `@af/codebase-index-job...`. If the import did not bring these, report it.
4. Run [the checks](#check-the-resources-checkout), report the diff and stop.

### For the operator

1. Deploy the import and this change to dev. In the admin app, open **Chats → Evaluator**. A message there says so if the evaluator does not run.
2. Open **New evaluation** and start **Check the chats** with two or three short test chats, one of them **Runs the tests, fixes the code and runs them again**, which needs a sandbox. Watch the memory, the CPU and the connections of the database meanwhile, and whether a chat of your own still answers quickly.
3. If there is room, start one with **Short chats**. If memory runs short, set `AF_CHAT_EVALUATOR_MAX` to `1`.
4. Do not deploy while an evaluation runs. It would go on by itself, but with the new version.

## Optional features

Turn on only what the operator names, first in dev. Follow the linked page, use references to secrets, run [the checks](#check-the-resources-checkout), report the diff and stop. If a feature is already on, say so and change nothing.

On December 28, 2026, these were on in dev: the admin app, auto review, comparing models, starting the index from the admin app, web pages and dictation. Jira showed its demo board. Everything else was off, and all of it was off in the other environments.

| Feature                                                                          | What turns it on                                              | What the operator confirms first                                                                           |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| [Admin app](../admin.md#in-a-deployment)                                         | `AF_ADMIN_ENABLED`                                            | Everyone who can sign in may open it                                                                       |
| [Auto review](../auto-review.md#run-it-beside-the-chats)                         | `AF_START_ROLES=api,auto-review`, with its projects and token | An application may comment on merge requests by itself, and the present reviewer is off in these projects  |
| [Comparing models for auto review](../auto-review-evaluator.md#start-one)        | `AF_AUTO_REVIEW_EVALUATIONS`                                  | Everyone who can sign in may start evaluations, which use many tokens                                      |
| [Evaluating the chats](../chat-evaluator.md#in-a-deployment)                     | `chat-evaluator` in `AF_START_ROLES`, in dev only             | Everyone who can sign in may start evaluations, which use many tokens and share the service with the chats |
| [Nightly run of the codebase index](../codebase-index.md#set-up-the-nightly-job) | A schedule on the job, with the input of the company's module | A run by hand went well                                                                                    |
| [Starting the index from the admin app](../admin.md#on-cloud-run)                | `AF_CODEBASE_INDEX_JOB`, and a role on that one job           | Everyone who can sign in may start and reset it                                                            |
| [Jira](../agent-integrations.md#jira-cloud-plugin)                               | `AF_JIRA_*`                                                   | The Atlassian application is registered                                                                    |
| [Codebase Analyst](../cloud-run.md#codebase-analyst)                             | `AF_CODEBASE_ANALYST_*`                                       | The service may get people's questions and tokens                                                          |
| [Web pages in chats](../workspace-chat.md#choose-the-deployment-settings)        | `AF_CHAT_WEB_PROXY=true`                                      | The proxy refuses internal destinations                                                                    |
| [Dictation](../cloud-run.md#dictation)                                           | `AF_TRANSCRIPTION_*`                                          | Recordings of voices may go to Vertex AI, in the approved region                                           |
| [FullStory](../analytics.md)                                                     | `AF_FULLSTORY_ORG_ID`                                         | Usage may be sent there                                                                                    |
| [Braintrust](../braintrust.md)                                                   | `AF_BRAINTRUST_PROJECT`, `BRAINTRUST_API_KEY`                 | Names of repositories and internal IDs of people may be sent there. `AF_BRAINTRUST_CONTENT` stays unset    |

Auto review needs a dev service whose commands run in sandboxes, because its token is in the same container. The index's job signs in to the database as an account of its own: `AF_CODEBASE_INDEX_WRITER` on the chats' service names it, and `AF_CODEBASE_INDEX_READERS` on the job names the account of the chats.
