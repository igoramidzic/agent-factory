#!/bin/bash
# In-sandbox helper for the Fly Machines adapter. The adapter installs this file
# when it creates a Machine and reaches it through the Machines exec endpoint.
#
# That endpoint returns one buffered JSON body, drops a request that runs past
# about 65 seconds with a 408 (whatever timeout it asks for), has no per-command
# environment and caps the size of requests and responses. So commands run here
# as detached jobs that the adapter starts, long-polls and reads back in pieces. Anything that is not plain ASCII travels base64-encoded.
#
#   start <id> <deciseconds> <inline-bytes> <purge-ids|->   stdin: job description
#   wait  <id> <deciseconds> <inline-bytes>
#   read  <id> <out|err> <offset> <length>
#   kill  <id>
#   get   <path> <offset> <length>
#   put   <path> <offset>                                    stdin: base64 data
#   prepare <workdir>
#
# Needs bash, coreutils and base64 in the image. Runs on bash 3.2 and without
# GNU-only flags so the adapter's tests can run it on macOS too.
set -u

# Where `prepare` records the image's environment, for `job` to load.
image_env=${AF_SANDBOX_IMAGE_ENV:-/usr/local/lib/af-image-env.sh}

jobs="${AF_SANDBOX_JOBS:-/tmp/.af-jobs}"

encode() { base64 | tr -d '\n'; }
size() { wc -c <"$1" | tr -d ' '; }

# Waits up to <deciseconds> for the job to finish. Counting sleeps is not enough:
# on a busy Machine each `sleep 0.1` takes longer, and Fly drops an exec request
# at about 65 s with a 408. So the clock ($SECONDS, since this script started)
# bounds it too.
wait_done() {
  local n=$2
  local limit=$((($2 + 9) / 10))
  while [ -d "$jobs/$1" ] && [ ! -e "$jobs/$1/exit" ] && [ "$n" -gt 0 ] &&
    [ "$SECONDS" -lt "$limit" ]; do
    sleep 0.1
    n=$((n - 1))
  done
}

# "missing", "running", or "exit <code> <stdout bytes> <stderr bytes>" followed, when both
# streams fit in <inline-bytes>, by one base64 line for each.
report() {
  local dir="$jobs/$1" out err
  # A `start` that Fly cut off may not have got as far as creating the job.
  if [ ! -d "$dir" ]; then
    echo missing
    return
  fi
  if [ ! -e "$dir/exit" ]; then
    echo running
    return
  fi
  out=$(size "$dir/out")
  err=$(size "$dir/err")
  echo "exit $(cat "$dir/exit") $out $err"
  if [ $((out + err)) -le "$2" ]; then
    encode <"$dir/out"
    echo
    encode <"$dir/err"
    echo
  fi
}

command_name=${1:-}
[ $# -gt 0 ] && shift

case "$command_name" in
start)
  id=$1
  dir="$jobs/$id"
  if [ "$4" != "-" ]; then
    old_ifs=$IFS
    IFS=,
    for old in $4; do rm -rf "${jobs:?}/$old"; done
    IFS=$old_ifs
  fi
  # A repeated start (the adapter retrying a request) must not run the command twice.
  if [ ! -d "$dir" ]; then
    IFS= read -r command_b64
    IFS= read -r cwd_b64
    IFS= read -r stdin_b64
    mkdir -p "$dir"
    : >"$dir/out"
    : >"$dir/err"
    input=/dev/null
    if [ "$stdin_b64" != "-" ]; then
      printf %s "$stdin_b64" | base64 -d >"$dir/in"
      input="$dir/in"
    fi
    # Environment for this one command. It is exported to the job and never written down.
    while IFS=' ' read -r key value; do
      [ -n "$key" ] || continue
      decoded=$(
        printf %s "$value" | base64 -d
        printf x
      )
      export "$key=${decoded%x}"
    done
    AF_JOB_COMMAND=$(printf %s "$command_b64" | base64 -d)
    AF_JOB_CWD=$(printf %s "$cwd_b64" | base64 -d)
    export AF_JOB_COMMAND AF_JOB_CWD
    # Its own session where possible, so the job outlives this exec request.
    if command -v setsid >/dev/null 2>&1; then
      setsid /bin/bash "$0" job "$dir" "$input" </dev/null >/dev/null 2>&1 &
    else
      /bin/bash "$0" job "$dir" "$input" </dev/null >/dev/null 2>&1 &
    fi
  fi
  wait_done "$id" "$2"
  report "$id" "$3"
  ;;

