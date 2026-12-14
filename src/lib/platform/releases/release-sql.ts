// SHIELD: release tracking — what a span's release is, in one place, so the
// Releases reads (sql.ts) and the release rollup's view
// (telemetry/trace-rollups/release-rollup.ts) can never disagree. Fixed text only,
// and nothing imported: the rollup module reads it.

/**
 * A span's release: service.version as the SDKs set it (option,
 * SHIELD360_RELEASE / SHIELD360_SERVICE_VERSION, OTEL_SERVICE_VERSION), else
 * the commit the SDK detected (vcs.ref.head.revision), shortened and marked.
 */
export const RELEASE_SQL = `if(notEmpty(ResourceAttributes['service.version']), ResourceAttributes['service.version'], if(notEmpty(ResourceAttributes['vcs.ref.head.revision']), concat('commit:', substring(ResourceAttributes['vcs.ref.head.revision'], 1, 12)), ''))`;
