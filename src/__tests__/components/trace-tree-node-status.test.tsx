/**
 * @jest-environment jsdom
 *
 * Failed spans in the trace tree are marked with the list's error colour, so
 * a failed child is visible without opening every span.
 */
import { render, screen } from "@testing-library/react";
import TreeNode from "@/components/(playground)/request/components/tree-node";
import { RequestProvider } from "@/components/(playground)/request/request-context";
import getMessage from "@/constants/messages";

const messages = getMessage();

const span = (SpanId: string, SpanName: string, StatusCode: string, StatusMessage = "") => ({
	SpanId,
	SpanName,
	StatusCode,
	StatusMessage,
	Duration: 300_000_000,
});

it("marks failed spans, whichever spelling the exporter used, and leaves the rest alone", () => {
	render(
		<RequestProvider syncUrl={false}>
			<TreeNode
				level={0}
				span={{
					...span("root", "rag pipeline", "STATUS_CODE_OK"),
					children: [
						span("c1", "rate limited call", "STATUS_CODE_ERROR", "rate limited"),
						span("c2", "timed out call", "Error", "timeout"),
						span("c3", "fine call", "STATUS_CODE_OK"),
					],
				} as never}
			/>
		</RequestProvider>
	);

	const failed = screen.getAllByLabelText(messages.TRACE_TREE_SPAN_FAILED);
	expect(failed).toHaveLength(2);
	expect(screen.getByText("rate limited call")).toHaveClass("text-rose-700", "dark:text-rose-300");
	expect(screen.getByText("timed out call")).toHaveClass("text-rose-700");
	expect(screen.getByText("fine call")).not.toHaveClass("text-rose-700");
	expect(screen.getByText("rag pipeline")).not.toHaveClass("text-rose-700");
	expect(screen.getByTitle(/rate limited call[\s\S]*rate limited/)).toBeInTheDocument();
});
