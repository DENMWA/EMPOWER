import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";

const require = createRequire(import.meta.url);
function load(file, dependencies = {}) {
  const exports = {};
  const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function("exports", "require", js)(exports, (path) => dependencies[path] || require(path));
  return exports;
}

const uuid = (value) => `10000000-0000-4000-8000-${String(value).padStart(12,"0")}`;
const tenant = uuid(1), worker = uuid(2);
const api = (method = "GET", params = "", body) => new Request(`http://localhost/api/roster/smart-fill${params}`, {
  method, ...(body ? { headers: { "Content-Type":"application/json" }, body: JSON.stringify(body) } : {})
});

test("Smart Fill API denies unsigned requests, isolates the pilot, and separates reads from booking", async () => {
  const calls = [];
  let enabled = true, hasScheduling = false;
  let ready = false;
  const deliveries = [];
  let context = null;
  const route = load("app/api/roster/smart-fill/route.ts", {
    "@/lib/security/server-access": { verifyServerAccess: async () => hasScheduling ?
      { allowed:true, organisationId: tenant, userId: worker } : { allowed:false, status:403, reason:"Admin only" } },
    "@/lib/security/user-access-context": { resolveUserAccessContext: async () => ({ context, status:401, error:"Sign in" }) },
    "@/lib/smart-fill/resend": { smartFillEmailReady: () => ready, dispatchSmartFillEmails: async (...args) => { deliveries.push(args); return { ran:true, submitted:1 }; } },
    "@/lib/smart-fill/server": { smartFillPilot: () => enabled ? tenant : "", pilotIdPattern:/^[0-9a-f-]{36}$/, smartFillEmailTransport: () => "resend",
      smartFillCommand: async (...args) => { calls.push(args); return args[2] === "admin" ? { enabled:true, houseId:"house", workers:[] } : { ok:true }; } }
  });
  assert.equal((await route.GET(api())).status,401);
  assert.equal((await route.POST(api("POST","",{action:"accept",offerId:uuid(3)}))).status,401);
  assert.equal(calls.length,0);
  context = { organisationId:uuid(99), userId:worker, activeHouseIds:["house"] };
  assert.deepEqual(await (await route.GET(api())).json(),{enabled:false});
  assert.equal(calls.length,0);
  context.organisationId = tenant;
  assert.equal((await route.GET(api())).status,200);
  assert.equal(calls.at(-1)[2],"staff");
  assert.equal((await route.POST(api("POST","",{action:"manual",slotId:uuid(3),workerId:worker,reviewed:true}))).status,403);
  hasScheduling = true;
  assert.equal((await route.POST(api("POST","",{action:"email",batchId:uuid(3),slotIds:[uuid(4)]}))).status,400);
  context.activeHouseIds = ["other-house"];
  assert.equal((await route.POST(api("POST","",{action:"manual",slotId:uuid(3),workerId:worker,reviewed:true}))).status,403);
  assert.equal((await route.POST(api("POST","",{action:"accept",offerId:uuid(3),workerId:uuid(99)}))).status,200);
  assert.equal(calls.at(-1)[1],worker,"acceptance uses the signed-in actor, not the submitted worker");
  assert.deepEqual(calls.map((call)=>call[2]),["staff","admin","accept"]);
  const approved = {action:"email",batchId:uuid(5),slotIds:[uuid(6)],reviewed:true};
  assert.equal((await route.POST(api("POST","",approved))).status,403);
  context.activeHouseIds=["house"];
  assert.equal((await route.POST(api("POST","",approved))).status,503);
  assert.equal(calls.filter((call)=>call[2]==="email").length,0);
  ready = true;
  assert.equal((await route.POST(api("POST","",{...approved,action:"preview"}))).status,200);
  assert.equal(deliveries.length,0,"preview cannot send");
  assert.equal((await route.POST(api("POST","",approved))).status,200);
  assert.deepEqual(deliveries,[[tenant,approved.batchId]]);
  assert.equal((await route.GET(api())).headers.get("cache-control"),"private, no-store");
  enabled = false;
  assert.deepEqual(await (await route.GET(api())).json(),{enabled:false});
});

