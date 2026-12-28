# Codebase index

The codebase index knows what is in all repositories of the groups you name, and how they are linked. The agent of a chat looks things up in it before it knows which repository to open. A job brings it up to date, usually once a night.

It is two parts that share a schema in PostgreSQL: the job in [`apps/codebase-index`](../apps/codebase-index), which writes it, and the tools of the chats, which read it. Without the job, chats work as before and have no such tools.

## What a chat can find out

| Question                                              | The agent uses          | What it gets                                                                                                                        |
| ----------------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Where is this done? Which repositories deal with it?  | `search_codebase_index` | The repositories that fit best, with the files, types and functions in them                                                         |
| What is this repository?                              | `describe_repository`   | Its purpose, owners, languages and frameworks, what it provides, which repositories it uses and which use it                        |
| What is affected if I change this repository?         | `find_dependents`       | The repositories that use what it provides, and those that get a change of its packages and images through others, up to four steps |
| Who uses this endpoint, topic, package, table, image? | `find_references`       | Who provides and who uses exactly this name, the versions in use, and where it is declared or mentioned                             |

The answers are leads. The agent is told to open the files that matter at the lines it was given, and only files that it read itself become sources of an answer.

## How repositories are linked

Two repositories are linked when one provides a name and the other one uses it. The job finds these names in the code, each with the file and the line.

| Name              | Provided by the repository that                                                                               | Used by one that                                                     |
| ----------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Package           | publishes it: Maven, Gradle, sbt, npm, NuGet, PyPI, Go, Cargo, RubyGems, Composer                             | depends on it, with the version                                      |
| Endpoint          | answers it: Spring, JAX-RS, Micronaut, ASP.NET, Express, NestJS, FastAPI, Go and the like, or an OpenAPI file | calls the path, or the path behind a gateway                         |
| Service           | is called like it, or deploys it: Kubernetes, Helm, the name of the application                               | has its host in an address or a setting                              |
| Topic, queue      | sends to it or creates it: Kafka, JMS, RabbitMQ, SQS, Service Bus                                             | listens on it                                                        |
| Table             | creates it: SQL, Liquibase, migrations                                                                        | reads or writes it in SQL, or maps it                                |
| Image             | is called like it                                                                                             | builds on it or deploys it                                           |
| Shared repository | is it                                                                                                         | uses its pipeline, a module, hooks or settings, or names its address |

Different spellings of a name meet: `limits-prod.example.com` and `http://limits:8080` are the service `limits`, and `/limits/{id}` is what `/limits/42` calls.

## Choose what it reads

