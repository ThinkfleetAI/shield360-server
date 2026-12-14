#!/bin/bash
set -e

# One image, several roles. SHIELD360_ROLE picks what this container runs:
#
#   all      everything in one container — the default, and what a single
#            self-hosted install or a laptop runs
#   web      the UI and API, behind the load balancer; scale freely
#   worker   scheduled jobs and tenant migrations; not behind the load balancer
#   ingest   the OpenTelemetry Collector; scale with telemetry volume
#   control  the OpAMP server; one replica
#   migrate  one shot: PostgreSQL and every tenant's ClickHouse schema brought
#            up to date, then exit. A deploy runs it before rolling the others.
#
# See ARCHITECTURE.md for why each is separate.
ROLE="${SHIELD360_ROLE:-all}"

# The Prisma CLI and other tools the image installs live here. This used to be
# put on PATH as a side effect of sourcing /etc/environment for crond; with that
# gone, it has to be said outright or `prisma` is not found and the container
# exits on start.
export PATH="/app/client/node_modules/.bin:$PATH"
case "$ROLE" in
    all|web|worker|ingest|control|migrate) ;;
    *) echo "SHIELD360_ROLE must be one of all, web, worker, ingest, control, migrate (got '$ROLE')" >&2; exit 1 ;;
esac
echo "Shield360 starting as: $ROLE"

# SHIELD: crash evidence. A pod exited with 139 (SIGSEGV) seven seconds after
# starting (prod, 2026-10-03) and nothing said which process it was. Each
# step names itself before it runs, so `kubectl logs --previous` shows the
# step a crash happened in, and Node writes a diagnostic report (JavaScript
# and native stacks, loaded shared libraries, resource usage) to stdout on a
# fatal error or an uncaught exception. Opt out with SHIELD360_NODE_REPORTS=false.
# A report lists the environment by default, which holds this pod's secrets,
# so reports are turned on only where --report-exclude-env is understood.
phase() {
    echo "[shield360] phase: $1 ($(date -u +%H:%M:%S))"
}
if [ "${SHIELD360_NODE_REPORTS:-true}" != "false" ] && node --report-exclude-env -e 0 >/dev/null 2>&1; then
    case " ${NODE_OPTIONS:-} " in
        *--report-on-fatalerror*) ;;
        *) export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--report-on-fatalerror --report-uncaught-exception --report-exclude-env --report-exclude-network --report-filename=stdout" ;;
    esac
fi

# A secret every pod of a role must share.
#
# NEXTAUTH_SECRET signs sessions and CRON_JOB_SECRET authenticates jobs calling
# back into the platform. With more than one pod, each generating its own means
# a session signed by one pod fails on the next — users logged out whenever the
# load balancer switches — and a job's callback rejected by whichever pod
# answers it. So outside `all` they must be provided, the same to every pod.
#
# On a single container there is nobody to disagree with, and generating one on
# first start and keeping it on the data volume is the convenience it always was.
resolve_secret() {
    local name="$1" file="$2"
    local value="${!name:-}"
    if [ -n "$value" ]; then
        echo "✅ $name provided"
    elif [ "$ROLE" = "all" ]; then
        if [ -f "$file" ]; then
            value=$(cat "$file")
            echo "✅ $name loaded from $file"
        else
            value=$(openssl rand -base64 32)
            ( umask 077 && echo "$value" > "$file" )
            echo "✅ $name generated and kept at $file"
        fi
    else
        echo "❌ $name must be set for role '$ROLE': every pod has to share it." >&2
        echo "   Provide it from a Secret; a per-pod value breaks sessions and job callbacks." >&2
        exit 1
    fi
    export "$name=$value"
}

# ------------------------------------------------------------------ control
# The OpAMP server alone. One replica: supervisors hold WebSocket connections to
# it, and it keeps per-agent config on disk.
start_control() {
    prepare_certs
    echo "Starting OpAMP server"
    exec /app/opamp/opamp-server
}

# ------------------------------------------------------------------- ingest
# The OpenTelemetry Collector, under the OpAMP supervisor, which connects to the
# control service for its configuration. Stateless, so scale with volume.
start_ingest() {
    prepare_certs
    write_supervisor_config
    echo "Starting OpAMP supervisor and collector"
    exec /app/opamp/opampsupervisor --config="$SUPERVISOR_CONFIG_PATH"
}

