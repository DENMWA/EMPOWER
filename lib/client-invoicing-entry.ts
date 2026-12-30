export type ClientInvoicingEntry = { clientId: string; view: "invoice" | "agreement" };

export function getClientInvoicingEntry(query: { clientId?: string | string[]; view?: string | string[] }): ClientInvoicingEntry | undefined {
  if (query.clientId === undefined) return undefined;
  return { clientId: typeof query.clientId === "string" ? query.clientId : "",
    view: query.view === "agreement" ? "agreement" : "invoice" };
}

export function clientInvoicingHref(clientId: string, view: ClientInvoicingEntry["view"] = "invoice") {
  const query = new URLSearchParams({ clientId });
  if (view === "agreement") query.set("view", view);
  return `/admin/billing?${query}`;
}

export function selectInvoicingClient<T extends { id: string }>(clients: readonly T[], selectedId: string, entry?: ClientInvoicingEntry) {
  return entry ? clients.find((client) => client.id === entry.clientId)
    : clients.find((client) => client.id === selectedId) || clients[0];
}

export function selectInvoicingServices<T extends { id: string; participantId: string }>(
  services: readonly T[], selected: Record<string, boolean>, clientId: string | undefined
) {
  return Object.fromEntries(services.filter((service) => service.participantId === clientId && selected[service.id])
    .map((service) => [service.id, true]));
}

export function clientInvoicingPilotEnabled(env: NodeJS.ProcessEnv) {
  return env.VERCEL_ENV === "preview" && env.VERCEL_GIT_COMMIT_REF === "staging/roster";
}

export function nextClientInvoiceNumber(prefix: string, last?: string) {
  const suffix = last && last.startsWith(prefix) ? last.slice(prefix.length) : last ? "" : "00000";
  if (!/^\d{5}$/.test(suffix) || Number(suffix) >= 99999) throw new Error("The invoice numbering sequence needs review.");
  return `${prefix}${String(Number(suffix) + 1).padStart(5, "0")}`;
}

