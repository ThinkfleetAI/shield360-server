/**
 * @jest-environment node
 *
 * SHIELD: Untitled UI and Shield360 both own `bg-primary`, `text-secondary`, …
 * Shield360 keeps them (its orange brand); Untitled components must name their
 * own tokens (`bg-bg-primary`, `text-text-secondary`, …). The rewrite script
 * does that after `npx untitledui add`, and this suite fails when it was skipped.
 */
const { rewrite, findCollisions, untitledFiles } = require("../../../scripts/untitled-ui-tokens.js");

describe("Untitled UI token rewrite", () => {
	it("rewrites colliding Untitled classes to their own tokens", () => {
		const { out, count } = rewrite(
			'cx("bg-primary text-secondary ring-1 ring-primary border-b border-b-secondary outline-primary", "hover:bg-secondary dark:text-primary/80 bg-primary!")',
		);
		expect(out).toBe(
			'cx("bg-bg-primary text-text-secondary ring-1 ring-border-primary border-b border-b-border-secondary outline-border-primary", "hover:bg-bg-secondary dark:text-text-primary/80 bg-bg-primary!")',
		);
		expect(count).toBe(8);
	});

	it("leaves Untitled tokens that do not collide alone", () => {
		const source =
			'"bg-primary_hover text-secondary_hover bg-primary-solid text-brand-secondary text-fg-error-primary ring-bg-primary bg-bg-primary text-tertiary"';
		expect(rewrite(source)).toEqual({ out: source, count: 0 });
	});

	it("is idempotent", () => {
		const once = rewrite('"bg-primary text-primary"').out;
		expect(rewrite(once)).toEqual({ out: once, count: 0 });
	});

	it("finds the Untitled components in the CLI's default folders", () => {
		expect(untitledFiles()).toEqual(expect.arrayContaining(["src/components/base/buttons/button.tsx"]));
	});

	it("leaves no colliding class in any Untitled component", () => {
		expect(findCollisions()).toEqual([]);
	});
});
