export async function readNdisPricingPages<T>(
  readPage: (offset: number, limit: number) => Promise<{ data: T[] | null; error: string }>
): Promise<{ data: T[] | null; error: string }> {
  const limit = 500;
  const rows: T[] = [];
  // Continue until an empty page so a server-side row limit below ours cannot truncate a catalogue.
  for (let page = 0; page < 200; page++) {
    const result = await readPage(rows.length, limit);
    if (result.error || !result.data) return { data: null, error: result.error || "Catalogue response unavailable." };
    if (!result.data.length) return { data: rows, error: "" };
    rows.push(...result.data);
  }
  return { data: null, error: "Catalogue exceeds the supported page count." };
}
