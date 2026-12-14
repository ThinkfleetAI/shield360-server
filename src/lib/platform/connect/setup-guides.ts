/**
 * SHIELD: setup guides — every way to connect an app to Shield360, at any
 * stage of its life (a laptop, CI, staging, production), with copy-paste
 * configuration that points at this deployment's own address.
 *
 * No snippet ever holds an API key: each one reads it from the
 * SHIELD360_API_KEY environment variable or a Secret, and the page says how
 * to create one. Only paths that work today offer commands; an SDK that is
 * not published yet points at plain OpenTelemetry instead of an install
 * command that would fail. Pure and client-safe: the page renders what this
 * returns, and the tests hold every guide to it.
 */
import { DEFAULT_SERVER_INSTALL, serverInstallSnippets } from "@/lib/platform/connect/server-install";
import { DEFAULT_KUBERNETES_INSTALL, kubernetesInstallSnippets } from "@/lib/platform/connect/kubernetes-install";
import { AVAILABLE_RUNTIMES, shellQuote, type ConnectRuntime } from "@/lib/platform/connect/snippets";

export const SETUP_STAGES = ["local", "ci", "staging", "production"] as const;
export type SetupStage = (typeof SETUP_STAGES)[number];

export const SETUP_CATEGORIES = ["zero-code", "sdk", "kubernetes", "servers", "otel", "serverless", "ci"] as const;
export type SetupCategory = (typeof SETUP_CATEGORIES)[number];

export const OTEL_LANGUAGES = ["java", "ruby", "php", "rust", "elixir", "cpp", "other"] as const;
export type OtelLanguage = (typeof OTEL_LANGUAGES)[number];

export const SETUP_GUIDE_IDS = [
	"run",
	"init",
	"sdk-node",
	"sdk-python",
	"sdk-dotnet",
	"sdk-go",
	"kubernetes",
	// SHIELD: one-line server install.
	"server",
	"otel",
	"aws-lambda",
	"vercel",
	"cloudflare-workers",
	"ci-github",
	"ci-gitlab",
] as const;
export type SetupGuideId = (typeof SETUP_GUIDE_IDS)[number];

/** available: works today. source: build from the repository. docs: follow the linked guide. */
export type SetupGuideStatus = "available" | "source" | "docs";

export type SetupSnippet = { id: string; language: string; code: string };

export type SetupGuide = {
	id: SetupGuideId;
	category: SetupCategory;
	stages: readonly SetupStage[];
	status: SetupGuideStatus;
	/** The page under https://docs.shield360.ai. */
	docsPath: string;
};

export type SetupOptions = {
	/** This deployment's own origin, e.g. https://app.shield360.ai. */
	url: string;
	app: string;
	environment: string;
};

/** Where SDKs and OpenTelemetry exporters send, under the deployment's URL. */
export const OTLP_INGEST_PATH = "/api/ingest/otlp";
/** The variable every snippet reads the key from. */
export const API_KEY_ENV = "SHIELD360_API_KEY";

const ALL_STAGES = SETUP_STAGES;

const sdkStatus = (runtime: ConnectRuntime): SetupGuideStatus => (AVAILABLE_RUNTIMES.has(runtime) ? "available" : "docs");

export const SETUP_GUIDES: readonly SetupGuide[] = [
	{ id: "run", category: "zero-code", stages: ["local", "ci", "staging", "production"], status: "available", docsPath: "/latest/cli/commands#shield360-run" },
	{ id: "init", category: "zero-code", stages: ["local", "ci"], status: "available", docsPath: "/latest/cli/commands#shield360-init" },
	{ id: "sdk-node", category: "sdk", stages: ALL_STAGES, status: sdkStatus("node"), docsPath: "/latest/sdk/zero-code-setup" },
	{ id: "sdk-python", category: "sdk", stages: ALL_STAGES, status: sdkStatus("python"), docsPath: "/latest/sdk/overview" },
	{ id: "sdk-dotnet", category: "sdk", stages: ALL_STAGES, status: sdkStatus("dotnet"), docsPath: "/latest/sdk/dotnet-overview" },
	{ id: "sdk-go", category: "sdk", stages: ALL_STAGES, status: sdkStatus("go"), docsPath: "/latest/sdk/go-overview" },
	{ id: "kubernetes", category: "kubernetes", stages: ["staging", "production"], status: "available", docsPath: "/latest/sdk/kubernetes-operator" },
	{ id: "server", category: "servers", stages: ["staging", "production"], status: "available", docsPath: "/latest/sdk/features/system-logs" },
	{ id: "otel", category: "otel", stages: ALL_STAGES, status: "available", docsPath: "/latest/sdk/opentelemetry-any-language" },
	{ id: "aws-lambda", category: "serverless", stages: ["staging", "production"], status: "docs", docsPath: "/latest/sdk/aws-lambda" },
	{ id: "vercel", category: "serverless", stages: ["staging", "production"], status: "docs", docsPath: "/latest/sdk/vercel" },
	{ id: "cloudflare-workers", category: "serverless", stages: ["staging", "production"], status: "docs", docsPath: "/latest/sdk/cloudflare-workers" },
	{ id: "ci-github", category: "ci", stages: ["ci", "production"], status: "available", docsPath: "/latest/cli/ci#github-actions" },
	{ id: "ci-gitlab", category: "ci", stages: ["ci", "production"], status: "available", docsPath: "/latest/cli/ci#gitlab-ci" },
];

