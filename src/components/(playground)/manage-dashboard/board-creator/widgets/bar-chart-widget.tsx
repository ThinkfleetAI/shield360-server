import type React from "react";
import {
	BarChart,
	Bar,
	XAxis,
	YAxis,
	CartesianGrid,
	ResponsiveContainer,
	Tooltip,
} from "recharts";
import type { BarChartWidget } from "../types";

/**
 * SHIELD: a category label short enough to sit under its bar. Every label is
 * drawn (interval 0), so ten long ones — people, repository URLs, model ids —
 * ran into each other. A path or URL keeps its last two segments; anything
 * else is cut with an ellipsis. The tooltip still shows the whole value.
 */
export function shortTick(value: unknown, max = 14): string {
	let text = String(value ?? "");
	if (text.includes("/")) text = text.replace(/\/+$/, "").split("/").slice(-2).join("/");
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

interface BarChartProps {
	widget: BarChartWidget;
	data?: any[];
}

const BarChartWidgetComponent: React.FC<BarChartProps> = ({ widget, data }) => {
	const updatedData = data?.map((item) => {
		const yValue = parseFloat(String(item[widget.properties.yAxis] ?? ""));
		return {
			...item,
			[widget.properties.xAxis]: item[widget.properties.xAxis] ?? "",
			[widget.properties.yAxis]: Number.isFinite(yValue) ? yValue : 0,
		};
	}) || [];

	// return null;
	return (
		<div className="flex flex-col h-full relative">
			<ResponsiveContainer width="100%" height="100%">
				{/* noDrill: a saved board widget showing the stored query's rows; the widget's query is edited and run from the board. */}
				<BarChart
					data={updatedData || []}
					margin={{
						top: 20,
						right: 10,
						left: 0,
						bottom: 20,
					}}
				>
					<CartesianGrid strokeDasharray="3 3" stroke="currentColor" strokeOpacity={0.15} />
					<XAxis
						dataKey={widget.properties.xAxis}
						className="text-xs stroke-stone-300"
						stroke="currentColor"
						interval={0}
						minTickGap={8}
						angle={-30}
						textAnchor="end"
						height={48}
						tickFormatter={(value: unknown) => shortTick(value)}
					/>
					<YAxis
						dataKey={widget.properties.yAxis}
						domain={[0, "dataMax + 15"]}
						className="text-xs stroke-stone-300"
						stroke="currentColor"
					/>
					<Tooltip
						cursor={{ fill: 'transparent' }}
						labelClassName="text-xs text-stone-900 dark:text-stone-300"
						wrapperClassName="bg-stone-200 dark:bg-stone-800 rounded-md"
						contentStyle={{
							backgroundColor: '', border: 'none', boxShadow: 'none',
							fontWeight: 'bold'
						}}
					/>
					<Bar dataKey={widget.properties.yAxis} fill={widget.properties.color} />
				</BarChart>
			</ResponsiveContainer>
		</div>
	);
};

export default BarChartWidgetComponent;
