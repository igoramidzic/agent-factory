# Task 03 (optional, way B): the GitLab application

Read [README.md](README.md) and `docs/cloud-run/README.md` first. Their rules apply to this task.

## Goal

Way B lets people sign in through GitLab's own sign-in instead of pasting a token. GitLab needs to know the factory as an **OAuth application**, and that application needs the exact address GitLab sends people back to. You work out that address. Igor registers the application by hand, because only a person can do that in GitLab. You change no file and commit nothing.

Task 02 must be done first: the running service must have the new code.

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

Check it:

```sh
curl -sS -m 20 -o /dev/null -w "%{http_code}\n" <REDIRECT_URI>
curl -sS -m 20 <REDIRECT_URI>v1/auth/gitlab/oauth
```

Expected: `200`, then `{"error":{"code":"signin_disabled",...}}`. That answer means the new code is running and GitLab sign-in is not on yet.

- A `404` page that is not JSON, or anything else: STOP and report it. Task 02 may not have deployed.

### 4. Igor registers the application

Give Igor `<REDIRECT_URI>` and these instructions, word for word. Then wait until he says he has done it.

> **Register the factory in GitLab.** Use the group if you are an Owner of the group that holds the repositories (Group > Settings > Applications), so the application does not depend on one person's account. Otherwise use your own (avatar > Edit profile > Applications).
>
> - **Name:** `<PRODUCT_NAME>`
> - **Redirect URI:** `<REDIRECT_URI>`, exactly, with the slash at the end
> - **Confidential:** off. This is what lets the factory work with no secret
> - **Scopes:** `api` only
>
> Save. GitLab shows an **Application ID** and a **Secret**. The factory needs only the Application ID. Do not copy the Secret anywhere. Tell the agent the Application ID; it is not a secret, but it is a company value and goes only into the Terraform.

If GitLab has no Applications page for Igor, or will not let him turn Confidential off: STOP. Report what he saw.

## Report

Tell Igor:

1. `<BASE_PATH>` and `<REDIRECT_URI>`.
2. The two outputs of step 3.
3. Whether the application was registered under the group or under Igor's account.
4. The Application ID, labelled `<APPLICATION_ID>`, for task 04.

Then stop.