/** The guides for a stage (all of them for null), in catalog order. */
export function guidesFor(stage: SetupStage | null): SetupGuide[] {
	return SETUP_GUIDES.filter((g) => !stage || g.stages.includes(stage));
}

const trimUrl = (url: string) => url.replace(/\/+$/, "");
export const otlpEndpoint = (url: string) => `${trimUrl(url)}${OTLP_INGEST_PATH}`;

const installCli = (url: string) => `curl -fsSL ${trimUrl(url)}/api/cli/install-cli.sh | sh`;
const accountEnv = (o: SetupOptions) => [`export SHIELD360_URL=${shellQuote(trimUrl(o.url))}`, `export ${API_KEY_ENV}=<your API key>`].join("\n");

/** The standard OpenTelemetry exporter settings for this deployment; the key is read from SHIELD360_API_KEY. */
export function otelEnv(o: SetupOptions): string {
	return [
		`export OTEL_EXPORTER_OTLP_ENDPOINT=${shellQuote(otlpEndpoint(o.url))}`,
		`export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf`,
		`export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer%20\${${API_KEY_ENV}}"`,
		`export OTEL_SERVICE_NAME=${shellQuote(o.app)}`,
		`export OTEL_RESOURCE_ATTRIBUTES=${shellQuote(`deployment.environment=${o.environment}`)}`,
	].join("\n");
}

/** How to turn on auto-instrumentation in each language once the exporter settings above are set. */
export function otelLanguageSnippet(language: OtelLanguage): SetupSnippet {
	switch (language) {
		case "java":
			return {
				id: "otel-java",
				language: "bash",
				code: [
					"curl -fsSLO https://github.com/open-telemetry/opentelemetry-java-instrumentation/releases/latest/download/opentelemetry-javaagent.jar",
					"java -javaagent:opentelemetry-javaagent.jar -jar app.jar",
				].join("\n"),
			};
		case "ruby":
			return {
				id: "otel-ruby",
				language: "ruby",
				code: [
					"# Gemfile: gem 'opentelemetry-sdk', gem 'opentelemetry-exporter-otlp', gem 'opentelemetry-instrumentation-all'",
					"require 'opentelemetry/sdk'",
					"require 'opentelemetry/exporter/otlp'",
					"require 'opentelemetry/instrumentation/all'",
					"OpenTelemetry::SDK.configure(&:use_all)",
				].join("\n"),
			};
		case "php":
			return {
				id: "otel-php",
				language: "bash",
				code: [
					"pecl install opentelemetry",
					"composer require open-telemetry/sdk open-telemetry/exporter-otlp open-telemetry/opentelemetry-auto-laravel",
					"export OTEL_PHP_AUTOLOAD_ENABLED=true",
				].join("\n"),
			};
		case "rust":
			return {
				id: "otel-rust",
				language: "rust",
				code: [
					"// Cargo.toml: opentelemetry, opentelemetry_sdk, opentelemetry-otlp (features = [\"http-proto\", \"reqwest-blocking-client\"])",
					"let exporter = opentelemetry_otlp::SpanExporter::builder().with_http().build()?;",
					"let provider = opentelemetry_sdk::trace::SdkTracerProvider::builder()",
					"    .with_batch_exporter(exporter)",
					"    .build();",
					"opentelemetry::global::set_tracer_provider(provider);",
				].join("\n"),
			};
		case "elixir":
			return {
				id: "otel-elixir",
				language: "elixir",
				code: [
					"# mix.exs: {:opentelemetry, \"~> 1.5\"}, {:opentelemetry_exporter, \"~> 1.8\"}, {:opentelemetry_phoenix, \"~> 2.0\"}",
					"# config/runtime.exs",
					"config :opentelemetry, span_processor: :batch, traces_exporter: :otlp",
					"config :opentelemetry_exporter, otlp_protocol: :http_protobuf",
				].join("\n"),
			};
		case "cpp":
			return {
				id: "otel-cpp",
				language: "cpp",
				code: [
					"// opentelemetry-cpp built with WITH_OTLP_HTTP=ON; the exporter reads OTEL_EXPORTER_OTLP_* from the environment",
					"auto exporter = opentelemetry::exporter::otlp::OtlpHttpExporterFactory::Create();",
					"auto processor = opentelemetry::sdk::trace::BatchSpanProcessorFactory::Create(std::move(exporter), {});",
					"std::shared_ptr<opentelemetry::trace::TracerProvider> provider =",
					"    opentelemetry::sdk::trace::TracerProviderFactory::Create(std::move(processor));",
					"opentelemetry::trace::Provider::SetTracerProvider(provider);",
				].join("\n"),
			};
		default:
			return {
				id: "otel-collector",
				language: "yaml",
				code: [
					"# An OpenTelemetry Collector in front of any app that already exports OTLP",
					"exporters:",
					"  otlphttp/shield360:",
					"    endpoint: ${env:OTEL_EXPORTER_OTLP_ENDPOINT}",
					"    headers:",
					`      Authorization: Bearer \${env:${API_KEY_ENV}}`,
					"service:",
					"  pipelines:",
					"    traces: { receivers: [otlp], exporters: [otlphttp/shield360] }",
					"    logs: { receivers: [otlp], exporters: [otlphttp/shield360] }",
					"    metrics: { receivers: [otlp], exporters: [otlphttp/shield360] }",
				].join("\n"),
			};
	}
}

