<div align="center">

<img src="public/images/logo.png" alt="Shield360" width="96" height="96" />

# Shield360

### See every dollar you spend on AI — and who spent it.

Shadow-AI discovery, cost attribution, security, and compliance for AI and
applications. The open-source dashboard and API behind the Shield360 platform.

[![License](https://img.shields.io/badge/license-Apache--2.0%20%2B%20Elastic--2.0-2ea44f)](LICENSING.md)
[![Next.js](https://img.shields.io/badge/built%20with-Next.js-black?logo=next.js)](https://nextjs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-blueviolet)](CONTRIBUTING.md)

<br/>

<img src="docs/images/hero.png" alt="Shield360 — every dollar you spend on AI, and who spent it" width="820" />

</div>

---

## What is Shield360?

Shield360 shows **what your organization spends on AI, who is using it, and what
needs attention** — across macOS, Windows and Linux, with no proxy and no root
certificate. It discovers shadow AI, attributes cost to people, teams and tools,
governs how AI agents act, and keeps an audit trail for compliance.

This repository is the **server/console** — a Next.js app backed by SQLite
(Prisma) for application data and ClickHouse for telemetry. The collector, CLI,
SDKs and Edge proxy live in separate repositories under the
[Shield360-AI organization](https://github.com/Shield360-AI).

<div align="center">
<img src="docs/images/screenshot-home.webp" alt="Shield360 home dashboard" width="860" />
</div>

## What it does

<table>
<tr>
<td width="50%" valign="top">

### 💸 AI cost & governance
Attribute every dollar of AI spend to people, teams, tools and models. Compare
what vendors bill against what you actually use, set budgets, and define policies
that decide how AI agents are allowed to act.

</td>
<td width="50%" valign="top">
<img src="docs/images/feature-governance.png" alt="Did your AI policy act?" width="100%" />
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="docs/images/feature-security.png" alt="A known CVE. A planned upgrade." width="100%" />
</td>
<td width="50%" valign="top">

### 🛡️ Security & compliance
Virtual patching for known CVEs, runtime application self-protection (RASP), edge
rules, agent passports, and a full audit log of who changed what, who looked at
what, and who signed in.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 🔒 Data protection
See what your AI traces retain and where sensitive data flows — to the cloud, to
databases, to people, to endpoints. Detect, redact, and report on sensitive data
across every AI interaction.

</td>
<td width="50%" valign="top">
<img src="docs/images/feature-dataprotection.png" alt="What did your AI traces retain?" width="100%" />
</td>
</tr>
</table>

## Quick start

You need [Node 22](.nvmrc), npm, and a reachable ClickHouse instance.

```sh
# 1. Install dependencies
npm ci

# 2. Configure (copy the template and fill in values)
cp .env.example .env.local

# 3. Start ClickHouse (local example)
docker run -d --name clickhouse -p 8123:8123 -p 9000:9000 clickhouse/clickhouse-server

# 4. Create the schema and seed the first administrator
SHIELD360_ADMIN_EMAIL=you@example.com \
SHIELD360_ADMIN_PASSWORD='a-strong-password-12+chars' \
  npx prisma migrate deploy && npx prisma db seed

# 5. Run
npm run dev   # http://localhost:3000
```

Send telemetry in by running the
[Shield360 OpenTelemetry Collector](https://github.com/Shield360-AI/shield360-otelcol)
and pointing your apps or SDKs at it; it writes to the same ClickHouse the server
reads.

### First sign-in

No account ships with the app. The first administrator is either
`SHIELD360_ADMIN_EMAIL` + `SHIELD360_ADMIN_PASSWORD` (12+ characters), created by
`npx prisma db seed` when there are no users yet, or the first account registered
at `/register`. After that, registration is by invitation (Settings → Team).

### Checks

```sh
npm run lint
npm test
npm run build
```

## License

Shield360 is **open core**. Most of this repository is under the **Apache License
2.0**. A small set of enterprise and commercial-core directories are
**source-available** under the **Elastic License 2.0** — the enterprise features
(`src/ee`), self-hosted licensing (`src/lib/licensing`), and the hosted
multi-tenant proxy. See **[LICENSING.md](LICENSING.md)** for exactly what applies
where. In short: read, use, modify and self-host everything for free; you may not
offer the Elastic-licensed parts as a competing managed service or circumvent the
license-key functionality.

## Contributing & security

Contributions are welcome — see **[CONTRIBUTING.md](CONTRIBUTING.md)**. Please
report vulnerabilities privately per **[SECURITY.md](SECURITY.md)**, never in a
public issue.

<div align="center">
<br/>
<sub>Built by <a href="https://github.com/Shield360-AI">ThinkFleet</a> · Apache-2.0 + Elastic License 2.0</sub>
</div>
