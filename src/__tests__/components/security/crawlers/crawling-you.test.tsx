/**
 * @jest-environment jsdom
 *
 * SHIELD: crawler handling — "Who's crawling you": rows with verified and
 * spoofed badges, and every number opens the raw requests behind it.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import getMessage from "@/constants/messages";

jest.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
jest.mock("@/components/(playground)/workspaces/use-workspace-href", () => ({ useWorkspaceHref: () => (h: string) => h }));

import CrawlingYou from "@/components/(playground)/security/crawlers/crawling-you";
import { CrawlerBadge } from "@/components/(playground)/security/crawlers/crawler-badge";

const m = getMessage();
const calls: string[] = [];
const reply = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

beforeEach(() => {
	calls.length = 0;
	global.fetch = jest.fn(async (url: string) => {
		calls.push(url);
		if (url.startsWith("/api/edge/crawlers/traffic"))
			return reply({
					rows: [
						{ name: "googlebot", state: "verified", category: "search_crawler", requests: 120, bytes: 4096, blocked: 2, paths: ["/", "/blog"], networks: 3, verifiedBy: "ip-ranges" },
						{ name: "googlebot", state: "spoofed", category: "fake_crawler", requests: 9, bytes: 0, blocked: 9, paths: ["/wp-admin"], networks: 1, verifiedBy: "reverse-dns" },
					],
				});
		return reply({ rows: [{ time: "2026-11-21 11:00:00", traceId: "abc", spanId: "def", method: "GET", path: "/wp-admin", status: 403, blocked: true, findings: ["crawler.category"], name: "googlebot", state: "spoofed", category: "fake_crawler", verifiedBy: "", network: "192.0.2.0/24", route: "web", bytes: 0, requestId: "" }] });
	}) as unknown as typeof fetch;
});

it("shows verified and spoofed crawlers and drills to the raw requests", async () => {
	render(<CrawlingYou />);
	expect(await screen.findByText("Verified crawler: Googlebot")).toBeInTheDocument();
	expect(screen.getByText("Spoofed: claims Googlebot")).toBeInTheDocument();
	fireEvent.click(screen.getByRole("button", { name: m.CRAWL_OPEN_BLOCKED(9) }));
	await waitFor(() => expect(calls.some((u) => u.startsWith("/api/edge/crawlers/requests") && u.includes("state=spoofed") && u.includes("blocked=1") && u.includes("name=googlebot"))).toBe(true));
	expect(await screen.findByRole("link", { name: m.CRAWL_OPEN_TRACE })).toHaveAttribute("href", expect.stringContaining("/telemetry/traces/def"));
});

it("opens the requests behind a crawler's name, its category and each of its paths", async () => {
	render(<CrawlingYou />);
	await screen.findByText("Verified crawler: Googlebot");
	const opened = (pred: (u: string) => boolean) => waitFor(() => expect(calls.some((u) => u.startsWith("/api/edge/crawlers/requests") && pred(u))).toBe(true));
	fireEvent.click(screen.getAllByRole("button", { name: m.CRAWL_OPEN_PATH("/blog") })[0]);
	await opened((u) => u.includes("path=%2Fblog") && u.includes("name=googlebot") && u.includes("state=verified"));
	fireEvent.click(screen.getAllByRole("button", { name: m.CRAWL_OPEN_CATEGORY(m.CRAWL_CATEGORY_LABELS.search_crawler) })[0]);
	await opened((u) => u.includes("category=search_crawler") && !u.includes("name="));
	fireEvent.click(screen.getAllByRole("button", { name: m.CRAWL_OPEN_CRAWLER("googlebot") })[1]);
	await opened((u) => u.includes("state=spoofed") && !u.includes("path="));
});

it("marks a spoofed crawler as a threat and a verified one with a check", () => {
	const { rerender } = render(<CrawlerBadge badge={{ name: "gptbot", state: "verified" }} />);
	expect(screen.getByText("Verified AI crawler: GPTBot")).toBeInTheDocument();
	expect(screen.getByLabelText(m.CRAWL_STATE_LABELS.verified)).toBeInTheDocument();
	rerender(<CrawlerBadge badge={{ name: "gptbot", state: "spoofed" }} />);
	expect(screen.getByText(m.CRAWL_STATE_LABELS.spoofed)).toBeInTheDocument();
});
