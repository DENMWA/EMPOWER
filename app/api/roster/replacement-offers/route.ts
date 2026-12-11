import { NextResponse } from "next/server";

// Old offers did not identify a worker slot or require the worker's session.
export function POST() {
  return NextResponse.json({ error: "Legacy cover offers are retired. Open the roster to manage cover." }, { status: 410 });
}
