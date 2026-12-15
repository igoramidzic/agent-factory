# Signing in without a GitLab access token: tasks for an agent

Today a person opens the factory and pastes a GitLab personal access token. These tasks remove that step. Like [../cloud-run/](../cloud-run/README.md), they are written for the coding agent on the company laptop, one task file per session.

## Where this is going

**The goal:** people open the app, it sends them to Okta, Okta sends them back, and they are in. They never see GitLab or make a token. This is how the company's other web apps work.

**Okta cannot do the GitLab part.** GitLab accepts only tokens it issued itself, so an Okta token can say who someone is but cannot clone, push or open a merge request. There are two ways around that:

| Way                                               | What people see                                                                                                                                                        | What the factory needs                                                                                                                    | State                                                 |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| **A. Okta, and one GitLab token for the factory** | Okta only. Merge requests are opened by a bot account and name the person who asked                                                                                    | The Okta application's client ID and issuer (like the other apps), and one GitLab group access token or service account, kept as a secret | Built and tested upstream. Tasks 05 to 07 turn it on  |
| **B. GitLab's own sign-in (OAuth)**               | The app goes to GitLab by itself, with no button. If the company GitLab signs in through Okta, people mostly see Okta, plus a GitLab "Authorize" screen the first time | An OAuth application registered in GitLab. No secret, and nobody makes a token                                                            | Built and tested upstream. Tasks 03 and 04 turn it on |

A is the end state. B removes the token step now and needs nothing anyone has to approve, but the company GitLab shows its own sign-in page first (one click on its SSO button), so people do see GitLab. Task 01 found what A is built on: the other company apps use an Okta single-page application with PKCE and the issuer and client ID as plain Terraform settings, and another company service already keeps a GitLab token in the secret store for its own merge requests.

## Igor: how to start the agent

The agent-factory folder on the laptop is connected to GitLab, not to the upstream repository, so it does not have these files. The agent reads them from a fresh copy of the upstream repository. Start it with this message, putting the upstream address in place of the words in brackets and changing only the task file name each time.

> The upstream repository is [its address]. That is `<UPSTREAM_REPO_URL>`. In the folder that holds the agent-factory folder, run `rm -rf agent-factory-upstream && git clone --depth 1 --branch keybank <UPSTREAM_REPO_URL> agent-factory-upstream`. Read `agent-factory-upstream/docs/cloud-run/README.md` and `agent-factory-upstream/docs/sign-in/README.md` completely. Then do `agent-factory-upstream/docs/sign-in/[TASK FILE]` and nothing else. Never edit, commit or push in `agent-factory-upstream`. Follow the task's steps exactly, in order. Stop at the end and give me the report it asks for.

Add this line to every message. The two folders are needed for tasks 01 and 07 only:

> The product is called [the company name for the factory] here. That is `<PRODUCT_NAME>`. The other apps that sign in with Okta are in [path of the first] and [path of the second]. Those are `<OTHER_APP_1_FOLDER>` and `<OTHER_APP_2_FOLDER>`.

## Rules for the agent

The rules in `docs/cloud-run/README.md` ("Rules for the agent") apply to every task here. In short: one task per session, never guess a value, change only what the task says, check `pwd` and `git remote get-url origin` before every `git` command that writes, push only to `<GITLAB_REPO_URL>` on `igor-dev`, never write a secret into a file, and stop when a command fails.

Two more:

1. **The product has a company name.** In the GitLab folder, Igor renamed "Agent Factory" to `<PRODUCT_NAME>` in what people see. The upstream repository still says "Agent Factory". Never undo the company name. Task 02 says how to keep it when new files come in.
2. **Nothing from the company goes to the upstream repository, the web, or a chat outside this laptop.** Okta addresses, client IDs, GitLab group names and people's names may appear in your report to Igor and in files in the company folders only.

## Values used in these tasks

| Name                                           | Value                                                                                                         |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `<GITLAB_FOLDER>`                              | The `agent-factory` folder in your workspace (connected to GitLab, branch `igor-dev`)                         |
| `<UPSTREAM_FOLDER>`                            | `../agent-factory-upstream` from `<GITLAB_FOLDER>`: the fresh upstream copy. Read only                        |
| `<GITLAB_REPO_URL>`                            | What `git remote get-url origin` printed in `<GITLAB_FOLDER>` before task 01 of cloud-run. Ask Igor if unsure |
| `<RESOURCES_FOLDER>`                           | The `gcp-resources` clone (Terraform). Ask Igor for the path                                                  |
| `<APP_ADDRESS>`                                | The address people open the app at in a browser, for example `https://host/some/path/`. Ask Igor              |
| `<PRODUCT_NAME>`                               | The name the company uses for the factory. Igor gives it in his first message                                 |
| `<OTHER_APP_1_FOLDER>`, `<OTHER_APP_2_FOLDER>` | Two company apps that sign in with Okta. Igor gives the paths in his first message                            |

