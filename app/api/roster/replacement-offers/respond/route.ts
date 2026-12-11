export function GET() {
  return new Response("This legacy offer is no longer valid. Sign in and open My Roster to view current offers.", {
    status: 410, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" }
  });
}

export const POST = GET;