/** What to paste for a guide, or [] when the guide is only a link (serverless, an SDK not published yet). */
export function setupSnippets(id: SetupGuideId, o: SetupOptions): SetupSnippet[] {
	const app = shellQuote(o.app);
	const env = shellQuote(o.environment);
	switch (id) {
		case "run":
			return [
				{ id: "install-cli", language: "bash", code: installCli(o.url) },
				{ id: "account", language: "bash", code: accountEnv(o) },
				{ id: "run", language: "bash", code: `shield360 run --app ${app} --env ${env} -- npm start` },
			];
		case "init":
			return [
				{ id: "install-cli", language: "bash", code: installCli(o.url) },
				{ id: "init", language: "bash", code: "shield360 init\nshield360 init --write" },
			];
		case "sdk-node":
			if (!AVAILABLE_RUNTIMES.has("node")) return [];
			return [
				{ id: "install", language: "bash", code: "npm install shield360" },
				{ id: "account", language: "bash", code: accountEnv(o) },
				{ id: "start", language: "bash", code: `OTEL_SERVICE_NAME=${app} OTEL_DEPLOYMENT_ENVIRONMENT=${env} node --require shield360/register app.js` },
			];
		case "server":
			// SHIELD: one-line server install — the builder's defaults.
			return serverInstallSnippets(o.url, DEFAULT_SERVER_INSTALL);
		case "kubernetes":
			// SHIELD: one-command Kubernetes install — the builder's defaults.
			return kubernetesInstallSnippets(o, DEFAULT_KUBERNETES_INSTALL);
		case "otel":
			return [{ id: "otel-env", language: "bash", code: otelEnv(o) }];
		case "ci-github":
			return [
				{
					id: "github-action",
					language: "yaml",
					code: [
						"- uses: Shield360-AI/shield360-action@v1",
						"  if: always()",
						"  with:",
						`    api-key: \${{ secrets.${API_KEY_ENV} }}`,
						`    url: ${trimUrl(o.url)}`,
						`    app: ${o.app}`,
						"    test-results: reports/**/*.xml",
						"    scan: true",
					].join("\n"),
				},
			];
		case "ci-gitlab":
			return [
				{
					id: "gitlab-ci",
					language: "yaml",
					code: [
						"test:",
						"  script:",
						"    - npm ci && npm test",
						"  after_script:",
						`    - curl -fsSL ${trimUrl(o.url)}/api/cli/install-cli.sh | sh`,
						"    - export PATH=\"$HOME/.shield360/bin:$PATH\"",
						`    - shield360 ci tests junit.xml --app ${app}`,
						"  variables:",
						`    SHIELD360_URL: ${trimUrl(o.url)}`,
					].join("\n"),
				},
			];
		default:
			return [];
	}
}
