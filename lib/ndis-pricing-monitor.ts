import { createHash, randomUUID } from "node:crypto";
import { DOMParser } from "@xmldom/xmldom";
import { parseNdisCatalogueRows } from "@/lib/ndis-catalogue-parser";
import { readNdisPricingPages } from "@/lib/ndis-pricing-pages";
import { NDIS_REGISTRATION_PRICING_START, ndisRegistrationGroup } from "@/lib/ndis-registration-pricing";

// A changed edition needs fresh review, even if it reuses the same special identifier.
const JANUARY_2027_V13 = "7a973d5786f6a8ca854ed0b16415b28ad93b64356ad9b6d1a21fb193f4b3d7e3";
const OFFICIAL_PAGE = "https://www.ndis.gov.au/providers/pricing-and-payments/pricing/what-support-catalogue";
const CURRENT_CATALOGUE_FALLBACK = "https://www.ndis.gov.au/media/8038/download?attachment";
const ALLOWED_HOSTS = new Set(["www.ndis.gov.au", "ndis.gov.au"]);
const browserHeaders = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36",
  "Accept-Language": "en-AU,en;q=0.9"
};

type DbConfig = { url: string; serviceKey: string };
type SupportItem = Record<string, unknown>;

export async function checkOfficialNdisPricing(config: DbConfig) {
  const checkedAt = new Date().toISOString();
  const pageResponse = await fetch(OFFICIAL_PAGE, { cache: "no-store", headers: { ...browserHeaders, Accept: "text/html,application/xhtml+xml" }, redirect: "follow" });
  const html = pageResponse.ok ? await pageResponse.text() : "";
  const links = extractOfficialLinks(html);
  const preferred = links.find((link) => /\.csv(?:$|\?)/i.test(link)) || links.find((link) => /\.xlsx(?:$|\?)/i.test(link)) || links[0] || CURRENT_CATALOGUE_FALLBACK;
  const pageChecksum = sha256(Buffer.from(html || preferred));
  const previous = await getMonitor(config);

  if (!preferred) {
    return saveMonitor(config, { checkedAt, pageChecksum, status: "review_required", alertStatus: "open", detail: "The official page changed or contains no downloadable catalogue. Review the source page before publishing prices.", detectedDownloadUrl: null, detectedFilename: null, detectedChecksum: null, draftVersionId: null });
  }
  const sourceUrl = new URL(preferred);
  if (!ALLOWED_HOSTS.has(sourceUrl.hostname.toLowerCase())) throw new Error("The detected pricing file is not hosted on an approved NDIS domain.");
  const fileResponse = await fetch(sourceUrl, { cache: "no-store", headers: { ...browserHeaders, Accept: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv;q=0.9,*/*;q=0.8", Referer: OFFICIAL_PAGE }, redirect: "follow" });
  if (!fileResponse.ok) {
    return saveMonitor(config, {
      checkedAt,
      pageChecksum,
      status: "review_required",
      alertStatus: "open",
      detail: `The NDIA download blocked the automated check (HTTP ${fileResponse.status}). Download the official catalogue and upload it here for controlled review.`,
      detectedDownloadUrl: sourceUrl.toString(),
      detectedFilename: null,
      detectedChecksum: null,
      draftVersionId: previous?.draft_version_id || null
    });
  }
  const source = Buffer.from(await fileResponse.arrayBuffer());
  const checksum = sha256(source);
  const filename = getOfficialFilename(fileResponse, sourceUrl);
  if (previous?.detected_checksum === checksum && (previous.draft_version_id || previous.published_version_id)) {
    return saveMonitor(config, { checkedAt, pageChecksum, status: previous.status || "current", alertStatus: previous.alert_status || "none", detail: "No new official pricing file detected.", detectedDownloadUrl: sourceUrl.toString(), detectedFilename: filename, detectedChecksum: checksum, draftVersionId: previous.draft_version_id || null });
  }
  if (!/\.(csv|xlsx)$/i.test(filename)) {
    return saveMonitor(config, { checkedAt, pageChecksum, status: "review_required", alertStatus: "open", detail: `${filename} is not a supported NDIS catalogue format. Review the official source before publishing.`, detectedDownloadUrl: sourceUrl.toString(), detectedFilename: filename, detectedChecksum: checksum, draftVersionId: null });
  }

  // A financial year or page update date is not the effective date of a revision.
  const effectiveFrom = filename.match(/\b(20\d{2}-\d{2}-\d{2})\b/)?.[1];
  if (!effectiveFrom || !isEffectiveDate(effectiveFrom)) {
    return saveMonitor(config, { checkedAt, pageChecksum, status: "review_required", alertStatus: "open", detail: "A catalogue was detected. Confirm the effective date in the official pricing schedule, then upload it for review.", detectedDownloadUrl: sourceUrl.toString(), detectedFilename: filename, detectedChecksum: checksum, draftVersionId: null });
  }
  const imported = await importCatalogueDraft(config, source, filename, sourceUrl.toString(), effectiveFrom);
  await createDiff(config, imported.versionId);
  return saveMonitor(config, { checkedAt, pageChecksum, status: "draft_ready", alertStatus: "open", detail: `${imported.itemCount} official price rows imported as a draft. ${imported.reviewNotice}Review the comparison before publishing.`, detectedDownloadUrl: sourceUrl.toString(), detectedFilename: filename, detectedChecksum: checksum, draftVersionId: imported.versionId });
}

export async function importOfficialNdisPricingUpload(config: DbConfig, file: File, effectiveFrom: string) {
  if (!/\.(csv|xlsx)$/i.test(file.name)) throw new Error("Choose the official NDIS Support Catalogue XLSX or CSV file.");
  if (!isEffectiveDate(effectiveFrom)) throw new Error("Enter the catalogue effective date.");
  if (file.size > 20 * 1024 * 1024) throw new Error("The catalogue must be smaller than 20 MB.");
  const source = Buffer.from(await file.arrayBuffer());
  const checksum = sha256(source);
  const previous = await getMonitor(config);
  if (previous?.detected_checksum === checksum && (previous.draft_version_id || previous.published_version_id)) {
    return saveMonitor(config, {
      checkedAt: new Date().toISOString(),
      pageChecksum: previous.page_checksum || sha256(Buffer.from(OFFICIAL_PAGE)),
      status: previous.status || "current",
      alertStatus: previous.alert_status || "none",
      detail: "The relayed official catalogue matches the version already held by EmpowerNotes. No duplicate draft was created.",
      detectedDownloadUrl: OFFICIAL_PAGE,
      detectedFilename: file.name,
      detectedChecksum: checksum,
      draftVersionId: previous.draft_version_id || null
    });
  }
  const sourceUrl = `${OFFICIAL_PAGE}#owner-upload`;
  const imported = await importCatalogueDraft(config, source, file.name, sourceUrl, effectiveFrom);
  await createDiff(config, imported.versionId);
  return saveMonitor(config, {
    checkedAt: new Date().toISOString(),
    pageChecksum: sha256(Buffer.from(OFFICIAL_PAGE)),
    status: "draft_ready",
    alertStatus: "open",
    detail: `${imported.itemCount} official price rows imported as a draft from the owner-supplied NDIA catalogue. ${imported.reviewNotice}Review the comparison before publishing.`,
    detectedDownloadUrl: OFFICIAL_PAGE,
    detectedFilename: file.name,
    detectedChecksum: checksum,
    draftVersionId: imported.versionId
  });
}

export async function publishPlatformNdisPricing(config: DbConfig, versionId: string, userId: string) {
  const response = await fetch(`${config.url}/rest/v1/rpc/publish_platform_ndis_pricing`, {
    method: "POST",
    headers: dbHeaders(config),
    body: JSON.stringify({ pricing_draft_id: versionId, reviewer_id: userId })
  });
  if (!response.ok) {
    const result = await response.json().catch(() => null) as { code?: string; message?: string } | null;
    throw new Error(result?.code === "22023" && result.message ? result.message : "The catalogue could not be published. Check the NDIS pricing history migration and try again.");
  }
  return { ok: true, versionId };
}

export async function getNdisPricingMonitorState(config: DbConfig) {
  const headers = dbHeaders(config);
  const [monitorResponse, versionsResponse, diffsResponse] = await Promise.all([
    fetch(`${config.url}/rest/v1/ndis_pricing_source_monitors?id=eq.official-ndis&select=*`, { headers, cache: "no-store" }),
    fetch(`${config.url}/rest/v1/ndis_pricing_versions?organisation_id=is.null&select=id,version_name,effective_from,effective_to,status,source_url,source_filename,imported_at,activated_at&order=imported_at.desc&limit=8`, { headers, cache: "no-store" }),
    fetch(`${config.url}/rest/v1/ndis_pricing_version_diffs?organisation_id=is.null&select=*&order=created_at.desc&limit=8`, { headers, cache: "no-store" })
  ]);
  if (!monitorResponse.ok) throw new Error("Run the central NDIS pricing monitor migration before using this panel.");
  const versions = versionsResponse.ok ? await versionsResponse.json() as Array<{ id: string; status: string }> : [];
  const activeVersion = versions.find((version) => version.status === "active");
  let commonServiceFees: CommonServiceFee[] = [];
  if (activeVersion) {
    commonServiceFees = selectCommonServiceFees(await readSupportItems(config, activeVersion.id));
  }
  return {
    monitor: (await monitorResponse.json() as unknown[])[0] || null,
    versions,
    diffs: diffsResponse.ok ? await diffsResponse.json() : [],
    commonServiceFees
  };
}

type CommonServiceFee = {
  support_item_number: string;
  support_item_name: string;
  support_category: string | null;
  unit_type: string;
  time_band: string | null;
  state_or_region: string | null;
  remote_type: string | null;
  price_limit: number;
};

function selectCommonServiceFees(items: CommonServiceFee[]) {
  const clusters = [
    ["self care", "personal care", "daily personal"],
    ["community participation", "community access", "social and community"],
    ["household tasks", "domestic assistance"],
    ["supported independent living", "shared living"],
    ["transport", "travel"],
    ["development of daily living", "daily living skills"]
  ];
  const selected: CommonServiceFee[] = [];
  for (const terms of clusters) {
    const match = items
      .filter((item) => terms.some((term) => `${item.support_item_name} ${item.support_category || ""}`.toLowerCase().includes(term)))
      .sort((left, right) => commonFeeScore(right) - commonFeeScore(left) || left.support_item_number.localeCompare(right.support_item_number))[0];
    if (match && !selected.some((item) => item.support_item_number === match.support_item_number)) selected.push(match);
  }
  return selected;
}

function commonFeeScore(item: CommonServiceFee) {
  const context = `${item.time_band || ""} ${item.state_or_region || ""} ${item.remote_type || ""}`.toLowerCase();
  return Number(context.includes("weekday")) * 4
    + Number(context.includes("daytime")) * 4
    + Number(context.includes("national")) * 3
    + Number(context.includes("non_remote") || context.includes("non remote")) * 2
    - Number(context.includes("very_remote") || context.includes("very remote")) * 3;
}

function extractOfficialLinks(html: string) {
  if (!html) return [];
  const document = new DOMParser().parseFromString(html, "text/html");
  const links = Array.from(document.getElementsByTagName("a")).flatMap((anchor) => {
    const href = anchor.getAttribute("href") || "";
    const label = anchor.textContent || "";
    return /support catalogue/i.test(`${label} ${href}`) && /(xlsx|csv|\/media\/\d+\/download)/i.test(`${label} ${href}`) ? [href] : [];
  });
  return Array.from(new Set(links.map((href) => new URL(href, OFFICIAL_PAGE).toString())));
}
function getOfficialFilename(response: Response, sourceUrl: URL) { const disposition = response.headers.get("content-disposition") || ""; const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1]; const plain = disposition.match(/filename=["']?([^"';]+)["']?/i)?.[1]; const supplied = encoded ? decodeURIComponent(encoded) : plain; if (supplied && /\.(csv|xlsx)$/i.test(supplied)) return supplied; const pathName = decodeURIComponent(sourceUrl.pathname.split("/").pop() || ""); if (/\.(csv|xlsx)$/i.test(pathName)) return pathName; const now = new Date(); const startYear = now.getUTCMonth() >= 6 ? now.getUTCFullYear() : now.getUTCFullYear() - 1; return `NDIS-Support-Catalogue-${startYear}-${String(startYear + 1).slice(-2)}.xlsx`; }
function isEffectiveDate(value: string) {
  const date = new Date(`${value}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function sha256(value: Buffer) { return createHash("sha256").update(value).digest("hex"); }
function dbHeaders(config: DbConfig) { return { apikey: config.serviceKey, Authorization: `Bearer ${config.serviceKey}`, "Content-Type": "application/json" }; }
async function getMonitor(config: DbConfig) { const response = await fetch(`${config.url}/rest/v1/ndis_pricing_source_monitors?id=eq.official-ndis&select=*`, { headers: dbHeaders(config), cache: "no-store" }); return response.ok ? (await response.json() as any[])[0] : null; }
async function saveMonitor(config: DbConfig, value: any) { const body = { id: "official-ndis", source_url: OFFICIAL_PAGE, last_checked_at: value.checkedAt, page_checksum: value.pageChecksum, status: value.status, alert_status: value.alertStatus, detail: value.detail, detected_download_url: value.detectedDownloadUrl, detected_filename: value.detectedFilename, detected_checksum: value.detectedChecksum, draft_version_id: value.draftVersionId, updated_at: value.checkedAt }; const response = await fetch(`${config.url}/rest/v1/ndis_pricing_source_monitors?on_conflict=id`, { method: "POST", headers: { ...dbHeaders(config), Prefer: "resolution=merge-duplicates,return=representation" }, body: JSON.stringify(body) }); if (!response.ok) throw new Error("The NDIS pricing monitor state could not be saved."); return (await response.json() as unknown[])[0]; }

async function importCatalogueDraft(config: DbConfig, source: Buffer, filename: string, sourceUrl: string, effectiveFrom: string) {
  const versionId = randomUUID();
  const { items, sourceRows, held } = await readOfficialNdisPrices(source, filename, versionId, effectiveFrom);
  const reviewNotice = held.length
    ? "Bereavement (0127) held from billing in all three regions pending special payment review. "
    : "";
  const summary = { rows: items.length, sourceRows, ...(held.length ? { numericPairs: items.length + held.length, held } : {}) };
  const headersDb = dbHeaders(config);
  const importMethod = filename.toLowerCase().endsWith(".xlsx") ? "automatic_official_ndis_xlsx" : "automatic_official_ndis_csv";
  const version = await fetch(`${config.url}/rest/v1/ndis_pricing_versions`, { method: "POST", headers: headersDb, body: JSON.stringify({ id: versionId, organisation_id: null, version_name: `Official NDIS pricing effective ${effectiveFrom}`, effective_from: effectiveFrom, source_name: "National Disability Insurance Agency", source_url: sourceUrl, source_filename: filename, import_method: importMethod, checksum: sha256(source), status: "draft", import_summary: summary, validation_warnings: ["Developer review and explicit publication are required.", reviewNotice.trim()].filter(Boolean) }) });
  if (!version.ok) throw new Error("The platform pricing draft could not be saved.");
  for (let i = 0; i < items.length; i += 500) { const response = await fetch(`${config.url}/rest/v1/ndis_support_items`, { method: "POST", headers: headersDb, body: JSON.stringify(items.slice(i, i + 500)) }); if (!response.ok) throw new Error("The platform support prices could not be saved."); }
  const completed = await fetch(`${config.url}/rest/v1/ndis_pricing_import_jobs`, { method: "POST", headers: headersDb, body: JSON.stringify({ organisation_id: null, import_method: importMethod, source_url: sourceUrl, source_filename: filename, status: "completed", started_at: new Date().toISOString(), completed_at: new Date().toISOString(), result_pricing_version_id: versionId }) });
  if (!completed.ok) throw new Error("The catalogue rows were saved, but the import could not be marked complete.");
  return { versionId, itemCount: items.length, reviewNotice };
}
async function readSupportItems(config: DbConfig, versionId: string) {
  const headers = dbHeaders(config);
  const result = await readNdisPricingPages(async (offset, limit) => {
    const response = await fetch(`${config.url}/rest/v1/ndis_support_items?pricing_version_id=eq.${encodeURIComponent(versionId)}&price_limit=gt.0&select=support_item_number,support_item_name,support_category,unit_type,time_band,state_or_region,remote_type,price_limit&order=id.asc&offset=${offset}&limit=${limit}`, { headers, cache: "no-store" });
    return response.ok ? { data: await response.json() as CommonServiceFee[], error: "" } : { data: null, error: "The catalogue rows could not be read." };
  });
  if (!result.data) throw new Error(result.error);
  return result.data;
}

async function createDiff(config: DbConfig, draftId: string) {
  const headers = dbHeaders(config);
  const activeResponse = await fetch(`${config.url}/rest/v1/ndis_pricing_versions?organisation_id=is.null&status=eq.active&select=id&order=effective_from.desc&limit=1`, { headers, cache: "no-store" });
  if (!activeResponse.ok) throw new Error("The previous catalogue could not be read for comparison.");
  const [active] = await activeResponse.json() as Array<{ id: string }>;
  const [draft, previous] = await Promise.all([readSupportItems(config, draftId), active ? readSupportItems(config, active.id) : []]);
  const key = (item: CommonServiceFee) => [item.support_item_number, item.state_or_region || "", item.remote_type || ""].join("|");
  const oldMap = new Map(previous.map((item) => [key(item), item]));
  const draftMap = new Map(draft.map((item) => [key(item), item]));
  const matched = [...draftMap].flatMap(([id, item]) => {
    const before = oldMap.get(id);
    return before ? [{ before, item }] : [];
  });
  const saved = await fetch(`${config.url}/rest/v1/ndis_pricing_version_diffs`, { method: "POST", headers, body: JSON.stringify({
    organisation_id: null, draft_pricing_version_id: draftId, compared_against_version_id: active?.id || null,
    new_items_count: [...draftMap.keys()].filter((id) => !oldMap.has(id)).length,
    removed_items_count: [...oldMap.keys()].filter((id) => !draftMap.has(id)).length,
    changed_price_count: matched.filter(({ before, item }) => Number(before.price_limit) !== Number(item.price_limit)).length,
    changed_name_count: matched.filter(({ before, item }) => before.support_item_name !== item.support_item_name).length,
    changed_category_count: matched.filter(({ before, item }) => before.support_category !== item.support_category).length,
    diff_summary: { draftRows: draft.length, activeRows: previous.length }
  }) });
  if (!saved.ok) throw new Error("The catalogue comparison could not be saved.");
}

export async function readOfficialNdisPrices(source: Buffer, filename: string, versionId: string, effectiveFrom: string) {
  if (!isEffectiveDate(effectiveFrom)) throw new Error("Enter the catalogue effective date.");
  const numericCells = new WeakMap<string[], Set<number>>();
  const rows = await parseNdisCatalogueRows(source, filename, numericCells);
  const headers = rows[0]?.map((value) => value.replace(/^\uFEFF/, "").toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim()) || [];
  const column = (...labels: string[]) => headers.findIndex((header) => labels.includes(header));
  const code = column("support item number", "support item ref", "support item code", "item number");
  const name = column("support item name", "support item description", "item name");
  const unit = column("unit", "unit type", "unit of measure");
  const category = column("support category name", "support category");
  const registration = column("registration group name", "registration group");
  const start = column("start date", "effective from");
  const end = column("end date", "effective to");
  const quote = column("quote", "quote required", "quotable");
  const itemType = column("type", "support item type");
  const timeBand = column("time band");
  const splitColumns = ["national", "remote", "very remote"].map((band) => ({
    band, registered: column(`${band} registered`, `registered ${band}`),
    unregistered: column(`${band} unregistered`, `unregistered ${band}`)
  }));
  const hasSplitHeaders = headers.some((label) => /\b(?:unregistered|registered)\b/.test(label) && /\b(?:national|remote|price|maximum)\b/.test(label));
  const useRegistrationPricing = effectiveFrom >= NDIS_REGISTRATION_PRICING_START;
  if (hasSplitHeaders && (!useRegistrationPricing || splitColumns.some(({ registered, unregistered }) => registered < 0 || unregistered < 0))) {
    throw new Error("The catalogue provider registration rates are incomplete or use an unverified format.");
  }
  if (useRegistrationPricing && !hasSplitHeaders) {
    throw new Error("January pricing requires the official catalogue with separate registered and unregistered price columns.");
  }
  const priceColumns = headers.flatMap((label, index) => {
    if (!/\b(?:price limit|maximum price|national|remote|nsw|vic|qld|wa|sa|tas|act|nt)\b/.test(label)
      || /\b(?:unregistered|registered|description|notes|type)\b/.test(label)) return [];
    const region = label.match(/\b(nsw|vic|qld|wa|sa|tas|act|nt)\b/)?.[0].toUpperCase()
      || (label.includes("national") ? "National" : null);
    const remoteType = /\bvery remote\b/.test(label) ? "very_remote" : /\bremote\b/.test(label) && !/\bnon remote\b/.test(label) ? "remote" : "non_remote";
    return [{ index, label, region, remoteType }];
  });
  if (code < 0 || name < 0 || unit < 0 || (!priceColumns.length && !hasSplitHeaders)) throw new Error("The official catalogue format changed and needs developer review.");
  const cell = (row: string[], index: number) => (row[index] || "").trim();
  function readLimit(row: string[], index: number) {
    const value = cell(row, index);
    if (numericCells.get(row)?.has(index)) {
      // Excel can serialize a cent value a few floating-point steps off its decimal value.
      if (!/^\d+(?:\.\d+)?$/.test(value)) return null;
      const price = Number(value);
      const cents = Math.round(price * 100);
      const tolerance = Math.min(1e-9, 4 * Number.EPSILON * price);
      return Number.isSafeInteger(cents) && cents > 0 && Math.abs(price - cents / 100) <= tolerance ? cents / 100 : null;
    }
    if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(value)) return null;
    const price = Number(value.replace(/[$,]/g, ""));
    return Number.isFinite(price) && price > 0 ? price : null;
  }
  const held: { identifier: string; group: string; unit: string; region: string; registered: number; unregistered: string; status: string }[] = [];
  const januaryEdition = useRegistrationPricing && sha256(source) === JANUARY_2027_V13;
  const groupNumber = column("registration group number");
  const items = rows.slice(1).flatMap((row) => {
    if (!cell(row, code) || !cell(row, name) || /^(y|yes|true)$/i.test(cell(row, quote)) || /quotable/i.test(cell(row, itemType))) return [];
    const rowStart = catalogueDate(cell(row, start));
    const rowEnd = catalogueDate(cell(row, end));
    const effectiveStart = rowStart && rowStart > effectiveFrom ? rowStart : effectiveFrom;
    if (rowEnd && rowEnd < effectiveStart) return [];
    const unitCode = cell(row, unit);
    const units: Record<string, string> = { H: "hour", E: "each", D: "day", WK: "week", MON: "month", YR: "year" };
    const makeItem = (column: { region: string | null; remoteType: string; label: string }, price: number, registrationPricing?: Record<string, unknown>) => ({
        id: randomUUID(), pricing_version_id: versionId, support_item_number: cell(row, code), support_item_name: cell(row, name),
        support_category: cell(row, category) || null, registration_group: cell(row, registration) || null, unit_type: units[unitCode] || unitCode || "each",
        time_band: cell(row, timeBand) || null, state_or_region: column.region, remote_type: column.remoteType,
        price_limit: Math.round(price * 100) / 100, gst_code: "GST-free", effective_from: effectiveStart, effective_to: rowEnd,
        metadata: { source: "official-ndis-monitor", sourcePriceColumn: column.label, ...(registrationPricing ? { registrationPricing } : {}) }
    });
    if (useRegistrationPricing) {
      // Keep special payments in the reviewed import record only, never in selectable support items.
      if (cell(row, code) === "Bereavement") {
        if (!januaryEdition || effectiveFrom !== "2027-01-01" || cell(row, groupNumber) !== "0127" || unitCode !== "MON"
          || !splitColumns.every(({ registered, unregistered }) => readLimit(row, registered) === 104.45 && cell(row, unregistered) === "N/A")) {
          throw new Error("Unverified Bereavement payment. Review the official workbook and eligibility rules.");
        }
        for (const { band, registered, unregistered } of splitColumns) {
          held.push({ identifier: cell(row, code), group: cell(row, groupNumber), unit: unitCode, region: band,
            registered: readLimit(row, registered)!, unregistered: cell(row, unregistered), status: "held_for_special_payment_review" });
        }
        return [];
      }
      // These four supports have no published cap. Never create an automatic rate or unit.
      if (/^01_82[12]_0138_1_1(?:_ADL)?$/.test(cell(row, code))
        && splitColumns.every(({ registered, unregistered }) => !cell(row, registered) && /^N\/A$/i.test(cell(row, unregistered)))
        && priceColumns.every(({ index }) => !cell(row, index))) return [];
      return splitColumns.flatMap(({ band, registered, unregistered }) => {
        const high = cell(row, registered);
        const low = cell(row, unregistered);
        const shared = priceColumns.filter((column) => column.label === band || column.label === `${band} price limit`)
          .map((column) => readLimit(row, column.index)).filter((rate) => rate !== null);
        const column = { region: band === "national" ? "National" : null, remoteType: band === "national" ? "non_remote" : band.replace(" ", "_"), label: headers[registered] };
        if (!high && !low && shared.length === 1) return [makeItem(column, shared[0], { kind: "common" })];
        if (!high && !low) return [];
        if (/^n\/?a$/i.test(high) && /^n\/?a$/i.test(low)) return [];
        const registeredLimit = readLimit(row, registered);
        const unregisteredLimit = readLimit(row, unregistered);
        if (registeredLimit === null || (unregisteredLimit === null && !/^n\/?a$/i.test(low))
          || (unregisteredLimit !== null && unregisteredLimit > registeredLimit) || shared.some((rate) => rate !== registeredLimit)) {
          throw new Error(`Unclear January registration rates for ${cell(row, code)} (${band}). Review the official source.`);
        }
        return [makeItem(column, registeredLimit, unregisteredLimit === registeredLimit
          ? { kind: "common" } : { kind: "differentiated", unregisteredLimit })];
      });
    }
    return priceColumns.flatMap((column) => {
      const price = Number(cell(row, column.index).replace(/[$,\s]/g, ""));
      if (!Number.isFinite(price) || price <= 0) return [];
      return [makeItem(column, price)];
    });
  });
  if (!items.length) throw new Error("No positive support prices were found in the official catalogue.");
  if (useRegistrationPricing) {
    if (januaryEdition && (held.length !== 3 || items.length !== 2373 || rows.length - 1 !== 998)) {
      throw new Error("January v1.3 source counts changed. Review the complete workbook.");
    }
    if (items.some((item) => !/^\d{2}_\d+_\d{4}_\d+_\d+(?:_[A-Za-z0-9]+)*$/.test(item.support_item_number)
      || ("registrationPricing" in item.metadata && (item.metadata.registrationPricing as Record<string, unknown>).kind === "differentiated"
        && !ndisRegistrationGroup(item.support_item_number)))) {
      throw new Error("Unknown January support identifier. Review the official source.");
    }
    const keys = items.map((item) => `${item.support_item_number}|${item.remote_type}`);
    if (new Set(keys).size !== keys.length) throw new Error("January catalogue contains ambiguous duplicate support prices.");
  }
  return { items, sourceRows: rows.length - 1, held };
}

function catalogueDate(value: string) {
  if (!value || /^(?:3999|9999)-?12-?31$/.test(value)) return null;
  const date = value.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
  if (!isEffectiveDate(date)) throw new Error("A catalogue item has an unrecognised date. Review the file before importing.");
  return date;
}

