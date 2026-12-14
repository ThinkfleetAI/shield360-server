"use client";

// SHIELD: trusted device keys (cli/internal/edge/devices.go) — a route's
// device mode in the Edge WAF settings, and the paths Required covers.

import { useEffect, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import getMessage from "@/constants/messages";
import { EDGE_DEVICE_MODES, type EdgeDeviceMode, type EdgeWafRouteSettings } from "@/lib/platform/edge/waf-settings";

const MUTED = "text-xs text-stone-500 dark:text-stone-400";
const SELECT = "flex h-9 w-full rounded-md border border-stone-200 bg-transparent px-3 text-sm dark:border-stone-800";

const toPaths = (text: string) =>
	text
		.split(/[\s,]+/)
		.map((s) => s.trim())
		.filter(Boolean);

export default function EdgeDeviceControls({
	id,
	value,
	onChange,
	disabled,
}: {
	id: string;
	value: EdgeWafRouteSettings;
	onChange: (v: EdgeWafRouteSettings) => void;
	disabled: boolean;
}) {
	const m = getMessage();
	const mode = value.devices ?? null;
	const joined = (value.devicePaths ?? []).join(", ");
	const [text, setText] = useState(joined);
	useEffect(() => setText(joined), [joined]);
	return (
		<>
			<div className="space-y-1.5 sm:col-span-3">
				<Label htmlFor={`${id}-devices`}>{m.EDGE_DEVICES}</Label>
				<select
					id={`${id}-devices`}
					className={`${SELECT} sm:max-w-xs`}
					disabled={disabled}
					aria-describedby={`${id}-devices-hint`}
					value={mode ?? ""}
					onChange={(e) => {
						const next = e.target.value === "" ? null : (e.target.value as EdgeDeviceMode);
						onChange({ ...value, devices: next, devicePaths: next === "required" ? (value.devicePaths ?? null) : null });
					}}
				>
					<option value="">{m.EDGE_WAF_FROM_FILE}</option>
					{EDGE_DEVICE_MODES.map((d) => (
						<option key={d} value={d}>
							{m.EDGE_DEVICES_MODES[d]}
						</option>
					))}
				</select>
				<p id={`${id}-devices-hint`} className={MUTED}>
					{m.EDGE_DEVICES_HINT}
				</p>
			</div>
			{mode === "required" ? (
				<div className="space-y-1.5 sm:col-span-3">
					<Label htmlFor={`${id}-device-paths`}>{m.EDGE_DEVICE_PATHS}</Label>
					<Input
						id={`${id}-device-paths`}
						className="sm:max-w-md"
						disabled={disabled}
						aria-describedby={`${id}-device-paths-hint`}
						placeholder={m.EDGE_DEVICE_PATHS_PLACEHOLDER}
						value={text}
						onChange={(e) => setText(e.target.value)}
						onBlur={() => {
							const paths = toPaths(text);
							onChange({ ...value, devicePaths: paths.length ? paths : null });
						}}
					/>
					<p id={`${id}-device-paths-hint`} className={MUTED}>
						{m.EDGE_DEVICE_PATHS_HINT}
					</p>
				</div>
			) : null}
		</>
	);
}
