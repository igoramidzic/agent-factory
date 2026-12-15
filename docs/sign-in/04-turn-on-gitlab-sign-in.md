# Task 04 (optional, way B): turn on GitLab sign-in

Read [README.md](README.md) and `docs/cloud-run/README.md` first. Their rules apply to this task, with one change: until step 4 you work in `<RESOURCES_FOLDER>` (the Terraform repository), not in `<GITLAB_FOLDER>`.

## Goal

The service gets one more setting, `AF_GITLAB_OAUTH_CLIENT_ID`, with the Application ID from task 03. After that, opening the factory sends people to GitLab and back, signed in, with no token to paste.

Igor's report from task 03 gives `<APPLICATION_ID>` and `<REDIRECT_URI>`. If you do not have them: STOP and ask Igor.

## Steps

### 1. Start a branch in the Terraform repository

```sh
cd <RESOURCES_FOLDER>
pwd
git status --short --branch
git checkout main
git pull --ff-only
git checkout -b feat/agent-factory-gitlab-sign-in
```

Expected from `git status`: no changed files. If any are listed: STOP.

### 2. Add the setting

```sh
grep -rln "AF_GITLAB_SIGNIN" terraform
grep -n "AF_GITLAB_SIGNIN\|AF_GITLAB_OAUTH_CLIENT_ID" terraform/*.tf
```

Expected: one file (normally `terraform/agent_factory.tf`), with one `AF_GITLAB_SIGNIN = "true"` line and no `AF_GITLAB_OAUTH_CLIENT_ID` line.

- If `AF_GITLAB_OAUTH_CLIENT_ID` is already there: STOP and tell Igor what it is set to.
- If there is no `AF_GITLAB_SIGNIN` line, or it is not `"true"`: STOP.

In that file, add one line directly under the `AF_GITLAB_SIGNIN` line, inside the same `env_vars` block:

```hcl
    AF_GITLAB_OAUTH_CLIENT_ID = "<APPLICATION_ID>"
```

Change nothing else. `terraform fmt` lines up the `=` signs in the block; that is expected.

### 3. Format, commit, push, merge request

```sh
terraform -chdir=terraform fmt -recursive
git diff
```

The diff must show the new line, and otherwise only spaces before `=` signs in the same block. If any other file changed: undo it with `git checkout -- <file>`. If `terraform` is not installed, skip `fmt` and say so.

```sh
git add terraform
git commit -m "feat(agent-factory): sign in through GitLab"
git push -u origin feat/agent-factory-gitlab-sign-in
```

Use the commit message style of `git log --oneline -10` if it differs. Open a merge request to `main` if you have a tool for it; otherwise give Igor the link `git push` printed. Do not merge it.

Tell Igor the merge request is ready, and wait until he says it is merged and applied.

### 4. Check that it is on

```sh
curl -sS -m 20 <REDIRECT_URI>v1/auth/gitlab/oauth
```

Expected: `{"url":"...","clientId":"<APPLICATION_ID>","scope":"api"}`. The `url` is the company GitLab.

- Still `signin_disabled`: the new setting has not reached the service. Ask Igor whether the apply finished and a new revision of the service started. STOP if it has and the answer is the same.

### 5. Igor tries it

Ask Igor to do these, in a private browser window, and to tell you what he saw at each:

1. Open `<APP_ADDRESS>`. It should go to GitLab (and from there, perhaps, Okta) with no click.
2. The first time, GitLab asks whether to authorize `<PRODUCT_NAME>`. Authorize.
3. He is back in the factory, signed in.
4. The repository list in **New task** shows his projects.
5. A small task runs and opens a merge request.

If something goes wrong, the table below says what it usually means. Report what Igor saw; do not change anything.

| What Igor sees                                                      | Usual cause                                                                                       |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| GitLab: "The redirect URI included is not valid"                    | The application's Redirect URI is not exactly `<REDIRECT_URI>` (check the slash at the end)       |
| GitLab: "Client authentication failed" or `invalid_client`          | The application is Confidential, or the Application ID in the Terraform is wrong                  |
| Back in the factory: "... is not on the list of people who can use" | His GitLab username is not in `AF_SIGNUP_ALLOW`                                                   |
| Back in the factory: "That sign-in was not started from this tab"   | The sign-in started in another tab or window. Close the others and open `<APP_ADDRESS>` again     |
| Back in the factory: "could not reach" the GitLab address           | The service cannot reach GitLab's `/oauth/token` through the proxy. Ask Igor for the service logs |
| Goes to GitLab and back again and again                             | Report it with the address bar contents at each step                                              |

## Report

Tell Igor:

1. The output of `git diff main` in `<RESOURCES_FOLDER>`, and the merge request link.
2. The step 4 output.
3. What Igor saw at each point of step 5.

Then stop.

## For Igor

- To get the token box back (for example if GitLab sign-in breaks), open `<APP_ADDRESS>#token`. Pasting a personal access token keeps working.
- To turn GitLab sign-in off, remove the `AF_GITLAB_OAUTH_CLIENT_ID` line from the Terraform.
- People who signed in by pasting a token keep using that token until they sign in again.
