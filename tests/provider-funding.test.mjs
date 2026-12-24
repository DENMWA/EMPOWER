import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";

const require=createRequire(import.meta.url);
function moduleFrom(path, mocks={}) {
  const src=readFileSync(new URL("../"+path,import.meta.url),"utf8");
  const js=ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const exports={};
  new Function("exports","require",js)(exports,(k)=>mocks[k]??require(k));
  return exports;
}
const {projectFunding,sydneyDay}=moduleFrom("lib/provider-funding.ts");
const allocation={id:"a",agreement_item_id:"hourly",period_start:"2031-01-01",period_end:"2031-01-14",amount_cents:30000,
  forecast_rate_cents:10000,required_minutes:240,agreed_minutes:120,interval_days:7,agreement_active:true,adjustments:[]};
const start=(day,h)=>day+"T"+h+":00:00+11:00";
const service=(id,day,status)=>({id,day,status,allocation_id:"a",start:start(day,"10"),end:start(day,"12"),
  actual_start:status==="completed"?start(day,"10"):null,actual_end:status==="completed"?start(day,"12"):null,verified:status==="completed"});

test("funding forecasts replace part of delivered exposure with an invoice and retain a care gap",()=>{
  const part={id:"invoice-line",shift_id:"done",agreement_item_id:"hourly",service_day:"2031-01-03",amount_cents:10000};
  const inputs={allocations:[allocation,{...allocation,id:"b",period_start:"2031-01-15",period_end:"2031-01-28"}],
    shifts:[service("done","2031-01-03","completed"),service("missed","2031-01-04","cancelled"),service("future","2031-01-09","scheduled")],
    invoices:[part,part],items:[],documents:[],goals:[]};
  const {periods}=projectFunding(inputs,"2031-01-08");
  assert.equal(periods[0].total.invoiced,10000);
  assert.equal(periods[0].total.outstanding,10000);
  assert.equal(periods[0].total.scheduled,20000);
  assert.equal(periods[0].total.committed,0);
  assert.equal(periods[0].total.delivered,120);
  assert.equal(periods[0].total.gap,120);
  assert.equal(periods[0].total.missed,1);
  assert.equal(periods[0].projected,40000);
  assert.equal(periods[0].projectedRemaining,-10000);
  assert.equal(periods[0].exhaustion,"2031-01-09");
  assert.equal(periods[1].total.committed,40000);
  assert.equal(periods[1].allocation,30000,"No assumed rollover");
  assert.equal(periods[0].weekly.reduce((n,w)=>n+w.invoiced,0),10000);
  const ambiguous=projectFunding({...inputs,invoices:[part,{...part,id:"no-link",shift_id:null}]},"2031-01-08");
  assert.equal(ambiguous.unresolvedCents,10000);
  assert.equal(ambiguous.unresolvedInvoices,1);
  assert.equal(ambiguous.periods[0].projected,40000);
  const credit={...part,id:"credit",amount_cents:-2000};
  const after=projectFunding({...inputs,invoices:[part,credit]},"2031-01-08").periods[0];
  assert.equal(after.total.invoiced,8000);
  assert.equal(after.total.outstanding,12000);
  assert.equal(after.projected,40000);
  assert.equal(sydneyDay(new Date("2031-01-07T13:15:00Z")),"2031-01-08");
});
test("funding API refuses production and regular workers before querying the database",async(t)=>{
  const keys=["PROVIDER_FUNDING_PILOT","VERCEL_ENV","VERCEL_GIT_COMMIT_REF","NEXT_PUBLIC_SUPABASE_URL","SUPABASE_SERVICE_ROLE_KEY"];
  const before=Object.fromEntries(keys.map((key)=>[key,process.env[key]]));
  t.after(()=>{for(const key of keys){if(before[key]===undefined) delete process.env[key]; else process.env[key]=before[key];}});
  Object.assign(process.env,{PROVIDER_FUNDING_PILOT:"true",VERCEL_ENV:"production",VERCEL_GIT_COMMIT_REF:"staging/roster",
    NEXT_PUBLIC_SUPABASE_URL:"https://zszaxthnldhxcrutredp.supabase.co",SUPABASE_SERVICE_ROLE_KEY:"fixture"});
  let accessInvoked=0;
  const route=moduleFrom("app/api/admin/funding/route.ts",{
    "next/server":{NextResponse:{json:(data,options)=>Response.json(data,options)}},
    "@/lib/provider-funding":{projectFunding,sydneyDay},
    "@/lib/security/server-access":{verifyServerAccess:async()=>{accessInvoked++;return {allowed:true,role:"support_worker"};}}
  });
  const request=new Request("https://preview.example/api/admin/funding");
  assert.equal((await route.GET(request)).status,404);
  assert.equal(accessInvoked,0);
  process.env.VERCEL_ENV="preview";
  assert.equal((await route.GET(request)).status,403);
  assert.equal(accessInvoked,1);
  process.env.NEXT_PUBLIC_SUPABASE_URL="https://other.supabase.co";
  assert.equal((await route.GET(request)).status,404);
});
