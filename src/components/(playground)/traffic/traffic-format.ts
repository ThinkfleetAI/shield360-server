export function formatCount(n: number): string {
	if (!Number.isFinite(n)) return "0";
	if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
	if (n >= 10_000) return `${(n / 1000).toFixed(1)}k`;
	return Math.round(n).toLocaleString();
}

export function formatMs(ms: number): string {
	if (!Number.isFinite(ms) || ms <= 0) return "0ms";
	if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
	if (ms >= 1) return `${Math.round(ms)}ms`;
	return `${ms.toFixed(2)}ms`;
}

export function formatCost(cost: number): string {
	if (!Number.isFinite(cost) || cost <= 0) return "$0";
	if (cost < 0.01) return `$${cost.toFixed(4)}`;
	return `$${cost.toFixed(2)}`;
}

export function formatTime(ms: number): string {
	return new Date(ms).toLocaleTimeString();
}

export function formatDateTime(ms: number): string {
	return new Date(ms).toLocaleString();
}
