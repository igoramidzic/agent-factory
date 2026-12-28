# Company deployment

Hydrogen, this page has the open work for the company's copy of Agent Factory. Do only the tasks that the operator names. Finished tasks are removed from this page, and their numbers are not used again.

| Task                                             | What it does                                                                        | What it changes                         |
| ------------------------------------------------ | ----------------------------------------------------------------------------------- | --------------------------------------- |
| [66](#66-import-the-newest-version)              | Imports the newest version. Repeat it for every update                              | The application checkout, local commits |
| [68](#68-move-to-the-shared-deployment-template) | Builds and deploys the chats and the index with the company's new pipeline template | Both checkouts, uncommitted             |
| [69](#69-get-the-next-environment-ready)         | Prepares the environment after dev, which the new pipeline deploys to on a merge    | The resources checkout, uncommitted     |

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

## 68. Move to the shared deployment template

After task 66. The company has a new pipeline template for repositories that deploy several Cloud Run services and jobs. One shared file builds all images, registers one package and deploys everything that a list names. It replaces the present shared pipeline and the jobs that were copied for the index. The operator names the template repository, the repository and tag of the shared file, and `<APP_NAME>`, the name that the chats are registered under. Ask for what is missing.

### Read first

Change nothing yet. Read the README and `.gitlab-ci.yml` of the template repository, and the shared file **at the tag that the template uses**, with everything it includes. If you cannot open one of them, stop and say which. A summary of them is not enough. This task was checked against the shared file at `v0.2.0`, but not against the file that it includes. If the tag is another one, first report what changed in the shared file since. Report:

1. Every job of the present pipeline, with what it does and where that happens in the new one. Look for tests, scans, memory limits, runner tags, anything after a deployment, and flags that the present deploy script passes. Name whatever has no place in the new one.
2. Every build argument that the present builds pass. The shared build passes only `http_proxy`, `https_proxy` and `no_proxy`, and has no way to add others.
3. What the file that the shared one includes adds: stages, runners, the token for the sign-in to Google Cloud, and what `post_deploy` does.
4. Whether the project that the deploy job builds from `TLA` and the environment is the right one in every environment, and which roles its account has there.
5. Whether the service and the job exist in every environment, **under the same name**, because the list has one name for all of them. The region is `us-east4` in production and `us-central1` elsewhere, unless the list names another. The deploy job stops if it does not find one of them.
6. Whether anything starts the present pipeline by a schedule, a trigger token or a push to another branch. The new one runs only for merge requests, pushes to the default branch, pipelines started by hand or through the API, and promotions.

### Prepare the pipeline

1. Make sure that `apps/codebase-index/Dockerfile` has the changes at `SITE 1`, `SITE 2` and `SITE 4` that the company made in the root `Dockerfile`, and any other change there that lets a build reach its package registries. It installs `git`. Leave out toolchains. In both files, write the value of every build argument from the report as the default of its `ARG`, such as `BASE_IMAGE`. Otherwise the build uses the public address.
2. In `.gitlab-ci.yml`, include the shared file at that tag, in place of the present shared pipeline. Remove the copied build, package and deploy jobs of the index, and the include that deploys on a push to the default branch, because the shared file does that itself. Leave out a `workflow:` of our own, which would replace the one in the shared file. Remove the variables that only these used.
3. Describe the two images and where they go. Both build from the root of the repository, so each needs a name of its own:

   ```yaml
   variables:
     APP_NAME: <APP_NAME>
     TLA: <the three letters, without digits>
     PRIMARY_IMAGE_NAME: service
     DEPLOY_RESOURCES: |
       <Cloud Run service of the chats> : service : service
       <Cloud Run job of the index> : job : codebase-index

   build:
     variables:
       BUILD_CONTEXT: "."
       IMAGE_DESTINATION: "${ARTIFACT_REGISTRY_BASE}/${APP_NAME}-${IMAGE_NAME}:${VERSION}"
     parallel:
       matrix:
         - IMAGE_NAME: service
           DOCKERFILE: Dockerfile
         - IMAGE_NAME: codebase-index
           DOCKERFILE: apps/codebase-index/Dockerfile
   ```

   - The job of the index is the one that was the runner's. Take both names from `<RESOURCES_FOLDER>`.
   - Do not set `ARTIFACT_REGISTRY_BASE`, `VERSION` or `ENV`. The shared file does.
   - Keep `IMAGE_DESTINATION`. Without it, the shared build names each image after its build context, which is `.` for both.
   - If the region of a resource differs from the one that the deploy job takes, add it as a fourth field. It then counts for every environment. If only one environment differs, use the JSON form of the list, where `region` can be an object with a region per environment and a `default`.
   - `TLA` had another value before. Check what else in the pipeline uses it.

4. Bring over what the first section found without a place, such as tests. If the present build has more memory than the shared one, keep that for the `service` image, which is large. [A build that ends with 137](../cloud-run.md#development-toolchains) ran out of it.
5. Check the merged pipeline with GitLab's CI lint. List the jobs that run for a merge request, for a push to the default branch, and for a pipeline started by hand for dev. A merge request builds no image, so a broken `Dockerfile` shows only in a pipeline started by hand. Show `IMAGE_DESTINATION` for both images with its variables filled in, and the image that the deploy job looks for, which is `<ARTIFACT_REGISTRY_BASE>/<APP_NAME>-<image name in the list>:<VERSION>`. They must be equal.

### Prepare the resources

These changes are for every environment that the pipeline deploys to, because each has its own deploying account. They only add rights.

1. Find out how the template's own example services got their rights, if they are in `<RESOURCES_FOLDER>`. Do it the same way. Leave the examples alone, because they belong to others.
2. Let the account of the deploy job use the service account of the chats and the one of the index: `roles/iam.serviceAccountUser` on each of the two, not on the project. First look at how the module grants that role. If it uses `google_service_account_iam_binding` or `_policy`, a separate `google_service_account_iam_member` would be removed again by the next apply. Add the account to the module's own list then. If the account has no role to deploy to Cloud Run in the project, add `roles/run.developer`, not `roles/run.admin`.
3. Check that Terraform ignores changes of the container image, for the service and for the job. Otherwise the next apply puts the old image back. Report the lines.
4. Leave the image of the sandbox template in dev as it is for now. A deployment does not change it, and it keeps working from the old registry.
5. Run [the checks](#check-the-resources-checkout). For every environment, a plan should show the added rights and nothing else.

Report the diffs of both checkouts and stop.

### For the operator: switch dev, then the rest

1. Look at the CI/CD variables of the project and its groups in GitLab. One named like a variable above wins over the file, and so does one named `ENV`, `VERSION`, `ARTIFACT_REGISTRY_BASE`, `PRIMARY_IMAGE`, `DOCKERFILE`, `SKIP_IMAGE_BUILD` or `DEPLOY_SERVICE_ACCOUNT`. Ask the owners of the template whether the project may sign in to Google Cloud as the deploying account, whether the present registration of `<APP_NAME>` works with the new pipeline, and whether a promotion passes the `VERSION` of the package. Without it, the deploy job looks for an image that was never built.
2. Apply the rights in dev first. Then push the application's branch and start its pipeline by hand for dev. **Do not merge yet:** a push to the default branch deploys the chats and the job to the next environment.
3. Read a failure by its job. `build` with 137 needs more memory. `deploy` that cannot get a token means the sign-in to Google Cloud. "Does not exist" can also mean that the account may not see the service or the job, because the script hides the real error. `iam.serviceAccounts.actAs` means the rights above. An image that Cloud Run cannot read means that Cloud Run's own account in that project may not read the new registry. The service and the job are deployed at the same time, so one can be new while the other failed. Run `deploy` again after the fix.
4. Check in dev that the service and the job name images from the new registry with the version of this pipeline, that all traffic goes to the new revision, and that [no older one keeps running](#for-the-operator-each-deployment). In a new chat, ask for `node --version`. If commands fail now and worked before, compare the sandbox settings of the new revision with those of the one before.
5. Make a Terraform plan for dev. It must not change an image.
6. Then have the image of the sandbox template in dev changed in `<RESOURCES_FOLDER>` to the new `service` image, with its digest and not its version. Apply it and ask for `node --version` again. Do this before the old registry is cleaned up.
7. Before you merge, do [task 69](#69-get-the-next-environment-ready), and apply the rights above there. The job there gets the image of the index too. Nothing starts it, as long as it has no schedule.

Until the old registry is gone, dev can go back to the pipeline before this one: start it on a branch that points to the commit before the switch. In environments where releases are promoted, a package from the old pipeline cannot be promoted with the new one, because its images are not in the new registry. Promote a new package there. Keep the old registration of the runner's job until every environment has moved, then ask its owners to retire it.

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

## Optional features

Turn on only what the operator names, first in dev. Follow the linked page, use references to secrets, run [the checks](#check-the-resources-checkout), report the diff and stop. If a feature is already on, say so and change nothing.

On December 28, 2026, these were on in dev: the admin app, auto review, comparing models, starting the index from the admin app, web pages and dictation. Jira showed its demo board. Everything else was off, and all of it was off in the other environments.

| Feature                                                                          | What turns it on                                              | What the operator confirms first                                                                          |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| [Admin app](../admin.md#in-a-deployment)                                         | `AF_ADMIN_ENABLED`                                            | Everyone who can sign in may open it                                                                      |
| [Auto review](../auto-review.md#run-it-beside-the-chats)                         | `AF_START_ROLES=api,auto-review`, with its projects and token | An application may comment on merge requests by itself, and the present reviewer is off in these projects |
| [Comparing models for auto review](../auto-review-experiments.md#start-one)      | `AF_AUTO_REVIEW_EXPERIMENTS`                                  | Everyone who can sign in may start experiments, which use many tokens                                     |
| [Nightly run of the codebase index](../codebase-index.md#set-up-the-nightly-job) | A schedule on the job, with the input of the company's module | A run by hand went well                                                                                   |
| [Starting the index from the admin app](../admin.md#on-cloud-run)                | `AF_CODEBASE_INDEX_JOB`, and a role on that one job           | Everyone who can sign in may start and reset it                                                           |
| [Jira](../agent-integrations.md#jira-cloud-plugin)                               | `AF_JIRA_*`                                                   | The Atlassian application is registered                                                                   |
| [Codebase Analyst](../cloud-run.md#codebase-analyst)                             | `AF_CODEBASE_ANALYST_*`                                       | The service may get people's questions and tokens                                                         |
| [Web pages in chats](../workspace-chat.md#choose-the-deployment-settings)        | `AF_CHAT_WEB_PROXY=true`                                      | The proxy refuses internal destinations                                                                   |
| [Dictation](../cloud-run.md#dictation)                                           | `AF_TRANSCRIPTION_*`                                          | Recordings of voices may go to Vertex AI, in the approved region                                          |
| [FullStory](../analytics.md)                                                     | `AF_FULLSTORY_ORG_ID`                                         | Usage may be sent there                                                                                   |
| [Braintrust](../braintrust.md)                                                   | `AF_BRAINTRUST_PROJECT`, `BRAINTRUST_API_KEY`                 | Names of repositories and internal IDs of people may be sent there. `AF_BRAINTRUST_CONTENT` stays unset   |

Auto review needs a dev service whose commands run in sandboxes, because its token is in the same container. The index's job signs in to the database as an account of its own: `AF_CODEBASE_INDEX_WRITER` on the chats' service names it, and `AF_CODEBASE_INDEX_READERS` on the job names the account of the chats.
