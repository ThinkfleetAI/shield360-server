export function calculateSubscriptionSavings(input: { coveredValue: number; seatCost: number }) {
	return input.coveredValue - input.seatCost;
}
