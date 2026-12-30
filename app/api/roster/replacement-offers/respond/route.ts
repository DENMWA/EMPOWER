export function GET() {
  return new Response("This cover link is no longer active. Contact your roster coordinator.", {
    status: 410,
    headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" }
  });
}

export const POST = GET;
