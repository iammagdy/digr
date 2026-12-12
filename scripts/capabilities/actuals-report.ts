import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { actualsReport, renderActualsReport, type ActualCallRow } from "../../src/lib/treg/actualsReport";

/**
 * DT-20261212-catalog-cost-drift F7: `tsx scripts/capabilities/actuals-report.ts --in <export.json> [--label <text>] [--out <file.md>]`. Reads a read-only export (a JSON array of calls, or `{ "rows": [...] }`)
 * and prints the actual-vs-estimate report. No database access, no network, no write except `--out`.
 */
export function main(argv: string[]): number {
  const { values } = parseArgs({ args: argv, options: { in: { type: "string" }, label: { type: "string" }, out: { type: "string" } } });
  if (!values.in) throw new Error("provide --in <export.json>");
  const parsed: unknown = JSON.parse(readFileSync(path.resolve(values.in), "utf8"));
  const rows = Array.isArray(parsed) ? parsed : (parsed as { rows?: unknown })?.rows;
  if (!Array.isArray(rows)) throw new Error("the export must be a JSON array of calls or { \"rows\": [...] }");
  const rendered = renderActualsReport(actualsReport(rows as ActualCallRow[]), values.label ?? path.basename(values.in));
  if (values.out) writeFileSync(path.resolve(values.out), rendered);
  else process.stdout.write(rendered);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    process.exitCode = 1;
  }
}