test("Smart Fill pilot cannot use a different database or production", (t) => {
  const keys = ["SMART_FILL_MODE","VERCEL_ENV","SMART_FILL_PILOT_ORG_ID","SMART_FILL_PILOT_SUPABASE_URL","NEXT_PUBLIC_SUPABASE_URL"];
  const original = keys.map((key)=>[key,process.env[key]]);
  t.after(()=>{ for (const [key,value] of original) if(value===undefined) delete process.env[key]; else process.env[key]=value; });
  const { smartFillPilot } = load("lib/smart-fill/server.ts");
  Object.assign(process.env,{ SMART_FILL_MODE:"simulator", VERCEL_ENV:"preview", SMART_FILL_PILOT_ORG_ID:tenant,
    SMART_FILL_PILOT_SUPABASE_URL:"https://staging.example.invalid",NEXT_PUBLIC_SUPABASE_URL:"https://other.example.invalid" });
  assert.equal(smartFillPilot(),"");
  process.env.NEXT_PUBLIC_SUPABASE_URL = process.env.SMART_FILL_PILOT_SUPABASE_URL;
  assert.equal(smartFillPilot(),tenant);
  for (const ref of ["sooqmuxxwlefnmwwplzv","gdufvnhgkqakszvluskz"]) {
    process.env.NEXT_PUBLIC_SUPABASE_URL = process.env.SMART_FILL_PILOT_SUPABASE_URL = `https://${ref}.supabase.co`;
    assert.equal(smartFillPilot(),"");
  }
  process.env.NEXT_PUBLIC_SUPABASE_URL = process.env.SMART_FILL_PILOT_SUPABASE_URL = "https://staging.example.invalid";
  process.env.SMART_FILL_MODE="provider";
  assert.equal(smartFillPilot(),"");
  process.env.SMART_FILL_MODE="simulator";
  process.env.VERCEL_ENV="production";
  assert.equal(smartFillPilot(),"");
});

test("Resend submits one approved email without participant details and never retries an uncertain send", async (t) => {
  const keys = ["VERCEL_ENV","VERCEL_GIT_COMMIT_REF","SMART_FILL_EMAIL_APP_URL","SMART_FILL_EMAIL_TEST_RECIPIENTS","RESEND_API_KEY","RESEND_FROM_EMAIL"];
  const before = keys.map((key)=>[key,process.env[key]]);
  t.after(()=>{for(const [key,value] of before) if(value===undefined) delete process.env[key]; else process.env[key]=value;});
  Object.assign(process.env,{VERCEL_ENV:"preview",VERCEL_GIT_COMMIT_REF:"staging/roster",SMART_FILL_EMAIL_APP_URL:"https://pilot.example.invalid",
    SMART_FILL_EMAIL_TEST_RECIPIENTS:"one@example.invalid,TWO@example.invalid",
    RESEND_API_KEY:"re_test_only",RESEND_FROM_EMAIL:"EmpowerNotes <invites@example.invalid>"});
  const sample = {id:`email:${uuid(3)}:${uuid(4)}`,to:"one@example.invalid",message:{
    name:"A & B",shifts:[{house:"Pilot <House>",when:"Fri 11 Dec 2026 10:00 - 12:00 Sydney time"}]
  }};
  const next = [sample,{...sample,id:`email:${uuid(3)}:${uuid(5)}`,to:"two@example.invalid"},
    {...sample,id:`email:${uuid(3)}:${uuid(6)}`,to:"outside@example.invalid"}];
  const records = [];
  let transport = "simulator";
  const { dispatchSmartFillEmails } = load("lib/smart-fill/resend.ts", {
    "./server": { smartFillPilot:()=>tenant, smartFillEmailTransport:()=>transport,pilotIdPattern:/^[a-f0-9-]{36}$/,
      smartFillCommand:async(_tenant,actor,action,payload)=>{
        assert.equal(actor,null);
        if(action==="claim_email") return {ok:true,job:next.shift()};
        assert.equal(action,"finish_email"); records.push(payload); return {ok:true};
      } }
  });
  const inputs = [];
  t.mock.method(globalThis,"fetch",async (url,opts)=>{
    assert.equal(url,"https://api.resend.com/emails");
    const mail=JSON.parse(opts.body);
    inputs.push([opts.headers["Idempotency-Key"],mail.to[0]]);
    assert.match(mail.html,/A &amp; B/);
    assert.match(mail.html,/Pilot &lt;House&gt;/);
    assert.match(mail.text,/https:\/\/pilot\.example\.invalid\/my-roster\?cover=1/);
    assert.doesNotMatch(mail.html,/participant|absence|accept\?/i);
    if(mail.to[0]==="two@example.invalid") throw new Error("synthetic connection timeout");
    return Response.json({id:uuid(8)});
  });
  assert.equal((await dispatchSmartFillEmails(tenant)).ran,false);
  transport="resend";
  process.env.VERCEL_ENV="production";
  assert.equal((await dispatchSmartFillEmails(tenant)).ran,false);
  process.env.VERCEL_ENV="preview";
  process.env.VERCEL_GIT_COMMIT_REF="staging/finance";
  assert.equal((await dispatchSmartFillEmails(tenant)).ran,false);
  process.env.VERCEL_GIT_COMMIT_REF="staging/roster";
  assert.deepEqual(await dispatchSmartFillEmails(tenant,uuid(3)),{ran:true,submitted:1});
  assert.deepEqual(await dispatchSmartFillEmails(tenant,uuid(3)),{ran:true,submitted:0});
  assert.equal(inputs.length,2);
  assert.equal(inputs[0][0],sample.id);
  assert.deepEqual(records.map(({status})=>status),["submitted","uncertain","failed"]);
});