export OPAMP_ENVIRONMENT=${OPAMP_ENVIRONMENT:-production}
export OPAMP_CERTS_DIR=${OPAMP_CERTS_DIR:-/app/opamp/certs}
export OPAMP_TLS_INSECURE_SKIP_VERIFY=${OPAMP_TLS_INSECURE_SKIP_VERIFY:-false}
# Where the supervisor finds the OpAMP server: itself in one container, the
# control service when split.
OPAMP_SERVER_ENDPOINT=${OPAMP_SERVER_ENDPOINT:-wss://localhost:4320/v1/opamp}
SUPERVISOR_CONFIG_PATH="/app/opamp/supervisor-runtime.yaml"

# Certificates for OpAMP's mutual TLS.
#
# Split across pods, the control service and every ingest pod must trust the
# same CA, so each generating its own cannot work — mount one shared set from a
# Secret at $OPAMP_CERTS_DIR. Generating here is for a single container, where
# one process makes the whole set.
prepare_certs() {
    if [ -f "$OPAMP_CERTS_DIR/cert/ca.cert.pem" ]; then
        echo "✅ Using OpAMP certificates from $OPAMP_CERTS_DIR"
        return
    fi
    if [ "$ROLE" != "all" ] && [ "$OPAMP_ENVIRONMENT" = "production" ]; then
        echo "❌ No OpAMP certificates at $OPAMP_CERTS_DIR for role '$ROLE'." >&2
        echo "   Mount the shared set from a Secret: control and ingest must trust one CA." >&2
        exit 1
    fi
    echo "Generating OpAMP certificates"
    chmod +x /app/opamp/certs/clear.sh /app/opamp/certs/generate.sh
    if (cd /app/opamp/certs && ./generate.sh > /var/log/certs.log 2>&1); then
        echo "✅ Certificates generated"
    else
        echo "❌ Certificate generation failed:" >&2
        cat /var/log/certs.log >&2
    fi
}

write_supervisor_config() {
    # SHIELD: opt-in k8sattributes overlay (assets/otel-collector-k8sattributes.yaml).
    # Needs a service account that can get, list and watch pods, namespaces and
    # replicasets; the collector does not start without it, so it is off by default.
    local K8S_ATTRIBUTES_CONFIG=""
    if [ "${SHIELD360_COLLECTOR_K8S_ATTRIBUTES:-false}" = "true" ]; then
        K8S_ATTRIBUTES_CONFIG="    - /app/opamp/otel-collector-k8sattributes.yaml"
        echo "✅ Collector k8sattributes overlay enabled"
    fi
    {
        echo "server:"
        echo "  endpoint: $OPAMP_SERVER_ENDPOINT"
        echo "  tls:"
        # The OpAMP server asks for a client certificate in every environment,
        # so the supervisor presents one whenever the set exists. Outside
        # production the server's own certificate is not verified, which is
        # what QA's self-signed set needs; the client side is the same.
        if [ "$OPAMP_ENVIRONMENT" = "production" ]; then
            echo "    insecure_skip_verify: false"
            echo "    ca_file: $OPAMP_CERTS_DIR/cert/ca.cert.pem"
        else
            echo "    insecure_skip_verify: true"
        fi
        if [ -f "$OPAMP_CERTS_DIR/client/client.cert.pem" ]; then
            echo "    cert_file: $OPAMP_CERTS_DIR/client/client.cert.pem"
            echo "    key_file: $OPAMP_CERTS_DIR/client/client.key.pem"
        fi
        cat << EOF

agent:
  executable: /app/opamp/shield360-otelcol
  config_files:
    - /etc/otel/otel-collector-config.yaml
${K8S_ATTRIBUTES_CONFIG}
  # The supervisor starts the collector once with a bootstrap config and
  # waits for it to connect back. The default is 3 seconds, which a large
  # binary on a node that was created a minute ago does not always make;
  # when it misses, the supervisor exits and the pod runs with no collector.
  bootstrap_timeout: 30s

capabilities:
  accepts_remote_config: true
  reports_effective_config: true
  reports_own_metrics: false
  reports_own_logs: true
  reports_own_traces: false
  reports_health: true

storage:
  directory: /app/client/data/supervisor-storage
EOF
    } > "$SUPERVISOR_CONFIG_PATH"
    echo "✅ Supervisor configured for $OPAMP_SERVER_ENDPOINT ($OPAMP_ENVIRONMENT)"
}

case "$ROLE" in
    control) start_control ;;
    ingest) start_ingest ;;
esac

# ------------------------------------------------------- web, worker and all
resolve_secret NEXTAUTH_SECRET /app/client/data/.nextauth_secret
resolve_secret CRON_JOB_SECRET /app/client/data/.cron_job_secret