## The tasks

| File                                                         | What it does                                                                                                       | Needs from Igor first           |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ | ------------------------------- |
| [01-look-at-the-other-apps.md](01-look-at-the-other-apps.md) | Reads how two other company apps sign in with Okta. Changes nothing                                                | The two folder paths            |
| [02-bring-in-the-code.md](02-bring-in-the-code.md)           | Brings the newest upstream code into `igor-dev`, keeping the company name, and deploys it. Sign-in works as before | Nothing new                     |
| [03-gitlab-application.md](03-gitlab-application.md)         | Optional (way B). Works out the redirect address; Igor registers the GitLab application by hand                    | `<APP_ADDRESS>`                 |
| [04-turn-on-gitlab-sign-in.md](04-turn-on-gitlab-sign-in.md) | Optional (way B). Adds the application ID to the Terraform, as a merge request, then checks sign-in                | The application ID from task 03 |
| [05-okta-redirect.md](05-okta-redirect.md)                   | Way A. Works out the address Okta sends people back to; Igor has it added to an Okta application                   | `<APP_ADDRESS>`                 |
| [06-factory-gitlab-token.md](06-factory-gitlab-token.md)     | Way A. Igor gets the factory a GitLab token of its own, kept in the secret store. Mostly Igor's                    | Who can make the token          |
| [07-turn-on-okta.md](07-turn-on-okta.md)                     | Way A. Puts Okta and the token in the Terraform, as a merge request, then checks sign-in and a task                | Tasks 05 and 06 done            |

**Whenever Claude has pushed new code upstream, do task 02 again** before anything else: it brings the new code into `igor-dev` and deploys it. It says so and stops when there is nothing new.

## Background for Igor

- **How the upstream code reaches GitLab.** The GitLab folder has no link to the upstream repository on purpose: cloud-run task 01 removed the upstream history so that no personal email or commit trailers went into the company GitLab. Adding the upstream repository as a second remote and merging would bring all of that back. So every update is a snapshot: the agent copies the files of a fresh upstream clone onto the previous snapshot and merges that into `igor-dev` (cloud-run task 08). Git then keeps the company's edits, the rename included, and conflicts only where both sides changed the same lines. Task 02 is task 08 with rules for those conflicts.
- **What way B changed in the code**, all off unless `AF_GITLAB_OAUTH_CLIENT_ID` is set: the API trades GitLab's sign-in code for tokens (`POST /v1/auth/gitlab/oauth`) and refreshes them, since they last two hours; the worker refreshes the requester's token when a task starts; the web app goes to GitLab by itself when nobody is signed in (`<APP_ADDRESS>#token` shows the token box instead). One change applies with the setting off too: GitLab API calls send the token as `Authorization: Bearer`, which GitLab accepts for personal access tokens as well. Task 02 checks that pasting a token still works.
- **What way A changed in the code**, all off unless `AF_OIDC_ISSUER` and `AF_OIDC_CLIENT_ID` are set: the web app sends anyone not signed in to the identity provider (PKCE and a nonce, no button; `#token` shows the token box instead); the API trades the code at the provider's token endpoint, checks the ID token's RS256 signature against the provider's published keys with `node:crypto` (as the other company API does), and its issuer, audience (the client ID), expiry and nonce; the person is known by their email. GitLab work uses the factory's one `GITLAB_TOKEN`, so the repository list in New task shows what that token reaches, for everyone. Merge requests say "Requested by" and the person's name.
- **Who may sign in with way A.** `AF_OIDC_ALLOWED_GROUPS` (Okta groups) if set; otherwise `AF_SIGNUP=open` lets in anyone Okta signs in, or `AF_SIGNUP_ALLOW` lists email addresses. Anyone signed in can have the factory push to whatever the factory's GitLab token reaches, so give that token only the group the team works in.
- **Limits of way B.** A task that runs longer than about two hours can fail at the push, because its token is refreshed only when it starts. Signing out and opening the app again signs you straight back in, as with the other company apps.
