# Task 07 (way A): turn on Okta sign-in

Read [README.md](README.md) and `docs/cloud-run/README.md` first. Their rules apply to this task, with one change: until step 5 you work in `<RESOURCES_FOLDER>` (the Terraform repository), not in `<GITLAB_FOLDER>`.

## Goal

The service gets Okta's issuer and client ID and the factory's own GitLab token, and stops asking people for GitLab tokens. After that, opening the factory goes to Okta and back, and tasks run with the factory's token.

You need from Igor's reports of tasks 05 and 06: `<REDIRECT_URI>`, `<OKTA_ISSUER>`, `<OKTA_CLIENT_ID>`, `<GITLAB_TOKEN_SECRET>`, and `<OKTA_GROUP>` if there is one. If any is missing (other than the group): STOP and ask Igor. Also ask him who may sign in: everyone Okta signs in, the Okta group, or a list of email addresses (`<EMAILS>`).

## Steps

### 1. Start a branch in the Terraform repository

```sh
cd <RESOURCES_FOLDER>
pwd
git status --short --branch
git checkout main
git pull --ff-only
git checkout -b feat/agent-factory-okta
```

Expected from `git status`: no changed files. If any are listed: STOP.

### 2. Find the service's settings

```sh
grep -rln "AF_GITLAB_SIGNIN" terraform
grep -n "AF_GITLAB_SIGNIN\|AF_GITLAB_OAUTH_CLIENT_ID\|AF_SIGNUP\|AF_OIDC\|GITLAB_TOKEN\|env_vars" terraform/*.tf
```

Expected: one file (normally `terraform/agent_factory.tf`) with one `env_vars = {` block that has `AF_GITLAB_SIGNIN = "true"` and `AF_SIGNUP_ALLOW`. No `AF_OIDC` or `GITLAB_TOKEN` lines. If it differs: STOP and report the output.

### 3. Change the settings

In that file's `env_vars` block:

1. **Remove** the line `AF_GITLAB_SIGNIN = "true"`, and the line `AF_GITLAB_OAUTH_CLIENT_ID = ...` if there is one.
2. **Add** these two lines, in alphabetical order with the others:

   ```hcl
       AF_OIDC_CLIENT_ID = <OKTA_CLIENT_ID>
       AF_OIDC_ISSUER    = <OKTA_ISSUER>
   ```

   Write each value as task 05 reported it: an expression such as `var.okta_client_id` stays as it is, without quotes; a written-out value goes in double quotes.

3. **Who may sign in**, as Igor answered:
   - **Everyone Okta signs in:** replace the `AF_SIGNUP_ALLOW` line with `AF_SIGNUP = "open"`.
   - **The Okta group:** replace the `AF_SIGNUP_ALLOW` line with `AF_OIDC_ALLOWED_GROUPS = "<OKTA_GROUP>"`.
   - **A list of people:** change the `AF_SIGNUP_ALLOW` value to `"<EMAILS>"`, email addresses separated by commas, no spaces. It held GitLab usernames before; those no longer match anyone.

Then give the service the factory's GitLab token as the environment variable `GITLAB_TOKEN`, from `<GITLAB_TOKEN_SECRET>`, **in exactly the way task 06 found that the other service gets `<OTHER_GITLAB_SECRET>`**: the same kind of block, the same keys, the same version. If that service's account is given access to its secret with a role or module, do the same for this service's account (`module.agent_factory.service_account_email` or however this file names it), copying the other service's lines.

If anything about the secret does not fit that pattern: STOP and show Igor what you would write. Do not invent a way.

### 4. Format, commit, push, merge request

```sh
terraform -chdir=terraform fmt -recursive
git diff
```

The diff must show only the changes of step 3, and spaces before `=` signs in the same blocks. If any other file changed: undo it with `git checkout -- <file>`. If `terraform` is not installed, skip `fmt` and say so.

```sh
git add terraform
git commit -m "feat(agent-factory): sign in with Okta; the factory's own GitLab token"
git push -u origin feat/agent-factory-okta
```

Use the commit message style of `git log --oneline -10` if it differs. Open a merge request to `main` if you have a tool for it; otherwise give Igor the link `git push` printed. Do not merge it.

Tell Igor the merge request is ready, and wait until he says it is merged and applied.

### 5. Check that it is on

```sh
curl -sS -m 20 <REDIRECT_URI>v1/auth/oidc
```

Expected: `{"authorizationEndpoint":"...","clientId":"...","scope":"openid profile email"}` (with `groups` at the end if there is a group rule). The address starts with the Okta issuer.

- `signin_disabled`: the settings have not reached the service. Ask Igor whether the apply finished and a new revision started. STOP if it has.
- `idp_unreachable`: the service cannot reach Okta. Ask Igor for the service's logs around the request, and report the line with `sign-in provider`. Most likely the proxy: compare with how the other company API reaches Okta (`undici` and the proxy settings in its Terraform). STOP.

### 6. Igor tries it

Ask Igor to do these, in a private browser window, and to tell you what he saw at each:

1. Open `<APP_ADDRESS>`. It goes to Okta with no click, and comes back signed in (or straight back, if Okta already knows him).
2. The repository list in **New task** shows the projects the factory's token reaches.
3. A small task runs and opens a merge request that says "Requested by" and his name.

| What Igor sees                                                             | Usual cause                                                                                    |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Okta: "The 'redirect_uri' parameter must be a Login redirect URI"          | `<REDIRECT_URI>` is not on the Okta application, or not exactly (check the slash at the end)   |
| Back in the factory: "The ID token is meant for ..., not this application" | `AF_OIDC_CLIENT_ID` is not the client ID of the application that signed him in                 |
| Back in the factory: "The ID token is issued by ..., not ..."              | `AF_OIDC_ISSUER` differs from the issuer Okta writes in its tokens: use the one in the message |
| Back in the factory: "... is not on the list" or "not in a group"          | The sign-in rule of step 3                                                                     |
| Back in the factory: "did not say what your email address is"              | The Okta application does not give the `email` scope                                           |
| Back in the factory: "The sign-in provider refused the sign-in code: ..."  | Report the whole message. Often the application is not a single-page app with PKCE             |
| Repository list in New task: GitLab not reached, or no projects            | The token secret did not reach the service, or it reaches no projects                          |

## Report

Tell Igor:

1. The output of `git diff main` in `<RESOURCES_FOLDER>`, and the merge request link.
2. The step 5 output.
3. What Igor saw at each point of step 6.

Then stop.

## For Igor

- `<APP_ADDRESS>#token` still shows the token box, for an API token. GitLab personal access tokens are no longer accepted, since `AF_GITLAB_SIGNIN` is off.
- While the database lives inside the container (cloud-run task 09), everyone signs in again after each deploy anyway. With Okta that is automatic.
