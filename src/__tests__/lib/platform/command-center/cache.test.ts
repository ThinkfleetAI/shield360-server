import { cached, clearCommandCenterCache, forget } from "@/lib/platform/command-center/cache";

const flush = () => new Promise((r) => setImmediate(r));

beforeEach(() => clearCommandCenterCache());

describe("command center cache", () => {
	it("serves a fresh entry without reading again", async () => {
		const read = jest.fn().mockResolvedValue(1);
		await cached("k", 1000, read, 0);
		expect(await cached("k", 1000, read, 500)).toBe(1);
		expect(read).toHaveBeenCalledTimes(1);
	});

	it("without a stale window, an expired entry is read again and waited for", async () => {
		const read = jest.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(2);
		await cached("k", 1000, read, 0);
		expect(await cached("k", 1000, read, 1500)).toBe(2);
	});

	it("within the stale window, serves the last value at once and refreshes once behind it", async () => {
		const read = jest.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(2);
		await cached("k", 1000, read, 0, 10_000);
		const first = cached("k", 1000, read, 1500, 10_000);
		const second = cached("k", 1000, read, 1600, 10_000);
		expect(await first).toBe(1);
		expect(await second).toBe(1);
		expect(read).toHaveBeenCalledTimes(2);
		await flush();
		expect(await cached("k", 1000, read, Date.now(), 10_000)).toBe(2);
	});

	it("keeps the last good value when a refresh fails, and tries again later", async () => {
		const read = jest.fn().mockResolvedValueOnce(1).mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce(3);
		await cached("k", 1000, read, 0, 10_000);
		expect(await cached("k", 1000, read, 1500, 10_000)).toBe(1);
		await flush();
		expect(await cached("k", 1000, read, 1700, 10_000)).toBe(1);
		expect(read).toHaveBeenCalledTimes(3);
	});

	it("past the stale window, waits for a new read", async () => {
		const read = jest.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(2);
		await cached("k", 1000, read, 0, 10_000);
		expect(await cached("k", 1000, read, 20_000, 10_000)).toBe(2);
	});

	it("does not keep a refresh that finishes after the entry was forgotten", async () => {
		let resolve!: (v: number) => void;
		const read = jest.fn().mockResolvedValueOnce(1).mockReturnValueOnce(new Promise<number>((r) => (resolve = r))).mockResolvedValueOnce(3);
		await cached("tenant:k", 1000, read, 0, 10_000);
		expect(await cached("tenant:k", 1000, read, 1500, 10_000)).toBe(1);
		forget("tenant:");
		resolve(2);
		await flush();
		expect(await cached("tenant:k", 1000, read, 1600, 10_000)).toBe(3);
	});

	it("does not keep a failed first read", async () => {
		const read = jest.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce(2);
		await expect(cached("k", 1000, read, 0, 10_000)).rejects.toThrow("down");
		await flush();
		expect(await cached("k", 1000, read, 10, 10_000)).toBe(2);
	});

	it("with failMs, remembers a failed read for that long instead of reading again", async () => {
		const read = jest.fn().mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce(2);
		await expect(cached("k", 1000, read, 0, 10_000, 5000)).rejects.toThrow("timeout");
		await flush();
		await expect(cached("k", 1000, read, 4000, 10_000, 5000)).rejects.toThrow("timeout");
		expect(read).toHaveBeenCalledTimes(1);
		expect(await cached("k", 1000, read, 6000, 10_000, 5000)).toBe(2);
		expect(read).toHaveBeenCalledTimes(2);
	});

	it("turns a read that throws at once into a rejection", async () => {
		const read = jest.fn(() => {
			throw new Error("bad");
		});
		await expect(cached("k", 1000, read, 0)).rejects.toThrow("bad");
	});
});
