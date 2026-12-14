#!/usr/bin/env node
// SHIELD: CI runs Jest in shards (`--shard=i/n`), each writing its own
// coverage/coverage-final.json. This merges them into the one report the run
// would have produced unsharded: coverage/coverage-summary.json plus a text
// summary on stdout, and fails when any total is below the threshold.
//
//   node scripts/merge-coverage.js <dir-with-shard-jsons> [threshold]
//
// Run from src/client: the merged report is written to ./coverage.
//
// The istanbul libraries are the ones Jest itself reports with, so the
// numbers match a single `jest --coverage` run.
const fs = require('node:fs');
const path = require('node:path');
const libCoverage = require('istanbul-lib-coverage');
const libReport = require('istanbul-lib-report');
const reports = require('istanbul-reports');

const [inputDir, thresholdArg] = process.argv.slice(2);
if (!inputDir) {
  console.error('usage: merge-coverage.js <dir> [threshold]');
  process.exit(2);
}
const threshold = Number(thresholdArg ?? 80);

const files = [];
(function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name === 'coverage-final.json') files.push(full);
  }
})(inputDir);

if (files.length === 0) {
  console.error(`No coverage-final.json under ${inputDir}.`);
  process.exit(1);
}

const map = libCoverage.createCoverageMap({});
for (const file of files) {
  map.merge(JSON.parse(fs.readFileSync(file, 'utf8')));
}

const outDir = path.resolve('coverage');
fs.mkdirSync(outDir, { recursive: true });
const context = libReport.createContext({ dir: outDir, coverageMap: map });
reports.create('json-summary').execute(context);
reports.create('text-summary').execute(context);

const total = map.getCoverageSummary().toJSON();
const lowest = Math.min(
  total.statements.pct,
  total.branches.pct,
  total.functions.pct,
  total.lines.pct
);
console.log(`Merged ${files.length} shard report(s); lowest total ${lowest}%.`);

// On GitHub Actions, the totals go on the run's summary page as well.
if (process.env.GITHUB_STEP_SUMMARY) {
  const row = (key) =>
    `| ${key[0].toUpperCase()}${key.slice(1)} | ${total[key].pct}% | ${total[key].covered}/${total[key].total} |`;
  const lines = [
    '## Jest coverage',
    '',
    '| Metric | Coverage | Covered |',
    '| --- | --- | --- |',
    ...['statements', 'branches', 'functions', 'lines'].map(row),
    '',
    `Merged from ${files.length} shard(s). The run fails below ${threshold}% on any metric.`,
    '',
  ];
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n'));
}
if (lowest < threshold) {
  console.error(`Coverage ${lowest}% is below the required ${threshold}%.`);
  process.exit(1);
}
