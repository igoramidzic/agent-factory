# Task 01: Python and .NET for tasks

Read [README.md](README.md) first.

**Why:** the agent's commands fail with `python3: command not found`. Tasks run inside the deployed image, which had only Node. The new `Dockerfile` adds Python 3, the .NET 8 and .NET 10 SDKs and a C compiler. Nothing changes in Terraform.

**Values used:** `<GITLAB_FOLDER>`, `<UPSTREAM_FOLDER>`, `<GITLAB_REPO_URL>`, `<PRODUCT_NAME>`, `<APP_ADDRESS>`.

## 1. Deploy the newest code

Do [update-the-code.md](update-the-code.md), all its steps. The build takes longer than before and the image is bigger: that is expected.

If the build fails, find the error here:

| The log shows                                                   | What to do                                               |
| --------------------------------------------------------------- | -------------------------------------------------------- |
| An error in the step that has `dotnet-install.sh`               | Go to step 2                                             |
| `Unable to locate package`, or `apt-get` fails                  | STOP                                                     |
| `No .NET SDK`, or `command not found` near the end of the build | STOP                                                     |
| A security or image scan fails                                  | STOP. Report each finding: package, version and severity |

If the build is green, go to step 3.

## 2. Only if .NET could not be downloaded

The build cannot reach Microsoft. Deploy without .NET for now, so that Python arrives. In `Dockerfile`, find this line:

```dockerfile
ARG DOTNET_CHANNELS="8.0 10.0"
```

Change it to:

```dockerfile
ARG DOTNET_CHANNELS=""
```

```sh
git diff
git add Dockerfile
git commit -m "build: no .NET in the image until there is a mirror"
git remote get-url origin
git push origin igor-dev
```

Expected: one changed line, and `<GITLAB_REPO_URL>`. Then do step 7 of [update-the-code.md](update-the-code.md) again.

Ask Igor whether the company has a mirror of `https://builds.dotnet.microsoft.com/dotnet`, or a copy of the image `mcr.microsoft.com/dotnet/sdk` in its registry. Put the answer in the report, without the address.

## 3. Check it from inside a task

Ask Igor to start a task in the app, on any repository, with this text, and to paste the answer here:

```text
Change no files. Run each of these commands and show me its exact output:
python3 --version
python --version
dotnet --list-sdks
gcc --version
python3 -m venv /tmp/check && /tmp/check/bin/pip install six
curl -sS -m 20 -o /dev/null -w "%{http_code}\n" https://api.nuget.org/v3/index.json
```

Expected:

- Python 3 twice, and a version of `gcc`.
- .NET `8.0` and `10.0`. After step 2: `dotnet: command not found`.
- `Successfully installed six`, and `200`. If one of these two fails, the tools work but tasks cannot download packages. Do not fix it: put the exact error in the report.

If Python or `gcc` is missing, the task ran on an old image. Ask Igor whether `start_runner_pipeline` was green, report it, and STOP.

## 4. Check it with real work

Ask Igor to start a small task on a repository where `python3` failed before, and one on a .NET repository if there is one. Ask for the result, and for any `command not found` in the activity.

## If it has to be undone

Do not use `git revert`: a later update would then lose files without saying so. STOP and tell Igor, who has it undone upstream.

## Report

1. The report of [update-the-code.md](update-the-code.md).
2. Whether step 2 was needed, and the error that led to it.
3. The output from step 3.
4. The results of step 4, with every `command not found`.
5. From Igor: which .NET versions the .NET repositories use (`TargetFramework` in their `.csproj` files), and whether their tests need PostgreSQL, SQL Server or no database.

Then stop.
