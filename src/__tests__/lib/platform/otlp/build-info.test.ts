/**
 * @jest-environment node
 *
 * Build info at ingest: service.version and vcs.* from pod metadata, never
 * overwriting what the SDK sent. Mirrors the collector's buildinfo_test.go.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn() }));

import fs from "fs";
import path from "path";
import { enrichTraceRows } from "@/lib/platform/otlp/enrich";
import { cleanRepositoryUrl, cleanText, fillBuildInfo, scrubRepositoryUrl } from "@/lib/platform/otlp/enrich/build-info";
import { DEFAULT_INGEST_PIPELINE_POLICY } from "@/lib/platform/ingest/pipeline";

const sha = "ab12".repeat(10);

describe("fillBuildInfo", () => {
	it("reads labels, annotations and strips credentials", () => {
		const res: Record<string, string> = {
			"k8s.pod.labels.app.kubernetes.io/version": "1.4.2",
			"k8s.pod.annotations.shield360.ai/commit": sha.toUpperCase(),
			"k8s.pod.annotations.org.opencontainers.image.source": "https://x-access-token:secret@github.com/acme/api.git",
			"k8s.pod.annotations.shield360.ai/branch": "main",
			"container.image.tag": "sha-123",
		};
		expect(fillBuildInfo(res)).toBe(4);
		expect(res["service.version"]).toBe("1.4.2");
		expect(res["vcs.ref.head.revision"]).toBe(sha);
		expect(res["vcs.repository.url.full"]).toBe("https://github.com/acme/api");
		expect(res["vcs.ref.head.name"]).toBe("main");
	});

	it("never overwrites SDK values", () => {
		const res: Record<string, string> = {
			"service.version": "sdk",
			"vcs.ref.head.revision": "deadbeef",
			"k8s.pod.labels.app.kubernetes.io/version": "1.0.0",
			"k8s.pod.annotations.shield360.ai/commit": "c".repeat(40),
		};
		fillBuildInfo(res);
		expect(res["service.version"]).toBe("sdk");
		expect(res["vcs.ref.head.revision"]).toBe("deadbeef");
	});

	it("prefers the OTel operator annotation and falls back to the image tag", () => {
		const full = "1f".repeat(20);
		const res: Record<string, string> = {
			"k8s.pod.annotations.resource.opentelemetry.io/service.version": "2.0.0",
			"k8s.pod.labels.app.kubernetes.io/version": "1.0.0",
			"container.image.tag": full,
		};
		fillBuildInfo(res);
		expect(res["service.version"]).toBe("2.0.0");
		expect(res["vcs.ref.head.revision"]).toBe(full);

		const tags: Record<string, string> = { "container.image.tags": '["v3.1.0","stable"]' };
		fillBuildInfo(tags);
		expect(tags["service.version"]).toBe("v3.1.0");
		expect(tags["vcs.ref.head.revision"]).toBeUndefined();

		expect(fillBuildInfo({ "container.image.tag": "latest" })).toBe(0);
	});

	it("drops values that are not what they claim", () => {
		const res: Record<string, string> = {
			"k8s.pod.annotations.shield360.ai/commit": "not a sha; rm -rf /",
			"k8s.pod.annotations.shield360.ai/repository": "file:///etc/passwd",
			"k8s.pod.labels.app.kubernetes.io/version": "1.0\n.0",
		};
		fillBuildInfo(res);
		expect(res["vcs.ref.head.revision"]).toBeUndefined();
		expect(res["vcs.repository.url.full"]).toBeUndefined();
		expect(res["service.version"]).toBe("1.0.0");
	});
});

describe("a repository URL the client sent", () => {
	// The same cases as TestBuildInfoScrubsSentRepositoryURL in buildinfo_test.go.
	it.each([
		["https://x-access-token:ghp_secret@github.com/acme/api.git?ref=main#x", "https://github.com/acme/api.git"],
		["https://user@git.example.com:8443/Group/Repo", "https://git.example.com:8443/Group/Repo"],
		["HTTPS://GitHub.com/Acme/API.git", "HTTPS://GitHub.com/Acme/API.git"],
		["git@github.com:acme/api.git", "git@github.com:acme/api.git"],
		["https://a:b@c@github.com/acme/api", "https://github.com/acme/api"],
	])("%s keeps everything but credentials", (input, want) => {
		const res: Record<string, string> = { "vcs.repository.url.full": input };
		expect(fillBuildInfo(res)).toBe(0);
		expect(res["vcs.repository.url.full"]).toBe(want);
		expect(scrubRepositoryUrl(input)).toBe(want);
	});
});

describe("cleanText", () => {
	// Mirrors TestCleanTextCutsOnRuneBoundary: 256 code points, never half a character.
	it("cuts on a character boundary", () => {
		expect(cleanText("a".repeat(255) + "éé")).toBe("a".repeat(255) + "é");
		expect(Array.from(cleanText("界".repeat(261))).length).toBe(256);
		expect(Array.from(cleanText("😀".repeat(300))).length).toBe(256);
		expect(cleanText("😀".repeat(300))).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
		expect(cleanText("1.0.0")).toBe("1.0.0");
	});
});

describe("cleanRepositoryUrl", () => {
	it.each([
		["https://github.com/acme/api", "https://github.com/acme/api"],
		["https://user:tok@github.com/acme/api.git/", "https://github.com/acme/api"],
		["git@github.com:acme/api.git", "https://github.com/acme/api"],
		["ssh://git@gitlab.example.com:2222/group/sub/repo", "https://gitlab.example.com/group/sub/repo"],
		["https://GitHub.com/acme/api?ref=main#readme", "https://github.com/acme/api"],
		["http://git.internal.local:8080/a/b", "http://git.internal.local:8080/a/b"],
		["ftp://github.com/acme/api", ""],
		["/home/bob/src/api", ""],
		["https://localhost/acme/api", ""],
		["https://github.com/", ""],
		// A malformed escape is dropped instead of throwing (URIError).
		["https://github.com/a/%E0%A4%A", ""],
	])("%s", (input, want) => {
		expect(cleanRepositoryUrl(input)).toBe(want);
	});
});

describe("ingest", () => {
	it("fills build info on trace rows", () => {
		const row = {
			SpanAttributes: { "gen_ai.request.model": "gpt-4o" },
			ResourceAttributes: { "k8s.pod.labels.app.kubernetes.io/version": "9.9.9" } as Record<string, string>,
		};
		enrichTraceRows([row], { policy: DEFAULT_INGEST_PIPELINE_POLICY });
		expect(row.ResourceAttributes["service.version"]).toBe("9.9.9");
	});

	it("a malformed repository escape does not fail the batch", () => {
		const row = {
			SpanAttributes: { "gen_ai.request.model": "gpt-4o" },
			ResourceAttributes: {
				"k8s.pod.labels.app.kubernetes.io/version": "9.9.9",
				"k8s.pod.annotations.shield360.ai/repository": "https://github.com/a/%E0%A4%A",
			} as Record<string, string>,
		};
		expect(() => enrichTraceRows([row], { policy: DEFAULT_INGEST_PIPELINE_POLICY })).not.toThrow();
		expect(row.ResourceAttributes["service.version"]).toBe("9.9.9");
		expect(row.ResourceAttributes["vcs.repository.url.full"]).toBeUndefined();
	});

	it("a row whose build info throws is still enriched, and so are the others", () => {
		jest.isolateModules(() => {
			jest.doMock("@/lib/platform/otlp/enrich/build-info", () => ({
				fillBuildInfo: jest.fn(() => {
					throw new URIError("URI malformed");
				}),
			}));
			const { enrichTraceRows: enrich } = require("@/lib/platform/otlp/enrich") as typeof import("@/lib/platform/otlp/enrich");
			const rows = [1, 2].map(() => ({
				SpanAttributes: { "gen_ai.request.model": "gpt-4o", "gen_ai.usage.input_tokens": "10", "gen_ai.usage.output_tokens": "5" } as Record<string, string>,
				ResourceAttributes: {} as Record<string, string>,
			}));
			expect(() => enrich(rows, { policy: DEFAULT_INGEST_PIPELINE_POLICY })).not.toThrow();
			for (const row of rows) expect(row.SpanAttributes["gen_ai.usage.total_tokens"]).toBe("15");
		});
	});

	it("uses the same source keys as the collector", () => {
		const go = fs.readFileSync(
			path.resolve(process.cwd(), "..", "otel-collector", "processor", "shield360enrichprocessor", "buildinfo.go"),
			"utf8"
		);
		const ts = fs.readFileSync(
			path.join(process.cwd(), "src", "lib", "platform", "otlp", "enrich", "build-info.ts"),
			"utf8"
		);
		const keys = (src: string) =>
			Array.from(src.matchAll(/"((?:resource\.opentelemetry\.io|shield360\.ai|org\.opencontainers|app\.kubernetes\.io)[^"]*)"|`\$\{(?:ANNOTATION|LABEL)\}([^`]+)`/g))
				.map((m) => m[1] ?? m[2])
				.sort();
		const goKeys = Array.from(go.matchAll(/pod(?:Annotation|Label) \+ "([^"]+)"/g)).map((m) => m[1]).sort();
		expect(keys(ts)).toEqual(goKeys);
	});
});
