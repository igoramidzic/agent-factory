#!/usr/bin/env bash
# Looks at the runners of a dispatching service on Cloud Run: who starts them,
# what the dispatcher said, what each runner did. Reads only; changes nothing.
#
#   scripts/debug-runners.sh all              everything below, for one paste
#   scripts/debug-runners.sh config           instances, revisions and AF_ settings of the service and the job
#   scripts/debug-runners.sh revisions        the service's revisions, and which ones are still logging
#   scripts/debug-runners.sh who [MIN]        who started the job's executions (audit log)
#   scripts/debug-runners.sh executions       the job's last executions, with their result
#   scripts/debug-runners.sh dispatcher [MIN] what the service's dispatcher logged about runners
#   scripts/debug-runners.sh runner [NAME]    the whole log of one execution (default: the newest)
#   scripts/debug-runners.sh task ID [MIN]    every service log line that names a task
#   scripts/debug-runners.sh restarts [MIN]   when the service's container started or stopped
#
# MIN is how far back to look, in minutes (default 60). Needs gcloud, signed in,
# and node. Set these first; the values are the company's, so they are not here:
#
#   export AF_DEBUG_PROJECT=...   the Google Cloud project
#   export AF_DEBUG_REGION=...    its region, e.g. us-central1
#   export AF_DEBUG_SERVICE=...   the Cloud Run service (API and web app)
#   export AF_DEBUG_JOB=...       the Cloud Run job the runners are executions of

set -euo pipefail

case "${1:-all}" in
  all | config | revisions | who | executions | dispatcher | runner | task | restarts) ;;
  *)
    sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'
    exit 2
    ;;
esac

missing=()
for name in AF_DEBUG_PROJECT AF_DEBUG_REGION AF_DEBUG_SERVICE AF_DEBUG_JOB; do
  [[ -n "${!name:-}" ]] || missing+=("$name")
