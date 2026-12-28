# Company deployment

Hydrogen, these are the open tasks for the company's copy of Agent Factory. Do the ones that the operator names, in the order of their numbers. Finished tasks are removed from this page.

| Task                                                  | What it does                                                                        | What it changes                         |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------- |
| [50](#50-import-the-newest-version)                   | Imports the newest version                                                          | The application checkout, local commits |
| [51](#51-bring-every-environment-in-line)             | Brings the settings of every environment in line with that version                  | The resources checkout, uncommitted     |
| [52](#52-let-chats-read-web-pages-through-the-proxy)  | Lets chats in dev read public web pages through the proxy                           | The resources checkout, uncommitted     |
| [53](#53-add-dictation)                               | Lets people in dev dictate messages                                                 | The resources checkout, uncommitted     |
| [54](#54-add-the-jira-plugin)                         | Connects Jira                                                                       | The resources checkout, uncommitted     |
| [55](#55-connect-codebase-analyst)                    | Connects Codebase Analyst                                                           | Both checkouts                          |
| [56](#56-turn-on-fullstory)                           | Records which features people use                                                   | The resources checkout, uncommitted     |
| [57](#57-turn-on-auto-review)                         | Reviews merge requests in dev, beside the chats in their service                    | The resources checkout, uncommitted     |
| [58](#58-deploy-the-codebase-index)                   | Lets chats in dev look things up across all repositories                            | Both checkouts, uncommitted             |
| [61](#61-start-the-codebase-index-from-the-admin-app) | Adds buttons to the admin app in dev that start the index's job and reset the index | The resources checkout, uncommitted     |
| [62](#62-compare-models-for-auto-review)              | Lets people in dev try which model reviews merge requests best                      | The resources checkout, uncommitted     |
| [63](#63-record-traces-in-braintrust)                 | Records in Braintrust what the agent does in dev, without its words                 | The resources checkout, uncommitted     |
| [64](#64-sign-in-with-okta)                           | Signs people in with Okta and makes GitLab a plugin                                 | The resources checkout, uncommitted     |
| [65](#65-connect-gitlab-on-its-own-page)              | Lets people connect GitLab on its own page, without access tokens                   | The resources checkout, uncommitted     |

**Rules for every task**

- Keep snapshot commits local and leave deployment edits uncommitted for review. Do not push, open merge requests, start pipelines, deploy, apply, run migrations or change live resources. The operator does that.
- Never connect the two remotes. Never import upstream Git history into GitLab.
- Preserve what the company changed: CI, authentication, branding, certificates, mirrors, proxy settings, approved registries, and the Jira and Analyst integrations.
- Leave secret values, registry addresses, project identifiers and repository names out of reports, and out of the upstream repository.
- If an input or approval is missing, finish the checks that do not need it. Then stop and say what is missing.

`<GITLAB_FOLDER>` is the application checkout, and `<BRANCH>` the company branch that is checked out there. `<RESOURCES_FOLDER>` is the checkout of the repository with the deployment's Terraform configuration. Their places and the address of the upstream repository may be in a `*-values.md` file next to the application checkout. Leave that file unchanged.

## 50. Import the newest version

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
8. Update what the company added around the application:
   - `pnpm db:migrate` is now `pnpm admin migrate`.
   - Only the web app has a build. Remove builds of the CLI, and `tsup`.
   - The MCP server is gone, with `apps/mcp-server`, `/v1/mcp`, `/v1/me/mcp-tokens` and **Connect an agent**. Remove what the company added for it, such as image build steps, proxy rules and client setups. The migration deletes the tokens that agents connected with.
   - Remove `verify`, `maxReviewRounds` and `reviewerModel` from the company's catalog. They no longer do anything.
   - Change clients and scripts that filter tasks by the status `awaiting_input`, use `af reply`, or start a task with a merge request number or a number of review rounds. The API refuses all of these.
9. Run the checks in [testing](../testing.md) on the result, and `git diff --check`.

Report `<BRANCH>`, the upstream revision, the merged files with company edits, what you changed in step 8 and the checks that could not run.

## 51. Bring every environment in line

The service does all chat work itself. Workers, a dispatcher and runner jobs no longer exist. Read [how chats work](../workspace-chat.md) and [Cloud Run](../cloud-run.md) first.

Prepare the edits in `<RESOURCES_FOLDER>`. Check its origin, branch and instructions on their own, record the starting revision, and keep and report edits that are already there.

### Find the settings

Follow the deployed service from its image build through Terraform modules, variable defaults, service definitions and overrides. Name the file that supplies each effective value per environment. Start with file names, so that no credential is printed. Run this in both checkouts.

```sh
git grep -lE 'apps/worker|@af/worker|scripts/start[.]mjs|db:migrate|tsup|/v1/suggestions|AF_(START_ROLES|WORKER_|RUNNER|STORE_URL|CONVERSATION|CHAT_|GITLAB_|SANDBOX_|PREPARED_|DEV_PROCESS_|PUBLIC_DEPENDENCIES|AUTOMATIC_SERVICES|PNPM_MIRROR_|AGENT_)'
```

### Remove what is gone

- **The API does not start with one of these,** or with any setting that begins with `AF_AGENT_`, whose place `AF_AUTHOR_MODEL` has taken. Remove them everywhere, inherited templates included.

  ```text
  AF_GITLAB_CI
  AF_GITLAB_CI_TRACES
  AF_GITLAB_DISCUSSIONS
  AF_GITLAB_REVIEW_FIXES
  AF_GITLAB_DRAFTS_ONLY
  AF_CONVERSATION_EDITS
  AF_CONVERSATION_EXECUTION
  AF_CONVERSATION_PUBLICATION
  AF_DEV_PROCESS_COMMAND_REPOS
  AF_PUBLIC_DEPENDENCIES
  AF_AUTOMATIC_SERVICES
  AF_PNPM_MIRROR_POLICY
  AF_PREPARED_CACHE_HOURS
  AF_PREPARED_CACHE_MAX
  AF_PREPARED_CACHE_BUCKET
  ```

- **These do nothing any more:** `AF_CONVERSATIONS_ENABLED`, `AF_WORKER_MODE`, `AF_WORKER_CONCURRENCY`, `AF_WORKER_LEASE_SECONDS`, `AF_RUNNER`, `AF_RUNNER_*` and `AF_STORE_URL`. Leave `AF_START_ROLES` unset or `api`, except in dev after [task 57](#57-turn-on-auto-review). Keep `AF_WORKER_MAX_ATTEMPTS` and `AF_VERIFY_TIMEOUT_SECONDS`.
- **Worker images, jobs and their triggers,** calls to `/v1/suggestions` and any separate scheduler for merge requests.
- **For the operator to approve later:** list job triggers, invoker grants, service accounts, secrets, caches, dashboards and alerts that only the old jobs used, and who else uses them. Delete and revoke nothing. Do not give the API a former runner's permissions.

### Set what every environment needs

Change only what is missing or conflicts. Keep the GitLab address, sign-in, project restrictions, model routing, certificates, proxy settings and secret references.

```dotenv
AF_PROFILE=cloud
AF_GITLAB_ENABLED=true
AF_GITHUB_ENABLED=false
```

- **`AF_SCM_GITLAB_GROUPS`** is the path of the company's top-level GitLab group, without the address. Separate several with commas. Take it from the `origin` of the application checkout and confirm it with the operator. Pickers and searches then list only projects in these groups. Projects that people saved stay, and GitLab still decides who has access.
- **Capacity.** Chat work goes on after a response has ended. Every environment needs CPU that is always allocated and one instance that keeps running. Report CPU, memory, instance limits and concurrency. [Workspaces count against memory](../cloud-run.md#size-the-service).
- **A custom API entry point** must keep the adapter for private repositories. `GET /v1/catalog` must answer with `projects`, `workspaceEnvironments` and `chatWorkspace` set to `true`. Never hardcode that answer.

### Check who may run commands

- **Dev** runs commands in [Cloud Run sandboxes](../cloud-run.md#isolated-shell-commands-with-cloud-run-sandboxes). Keep its launcher, template and `AF_SANDBOX_*` settings. `AF_CHAT_SHELL` stays unset there, because the provider turns commands on.
- **Every other environment** uses `AF_SANDBOX_PROVIDER=process` with `AF_CHAT_SHELL` unset: chats read, edit and open merge requests there, and run no commands. Never set `AF_CHAT_SHELL=true` or `AF_DEPLOYMENT_ENV=dev` outside dev, also not through an inherited value. Commands would share the service's credentials.

### Report what each environment allows

Go through [the settings of chats](../workspace-chat.md#choose-the-deployment-settings) and say what people will be able to do in each environment. These need a decision by the operator. Propose nothing else for them.

| Setting                  | What it decides                                                                                                                                                                                                                           |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AF_SCM_GITLAB_MODE`     | Unset, chats open merge requests and people write in reviews, both as themselves. `read-only` where writing to GitLab is not approved                                                                                                     |
| `AF_CHAT_AUTO_PUBLISH`   | Unset, a chat opens the merge request when the message asks for it. `false` if every one must start from the button                                                                                                                       |
| `AF_GITLAB_REVIEWS`      | `true` includes discussions, CI status and job logs. `false` if that access as a whole is not approved                                                                                                                                    |
| `AF_CHAT_WEB`            | `false` where the service may not reach the internet. Task 52 is about the proxy                                                                                                                                                          |
| `AF_CHAT_SUBAGENTS`      | Up to 6 at work per chat, which add to model usage. `0` turns them off                                                                                                                                                                    |
| `AF_SUGGESTIONS_MINUTES` | Every 2 minutes the service reads the open merge requests of people who used a project in the last 7 days, with their own sign-in, and a model judges what is new. That uses GitLab and the model without anyone asking. `0` turns it off |
| `AF_SUGGESTION_MODEL`    | A cheaper approved model for that                                                                                                                                                                                                         |

In `<RESOURCES_FOLDER>`, run the repository's own checks, `terraform fmt -check` on changed files and `terraform validate` in initialized modules, read the complete diff and run `git diff --check`. Report the changed files, each value before and after per environment, what is waiting for approval, checks that could not run, and branches and worktrees left from the sandbox rollout.

### For the operator: roll out

1. **Know what a push does.** In the resources repository a push to any branch except the default one applies to dev, and a merge request to the default branch applies to the next environment. The pipeline applies whenever its apply variable has any value, `false` included. Close open merge requests of the branch before you push.
2. Let running chats finish and settle publications with an unknown result. Take a backup of the database: this version removes tables that older ones still read. Then deploy the matching image and settings. The API applies the [migrations](../../packages/db/migrations) when it starts. With `AF_AUTO_MIGRATE=false`, run `pnpm admin migrate` and `pnpm admin sync` before. Old tasks that still wait are closed by this version. Their history stays.
3. **Leave no older revision running.** Remove its minimum instances and traffic tags. One without traffic still takes chat work from the shared database and does it with the old code.
4. Check in a new chat, first in dev:
   - Ask for a small edit and look at it under **Changes**.
   - In dev, ask for `node --version`, then for the project's tests. The next command must start without installing again. A file changed by a command must appear under **Changes**. Then do [the checks for sandboxes](../cloud-run.md#verify-on-the-deployment). Elsewhere the agent must have no way to run commands.
   - In a project that you may only read, the agent must not edit. Someone without access must not be able to start a chat on it.
   - Where it is approved, ask for a merge request for a real change. Expect one branch and one merge request, in your name.
   - Search the repository picker for a project outside the company's group. Expect no match.
5. To roll back, stop the service, restore the backup of step 2 and deploy the previous image with its settings. The previous image does not run with the upgraded database. What people did since the backup is lost, so check on dev first.

## 52. Let chats read web pages through the proxy

For dev only, and only after the operator confirms that chats may read public pages through the approved proxy and that the proxy refuses internal destinations.

1. On the dev service, set `AF_CHAT_WEB_PROXY=true`. Leave `AF_CHAT_WEB` unset. Change no proxy setting.
2. Confirm that `HTTP_PROXY` and `HTTPS_PROXY`, or their lowercase forms, are set on the service, and that `NO_PROXY` covers the company's internal domains. Chats are refused every host it names, with its subdomains. Report missing domains. Do not add them.

Report the diff.

**The operator** deploys it and looks for `Chats read public web pages through this service's proxy.` in the startup log. In a new chat, a public documentation page must give an answer with a fetch entry, and an internal address must be refused. If the public page fails, the proxy may block that site, so try another.

## 53. Add dictation

For dev only, and only after the operator confirms that recordings of people's voices may be sent to Vertex AI. Read [the setup and its checks](../cloud-run.md#dictation) first.

1. Ask the operator whether `gemini-transcribe-live-1` is approved for the project, and in which multi-region, `us` or `eu`. It is not offered in `global` or in single regions. Stop if either answer is missing.
2. On the dev service, set these. Take `<FAST_MODEL>` from the models that are approved there.

   ```dotenv
   AF_TRANSCRIPTION_MODEL=vertex:gemini-transcribe-live-1
   AF_TRANSCRIPTION_LOCATION=<us or eu>
   AF_TRANSCRIPTION_CLEANUP_MODEL=vertex:<FAST_MODEL>
   ```

3. Report whether the service can connect directly to `aiplatform.<us or eu>.rep.googleapis.com` on port 443. This connection ignores the outbound proxy. If all traffic must use the proxy, stop and report it.
4. Follow the path from the browser to the API. Report every load balancer, gateway and proxy on it, whether each forwards WebSocket upgrades for `/v1/transcription` under the web base path, and any `Permissions-Policy` header that blocks the microphone.

**The operator** deploys it and dictates a sentence in a new chat. The text must appear while they talk. If not, report the log line that starts with `Dictation failed`. Removing `AF_TRANSCRIPTION_MODEL` turns it off.

## 54. Add the Jira plugin

Follow [the plugin's setup](../agent-integrations.md#jira-cloud-plugin) for Jira Cloud, with secret references, and register the callback under the existing web base path. Wire [the Terraform switch](../cloud-run.md#jira-plugin-mode) into the service. Its default, `jira_plugin_mode = "cloud"`, turns the demo board off. Use `demo` only in an isolated test deployment, because commands on that board start real tasks.

Check that ingress forwards the browser's callback and the signed-in plugin routes. Without credentials, **Settings → Plugins** must say that setup is required. On a demo deployment, connect the board there and confirm a comment on `CODI-101` through its link.

## 55. Connect Codebase Analyst

Keep the way people sign in, with GitLab or [with Okta](#64-sign-in-with-okta), and the application's web base path. For each approved environment, take these from the company's effective configuration and set them on the service.

- **`AF_CODEBASE_ANALYST_URL`:** the base of the conversational service. Trace `AGENT_UPSTREAM_URL` through the overrides to it. The API appends `/chat/stream`.
- **`AF_CODEBASE_ANALYST_OIDC_ISSUER`, `AF_CODEBASE_ANALYST_OIDC_CLIENT_ID` and `AF_CODEBASE_ANALYST_ROOT_REDIRECT_URI`:** the Okta issuer, public client ID and registered redirect address of the root UI to the letter, with any path such as `/login/callback`. Both apps must share an HTTPS origin, and the client must support PKCE and Okta's web messaging. Leave the registration and the primary sign-in as they are.
- **`AF_CODEBASE_ANALYST_SECRET_KEY`:** a reference to a stable secret, unless the service already has an `AF_SECRET_KEY`.

Leave it off in an environment where a setting or approval is missing, and report that. Check that ingress forwards signed-in GET and POST requests under `/v1/me/codebase-analyst`. Compare the token audience, the `Authorization` and `X-ID-Token` headers, the request body, repository permissions and the streamed events with [the contract](../cloud-run.md#codebase-analyst).

Verify with local tests or approved fixtures, and say what still needs a live environment.

1. With a session in the root UI, opening the application connects by itself after sign-in, without a popup.
2. If that fails, **Connect Codebase Analyst** in the account menu opens one, and says **Reconnect** once it worked. A refusal signs nobody out.
3. Ask which services call a known API, in a chat without a project and in one with repositories. Codebase Analyst must appear in the activity, and the chat's repository and permissions must stay the same.

## 56. Turn on FullStory

Only after the operator has a FullStory organization ID and confirms that usage of this application may be sent there. Read [what is sent and how to set up the account](../analytics.md) first. Stop if the ID is missing. The application works without it.

1. Set `AF_FULLSTORY_ORG_ID` on the service in the environments that the operator names. The ID is not a secret, but keep it out of the upstream repository.
2. Report whether browsers on the company network can reach `edge.fullstory.com` and `rs.fullstory.com`, or the hosts of the ID's region.
3. Report any `Content-Security-Policy` header that a load balancer or gateway adds. It must allow the script from the first host and connections to both. Do not change it.

**The operator** checks the account's privacy settings, deploys it, and starts a chat. In FullStory the session must show the event `Chat Started`, and a replay must show no text of the page. If it does show text, remove `AF_FULLSTORY_ORG_ID`, which turns it off.

## 57. Turn on auto review

For dev only, after tasks 50 and 51, and only after the operator confirms that an application may comment on merge requests without being asked each time. Auto review reads new merge requests and comments on what could go wrong. It is meant to be a service of its own. Until the company has one, it [runs beside the chats](../auto-review.md#run-it-beside-the-chats) in their container, so it needs no second image, service, account or pipeline job. Read that section first.

### Find the account that comments

Change nothing yet.

1. Find what reviews merge requests today. Report what triggers it, how to turn it off for one project and for all of them, the name of the GitLab account it comments with, and the name of the secret that holds that account's token. Never report or open the value.
2. Report whether that token has the `api` scope, and whether the account has the Developer role or higher in the project for the trial. If the secret holds the client ID and secret of an OAuth application instead, they do not work here. Then ask the operator for an access token of a service account.
3. Report how commands of chats run in dev. If `AF_SANDBOX_PROVIDER` is `process` there and `AF_CHAT_SHELL` is `true`, stop: they could read the token.

Report this and stop. The operator decides whether it may use that account, and names the project for the trial.

### Prepare it

1. In the root `Dockerfile` of the application checkout, check that the import kept two things: the last `pnpm` install names `--filter-prod @af/auto-review...`, and the image starts with `node scripts/start.mjs`. If the company replaced one of them, add auto review there and report the diff.
2. In `<RESOURCES_FOLDER>`, set these on the chats' service, for dev only:

   ```dotenv
   AF_START_ROLES=api,auto-review
   AF_AUTO_REVIEW_GITLAB=<path of the one project that the operator names for the trial>
   ```

   Reference the secret of the account as `AF_AUTO_REVIEW_GITLAB_TOKEN`, and let the account of the service read that one secret. Leave the other `AF_AUTO_REVIEW_*` settings unset. The database, the model and the proxy are those of the chats.

3. Report the memory limit of the service in dev and how much of it is used. Auto review adds about 200 MB, and more while reviews run.
4. Nobody has to prepare the database. The chats' account owns it, so auto review makes its schema `auto_review` when it starts.
5. Run the checks of task 51. Say for each environment what a plan should show. For all but dev that is nothing.

Report the diffs and stop.

**The operator** turns the present reviewer off in the trial project, so that nobody gets two reviews, and deploys this. The log must say `Reviewing requests` with the name of the project. If it says `Auto review ended`, the lines before it have the reason, and the chats go on meanwhile. `permission denied for database` there means that the account does not own the database after all: it then needs `CREATE` on it. Then:

1. Open a merge request there with a mistake in it. Within about two minutes its review must start, and then leave a comment on the line of the mistake and one summary.
2. Push a fix. The next review must resolve that thread and update the summary.
3. React to a comment with 👍 or 👎. An hour or two later, the [queries for the report](../auto-review.md#see-whether-it-helps) must count it.

When the trial went well, open `<address of the chats>/admin/reviews/watched/choose` and [choose the groups and projects](../admin.md#choose-the-repositories). That needs no deployment, and takes the place of `AF_AUTO_REVIEW_GITLAB`. A whole group covers every project in it, also later ones. Everyone who can sign in to the chats in dev can change it. If the operator does not want that, tell them before the deployment. To turn everything off, set `AF_START_ROLES` back to `api`.

## 58. Deploy the codebase index

For dev only, after task 50, and only after the operator confirms that the application's database may hold names, words, readme excerpts and file paths of every repository in the group. The codebase index lets chats find their way through all repositories, and see how they are linked. A job of its own reads them every night. Read [what it does and how it is deployed](../codebase-index.md) first. It does not replace Codebase Analyst, and both can be on.

It takes over the job that once ran the work of chats, the runner, with its registration and its Cloud Run job. This version of the application has no runner. **The pipeline of the application checkout builds and deploys both** the chats and the index. Use no second GitLab project for it. The operator names `<JOB_APPLICATION>`, the application name that the runner's job is registered under, the groups for the trial, and the secret with the GitLab token. If one is missing, ask for it and prepare the rest.

### Prepare the image

1. In `apps/codebase-index/Dockerfile`, make the changes at `SITE 1`, `SITE 2` and `SITE 4` that the company made in the root `Dockerfile`, and any other change there that lets a build reach its package registries. It installs `git`. Leave out toolchains.
2. In the pipeline of the application checkout, add a second build job that extends the one of the chats' image and runs under the same rules. Set its Dockerfile to `apps/codebase-index/Dockerfile`, keep the root of the repository as the context, and give the image a name of its own with the same version. It must not overwrite the chats' image, and the package and deploy jobs of the chats must still use theirs. Check that no variable of the new job reaches them.

### Deploy the job from the same pipeline

A deployment of the chats to dev must also deploy the index, as it once did for the runner. The two share a database, so they need the same version.

1. Find out how the pipeline did that for the runner, and quote the old jobs in the report:

   ```sh
   git log --oneline -G"runner" -- .gitlab-ci.yml .gitlab
   ```

2. If those jobs were part of this project, also as a child pipeline with `trigger: include:`, bring them back for the index. If they started the pipeline of another project with `trigger: project:`, say so in the report and do not bring that back. Add jobs here instead: a copy of the package job and a copy of the deploy job for dev, with a suffix such as `_index`, that extend the shared ones. If a checkout next to this one deploys two applications from one project, do it as that one does.
3. In these jobs only, set the application name to `<JOB_APPLICATION>` and the image to the one of the index, with its tag written out. Leave both unchanged for the jobs of the chats. The package job may put its version as a tag on the project, so its version must differ from the one of the chats, in a form that the shared jobs accept.
4. Let the package job wait for the build of the index's image. Let the deploy job wait for that package and for the chats' deployment to dev, whose start prepares the database. Name them in `needs:` and, where the shared job reads a file of the package job, in `dependencies:`.
5. Give the deploy job the rules of the chats' deployment to dev, and the package job rules that let it run in the same pipelines. Add no deployment to another environment.
6. Check the merged pipeline with GitLab's CI lint, or list the resulting variables, rules and needs of every new and every existing job. The chats' jobs must be as before.

If the registration of `<JOB_APPLICATION>` cannot be used from this project, stop and quote what says so. Do not deploy under the name of the chats instead: that would replace them.

### Prepare the job, without a schedule

In `<RESOURCES_FOLDER>`, change the existing definition of the runner's job. Keep the company's module, not the one in `deploy/terraform`, and keep the address of the resource, so that the job is updated and not replaced.

**Only dev may change.** The job is defined for every environment. Make each change below depend on the environment, so that the others keep the values they have.

1. Set two CPUs, 4 GiB, a task timeout of 7200 seconds and one retry. Keep the network, with all traffic through the connector.
2. Connect the job to the Cloud SQL instance of the chats. Read the variables of the module first. If it has no input for that, add an optional one whose default changes nothing for other jobs, and report it.
3. Give the job's account the roles Cloud SQL Client and Cloud SQL Instance User if it does not have them, and check that it is a database user of that instance. It needs no access to a model.
4. Replace the environment variables of the runner with these. Take the values from the chats' service in dev, except for `AF_DB_USER`, which is the account of the job without `.gserviceaccount.com`.

   ```dotenv
   AF_DB_AUTH=gcp-iam
   AF_DB_HOST=<same as the chats>
   AF_DB_NAME=<same as the chats>
   AF_DB_USER=<the account of the job>
   AF_CODEBASE_INDEX_GITLAB=<paths of the trial groups, with commas>
   AF_CODEBASE_INDEX_READERS=<AF_DB_USER of the chats>
   ```

   Set `AF_SCM_GITLAB_URL` only if the chats' service does. Keep the proxy variables in both spellings. Pass the token as `AF_CODEBASE_INDEX_GITLAB_TOKEN`, in the way that the company's other jobs get theirs. Leave `AF_DB_SCHEMA` out, also when the chats' service has it: the index has a schema of its own.

5. Leave the right of the chats' service to start this job as it is. Task 61 uses it.
6. Run the checks of task 51. Say for each environment what a plan should show. For all but dev that is nothing.

Then set `AF_CODEBASE_INDEX_WRITER` on the chats' service, for dev only, to the same value as the job's `AF_DB_USER`. The chats' account owns the database, so the service makes the schema for the job when it starts, and nobody has to run SQL. Do not grant the job's account `CREATE` on the database.

Report the diffs of both checkouts and stop.

### For the operator: the first run

1. Look at the plan for dev, then apply it. It must update the job and the chats' service in place, and destroy or replace nothing. Look at the plans of the other environments before any merge request, because one may apply there.
2. Start the application's pipeline for dev by hand, as for every deployment. It must build two images, deploy the chats, and then deploy the index. A pipeline that a push starts deploys neither. In the log of the new deploy job, the application must be `<JOB_APPLICATION>`. If it is the one of the chats, cancel the job and check that the chats still work.
3. Check the log of the chats' service. `The schema of the codebase index was not prepared for its job` means that the job cannot start yet, and says why.
4. Check that the new image arrived. A deploy of a job may only copy the image to a fixed address that ends in `:latest`, and leave the job as it is. So compare digests, not addresses: the one at the address that the job names must be the one of the new image.
5. Execute the job once by hand. The execution must show that digest too, and the last line of its log must say `The codebase index is up to date`. Lines about a worker or a queue mean that it ran the old image.
6. In a new chat without a project, ask which repositories of these groups use one of its libraries. **Worked for** must show a look into the codebase index, and the sources must be files of those repositories.
7. Have somebody ask the same who may not read one of them. The answer must neither name nor count it.

### After the first run: the schedule

Only when the operator says that the first run went well. Until then a schedule could start the old image.

In `<RESOURCES_FOLDER>`, add the schedule for dev with the input of the company's module, once a night when little else runs, such as `0 2 * * *` in `America/New_York`. The module starts the job with the job's own account, which is fine: that account may start this job and no other.

Report the diff. The morning after it is applied, [the query for the last runs](../codebase-index.md#see-how-it-is-doing) must show a run that read only what had changed.

**The operator** then opens `<address of the chats>/admin/index/choice`, [chooses the whole group](../admin.md#choose-the-repositories) and executes the job by hand again. The choice takes the place of `AF_CODEBASE_INDEX_GITLAB`. If saving is refused, `AF_CODEBASE_INDEX_READERS` on the job does not name the chats' database user, or the job has not run since. Report how long that run took, how much memory it used, and how large the schema is. To turn the index off for chats, set `AF_CODEBASE_INDEX=false` on their service. To stop the job, pause its schedule.

## 61. Start the codebase index from the admin app

For dev only, after task 50 and after the first run of task 58, and only after the operator confirms that everyone who can sign in to the chats in dev may start the job and reset the index. **Runs** in the admin app then has two buttons: one starts the job of the codebase index, and one [resets the index](../admin.md#reset-the-index). The chats' service asks Cloud Run to start the job. It does no work of the job itself.

1. In `<RESOURCES_FOLDER>`, find what lets the chats' service start the job of task 58, which was once the runner's. Report the role, and whether it is given on that job alone or on the whole project.
2. For dev, give the account of the chats' service the role `roles/run.jobsExecutorWithOverrides` on that one job. It takes the place of `roles/run.jobsExecutor` or `roles/run.invoker` there. A reset needs it, because it gives the run a setting of its own. If the company's module or policy does not allow this role, keep the present one and report it: starting works then, and resetting says what is missing.
3. Set this on the chats' service, for dev only. Use the names of the job in dev as Google Cloud knows them.

   ```dotenv
   AF_CODEBASE_INDEX_JOB=projects/<project>/locations/<region>/jobs/<job of the index>
   ```

4. The service calls `https://run.googleapis.com`. Report whether it goes through the proxy or is in `NO_PROXY`, and whether that way is open. The metadata server needs nothing.
5. Do not set `AF_CODEBASE_INDEX_RESET_BEFORE` on the job. The service passes it to a single run.
6. Run the checks of task 51. Say for each environment what a plan should show. For all but dev that is nothing.

Report the diffs and stop.

**The operator** applies the change for dev, and deploys the chats and the index there from the same version. An older image of the job ignores a reset and does an ordinary run. Then:

1. Open `<address of the chats>/admin/index/runs` and choose **Start a run**. Within a few minutes the page must show the run in progress.
2. When it has ended, choose **Reset the index** and confirm. The run must say that it reads all repositories, and its log must have a line `Reset the index`. Chats find little until it is done.
3. If a button says that something is missing, the message names it. The log of the chats' service has what Google Cloud answered.

To take the buttons away, remove `AF_CODEBASE_INDEX_JOB`.

## 62. Compare models for auto review

For dev only, after task 57, and only after the operator confirms that everyone who can sign in to the chats in dev may start experiments, which use tokens. An [experiment](../auto-review-experiments.md) lets several models review the same test pull requests and shows which one finds the most. These come with the application. No code of the company goes to a model for it, and nothing is written to GitLab.

1. In `<RESOURCES_FOLDER>`, set this on the chats' service, for dev only. That many of these reviews run at once, besides the real ones.

   ```dotenv
   AF_AUTO_REVIEW_EXPERIMENTS=2
   ```

2. Report the names in `AF_AVAILABLE_MODELS`, `AF_AUTHOR_MODEL` and `AF_AUTO_REVIEW_MODEL` there. These are the models that can be compared. If it is only one, ask the operator which other approved ones to add to `AF_AVAILABLE_MODELS`. People can then choose those for their chats as well.
3. Leave `AF_AUTO_REVIEW_READERS` unset. The admin app and auto review use the same database user there.
4. Report the memory limit of the service in dev and how much of it is used while a real review runs. Each of these reviews needs about as much.
5. Run the checks of task 51. Say for each environment what a plan should show. For all but dev that is nothing.

Report the diffs and stop.

**The operator** applies the change for dev and deploys the chats there. Then:

1. Open `<address of the chats>/admin/reviews/experiments` and choose **New experiment**. Take one model and the pull requests of one codebase, set a token limit of 1 million and start it. The first results must come within a few minutes. If a review fails because of its model, the page says so, and the log has the reason.
2. Under **Grading**, choose **Try models as judges** with the models that could grade. Take the one that recognises the right findings and sees through the wrong ones as the judge from then on. If none does both well, report that and compare no models yet, because a score is only as good as its judge.
3. Compare the models on all pull requests, with three tries for each, and then on **The same bugs in ever larger changes**. Without a token limit this can take tens of millions of tokens. The page says how many, once it knows from earlier reviews.

To use another model for real reviews, set `AF_AUTO_REVIEW_MODEL`. To turn experiments off, remove `AF_AUTO_REVIEW_EXPERIMENTS`. Their results stay.

## 63. Record traces in Braintrust

For dev only, after tasks 50 and 51, and only after the operator gives you the name of a project in the company's Braintrust and confirms that Agent Factory may write to it. [Braintrust](../braintrust.md) then shows each turn of a chat and each review with its models, tools, tokens, errors and ratings. Read that page first. Without `AF_BRAINTRUST_CONTENT` no prompt, answer or code is sent, but names of repositories and internal IDs of people are.

1. In `<RESOURCES_FOLDER>`, find out how the company's other applications reach Braintrust. Report the address of the API that they use, whether it is one that the company hosts itself, and whether it goes through the proxy or is in `NO_PROXY`. Report whether the chats' service in dev can use the same way.
2. Add a secret for the API key, the way the service's other secrets are kept. The operator puts the value in. Do not ask for it, and never write it down.
3. Set this on the chats' service, for dev only. Auto review runs beside the chats there and reads the same settings.

   ```dotenv
   AF_BRAINTRUST_PROJECT=<name of the project>
   BRAINTRUST_API_KEY=<from the secret>
   BRAINTRUST_API_URL=<address of the API>
   ```

   Leave the last one out if the address is `https://api.braintrust.dev`. Set `BRAINTRUST_ORG_NAME` only if the operator says that the key belongs to several organizations.

4. If task 58 is done and summaries are on for the job of the codebase index, set the same three on that job in dev, and let its account read the secret. Without summaries the job asks no model, so it needs none of this.
5. Leave `AF_BRAINTRUST_CONTENT` unset. With it, Braintrust would also get source code, prompts and answers, and everyone who can open the project there could read them. That is for the operator to decide, with whoever is responsible for the data.
6. Run the checks of task 51. Say for each environment what a plan should show. For all but dev that is nothing.

Report the diffs and stop.

**The operator** puts the key into the secret, applies the change for dev and deploys the chats there. Then:

1. Look in the log of the service for `Recording traces in Braintrust`. `Braintrust refuses the key` means that the key is wrong or may not write to the project. `Could not record traces in Braintrust` means that something else answered or nothing did: check the address and the proxy. Chats work in either case.
2. Send a message in a chat and rate the answer. Within a minute the logs of the project in Braintrust must show a `Chat turn` with the calls of the model below it, their tokens and the score `Response rating`. Its input and output must be empty.
3. If auto review is on, let it review a merge request. A trace named `Review` must appear.

To turn it off, remove `AF_BRAINTRUST_PROJECT`.

## 64. Sign in with Okta

After tasks 50 and 51, first in dev. People then sign in with Okta, and GitLab becomes an account that each of them connects under **Settings → Plugins**, beside Jira. No new Okta application is needed: this application uses the one of the root UI, whose redirect address is on the same site. Read [how that works](../cloud-run.md#use-the-okta-application-of-the-main-site) first.

### Check the Okta application

Change nothing yet. Task 55 uses the same application. If its settings are there already, compare them.

1. From the root UI's configuration, take the issuer, the client ID, the registered redirect address to the letter, with any path such as `/login/callback`, and the way it signs in. Stop if it uses a client secret, because this application cannot. Report where you found each, without the values.
2. Confirm that the root UI and this application have the same HTTPS origin in every environment, which is the scheme, the host and the port. Stop if the hosts differ, even by a subdomain.
3. From a machine on the company network, open `<ISSUER>/.well-known/openid-configuration`. Its `issuer` must be the configured one, `response_modes_supported` must contain `okta_post_message`, and `code_challenge_methods_supported` must contain `S256`. Report whether the service can reach that host too, directly or through the proxy.
4. Report whether Okta's host is on the same registered domain as the application. If it is not, some browsers sign people in only after a click.
5. Ask the operator who may use this application, and whether these people are assigned to the Okta application. Ask also whether an address can be added to it after all. If so, `<ORIGIN>/<BASE_PATH>/` with its trailing slash is simpler, and `AF_OIDC_REDIRECT_URI` stays unset.
6. Report how many people have accounts here, and how many of them have an address in GitLab that differs from the one in Okta. Name nobody. People are matched by email address, so these few would start without their chats. If you cannot tell, say so.

Report this and stop until the operator agrees.

### Prepare it

1. In `<RESOURCES_FOLDER>`, set these on the chats' service, for dev only:

   ```dotenv
   AF_OIDC_ISSUER=<ISSUER>
   AF_OIDC_CLIENT_ID=<CLIENT_ID>
   AF_OIDC_REDIRECT_URI=<registered redirect address, with its path>
   AF_GITLAB_PLUGIN=true
   ```

2. Remove `AF_GITLAB_SIGNIN` there, inherited values included. The API does not start with both. Remove a shared `GITLAB_TOKEN` from the chats' service if there is one. Auto review and the index have tokens of their own, which stay.
3. Keep `AF_SECRET_KEY`, or its absence, exactly as it is, and keep `AF_GITLAB_OAUTH_CLIENT_ID` if it is set. The application in GitLab stays as it is. If it is not set, do [task 65](#65-connect-gitlab-on-its-own-page) with this one, because nobody can connect GitLab without it. With another key, everyone has to connect GitLab again.
4. Set who may sign in, as the operator said. `AF_OIDC_ALLOWED_GROUPS` takes groups, if the ID token has a `groups` claim. Otherwise replace the GitLab usernames in `AF_SIGNUP_ALLOW` with email addresses, or set `AF_SIGNUP=open` if everyone who is assigned to the Okta application may come in.
5. Report any `Content-Security-Policy`, `X-Frame-Options` or `Cross-Origin-Opener-Policy` header that a load balancer or gateway adds to this application's pages. `frame-src` must allow Okta's host, and `Cross-Origin-Opener-Policy: same-origin` stops the sign-in window from answering. Do not change them.
6. Run the checks of task 51. Say for each environment what a plan should show. For all but dev that is nothing.

Report the diffs and stop.

**The operator** applies the change for dev and deploys the chats there. People who are signed in stay signed in, so check in a private window:

1. Sign in to the root UI, then open this application in the same window. It must open signed in, without a click or after one on **Sign in**.
2. In a new private window, open this application first. **Sign in** must open Okta in a small window that closes by itself, and the root UI must not appear.
3. The chats from before must be there, and **Settings → Plugins** must show GitLab as connected.
4. Disconnect GitLab there and ask in a new chat what one of your repositories does. The answer must come with a **Connect GitLab** button. Choose it. After GitLab's page the chat must go on by itself. Then disconnect it once more and do the same in a project whose repositories are on GitLab.
5. Somebody who is not allowed must get a message that says so.

If Okta answers that the redirect address is not valid, `AF_OIDC_REDIRECT_URI` is not what is registered, often by its path or the last slash. An API that does not start with a path in this setting is older than this page: do task 50 again. To go back, set `AF_GITLAB_SIGNIN=true` again and remove the four settings of step 1.

## 65. Connect GitLab on its own page

After tasks 50 and 64, first in dev. **Settings → Plugins → GitLab** no longer takes access tokens. People agree on GitLab's page instead, and that needs an application registered there. Until its ID is set, nobody can connect GitLab. Accounts that are connected already keep working.

1. In `<RESOURCES_FOLDER>`, look for `AF_GITLAB_OAUTH_CLIENT_ID` on the chats' service, inherited values included. Report whether it is set in each environment, without the value.
2. Report the exact address that people open the application under in dev, with its path and a trailing slash: `<ORIGIN>/<BASE_PATH>/`. This is the redirect address.
3. If there is no application yet, stop here and ask **the operator** to register one in GitLab. An owner of the company's group does it under the group's **Settings → Applications**, so that it does not depend on one person. If that is not possible, any account can do it under **Preferences → Applications**.
   - **Redirect URI:** the address from step 2, to the letter. Each environment needs its own line.
   - **Confidential:** off. The application has no secret.
   - **Scopes:** `api` only.

   The operator then gives you the **Application ID**. It is not a secret, but keep it out of reports and out of the upstream repository. If there is an application already, ask the operator to check these three points on it.

4. Set it on the chats' service, for dev only:

   ```dotenv
   AF_GITLAB_OAUTH_CLIENT_ID=<APPLICATION_ID>
   ```

5. Run the checks of task 51, report the diff and stop.

**The operator** applies the change for dev, deploys the chats there and checks:

1. The log of the new revision must not say `Nobody can connect GitLab`.
2. Under **Settings → Plugins**, disconnect GitLab if it is connected, then choose **Connect**. The window must ask for no token. **Continue to GitLab** must lead to GitLab's page and back, and GitLab must show as connected.
3. Disconnect it, and ask something in a project whose repositories are on GitLab. **Connect GitLab** must lead to GitLab and back to the same chat, which then goes on by itself.

If GitLab says that the redirect URI is not valid, it differs from the address in the browser, often by the path or the last slash. If it says that the application needs an administrator's approval, report that.
