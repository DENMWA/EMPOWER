"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { FormEvent, InputHTMLAttributes } from "react";
import { StatusBadge } from "@/components/ui";
import { getStoredAccessToken } from "@/lib/supabase-rest";
import { authSessionChangedEvent } from "@/lib/supabase-auth";
import type { Inputs, projectFunding } from "@/lib/provider-funding";

type View=Pick<Inputs,"items"|"documents"|"goals">&{today:string;view:ReturnType<typeof projectFunding>};
type Client={id:string;name:string};
type Save=(command:string,input:object)=>Promise<boolean>;
const control="block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-ink focus-visible:outline focus-visible:outline-teal-700";
const button="min-h-10 rounded-md border border-teal-700 px-3 py-2 text-sm font-semibold text-teal-800 disabled:opacity-50";
const primary="min-h-10 rounded-md bg-sea px-4 py-2 text-sm font-semibold text-white disabled:opacity-50";
const formatter=new Intl.NumberFormat("en-AU",{style:"currency",currency:"AUD"});
const money=(v:number)=>formatter.format(v/100);
const hours=(v:number)=>new Intl.NumberFormat("en-AU",{maximumFractionDigits:2}).format(v/60)+" h";
const cents=(v:string)=>/^-?\d{1,7}(?:\.\d{1,2})?$/.test(v)?Math.round(Number(v)*100):null;

