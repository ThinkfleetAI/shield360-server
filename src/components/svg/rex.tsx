/** Rex, the AI assistant: a friendly robot, drawn in the current text colour. */
export default function Rex({ className = "" }: { className?: string }) {
	return (
		<svg
			xmlns="http://www.w3.org/2000/svg"
			width={40}
			height={40}
			viewBox="0 0 64 64"
			fill="none"
			stroke="currentColor"
			strokeWidth={3.5}
			strokeLinecap="round"
			strokeLinejoin="round"
			className={`${className} external-icon-svg`}
			aria-hidden="true"
		>
			{/* antenna */}
			<line x1="32" y1="6" x2="32" y2="15" />
			<circle cx="32" cy="5" r="2.5" fill="currentColor" stroke="none" />
			{/* head */}
			<rect x="12" y="15" width="40" height="31" rx="9" />
			{/* ears */}
			<path d="M12 27H8.5a2.5 2.5 0 0 0-2.5 2.5v5a2.5 2.5 0 0 0 2.5 2.5H12" />
			<path d="M52 27h3.5a2.5 2.5 0 0 1 2.5 2.5v5a2.5 2.5 0 0 1-2.5 2.5H52" />
			{/* eyes */}
			<circle cx="24" cy="29" r="3.5" fill="currentColor" stroke="none" />
			<circle cx="40" cy="29" r="3.5" fill="currentColor" stroke="none" />
			{/* smile */}
			<path d="M25 37.5c4 3 10 3 14 0" />
			{/* body */}
			<path d="M22 46v4a4 4 0 0 0 4 4h12a4 4 0 0 0 4-4v-4" />
			<line x1="32" y1="54" x2="32" y2="59" />
			<line x1="24" y1="59" x2="40" y2="59" />
		</svg>
	);
}
