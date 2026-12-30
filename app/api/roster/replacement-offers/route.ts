export function POST() {
  return Response.json({ error: "Cover is assigned manually from the roster." }, {
    status: 410,
    headers: { "Cache-Control": "no-store" }
  });
}