async function load<T>(signal:AbortSignal,client?:string,command?:string,input?:object){
  const token=getStoredAccessToken();
  if(!token)throw Error("Sign in to continue.");
  const result=await fetch("/api/admin/funding"+(client&&!command?"?client="+encodeURIComponent(client):""),{
    signal,cache:"no-store",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},
    ...(command?{method:"POST",body:JSON.stringify({client,command,input})}:{})});
  const data=await result.json();
  if(!result.ok)throw Error(data.error||"Funding is unavailable.");
  return data as T;
}
export function ParticipantFundingWorkspace(){
  const [clients,setClients]=useState<Client[]>([]);
  const [client,setClient]=useState("");
  const [report,setReport]=useState<View|null>(null);
  const [version,refresh]=useState(0);
  const [session,renew]=useState(0);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const mutation=useRef<AbortController|null>(null);
  const retry=useRef<{key:string;id:string}|null>(null);
  useEffect(()=>{
    const reset=()=>{mutation.current?.abort();mutation.current=null;retry.current=null;setBusy(false);
      setReport(null);setClients([]);setClient("");setError("");setNotice("");renew((n)=>n+1);};
    window.addEventListener(authSessionChangedEvent,reset);
    return()=>{window.removeEventListener(authSessionChangedEvent,reset);mutation.current?.abort();};
  },[]);
  useEffect(()=>{
    const c=new AbortController();
    setLoading(true);
    load<{clients:Client[]}>(c.signal).then(({clients:list})=>{
      if(!c.signal.aborted){setClients(list);setClient(list[0]?.id??"");setLoading(false);}
    }).catch((e:Error)=>{if(!c.signal.aborted){setError(e.message);setLoading(false);}});
    return()=>c.abort();
  },[session]);
  useEffect(()=>{
    if(!client)return;
    const c=new AbortController();setLoading(true);
    load<View>(c.signal,client).then((data)=>{if(!c.signal.aborted){setReport(data);setLoading(false);}})
      .catch((e:Error)=>{if(!c.signal.aborted){setReport(null);setError(e.message);setLoading(false);}});
    return()=>c.abort();
  },[client,version]);
  const save:Save=async(command,input)=>{
    if(mutation.current||!client)return false;
    const c=new AbortController();mutation.current=c;setBusy(true);setError("");setNotice("");
    try{
      if(command==="adjust"){
        const key=JSON.stringify([client,input]);if(retry.current?.key!==key)retry.current={key,id:crypto.randomUUID()};
        input={...input,request_id:retry.current.id};
      }
      await load(c.signal,client,command,input);
      if(c.signal.aborted)return false;
      retry.current=null;setNotice(command==="link"?"Service allocated.":"Funding saved.");refresh((n)=>n+1);return true;
    }catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:"Funding could not be saved.");return false;}
    finally{if(mutation.current===c){mutation.current=null;setBusy(false);}}
  };
  return <div className="space-y-6">
    <div className="flex flex-wrap items-end gap-3">
      <label className="w-full max-w-sm space-y-1 text-sm font-semibold">Participant
        <select value={client} className={control} disabled={busy} onChange={(e)=>{setClient(e.target.value);setReport(null);setError("");setNotice("");retry.current=null;}}>
          {!clients.length&&<option value="">{loading?"Loading...":"No participants"}</option>}
          {clients.map((c)=><option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      <button type="button" className={button} disabled={loading||busy} onClick={()=>{setError("");if(client)refresh((n)=>n+1);else renew((n)=>n+1);}}>Refresh</button>
    </div>
    {error&&<p role="alert" className="border-l-4 border-rose-600 bg-rose-50 p-3 text-rose-900">{error}</p>}
    {notice&&<p role="status" className="text-teal-800">{notice}</p>}
    {loading&&<p role="status" className="text-sm text-slate-600">Loading funding...</p>}
    {report&&<div key={client} className="space-y-8" aria-busy={loading||busy}>
      {(report.view.unallocated.length>0||report.view.unresolvedInvoices>0)&&
        <p className="border-l-4 border-amber-500 bg-amber-50 p-3 text-sm text-amber-950">Not included: {report.view.unallocated.length} unallocated services, {report.view.unresolvedInvoices} unreconciled invoice lines ({money(report.view.unresolvedCents)}).</p>}
      {!report.view.periods.length&&<p className="text-sm text-slate-600">No funding allocations for this participant.</p>}
      {report.view.periods.map((r)=><Period key={r.id} row={r} services={report.view.unallocated.filter((s)=>s.day>=r.period_start&&s.day<=r.period_end)} save={save} busy={busy||loading}/>)}
      <NewAllocation report={report} save={save} busy={busy||loading}/>
      <section className="border-t border-slate-200 pt-4" aria-labelledby="funding-outcomes">
        <h2 className="text-lg font-semibold" id="funding-outcomes">Documented outcomes</h2>
        {report.goals.length===0&&<p className="text-sm text-slate-600">No goals recorded.</p>}
        <ul className="divide-y divide-slate-200">{report.goals.map((goal)=><li key={goal.id} className="py-2 text-sm"><strong>{goal.goal}</strong>: {goal.outcome||"No verified outcome"}{goal.evidence_date&&" ("+goal.evidence_date.slice(0,10)+")"}</li>)}</ul>
      </section>
    </div>}
  </div>;
}
function Field({label,...props}:InputHTMLAttributes<HTMLInputElement>&{label:string}){
  return <label className="block space-y-1 text-sm font-semibold">{label}<input className={control} {...props}/></label>;
}
function NewAllocation({report,save,busy}:{report:View;save:Save;busy:boolean}){
  const [item,setItem]=useState("");
  const agreement=report.items.find((i)=>i.id===item);
  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();const form=e.currentTarget,data=new FormData(form);const value=(key:string)=>String(data.get(key)??"");
    const input=Object.fromEntries(["reference","plan_start","plan_end","period_start","period_end","component","category","staffing_ratio","evidence_ref"].map((k)=>[k,value(k)]));
    if(await save("create",{...input,agreement_item_id:item,amount_cents:cents(value("allocation")),
      forecast_rate_cents:value("rate")?cents(value("rate")):null,required_minutes:Math.round(Number(value("required"))*60),
      agreed_minutes:Math.round(Number(value("agreed"))*60),gap_minutes:Math.round(Number(value("gap"))*60),
      interval_days:Number(value("frequency")),alert_percent:Number(value("threshold")),verified:data.has("verified"),
      evidence_document_id:value("document")||null})){form.reset();setItem("");}
  }
  return <details className="border-t border-slate-200 pt-4">
    <summary className="cursor-pointer text-lg font-semibold text-teal-950">New allocation</summary>
    {!report.items.length?<p className="mt-3 text-sm">Add an active hourly item in <Link className="font-semibold text-teal-800 underline" href="/admin/billing">Invoicing</Link> first.</p>:
      <form onSubmit={submit} className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Plan reference" name="reference" maxLength={100} required/><Field label="Plan start" name="plan_start" type="date" required/><Field label="Plan end" name="plan_end" type="date" required/>
        <Field label="Funding component" name="component" maxLength={100} required/><Field label="Support category" name="category" maxLength={100} required/>
        <label className="space-y-1 text-sm font-semibold">Hourly agreement item<select className={control} value={item} required onChange={(e)=>setItem(e.target.value)}>
          <option value="">Select item</option>{report.items.map((i)=><option value={i.id} key={i.id}>{i.name} ({i.code})</option>)}</select></label>
        <Field label="Period start" name="period_start" type="date" min={agreement?.start} max={agreement?.end??undefined} required/>
        <Field label="Period end" name="period_end" type="date" min={agreement?.start} max={agreement?.end??undefined} required/>
        <Field label="Provider allocation (AUD)" name="allocation" type="number" min="0.01" max="1000000" step="0.01" required/>
        <Field label="Forecast rate (AUD/h)" name="rate" type="number" min="0.01" max="100000" step="0.01" placeholder={agreement?String(agreement.rate_cents/100):"Agreement rate"}/>
        <Field label="Required hours per cycle" name="required" type="number" min="0" max="168" step="0.25" required/>
        <Field label="Agreed hours per cycle" name="agreed" type="number" min="0" max="168" step="0.25" required/>
        <label className="space-y-1 text-sm font-semibold">Cycle<select className={control} name="frequency"><option value="7">Weekly</option><option value="14">Fortnightly</option></select></label>
        <Field label="Staff:participant ratio" name="staffing_ratio" defaultValue="1:1" pattern="[1-9][0-9]?:[1-9][0-9]?" required/>
        <Field label="Funding warning (%)" name="threshold" type="number" min="1" max="100" defaultValue="90" required/>
        <Field label="Care gap warning (hours)" name="gap" type="number" min="0.25" max="168" step="0.25" defaultValue="1" required/>
        <Field label="Verification reference" name="evidence_ref" maxLength={150}/>
        <label className="space-y-1 text-sm font-semibold">Restricted evidence<select className={control} name="document">
          <option value="">None</option>{report.documents.map((d)=><option value={d.id} key={d.id}>{d.type} ({d.date})</option>)}</select></label>
        <div className="flex flex-wrap items-center gap-4 sm:col-span-2 lg:col-span-3">
          <label className="inline-flex items-center gap-2 text-sm"><input type="checkbox" name="verified"/>Verified base allocation</label>
          <Link href="/admin/documents" className="text-sm font-semibold text-teal-800 underline">Document Vault</Link>
          <button className={primary} disabled={busy}>Save allocation</button>
        </div>
      </form>}
  </details>;
}
function Period({row,services,save,busy}:{row:View["view"]["periods"][number];services:Inputs["shifts"];save:Save;busy:boolean}){
  const [group,setGroup]=useState<"weekly"|"monthly"|"period">("weekly");
  const rows=group==="period"?[row.total]:row[group];
  const significant=row.total.gap>=row.gap_minutes||row.total.missed>0;
  const threshold=row.allocation>0&&row.projected*100>=row.allocation*row.alert_percent;
  const action=(command:string,read:(fields:FormData)=>object)=>async(e:FormEvent<HTMLFormElement>)=>{
    e.preventDefault();const form=e.currentTarget;if(await save(command,{allocation_id:row.id,...read(new FormData(form))}))form.reset();
  };
  return <article className="space-y-4 border-t border-slate-200 pt-4">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div><h2 className="text-xl font-semibold text-ink">{row.item_name}</h2><p className="text-sm text-slate-600">{row.component} / {row.category} ({row.item_code})</p>
        <p className="text-sm text-slate-600">{row.period_start} to {row.period_end} · {row.reference} · {row.staffing_ratio} · {money(row.forecast_rate_cents)}/h</p></div>
      <StatusBadge label={row.verified?"Verified base allocation":"Provider estimate"} tone={row.verified?"green":"amber"}/>
    </div>
    <dl className="grid grid-cols-2 gap-3 bg-slate-50 p-3 sm:grid-cols-4">
      {[["Provider allocation",row.allocation],["Invoiced",row.total.invoiced],["After invoicing",row.remaining],["After forecast",row.projectedRemaining]].map(([name,amount])=><div key={name}><dt className="text-xs text-slate-600">{name}</dt><dd className="font-semibold tabular-nums">{money(Number(amount))}</dd></div>)}
    </dl>
    <ul className="space-y-1 text-sm">
      {row.projectedRemaining<0?<li className="font-semibold text-rose-800">Projected shortfall: {money(-row.projectedRemaining)}</li>:threshold&&<li className="text-amber-900">Forecast reached the {row.alert_percent}% funding threshold.</li>}
      {significant&&<li className="font-semibold text-amber-950">Care review: {hours(row.total.gap)} not delivered, {row.total.missed} cancelled or missed services.</li>}
      {row.total.unverified>0&&<li>{row.total.unverified} services awaiting verified delivery.</li>}
      {!row.agreement_active&&<li>Agreement no longer active. Future commitments not projected.</li>}
    </ul>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-sm text-slate-600">Projected exhaustion: {row.exhaustion||"Not reached in this period"}</span>
      <div role="group" aria-label="Projection grouping" className="rounded-md border border-slate-300">{(["weekly","monthly","period"] as const).map((key)=><button key={key} type="button" aria-pressed={group===key} onClick={()=>setGroup(key)} className={"px-3 py-2 text-sm capitalize "+(group===key?"bg-teal-100 font-semibold text-teal-950":"text-slate-700")}>{key}</button>)}</div>
    </div>
    <div className="overflow-x-auto"><table className="w-full min-w-[52rem] text-left text-sm">
      <thead><tr>{[group==="weekly"?"Week starting":"Period","Required","Agreed","Rostered","Verified","Care gap","Committed","Scheduled","Delivered not invoiced","Invoiced"].map((name)=><th scope="col" key={name} className="border-b p-2 text-xs text-slate-700">{name}</th>)}</tr></thead>
      <tbody className="divide-y divide-slate-200">{rows.map((r)=><tr key={r.date}><th scope="row" className="p-2 font-medium">{r.date}</th>{[hours(r.required),hours(r.agreed),hours(r.rostered),hours(r.delivered),hours(r.gap),money(r.committed),money(r.scheduled),money(r.outstanding),money(r.invoiced)].map((v,i)=><td key={i} className="whitespace-nowrap p-2 tabular-nums">{v}</td>)}</tr>)}</tbody>
    </table></div>
    <details className="text-sm"><summary className="cursor-pointer font-semibold text-teal-900">Evidence and adjustments</summary>
      <div className="mt-3 grid gap-4 sm:grid-cols-2">
        <div className="space-y-2"><p>Plan: {row.plan_start} to {row.plan_end}</p><p>Original allocation: {money(row.amount_cents)}</p>
          {row.evidence_ref&&<p className="break-words">Reference: {row.evidence_ref}</p>}
          {row.evidence_document_id&&<Link href="/admin/documents" className="underline">Linked evidence in Document Vault</Link>}
          <ul className="space-y-1">{row.adjustments.map((a,i)=><li className="break-words" key={i}>{a.created_at.slice(0,10)} · {money(a.amount_cents)} · {a.reason}</li>)}</ul>
          {!row.verified&&<form className="space-y-2" onSubmit={action("verify",(f)=>({evidence_ref:String(f.get("ref")??"")}))}>
            <Field label="Verification reference" name="ref" maxLength={150} required/><button className={button} disabled={busy}>Verify allocation</button>
          </form>}
        </div>
        <form className="space-y-2" onSubmit={action("adjust",(f)=>({amount_cents:cents(String(f.get("amount"))),reason:String(f.get("reason"))}))}>
          <Field label="Adjustment (AUD, positive or negative)" name="amount" type="number" step="0.01" required/>
          <Field label="Reason" name="reason" maxLength={150} required/><button className={button} disabled={busy}>Record adjustment</button>
        </form>
        {services.length>0&&<form className="space-y-2 sm:col-span-2" onSubmit={action("link",(f)=>({shift_id:String(f.get("shift"))}))}>
          <label className="block max-w-lg space-y-1 font-semibold">Unallocated service<select name="shift" required defaultValue="" className={control}>
            <option value="">Choose service</option>{services.map((s)=><option value={s.id} key={s.id}>{s.day} · {s.title} · {s.status.replaceAll("_"," ")}</option>)}</select></label>
          <button className={button} disabled={busy}>Allocate service</button>
        </form>}
      </div>
    </details>
  </article>;
}