# Do NOT pin NEXTAUTH_URL to localhost. When it is unset, NextAuth derives the
# origin from the incoming request host (and X-Forwarded-* behind a proxy), so
# the app works on any URL (localhost, LoadBalancer, Ingress) with no config.
# Only set it when OAuth providers need a fixed public URL.

# Schema migrations. Prisma takes a PostgreSQL advisory lock for these, so two
# pods migrating at once is safe; the seed is all upserts. Web pods skip them by
# default — in a scaled deployment they run once, from the worker or the
# migrate role below, and web pods should not all stall on them together.
# SHIELD: a migration that failed part-way leaves a record that blocks every
# later one (Prisma P3009). PostgreSQL rolled its statements back, so marking
# it rolled back and applying again is the recovery Prisma documents; the
# retry applies the corrected file that shipped with this image. Anything
# else still fails the deploy.
run_migrations() {
    local log
    log=$(mktemp)
    if prisma migrate deploy 2>&1 | tee "$log"; [ "${PIPESTATUS[0]}" -eq 0 ]; then
        rm -f "$log"
        return 0
    fi
    # `migrate deploy` names the failed migration as
    #   The `<name>` migration started at <time> failed
    # and `migrate status` lists them under
    #   Following migration(s) have failed:
    #   <name>
    # Read both, since the wording has changed between Prisma releases.
    failed=$(
        {
            sed -n 's/^The `\(.*\)` migration started at .* failed$/\1/p' "$log"
            { prisma migrate status 2>&1 || true; } | sed -n '/have failed:/,/^$/{/^[0-9]\{14\}_[A-Za-z0-9_]*$/p;}'
        } | sort -u
    )
    rm -f "$log"
    if [ -z "$failed" ]; then
        return 1
    fi
    for name in $failed; do
        echo "Marking failed migration ${name} as rolled back and applying again"
        prisma migrate resolve --rolled-back "$name" || return 1
    done
    prisma migrate deploy
}

# SHIELD: SHIELD360_RUN_MIGRATIONS=false also turns them off for `all` and
# `worker` pods, for deployments whose release runs the migrate role first as
# a Job (deploy/k8s). Those pods then start serving without two Prisma CLI
# runs in front of the server. The migrate role always migrates.
startup_migrations() {
    case "$ROLE" in
        migrate) return 0 ;;
        web) [ "${SHIELD360_RUN_MIGRATIONS:-false}" = "true" ] ;;
        *) [ "${SHIELD360_RUN_MIGRATIONS:-}" != "false" ] ;;
    esac
}

if startup_migrations; then
    phase "prisma migrate deploy"
    run_migrations
    phase "prisma db seed"
    prisma db seed
else
    echo "⏭  PostgreSQL migrations are run by the deploy's migrate step"
fi

# ------------------------------------------------------------------ migrate
# SHIELD: the schema step of a deploy, on its own. PostgreSQL is done above;
# the ClickHouse migrations are the same code the worker runs at start-up
# (src/instrumentation.ts), told to exit once every tenant is up to date
# rather than go on to serve. Exit status is the deploy's signal: non-zero
# when a tenant failed or another pod held the migration lease.
if [ "$ROLE" = "migrate" ]; then
    echo "Running ClickHouse migrations for every tenant"
    export SHIELD360_ROLE=worker
    export SHIELD360_MIGRATE_ONLY=true
    export PORT=${DOCKER_PORT:-3000}
    export HOSTNAME="127.0.0.1"
    phase "ClickHouse migrations (node server.js, migrate role)"
    exec node --max_old_space_size=512 /app/client/server.js
fi

if [ "$ROLE" = "all" ]; then
    # One container runs the whole stack, as it always has.
    prepare_certs
    write_supervisor_config
    # SHIELD: security — the OpAMP server refuses to start in production
    # without an API credential. In one container the server and the app are
    # the only parties, so one generated here (exported to both) is enough;
    # split roles must provide the same value to control and web pods.
    resolve_secret OPAMP_API_TOKEN /app/client/data/.opamp_api_token
    # SHIELD: span rules — the collector in this container reads its alert
    # rules from, and reports matches to, the app beside it, with a secret
    # only the two of them hold. Exported before either starts. Split roles
    # set both on ingest pods (the URL of the web service) and the secret on
    # web pods; without them span rules stay off.
    resolve_secret SHIELD360_SIGNAL_SECRET /app/client/data/.signal_secret
    export SHIELD360_SIGNAL_URL="${SHIELD360_SIGNAL_URL:-http://127.0.0.1:${DOCKER_PORT:-3000}}"
    phase "OpAMP server and collector"
    # SHIELD: each in a session of its own (setsid). They used to share PID 1's
    # process group, and a supervisor that missed its bootstrap took the OpAMP
    # server, this loop and itself down silently, leaving the pod with no
    # collector (Fleet Hub empty on that replica) and nothing to restart it.
    run_own_session() { if command -v setsid >/dev/null 2>&1; then setsid -w "$@"; else "$@"; fi; }
    echo "Starting OpAMP server"
    (
        while true; do
            run_own_session /app/opamp/opamp-server
            echo "OpAMP server exited (status $?); starting it again in 5s" >&2
            sleep 5
        done
    ) &
    sleep 2
    echo "Starting OpAMP supervisor and collector"
    # Kept running for the life of the container: a supervisor that exits
    # (a bootstrap miss, a crash) comes back rather than leaving the pod
    # accepting telemetry it has nowhere to send.
    (
        while true; do
            run_own_session /app/opamp/opampsupervisor --config="$SUPERVISOR_CONFIG_PATH"
            echo "OpAMP supervisor exited (status $?); starting it again in 10s" >&2
            sleep 10
        done
    ) &
