import { NextResponse } from "next/server";
import { verifyServerAccess } from "@/lib/security/server-access";
import { projectFunding, sydneyDay, type Inputs } from "@/lib/provider-funding";

export const dynamic = "force-dynamic";
const origin = "https://zszaxthnldhxcrutredp.supabase.co";
const id = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const date = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  Number.isFinite(Date.parse(v)) && new Date(v+"T00:00:00Z").toISOString().slice(0,10)===v;
const respond = (data: object,status=200) => NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
const enabled = () => process.env.PROVIDER_FUNDING_PILOT === "true" &&
  process.env.VERCEL_ENV === "preview" && process.env.VERCEL_GIT_COMMIT_REF === "staging/roster" &&
  process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/,"") === origin && Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY);

async function accessFor(request:Request,write:boolean) {
  const a=await verifyServerAccess(request,"admin","billing",write?"budgets.manage":"budgets.view");
  if(!a.allowed)return {a,denied:respond({error:a.reason},a.status)};
  if(!["owner","admin","sole_provider"].includes(a.role))return {a,denied:respond({error:"Organisation administrator access is required."},403)};
  return {a,denied:null};
}
async function rpc(action:"read"|"write",payload:object) {
  const key=process.env.SUPABASE_SERVICE_ROLE_KEY||"";
  const r=await fetch(origin+"/rest/v1/rpc/provider_funding_"+action,{method:"POST",cache:"no-store",
    signal:AbortSignal.timeout(12000),headers:{apikey:key,Authorization:"Bearer "+key,"Content-Type":"application/json"},body:JSON.stringify(payload)});
  const data=await r.json();
  if(r.ok)return {data};
  const code=typeof data?.code==="string"?data.code:"";
  if(["22023","23505"].includes(code)) return {error:String(data.message),status:code==="23505"?409:422};
  if(code==="42501")return {error:"Funding access denied.",status:403};
  if(["22007","22008","22P02","23502","23514"].includes(code))return {error:"Check the funding details and dates.",status:422};
  return {error:"Funding is temporarily unavailable.",status:503};
}
export async function GET(request:Request){
  if(!enabled())return respond({error:"Funding pilot is not enabled here."},404);
  const {a,denied}=await accessFor(request,false);
  if(denied)return denied;
  const client=new URL(request.url).searchParams.get("client");
  if(client!==null&&!id(client))return respond({error:"Choose a participant."},400);
  try{
    const r=await rpc("read",{actor:a.userId,tenant:a.organisationId,client});
    if(r.error)return respond({error:r.error},r.status);
    if(!client)return respond({clients:r.data.clients});
    const input=r.data as Inputs;
    const today=sydneyDay();
    return respond({items:input.items,documents:input.documents,goals:input.goals,today,view:projectFunding(input,today)});
  }catch{return respond({error:"Funding could not be loaded."},503);}
}
function fieldsFor(command:string,value:unknown) {
  if(!value||typeof value!=="object"||Array.isArray(value)) return null;
  const raw=value as Record<string,unknown>, valid:Record<string,unknown>={};
  const use=(key:string,test:(value:unknown)=>boolean)=>{
    const v=raw[key];
    if(!test(v))return false;
    valid[key]=typeof v==="string"?v.trim():v;return true;
  };
  const str=(max:number,empty=false)=>(v:unknown)=>typeof v==="string"&&v.trim().length<=max&&(empty||!!v.trim());
  const int=(min:number,max:number)=>(v:unknown)=>typeof v==="number"&&Number.isInteger(v)&&v>=min&&v<=max;
  if(command==="create"){
    if(!["plan_start","plan_end","period_start","period_end"].every((k)=>use(k,date))||
      !["reference","component","category"].every((k)=>use(k,str(100)))||
      !use("agreement_item_id",id)||!use("amount_cents",int(1,100000000))||
      !use("forecast_rate_cents",(v)=>v===null||int(1,10000000)(v))||
      !["required_minutes","agreed_minutes"].every((k)=>use(k,int(0,10080)))||
      !use("interval_days",(v)=>v===7||v===14)||!use("alert_percent",int(1,100))||!use("gap_minutes",int(1,10080))||
      !use("staffing_ratio",(v)=>typeof v==="string"&&/^[1-9][0-9]?:[1-9][0-9]?$/.test(v))||
      !use("verified",(v)=>typeof v==="boolean")||!use("evidence_ref",str(150,true))||!use("evidence_document_id",(v)=>v===null||id(v)))return null;
  }else{
    if(!use("allocation_id",id))return null;
    if(command==="adjust"){if(!use("request_id",id)||!use("amount_cents",int(-100000000,100000000))||!valid.amount_cents||!use("reason",str(150)))return null;}
    else if(command==="verify"){if(!use("evidence_ref",str(150)))return null;}
    else if(command==="link"){if(!use("shift_id",id))return null;}
    else return null;
  }
  return valid;
}
export async function POST(request:Request){
  if(!enabled())return respond({error:"Funding pilot is not enabled here."},404);
  const {a,denied}=await accessFor(request,true);
  if(denied)return denied;
  const raw=await request.text().catch(()=>"");
  if(raw.length>8192)return respond({error:"Funding request is too large."},413);
  let body;
  try{body=JSON.parse(raw);}catch{return respond({error:"Invalid funding request."},400);}
  if(!body||!id(body.client)||typeof body.command!=="string")return respond({error:"Choose a participant and action."},400);
  const input=fieldsFor(body.command,body.input);
  if(!input)return respond({error:"Check the allocation details and try again."},422);
  try{
    const r=await rpc("write",{actor:a.userId,tenant:a.organisationId,client:body.client,command:body.command,input});
    return r.error?respond({error:r.error},r.status):respond(r.data);
  }catch{return respond({error:"Funding could not be saved."},503);}
}
