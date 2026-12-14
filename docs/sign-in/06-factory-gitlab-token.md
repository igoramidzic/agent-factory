# Task 06 (way A): a GitLab token for the factory

Read [README.md](README.md) and `docs/cloud-run/README.md` first. Their rules apply to this task.

## Goal

With Okta sign-in, nobody gives the factory a GitLab token any more, so it needs one of its own. It uses that token to list projects, clone, push branches and open merge requests, for everyone. Making the token and putting it in the secret store is Igor's work. You find how another service already does this, so the factory can do the same. You change no file and commit nothing.

## Steps

### 1. How another service keeps its GitLab token

Task 01 found a company service that keeps a GitLab token in the secret store for its own merge requests. Its report names the environment variable; that name is `<OTHER_GITLAB_SECRET>`. If you do not have the report, ask Igor. In `<RESOURCES_FOLDER>`:

```sh
cd <RESOURCES_FOLDER>
git checkout main && git pull --ff-only
grep -rn "<OTHER_GITLAB_SECRET>" terraform | head -20
```

For each file it lists, read the whole block around the line. Report:

1. How the service's environment gets the secret: copy the lines exactly, for example a `secret_env_vars` block with `secret` and `version`. Copy only names and expressions, never a secret value (there should be none in Terraform).
2. Where the secret itself is declared, if it is in Terraform (a `google_secret_manager_secret` resource, or a data source), and its secret name.
3. Whether the service account is given access to the secret (`roles/secretmanager.secretAccessor`, or a module that does it), and how.
4. Any README or comment that says how a new secret is requested.

### 2. Igor decides which token

Give Igor this text, word for word, with your step 1 findings under it. Then wait for his answer.

> **The factory needs one GitLab token of its own.** It clones, pushes and opens merge requests for everyone with it, and merge requests say who asked. Pick one:
>
> 1. **A group access token** on the GitLab group that holds the repositories the team works on: Group > Settings > Access tokens (needs the Owner role). Role **Developer**, scope **api**, the longest expiry allowed. It can reach only that group.
> 2. **A service account's personal access token** (scope **api**), if the company has GitLab service accounts. Add the account to the group as Developer.
> 3. **For a first try only:** the existing `<OTHER_GITLAB_SECRET>`, if its owner agrees and it can reach the repositories you want. It may be a project access token that reaches one project only.
>
> Then put the token in the secret store the same way `<OTHER_GITLAB_SECRET>` is (see the findings below), under a name of its own, for example `<PRODUCT_NAME>_GITLAB_TOKEN` in upper case. Never paste the token into a chat or a file.
>
> Tell the agent: which option, the secret's name, and the GitLab group or projects the token reaches.

If Igor cannot get any of the three yet: report that and stop. Way A cannot be turned on without it.

## Report

Tell Igor:

1. The four step 1 findings, with files and lines.
2. Igor's choice, the secret's name (`<GITLAB_TOKEN_SECRET>`, for task 07) and what the token reaches.

Then stop.