done
if ((${#missing[@]})); then
  echo "Set ${missing[*]} first (see the top of $0)." >&2
  exit 2
fi
if [[ ! "$AF_DEBUG_REGION" =~ ^[a-z]+-[a-z]+[0-9]+$ ]]; then
  echo "AF_DEBUG_REGION is \"$AF_DEBUG_REGION\": a region looks like us-central1, with nothing around it." >&2
  exit 2
fi

P=(--project="$AF_DEBUG_PROJECT")
R=(--region="$AF_DEBUG_REGION")

# Log entries (JSON on stdin) as one line each: time, then the message and its fields.
print_logs() {
  node -e '
    let text = "";
    process.stdin.on("data", (d) => (text += d)).on("end", () => {
      if (!text.trim()) return console.log("  (gcloud returned nothing: see its error above)");
      const entries = JSON.parse(text).reverse();
      if (!entries.length) return console.log("  (nothing)");
      for (const e of entries) {
        let line = e.textPayload;
        if (line === undefined && e.jsonPayload) {
          const { msg, level, time, pid, hostname, ...rest } = e.jsonPayload;
          const fields = Object.keys(rest).length ? " " + JSON.stringify(rest) : "";
          line = (msg ?? "") + fields;
        }
        if (line === undefined) line = JSON.stringify(e.protoPayload ?? e);
        // Which copy said it: each revision, and each instance of it, has its own embedded database.
        const revision = e.resource?.labels?.revision_name;
        const instance = e.labels?.instanceId;
        const who = revision ? ` [${revision}${instance ? " " + instance.slice(-6) : ""}]` : "";
        console.log(`  ${e.timestamp}${who}  ${String(line).trimEnd()}`);
      }
    });
  '
}

read_logs() { # FILTER MINUTES [LIMIT]
  gcloud logging read "$1" "${P[@]}" --freshness="${2}m" --limit="${3:-200}" --format=json | print_logs
}

# AF_ settings of a service or job (JSON on stdin); secrets show only that they are set.
print_env() {
  node -e '
    let text = "";
    process.stdin.on("data", (d) => (text += d)).on("end", () => {
      if (!text.trim()) return console.log("  (gcloud returned nothing: see its error above)");
      const doc = JSON.parse(text);
      // A service: spec.template.spec; a job: spec.template.spec.template.spec.
      const spec = doc.spec.template.spec.template?.spec ?? doc.spec.template.spec;
      const env = (spec.containers ?? []).flatMap((c) => c.env ?? []);
      const ours = env.filter((v) => v.name.startsWith("AF_") || v.name === "DATABASE_URL");
      if (!ours.length) return console.log("  (no AF_ settings)");
      for (const v of ours.sort((a, b) => a.name.localeCompare(b.name))) {
        const secret = /TOKEN|SECRET|PASSWORD|KEY|GRANT|DATABASE_URL/.test(v.name);
        const value = v.valueFrom ? "(from a secret)" : secret ? "(set)" : v.value;
        console.log(`  ${v.name}=${value}`);
      }
    });
  '
}

cmd_config() {
  echo "== Service $AF_DEBUG_SERVICE: instances and traffic"
  gcloud run services describe "$AF_DEBUG_SERVICE" "${R[@]}" "${P[@]}" \
    --format="yaml(spec.template.metadata.annotations.'autoscaling.knative.dev/minScale',spec.template.metadata.annotations.'autoscaling.knative.dev/maxScale',status.traffic)"
  echo "== Service $AF_DEBUG_SERVICE: settings"
  gcloud run services describe "$AF_DEBUG_SERVICE" "${R[@]}" "${P[@]}" --format=json | print_env
  echo "== Job $AF_DEBUG_JOB: settings"
  gcloud run jobs describe "$AF_DEBUG_JOB" "${R[@]}" "${P[@]}" --format=json | print_env
  echo "== Job $AF_DEBUG_JOB: retries, timeout, tasks per execution"
  gcloud run jobs describe "$AF_DEBUG_JOB" "${R[@]}" "${P[@]}" \
    --format="yaml(spec.template.spec.taskCount,spec.template.spec.parallelism,spec.template.spec.template.spec.maxRetries,spec.template.spec.template.spec.timeoutSeconds)"
  echo "== Other services in the project (another dispatcher would start runners too)"
  gcloud run services list "${P[@]}" --format="table(metadata.name,metadata.labels.'cloud.googleapis.com/location')"
}

cmd_revisions() {
  echo "== Revisions of $AF_DEBUG_SERVICE (any revision with instances up runs a dispatcher of its own)"
  gcloud run revisions list --service="$AF_DEBUG_SERVICE" "${R[@]}" "${P[@]}" --limit=10 \
    --format="table(metadata.name,metadata.creationTimestamp,metadata.annotations.'autoscaling.knative.dev/minScale':label=MIN,status.conditions[0].status:label=READY)"
  echo "== Which revisions and instances logged in the last 30 min"
  gcloud logging read "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"$AF_DEBUG_SERVICE\"" \
    "${P[@]}" --freshness=30m --limit=2000 --format="value(resource.labels.revision_name,labels.instanceId)" |
    sort | uniq -c | sed 's/^/  /'
}

cmd_who() {
  echo "== Who started executions of $AF_DEBUG_JOB (last ${1:-60} min)"
  gcloud logging read "protoPayload.methodName:\"RunJob\" AND resource.labels.job_name=\"$AF_DEBUG_JOB\"" \
    "${P[@]}" --freshness="${1:-60}m" --limit=50 \
    --format="table(timestamp,protoPayload.authenticationInfo.principalEmail,protoPayload.requestMetadata.callerIp)"
}

cmd_executions() {
  echo "== Last executions of $AF_DEBUG_JOB"
  gcloud run jobs executions list --job="$AF_DEBUG_JOB" "${R[@]}" "${P[@]}" --limit=20
}

cmd_dispatcher() {
  echo "== What $AF_DEBUG_SERVICE said about runners and the queue (last ${1:-60} min)"
  read_logs "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"$AF_DEBUG_SERVICE\" AND (jsonPayload.msg:(\"runner\" OR \"queue\" OR \"recovered\" OR \"lease\") OR textPayload:(\"runner\" OR \"dispatch\"))" "${1:-60}"
}

cmd_runner() {
  local name="${1:-}"
  if [[ -z "$name" ]]; then
    name=$(gcloud run jobs executions list --job="$AF_DEBUG_JOB" "${R[@]}" "${P[@]}" --limit=1 --format="value(metadata.name)")
  fi
  echo "== Log of execution $name"
  read_logs "resource.type=\"cloud_run_job\" AND resource.labels.job_name=\"$AF_DEBUG_JOB\" AND labels.\"run.googleapis.com/execution_name\"=\"$name\"" 1440 500
}

cmd_task() {
  local id="${1:?Give a task id: $0 task ID [MIN]}"
  echo "== Every service and runner log line naming task $id (last ${2:-60} min)"
  read_logs "(resource.labels.service_name=\"$AF_DEBUG_SERVICE\" OR resource.labels.job_name=\"$AF_DEBUG_JOB\") AND \"$id\"" "${2:-60}" 300
}

cmd_restarts() {
  echo "== Starts and stops of $AF_DEBUG_SERVICE (last ${1:-1440} min; a start empties an embedded database)"
  read_logs "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"$AF_DEBUG_SERVICE\" AND (textPayload:\"[start]\" OR jsonPayload.msg:(\"worker started\" OR \"shutting down\" OR \"listening\"))" "${1:-1440}"
}

case "${1:-all}" in
  config) cmd_config ;;
  revisions) cmd_revisions ;;
  who) cmd_who "${2:-}" ;;
  executions) cmd_executions ;;
  dispatcher) cmd_dispatcher "${2:-}" ;;
  runner) cmd_runner "${2:-}" ;;
  task) cmd_task "${2:-}" "${3:-}" ;;
  restarts) cmd_restarts "${2:-}" ;;
  all)
    for step in config revisions who executions dispatcher runner restarts; do
      "cmd_$step" || echo "  ($step failed; going on)"
      echo
    done
    ;;
esac
