# Which repositories depend on each other

A proposal of December 30, 2026. Nothing of it is built, except a script that measures whether it can work.

## The answer in short

- **Code alone cannot tell.** That was our first attempt, and [it was removed](codebase-index.md#it-does-not-know-who-depends-on-whom). Research tools made for this have the same limit.
- **Recorded calls can.** If a trace says that service A called service B, that is a fact. Wrong connections nearly disappear.
- **Some will always be missing,** such as a job that runs once a year. But we can measure how much of a service's traffic we cannot explain, and say so in every answer.
- **It depends on one thing that we do not know yet:** whether the company's services pass on the ID of a trace when they call each other. [A check](#check-before-building) finds out. If they do not, we stop.

## What others do

| Who                                                                                                                                                                                  | How they find connections                                    | What they learned                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Netflix](https://noise.getoto.net/2026/05/29/from-silos-to-service-topology-why-netflix-built-a-real-time-service-map/)                                                             | Network flows, metrics of calls, and traces, side by side    | “Incomplete or incorrect dependency information is worse than no information.” Sampled traces miss rare calls. They use the map for blast radius                           |
| [Netflix, network flows](https://noise.getoto.net/2025/04/08/how-netflix-accurately-attributes-ebpf-flow-logs/)                                                                      | Which address belonged to which service at that moment       | About 40% of the dependencies reported for their gateway were wrong, until every machine reported its own address                                                          |
| [Uber](https://www.uber.com/us/en/blog/automated-dependency-analysis/)                                                                                                               | A shared library reports each call, with caller and endpoint | Sampled traces took days to show enough, so they count every call instead                                                                                                  |
| [Monzo](https://monzo.com/blog/we-built-network-isolation-for-1-500-services), a bank                                                                                                | Reads the code, then compares it with real traffic           | Works for one language. Missed calls were added by hand. They watched a month of traffic for rare ones before they relied on it                                            |
| [Backstage](https://backstage.io/docs/features/software-catalog/well-known-relations), from Spotify                                                                                  | Each team writes down what it depends on, in a file          | It holds what teams declare. Nothing in it compares that with real traffic                                                                                                 |
| [Elastic](https://www.elastic.co/docs/solutions/observability/apm/service-map) and [Google Cloud](https://docs.cloud.google.com/stackdriver/docs/observability/application-topology) | Draw a map from traces                                       | A service that is not instrumented, or gets no trace ID from its caller, has no connection on the map                                                                      |
| [A comparison of nine tools](https://arxiv.org/abs/2412.08352) that read code                                                                                                        | Reading the code of 17 small Java systems                    | The best tool found 83% of the connections, and 8% of what it reported was wrong. Each system was known to belong together. Thousands of unrelated repositories are harder |

## What each source can tell

| Source                                     | Says who called?                                                                                                                                                                                                                            | Use it for                                                         |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Kibana, with Elastic APM                   | **Yes,** with the endpoint. [Calls that were not sampled](https://www.elastic.co/docs/solutions/observability/apm/transaction-sampling) are missing                                                                                         | The best source, if the services report to it                      |
| Google Cloud Trace                         | **Yes,** for instrumented services. What Cloud Run records by itself is [at most one request in ten seconds](https://docs.cloud.google.com/run/docs/trace) per instance                                                                     | The same                                                           |
| Cloud Run request logs                     | Not by name. Two entries with the same trace ID belong together, if the caller passed it on                                                                                                                                                 | How much of the traffic we can explain                             |
| Settings of deployed services              | They name the address of another service. That can also be a website that may call this one, so it is a hint                                                                                                                                | Finding calls that the traces miss                                 |
| Who may call a service (Cloud Run Invoker) | It lists who **may**, not who does. Useful where [each service has its own account](https://docs.cloud.google.com/run/docs/authenticating/service-to-service)                                                                               | The upper limit, if the service checks it: nobody else can call it |
| Plain logs in Kibana                       | Only if all applications log the caller in the same way                                                                                                                                                                                     | Nothing, unless they do                                            |
| VPC Flow Logs                              | They [sample packets](https://docs.cloud.google.com/vpc/docs/flow-logs), and [name a Cloud Run service](https://docs.cloud.google.com/vpc/docs/about-flow-logs-records) only with Direct VPC egress. Behind a proxy, all callers look alike | Not this                                                           |
| ServiceNow                                 | Its map is as good as its upkeep. A shared ticket does not prove a dependency                                                                                                                                                               | Testing: did past incidents hit the services that we would name?   |
| A list kept by hand                        | It says what somebody believed on that day                                                                                                                                                                                                  | What no log sees: mainframe, files, other companies                |
| Code                                       | Exact for a package, image or pipeline template that one repository publishes. Wrong for paths, tables and topics                                                                                                                           | What is built in                                                   |

## The proposal

1. **Show only calls that were seen.** The nightly job reads them from Elastic APM or Cloud Trace: caller, called service, endpoint, how often, first and last time. Production counts, because test environments miss real callers.
2. **Match a service to its repository by its deployment,** meaning the pipeline that deployed it. Never by a similar name. A service without a match is shown as such.
3. **Always say what is unknown.** For example: “Called by `web` and `billing` in the last 90 days. 3% of the requests came from callers that we cannot name.” Never “nobody else uses it”. Requests that people make themselves have to be told apart from these first.
4. **Work out the blast radius from the endpoint.** A change of `/limits` concerns those who call `/limits`, not everyone who calls the service. Their own callers are listed apart, as possibly affected.
5. **Keep hints apart.** What is only in settings or permissions is shown as “may call”. What people add by hand has a name and a date, and is entered in the admin app, so no repository has to change.
6. **Add what is built in,** as a separate list: packages, images and templates that exactly one repository publishes.

This does not find dependencies through a shared database, files, or messages without a trace ID. Yearly jobs are missing until they have run once. The answers have to say that too.

## Check before building

**1. Look, ten minutes.** In Kibana, open **Observability → Applications → Service map**. In the Google Cloud console, open **Trace Explorer** for a project with several services. Are the company's services there, with lines between them? The map needs a paid Elastic subscription. If it is missing, see whether **Services** lists them.

**2. Measure.** This script reads the list of Cloud Run services and their request logs, and changes nothing. It needs Node.js 22, `gcloud`, and the roles Cloud Run Viewer and Logs Viewer. It prints only counts.

```bash
node scripts/check-connections.mjs --project <project> --project <another> --minutes 60 --out <file outside the repository>
```

The file lists the connections by name. The script reads the values of settings but never prints them, except the host of an address that no listed service has. It takes a request for a call only if one single service can have made it, so the real share is somewhat higher. Hosts of a shared load balancer, and services outside Cloud Run, count as addresses that no listed service has.

**3. Compare.** Choose ten services and ask their teams who calls them, before they see our list. Take some with many callers, and some with night jobs.

| Result                                                                                         | Then                                                                                          |
| ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Kibana or Trace shows most services with connections                                           | Build it on that source                                                                       |
| They show few, but the script sees at least 80% of the connections in the settings in requests | The services pass the trace on, but nobody collects it. Collect it, then build                |
| Neither                                                                                        | **Stop.** First the company's shared libraries or gateway would have to record who is calling |
| Of the ten services, more than 1 in 20 connections is wrong, or more than 1 in 10 is missing   | **Stop,** or fix the cause and compare again                                                  |

The limits are a proposal. Set them before you see the results.
