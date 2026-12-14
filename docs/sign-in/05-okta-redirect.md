# Task 05 (way A): the address Okta sends people back to

Read [README.md](README.md) and `docs/cloud-run/README.md` first. Their rules apply to this task.

## Goal

An Okta application lets people back into an app only at the addresses listed as its **sign-in redirect URIs**. You work out the factory's address. Igor has it added to an Okta application, because only the people who manage Okta can. You change no file and commit nothing.

Task 02 must be done first, after Claude's Okta change: the running service must have the new code.

## Steps

### 1. The address people open

Ask Igor for `<APP_ADDRESS>`: the address he opens the factory at in his browser, copied from the address bar while the app is open on its main page.

### 2. The path the app runs under

```sh
curl -sS -m 20 <APP_ADDRESS> | grep -o '<base href="[^"]*"'
```

Expected: one line such as `<base href="/some/path/"`. The part in quotes is `<BASE_PATH>`. It starts and ends with `/`.

- No output, or an error: STOP. Report exactly what `curl` printed.

### 3. The redirect address

`<REDIRECT_URI>` is the start of `<APP_ADDRESS>` up to the host name (for example `https://host.example`), with `<BASE_PATH>` after it. Example: `<APP_ADDRESS>` `https://host.example/odi/factory/tasks` and `<BASE_PATH>` `/odi/factory/` give `https://host.example/odi/factory/`.

Check that the new code is running:

```sh
curl -sS -m 20 <REDIRECT_URI>v1/auth/oidc
```

Expected: `{"error":{"code":"signin_disabled",...}}`. That means the code is there and Okta sign-in is not on yet.

- A page that is not JSON, or any other answer: STOP and report it. Task 02 may not have deployed the new code.

### 4. Which Okta application

In `<OTHER_APP_1_FOLDER>` and `<OTHER_APP_2_FOLDER>`, task 01 found the Okta settings of the other apps (`OKTA_ISSUER_URL`, `OKTA_CLIENT_ID`). In `<RESOURCES_FOLDER>`, find where their values come from:

```sh
cd <RESOURCES_FOLDER>
git checkout main && git pull --ff-only
grep -rn "OKTA_CLIENT_ID\|OKTA_ISSUER_URL" terraform | head -20
grep -rn -i "okta" terraform/variables.tf | head -20
```

Report, for each: the Terraform file and line, and the expression on the right of `=` (for example `var.okta_client_id`). Do not copy a client ID value into your report if it is written out; say only which file has it.

### 5. Igor has the address added

Give Igor `<REDIRECT_URI>` and this text, word for word. Then wait until he says it is done.

> **Okta needs the factory's address.** Ask whoever manages the company's Okta applications for one of these:
>
> 1. **Add a sign-in redirect URI to the Okta application the other apps use** (the one whose client ID is in the Terraform as found in step 4): `<REDIRECT_URI>`, exactly, with the slash at the end. The factory then uses the same issuer and client ID as those apps.
> 2. **Or a new Okta application** for the factory: type "Single-Page Application", grant type "Authorization Code" with PKCE (no client secret), sign-in redirect URI `<REDIRECT_URI>`, assigned to the people who should use it, on the same authorization server as the other apps. They give you its client ID.
>
> Either way, the factory needs the scopes `openid profile email`. If only some people should get in, ask which Okta group they are in (it needs the `groups` claim in the ID token).

## Report

Tell Igor:

1. `<BASE_PATH>` and `<REDIRECT_URI>`.
2. The step 3 output.
3. The step 4 findings: where the issuer and client ID come from in the Terraform.
4. Igor's answer: option 1 or 2, and, for option 2, that he has the new client ID (labelled `<OKTA_CLIENT_ID>`, for task 07). For option 1, `<OKTA_CLIENT_ID>` is the expression from step 4. The same goes for the issuer, `<OKTA_ISSUER>`.
5. The Okta group, if Igor named one (`<OKTA_GROUP>`).

Then stop.
