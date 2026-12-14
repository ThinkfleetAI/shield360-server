// SHIELD: application logs — how an application sends its logs, shown on the
// Logs tab when there are none and on Getting started. Code, not prose, so
// not in the message catalogue. Both SDKs leave logs off until asked.

export const LOGS_SNIPPET_PYTHON = `import logging
import shield360

logging.basicConfig(level=logging.INFO)
shield360.init(application_name="my-app", capture_logs=True)

logging.getLogger("my-app").info("order placed", extra={"order_id": "o-123"})`;

export const LOGS_SNIPPET_TYPESCRIPT = `import Shield360 from "shield360";

Shield360.init({ applicationName: "my-app", captureLogs: true });

const log = Shield360.logger("my-app");
log.info("order placed", { "order.id": "o-123" });`;

/** Any OpenTelemetry logs exporter works too: the same URL and key as traces. */
export const LOGS_SNIPPET_OTLP = `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT=$SHIELD360_URL/api/ingest/otlp/v1/logs
OTEL_EXPORTER_OTLP_LOGS_HEADERS="Authorization=Bearer $SHIELD360_API_KEY"`;
