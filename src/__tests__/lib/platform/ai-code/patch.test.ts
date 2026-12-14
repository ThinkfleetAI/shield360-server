import { parsePatch } from "@/lib/platform/ai-code/patch";

const PATCH = `@@ -10,4 +10,5 @@ function load() {
 const rows = [];
-const users = User.objects.all()
+const users = User.objects.all()[:100]
+const page = 100
 return users;
@@ -30,2 +31,2 @@
-old();
+fresh();
\\ No newline at end of file`;

describe("parsePatch", () => {
	it("numbers added and removed lines against the right side of the file", () => {
		const parsed = parsePatch(PATCH);
		expect(parsed.hunks).toHaveLength(2);
		expect(parsed.removed).toEqual([
			{ line: 11, text: "const users = User.objects.all()" },
			{ line: 30, text: "old();" },
		]);
		expect(parsed.added).toEqual([
			{ line: 11, text: "const users = User.objects.all()[:100]" },
			{ line: 12, text: "const page = 100" },
			{ line: 31, text: "fresh();" },
		]);
	});

	it("keeps context lines with both numbers so rules can look around an added line", () => {
		const [hunk] = parsePatch(PATCH).hunks;
		expect(hunk.lines[0]).toEqual({ kind: "context", text: "const rows = [];", oldLine: 10, newLine: 10 });
		expect(hunk.lines[4]).toEqual({ kind: "context", text: "return users;", oldLine: 12, newLine: 13 });
	});

	it("reads nothing from a missing or headerless patch", () => {
		expect(parsePatch(undefined)).toEqual({ hunks: [], added: [], removed: [] });
		expect(parsePatch("+not inside a hunk")).toEqual({ hunks: [], added: [], removed: [] });
	});
});
