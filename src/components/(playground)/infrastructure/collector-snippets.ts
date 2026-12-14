// SHIELD: infrastructure — how an app sends its server metrics, shown on
// Getting started and the Infrastructure tab. Code, not prose, so not in the
// message catalogue. HOST_COLLECTOR_CONFIG is examples/app-monitoring/otel-collector/host.yaml
// without its header (a test keeps them the same; the file is the one
// checked with otelcol validate).

export const SYSTEM_METRICS_SNIPPET_PYTHON = `import shield360

shield360.init(application_name="my-app", collect_system_metrics=True)`;

export const SYSTEM_METRICS_SNIPPET_TYPESCRIPT = `import Shield360 from "shield360";

Shield360.init({ applicationName: "my-app", collectSystemMetrics: true });`;

export const HOST_COLLECTOR_ENV = `export SHIELD360_URL=https://app.shield360.ai   # your Shield360 address
export SHIELD360_API_KEY=...                       # Settings → API keys
export SERVICE_NAME=my-app                         # your app's service.name
export DEPLOYMENT_ENVIRONMENT=production
otelcol-contrib --config host.yaml`;

export const HOST_COLLECTOR_CONFIG = `receivers:
  hostmetrics:
    collection_interval: 30s
    scrapers:
      cpu:
        metrics:
          system.cpu.utilization:
            enabled: true
      memory:
        metrics:
          system.memory.utilization:
            enabled: true
      filesystem:
        metrics:
          system.filesystem.utilization:
            enabled: true
        exclude_fs_types:
          fs_types: [autofs, binfmt_misc, cgroup2, configfs, devpts, devtmpfs, overlay, proc, squashfs, sysfs, tmpfs, tracefs]
          match_type: strict
      disk: {}
      network: {}
      load: {}
      paging: {}

  # Your app's log files. JSON lines are parsed; anything else is kept as text.
  # Lines that start with whitespace (stack traces) join the line before.
  filelog/app:
    include: [/var/log/checkout/*.log]
    start_at: end
    multiline:
      line_start_pattern: '^\\S'
    operators:
      - type: json_parser
        if: 'body matches "^\\\\s*\\\\{"'
        severity:
          parse_from: attributes.level
          overwrite_text: true
        timestamp:
          parse_from: attributes.time
          layout_type: strptime
          layout: '%Y-%m-%dT%H:%M:%S.%LZ'
          on_error: send_quiet
        on_error: send_quiet

processors:
  memory_limiter:
    check_interval: 5s
    limit_percentage: 80
    spike_limit_percentage: 25
  # host.name and the OS from the machine itself.
  resourcedetection:
    detectors: [system, env]
    system:
      hostname_sources: [os]
  # Shield360 groups everything by service.name: set it to your app's.
  resource:
    attributes:
      - key: service.name
        value: \${env:SERVICE_NAME}
        action: upsert
      - key: deployment.environment
        value: \${env:DEPLOYMENT_ENVIRONMENT}
        action: upsert
  batch:
    timeout: 10s
    send_batch_size: 1024

exporters:
  otlphttp/shield360:
    endpoint: \${env:SHIELD360_URL}/api/ingest/otlp
    headers:
      Authorization: Bearer \${env:SHIELD360_API_KEY}
    compression: gzip

service:
  pipelines:
    metrics:
      receivers: [hostmetrics]
      processors: [memory_limiter, resourcedetection, resource, batch]
      exporters: [otlphttp/shield360]
    logs:
      receivers: [filelog/app]
      processors: [memory_limiter, resourcedetection, resource, batch]
      exporters: [otlphttp/shield360]
`;
