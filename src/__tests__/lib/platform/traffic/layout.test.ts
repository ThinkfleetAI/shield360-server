import { edgeWidth, hubLayout, layoutBounds, nodeRadius, ringsLayout } from "@/lib/platform/traffic/layout";

describe("hubLayout", () => {
	it("puts the hub in the middle and every target on one ring", () => {
		const p = hubLayout("self", [
			{ id: "tool:b", kind: "tool", sortKey: "b" },
			{ id: "model:a", kind: "model", sortKey: "a" },
			{ id: "tool:a", kind: "tool", sortKey: "a" },
		]);
		expect(p.get("self")).toMatchObject({ x: 0, y: 0 });
		const r = ["tool:b", "model:a", "tool:a"].map((id) => Math.hypot(p.get(id)!.x, p.get(id)!.y));
		expect(new Set(r.map((v) => v.toFixed(3))).size).toBe(1);
		// Models come first, at twelve o'clock.
		expect(p.get("model:a")!.y).toBeLessThan(0);
		expect(Math.abs(p.get("model:a")!.x)).toBeLessThan(1e-9);
	});

	it("is deterministic regardless of input order", () => {
		const targets = [
			{ id: "host:x", kind: "host" as const, sortKey: "x" },
			{ id: "tool:y", kind: "tool" as const, sortKey: "y" },
		];
		const a = hubLayout("self", targets);
		const b = hubLayout("self", [...targets].reverse());
		expect(Object.fromEntries(a)).toEqual(Object.fromEntries(b));
	});
});

describe("ringsLayout", () => {
	it("puts agents inside targets", () => {
		const p = ringsLayout(
			[
				{ id: "a1", group: "p1", sortKey: "a" },
				{ id: "a2", group: "p2", sortKey: "b" },
			],
			[{ id: "model:m", kind: "model", sortKey: "m" }]
		);
		const agentR = Math.hypot(p.get("a1")!.x, p.get("a1")!.y);
		const targetR = Math.hypot(p.get("model:m")!.x, p.get("model:m")!.y);
		expect(targetR).toBeGreaterThan(agentR);
	});

	it("centers a lone agent", () => {
		expect(ringsLayout([{ id: "a", group: "g", sortKey: "a" }], []).get("a")).toMatchObject({ x: 0, y: 0 });
	});
});

describe("sizes", () => {
	it("scale with traffic and stay bounded", () => {
		expect(edgeWidth(0, 10)).toBe(1);
		expect(edgeWidth(10, 10)).toBeCloseTo(6);
		expect(nodeRadius(100, 100)).toBe(22);
		expect(nodeRadius(0, 100)).toBe(12);
		expect(layoutBounds(new Map()).width).toBeGreaterThan(0);
	});
});

describe("fanoutLayout", () => {
	it("fans branches out beyond their parent, and leaves beyond their branch", () => {
		const { fanoutLayout } = jest.requireActual("@/lib/platform/traffic/layout");
		const base = new Map([["tool:Bash", { x: 300, y: 0, angle: 0 }]]);
		const p = fanoutLayout(base, [
			{ id: "b1", parentId: "tool:Bash", level: 1, sortKey: "git" },
			{ id: "b2", parentId: "tool:Bash", level: 1, sortKey: "npm" },
			{ id: "l1", parentId: "b1", level: 2, sortKey: "git status" },
		]);
		const r = (id: string) => Math.hypot(p.get(id)!.x, p.get(id)!.y);
		expect(r("b1")).toBeGreaterThan(300);
		expect(r("l1")).toBeGreaterThan(r("b1"));
		// Either side of the parent's direction.
		expect(Math.sign(p.get("b1")!.y)).toBe(-Math.sign(p.get("b2")!.y));
		expect(p.get("tool:Bash")).toEqual({ x: 300, y: 0, angle: 0 });
	});
});
