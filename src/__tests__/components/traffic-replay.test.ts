import { countEdges, upperBound, type ReplayEvent } from "@/components/(playground)/traffic/use-replay";

const events: ReplayEvent[] = [
	{ t: 1, edge: "a", error: false },
	{ t: 2, edge: "b", error: true },
	{ t: 2, edge: "a", error: false },
	{ t: 5, edge: "a", error: true },
];

describe("replay helpers", () => {
	it("finds how many calls have played by a time", () => {
		expect(upperBound(events, 0)).toBe(0);
		expect(upperBound(events, 2)).toBe(3);
		expect(upperBound(events, 4)).toBe(3);
		expect(upperBound(events, 99)).toBe(4);
	});

	it("counts calls and errors per edge so far", () => {
		const counts = countEdges(events, 3);
		expect(counts.get("a")).toEqual({ calls: 2, errors: 0 });
		expect(counts.get("b")).toEqual({ calls: 1, errors: 1 });
		expect(countEdges(events, 4).get("a")).toEqual({ calls: 3, errors: 1 });
	});
});
