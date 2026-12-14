/**
 * @jest-environment node
 *
 * SHIELD: the Microsoft 365 Copilot connector form links to its own setup
 * guide, and each field's help link lands on the step that explains it: the
 * app registration, the secret, the seat price and one section per switch
 * with its exact permission. (The general check in
 * connectors/setup-guides.test.ts covers every connector the same way.)
 */
import { readFileSync } from "fs";
import { join } from "path";
import { DOCS_BASE_URL } from "@/constants/documentation-links";
import { availableSpendTypeDescriptors } from "@/lib/platform/connectors/spend/descriptors";
import { CONNECTOR_SETUP_GUIDES, connectorFieldHelpUrl, connectorSetupGuideUrl } from "@/lib/platform/connectors/setup-guides";
import { M365_COPILOT_PERMISSIONS } from "@/lib/platform/m365-copilot/constants";

const DOCS = join(__dirname, "../../../../../../../docs");
const page = readFileSync(join(DOCS, "latest/shield360/connectors/m365-copilot.mdx"), "utf8");
const anchors = page
	.split("\n")
	.map((line) => /^#{2,4}\s+(.+?)\s*$/.exec(line)?.[1])
	.filter((h): h is string => !!h)
	.map((h) => h.toLowerCase().replace(/[^a-z0-9\s-]/g, "").replace(/\s/g, "-"));

describe("Microsoft 365 Copilot setup guide", () => {
	it("is its own docs page, listed in the navigation and the connectors overview", () => {
		expect(connectorSetupGuideUrl("m365_copilot")).toBe(`${DOCS_BASE_URL}/latest/shield360/connectors/m365-copilot#set-up-microsoft-365-copilot`);
		expect(readFileSync(join(DOCS, "docs.json"), "utf8")).toContain('"latest/shield360/connectors/m365-copilot"');
		expect(readFileSync(join(DOCS, "latest/shield360/connectors/overview.mdx"), "utf8")).toContain("/latest/shield360/connectors/m365-copilot");
	});

	it("has every anchor the form links to, for fields the form has", () => {
		const guide = CONNECTOR_SETUP_GUIDES.m365_copilot;
		const fields = new Set(availableSpendTypeDescriptors().find((d) => d.type === "m365_copilot")!.configFields.map((f) => f.key));
		expect(anchors).toContain(guide.anchor);
		for (const [field, anchor] of Object.entries(guide.fields!)) {
			expect(fields.has(field)).toBe(true);
			expect(anchors).toContain(anchor);
			expect(connectorFieldHelpUrl("m365_copilot", field)).toBe(`${DOCS_BASE_URL}/latest/shield360/connectors/m365-copilot#${anchor}`);
		}
		for (const step of ["permissions-for-each-part", "grant-admin-consent", "licensing-caveats"]) expect(anchors).toContain(step);
	});

	it("names the exact permission for each part, and says interaction content is off by default", () => {
		for (const permission of [...M365_COPILOT_PERMISSIONS.licences, ...M365_COPILOT_PERMISSIONS.usageReports, ...M365_COPILOT_PERMISSIONS.interactionHistory, "ActivityFeed.Read"]) {
			expect(page).toContain(`\`${permission}\``);
		}
		expect(page).toMatch(/adminconsent\?client_id=/);
		expect(page).toMatch(/Prompt and response text\n\nOff by default/);
	});
});