job)
  dir=$1
  input=$2
  job_command=$AF_JOB_COMMAND
  cwd=$AF_JOB_CWD
  unset AF_JOB_COMMAND AF_JOB_CWD
  if ! cd -- "$cwd" 2>"$dir/err"; then
    code=126
  else
    # Job control puts the command in a process group of its own, so that `kill` can
    # take the whole group, including background jobs that were reparented to init.
    set -m
    if [ -r "$image_env" ]; then
      job_command=". $(printf %q "$image_env"); $job_command"
    fi
    /bin/bash -c 'echo $$ > "$0/pid"; exec bash -lc "$1"' "$dir" "$job_command" \
      <"$input" >"$dir/out" 2>"$dir/err" &
    wait $!
    code=$?
  fi
  rm -f "$dir/in"
  echo "$code" >"$dir/exit.tmp"
  mv "$dir/exit.tmp" "$dir/exit"
  ;;

wait)
  wait_done "$1" "$2"
  report "$1" "$3"
  ;;

read)
  tail -c "+$(($3 + 1))" "$jobs/$1/$2" | head -c "$4" | encode
  echo
  ;;

kill)
  # A job that was only just started may not have recorded its pid yet (a busy
  # Machine): give it a moment, or it would be left running with nothing to stop it.
  n=30
  while [ -d "$jobs/$1" ] && [ ! -s "$jobs/$1/pid" ] && [ ! -e "$jobs/$1/exit" ] && [ "$n" -gt 0 ]; do
    sleep 0.1
    n=$((n - 1))
  done
  pid=$(cat "$jobs/$1/pid" 2>/dev/null) || exit 0
  kill_tree() {
    local child
    for child in $(pgrep -P "$1" 2>/dev/null); do kill_tree "$child"; done
    kill -KILL "$1" 2>/dev/null
  }
  kill_tree "$pid"
  kill -KILL -- "-$pid" 2>/dev/null
  exit 0
  ;;

get)
  if [ ! -f "$1" ]; then
    cat -- "$1" >/dev/null
    exit 1
  fi
  echo "size $(size "$1")"
  tail -c "+$(($2 + 1))" -- "$1" | head -c "$3" | encode
  echo
  ;;

put)
  mkdir -p -- "$(dirname -- "$1")" || exit 1
  if [ "$2" = 0 ]; then
    base64 -d >"$1" || exit 1
    exit 0
  fi
  # A later piece: append it, unless a retried request already did.
  mkdir -p "$jobs"
  piece="$jobs/put.$$"
  base64 -d >"$piece" || exit 1
  current=$(size "$1")
  if [ "$current" = "$2" ]; then
    cat "$piece" >>"$1"
  elif [ "$current" != "$(($2 + $(size "$piece")))" ]; then
    rm -f "$piece"
    echo "unexpected size $current at offset $2" >&2
    exit 1
  fi
  rm -f "$piece"
  ;;

prepare)
  mkdir -p -- "$1" && find "$1" -mindepth 1 -delete || exit 1
  # An image configures its tools through its environment (ENV in a Dockerfile),
  # which the Machine's main process has and exec requests do not. Record it, for
  # every command to start from. See `job`.
  for proc in /proc/[0-9]*; do
    [ -r "$proc/environ" ] || continue
    [ "$(tr '\0' ' ' <"$proc/cmdline" 2>/dev/null)" = "sleep infinity " ] || continue
    while IFS= read -r -d '' pair; do
      name=${pair%%=*}
      value=${pair#*=}
      case $name in
      '' | *[!A-Za-z0-9_]* | [0-9]* | FLY_* | TERM | cgroup_enable) continue ;;
      # The image's directories come first; a login shell's own stay reachable.
      PATH) printf 'export PATH=%q:"$PATH"\n' "$value" ;;
      # An exec request has no home; the main process has the user's.
      HOME) printf 'export HOME=%q\n' "$value" ;;
      # Anything the command was given explicitly, or the login shell set, wins.
      *) printf '[ -n "${%s+x}" ] || export %s=%q\n' "$name" "$name" "$value" ;;
      esac
    done <"$proc/environ" >"$image_env.tmp" 2>/dev/null
    mv -f "$image_env.tmp" "$image_env"
    break
  done
  exit 0
  ;;

*)
  echo "unknown helper command: $command_name" >&2
  exit 64
  ;;
esac
