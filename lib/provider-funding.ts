// Read-only participant funding forecast. Amounts are integer AUD cents.
export type Allocation = {
  id: string; agreement_item_id: string; item_name: string; item_code: string; component: string; category: string;
  reference: string; plan_start: string; plan_end: string; period_start: string; period_end: string;
  amount_cents: number; verified: boolean; evidence_ref: string | null; evidence_document_id: string | null;
  forecast_rate_cents: number; required_minutes: number; agreed_minutes: number; interval_days: 7 | 14;
  staffing_ratio: string; alert_percent: number; gap_minutes: number; agreement_active: boolean;
  adjustments: { amount_cents: number; reason: string; created_at: string }[];
};
export type Service = { id:string; day:string; start:string; end:string; actual_start:string|null; actual_end:string|null;
  status:string; verified:boolean; allocation_id:string|null; title:string };
export type Invoice = { id:string; shift_id:string|null; agreement_item_id:string|null; service_day:string; amount_cents:number };
export type Inputs = {
  allocations:Allocation[]; shifts:Service[]; invoices:Invoice[];
  items:{ id:string; name:string; code:string; rate_cents:number; start:string; end:string|null }[];
  documents:{ id:string; type:string; date:string }[];
  goals:{ id:string; goal:string; status:string; outcome:string|null; evidence_date:string|null }[];
};
const days = (d:string) => Date.parse(d+"T00:00:00Z")/86400000;
const label = (d:number) => new Date(d*86400000).toISOString().slice(0,10);
const mins = (s:string,e:string) => Math.max(0,Math.round((Date.parse(e)-Date.parse(s))/60000))||0;
const cost = (m:number,r:number) => Math.round(m*r/60);
const missed = (s:Service) => ["cancelled","no_show","missed"].includes(s.status);
const within = (d:string,a:Allocation) => d>=a.period_start && d<=a.period_end;
const distinct = <T extends {id:string}>(items:T[]) => Array.from(new Map(items.map((entry)=>[entry.id,entry])).values());
export function sydneyDay(date=new Date()) {
  const parts=new Intl.DateTimeFormat("en-AU",{timeZone:"Australia/Sydney",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(date);
  return ["year","month","day"].map((key)=>parts.find((p)=>p.type===key)?.value).join("-");
}
function makeRow(date:string) {
  return {date,required:0,agreed:0,rostered:0,delivered:0,gap:0,missed:0,unverified:0,invoiced:0,outstanding:0,scheduled:0,committed:0};
}
type Row=ReturnType<typeof makeRow>;
const fields=["required","agreed","rostered","delivered","gap","missed","unverified","invoiced","outstanding","scheduled","committed"] as const;
const spend=(r:Row)=>r.invoiced+r.outstanding+r.scheduled+r.committed;
function group(rows:Row[], key:(date:string)=>string) {
  const groups=new Map<string,Row>();
  for(const row of rows){const date=key(row.date),total=groups.get(date)??makeRow(date);for(const k of fields)total[k]+=row[k];groups.set(date,total);}
  return Array.from(groups.values());
}
export function projectFunding(input:Inputs,today:string) {
  const services=distinct(input.shifts), allocations=new Map(input.allocations.map((a)=>[a.id,a])), byId=new Map(services.map((s)=>[s.id,s]));
  const linked=(s:Service)=>{const a=allocations.get(s.allocation_id??"");return a&&within(s.day,a)?a.id:null;};
  const invoiced=new Map<string,number>(), extras=new Map<string,Invoice[]>();
  let unresolvedInvoices=0,unresolvedCents=0;
  for(const i of distinct(input.invoices)){
    const s=byId.get(i.shift_id??""),a=s?allocations.get(linked(s)??""):undefined;
    if(s&&a&&within(i.service_day,a)&&(!i.agreement_item_id||i.agreement_item_id===a.agreement_item_id)){
      invoiced.set(s.id,(invoiced.get(s.id)??0)+i.amount_cents);continue;
    }
    const candidates=i.shift_id===null&&i.agreement_item_id?input.allocations.filter((a)=>a.agreement_item_id===i.agreement_item_id&&within(i.service_day,a)):[];
    if(candidates.length===1){const id=candidates[0].id;extras.set(id,[...(extras.get(id)??[]),i]);}
    else {unresolvedInvoices++;unresolvedCents+=i.amount_cents;}
  }
  const periods=input.allocations.map((a)=>{
    const start=days(a.period_start),end=days(a.period_end);
    const rows=Array.from({length:end-start+1},(_,i)=>makeRow(label(start+i))), scheduledMinutes=rows.map(()=>0);
    for(const s of services.filter((shift)=>linked(shift)===a.id)){
      const pos=days(s.day)-start,r=rows[pos],planned=mins(s.start,s.end),billed=invoiced.get(s.id)??0;
      r.rostered+=planned;r.invoiced+=billed;
      if(missed(s)){r.missed++;r.gap+=planned;continue;}
      const delivered=s.verified&&s.actual_start&&s.actual_end?mins(s.actual_start,s.actual_end):0;
      if(delivered){r.delivered+=delivered;r.outstanding+=Math.max(0,cost(delivered,a.forecast_rate_cents)-Math.max(0,billed));}
      else if(s.day>=today&&["scheduled","confirmed","published"].includes(s.status)){
        scheduledMinutes[pos]+=planned;r.scheduled+=Math.max(0,cost(planned,a.forecast_rate_cents)-Math.max(0,billed));
      } else r.unverified++;
    }
    for(const i of extras.get(a.id)??[])rows[days(i.service_day)-start].invoiced+=i.amount_cents;
    for(let k=0;k<rows.length;k+=a.interval_days){
      const cycle=rows.slice(k,k+a.interval_days),last=cycle[cycle.length-1];
      last.required=Math.round(a.required_minutes*cycle.length/a.interval_days);
      last.agreed=Math.round(a.agreed_minutes*cycle.length/a.interval_days);
      if(last.date<today)last.gap+=Math.max(0,last.required-cycle.reduce((n,r)=>n+r.delivered+r.gap,0));
      const future=cycle.filter((p)=>p.date>=today);
      if(future.length&&a.agreement_active){
        const planned=future.reduce((m,p)=>m+scheduledMinutes[days(p.date)-start],0);
        last.committed=cost(Math.max(0,Math.round(a.agreed_minutes*future.length/a.interval_days)-planned),a.forecast_rate_cents);
      }
    }
    const total=group(rows,()=>a.period_start)[0],allocation=a.amount_cents+a.adjustments.reduce((n,r)=>n+r.amount_cents,0);
    let run=0,exhaustion:string|null=null;
    for(const r of rows){run+=spend(r);if(!exhaustion&&run>0&&run>=allocation)exhaustion=r.date;}
    return {...a,total,allocation,projected:spend(total),remaining:allocation-total.invoiced,projectedRemaining:allocation-spend(total),exhaustion,
      weekly:group(rows,(d)=>label(days(d)-((days(d)+3)%7+7)%7)),monthly:group(rows,(d)=>d.slice(0,7))};
  });
  return {periods,unallocated:services.filter((s)=>!linked(s)),unresolvedInvoices,unresolvedCents};
}
