import { createServer, request as forwardRequest } from "node:http";

// Local stand-in for Supabase. The real Next routes and access resolver run unchanged.
const port = 4082;
const appPort = process.env.FINANCE_FIXTURE_APP_PORT || "3003";
const users = {
  "owner@finance.example": { id: "10000000-0000-4000-8000-000000000001", role: "owner" },
  "admin@finance.example": { id: "10000000-0000-4000-8000-000000000002", role: "admin" }
};
const organisation = "20000000-0000-4000-8000-000000000001";
const tokenFor = (email) => `local.${Buffer.from(JSON.stringify({ sub: users[email].id, email, exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.fixture`;
const byToken = new Map();
const records = new Map([
  ["classification:Stripe:cus_fixture", { kind: "classification", service: "Stripe", ref: "cus_fixture", date: "2026-12-01", classification: "external", evidence: "Synthetic external customer" }]
]);
const send = (response, status, payload) => {
  response.writeHead(status, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" });
  response.end(JSON.stringify(payload));
};
const bodyOf = async (request) => {
  let text = "";
  for await (const chunk of request) text += chunk;
  return JSON.parse(text || "{}");
};
const tokenEmail = (request) => {
  const token = (request.headers.authorization || "").replace(/^Bearer /, "");
  return byToken.get(token);
};

const fixture = createServer(async (request, response) => {
  const url = new URL(request.url, `http://127.0.0.1:${port}`);
  if (!url.pathname.startsWith("/auth/v1/") && !url.pathname.startsWith("/rest/v1/")) {
    if (url.pathname === "/fixture-signin") {
      const role = url.searchParams.get("role");
      const email = role === "owner" ? "owner@finance.example" : "admin@finance.example";
      const token = tokenFor(email);
      byToken.set(token, email);
      response.writeHead(302, { Location: `/platform/signin?next=%2Fplatform%2Ffinance#access_token=${token}`, "Cache-Control": "no-store" });
      return response.end();
    }
    const forwarded = forwardRequest(`http://127.0.0.1:${appPort}${url.pathname}${url.search}`, { method: request.method, headers: request.headers }, (upstream) => {
      response.writeHead(upstream.statusCode ?? 502, upstream.headers);
      upstream.pipe(response);
    });
    forwarded.on("error", () => send(response, 502, { error: `Start the local EmpowerNotes server on port ${appPort}.` }));
    return request.pipe(forwarded);
  }
  const resource = url.pathname.replace("/rest/v1/", "");
  const email = tokenEmail(request);
  if (request.method === "OPTIONS") return send(response, 204, {});
  if (url.pathname === "/auth/v1/token") {
    const { email, password } = await bodyOf(request);
    if (!users[email] || password !== "Finance-fixture-2026!") return send(response, 400, { msg: "Invalid credentials" });
    const token = tokenFor(email);
    byToken.set(token, email);
    return send(response, 200, { access_token: token, expires_in: 3600, user: { id: users[email].id, email } });
  }
  if (url.pathname === "/auth/v1/user") return email ? send(response, 200, { id: users[email].id, email }) : send(response, 401, {});
  const findUser = (key) => Object.entries(users).find(([, user]) => user.id === url.searchParams.get(key)?.slice(3));
  if (resource === "users") return send(response, 200, [{ organisation_id: organisation, name: "Fixture user", email: findUser("id")?.[0] }]);
  if (resource === "organisation_memberships") {
    const user = findUser("user_id")?.[1];
    return send(response, 200, user ? [{ id: user.id, organisation_id: organisation, role: user.role, access_status: "active" }] : []);
  }
  if (resource === "organisations") return send(response, 200, [{ id: organisation, name: "Fixture workspace", platform_access_status: "active" }]);
  if (resource.startsWith("platform_finance_") || resource.startsWith("rpc/save_platform_finance")) {
    if (request.headers.authorization !== "Bearer fixture-service") return send(response, 403, {});
    if (resource === "platform_finance_manual") return send(response, 200, [...records.values()].map((record) => ({ record })));
    if (resource === "rpc/save_platform_finance_records") {
      const { finance_actor, finance_entries } = await bodyOf(request);
      if (finance_actor !== users["owner@finance.example"].id) return send(response, 403, {});
      let changed = 0;
      for (const { key, record } of finance_entries) {
        if (JSON.stringify(records.get(key)) !== JSON.stringify(record)) changed += 1;
        records.set(key, record);
      }
      return send(response, 200, changed);
    }
    if (resource === "platform_finance_sync") return send(response, 200, [{
      attempted_at: "2026-12-09T00:00:00Z",
      snapshot: {
        startedAt: "2026-11-01", throughDate: "2026-12-09", lastSuccess: "2026-12-09T00:00:00Z",
        warnings: [], credits: [],
        invoices: [{ id: "in_fixture", payer: "cus_fixture", date: "2026-12-01", amount: 12999, currency: "AUD", gst: 1182, category: "Subscription", recurring: true, status: "paid" }],
        balance: [{ id: "txn_fixture", source: "ch_fixture", payer: "cus_fixture", invoice: "in_fixture", date: "2026-12-01", amount: 12999, fee: 344, net: 12655, type: "charge", currency: "AUD" }],
        payouts: [{ id: "po_fixture", date: "2026-12-07", amount: 12655, currency: "AUD", status: "paid", transactions: ["txn_fixture"] }]
      }, error: ""
    }]);
  }
  return send(response, 200, []);
});
fixture.listen(port, "127.0.0.1", () => console.log(`Finance fixtures on http://127.0.0.1:${port}`));