The job has settings of its own. It also reads `DATABASE_URL` or the `AF_DB_*` settings, like [the chats’ service](cloud-run.md#environment).

| Setting                          | Default           | Effect                                                                                                                                                                     |
| -------------------------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AF_CODEBASE_INDEX_GITLAB`       | Empty, so nothing | Comma-separated GitLab groups, each with all its subgroups and projects, also later ones, and single projects. `!acme/legacy` leaves out a project or a subgroup           |
| `AF_CODEBASE_INDEX_GITLAB_TOKEN` | None              | An access token with the scopes `read_api` and `read_repository`, of an account with the **Reporter** role there. It never needs to write                                  |
| `AF_SCM_GITLAB_URL`              | gitlab.com        | The address of your GitLab                                                                                                                                                 |
| `AF_CODEBASE_INDEX_GITHUB`       | Empty, so nothing | The same for GitHub owners and `owner/repository`, as the account that is signed in to the `gh` command. The job’s image does not have it                                  |
| `AF_CODEBASE_INDEX_MODEL`        | None              | A fast model, such as `vertex:<model>`, that sums up each repository in two or three sentences. [Access to it](pi-sdk.md#configure-the-service) is set up as for the chats |
| `AF_CODEBASE_INDEX_MAX`          | `4`               | Repositories that are read at the same time                                                                                                                                |
| `AF_CODEBASE_INDEX_READERS`      | None              | Comma-separated database users that may read the index and choose its repositories. Name [the one of the chats](#database) when the job signs in as another                |
| `AF_CODEBASE_INDEX_DB_SCHEMA`    | `codebase_index`  | The [database schema](#database) with its tables. Set the same one on the chats’ service                                                                                   |

On the chats’ service there are three more. `AF_CODEBASE_INDEX` is on by default, and `false` takes the tools away. `AF_CODEBASE_INDEX_WRITER` names [the job’s database user](#database), when that is another one. `AF_CODEBASE_INDEX_JOB` lets [the admin app](admin.md#start-a-run-of-the-codebase-index) start the job.

You can also [choose the groups and repositories in the admin app](admin.md#choose-the-repositories). What is saved there takes the place of `AF_CODEBASE_INDEX_GITLAB` and `AF_CODEBASE_INDEX_GITHUB` from the next run on. In both places the closest rule counts: `acme,!acme/old,acme/old/api` covers that last project.

**Summaries are optional.** They help when somebody asks in other words than the code uses. The model gets the start of the readme, and the names of the most important types, packages and services. With a small model that is about 2,000 tokens per repository, and again only when what the repository says about itself changes.

## Set up the nightly job

The job runs once and ends. A scheduler starts it. It exits with 1 when it was stopped, when something in its settings could not be listed, when it tried many repositories and could read none, or when the model for summaries did not answer. So watch for failed executions. A few repositories that cannot be read are no failure.

Build [its image](../apps/codebase-index/Dockerfile) from the root of the repository. It has Node.js and Git.

```bash
docker build -f apps/codebase-index/Dockerfile -t codebase-index .
```

| Setting        | Value on Cloud Run                                                                                                                                                           |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kind           | A job with one task                                                                                                                                                          |
| CPU and memory | Start with two CPUs and 4 GiB, and measure. What it fetches is in there too, because the disk of Cloud Run is memory                                                         |
| Task timeout   | `7200s`. The default of ten minutes is too short for the first run. One that is cut off has kept what it read, and the next one goes on from there                           |
| Retries        | `1`                                                                                                                                                                          |
| Outbound       | The database, GitLab, and the model for summaries. `HTTPS_PROXY` and `NO_PROXY` apply, also to Git. [Root certificates](../deploy/cloud-run/certs/README.md) go in the image |
| Secrets        | `AF_CODEBASE_INDEX_GITLAB_TOKEN`, `DATABASE_URL` unless it signs in with IAM, and the model’s key unless it is on Vertex AI                                                  |

### With Terraform

[This module](../deploy/terraform/codebase-index/main.tf) makes the job, the schedule and the right to start it. Copy its directory into the configuration that owns the deployment. It needs version 6 of the Google provider.

```hcl
module "codebase_index" {
  source                    = "./modules/codebase-index"
  project_id                = var.project_id
  region                    = var.region
  image                     = var.codebase_index_image
  service_account           = var.codebase_index_service_account
  scheduler_service_account = var.scheduler_service_account
  cloud_sql_instances       = [var.database_connection_name]
  schedule                  = "0 2 * * *"
  time_zone                 = "America/New_York"

  environment = {
    AF_DB_AUTH                = "gcp-iam"
    AF_DB_HOST                = "/cloudsql/${var.database_connection_name}"
    AF_DB_NAME                = var.database_name
    AF_DB_USER                = trimsuffix(var.codebase_index_service_account, ".gserviceaccount.com")
    AF_SCM_GITLAB_URL         = var.gitlab_url
    AF_CODEBASE_INDEX_GITLAB  = "acme"
    AF_CODEBASE_INDEX_READERS = var.chats_database_user
  }
  secrets = {
    AF_CODEBASE_INDEX_GITLAB_TOKEN = "codebase-index-gitlab-token"
  }
}
```

### With gcloud

Create the job. A value with a comma in it needs [another separator](https://docs.cloud.google.com/sdk/gcloud/reference/topic/escaping).

```bash
gcloud run jobs deploy codebase-index --region=<region> --image=<image> \
  --service-account=<job account> --cpu=2 --memory=4Gi --task-timeout=7200s --max-retries=1 \
  --set-cloudsql-instances=<connection name> \
  --set-secrets=AF_CODEBASE_INDEX_GITLAB_TOKEN=<secret>:latest \
  --set-env-vars=AF_DB_AUTH=gcp-iam,AF_DB_HOST=/cloudsql/<connection name>,AF_DB_NAME=<database>,AF_DB_USER=<job account without .gserviceaccount.com>,AF_SCM_GITLAB_URL=https://gitlab.example.com,AF_CODEBASE_INDEX_GITLAB=acme,AF_CODEBASE_INDEX_READERS=<database user of the chats>
```

Run it once by hand and read its log.

```bash
gcloud run jobs execute codebase-index --region=<region> --wait
```

Then let [Cloud Scheduler](https://docs.cloud.google.com/run/docs/execute/jobs-on-schedule) start it every night. Its account needs the role Cloud Run Invoker on this job and nothing else.

```bash
gcloud run jobs add-iam-policy-binding codebase-index --region=<region> \
  --member=serviceAccount:<scheduler account> --role=roles/run.invoker
```

```bash
gcloud scheduler jobs create http codebase-index --location=<region> \
  --schedule="0 2 * * *" --time-zone=America/New_York --http-method=POST \
  --uri="https://run.googleapis.com/v2/projects/<project>/locations/<region>/jobs/codebase-index:run" \
  --oauth-service-account-email=<scheduler account>
```

To bring the index up to date at another time, execute the job, or let [the admin app](admin.md#start-a-run-of-the-codebase-index) do it. Two at once do no harm: they share the work.

### Start from scratch

**Reset the index** in [the admin app](admin.md#reset-the-index) does this, and says what it means. By hand, give one execution the current time. What was read before then is deleted and read again:

```bash
gcloud run jobs execute codebase-index --region=<region> \
  --update-env-vars=AF_CODEBASE_INDEX_RESET_BEFORE=$(date -u +%Y-%m-%dT%H:%M:%SZ)
```

It is a time and not a switch, so that Cloud Run can try the execution again without losing what the first try has read.

### Database

It uses PostgreSQL 15 or newer without extensions, and can share the chats’ database. Its tables and [migrations](../packages/codebase-index/migrations) are in a schema of their own, `codebase_index`. The job applies the migrations at each start, so deploy it together with the chats’ service. It holds up to `AF_CODEBASE_INDEX_MAX` + 2 connections while it runs, and each process of the chats’ service holds up to four for reading.

Plan for about 1.5 MB per repository. The index of 190 public repositories with 154,000 files takes 300 MB.

**When both use the same database user,** there is nothing to grant. When the job has a user of its own, two settings let the two work together, without SQL by hand:

- **On the chats’ service,** set `AF_CODEBASE_INDEX_WRITER` to the job’s user. At its start the service makes the schema and lets that user create tables in it, and nowhere else. For this the chats’ user must own the database or have `CREATE` on it. Start the service with this setting before the job runs for the first time. If it fails, the service starts all the same and its log says why.
- **On the job,** set `AF_CODEBASE_INDEX_READERS` to the chats’ user. The job owns the tables, so at each start it lets that user read them and save [which repositories are chosen](admin.md#choose-the-repositories), and nothing more.

Both users have to exist. Taking a name out of a setting does not take the right away. If the chats’ user may not make a schema, somebody who may can give the job that right instead:

```sql
GRANT CREATE ON DATABASE "<database>" TO "<job’s user>";
```

Chats offer the index within a minute after the first repository was read. If they may not read it, the log of the chats’ service says so.

## Run it on your machine

With the database of [`pnpm dev`](local.md) running:

```bash
AF_CODEBASE_INDEX_GITHUB=your-login pnpm codebase-index
```

It reads the same `.env`, so you can keep its settings there. The next message in a chat can use it. For a nightly run, add a line like this with `crontab -e`. The machine has to be awake then, and `PATH` has to name the folders of `node`, `pnpm`, `git` and `gh`.

```text
PATH=/opt/homebrew/bin:/usr/bin:/bin
0 2 * * * cd /path/to/agent-factory && pnpm codebase-index >> /tmp/codebase-index.log 2>&1
```

## Who sees what

The job reads everything that its token can read. A chat gets only what its owner may read, checked anew in every turn:

- **With a GitLab account of their own,** from the plugin or GitLab sign-in, the service asks GitLab with the person’s own token which of the indexed projects they can read.
- **With a shared token,** a person sees the repositories of their catalog.
- **On your machine,** you see what your `gh` account was indexed with.

Everything else is left out of the answers and of every count, as if it was not in the index. When the check fails, the agent gets an error and no answer. The check also covers `AF_SCM_GITLAB_GROUPS`.

Repositories, names and summaries that the agent looks up go to the chat’s model. Side chats, reviews and turns that only publish do not use the index.

## How it works

1. **It lists the groups.** GitLab names each project with the newest commit of its default branch, 50 projects per request. When it is away for a moment, it is asked twice more. Archived projects are left out, also when the settings name them, and those that are gone from the list are removed.
2. **It fetches what changed.** Only that one commit, without its history and without files over 200 KB. In a night without changes, nothing is fetched.
3. **It reads the files as text.** Nothing of a repository is built, installed or run. Patterns find the types and functions of about 20 languages, and the shared names. In samples of seven languages they found 98 to 100% of the types that a real parser finds, in a tenth of its time and without native modules.
4. **It keeps names, words and places,** the start of the readme and the summary, and throws the files away. No source text is stored. Lines that may hold a credential add no words.
5. **PostgreSQL answers the questions.** Its full-text search finds words, also in other forms and in the parts of names such as `PaymentLimits`. Links are looked up when somebody asks, so reading one repository never changes another.

### Why no graph database and no embeddings

- **Search does most of the work.** In [LocAgent](https://arxiv.org/abs/2503.09089), a research agent without embeddings, finding the right function fell from 71.5 to 53.3% without keyword search, and to 66.1% without following links.
- **One step along the links is what pays off.** In [RepoGraph](https://arxiv.org/html/2410.14684v1) one step helped, and two did worse than none. PostgreSQL takes that step in milliseconds. Only dependents are followed further, along packages, images and shared repositories, which are stated in build files.
- **Embeddings cost more than they gave.** [Sourcegraph](https://sourcegraph.com/blog/how-cody-understands-your-codebase) dropped them for ranked keyword search. They sent code to a third party and were hard to keep current across many repositories.
- **Permissions are asked, not copied.** [GitLab’s own index](https://docs.gitlab.com/orbit/security/) checks each result for the person who asks, and so does this one. A copy of the permissions would lag behind.

[GitLab Orbit](https://docs.gitlab.com/orbit/how-it-works/) is the closest product. It needs GitLab Premium or Ultimate and, when you run GitLab yourself, ClickHouse and NATS. Its pages do not describe links between repositories.

## See how it is doing

Each run ends with a line in its log that says how many repositories it read. The same is in the database, for the operator to read with SQL.

The last runs. One without an end that has been silent for minutes was killed:

```sql
SELECT started_at, seen_at, finished_at, listed, read, failed, removed, summarized, waiting, problem
FROM codebase_index.runs
ORDER BY id DESC
LIMIT 14;
```

Repositories that could not be read, and why. Each is tried three times, and in the next night again after all the others:

```sql
SELECT slug, attempts, attempted_at, failure
FROM codebase_index.repositories
WHERE failure IS NOT NULL
ORDER BY attempted_at DESC;
```

With summaries on, [Braintrust](braintrust.md) can record what the model did for each of them. The job reads the same settings as the chats.

## Limits

- **It is as old as the last run,** and says so in each answer. It covers default branches only.
- **It sees names that stand in the code.** An address that is put together at run time, or kept in a system outside the repositories, is missing. So “nothing uses it” is a hint and no proof, and the agent says it like that.
- **Names can meet by accident,** such as two tables called `users`. Names that more than five repositories provide tie nobody together.
- Of a repository with more than 10,000 files, the most telling ones are kept: code first, tests and pictures last. Files over 200 KB, generated files and binary files are known by their name only. So is a file that the job cannot make sense of, and its log says which.

[Codebase Analyst](cloud-run.md#codebase-analyst) is another thing: a service of your company that chats can ask, if you have one. Both can be on. The agent then starts with this index.
