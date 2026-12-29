import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import vm from "node:vm";
import ts from "typescript";

// Emits SQL for the synthetic roster database. Never executes it or uses credentials.
const require = createRequire(import.meta.url);
async function load(path, libraries = {}) {
  const source = await readFile(new URL(`../${path}`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  });
  const exports = {};
  vm.runInNewContext(outputText, { Buffer, exports, require: (name) => libraries[name] ?? require(name) });
  return exports;
}

const [file, operation = "verify", page = "0"] = process.argv.slice(2);
const contents = await readFile(file);
const checksum = crypto.createHash("sha256").update(contents).digest("hex");
assert.equal(checksum, "40bba04fa929034188168811cd52c5203e0bcf7d262a96c4c973b4c74a126fc5", "Use the verified NDIA December 2026 workbook");
const version = "ab21de5b-3a0c-49ca-8916-2f16f0f07702";
const oldVersion = "ab21de5b-3a0c-49ca-8916-2f16f0f07701";
const parser = await load("lib/ndis-catalogue-parser.ts");
const { readOfficialNdisPrices } = await load("lib/ndis-pricing-monitor.ts", {
  "@/lib/ndis-catalogue-parser": parser, "@/lib/ndis-pricing-pages": {}
});
const { items, sourceRows } = await readOfficialNdisPrices(contents, "catalogue.xlsx", version, "2026-12-01");
const changes = new Map([["01_019_0120_1_1", [59.01, 63.42]], ["01_020_0120_1_1", [60.10, 64.59]],
  ["01_004_0107_1_1", [61.16, 65.73]], ["01_016_0104_1_1", [61.16, 65.73]]]);
const samples = items.filter((item) => changes.has(item.support_item_number) && item.state_or_region === "National" && item.remote_type === "non_remote");
assert.equal(samples.length, changes.size);
for (const item of samples) {
  assert.equal(item.price_limit, changes.get(item.support_item_number)[1]);
  assert.equal(item.unit_type, "hour");
}

const source = "https://www.ndis.gov.au/providers/pricing-and-payments/pricing/what-support-catalogue";
const literal = (value) => value == null ? "null" : `'${String(value).replace(/'/g, "''")}'`;
const itemSql = (rows) => {
  const columns = ["pricing_version_id", "support_item_number", "support_item_name", "support_category", "registration_group", "unit_type", "time_band", "state_or_region", "remote_type", "price_limit", "gst_code", "effective_from", "effective_to"];
  const values = rows.map((item) => `(${columns.map((column) => literal(item[column])).join(",")})`).join(",\n");
  return `insert into public.ndis_support_items (${columns.join(",")}) values\n${values};`;
};
const pageSize = 220;
if (operation === "verify") {
  console.log(JSON.stringify({ sourceRows, pricedRows: items.length, pages: Math.ceil(items.length / pageSize), nationalRates: samples.map(({ support_item_number, price_limit }) => [support_item_number, price_limit]) }));
} else if (operation === "seed") {
  console.log(`
insert into public.ndis_pricing_versions (id, version_name, effective_from, status, source_name, source_url, source_filename, import_summary, checksum)
values ('${oldVersion}', 'STAGING fixture only: four historical national rates', '2026-09-24', 'active', 'NDIA notice', 'https://www.ndis.gov.au/news/ndis-price-increase-1-december-2026-gender-based-undervaluation-priority-awards-review', null, '{"rows":4}', null),
       ('${version}', 'NDIA December 2026 (staging validation)', '2026-12-01', 'draft', 'NDIA', '${source}', 'NDIS-Support-Catalogue-2026-27-v1.2_2 (3).xlsx', '{"rows":${items.length},"sourceRows":${sourceRows}}', '${checksum}');
${itemSql(samples.map((item) => ({ ...item, pricing_version_id: oldVersion, price_limit: changes.get(item.support_item_number)[0], effective_from: "2026-09-24" })))}
`);
} else if (operation === "page") {
  assert.match(page, /^\d+$/);
  const rows = items.slice(Number(page) * pageSize, (Number(page) + 1) * pageSize);
  assert.ok(rows.length, "No such page");
  console.log(itemSql(rows));
} else {
  assert.fail("Use verify, seed, or page <number>");
}
