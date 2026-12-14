/** @type {import('next').NextConfig} */
const contentSecurityPolicy = [
	"default-src 'self'",
	"base-uri 'self'",
	"object-src 'none'",
	"frame-ancestors 'none'",
	"form-action 'self'",
	"img-src 'self' data: blob: https:",
	"font-src 'self' data:",
	"style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net",
	"script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net",
	"worker-src 'self' blob:",
	"connect-src 'self' https: wss:",
].join("; ");

// SHIELD: Shield360 for Microsoft 365. The Office add-in's static pages
// (public/office-addin, built from /office-addin) are framed by Office on the
// web, so they cannot carry `frame-ancestors 'none'` or X-Frame-Options: DENY.
// They may be framed only by Microsoft 365's own origins, and they load
// Office.js from Microsoft's CDN. Everything else keeps the policy above.
const OFFICE_ADDIN_FRAME_ANCESTORS = [
	"'self'",
	"https://*.officeapps.live.com",
	"https://*.office.com",
	"https://*.office365.com",
	"https://*.microsoft365.com",
	"https://*.cloud.microsoft",
	"https://*.sharepoint.com",
	"https://*.outlook.com",
	"https://*.live.com",
];
const officeAddinContentSecurityPolicy = [
	"default-src 'self'",
	"base-uri 'self'",
	"object-src 'none'",
	`frame-ancestors ${OFFICE_ADDIN_FRAME_ANCESTORS.join(" ")}`,
	"form-action 'self'",
	"img-src 'self' data: https:",
	"font-src 'self' data:",
	"style-src 'self' 'unsafe-inline'",
	"script-src 'self' https://appsforoffice.microsoft.com",
	"frame-src 'self' https:",
	"connect-src 'self' https:",
].join("; ");

// SHIELD: security — browsers that reached the app over HTTPS keep to HTTPS
// for a year. Ignored on plain HTTP, so a self-hosted install without TLS is
// unaffected.
const STRICT_TRANSPORT_SECURITY = "max-age=31536000; includeSubDomains";

const nextConfig = {
	output: "standalone",
	poweredByHeader: false,
	transpilePackages: [
		"@openplait/adapter-clickhouse",
		"@openplait/adapter-jaeger",
		"@openplait/adapter-loki",
		"@openplait/adapter-prometheus",
		"@openplait/adapter-tempo",
		"@openplait/adapter-sdk",
		"@openplait/core",
		"@openplait/runtime",
	],
	images: {
		// SHIELD: the image optimizer (/_next/image) stays off even on the patched
		// Next.js line: it has had repeated unauthenticated RCE and DoS advisories
		// (AVIF, SVG input), and nothing here needs it. With this set the route
		// answers 404 and next/image serves the source file as is.
		unoptimized: true,
		remotePatterns: [
			{
				protocol: "https",
				hostname: "raw.githubusercontent.com",
			},
		],
	},
	reactStrictMode: false,
	// SHIELD: CI's image builds set SHIELD360_SKIP_BUILD_CHECKS=1 (src/Dockerfile
	// build arg): the same commit's type check and lint already run in CI /
	// Shield360 (Check / Types and lint), which a deploy waits for, and here
	// they cost ~4 minutes of the image build. Every other build still checks.
	typescript: { ignoreBuildErrors: process.env.SHIELD360_SKIP_BUILD_CHECKS === "1" },
	eslint: { ignoreDuringBuilds: process.env.SHIELD360_SKIP_BUILD_CHECKS === "1" },
	// SHIELD: Next.js 15 — instrumentation.ts is stable (no flag), and the
	// external server packages option left experimental.
	// Cloud SDKs for external secrets stores. Loaded from node_modules at
	// run time rather than bundled: they resolve credential providers and
	// native pieces dynamically, which bundling breaks.
	serverExternalPackages: [
		"@aws-sdk/client-secrets-manager",
		"@aws-sdk/credential-providers",
		"@azure/identity",
		"@azure/keyvault-secrets",
		"google-auth-library",
		// SHIELD: alert email (SES in hosted deployments, SMTP when self-hosted).
		"@aws-sdk/client-sesv2",
		"nodemailer",
	],
	// SHIELD: WAF & RASP — old links to the Edge tab of Deployment. Next keeps the
	// query string, so ?tab=edge opens the Edge instances tab there.
	async redirects() {
		return [
			{
				source: "/settings/collection",
				has: [{ type: "query", key: "tab", value: "edge" }],
				destination: "/waf-rasp",
				permanent: false,
			},
		];
	},
	async headers() {
		return [
			{
				// SHIELD: every path except the Office add-in's (see above).
				source: "/:path((?!office-addin(?:/|$)).*)",
				headers: [
					{
						key: "Strict-Transport-Security",
						value: STRICT_TRANSPORT_SECURITY,
					},
					{
						key: "X-Content-Type-Options",
						value: "nosniff",
					},
					{
						key: "X-Frame-Options",
						value: "DENY",
					},
					{
						key: "Referrer-Policy",
						value: "strict-origin-when-cross-origin",
					},
					{
						key: "Permissions-Policy",
						value: "camera=(), microphone=(), geolocation=()",
					},
					{
						key: "X-XSS-Protection",
						value: "1; mode=block",
					},
					{
						key: "Content-Security-Policy",
						value: contentSecurityPolicy,
					},
				],
			},
			{
				// SHIELD: Shield360 for Microsoft 365 — framed by Office only.
				source: "/office-addin/:path*",
				headers: [
					{ key: "Strict-Transport-Security", value: STRICT_TRANSPORT_SECURITY },
					{ key: "X-Content-Type-Options", value: "nosniff" },
					{ key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
					{ key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
					{ key: "Content-Security-Policy", value: officeAddinContentSecurityPolicy },
				],
			},
		];
	},
};

module.exports = nextConfig;
