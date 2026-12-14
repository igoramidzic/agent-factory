# Deploying to Cloud Run through a company GitLab: tasks for an agent

These files are instructions for a coding agent working on the company laptop. The agent does one task file at a time, in order. Background on what is being deployed is in [../cloud-run.md](../cloud-run.md); you do not need to read it to do the tasks.

**Igor: start the agent with this message, changing only the task number each time:**

> Read `docs/cloud-run/README.md` completely. Then do `docs/cloud-run/01-bring-the-code-into-gitlab.md` and nothing else. Follow its steps exactly, in order. Stop at the end and give me the report it asks for.

For task 01, add one more line to that message, with the real address in place of the words in brackets:

> The GitLab project this code goes into is [the address of the company GitLab project]. That is `<GITLAB_REPO_URL>`.

## Rules for the agent

Read these before every task. They are more important than finishing the task.

1. **One task file per session.** Do the steps in the order written. Do not skip a step. Do not start the next task file.
2. **Do not guess.** A value written like `<THIS>` is a placeholder. Each task says where its real value comes from. If you cannot find the real value there, STOP and ask Igor. Never invent a URL, a host name, a project name, a token or a version.
3. **Do not improve things.** Change only the lines the task tells you to change. Do not reformat files, rename things, upgrade packages, or fix code you think is wrong. If you think something is wrong, say so in your report.
4. **Three folders, three rules.** All three are open in your workspace. You may read any file in any of them at any time.
   - The **GitHub folder** is the clone of the public GitHub repository. It is read-only for you: never edit, commit or push there.
   - The **GitLab folder** is the clone of the company GitLab repository named `agent-factory`. Your edits, commits and pushes for every task except 06 happen there.
   - The **resources folder** is the clone of the company `gcp-resources` repository (Terraform). You edit it only in task 06, only on the branch that task creates, and you never merge there.

   Before every `git` command, check which folder you are in with `pwd`. A commit in the wrong folder is the easiest mistake to make here.

   **The code goes to one place only: `<GITLAB_REPO_URL>`.** The GitHub folder has a remote of its own, named `origin`, that points at GitHub. Never push there, and never use it as the destination. The destination is not "whatever remote the folder you are in already has": it is the address Igor gave you. Before every `git push`, run `git remote get-url origin` and check that it prints `<GITLAB_REPO_URL>`.

5. **Company values stay in the company folders.** Registry addresses, proxy addresses, certificates, project paths, tokens and people's names are private. They may be written only in files inside the GitLab folder or the resources folder. Never put them in the GitHub folder, in a commit message, or in a web search.
6. **Secrets are never written in any file.** Passwords, tokens and database URLs go into GitLab CI/CD variables or the cloud secret store, and Igor does that by hand. When a task needs a secret, STOP and ask Igor to create it.
7. **When a command fails, stop.** Copy the full error into your report. Do not try a different command unless the task tells you what to try.
8. **End every task with the report the task asks for**, then stop.

## Values used in these tasks

| Name                        | Value                                                                                                                                                 |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<TLA>`                     | `odi00` (three letters and two digits; some places write only `odi` or `ODI`)                                                                         |
| `<APP>`                     | `agent-factory`                                                                                                                                       |
| `<GITHUB_FOLDER>`           | The folder of the GitHub clone on this laptop. Ask Igor for the path                                                                                  |
| `<GITLAB_FOLDER>`           | The folder of the GitLab clone on this laptop. Task 01 creates it                                                                                     |
| `<GITLAB_REPO_URL>`         | The address of the company GitLab project named `agent-factory`. Igor gives it in his first message. It is the ONLY place this code is ever pushed to |
| `<RESOURCES_FOLDER>`        | The folder of the `gcp-resources` clone on this laptop (Terraform). Ask Igor for the path                                                             |
| `<REFERENCE_FOLDER>`        | The folder of another project that already deploys to Cloud Run. Ask Igor for the path                                                                |
| Branch in the GitHub folder | `keybank`                                                                                                                                             |
| Branch in the GitLab folder | `main`                                                                                                                                                |

## The tasks

| File                                                                 | What it does                                                                                                                        | Needs from Igor first                                                           |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| [01-bring-the-code-into-gitlab.md](01-bring-the-code-into-gitlab.md) | Puts this code into the GitLab project, keeping its pipeline file                                                                   | The three folder and address values above                                       |
| [02-dockerfile-site-values.md](02-dockerfile-site-values.md)         | Fills in the base image and certificates in the `Dockerfile`                                                                        | Nothing new                                                                     |
| [03-catalog.md](03-catalog.md)                                       | Optional. Writes a fixed list of people and repositories. Skip it for the first deploy: people sign in and pick projects themselves | The people and the repositories                                                 |
| [04-collect-pipeline-facts.md](04-collect-pipeline-facts.md)         | Optional. Reads how the company pipeline deploys, and reports. Changes nothing                                                      | Nothing new                                                                     |
| [05-pipeline-and-service.md](05-pipeline-and-service.md)             | Sets the service name and kind in `.gitlab-ci.yml`                                                                                  | A clone of the shared pipeline project, and of a project that deploys a service |
| [06-cloud-resources.md](06-cloud-resources.md)                       | Adds the Cloud Run service to the Terraform repository, as a merge request                                                          | A model file to copy; who may sign in                                           |
| [07-first-deploy.md](07-first-deploy.md)                             | Pushes, watches the pipeline, checks the running service                                                                            | Task 06 merged and applied                                                      |
| [08-updating.md](08-updating.md)                                     | Brings in later changes from GitHub                                                                                                 | Nothing new                                                                     |
