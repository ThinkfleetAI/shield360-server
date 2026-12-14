/**
 * @jest-environment node
 */
// SHIELD: runtime protection (RASP) — events and component reports from the
// Java, PHP and Rust SDKs are accepted at ingest, with their package names
// (Maven `groupId:artifactId`, Packagist `vendor/name`, crates) compared the
// way each ecosystem compares them.

jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import { normalisePackage } from "@/lib/security/rasp/advisories";
import { checkRaspComponent, checkRaspEvent } from "@/lib/security/rasp/events";

const event = (language: string) => ({
	"shield360.rasp.app": "orders-api",
	"shield360.rasp.attack": "sql_injection",
	"shield360.rasp.rule": "sqli.userinput",
	"shield360.rasp.decision": "monitored",
	"shield360.rasp.mode": "monitor",
	"shield360.rasp.sink": "jdbc.statement",
	"shield360.rasp.event_id": "0123456789abcdef0123456789abcdef",
	"shield360.rasp.language": language,
});

const component = (ecosystem: string, name: string) => ({
	"shield360.rasp.app": "orders-api",
	"shield360.rasp.component.ecosystem": ecosystem,
	"shield360.rasp.component.name": name,
	"shield360.rasp.component.version": "1.2.3",
});

describe("RASP languages and ecosystems", () => {
	it.each(["java", "php", "rust"])("accepts an event from the %s SDK", (language) => {
		const checked = checkRaspEvent(event(language), {});
		expect(checked.ok ? null : checked.reason).toBeNull();
	});

	it("still refuses a language no SDK sends", () => {
		expect(checkRaspEvent(event("cobol"), {})).toMatchObject({ ok: false, reason: "language" });
	});

	it.each([
		["maven", "org.springframework:spring-core"],
		["packagist", "symfony/http-foundation"],
		["cargo", "tokio"],
	])("accepts a %s component named %s", (ecosystem, name) => {
		const checked = checkRaspComponent(component(ecosystem, name), {});
		expect(checked.ok ? null : checked.reason).toBeNull();
	});

	it("compares names as each ecosystem does", () => {
		expect(normalisePackage("packagist", "Symfony/Http-Foundation")).toBe("symfony/http-foundation");
		expect(normalisePackage("cargo", "Serde_JSON")).toBe("serde-json");
		expect(normalisePackage("maven", "org.Example:Lib")).toBe("org.Example:Lib");
	});
});
