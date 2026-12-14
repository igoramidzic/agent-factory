# Task 01: how the other company apps sign in with Okta

Read [README.md](README.md) and `docs/cloud-run/README.md` first. Their rules apply to this task.

## Goal

Find out exactly how the two other company apps sign people in with Okta, so the same can be built into the factory. You only read. You change no file, run no build, and commit nothing, in any folder.

The factory works like this today, so you know what the answers are for: a React single-page web app, served by a Node.js API (Fastify) from the same address under a path. The API hands the browser a token of its own after sign-in. Neither has Okta yet.

## Steps

### 1. Check the two folders

```sh
cd <OTHER_APP_1_FOLDER> && pwd && git log --oneline -1
cd <OTHER_APP_2_FOLDER> && pwd && git log --oneline -1
```

If either folder does not exist: STOP and ask Igor for the right path.

### 2. Find the Okta code

Run this in each of the two folders:

```sh
grep -rIl -i "okta" --exclude-dir=node_modules --exclude-dir=dist --exclude-dir=build --exclude-dir=.git . | head -50
```

Read every file it lists that is source code or configuration (skip lock files and pictures). For each project, answer the questions in step 3. Write down the file and line where you found each answer.

### 3. Questions to answer, for each project

**The browser side**

1. Which library does the web app use for Okta? Give the package name and the version from `package.json` (for example `@okta/okta-auth-js`, `@okta/okta-react`, `oidc-client-ts`, or none).
2. What starts the sign-in? Confirm that the app goes to Okta by itself, with no button. Name the file and the function that does it.
3. Which flow: authorization code with PKCE, or implicit? Look for `pkce`, `responseType`, `response_type`.
4. The **issuer** address: the Okta address the app sends people to. Give it as the code or configuration has it, for example `https://<company>.okta.com/oauth2/default`. Say whether it is written in a file or read from an environment variable, and that variable's name.
5. The **client ID**: is it in a file or an environment variable? Give the variable name. Do not copy the value into your report; say only where it is.
6. The **redirect URI**: the address Okta sends people back to. Give it as the code or configuration has it, for each environment you can see (dev, test, prod).
7. The **scopes** asked for, for example `openid profile email groups`.
8. Where the web app keeps the token after sign-in (memory, `localStorage`, `sessionStorage`, a cookie).
9. Which token the web app sends to its own server: the ID token or the access token, and in which header.

**The server side**

10. Does the app's server check the Okta token? If yes: which library (for example `@okta/jwt-verifier`, `jose`, `jsonwebtoken`), which file, and which claims it checks (`iss`, `aud`, `cid`, `exp`, `groups`...). Give the `aud` (audience) value it expects.
11. Does the server decide who may use the app from a claim, for example an Okta group? Which claim, and which group names?
12. Which claim does the app use as the person's identity: `sub`, `email`, `preferred_username`, or another?

**Deployment**

13. In `<RESOURCES_FOLDER>` (the Terraform), find the Cloud Run service of each app (`grep -rn -i "okta" <RESOURCES_FOLDER>/terraform | head -40`). Which Okta settings does it pass as environment variables, with their names? Is any of them a secret (Secret Manager)? Do not copy secret values.
14. Is there anything that says how a new app gets an Okta application or a new redirect URI: a README, a wiki link, a ServiceNow form name, a team name? Copy that text or link.

### 4. Two questions for Igor

Ask Igor these and put his answers in the report. Do not look for the answers yourself.

1. When you open the company GitLab in a browser while signed out, does it send you to Okta by itself, or does GitLab show its own sign-in page first?
2. Can you, or someone you know, create a **group access token** in the GitLab group that holds the repositories the factory works on (Group > Settings > Access tokens, which needs the Owner role)? Or does the company have GitLab **service accounts**? Either would let the factory have one GitLab token of its own.

## Report

Give Igor one section per project with the 14 answers, each with its file and line, or "not found". Then Igor's two answers. Then, in at most five lines, what the two projects do the same way and where they differ.

Do not include any client ID value or secret value. Then stop.
