import { availableBillingTypeDescriptors } from "@/lib/platform/connectors/billing/descriptors";
import { readFileSync, existsSync } from "fs";
import { join } from "path";
import { DOCS_BASE_URL } from "@/constants/documentation-links";
import getMessage from "@/constants/messages";
import { availableDocumentTypeDescriptors } from "@/lib/platform/connectors/documents/descriptors";
import { availableIdentityTypeDescriptors } from "@/lib/platform/connectors/identity/descriptors";
import { availableSpendTypeDescriptors } from "@/lib/platform/connectors/spend/descriptors";
import {
	CONNECTOR_SETUP_GUIDES,
	connectorFieldHelpUrl,
	connectorSetupGuideUrl,
} from "@/lib/platform/connectors/setup-guides";
import { VISIBLE_CONNECTOR_TYPES } from "@/lib/platform/connectors/visible-types";

// Every connector form links to its setup guide on the docs site. These checks
// read the docs in this repo so a moved page or renamed heading fails here,
// not as a dead link in front of a customer.

const DOCS_DIR = join(__dirname, "../../../../../../../docs");

/** Every page path listed anywhere in docs.json navigation. */
function navigationPages(): Set<string> {
	const pages = new Set<string>();
	const walk = (node: unknown) => {
		if (Array.isArray(node)) node.forEach(walk);
		else if (node && typeof node === "object") {
			for (const [key, value] of Object.entries(node)) {
				if (key === "pages" && Array.isArray(value)) value.forEach((p) => (typeof p === "string" ? pages.add(p) : walk(p)));
				else walk(value);
			}
		}
	};
	walk(JSON.parse(readFileSync(join(DOCS_DIR, "docs.json"), "utf8")));
	return pages;
}

/** Heading anchors the docs site generates: lower case, punctuation dropped, spaces to hyphens. */
function slugify(heading: string): string {
	return heading
		.replace(/`([^`]*)`/g, "$1")
		.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
		.toLowerCase()
		.trim()
		.replace(/[^a-z0-9\s-]/g, "")
		.replace(/\s/g, "-");
}

function headingAnchors(page: string): string[] {
	const source = readFileSync(join(DOCS_DIR, `${page}.mdx`), "utf8");
	const anchors: string[] = [];
	let inFence = false;
	for (const line of source.split("\n")) {
		if (/^\s*```/.test(line)) inFence = !inFence;
		const match = !inFence && /^(#{2,4})\s+(.+?)\s*#*\s*$/.exec(line);
		if (match) anchors.push(slugify(match[2]));
	}
	return anchors;
}

describe("connector setup guides", () => {
	const pages = navigationPages();
	const messages = getMessage();

	it.each([...VISIBLE_CONNECTOR_TYPES])("%s has a setup guide", (type) => {
		expect(CONNECTOR_SETUP_GUIDES[type]).toBeDefined();
		expect(connectorSetupGuideUrl(type)).toMatch(new RegExp(`^${DOCS_BASE_URL}/latest/`));
	});

	it.each([...VISIBLE_CONNECTOR_TYPES])("%s has a 3-5 item checklist", (type) => {
		const needs = messages.CONNECTOR_SETUP_NEEDS[type];
		expect(needs?.length).toBeGreaterThanOrEqual(3);
		expect(needs?.length).toBeLessThanOrEqual(5);
		for (const need of needs) expect(need.trim().length).toBeGreaterThan(0);
	});

	it.each(Object.entries(CONNECTOR_SETUP_GUIDES))("%s links to an existing docs page and anchor", (_type, guide) => {
		expect(existsSync(join(DOCS_DIR, `${guide.page}.mdx`))).toBe(true);
		expect(pages.has(guide.page)).toBe(true);
		const anchors = headingAnchors(guide.page);
		expect(anchors).toContain(guide.anchor);
		for (const anchor of Object.values(guide.fields || {})) expect(anchors).toContain(anchor);
	});

	it("anchors are unique on each page so a link lands on one heading", () => {
		for (const page of Array.from(new Set(Object.values(CONNECTOR_SETUP_GUIDES).map((g) => g.page)))) {
			const anchors = headingAnchors(page);
			const wanted = Object.values(CONNECTOR_SETUP_GUIDES)
				.filter((g) => g.page === page)
				.flatMap((g) => [g.anchor, ...Object.values(g.fields || {})]);
			for (const anchor of Array.from(new Set(wanted))) expect(anchors.filter((a) => a === anchor)).toHaveLength(1);
		}
	});

	it("field help links name fields the connector form actually has", () => {
		const descriptors = [
			...availableIdentityTypeDescriptors(),
			...availableSpendTypeDescriptors(),
			...availableDocumentTypeDescriptors(),
			// SHIELD: cost per end customer.
			...availableBillingTypeDescriptors(),
		];
		for (const [type, guide] of Object.entries(CONNECTOR_SETUP_GUIDES)) {
			if (!guide.fields) continue;
			const descriptor = descriptors.find((d) => d.type === type);
			const keys = new Set((descriptor?.configFields || []).map((f) => f.key));
			for (const field of Object.keys(guide.fields)) expect({ type, field, present: keys.has(field) }).toEqual({ type, field, present: true });
		}
	});

	it("builds the field help link from the guide page and the field's anchor", () => {
		expect(connectorFieldHelpUrl("entra_id", "includeIntune")).toBe(
			`${DOCS_BASE_URL}/latest/shield360/connectors/identity#entra-id-intune-permission`
		);
		expect(connectorFieldHelpUrl("entra_id", "syncHours")).toBeUndefined();
		expect(connectorSetupGuideUrl("not-a-connector")).toBeUndefined();
		expect(connectorSetupGuideUrl(undefined)).toBeUndefined();
	});

	it("the connectors overview links every connector guide page", () => {
		const overview = readFileSync(join(DOCS_DIR, "latest/shield360/connectors/overview.mdx"), "utf8");
		for (const page of Array.from(new Set(Object.values(CONNECTOR_SETUP_GUIDES).map((g) => g.page)))) {
			expect(overview).toContain(`/${page}`);
		}
	});
});