fi

# Starting the Shield360 UI server. Scheduled jobs start inside it on `worker`
# and `all` (see src/instrumentation.ts); `web` only serves.
export PORT=${DOCKER_PORT:-3000}
export HOSTNAME="${HOSTNAME:-0.0.0.0}"
# Docker sets HOSTNAME to the container ID, which makes Next.js bind only to
# that address. Override to 0.0.0.0 so the server is reachable on all interfaces
# (localhost, container name, etc.) unless explicitly configured otherwise.
if echo "$HOSTNAME" | grep -qvE '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$|^::$|^localhost$'; then
  export HOSTNAME="0.0.0.0"
fi
# SHIELD: the V8 heap for the server. 512 MB suits a small self-hosted box;
# a pod with a 4 GiB limit sets more (SHIELD360_NODE_HEAP_MB), since a heap
# that is too small spends its CPU on garbage collection and answers probes
# late. Scheduled jobs run in processes of their own and are not counted here.
NODE_HEAP_MB="${SHIELD360_NODE_HEAP_MB:-512}"
case "$NODE_HEAP_MB" in
    ''|*[!0-9]*) echo "SHIELD360_NODE_HEAP_MB must be a whole number of megabytes (got '$NODE_HEAP_MB')" >&2; exit 1 ;;
esac
# SHIELD: Shield360 protects itself — the Shield360 SDK (built from this same
# commit into /opt/shield360) is preloaded into the server process only, with
# --require rather than NODE_OPTIONS so the scheduled jobs' processes do not
# start it too. Its settings come from SHIELD360_SELF_* and are given their
# SDK names only here, so nothing else in the app sees them. Runtime
# protection monitors; Shield360's own machine endpoints (telemetry ingest,
# collector, guard and RASP reports, Edge, controller) are neither traced nor
# captured, or every upload would feed back into itself.
SELF_SDK=/opt/shield360/node_modules/shield360/dist/register.js
SELF_PRELOAD=""
if [ "${SHIELD360_SELF_PROTECT:-false}" = "true" ] && [ -f "$SELF_SDK" ]; then
    export SHIELD360_URL="${SHIELD360_SELF_URL:-http://127.0.0.1:3000}"
    export OTEL_SERVICE_NAME="${SHIELD360_SELF_SERVICE_NAME:-shield360}"
    export SHIELD360_RASP="${SHIELD360_SELF_RASP:-monitor}"
    export SHIELD360_ESM_HOOK=off
    export SHIELD360_IGNORE_INCOMING_PATHS="${SHIELD360_SELF_IGNORE_PATHS:-/api/ingest,/api/ingest-spool,/api/collector,/api/guard,/api/rasp,/api/app-security/rasp/behavior,/api/edge,/api/controller,/api/opamp,/api/health}"
    [ -n "${SHIELD360_SELF_API_KEY:-}" ] && export SHIELD360_API_KEY="$SHIELD360_SELF_API_KEY"
    [ -n "${SHIELD360_SELF_CONFIG_PUBLIC_KEY:-}" ] && export SHIELD360_CONFIG_PUBLIC_KEY="$SHIELD360_SELF_CONFIG_PUBLIC_KEY"
    SELF_PRELOAD="--require $SELF_SDK"
    phase "self-protection: Shield360 SDK preloaded (RASP ${SHIELD360_RASP})"
fi
phase "server (node server.js, heap ${NODE_HEAP_MB} MB)"
# shellcheck disable=SC2086 # SELF_PRELOAD is empty or two words on purpose.
exec node --max_old_space_size="$NODE_HEAP_MB" $SELF_PRELOAD /app/client/server.js
