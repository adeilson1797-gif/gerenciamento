// SAPECE v6.4.4 — Web Push persistente + painel comercial

const cfg = window.APP_CONFIG;
const sb = supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_PUBLISHABLE_KEY);
const $ = s => document.querySelector(s);
const money = v => new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(Number(v||0));
const localISODate=(d=new Date())=>new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10);
const today=()=>localISODate();
const monthNow=()=>today().slice(0,7);
const percent = v => `${(Number(v||0)*100).toFixed(1)}%`;
function normalizeCNPJ(value){return String(value||"").replace(/\D/g,"").slice(0,14);}
function formatCNPJ(value){
  const d=normalizeCNPJ(value);
  if(d.length!==14)return d;
  return `${d.slice(0,2)}.${d.slice(2,5)}.${d.slice(5,8)}/${d.slice(8,12)}-${d.slice(12,14)}`;
}
function normalizeLegalName(value){
  return String(value||"")
    .normalize("NFD").replace(/[\u0300-\u036f]/g,"")
    .replace(/[^\p{L}\p{N}]+/gu," ")
    .trim().replace(/\s+/g," ").toUpperCase();
}
function normalizeLegalNameCore(value){
  const suffixes=new Set(["LTDA","ME","EPP","EIRELI","SA","S/A","S A","SLU"]);
  const parts=normalizeLegalName(value).split(" ").filter(Boolean);
  while(parts.length && suffixes.has(parts[parts.length-1])) parts.pop();
  return parts.join(" ");
}


let user=null, profile=null, adminCache={reps:[],allProfiles:[],sales:[],month:"",itemGoals:[],itemReports:[],distributors:[],salesDistributors:[],orders:[],orderCampaignItems:[],closures:[]}, repGoalCache=[], repDistributorCache=[], repCustomersCache=[], repOrdersCache=[], repDayClosuresCache=[], repOrderDistributorMap={}, repOrderCampaignMap={}, clientBaseCache=[], orderCampaignGoalCache=[], dailyChart=null, divisionalStateChart=null, divisionalManagerChart=null, divisionalItemGoalChart=null;

function showOnly(id){
  ["#authView","#forcePasswordView","#repView","#adminView"].forEach(x=>{
    const el=$(x);
    if(el) el.classList.add("hidden");
  });
  const target=$(id);
  if(target) target.classList.remove("hidden");
}
function setMsg(el,text,type="error"){
  if(!el)return;
  el.textContent=text||""; el.className="msg "+(text?type:"");
}

const WEB_DAILY_REMINDERS=[
  {hour:18,minute:0,key:"1800",message:"Atualize O SAPECE E MANTENHA O SISTEMA EM DIA"},
  {hour:18,minute:30,key:"1830",message:"Atualize as vendas no SAPECE"},
  {hour:19,minute:0,key:"1900",message:"ATUALIZE AS VENDAS NO SAPECE E TENHA UMA OTIMA NOITE DE DESCANSO"}
];
let webReminderTimer=null;
function webReminderStorageKey(){return `sapece_web_reminders_${user?.id||"guest"}`;}
function webRemindersEnabled(){return localStorage.getItem(webReminderStorageKey())==="1";}
function setWebReminderStatus(text,type=""){
  const el=$("#webReminderStatus"); if(!el)return;
  el.textContent=text||""; el.className="msg "+type;
}
function pushSupported(){return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;}
function urlBase64ToUint8Array(base64String){
  const padding="=".repeat((4-base64String.length%4)%4);
  const base64=(base64String+padding).replace(/-/g,"+").replace(/_/g,"/");
  const raw=atob(base64); return Uint8Array.from([...raw].map(c=>c.charCodeAt(0)));
}
async function getSapeceServiceWorker(){
  if(!("serviceWorker" in navigator))throw new Error("Service Worker não suportado neste navegador.");
  return await navigator.serviceWorker.register("/sw.js",{scope:"/"});
}
async function getCurrentPushSubscription(){
  if(!pushSupported())return null;
  const reg=await getSapeceServiceWorker();
  return await reg.pushManager.getSubscription();
}
async function savePushSubscription(subscription){
  const json=subscription.toJSON();
  const {error}=await sb.from("web_push_subscriptions").upsert({
    user_id:user.id,
    endpoint:subscription.endpoint,
    p256dh:json.keys?.p256dh||"",
    auth:json.keys?.auth||"",
    user_agent:navigator.userAgent||null,
    active:true,
    updated_at:new Date().toISOString()
  },{onConflict:"user_id,endpoint"});
  if(error)throw error;
}
async function enablePersistentWebPush(){
  if(!pushSupported())throw new Error("Este navegador não oferece Web Push persistente.");
  if(!window.APP_CONFIG?.WEB_PUSH_PUBLIC_KEY)throw new Error("Chave pública de Push não configurada.");
  const permission=await Notification.requestPermission();
  if(permission!=="granted")throw new Error("Permissão de notificações não concedida.");
  const reg=await getSapeceServiceWorker();
  let sub=await reg.pushManager.getSubscription();
  if(!sub){
    sub=await reg.pushManager.subscribe({
      userVisibleOnly:true,
      applicationServerKey:urlBase64ToUint8Array(window.APP_CONFIG.WEB_PUSH_PUBLIC_KEY)
    });
  }
  await savePushSubscription(sub);
  localStorage.setItem(webReminderStorageKey(),"1");
  return sub;
}
async function disablePersistentWebPush(){
  try{
    const sub=await getCurrentPushSubscription();
    if(sub){
      await sb.from("web_push_subscriptions").update({active:false,updated_at:new Date().toISOString()}).eq("user_id",user.id).eq("endpoint",sub.endpoint);
      await sub.unsubscribe();
    }
  }catch(err){console.warn("Desativar Web Push:",err);}
  localStorage.setItem(webReminderStorageKey(),"0");
}
async function renderWebReminderState(){
  const card=$("#webReminderCard"),btn=$("#webReminderToggleBtn");
  if(card)card.classList.toggle("hidden",window.APP_CONFIG?.WEB_REMINDERS_ENABLED===false);
  if(!btn)return;
  const enabled=webRemindersEnabled();
  btn.textContent=enabled?"DESATIVAR LEMBRETES":"ATIVAR LEMBRETES";
  btn.classList.toggle("btn-secondary",!enabled);btn.classList.toggle("btn-light",enabled);
  if(!enabled){setWebReminderStatus("Lembretes desativados neste navegador.");return;}
  if(!pushSupported()){setWebReminderStatus("Lembretes locais ativos apenas com o SAPECE aberto. Este navegador não suporta Web Push.");return;}
  try{
    const sub=await getCurrentPushSubscription();
    if(Notification.permission==="granted"&&sub){
      setWebReminderStatus("Push ativo: você receberá os lembretes mesmo com o SAPECE fechado.","ok");
    }else if(Notification.permission==="denied"){
      setWebReminderStatus("Notificações bloqueadas pelo navegador. Libere a permissão do site para receber com o SAPECE fechado.");
    }else{
      setWebReminderStatus("Clique em ATIVAR LEMBRETES para autorizar o Push.");
    }
  }catch(_e){setWebReminderStatus("Não foi possível conferir o Push neste navegador.");}
}
function showWebReminder(message){
  const box=$("#webReminderFlash"),text=$("#webReminderFlashText");
  if(text)text.textContent=message;
  if(box){box.classList.remove("hidden");box.scrollIntoView?.({behavior:"smooth",block:"nearest"});}
}
function checkWebDailyReminders(){
  if(profile?.role!=="rep"||!webRemindersEnabled())return;
  const now=new Date();
  for(const r of WEB_DAILY_REMINDERS){
    if(now.getHours()!==r.hour||now.getMinutes()!==r.minute)continue;
    const firedKey=`sapece_web_reminder_fired_${user?.id||"user"}_${today()}_${r.key}`;
    if(localStorage.getItem(firedKey)==="1")continue;
    localStorage.setItem(firedKey,"1");
    showWebReminder(r.message);
  }
}
function startWebDailyReminderScheduler(){
  if(webReminderTimer){clearInterval(webReminderTimer);webReminderTimer=null;}
  renderWebReminderState();
  checkWebDailyReminders();
  webReminderTimer=setInterval(checkWebDailyReminders,15000);
}
async function toggleWebDailyReminders(){
  const btn=$("#webReminderToggleBtn");
  if(btn)btn.disabled=true;
  try{
    if(webRemindersEnabled()){
      await disablePersistentWebPush();
      setWebReminderStatus("Lembretes desativados neste navegador.","ok");
    }else{
      await enablePersistentWebPush();
      setWebReminderStatus("Push ativado. Os lembretes chegarão mesmo com o SAPECE fechado.","ok");
    }
  }catch(err){
    console.error("Web Push:",err);
    setWebReminderStatus("Não foi possível ativar o Push: "+(err?.message||err));
  }finally{
    if(btn)btn.disabled=false;
    await renderWebReminderState();
    startWebDailyReminderScheduler();
  }
}

function previousDateISO(){
  const d=new Date(); d.setDate(d.getDate()-1); return localISODate(d);
}
function elapsedBusinessDays(mk){
  const {y,m}=monthBounds(mk);
  const start=new Date(y,m-1,1);
  const isCurrent=mk===monthNow();
  const end=isCurrent?new Date():new Date(y,m,0);
  let count=0,d=new Date(start);
  while(d<=end){const day=d.getDay();if(day!==0&&day!==6)count++;d.setDate(d.getDate()+1);}
  return count;
}
function totalBusinessDays(mk){
  const {y,m}=monthBounds(mk),end=new Date(y,m,0);let count=0,d=new Date(y,m-1,1);
  while(d<=end){const day=d.getDay();if(day!==0&&day!==6)count++;d.setDate(d.getDate()+1);}
  return count;
}
function monthBounds(mk){
  const [y,m]=mk.split("-").map(Number);
  return {start:`${mk}-01`, next:new Date(y,m,1).toISOString().slice(0,10), y, m};
}
function businessDaysRemaining(mk){
  const {y,m}=monthBounds(mk);
  const now=new Date(), isCurrent=mk===monthNow();
  let d=isCurrent?new Date(now.getFullYear(),now.getMonth(),now.getDate()):new Date(y,m-1,1);
  const end=new Date(y,m,0); let count=0;
  while(d<=end){ const day=d.getDay(); if(day!==0&&day!==6) count++; d.setDate(d.getDate()+1); }
  return count;
}
function businessDayNeed(target,sold,mk){
  const remaining=Math.max(Number(target||0)-Number(sold||0),0), days=businessDaysRemaining(mk);
  return days>0?remaining/days:remaining;
}
function escapeCsv(v){ const s=String(v??""); return `"${s.replaceAll('"','""')}"`; }
function escapeHtml(v){return String(v??"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#039;");}

function formatBRLInput(value){
  const n=Number(value||0);
  if(!Number.isFinite(n)) return "R$ 0,00";
  return n.toLocaleString("pt-BR",{style:"currency",currency:"BRL"});
}

function moneyInputFromDigits(value){
  const digits=String(value||"").replace(/\D/g,"");
  const cents=Number(digits||0);
  return formatBRLInput(cents/100);
}

function parseCurrencyInput(value){
  const digits=String(value||"").replace(/\D/g,"");
  return Number(digits||0)/100;
}

function parseLooseBRL(value){
  let s=String(value??"").trim();
  if(!s) return 0;
  s=s.replace(/\s/g,"").replace(/^R\$/i,"");
  if(/^\d+(?:[.,]\d{1,2})?$/.test(s) && !s.includes(".") && !s.includes(",")){
    return Number(s);
  }
  if(s.includes(",")){
    s=s.replace(/\./g,"").replace(",",".");
  }else if((s.match(/\./g)||[]).length>1){
    s=s.replace(/\./g,"");
  }
  const n=Number(s.replace(/[^\d.-]/g,""));
  return Number.isFinite(n)?n:0;
}

// v6.3.1 — padronização: textos digitados em cadastros e pedidos ficam em CAIXA ALTA.
function forceUppercaseField(el){
  if(!el)return;
  const tag=el.tagName;
  if(tag!=="INPUT"&&tag!=="TEXTAREA")return;
  const type=String(el.type||"text").toLowerCase();
  if(["email","password","number","date","month","time","datetime-local","checkbox","radio","file","hidden","button","submit","reset","range","color"].includes(type))return;
  if(el.classList?.contains("money-input"))return;
  const start=typeof el.selectionStart==="number"?el.selectionStart:null;
  const end=typeof el.selectionEnd==="number"?el.selectionEnd:null;
  const upper=String(el.value||"").toLocaleUpperCase("pt-BR");
  if(el.value!==upper){
    el.value=upper;
    if(start!==null&&end!==null){try{el.setSelectionRange(start,end);}catch(_){}}
  }
}

document.addEventListener("input",e=>forceUppercaseField(e.target),true);
document.addEventListener("change",e=>forceUppercaseField(e.target),true);
document.addEventListener("blur",e=>forceUppercaseField(e.target),true);

function bindMoneyInput(el){
  if(!el || el.dataset.moneyBound==="1") return;
  el.dataset.moneyBound="1";
  el.addEventListener("input",()=>{
    el.value=moneyInputFromDigits(el.value);
    try{
      const len=el.value.length;
      el.setSelectionRange(len,len);
    }catch(_e){}
  });
  el.addEventListener("focus",()=>{
    if(!el.value) el.value="R$ 0,00";
  });
  el.addEventListener("blur",()=>{
    if(el.value) el.value=formatBRLInput(parseCurrencyInput(el.value));
  });
}


async function notifyDayFinalizedByEmail(saleDate){
  if(!saleDate)return {ok:false};
  try{
    const {data,error}=await sb.functions.invoke("notify-day-finalized",{
      body:{sale_date:saleDate}
    });
    if(error){
      console.error("Alerta de fechamento por e-mail:",error);
      return {ok:false,error};
    }
    return {ok:true,skipped:Boolean(data?.skipped),data};
  }catch(err){
    console.error("Alerta de fechamento por e-mail:",err);
    return {ok:false,error:err};
  }
}

function commissionLineTotal(item){
  return Number(item?.quantity||0)*Number(item?.commission_value||0);
}

function tomorrowISODate(){
  const d=new Date();
  d.setDate(d.getDate()+1);
  return localISODate(d);
}

async function showTomorrowAgendaPopup(){
  if(profile?.role!=="rep"||!user)return;
  const tomorrow=tomorrowISODate();
  const {data,error}=await sb.from("rep_agenda")
    .select("id,legal_name,cnpj,visit_date,notes,status")
    .eq("user_id",user.id)
    .eq("visit_date",tomorrow)
    .eq("status","pending")
    .order("legal_name");
  if(error){console.error("Agenda de amanhã:",error);return;}
  const rows=data||[];
  const dialog=$("#tomorrowAgendaDialog");
  if(!dialog)return;
  $("#tomorrowAgendaDate").textContent=tomorrow.split("-").reverse().join("/");
  $("#tomorrowAgendaSummary").textContent=rows.length
    ? `${rows.length} visita(s) programada(s) para amanhã.`
    : "Nenhuma visita programada para amanhã.";
  $("#tomorrowAgendaList").innerHTML=rows.length
    ? rows.map(r=>`<div class="agenda-pop-item"><strong>${escapeHtml(r.legal_name||"CLIENTE")}</strong><span>${r.cnpj?formatCNPJ(r.cnpj):"CNPJ NÃO INFORMADO"}${r.notes?` • ${escapeHtml(r.notes)}`:""}</span></div>`).join("")
    : '<div class="agenda-pop-empty">Sua agenda de amanhã está livre.</div>';
  dialog.showModal();
}

async function maybeShowTomorrowCommissionAlert(){
  if(profile?.role!=="rep"||!user)return;
  const key=`sapece_commission_alert_${user.id}_${today()}`;
  if(sessionStorage.getItem(key)==="1")return;
  sessionStorage.setItem(key,"1");
  try{
    await loadRepCommissionTracking();
    const tomorrow=tomorrowISODate();
    const due=(repCommissionTrackingCache||[]).filter(r=>r.due_date===tomorrow&&r.payment_status!=="paid");
    if(!due.length)return;
    const total=due.reduce((s,r)=>s+commissionLineTotal(r.item),0);
    alert(`⚠️ COMISSÕES PARA PAGAR AMANHÃ\n\n${due.length} item(ns) com pagamento previsto para ${tomorrow.split("-").reverse().join("/")}.\nTotal previsto: ${money(total)}\n\nAcesse a guia Comissões para conferir.`);
  }catch(err){
    console.error("Alerta de comissão:",err);
  }
}

async function loadRepActionCenter(){
  if(profile?.role!=="rep"||!user)return;
  try{
    const todayStr=today(),tomorrow=tomorrowISODate();
    const [{data:tracking,error:tErr},{data:agenda,error:aErr},{data:commissionItems,error:iErr}]=await Promise.all([
      sb.from("commission_payment_tracking").select("id,campaign_item_id,due_date,payment_status").eq("user_id",user.id),
      sb.from("rep_agenda").select("id,visit_date,status").eq("user_id",user.id).in("status",["pending"]),
      sb.from("order_campaign_items").select("id,quantity,commission_value").eq("user_id",user.id)
    ]);
    if(tErr||aErr||iErr)throw (tErr||aErr||iErr);
    const todayOrders=(repOrdersCache||[]).filter(o=>o.order_date===todayStr);
    const standby=todayOrders.filter(o=>!o.finalized_at).length;
    const commissionItemMap=Object.fromEntries((commissionItems||[]).map(i=>[String(i.id),i]));
    const tomorrowRows=(tracking||[]).filter(r=>r.due_date===tomorrow&&r.payment_status!=="paid");
    const overdueRows=(tracking||[]).filter(r=>r.due_date<todayStr&&r.payment_status!=="paid");
    const tomorrowCommissions=tomorrowRows.length;
    const overdue=overdueRows.length;
    const tomorrowCommissionValue=tomorrowRows.reduce((s,r)=>s+commissionLineTotal(commissionItemMap[String(r.campaign_item_id)]||{}),0);
    const overdueCommissionValue=overdueRows.reduce((s,r)=>s+commissionLineTotal(commissionItemMap[String(r.campaign_item_id)]||{}),0);
    const tomorrowAgenda=(agenda||[]).filter(r=>r.visit_date===tomorrow).length;
    const closure=(repDayClosuresCache||[]).find(c=>c.sale_date===todayStr);

    $("#actionPendingOrders").textContent=String(standby);
    $("#actionTomorrowAgenda").textContent=String(tomorrowAgenda);
    $("#actionTomorrowCommission").textContent=String(tomorrowCommissions);
    $("#actionTomorrowCommissionValue").textContent=tomorrowCommissions?money(tomorrowCommissionValue):"Sem pagamento previsto";
    $("#actionOverdueCommission").textContent=String(overdue);
    $("#actionOverdueCommissionValue").textContent=overdue?money(overdueCommissionValue):"Nenhuma vencida";
    $("#actionTodayClosure").textContent=closure?"FINALIZADO":"PENDENTE";
    $("#actionTodayClosureHint").textContent=closure
      ? (closure.closure_type==="no_sale"?"Dia encerrado sem vendas":"Fechamento confirmado")
      : (standby?`${standby} pedido(s) aguardando fechamento`:"Finalize o dia ao concluir as visitas");
    $("#repActionCenter")?.classList.toggle("has-alert",overdue>0||standby>0||!closure);
  }catch(err){
    console.error("Central de pendências:",err);
  }
}

function bindMoneyInputs(root=document){
  root.querySelectorAll(".money-input").forEach(bindMoneyInput);
}

bindMoneyInputs();



function tableRowsForExport(table){
  const headers=[...table.querySelectorAll("thead th")].map(th=>th.textContent.trim()).filter(Boolean);
  const rows=[...table.querySelectorAll("tbody tr")].map(tr=>{
    const cells=[...tr.querySelectorAll("td")];
    return cells.map(td=>{
      const input=td.querySelector("input,select");
      return input ? (input.value||"") : td.textContent.replace(/\s+/g," ").trim();
    });
  }).filter(r=>r.length);
  return {headers,rows};
}

function exportTableCsv(table,title){
  const {headers,rows}=tableRowsForExport(table);
  if(!rows.length)return alert("Não há informações para exportar.");
  const esc=v=>`"${String(v??"").replaceAll('"','""')}"`;
  const csv="\ufeff"+[headers,...rows].map(r=>r.map(esc).join(";")).join("\r\n");
  const blob=new Blob([csv],{type:"text/csv;charset=utf-8;"});
  const url=URL.createObjectURL(blob),a=document.createElement("a");
  a.href=url;
  a.download=`${String(title||"relatorio").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"")}.csv`;
  document.body.appendChild(a);a.click();a.remove();URL.revokeObjectURL(url);
}

function exportTablePdf(table,title){
  const {headers,rows}=tableRowsForExport(table);
  if(!rows.length)return alert("Não há informações para exportar.");
  const w=window.open("","_blank");
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
  <style>body{font-family:Arial;padding:24px;color:#222}h1{color:#0b6b3a;font-size:22px}table{width:100%;border-collapse:collapse;font-size:10px}th,td{border:1px solid #ddd;padding:6px;text-align:left}th{background:#eef7f1}</style>
  </head><body><h1>${escapeHtml(title)}</h1><table><thead><tr>${headers.map(h=>`<th>${escapeHtml(h)}</th>`).join("")}</tr></thead>
  <tbody>${rows.map(r=>`<tr>${r.map(c=>`<td>${escapeHtml(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>
  <script>window.onload=()=>window.print()<\/script></body></html>`);
  w.document.close();
}

function ensureTableExportButtons(scopeSelector){
  document.querySelectorAll(`${scopeSelector} .card`).forEach((card,idx)=>{
    const table=card.querySelector("table");
    if(!table || card.querySelector(".auto-export-actions")) return;

    const existingTexts=[...card.querySelectorAll("button")].map(b=>b.textContent.trim().toLowerCase());
    const hasCsv=existingTexts.some(t=>t.includes("exportar csv"));
    const hasPdf=existingTexts.some(t=>t.includes("pdf"));
    if(hasCsv && hasPdf) return;

    const title=(card.querySelector("h2,h3")?.textContent||`Relatório ${idx+1}`).trim();
    const actions=document.createElement("div");
    actions.className="action-row auto-export-actions";
    if(!hasCsv){
      const csv=document.createElement("button");
      csv.type="button";csv.className="btn btn-light btn-xs";csv.textContent="Exportar CSV";
      csv.addEventListener("click",()=>exportTableCsv(table,title));
      actions.appendChild(csv);
    }
    if(!hasPdf){
      const pdf=document.createElement("button");
      pdf.type="button";pdf.className="btn btn-light btn-xs";pdf.textContent="Exportar PDF";
      pdf.addEventListener("click",()=>exportTablePdf(table,title));
      actions.appendChild(pdf);
    }

    const head=card.querySelector(".section-head");
    if(head) head.appendChild(actions);
    else card.insertBefore(actions,table.parentElement||table);
  });
}


function lastDayOfMonthISO(mk){
  const [y,m]=String(mk).split("-").map(Number);
  return new Date(y,m,0).toISOString().slice(0,10);
}
function defaultRangeForMonth(mk){
  const start=`${mk}-01`;
  const end=lastDayOfMonthISO(mk);
  return {start,end};
}
function repSalesRange(){
  const mk=monthNow(),def=defaultRangeForMonth(mk);
  return {
    start:$("#repFilterStart")?.value||def.start,
    end:$("#repFilterEnd")?.value||def.end
  };
}
function adminSalesRange(){
  const mk=$("#adminMonth")?.value||monthNow(),def=defaultRangeForMonth(mk);
  return {
    start:$("#adminFilterStart")?.value||def.start,
    end:$("#adminFilterEnd")?.value||def.end
  };
}
function initSalesDateFilters(){
  const repDef=defaultRangeForMonth(monthNow());
  if($("#repFilterStart")&&!$("#repFilterStart").value) $("#repFilterStart").value=repDef.start;
  if($("#repFilterEnd")&&!$("#repFilterEnd").value) $("#repFilterEnd").value=repDef.end;

  const mk=$("#adminMonth")?.value||monthNow();
  const adminDef=defaultRangeForMonth(mk);
  if($("#adminFilterStart")&&!$("#adminFilterStart").value) $("#adminFilterStart").value=adminDef.start;
  if($("#adminFilterEnd")&&!$("#adminFilterEnd").value) $("#adminFilterEnd").value=adminDef.end;
}
function validateDateRange(start,end,msgEl){
  if(!start||!end)return false;
  if(start>end){
    if(msgEl)setMsg(msgEl,"A data inicial não pode ser maior que a data final.");
    return false;
  }
  return true;
}

/* Paginação padrão: 10 posições/linhas por página em rankings e listas */
const tablePaginationState=new Map();
function paginateTableBody(tbody,page=1){
  if(!tbody)return;
  const rows=[...tbody.querySelectorAll(":scope > tr")];
  const pageSize=10;
  const totalPages=Math.max(1,Math.ceil(rows.length/pageSize));
  page=Math.min(Math.max(1,page),totalPages);
  tablePaginationState.set(tbody.id,page);
  rows.forEach((row,i)=>{
    row.style.display=(i>=(page-1)*pageSize&&i<page*pageSize)?"":"none";
  });

  const wrap=tbody.closest(".table-wrap");
  if(!wrap)return;
  let controls=wrap.parentElement?.querySelector(`.table-pagination[data-for="${tbody.id}"]`);
  if(!controls){
    controls=document.createElement("div");
    controls.className="table-pagination";
    controls.dataset.for=tbody.id;
    wrap.insertAdjacentElement("afterend",controls);
  }
  if(rows.length<=pageSize){
    controls.innerHTML="";
    controls.classList.add("hidden");
    return;
  }
  controls.classList.remove("hidden");
  controls.innerHTML=`<button class="btn btn-light btn-xs" type="button" ${page<=1?"disabled":""}>Anterior</button>
    <span>Página ${page} de ${totalPages} • ${rows.length} registros</span>
    <button class="btn btn-light btn-xs" type="button" ${page>=totalPages?"disabled":""}>Próxima</button>`;
  const buttons=controls.querySelectorAll("button");
  buttons[0]?.addEventListener("click",()=>paginateTableBody(tbody,page-1));
  buttons[1]?.addEventListener("click",()=>paginateTableBody(tbody,page+1));
}
function enableAutomaticTablePagination(){
  document.querySelectorAll("#repView tbody[id],#adminView tbody[id]").forEach(tbody=>{
    if(tbody.dataset.paginationBound==="1")return;
    tbody.dataset.paginationBound="1";
    const observer=new MutationObserver(()=>paginateTableBody(tbody,1));
    observer.observe(tbody,{childList:true});
    paginateTableBody(tbody,1);
  });
}


function setAdminGuide(name){
  const main=name==="main", commission=name==="commission", users=name==="users";
  $("#adminMainGuide")?.classList.toggle("hidden",!main);
  $("#adminCommissionGuide")?.classList.toggle("hidden",!commission);
  $("#adminUsersGuide")?.classList.toggle("hidden",!users);
  $("#adminGuideMainBtn")?.classList.toggle("active",main);
  $("#adminGuideCommissionBtn")?.classList.toggle("active",commission);
  $("#adminGuideUsersBtn")?.classList.toggle("active",users);
  if(commission){
    renderCommissionGuide();
    ensureTableExportButtons("#adminCommissionGuide");
  }
  if(users) updateManualUserRoleFields();
  enableAutomaticTablePagination();
}
$("#adminGuideMainBtn")?.addEventListener("click",()=>setAdminGuide("main"));
$("#adminGuideUsersBtn")?.addEventListener("click",()=>setAdminGuide("users"));
$("#adminGuideCommissionBtn")?.addEventListener("click",()=>setAdminGuide("commission"));

$("#adminGuideReopenDayBtn")?.addEventListener("click",()=>{
  setAdminGuide("main");
  const card=$("#managerReopenDayCard");
  card?.classList.remove("hidden");
  setTimeout(()=>card?.scrollIntoView({behavior:"smooth",block:"center"}),60);
});

function maybeCelebrateMonthlyGoal(monthTotal,target){
  if(profile?.role!=="rep"||Number(target||0)<=0||Number(monthTotal||0)<Number(target||0))return;
  const key=`sapece_goal_celebrated_${user?.id||"user"}_${monthNow()}`;
  if(localStorage.getItem(key)==="1")return;
  const box=$("#goalCelebration");
  if(!box)return;
  $("#goalCelebrationText").textContent=`Você alcançou ${money(monthTotal)} em vendas e atingiu sua meta mensal de ${money(target)}. Excelente resultado!`;
  box.classList.remove("hidden");
  localStorage.setItem(key,"1");
}
$("#closeGoalCelebration")?.addEventListener("click",()=>$("#goalCelebration")?.classList.add("hidden"));

async function loadProfile(){
  const {data,error}=await sb.from("profiles").select("*").eq("user_id",user.id).maybeSingle();
  if(error) throw error; profile=data;
}
async function boot(){
  const {data:{session}}=await sb.auth.getSession();
  if(!session){
    user=null;profile=null;showOnly("#authView");$("#logoutBtn").classList.add("hidden");$("#resetPanelBtn")?.classList.add("hidden");$("#sessionName").textContent="";return;
  }
  user=session.user; await loadProfile();
  if(!profile){showOnly("#authView");$("#sessionName").textContent=user.email||"";$("#logoutBtn").classList.remove("hidden");return;}
  if(profile.active===false || profile.removed_at){
    await sb.auth.signOut();
    user=null;profile=null;showOnly("#authView");$("#logoutBtn").classList.add("hidden");$("#resetPanelBtn")?.classList.add("hidden");
    return setMsg($("#loginMsg"),"Este cadastro está inativo. Procure o Administrador Geral.");
  }
  $("#sessionName").textContent=profile.name;$("#logoutBtn").classList.remove("hidden");
  if(profile.must_change_password){
    showOnly("#forcePasswordView");
    return;
  }
  if(["admin","sub_admin","regional_manager","divisional_manager"].includes(profile.role)){
    showOnly("#adminView");
    $("#adminMonth").value=$("#adminMonth").value||monthNow();
    const isMainAdmin=profile.role==="admin";
    const isSubAdmin=profile.role==="sub_admin";
    const isRegional=profile.role==="regional_manager";
    const isDivisional=profile.role==="divisional_manager";

    $("#managerRoleBadge").textContent=isMainAdmin
      ?"Administrador principal"
      :isSubAdmin
        ?"Subadministrador"
        :isRegional
          ?`Gerente Regional — ${(profile.managed_states||[]).join(", ")||"sem região definida"}`
          :"Gerente Divisional — visão geral";
    $("#managerRoleBadge").classList.toggle("sub",!isMainAdmin);
    $("#managerRoleBadge").classList.toggle("regional-badge",isRegional);

    // Cadastros de representantes são exclusivos do Administrador Geral.
    $("#adminGuideUsersBtn")?.classList.toggle("hidden",!isMainAdmin);
    $("#resetPanelBtn")?.classList.toggle("hidden",!isMainAdmin);
    if(isMainAdmin) updateManualUserRoleFields();

    $("#userManagementCard")?.classList.toggle("hidden",isDivisional);
    $("#itemGoalCreateCard")?.classList.toggle("hidden",isDivisional);
    $("#distributorManagerCard")?.classList.toggle("hidden",isDivisional);
    if($("#distributorManagerHint")){
      $("#distributorManagerHint").textContent=isRegional
        ? `As distribuidoras que você cadastrar ficarão disponíveis somente para sua região: ${(profile.managed_states||[]).join(", ")||"REGIÃO NÃO DEFINIDA"}.`
        : "Cadastre distribuidoras e acompanhe os valores separados. Distribuidoras globais ficam disponíveis para todas as regiões.";
    }
    $("#divisionalSummaryCard")?.classList.toggle("hidden",!isDivisional);
    $("#divisionalOnlyDashboard")?.classList.toggle("hidden",!isDivisional);

    // O painel Divisional é somente consulta e possui uma composição própria.
    [
      "#adminSalesHistoryCard",
      "#itemGoalsTrackingCard",
      "#managerCnpjRankingCard",
      "#legacyEvolutionRankingGrid",
      "#repDistributorBreakdownCard"
    ].forEach(sel=>$(sel)?.classList.toggle("hidden",isDivisional));

    // Não mostrar telas de edição/cadastro no Divisional.
    $("#itemGoalCreateCard")?.classList.toggle("hidden",isDivisional);
    $("#distributorManagerCard")?.classList.toggle("hidden",isDivisional);
    $("#userManagementCard")?.classList.toggle("hidden",isDivisional);

    // Manter o resumo simples por distribuidora no Divisional.
    $("#distributorSalesCard")?.classList.toggle("hidden",false);

    if($("#teamResultsTitle")) $("#teamResultsTitle").textContent=isDivisional?"Resultado geral por Especialista":"Equipe";
    if($("#teamResultsSubtitle")) $("#teamResultsSubtitle").textContent=isDivisional
      ?"Resultado individual de cada especialista no mês selecionado."
      :"Quem lançou hoje e como está o mês.";
    const distSalesCard=$("#distributorSalesCard");
    if(distSalesCard && isDivisional){
      const h2=distSalesCard.querySelector("h2");
      const p=distSalesCard.querySelector(".muted");
      if(h2) h2.textContent="Total vendido por Distribuidora";
      if(p) p.textContent="Resumo simples do total vendido por cada distribuidora no período selecionado.";
    }

    if($("#userManagementHint")) $("#userManagementHint").textContent=isMainAdmin
      ?"Administrador Geral: altere acesso, cargo/função, estado/região, meta, status e senha dos usuários."
      :isRegional
        ?"Gerente Regional: permissões operacionais de Sub ADM apenas para os especialistas da sua região."
        :"Subadministrador: defina cargo/função e meta mensal dos cadastrados. Perfis de acesso, região, status e senha ficam reservados ao Administrador Geral.";
    initSalesDateFilters();
    setAdminGuide("main");
    await loadAdmin();
    enableAutomaticTablePagination();
  } else {
    $("#resetPanelBtn")?.classList.add("hidden");
    showOnly("#repView");
    setRepTab("sales");
    $("#repTitle").textContent=`${profile.job_title?profile.job_title+" — ":""}${profile.name}`;
    if($("#orderDate")) $("#orderDate").value=today();
    initSalesDateFilters();
    await loadRep();
    enableAutomaticTablePagination();
    await maybeShowTomorrowCommissionAlert();
    startWebDailyReminderScheduler();
  }
}

$("#loginForm").addEventListener("submit",async e=>{
  e.preventDefault(); setMsg($("#loginMsg"),"");
  const {error}=await sb.auth.signInWithPassword({email:$("#loginEmail").value.trim(),password:$("#loginPassword").value});
  if(error) return setMsg($("#loginMsg"),"E-mail ou senha inválidos.");
  await boot();
});
$("#forcePasswordForm")?.addEventListener("submit",async e=>{
  e.preventDefault();setMsg($("#forcePasswordMsg"),"");
  const p1=$("#forceNewPassword").value,p2=$("#forceConfirmPassword").value;
  if(p1!==p2)return setMsg($("#forcePasswordMsg"),"As senhas não coincidem.");
  if(p1.length<8)return setMsg($("#forcePasswordMsg"),"Use pelo menos 8 caracteres.");
  if(p1==="redefinirsenha")return setMsg($("#forcePasswordMsg"),"Escolha uma senha diferente da senha temporária.");
  const {error}=await sb.auth.updateUser({password:p1});
  if(error)return setMsg($("#forcePasswordMsg"),error.message);
  const {error:rpcError}=await sb.rpc("complete_password_change");
  if(rpcError)return setMsg($("#forcePasswordMsg"),rpcError.message);
  setMsg($("#forcePasswordMsg"),"Senha alterada com sucesso. Liberando seu acesso...","ok");
  await loadProfile();setTimeout(()=>boot(),600);
});

$("#logoutBtn").addEventListener("click",async()=>{if(webReminderTimer){clearInterval(webReminderTimer);webReminderTimer=null;}await sb.auth.signOut();await boot();});



function setRepTab(tab){
  const tabs={sales:"#repSalesTab",commission:"#repCommissionTab",agenda:"#repAgendaTab",clients:"#repClientBaseTab",mobile:"#repMobileTab"};
  Object.entries(tabs).forEach(([key,sel])=>$(sel)?.classList.toggle("hidden",key!==tab));
  const nav={sales:"#repNavSales",commission:"#repNavCommission",agenda:"#repNavAgenda",clients:"#repNavClients",mobile:"#repNavMobile"};
  Object.entries(nav).forEach(([key,sel])=>$(sel)?.classList.toggle("active",key===tab));
  if(tab==="clients") loadClientBase();
  if(tab==="commission") loadRepCommissionTracking();
  if(tab==="agenda") loadRepAgenda();
  if(tab==="mobile") loadMobileDownloadTab();
}

$("#repNavSales")?.addEventListener("click",()=>setRepTab("sales"));
$("#repNavCommission")?.addEventListener("click",()=>setRepTab("commission"));
$("#repNavAgenda")?.addEventListener("click",()=>setRepTab("agenda"));
$("#repNavClients")?.addEventListener("click",()=>setRepTab("clients"));
$("#repNavMobile")?.addEventListener("click",()=>setRepTab("mobile"));
function loadMobileDownloadTab(){
  const cfg=window.APP_CONFIG||{};
  const url=String(cfg.MOBILE_APK_URL||"").trim();
  const version=String(cfg.MOBILE_VERSION||"—").trim();
  const btn=$("#mobileDownloadBtn");
  const msg=$("#mobileDownloadMsg");
  if($("#mobileVersionLabel")) $("#mobileVersionLabel").textContent=version;
  if(!btn) return;
  if(/^https:\/\//i.test(url)){
    btn.href=url;
    btn.classList.remove("is-disabled");
    btn.removeAttribute("aria-disabled");
    btn.textContent="BAIXAR SAPECE MOBILE";
    if(msg){msg.textContent="Download oficial disponível.";msg.className="msg ok";}
  }else{
    btn.href="#";
    btn.classList.add("is-disabled");
    btn.setAttribute("aria-disabled","true");
    btn.textContent="DOWNLOAD EM BREVE";
    if(msg){msg.textContent="O link do APK ainda não foi configurado pelo administrador.";msg.className="msg";}
  }
}

$("#mobileDownloadBtn")?.addEventListener("click",e=>{
  if(e.currentTarget.getAttribute("aria-disabled")==="true") e.preventDefault();
});
$("#webReminderToggleBtn")?.addEventListener("click",toggleWebDailyReminders);
$("#webReminderFlashClose")?.addEventListener("click",()=>$("#webReminderFlash")?.classList.add("hidden"));

$("#refreshActionCenterBtn")?.addEventListener("click",()=>loadRepActionCenter());
$("#actionPendingOrdersBtn")?.addEventListener("click",()=>{setRepTab("sales");$("#repOrdersCard")?.scrollIntoView({behavior:"smooth",block:"start"});});
$("#actionTomorrowAgendaBtn")?.addEventListener("click",()=>setRepTab("agenda"));
$("#actionTomorrowCommissionBtn")?.addEventListener("click",()=>setRepTab("commission"));
$("#actionOverdueCommissionBtn")?.addEventListener("click",()=>setRepTab("commission"));

function resetClientBaseForm(){
  $("#clientBaseEditId").value="";
  $("#clientBaseCnpj").value="";
  $("#clientBaseLegalName").value="";
  $("#clientBaseDefinition").value="independente";
  $("#clientBaseBuyer").value="";
  $("#clientBasePhone").value="";
  $("#clientBaseCity").value="";
  $("#clientBaseState").value="";
  $("#clientBaseNetworkName").value="";
  $("#clientBaseUnitType").value="matriz";
  $("#clientBaseParentMatrix").value="";
  $("#clientBaseCancelEdit").classList.add("hidden");
  updateClientBaseDefinitionUI();
  setMsg($("#clientBaseMsg"),"");
}

function updateClientBaseDefinitionUI(){
  const isNetwork=$("#clientBaseDefinition").value==="rede";
  $("#clientBaseNetworkWrap").classList.toggle("hidden",!isNetwork);
  $("#clientBaseNetworkDetails").classList.toggle("hidden",!isNetwork);

  if(!isNetwork){
    $("#clientBaseNetworkName").value="";
    $("#clientBaseUnitType").value="matriz";
    $("#clientBaseParentMatrix").value="";
    $("#clientBaseMatrixWrap").classList.add("hidden");
    return;
  }

  const isBranch=$("#clientBaseUnitType").value==="filial";
  $("#clientBaseMatrixWrap").classList.toggle("hidden",!isBranch);
  if(!isBranch) $("#clientBaseParentMatrix").value="";
}

$("#clientBaseDefinition")?.addEventListener("change",updateClientBaseDefinitionUI);
$("#clientBaseUnitType")?.addEventListener("change",updateClientBaseDefinitionUI);
$("#clientBaseCancelEdit")?.addEventListener("click",resetClientBaseForm);

async function loadClientBase(){
  if(!user || profile?.role!=="rep") return;
  setMsg($("#clientBaseMsg"),"");

  const [
    {data,error},
    {data:operationalCustomers,error:ocErr},
    {data:historicalOrders,error:hoErr}
  ]=await Promise.all([
    sb.from("client_base").select("*").eq("user_id",user.id).order("legal_name"),
    sb.from("customers").select("id,cnpj,legal_name").eq("user_id",user.id),
    sb.from("sales_orders").select("id,cnpj,legal_name,order_number,order_date").eq("user_id",user.id).order("order_date",{ascending:false}).limit(5000)
  ]);

  if(error||ocErr||hoErr){
    setMsg($("#clientBaseMsg"),(error||ocErr||hoErr).message);
    return;
  }

  clientBaseCache=data||[];

  const independent=clientBaseCache.filter(c=>c.definition==="independente").length;
  const matrices=clientBaseCache.filter(c=>c.definition==="rede"&&c.unit_type==="matriz").length;
  const branches=clientBaseCache.filter(c=>c.definition==="rede"&&c.unit_type==="filial").length;
  const valid=independent+matrices;
  const all=independent+matrices+branches;

  $("#clientBaseCountValid").textContent=valid;
  $("#clientBaseCountAll").textContent=all;
  $("#clientBaseCountMatrices").textContent=matrices;
  $("#clientBaseCountBranches").textContent=branches;

  const matrixRows=clientBaseCache.filter(c=>c.definition==="rede"&&c.unit_type==="matriz");
  $("#clientBaseParentMatrix").innerHTML='<option value="">Selecione a matriz...</option>'+matrixRows.map(c=>`<option value="${c.id}">${escapeHtml(c.legal_name)} — ${formatCNPJ(c.cnpj)}</option>`).join("");

  const byId=Object.fromEntries(clientBaseCache.map(c=>[String(c.id),c]));

  $("#clientBaseTable").innerHTML=clientBaseCache.map(c=>{
    let definitionLabel=c.definition==="independente"?"Independente":"Rede";
    let unitLabel="—", cls="independent";
    if(c.definition==="rede"&&c.unit_type==="matriz"){unitLabel="Matriz";cls="";}
    if(c.definition==="rede"&&c.unit_type==="filial"){unitLabel="Filial";cls="branch";}
    const matrixName=c.parent_matrix_id?(byId[String(c.parent_matrix_id)]?.legal_name||"Matriz"):"—";
    return `<tr>
      <td><span class="cnpj-chip">${formatCNPJ(c.cnpj)}</span></td>
      <td><strong>${escapeHtml(c.legal_name)}</strong></td>
      <td>${escapeHtml(c.city||"—")}</td>
      <td>${escapeHtml(c.state||"—")}</td>
      <td>${definitionLabel}</td>
      <td><span class="client-type-pill ${cls}">${unitLabel}</span></td>
      <td>${escapeHtml(matrixName)}</td>
      <td>${escapeHtml(c.buyer_name||"—")}</td>
      <td>${escapeHtml(c.phone||"—")}</td>
      <td>${escapeHtml(c.network_name||"—")}</td>
      <td>
        <button class="btn btn-xs btn-light" onclick="editClientBase(${c.id})">Editar</button>
        <button class="btn btn-xs btn-light danger" onclick="deleteClientBase(${c.id})">Excluir</button>
      </td>
    </tr>`;
  }).join("")||`<tr><td colspan="11">Nenhum cliente cadastrado na base.</td></tr>`;

  renderClientBaseConflicts(operationalCustomers||[],historicalOrders||[]);
  ensureTableExportButtons("#repClientBaseTab");
}

function findBaseConflict(cnpj,legalName){
  const normalizedCnpj=normalizeCNPJ(cnpj);
  const normalizedName=normalizeLegalName(legalName);
  const byCnpj=clientBaseCache.find(c=>normalizeCNPJ(c.cnpj)===normalizedCnpj);
  const sameNameRows=clientBaseCache.filter(c=>normalizeLegalName(c.legal_name)===normalizedName);

  // CNPJ é a chave principal do cliente. Redes podem ter matriz e filiais com a mesma Razão Social.
  if(byCnpj){
    const baseName=normalizeLegalName(byCnpj.legal_name);
    const baseCore=normalizeLegalNameCore(byCnpj.legal_name);
    const informedCore=normalizeLegalNameCore(legalName);
    if(baseName!==normalizedName && baseCore!==informedCore){
      return {type:"cnpj_name",base:byCnpj,message:`O CNPJ ${formatCNPJ(normalizedCnpj)} está cadastrado na Base como "${byCnpj.legal_name}".`};
    }
    return null;
  }

  // Só tratamos a Razão como vínculo exclusivo quando ela existe em um único CNPJ na Base.
  if(sameNameRows.length===1 && normalizeCNPJ(sameNameRows[0].cnpj)!==normalizedCnpj){
    const byName=sameNameRows[0];
    return {type:"name_cnpj",base:byName,message:`A razão "${byName.legal_name}" está cadastrada com o CNPJ ${formatCNPJ(byName.cnpj)}.`};
  }
  return null;
}

function renderClientBaseConflicts(customers,orders){
  const raw=[];
  (customers||[]).forEach(c=>{
    const conflict=findBaseConflict(c.cnpj,c.legal_name);
    if(conflict) raw.push({origin:"Cadastro de pedidos",cnpj:c.cnpj,legal_name:c.legal_name,...conflict});
  });
  (orders||[]).forEach(o=>{
    const conflict=findBaseConflict(o.cnpj,o.legal_name);
    if(conflict) raw.push({origin:`Pedido ${o.order_number||"—"} • ${o.order_date||""}`,cnpj:o.cnpj,legal_name:o.legal_name,...conflict});
  });

  const seen=new Set();
  const conflicts=raw.filter(c=>{
    const key=[normalizeCNPJ(c.cnpj),normalizeLegalNameCore(c.legal_name),c.type,c.base?.id].join("|");
    if(seen.has(key))return false;
    seen.add(key);return true;
  });

  const card=$("#clientBaseConflictCard");
  if(!conflicts.length){
    card?.classList.add("hidden");
    $("#clientBaseConflictTable").innerHTML="";
    $("#clientBaseConflictCount").textContent="0 conflito(s)";
    return;
  }

  card?.classList.remove("hidden");
  $("#clientBaseConflictCount").textContent=`${conflicts.length} conflito(s)`;
  $("#clientBaseConflictTable").innerHTML=conflicts.map(c=>`<tr>
    <td>${escapeHtml(c.origin)}</td>
    <td><span class="cnpj-chip">${formatCNPJ(c.cnpj)}</span></td>
    <td>${escapeHtml(c.legal_name||"—")}</td>
    <td><strong>${formatCNPJ(c.base.cnpj)} — ${escapeHtml(c.base.legal_name)}</strong></td>
    <td>Revise o cadastro/pedido e mantenha o CNPJ e a Razão exatamente como estão na Base Clientes.</td>
  </tr>`).join("");
}

window.editClientBase=(id)=>{
  const c=clientBaseCache.find(x=>Number(x.id)===Number(id));
  if(!c) return;

  $("#clientBaseEditId").value=c.id;
  $("#clientBaseCnpj").value=formatCNPJ(c.cnpj);
  $("#clientBaseLegalName").value=c.legal_name||"";
  $("#clientBaseDefinition").value=c.definition||"independente";
  $("#clientBaseBuyer").value=c.buyer_name||"";
  $("#clientBasePhone").value=c.phone||"";
  $("#clientBaseCity").value=c.city||"";
  $("#clientBaseState").value=c.state||"";
  $("#clientBaseNetworkName").value=c.network_name||"";
  $("#clientBaseUnitType").value=c.unit_type||"matriz";
  updateClientBaseDefinitionUI();
  $("#clientBaseParentMatrix").value=c.parent_matrix_id||"";
  $("#clientBaseCancelEdit").classList.remove("hidden");
  $("#clientBaseForm").scrollIntoView({behavior:"smooth",block:"start"});
};

window.deleteClientBase=async(id)=>{
  const name=clientBaseCache.find(x=>Number(x.id)===Number(id))?.legal_name||"este cliente";
  if(!confirm(`Excluir "${name}" da Base Clientes?`)) return;
  const {error}=await sb.from("client_base").delete().eq("id",id).eq("user_id",user.id);
  if(error){
    alert(error.message);
    return;
  }
  await loadClientBase();
};


function clientBaseExportRows(){
  const byId=Object.fromEntries((clientBaseCache||[]).map(c=>[String(c.id),c]));
  return [...(clientBaseCache||[])].sort((a,b)=>String(a.legal_name||"").localeCompare(String(b.legal_name||""))).map(c=>({
    CNPJ:formatCNPJ(c.cnpj),
    "Razão Social":c.legal_name||"",
    Cidade:c.city||"",
    Estado:c.state||"",
    Definição:c.definition==="rede"?"Rede":"Independente",
    Unidade:c.definition==="rede"?(c.unit_type==="filial"?"Filial":"Matriz"):"—",
    Matriz:c.parent_matrix_id?(byId[String(c.parent_matrix_id)]?.legal_name||"Matriz"):"—",
    Comprador:c.buyer_name||"",
    Telefone:c.phone||"",
    Rede:c.network_name||""
  }));
}

$("#clientBaseExportCsvBtn")?.addEventListener("click",()=>{
  const rows=clientBaseExportRows();
  if(!rows.length)return alert("Não há clientes cadastrados para exportar.");
  const headers=["CNPJ","Razão Social","Cidade","Estado","Definição","Unidade","Matriz","Comprador","Telefone","Rede"];
  const esc=v=>`"${String(v??"").replaceAll('"','""')}"`;
  const lines=[headers.map(esc).join(";"),...rows.map(r=>headers.map(h=>esc(r[h])).join(";"))];
  const blob=new Blob(["\ufeff"+lines.join("\r\n")],{type:"text/csv;charset=utf-8;"});
  const url=URL.createObjectURL(blob),a=document.createElement("a");
  a.href=url;a.download="base-clientes.csv";
  document.body.appendChild(a);a.click();a.remove();URL.revokeObjectURL(url);
});

$("#clientBaseExportPdfBtn")?.addEventListener("click",()=>{
  const rows=clientBaseExportRows();
  if(!rows.length)return alert("Não há clientes cadastrados para exportar.");
  const w=window.open("","_blank");
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Base Clientes</title>
  <style>body{font-family:Arial;padding:24px;color:#222}h1{color:#0b6b3a}table{width:100%;border-collapse:collapse;font-size:10px}th,td{border:1px solid #ddd;padding:6px;text-align:left}th{background:#eef7f1}</style>
  </head><body><h1>Base Clientes — ${escapeHtml(profile?.name||"Representante")}</h1><p>Total de cadastros: ${rows.length}</p>
  <table><thead><tr><th>CNPJ</th><th>Razão Social</th><th>Cidade</th><th>Estado</th><th>Definição</th><th>Unidade</th><th>Matriz</th><th>Comprador</th><th>Telefone</th><th>Rede</th></tr></thead>
  <tbody>${rows.map(r=>`<tr><td>${escapeHtml(r.CNPJ)}</td><td>${escapeHtml(r["Razão Social"])}</td><td>${escapeHtml(r.Cidade)}</td><td>${escapeHtml(r.Estado)}</td><td>${escapeHtml(r["Definição"])}</td><td>${escapeHtml(r.Unidade)}</td><td>${escapeHtml(r.Matriz)}</td><td>${escapeHtml(r.Comprador)}</td><td>${escapeHtml(r.Telefone)}</td><td>${escapeHtml(r.Rede)}</td></tr>`).join("")}</tbody></table>
  <script>window.onload=()=>window.print()<\/script></body></html>`);
  w.document.close();
});

$("#clientBaseCnpj")?.addEventListener("input",()=>{
  const d=normalizeCNPJ($("#clientBaseCnpj").value);
  $("#clientBaseCnpj").value=d.length===14?formatCNPJ(d):d;
});

$("#clientBaseForm")?.addEventListener("submit",async e=>{
  e.preventDefault();
  setMsg($("#clientBaseMsg"),"");

  const editId=Number($("#clientBaseEditId").value||0);
  const cnpj=normalizeCNPJ($("#clientBaseCnpj").value);
  const legal_name=$("#clientBaseLegalName").value.trim();
  const definition=$("#clientBaseDefinition").value;
  const buyer_name=$("#clientBaseBuyer").value.trim()||null;
  const phone=$("#clientBasePhone").value.trim()||null;
  const city=$("#clientBaseCity").value.trim();
  const state=$("#clientBaseState").value.trim().toUpperCase();

  if(cnpj.length!==14)return setMsg($("#clientBaseMsg"),"Informe um CNPJ válido com 14 dígitos.");
  if(!legal_name)return setMsg($("#clientBaseMsg"),"Informe a razão social.");
  if(!city)return setMsg($("#clientBaseMsg"),"Informe a cidade.");
  if(!state)return setMsg($("#clientBaseMsg"),"Informe o estado.");

  let unit_type=null, network_name=null, parent_matrix_id=null;

  if(definition==="rede"){
    network_name=$("#clientBaseNetworkName").value.trim();
    unit_type=$("#clientBaseUnitType").value;
    if(!network_name)return setMsg($("#clientBaseMsg"),"Informe o nome da rede.");

    if(unit_type==="filial"){
      parent_matrix_id=Number($("#clientBaseParentMatrix").value||0);
      if(!parent_matrix_id)return setMsg($("#clientBaseMsg"),"Selecione a matriz desta filial.");
      if(editId && parent_matrix_id===editId)return setMsg($("#clientBaseMsg"),"Uma unidade não pode ser matriz dela mesma.");
    }
  }

  const row={
    user_id:user.id,
    cnpj,
    legal_name,
    definition,
    unit_type,
    buyer_name,
    phone,
    city,
    state,
    network_name,
    parent_matrix_id,
    active:true
  };

  let result;
  if(editId){
    result=await sb.from("client_base").update(row).eq("id",editId).eq("user_id",user.id);
  }else{
    result=await sb.from("client_base").insert(row);
  }

  if(result.error)return setMsg($("#clientBaseMsg"),result.error.message);

  setMsg($("#clientBaseMsg"),editId?"Cliente atualizado com sucesso.":"Cliente cadastrado com sucesso.","ok");
  resetClientBaseForm();
  await loadClientBase();
});

async function loadRep(){
  if($("#orderDate")&&!$("#orderDate").value) $("#orderDate").value=today();
  loadOrderCampaignItems($("#orderDate")?.value||today()).catch(err=>console.error("Campanhas:",err));

  const {start,end}=repSalesRange();
  if(!validateDateRange(start,end,$("#saleMsg")))return;

  const mk=monthNow(),monthRange=defaultRangeForMonth(mk);
  const [{data,error},{data:monthRows,error:monthErr}]=await Promise.all([
    sb.from("daily_sales")
      .select("*")
      .eq("user_id",user.id)
      .gte("sale_date",start)
      .lte("sale_date",end)
      .order("sale_date",{ascending:false}),
    sb.from("daily_sales")
      .select("sale_date,amount")
      .eq("user_id",user.id)
      .gte("sale_date",monthRange.start)
      .lte("sale_date",monthRange.end)
  ]);
  if(error||monthErr)return setMsg($("#saleMsg"),(error||monthErr).message);

  const rows=data||[];
  const monthlyRows=monthRows||[];
  const periodTotal=rows.reduce((s,r)=>s+Number(r.amount||0),0);
  const monthlyTotal=monthlyRows.reduce((s,r)=>s+Number(r.amount||0),0);
  const td=(start<=today()&&end>=today())?(rows.find(r=>r.sale_date===today())?.amount||0):0;
  const target=Number(profile.monthly_target||0);
  const rem=Math.max(target-monthlyTotal,0),days=businessDaysRemaining(monthNow()),need=days?rem/days:rem,p=target>0?monthlyTotal/target:0;

  $("#repToday").textContent=money(td);
  $("#repMonth").textContent=money(periodTotal);
  $("#repTarget").textContent=money(target);
  $("#repPct").textContent=target>0?percent(p):"—";
  $("#repRemaining").textContent=target>0?`Faltam ${money(rem)}`:"Meta não definida";
  $("#repProgress").style.width=`${Math.min(p*100,100)}%`;
  $("#repDailyNeed").textContent=target>0?`Média necessária: ${money(need)}/dia útil`:"Média necessária: —";
  $("#repDaysLeft").textContent=`Dias úteis restantes: ${days}`;

  $("#repHistory").innerHTML=rows.map(r=>`<tr><td>${r.sale_date.split("-").reverse().join("/")}</td><td>${money(r.amount)}</td><td>${(r.note==="Total automático dos pedidos"||r.note==="Total automático dos pedidos finalizados")?"Pedidos finalizados":escapeHtml(r.note||"—")}</td></tr>`).join("")||`<tr><td colspan="3">Nenhum pedido no período selecionado.</td></tr>`;

  await loadRepDistributorSummary();
  await loadRepOrders();
  ensureTableExportButtons("#repView");
  enableAutomaticTablePagination();
  maybeCelebrateMonthlyGoal(monthlyTotal,target);

  // Contagem de campanha é apenas leitura e não interfere no carregamento das vendas.
  loadRepCampaignProgress().catch(err=>{
    console.error("Contagem de campanhas:",err);
    const status=$("#repItemGoalStatus");
    if(status)status.textContent="Erro";
    setMsg($("#repItemGoalsMsg"),"Não foi possível atualizar a contagem das campanhas. As vendas permanecem carregadas normalmente.");
  });
}


async function loadRepCampaignProgress(){
  if(!user||profile?.role!=="rep")return;

  const status=$("#repItemGoalStatus");
  const table=$("#repItemGoalCountTable");
  if(!status||!table)return;

  status.textContent="Carregando…";
  setMsg($("#repItemGoalsMsg"),"");

  const refDate=$("#orderDate")?.value||today();

  try{
    const {data:goals,error:gErr}=await sb.from("item_goals")
      .select("id,item_name,target_quantity,start_date,end_date,active,assigned_user_id")
      .eq("active",true)
      .lte("start_date",refDate)
      .gte("end_date",refDate)
      .or(`assigned_user_id.is.null,assigned_user_id.eq.${user.id}`)
      .order("item_name");
    if(gErr)throw gErr;

    const myGoals=goals||[];
    if(!myGoals.length){
      $("#repCampaignGoalCount").textContent="0";
      $("#repCampaignSoldCount").textContent="0";
      $("#repCampaignHitCount").textContent="0";
      status.textContent="Sem campanhas";
      table.innerHTML='<tr><td colspan="5">Nenhum item em campanha para esta data.</td></tr>';
      return;
    }

    const ids=myGoals.map(g=>g.id);
    const minStart=myGoals.reduce((m,g)=>!m||g.start_date<m?g.start_date:m,null);
    const maxEnd=myGoals.reduce((m,g)=>!m||g.end_date>m?g.end_date:m,null);

    const [{data:campaignRows,error:cErr},{data:finalizedOrders,error:foErr}]=await Promise.all([
      sb.from("order_campaign_items")
        .select("order_id,goal_id,quantity,report_date")
        .eq("user_id",user.id)
        .in("goal_id",ids)
        .gte("report_date",minStart)
        .lte("report_date",maxEnd),
      sb.from("sales_orders")
        .select("id")
        .eq("user_id",user.id)
        .gte("order_date",minStart)
        .lte("order_date",maxEnd)
        .not("finalized_at","is",null)
    ]);
    if(cErr||foErr)throw (cErr||foErr);
    const finalizedIds=new Set((finalizedOrders||[]).map(o=>String(o.id)));

    const rows=myGoals.map(goal=>{
      const target=Number(goal.target_quantity||0);
      const sold=(campaignRows||[])
        .filter(r=>r.goal_id===goal.id&&finalizedIds.has(String(r.order_id)))
        .reduce((sum,r)=>sum+Number(r.quantity||0),0);
      const pct=target>0?sold/target:0;
      return {
        item:goal.item_name,
        target,
        sold,
        remaining:Math.max(target-sold,0),
        pct
      };
    }).sort((a,b)=>b.pct-a.pct||b.sold-a.sold||a.item.localeCompare(b.item));

    const totalSold=rows.reduce((s,r)=>s+r.sold,0);
    const hitCount=rows.filter(r=>r.target>0&&r.sold>=r.target).length;

    $("#repCampaignGoalCount").textContent=String(rows.length);
    $("#repCampaignSoldCount").textContent=String(totalSold);
    $("#repCampaignHitCount").textContent=String(hitCount);
    status.textContent=`${rows.length} item(ns)`;

    table.innerHTML=rows.map(r=>`<tr>
      <td><strong>${escapeHtml(r.item)}</strong></td>
      <td>${r.target} un.</td>
      <td>${r.sold} un.</td>
      <td>${r.remaining} un.</td>
      <td><strong>${percent(r.pct)}</strong><div class="progress-mini"><i style="width:${Math.min(r.pct*100,100)}%"></i></div></td>
    </tr>`).join("");

    paginateTableBody(table,1);
  }catch(err){
    console.error("Erro na contagem das campanhas:",err);
    status.textContent="Erro";
    table.innerHTML='<tr><td colspan="5">A contagem das campanhas não pôde ser carregada.</td></tr>';
    setMsg($("#repItemGoalsMsg"),"Erro ao carregar a contagem das campanhas. Isso não altera nem bloqueia os dados de vendas.");
  }
}

async function loadRepOrders(){
  if(!user || profile?.role!=="rep") return;
  if($("#orderDate")&&!$("#orderDate").value) $("#orderDate").value=today();

  const {start,end}=repSalesRange();
  const [
    {data:customers,error:cErr},
    {data:orders,error:oErr},
    {data:distributors,error:dErr},
    {data:baseClients,error:bErr},
    {data:closures,error:clErr}
  ]=await Promise.all([
    sb.from("customers").select("*").eq("user_id",user.id).order("legal_name"),
    sb.from("sales_orders").select("*").eq("user_id",user.id).gte("order_date",start).lte("order_date",end).order("order_date",{ascending:false}),
    sb.from("distributors").select("id,name,active").eq("active",true).order("name"),
    sb.from("client_base").select("*").eq("user_id",user.id).eq("active",true).order("legal_name"),
    sb.from("rep_day_closures").select("sale_date,finalized_at,closure_type,no_sale_reason").eq("user_id",user.id).gte("sale_date",start).lte("sale_date",end)
  ]);

  if(cErr||oErr||dErr||bErr||clErr){
    console.error(cErr||oErr||dErr||bErr||clErr);
    return setMsg($("#orderMsg"),(cErr||oErr||dErr||bErr||clErr).message);
  }

  repCustomersCache=customers||[];
  repOrdersCache=orders||[];
  repDayClosuresCache=closures||[];
  clientBaseCache=baseClients||[];

  const activeDistributors=distributors||[];
  $("#orderDistributor").innerHTML='<option value="">Selecione...</option>'+activeDistributors.map(d=>`<option value="${d.id}">${escapeHtml(d.name)}</option>`).join("");
  repOrderDistributorMap=Object.fromEntries(activeDistributors.map(d=>[String(d.id),d.name]));

  const orderClients=clientBaseCache.length?clientBaseCache:repCustomersCache;
  $("#customerCnpjList").innerHTML=orderClients.map(c=>`<option value="${formatCNPJ(c.cnpj)}">${escapeHtml(c.legal_name)}</option>`).join("");
  $("#customerNameList").innerHTML=orderClients.map(c=>`<option value="${escapeHtml(c.legal_name)}">${formatCNPJ(c.cnpj)}</option>`).join("");

  let campaignRows=[];
  try{
    const orderIds=repOrdersCache.map(o=>o.id);
    if(orderIds.length){
      const {data,error}=await sb.from("order_campaign_items").select("*").eq("user_id",user.id).in("order_id",orderIds);
      if(error)throw error;
      campaignRows=data||[];
    }
  }catch(err){
    console.error("Histórico de campanhas:",err);
  }

  repOrderCampaignMap={};
  campaignRows.forEach(row=>{
    repOrderCampaignMap[String(row.order_id)]||=[];
    repOrderCampaignMap[String(row.order_id)].push(row);
  });

  $("#repOrdersTable").innerHTML=repOrdersCache.map(o=>{
    const campaign=repOrderCampaignMap[String(o.id)]||[];
    const campaignQty=campaign.reduce((s,r)=>s+Number(r.quantity||0),0);
    const commission=campaign.reduce((s,r)=>s+commissionLineTotal(r),0);
    return `<tr>
      <td>${o.order_date.split("-").reverse().join("/")}</td>
      <td><span class="cnpj-chip">${formatCNPJ(o.cnpj)}</span></td>
      <td>${escapeHtml(o.legal_name)}</td>
      <td>${escapeHtml(o.city||"—")}</td>
      <td>${escapeHtml(o.state||"—")}</td>
      <td>${escapeHtml(repOrderDistributorMap[String(o.distributor_id)]||"Distribuidora")}</td>
      <td>${escapeHtml(o.order_number)}</td>
      <td><strong>${Number(o.sku_count||0)}</strong></td>
      <td>${campaign.length?`${campaign.length} item(ns) • ${campaignQty} un.`:"—"}</td>
      <td>${commission>0?money(commission):"—"}</td>
      <td>${money(o.amount)}</td>
      <td>${o.finalized_at
        ? `<span class="locked-sale-badge">✅ Finalizado</span>`
        : `<span class="standby-sale-badge">⏳ Standby</span>`}</td>
      <td><div class="action-row">
        <button class="btn btn-xs btn-light" type="button" onclick="openClientHistory('${o.cnpj}')">Histórico</button>
        ${o.finalized_at
          ? ''
          : `<button class="btn btn-xs btn-light danger" type="button" onclick="deleteRepPendingOrder(${o.id})">Apagar</button>`}
      </div></td>
    </tr>`;
  }).join("")||`<tr><td colspan="13">Nenhum pedido registrado no período selecionado.</td></tr>`;

  const finalizedOrders=repOrdersCache.filter(o=>o.finalized_at);
  const skuTotal=finalizedOrders.reduce((s,o)=>s+Number(o.sku_count||0),0);
  $("#repSkuTotal").textContent=String(skuTotal);
  $("#repSkuOrders").textContent=String(finalizedOrders.length);
  $("#repSkuAverage").textContent=finalizedOrders.length?(skuTotal/finalizedOrders.length).toFixed(1).replace(".",","):"0,0";
  $("#repSkuBand1").textContent=String(finalizedOrders.filter(o=>Number(o.sku_count||0)===1).length);
  $("#repSkuBand23").textContent=String(finalizedOrders.filter(o=>Number(o.sku_count||0)>=2&&Number(o.sku_count||0)<=3).length);
  $("#repSkuBand45").textContent=String(finalizedOrders.filter(o=>Number(o.sku_count||0)>=4&&Number(o.sku_count||0)<=5).length);
  $("#repSkuBand6").textContent=String(finalizedOrders.filter(o=>Number(o.sku_count||0)>=6).length);
  loadSkuMonthComparison().catch(err=>console.error("Comparativo SKUs:",err));

  try{renderRepCnpjRanking();}catch(err){console.error("Ranking CNPJ:",err);}
  renderCurrentOrderConflicts();
  renderDayFinalizationState();
  loadOrderCampaignItems($("#orderDate")?.value||today()).catch(err=>console.error("Campanhas:",err));
  await loadRepActionCenter();
}


async function loadSkuMonthComparison(){
  if(!user||profile?.role!=="rep"||!$("#repSkuMonthCompare"))return;
  const current=monthNow();
  const [y,m]=current.split("-").map(Number);
  const prevDate=new Date(y,m-2,1);
  const prev=`${prevDate.getFullYear()}-${String(prevDate.getMonth()+1).padStart(2,"0")}`;
  const ranges=[defaultRangeForMonth(current),defaultRangeForMonth(prev)];
  const [{data:curr,error:cErr},{data:previous,error:pErr}]=await Promise.all([
    sb.from("sales_orders").select("sku_count").eq("user_id",user.id).gte("order_date",ranges[0].start).lte("order_date",ranges[0].end).not("finalized_at","is",null),
    sb.from("sales_orders").select("sku_count").eq("user_id",user.id).gte("order_date",ranges[1].start).lte("order_date",ranges[1].end).not("finalized_at","is",null)
  ]);
  if(cErr||pErr)throw (cErr||pErr);
  const avg=rows=>rows?.length?rows.reduce((s,r)=>s+Number(r.sku_count||0),0)/rows.length:0;
  const currentAvg=avg(curr||[]),previousAvg=avg(previous||[]);
  const delta=previousAvg>0?((currentAvg-previousAvg)/previousAvg)*100:null;
  $("#repSkuCurrentMonthAvg").textContent=currentAvg.toFixed(1).replace(".",",");
  $("#repSkuPreviousMonthAvg").textContent=previousAvg.toFixed(1).replace(".",",");
  $("#repSkuMonthCompare").textContent=delta===null?"Sem base no mês anterior":`${delta>=0?"+":""}${delta.toFixed(1).replace(".",",")}% vs mês anterior`;
  $("#repSkuMonthCompare").classList.toggle("positive",delta!==null&&delta>=0);
  $("#repSkuMonthCompare").classList.toggle("negative",delta!==null&&delta<0);
}


window.deleteRepPendingOrder=async(orderId)=>{
  if(!user||profile?.role!=="rep")return;
  const order=(repOrdersCache||[]).find(o=>Number(o.id)===Number(orderId));
  if(!order)return alert("Pedido não encontrado.");
  if(order.finalized_at)return alert("Pedido finalizado não pode ser apagado pelo representante.");

  const ok=confirm(`Apagar o pedido em STANDBY ${order.order_number} de ${order.legal_name}, no valor de ${money(order.amount)}?\n\nOs itens de campanha, comissão e agenda vinculados a este pedido em standby também serão removidos.`);
  if(!ok)return;

  try{
    const {data,error}=await sb.from("sales_orders")
      .delete()
      .eq("id",order.id)
      .eq("user_id",user.id)
      .is("finalized_at",null)
      .select("id");
    if(error)throw error;
    if(!data?.length)throw new Error("O pedido não está mais em standby ou você não possui permissão para apagá-lo.");

    delete repOrderCampaignMap[String(order.id)];
    setMsg($("#orderMsg"),`Pedido ${order.order_number} apagado do standby.`,"ok");
    await loadRepOrders();
  }catch(err){
    console.error("Apagar pedido standby:",err);
    alert("Não foi possível apagar o pedido em standby: "+(err?.message||err));
  }
};

function setOrderFormLockedForDate(locked){
  const form=$("#orderForm");
  if(!form)return;
  form.querySelectorAll("input,select,button").forEach(el=>{
    if(el.id==="orderDate")return;
    el.disabled=Boolean(locked);
  });
  form.classList.toggle("order-form-locked",Boolean(locked));
}

function selectedDaySummary(){
  const dateStr=$("#orderDate")?.value||today();
  const orders=(repOrdersCache||[]).filter(o=>o.order_date===dateStr);
  const pending=orders.filter(o=>!o.finalized_at);
  const finalized=orders.filter(o=>o.finalized_at);
  const closure=(repDayClosuresCache||[]).find(c=>c.sale_date===dateStr);
  const relevant=closure?finalized:pending;
  const orderIds=new Set(relevant.map(o=>String(o.id)));
  let campaignQty=0,commissionTotal=0;
  Object.entries(repOrderCampaignMap||{}).forEach(([orderId,rows])=>{
    if(orderIds.has(String(orderId))){
      campaignQty+=(rows||[]).reduce((s,r)=>s+Number(r.quantity||0),0);
      commissionTotal+=(rows||[]).reduce((s,r)=>s+commissionLineTotal(r),0);
    }
  });
  return {dateStr,orders,pending,finalized,closure,relevant,campaignQty,commissionTotal,total:relevant.reduce((s,o)=>s+Number(o.amount||0),0),skus:relevant.reduce((s,o)=>s+Number(o.sku_count||0),0)};
}

function renderDayFinalizationState(){
  const card=$("#dayFinalizeCard"),btn=$("#finalizeDayBtn"),noSaleBtn=$("#noSaleTodayBtn");
  if(!card||!btn)return;
  const s=selectedDaySummary();
  const formatted=s.dateStr.split("-").reverse().join("/");
  $("#dayFinalizeDate").textContent=formatted;
  $("#dayFinalizeOrders").textContent=String(s.relevant.length);
  $("#dayFinalizeTotal").textContent=money(s.total);
  $("#dayFinalizeSkus").textContent=String(s.skus);
  $("#dayFinalizeCampaign").textContent=`${s.campaignQty} un.`;
  $("#dayFinalizeCommission").textContent=money(s.commissionTotal||0);
  setOrderFormLockedForDate(Boolean(s.closure));

  card.classList.toggle("is-finalized",Boolean(s.closure));
  card.classList.toggle("is-ready",!s.closure&&s.pending.length>0);
  if(s.closure){
    const isNoSale=s.closure.closure_type==="no_sale";
    $("#dayFinalizeTitle").textContent=isNoSale?"Dia finalizado sem venda":"Dia finalizado e enviado para a gerência";
    $("#dayFinalizeHint").textContent=isNoSale
      ? `Motivo informado: ${String(s.closure.no_sale_reason||"—")}`
      : "Os pedidos deste dia estão confirmados e não podem mais ser alterados pelo representante.";
    btn.disabled=true;
    btn.textContent="✅ DIA FINALIZADO";
    noSaleBtn?.classList.add("hidden");
    return;
  }

  $("#dayFinalizeTitle").textContent=s.pending.length?"Se terminou os pedidos, finalize o dia":"Pedidos do dia em standby";
  $("#dayFinalizeHint").textContent=s.pending.length
    ? "Confira os totais abaixo. Somente depois de finalizar as vendas entrarão no resultado oficial e o alerta será enviado."
    : "Cadastre todos os pedidos. Eles ficarão em standby até você confirmar o fechamento do dia.";
  btn.disabled=s.pending.length===0;
  btn.textContent=s.pending.length?`✅ FINALIZAR O DIA — CONFIRMAR ${s.pending.length} PEDIDO${s.pending.length===1?"":"S"}`:"AGUARDANDO PEDIDOS DO DIA";
  const canDeclareNoSale=s.dateStr===today() && s.orders.length===0;
  noSaleBtn?.classList.toggle("hidden",!canDeclareNoSale);
}

async function refreshSelectedDayState(){
  if(!user||profile?.role!=="rep")return;
  const dateStr=$("#orderDate")?.value||today();
  const [{data:orders,error:oErr},{data:closures,error:cErr}]=await Promise.all([
    sb.from("sales_orders").select("*").eq("user_id",user.id).eq("order_date",dateStr).order("created_at"),
    sb.from("rep_day_closures").select("sale_date,finalized_at,closure_type,no_sale_reason").eq("user_id",user.id).eq("sale_date",dateStr)
  ]);
  if(oErr||cErr){console.error(oErr||cErr);return;}
  const otherOrders=(repOrdersCache||[]).filter(o=>o.order_date!==dateStr);
  repOrdersCache=[...otherOrders,...(orders||[])];
  const otherClosures=(repDayClosuresCache||[]).filter(c=>c.sale_date!==dateStr);
  repDayClosuresCache=[...otherClosures,...(closures||[])];

  const ids=(orders||[]).map(o=>o.id);
  ids.forEach(id=>delete repOrderCampaignMap[String(id)]);
  if(ids.length){
    const {data:campaign,error}=await sb.from("order_campaign_items").select("*").eq("user_id",user.id).in("order_id",ids);
    if(!error)(campaign||[]).forEach(row=>{
      repOrderCampaignMap[String(row.order_id)]||=[];
      repOrderCampaignMap[String(row.order_id)].push(row);
    });
  }
  renderDayFinalizationState();
}

async function loadOrderCampaignItems(dateStr){
  const status=$("#orderCampaignStatus");
  const container=$("#orderCampaignItems");
  if(!status||!container)return;

  if(!user||profile?.role!=="rep"){
    status.textContent="Indisponível";
    container.innerHTML='<div class="muted">Campanhas disponíveis apenas para o perfil Representante.</div>';
    return;
  }

  const effectiveDate=dateStr||$("#orderDate")?.value||today();
  status.textContent="Carregando…";
  container.innerHTML='<div class="muted">Buscando os itens em campanha...</div>';

  try{
    const {data:goals,error}=await sb.from("item_goals")
      .select("id,item_name,target_quantity,start_date,end_date,active,assigned_user_id")
      .eq("active",true)
      .lte("start_date",effectiveDate)
      .gte("end_date",effectiveDate)
      .or(`assigned_user_id.is.null,assigned_user_id.eq.${user.id}`)
      .order("item_name");

    if(error)throw error;

    orderCampaignGoalCache=goals||[];
    status.textContent=orderCampaignGoalCache.length?`${orderCampaignGoalCache.length} em campanha`:"Sem campanhas";

    container.innerHTML=orderCampaignGoalCache.length?orderCampaignGoalCache.map(g=>`
      <div class="campaign-order-item" data-campaign-goal="${g.id}">
        <div class="campaign-item-title">
          <strong>${escapeHtml(g.item_name)}</strong>
          <small>Meta: ${Number(g.target_quantity||0)} un.</small>
        </div>
        <div>
          <label>Vendeu este item?</label>
          <select class="campaign-sold-select">
            <option value="no">Não</option>
            <option value="yes">Sim</option>
          </select>
        </div>
        <div class="campaign-qty-wrap hidden">
          <label>Quantidade</label>
          <input class="campaign-qty" type="number" min="1" step="1" placeholder="0">
        </div>
        <div class="campaign-commission-wrap hidden">
          <label>Está pagando comissão?</label>
          <select class="campaign-commission-select">
            <option value="no">Não</option>
            <option value="yes">Sim</option>
          </select>
        </div>
        <div class="campaign-commission-value-wrap hidden">
          <label>Valor unitário da comissão</label>
          <input class="campaign-commission-value money-input" type="text" inputmode="numeric" placeholder="R$ 0,00">
        </div>
      </div>`).join("")
      :`<div class="muted">Nenhum item em campanha para ${effectiveDate.split("-").reverse().join("/")}.</div>`;

    document.querySelectorAll("#orderCampaignItems .campaign-order-item").forEach(box=>{
      const sold=box.querySelector(".campaign-sold-select");
      const qtyWrap=box.querySelector(".campaign-qty-wrap");
      const commissionWrap=box.querySelector(".campaign-commission-wrap");
      const commission=box.querySelector(".campaign-commission-select");
      const commissionValueWrap=box.querySelector(".campaign-commission-value-wrap");

      sold?.addEventListener("change",()=>{
        const yes=sold.value==="yes";
        qtyWrap?.classList.toggle("hidden",!yes);
        commissionWrap?.classList.toggle("hidden",!yes);
        if(!yes){
          const qty=box.querySelector(".campaign-qty");
          const cval=box.querySelector(".campaign-commission-value");
          if(qty)qty.value="";
          if(commission)commission.value="no";
          commissionValueWrap?.classList.add("hidden");
          if(cval)cval.value="";
        }
      });

      commission?.addEventListener("change",()=>{
        commissionValueWrap?.classList.toggle("hidden",commission.value!=="yes");
        if(commission.value!=="yes"){
          const cval=box.querySelector(".campaign-commission-value");
          if(cval)cval.value="";
        }
      });
    });

    bindMoneyInputs(container);
  }catch(err){
    console.error("Erro ao carregar campanhas:",err);
    status.textContent="Erro ao carregar";
    container.innerHTML=`<div class="data-conflict-inline">
      <strong>Não foi possível carregar os itens da campanha.</strong>
      <span>${err?.message||"Tente atualizar as campanhas."}</span>
    </div>`;
  }
}

function collectOrderCampaignItems(){
  const rows=[];
  if($("#orderCampaignStatus")?.textContent==="Carregando…"){
    return {ok:false,message:"Aguarde os itens da campanha terminarem de carregar."};
  }
  if($("#orderCampaignStatus")?.textContent==="Erro ao carregar"){
    return {ok:false,message:"Os itens da campanha não foram carregados. Clique em Atualizar campanhas e tente novamente."};
  }
  for(const box of document.querySelectorAll("#orderCampaignItems .campaign-order-item")){
    if(box.querySelector(".campaign-sold-select").value!=="yes")continue;
    const goalId=Number(box.dataset.campaignGoal||0);
    const quantity=Number(box.querySelector(".campaign-qty").value||0);
    const commissionPaid=box.querySelector(".campaign-commission-select").value==="yes";
    const commissionValue=commissionPaid?parseCurrencyInput(box.querySelector(".campaign-commission-value").value):0;

    if(!goalId||quantity<=0)return {ok:false,message:"Informe a quantidade de todos os itens de campanha marcados como vendidos."};
    if(commissionPaid&&commissionValue<=0)return {ok:false,message:"Informe o valor da comissão quando marcar que o item está pagando comissão."};
    rows.push({
      goal_id:goalId,
      quantity,
      commission_paid:commissionPaid,
      commission_value:Number(commissionValue.toFixed(2))
    });
  }
  return {ok:true,rows};
}

$("#orderDate")?.addEventListener("change",async()=>{
  await refreshSelectedDayState();
  await loadOrderCampaignItems($("#orderDate").value||today());
  await loadRepCampaignProgress();
});
$("#reloadCampaignBtn")?.addEventListener("click",()=>loadOrderCampaignItems($("#orderDate")?.value||today()));

$("#repApplyFilterBtn")?.addEventListener("click",async()=>{
  const {start,end}=repSalesRange();
  if(validateDateRange(start,end,$("#saleMsg")))await loadRep();
});
$("#repResetFilterBtn")?.addEventListener("click",async()=>{
  const def=defaultRangeForMonth(monthNow());
  $("#repFilterStart").value=def.start;
  $("#repFilterEnd").value=def.end;
  await loadRep();
});



function renderRepCnpjRanking(){
  const table=$("#repCnpjRankingTable");
  if(!table)return;

  const grouped={};
  (repOrdersCache||[]).forEach(o=>{
    const cnpj=normalizeCNPJ(o.cnpj);
    const key=cnpj||String(o.legal_name||"").trim().toUpperCase();
    if(!key)return;
    grouped[key]||={
      cnpj,
      legal_name:o.legal_name||"Cliente",
      orders:0,
      total:0
    };
    grouped[key].orders+=1;
    grouped[key].total+=Number(o.amount||0);
    if(o.legal_name)grouped[key].legal_name=o.legal_name;
  });

  const rows=Object.values(grouped)
    .sort((a,b)=>b.total-a.total||b.orders-a.orders||a.legal_name.localeCompare(b.legal_name));

  table.innerHTML=rows.map((r,i)=>`<tr>
    <td><span class="rank-badge">${i+1}º</span></td>
    <td>${r.cnpj?`<span class="cnpj-chip">${formatCNPJ(r.cnpj)}</span>`:"—"}</td>
    <td><strong>${escapeHtml(r.legal_name)}</strong></td>
    <td>${r.orders}</td>
    <td><strong>${money(r.total)}</strong></td>
  </tr>`).join("")||`<tr><td colspan="5">Nenhum cliente com pedido no período selecionado.</td></tr>`;

  paginateTableBody(table,1);
}

function renderCurrentOrderConflicts(){
  const conflicts=(repOrdersCache||[]).map(o=>({order:o,conflict:findBaseConflict(o.cnpj,o.legal_name)})).filter(x=>x.conflict);
  const box=$("#orderDataConflictBox");
  if(!conflicts.length){
    box?.classList.add("hidden");
    $("#orderDataConflictText").textContent="";
    return;
  }
  box?.classList.remove("hidden");
  const first=conflicts[0];
  $("#orderDataConflictText").textContent=`Existem ${conflicts.length} pedido(s) neste mês com divergência. Ex.: pedido ${first.order.order_number||"—"} — ${first.conflict.message} Corrija os dados para manter o histórico consistente.`;
}

$("#goClientBaseBtn")?.addEventListener("click",()=>setRepTab("clients"));

function findOrderBaseClientByCnpj(cnpj){
  return (clientBaseCache||[]).find(c=>normalizeCNPJ(c.cnpj)===normalizeCNPJ(cnpj));
}
function findOrderBaseClientsByName(name){
  const normalized=normalizeLegalName(name);
  return (clientBaseCache||[]).filter(c=>normalizeLegalName(c.legal_name)===normalized);
}
function findOrderBaseClientByName(name){
  const matches=findOrderBaseClientsByName(name);
  return matches.length===1?matches[0]:null;
}

function autofillCustomerByCnpj(){
  const cnpj=normalizeCNPJ($("#orderCnpj").value);
  const match=findOrderBaseClientByCnpj(cnpj)||repCustomersCache.find(c=>normalizeCNPJ(c.cnpj)===cnpj);
  if(match){
    $("#orderLegalName").value=match.legal_name;
    $("#orderCity").value=match.city||"";
    $("#orderState").value=match.state||"";
  }
}
function autofillCustomerByName(){
  const name=$("#orderLegalName").value.trim();
  const baseMatches=findOrderBaseClientsByName(name);
  // Quando a mesma Razão Social possui matriz/filiais, não escolher um CNPJ arbitrariamente.
  if(baseMatches.length>1){
    setMsg($("#orderMsg"),"Esta Razão Social possui mais de um CNPJ na Base Clientes. Informe o CNPJ correto da unidade para continuar.");
    return;
  }
  const customerMatches=(repCustomersCache||[]).filter(c=>normalizeLegalName(c.legal_name)===normalizeLegalName(name));
  const match=baseMatches[0]||(customerMatches.length===1?customerMatches[0]:null);
  if(match){
    $("#orderCnpj").value=formatCNPJ(match.cnpj);
    $("#orderCity").value=match.city||"";
    $("#orderState").value=match.state||"";
  }
}

$("#orderCnpj")?.addEventListener("input",()=>{
  const digits=normalizeCNPJ($("#orderCnpj").value);
  $("#orderCnpj").value=digits.length===14?formatCNPJ(digits):digits;
  autofillCustomerByCnpj();
});
$("#orderCnpj")?.addEventListener("change",autofillCustomerByCnpj);
$("#orderLegalName")?.addEventListener("change",autofillCustomerByName);

let orderSaveInProgress=false;

$("#orderForm")?.addEventListener("submit",async e=>{
  e.preventDefault();setMsg($("#orderMsg"),"");
  if(profile?.role!=="rep") return;
  if(orderSaveInProgress)return setMsg($("#orderMsg"),"O pedido já está sendo salvo. Aguarde a conclusão.");

  const cnpj=normalizeCNPJ($("#orderCnpj").value);
  const legal_name=$("#orderLegalName").value.trim();
  const city=$("#orderCity").value.trim();
  const state=$("#orderState").value.trim().toUpperCase();
  const amount=parseCurrencyInput($("#orderAmount").value);
  const order_number=$("#orderNumber").value.trim();
  const sku_count=Number($("#orderSkuCount").value||0);
  const distributor_id=Number($("#orderDistributor").value||0);
  const order_date=$("#orderDate").value;
  const campaignData=collectOrderCampaignItems();

  if(cnpj.length!==14)return setMsg($("#orderMsg"),"Informe um CNPJ válido com 14 dígitos.");
  if(!legal_name)return setMsg($("#orderMsg"),"Informe a razão social.");
  if(!city)return setMsg($("#orderMsg"),"Informe a cidade do cliente.");
  if(!state)return setMsg($("#orderMsg"),"Informe o estado do cliente.");
  if(!distributor_id)return setMsg($("#orderMsg"),"Selecione a distribuidora.");
  if(amount<=0)return setMsg($("#orderMsg"),"Informe um valor de pedido maior que zero.");
  if(!order_number)return setMsg($("#orderMsg"),"Informe o número do pedido.");
  if(!Number.isInteger(sku_count)||sku_count<=0)return setMsg($("#orderMsg"),"Informe obrigatoriamente quantos SKUs existem no pedido. O valor deve ser maior que zero.");
  if((repDayClosuresCache||[]).some(c=>c.sale_date===order_date))return setMsg($("#orderMsg"),"Este dia já foi finalizado. Não é possível inserir novos pedidos nesta data.");
  if(!campaignData.ok)return setMsg($("#orderMsg"),campaignData.message);

  const baseByCnpj=findOrderBaseClientByCnpj(cnpj);
  const baseNameMatches=findOrderBaseClientsByName(legal_name);
  const baseByName=baseNameMatches.length===1?baseNameMatches[0]:null;

  if(baseByCnpj && normalizeLegalName(baseByCnpj.legal_name)!==normalizeLegalName(legal_name)){
    $("#orderDataConflictBox").classList.remove("hidden");
    $("#orderDataConflictText").textContent=`Este CNPJ pertence a "${baseByCnpj.legal_name}" na Base Clientes. Corrija a Razão Social antes de salvar o pedido.`;
    return setMsg($("#orderMsg"),`Conflito: o CNPJ ${formatCNPJ(cnpj)} está cadastrado como "${baseByCnpj.legal_name}".`);
  }
  // Se o CNPJ informado existe e confere, ele prevalece. Razões repetidas são válidas para matriz/filiais.
  if(!baseByCnpj && baseByName && normalizeCNPJ(baseByName.cnpj)!==cnpj){
    $("#orderDataConflictBox").classList.remove("hidden");
    $("#orderDataConflictText").textContent=`A Razão Social "${baseByName.legal_name}" pertence ao CNPJ ${formatCNPJ(baseByName.cnpj)} na Base Clientes. Corrija o CNPJ antes de salvar.`;
    return setMsg($("#orderMsg"),`Conflito: a Razão Social informada está vinculada a outro CNPJ na Base Clientes.`);
  }

  const canonical=baseByCnpj||baseByName;
  const safeLegalName=canonical?.legal_name||legal_name;
  const safeCity=canonical?.city||city;
  const safeState=(canonical?.state||state).toUpperCase();

  // Evita duplicidade antes de tentar gravar e devolve uma mensagem útil ao representante.
  const {data:existingOrder,error:dupCheckError}=await sb.from("sales_orders")
    .select("id,order_date,legal_name,order_number,finalized_at")
    .eq("user_id",user.id)
    .eq("distributor_id",distributor_id)
    .eq("order_number",order_number)
    .maybeSingle();
  if(dupCheckError)return setMsg($("#orderMsg"),"Não foi possível conferir o número do pedido: "+dupCheckError.message);
  if(existingOrder){
    const status=existingOrder.finalized_at?"FINALIZADO":"EM STANDBY";
    const dateFmt=String(existingOrder.order_date||"").split("-").reverse().join("/");
    return setMsg($("#orderMsg"),`O pedido ${order_number} já está cadastrado (${status}) em ${dateFmt}, para ${existingOrder.legal_name||"este cliente"}. Não é necessário lançar novamente.`);
  }

  const submitBtn=e.submitter||$("#orderForm button[type='submit']");
  orderSaveInProgress=true;
  if(submitBtn){submitBtn.disabled=true;submitBtn.dataset.originalText=submitBtn.textContent;submitBtn.textContent="Salvando pedido...";}

  try{
  const {data:customer,error:cErr}=await sb.from("customers")
    .upsert({user_id:user.id,cnpj,legal_name:safeLegalName,city:safeCity,state:safeState},{onConflict:"user_id,cnpj"})
    .select().single();
  if(cErr)throw cErr;

  const {data:savedOrder,error:oErr}=await sb.from("sales_orders").insert({
    user_id:user.id,
    customer_id:customer.id,
    distributor_id,
    order_date,
    cnpj,
    legal_name:safeLegalName,
    city:safeCity,
    state:safeState,
    order_number,
    amount,
    sku_count
  }).select().single();
  if(oErr){
    if(oErr.code==="23505" || String(oErr.message||"").includes("sales_orders_user_id_distributor_id_order_number_key")){
      throw new Error(`O pedido ${order_number} já está cadastrado para esta distribuidora. Confira os pedidos em STANDBY antes de lançar novamente.`);
    }
    throw oErr;
  }

  if(campaignData.rows.length){
    const campaignRows=campaignData.rows.map(r=>({
      order_id:savedOrder.id,
      goal_id:r.goal_id,
      user_id:user.id,
      report_date:order_date,
      quantity:r.quantity,
      commission_paid:r.commission_paid,
      commission_value:r.commission_value
    }));
    const {error:campaignError}=await sb.from("order_campaign_items").insert(campaignRows);
    if(campaignError){
      await sb.from("sales_orders").delete().eq("id",savedOrder.id).eq("user_id",user.id);
      throw new Error(`Não foi possível salvar os itens da campanha: ${campaignError.message}`);
    }
  }

  setMsg($("#orderMsg"),"Pedido salvo em standby. Continue inserindo os pedidos e finalize o dia quando terminar.","ok");
  $("#orderAmount").value="";
  $("#orderNumber").value="";
  $("#orderSkuCount").value="";
  await loadRep();
  }catch(err){
    console.error("Salvar pedido:",err);
    setMsg($("#orderMsg"),err?.message||String(err));
  }finally{
    orderSaveInProgress=false;
    if(submitBtn){submitBtn.disabled=false;submitBtn.textContent=submitBtn.dataset.originalText||"Salvar pedido em standby";}
  }
});

function closeNoSaleDialog(){
  const dialog=$("#noSaleDialog");
  if(dialog?.open)dialog.close();
  setMsg($("#noSaleMsg"),"");
}

$("#noSaleTodayBtn")?.addEventListener("click",()=>{
  if(profile?.role!=="rep")return;
  const s=selectedDaySummary();
  if(s.dateStr!==today())return setMsg($("#finalizeDayMsg"),"A opção sem venda é exclusiva para o dia de hoje.");
  if(s.closure)return;
  if(s.orders.length)return setMsg($("#finalizeDayMsg"),"Já existem pedidos cadastrados hoje. Finalize os pedidos normalmente.");
  $("#noSaleReason").value="";
  setMsg($("#noSaleMsg"),"");
  $("#noSaleDialog")?.showModal();
});

$("#cancelNoSaleBtn")?.addEventListener("click",closeNoSaleDialog);
$("#cancelNoSaleBtnBottom")?.addEventListener("click",closeNoSaleDialog);

$("#noSaleForm")?.addEventListener("submit",async e=>{
  e.preventDefault();
  if(profile?.role!=="rep")return;
  const reason=String($("#noSaleReason")?.value||"").trim().toUpperCase();
  if(reason.length<5)return setMsg($("#noSaleMsg"),"Informe um motivo com pelo menos 5 caracteres.");
  const btn=$("#confirmNoSaleBtn");
  btn.disabled=true;
  btn.textContent="FINALIZANDO...";
  setMsg($("#noSaleMsg"),"");
  const {data,error}=await sb.rpc("finalize_no_sale_day",{p_reason:reason});
  btn.disabled=false;
  btn.textContent="FINALIZAR DIA SEM VENDA";
  if(error)return setMsg($("#noSaleMsg"),error.message);
  closeNoSaleDialog();
  const mail=await notifyDayFinalizedByEmail(data?.sale_date||today());
  if(mail.ok&&mail.skipped){
    setMsg($("#finalizeDayMsg"),"Dia finalizado sem venda. A gerência já visualizará o fechamento e o motivo. Para esta região não há envio de alerta por e-mail.","ok");
  }else if(mail.ok){
    setMsg($("#finalizeDayMsg"),"Dia finalizado sem venda. A gerência foi avisada e o motivo foi enviado por e-mail.","ok");
  }else{
    setMsg($("#finalizeDayMsg"),"Dia finalizado sem venda. O fechamento foi salvo, mas o alerta por e-mail não pôde ser enviado agora.","ok");
  }
  await loadRep();
  await showTomorrowAgendaPopup();
});

$("#finalizeDayBtn")?.addEventListener("click",async()=>{
  if(profile?.role!=="rep")return;
  const s=selectedDaySummary();
  if(s.closure)return;
  if(!s.pending.length)return setMsg($("#finalizeDayMsg"),"Não há pedidos em standby para finalizar.");

  const ok=confirm(`CONFIRA O FECHAMENTO DO DIA\n\nData: ${s.dateStr.split("-").reverse().join("/")}\nPedidos: ${s.pending.length}\nTotal: ${money(s.total)}\nSKUs: ${s.skus}\nItens de campanha: ${s.campaignQty} un.\nComissão gerada: ${money(s.commissionTotal||0)}\n\nApós confirmar, o representante não poderá alterar esses pedidos.`);
  if(!ok)return;

  const btn=$("#finalizeDayBtn");
  btn.disabled=true;
  btn.textContent="FINALIZANDO O DIA...";
  setMsg($("#finalizeDayMsg"),"");

  const {data,error}=await sb.rpc("finalize_sales_day",{p_sale_date:s.dateStr});
  if(error){
    btn.disabled=false;
    btn.textContent="FINALIZAR O DIA";
    renderDayFinalizationState();
    return setMsg($("#finalizeDayMsg"),error.message);
  }

  const mail=await notifyDayFinalizedByEmail(s.dateStr);
  if(mail.ok && mail.skipped){
    setMsg($("#finalizeDayMsg"),`Dia finalizado com sucesso. ${Number(data?.orders||s.pending.length)} pedido(s) confirmados. Para esta região não há envio de alerta por e-mail.`,"ok");
  }else if(mail.ok){
    setMsg($("#finalizeDayMsg"),`Dia finalizado com sucesso. ${Number(data?.orders||s.pending.length)} pedido(s) confirmados e alerta enviado para a gerência.`,"ok");
  }else{
    setMsg($("#finalizeDayMsg"),"Dia finalizado com sucesso. O fechamento foi confirmado, mas o alerta por e-mail não pôde ser enviado agora.","ok");
  }
  await loadRep();
  await showTomorrowAgendaPopup();
});



function repOrderExportRows(){
  return [...(repOrdersCache||[])].sort((a,b)=>a.order_date.localeCompare(b.order_date)).map(o=>{
    const campaign=repOrderCampaignMap[String(o.id)]||[];
    return {
      Data:o.order_date.split("-").reverse().join("/"),
      CNPJ:formatCNPJ(o.cnpj),
      "Razão Social":o.legal_name,
      Cidade:o.city||"",
      Estado:o.state||"",
      Distribuidora:repOrderDistributorMap[String(o.distributor_id)]||"Distribuidora",
      "Número do Pedido":o.order_number,
      SKUs:Number(o.sku_count||0),
      "Itens em Campanha":campaign.length,
      "Qtd Campanha":campaign.reduce((s,r)=>s+Number(r.quantity||0),0),
      "Comissão":campaign.reduce((s,r)=>s+commissionLineTotal(r),0),
      Valor:Number(o.amount||0)
    };
  });
}

function escapeCsvCell(value){
  const s=String(value??"");
  return `"${s.replaceAll('"','""')}"`;
}

$("#repExportCsvBtn")?.addEventListener("click",()=>{
  const rows=repOrderExportRows();
  if(!rows.length)return alert("Não há pedidos no mês para exportar.");
  const headers=["Data","CNPJ","Razão Social","Cidade","Estado","Distribuidora","Número do Pedido","SKUs","Itens em Campanha","Qtd Campanha","Comissão","Valor"];
  const lines=[
    headers.map(escapeCsvCell).join(";"),
    ...rows.map(r=>[
      r.Data,r.CNPJ,r["Razão Social"],r.Cidade,r.Estado,r.Distribuidora,r["Número do Pedido"],
      Number(r.Valor||0).toFixed(2).replace(".",",")
    ].map(escapeCsvCell).join(";"))
  ];
  const total=rows.reduce((s,r)=>s+Number(r.Valor||0),0);
  lines.push("");
  lines.push(`${escapeCsvCell("TOTAL")};${escapeCsvCell("")};${escapeCsvCell("")};${escapeCsvCell("")};${escapeCsvCell("")};${escapeCsvCell("")};${escapeCsvCell("")};${escapeCsvCell(total.toFixed(2).replace(".",","))}`);
  const blob=new Blob(["\ufeff"+lines.join("\r\n")],{type:"text/csv;charset=utf-8;"});
  const url=URL.createObjectURL(blob),a=document.createElement("a");
  a.href=url;
  a.download=`minhas-vendas-${monthNow()}.csv`;
  document.body.appendChild(a);a.click();a.remove();URL.revokeObjectURL(url);
});

$("#repExportPdfBtn")?.addEventListener("click",()=>{
  const rows=repOrderExportRows();
  if(!rows.length)return alert("Não há pedidos no mês para exportar.");
  const total=rows.reduce((s,r)=>s+Number(r.Valor||0),0);
  const w=window.open("","_blank");
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Minhas vendas</title>
  <style>body{font-family:Arial;padding:28px;color:#222}h1{color:#0b6b3a}table{width:100%;border-collapse:collapse;font-size:12px}th,td{border:1px solid #ddd;padding:7px;text-align:left}th{background:#eef7f1}.total{margin-top:16px;font-size:18px;font-weight:bold}</style>
  </head><body><h1>Minhas vendas — ${escapeHtml(profile?.name||"Representante")}</h1><p>Período: ${monthNow()}</p>
  <table><thead><tr><th>Data</th><th>CNPJ</th><th>Razão Social</th><th>Cidade</th><th>Estado</th><th>Distribuidora</th><th>Pedido</th><th>SKUs</th><th>Campanha</th><th>Comissão</th><th>Valor</th></tr></thead>
  <tbody>${rows.map(r=>`<tr><td>${escapeHtml(r.Data)}</td><td>${escapeHtml(r.CNPJ)}</td><td>${escapeHtml(r["Razão Social"])}</td><td>${escapeHtml(r.Cidade||"—")}</td><td>${escapeHtml(r.Estado||"—")}</td><td>${escapeHtml(r.Distribuidora)}</td><td>${escapeHtml(r["Número do Pedido"])}</td><td>${escapeHtml(r.SKUs)}</td><td>${escapeHtml(r["Itens em Campanha"])} item(ns) / ${escapeHtml(r["Qtd Campanha"])} un.</td><td>${money(r["Comissão"])}</td><td>${money(r.Valor)}</td></tr>`).join("")}</tbody></table>
  <div class="total">Total: ${money(total)}</div><script>window.onload=()=>window.print()<\/script></body></html>`);
  w.document.close();
});

window.openClientHistory=async(cnpj)=>{
  if(!user||profile?.role!=="rep")return;
  const normalized=normalizeCNPJ(cnpj);
  const dialog=$("#clientHistoryDialog");
  if(!dialog||normalized.length!==14)return;
  $("#clientHistoryTitle").textContent="Carregando...";
  $("#clientHistoryCnpj").textContent=formatCNPJ(normalized);
  $("#clientHistoryTable").innerHTML='<tr><td colspan="5">Carregando histórico...</td></tr>';
  dialog.showModal();
  try{
    const [{data:orders,error:oErr},{data:agenda,error:aErr}]=await Promise.all([
      sb.from("sales_orders").select("id,order_date,legal_name,order_number,amount,sku_count,finalized_at,distributor_id").eq("user_id",user.id).eq("cnpj",normalized).order("order_date",{ascending:false}).order("created_at",{ascending:false}),
      sb.from("rep_agenda").select("visit_date,status").eq("user_id",user.id).eq("cnpj",normalized).eq("status","pending").gte("visit_date",today()).order("visit_date",{ascending:true}).limit(1)
    ]);
    if(oErr||aErr)throw (oErr||aErr);
    const rows=orders||[];
    const finalized=rows.filter(r=>r.finalized_at);
    const total=finalized.reduce((s,r)=>s+Number(r.amount||0),0);
    const skuTotal=finalized.reduce((s,r)=>s+Number(r.sku_count||0),0);
    $("#clientHistoryTitle").textContent=rows[0]?.legal_name||"CLIENTE";
    $("#clientHistoryOrders").textContent=String(finalized.length);
    $("#clientHistoryTotal").textContent=money(total);
    $("#clientHistoryAverage").textContent=money(finalized.length?total/finalized.length:0);
    $("#clientHistorySkuAvg").textContent=finalized.length?(skuTotal/finalized.length).toFixed(1).replace(".",","):"0,0";
    const lastPurchase=finalized[0]?.order_date||"";
    $("#clientHistoryLastPurchase").textContent=lastPurchase?lastPurchase.split("-").reverse().join("/"):"Sem compra finalizada";
    let daysSince="—";
    if(lastPurchase){
      const start=new Date(`${lastPurchase}T12:00:00`),end=new Date(`${today()}T12:00:00`);
      daysSince=String(Math.max(0,Math.floor((end-start)/86400000)));
    }
    $("#clientHistoryDaysSince").textContent=daysSince==="—"?daysSince:`${daysSince} dia(s)`;
    const distCount={};
    finalized.forEach(r=>{const key=String(r.distributor_id||""); if(key)distCount[key]=(distCount[key]||0)+1;});
    const mainDistId=Object.entries(distCount).sort((a,b)=>b[1]-a[1])[0]?.[0];
    $("#clientHistoryMainDistributor").textContent=mainDistId?(repOrderDistributorMap[mainDistId]||"Distribuidora"):"—";
    $("#clientHistoryNextVisit").textContent=(agenda||[])[0]?.visit_date?String((agenda||[])[0].visit_date).split("-").reverse().join("/"):"Não agendada";
    $("#clientHistoryTable").innerHTML=rows.slice(0,10).map(r=>`<tr><td>${r.order_date.split("-").reverse().join("/")}</td><td>${escapeHtml(r.order_number)}</td><td>${Number(r.sku_count||0)}</td><td>${money(r.amount)}</td><td>${r.finalized_at?"Finalizado":"Standby"}</td></tr>`).join("")||'<tr><td colspan="5">Nenhum pedido encontrado para este CNPJ.</td></tr>';
  }catch(err){
    console.error("Histórico do cliente:",err);
    $("#clientHistoryTable").innerHTML=`<tr><td colspan="5">Não foi possível carregar: ${escapeHtml(err?.message||String(err))}</td></tr>`;
  }
};
$("#closeClientHistoryBtn")?.addEventListener("click",()=>$("#clientHistoryDialog")?.close());
$("#closeClientHistoryBottomBtn")?.addEventListener("click",()=>$("#clientHistoryDialog")?.close());

async function loadRepDistributorSummary(){
  if(!user || profile?.role!=="rep") return;
  const {start,end}=repSalesRange();
  const [{data:rows,error:rErr},{data:distributors,error:dErr}] = await Promise.all([
    sb.from("daily_sales_distributors").select("*").eq("user_id",user.id).gte("sale_date",start).lte("sale_date",end),
    sb.from("distributors").select("*").order("name")
  ]);
  if(rErr||dErr){
    console.error(rErr||dErr);
    return;
  }
  const all=rows||[], periodTotal=all.reduce((s,r)=>s+Number(r.amount||0),0);
  const grouped={};
  (distributors||[]).forEach(d=>grouped[d.id]={name:d.name,today:0,month:0});
  all.forEach(r=>{
    grouped[r.distributor_id]||={name:"Distribuidora",today:0,month:0};
    grouped[r.distributor_id].month+=Number(r.amount||0);
    if(r.sale_date===today()) grouped[r.distributor_id].today+=Number(r.amount||0);
  });
  const list=Object.values(grouped).filter(x=>x.month>0||x.today>0).sort((a,b)=>b.month-a.month);
  $("#repDistributorSummaryTable").innerHTML=list.map(x=>`<tr>
    <td><strong>${escapeHtml(x.name)}</strong></td>
    <td>${money(x.today)}</td>
    <td>${money(x.month)}</td>
    <td>${periodTotal>0?percent(x.month/periodTotal):"—"}</td>
  </tr>`).join("")||`<tr><td colspan="4">Nenhuma venda por distribuidora no período.</td></tr>`;
}

// v6.3.4.1 — rotinas legadas de lançamento diário/distribuição manual removidas.

let repCommissionTrackingCache=[];
let repAgendaCache=[];

async function loadRepCommissionTracking(){
  if(profile?.role!=="rep")return;
  const [{data:tracking,error:tErr},{data:items,error:iErr},{data:orders,error:oErr},{data:goals,error:gErr}]=await Promise.all([
    sb.from("commission_payment_tracking").select("*").eq("user_id",user.id).order("due_date",{ascending:true}),
    sb.from("order_campaign_items").select("*").eq("user_id",user.id),
    sb.from("sales_orders").select("id,legal_name,cnpj,order_date").eq("user_id",user.id),
    sb.from("item_goals").select("id,item_name")
  ]);
  if(tErr||iErr||oErr||gErr)return setMsg($("#repCommissionMsg"),(tErr||iErr||oErr||gErr)?.message||"Erro ao carregar comissões.");
  const itemMap=Object.fromEntries((items||[]).map(x=>[String(x.id),x]));
  const orderMap=Object.fromEntries((orders||[]).map(x=>[String(x.id),x]));
  const goalMap=Object.fromEntries((goals||[]).map(x=>[String(x.id),x]));
  repCommissionTrackingCache=(tracking||[]).map(t=>{
    const item=itemMap[String(t.campaign_item_id)]||{};
    const order=orderMap[String(item.order_id)]||{};
    const goal=goalMap[String(item.goal_id)]||{};
    return {...t,item,order,goal};
  });
  renderRepCommissionTracking();
}

function renderRepCommissionTracking(){
  const rows=repCommissionTrackingCache||[];
  const unpaid=rows.filter(r=>r.payment_status!=="paid");
  const paid=rows.filter(r=>r.payment_status==="paid");
  const todayStr=today();
  const overdue=unpaid.filter(r=>r.due_date<todayStr);
  $("#repCommissionPendingCount").textContent=String(unpaid.length);
  $("#repCommissionPendingValue").textContent=money(unpaid.reduce((s,r)=>s+commissionLineTotal(r.item),0));
  $("#repCommissionPaidValue").textContent=money(paid.reduce((s,r)=>s+commissionLineTotal(r.item),0));
  $("#repCommissionPaidCount").textContent=`${paid.length} pagamento(s)`;
  $("#repCommissionOverdueCount").textContent=String(overdue.length);
  $("#repCommissionTable").innerHTML=rows.map(r=>`<tr>
    <td>${escapeHtml((r.order?.order_date||r.item?.report_date||"").split("-").reverse().join("/"))}</td>
    <td><strong>${escapeHtml(r.order?.legal_name||"—")}</strong></td>
    <td>${escapeHtml(r.goal?.item_name||"ITEM DE CAMPANHA")}</td>
    <td>${Number(r.item?.quantity||0)}</td>
    <td><strong>${money(commissionLineTotal(r.item))}</strong><small class="muted">${Number(r.item?.quantity||0)} × ${money(Number(r.item?.commission_value||0))}</small></td>
    <td><input class="compact-input commission-due-date" data-id="${r.id}" type="date" value="${r.due_date||""}"></td>
    <td><select class="compact-input commission-pay-status" data-id="${r.id}">
      <option value="pending" ${r.payment_status==="pending"?"selected":""}>Aguardando</option>
      <option value="paid" ${r.payment_status==="paid"?"selected":""}>Sim, pago</option>
      <option value="not_paid" ${r.payment_status==="not_paid"?"selected":""}>Não pago</option>
    </select></td>
    <td><button class="btn btn-xs btn-primary" onclick="saveCommissionPayment(${r.id})">Salvar</button></td>
  </tr>`).join("")||`<tr><td colspan="8">Nenhum item com comissão para acompanhar.</td></tr>`;
}

window.saveCommissionPayment=async(id)=>{
  const due=document.querySelector(`.commission-due-date[data-id="${id}"]`)?.value;
  const status=document.querySelector(`.commission-pay-status[data-id="${id}"]`)?.value||"pending";
  if(!due)return setMsg($("#repCommissionMsg"),"Informe a data prevista para o pagamento.");
  const {error}=await sb.from("commission_payment_tracking").update({due_date:due,payment_status:status,paid_at:status==="paid"?new Date().toISOString():null,updated_at:new Date().toISOString()}).eq("id",id).eq("user_id",user.id);
  if(error)return setMsg($("#repCommissionMsg"),error.message);
  setMsg($("#repCommissionMsg"),"Acompanhamento da comissão salvo.","ok");
  await loadRepCommissionTracking();
  await loadRepActionCenter();
};

async function loadRepAgenda(){
  if(profile?.role!=="rep")return;
  const {data,error}=await sb.from("rep_agenda").select("*").eq("user_id",user.id).order("visit_date",{ascending:true});
  if(error)return setMsg($("#agendaMsg"),error.message);
  repAgendaCache=data||[];
  if($("#agendaVisitDate")&&!$("#agendaVisitDate").value){
    const d=new Date();d.setDate(d.getDate()+7);$("#agendaVisitDate").value=localISODate(d);
  }
  renderRepAgenda();
}

function renderRepAgenda(){
  const rows=repAgendaCache||[];
  const todayStr=today();
  const d7=new Date();d7.setDate(d7.getDate()+7);const next7=localISODate(d7);
  const pending=rows.filter(r=>r.status==="pending");
  $("#agendaPendingCount").textContent=String(pending.length);
  $("#agendaNext7Count").textContent=String(pending.filter(r=>r.visit_date>=todayStr&&r.visit_date<=next7).length);
  $("#agendaOverdueCount").textContent=String(pending.filter(r=>r.visit_date<todayStr).length);
  $("#agendaTable").innerHTML=rows.map(r=>`<tr>
    <td><input class="compact-input agenda-date" data-id="${r.id}" type="date" value="${r.visit_date}"></td>
    <td><strong>${escapeHtml(r.legal_name)}</strong></td>
    <td>${escapeHtml(r.cnpj?formatCNPJ(r.cnpj):"—")}</td>
    <td>${r.source_order_id?'<span class="role-badge">Pedido</span>':'Manual'}</td>
    <td>${escapeHtml(r.notes||"—")}</td>
    <td><select class="compact-input agenda-status" data-id="${r.id}">
      <option value="pending" ${r.status==="pending"?"selected":""}>Pendente</option>
      <option value="completed" ${r.status==="completed"?"selected":""}>Concluída</option>
      <option value="cancelled" ${r.status==="cancelled"?"selected":""}>Cancelada</option>
    </select></td>
    <td><div class="action-row"><button class="btn btn-xs btn-primary" onclick="saveAgendaItem(${r.id})">Salvar</button><button class="btn btn-xs btn-light danger" onclick="deleteAgendaItem(${r.id})">Excluir</button></div></td>
  </tr>`).join("")||`<tr><td colspan="7">Nenhuma visita agendada.</td></tr>`;
}

$("#agendaForm")?.addEventListener("submit",async e=>{
  e.preventDefault();setMsg($("#agendaMsg"),"");
  const legal_name=$("#agendaLegalName").value.trim().toUpperCase();
  const rawCnpj=normalizeCNPJ($("#agendaCnpj").value||"");
  const cnpj=rawCnpj||null;
  if(cnpj && cnpj.length!==14)return setMsg($("#agendaMsg"),"CNPJ inválido.");
  const visit_date=$("#agendaVisitDate").value;
  const notes=$("#agendaNotes").value.trim().toUpperCase()||null;
  const {error}=await sb.from("rep_agenda").insert({user_id:user.id,legal_name,cnpj,visit_date,notes,status:"pending"});
  if(error)return setMsg($("#agendaMsg"),error.message);
  $("#agendaLegalName").value="";$("#agendaCnpj").value="";$("#agendaNotes").value="";
  setMsg($("#agendaMsg"),"Visita adicionada à agenda.","ok");
  await loadRepAgenda();
  await loadRepActionCenter();
});

window.saveAgendaItem=async(id)=>{
  const visit_date=document.querySelector(`.agenda-date[data-id="${id}"]`)?.value;
  const status=document.querySelector(`.agenda-status[data-id="${id}"]`)?.value||"pending";
  const {error}=await sb.from("rep_agenda").update({visit_date,status,updated_at:new Date().toISOString()}).eq("id",id).eq("user_id",user.id);
  if(error)return setMsg($("#agendaMsg"),error.message);
  setMsg($("#agendaMsg"),"Agenda atualizada.","ok");await loadRepAgenda();
  await loadRepActionCenter();
};
window.deleteAgendaItem=async(id)=>{
  if(!confirm("Excluir este agendamento?"))return;
  const {error}=await sb.from("rep_agenda").delete().eq("id",id).eq("user_id",user.id);
  if(error)return setMsg($("#agendaMsg"),error.message);
  await loadRepAgenda();
  await loadRepActionCenter();
};

$("#closeTomorrowAgendaBtn")?.addEventListener("click",()=>$("#tomorrowAgendaDialog")?.close());
$("#openTomorrowAgendaBtn")?.addEventListener("click",()=>{
  $("#tomorrowAgendaDialog")?.close();
  setRepTab("agenda");
});

// O fluxo oficial é exclusivamente por sales_orders + fechamento do dia.

async function loadAdmin(){
  const mk=$("#adminMonth").value||monthNow();
  const {start,end}=adminSalesRange();
  if($("#goalStartDate")&&!$("#goalStartDate").value) $("#goalStartDate").value=today();
  if($("#goalEndDate")&&!$("#goalEndDate").value) $("#goalEndDate").value=new Date(new Date().getFullYear(),new Date().getMonth()+1,0).toISOString().slice(0,10);
  const [
    {data:profiles,error:pErr},
    {data:sales,error:sErr},
    {data:itemGoals,error:gErr},
    {data:itemReports,error:grErr},
    {data:distributors,error:dErr},
    {data:salesDistributors,error:sdErr},
    {data:orders,error:oErr},
    {data:allOrders,error:aoErr},
    {data:customers,error:cErr},
    {data:orderCampaignItems,error:ociErr},
    {data:closures,error:clErr}
  ]=await Promise.all([
    sb.from("profiles").select("*").order("name"),
    sb.from("daily_sales").select("*").gte("sale_date",start).lte("sale_date",end),
    sb.from("item_goals").select("*").order("created_at",{ascending:false}),
    sb.from("item_goal_reports").select("*").gte("report_date",start).lte("report_date",end),
    sb.from("distributors").select("*").order("name"),
    sb.from("daily_sales_distributors").select("*").gte("sale_date",start).lte("sale_date",end),
    sb.from("sales_orders").select("*").gte("order_date",start).lte("order_date",end).not("finalized_at","is",null),
    sb.from("sales_orders").select("*").gte("order_date",start).lte("order_date",end),
    sb.from("customers").select("*"),
    sb.from("order_campaign_items").select("*").gte("report_date",start).lte("report_date",end),
    sb.from("rep_day_closures").select("user_id,sale_date,finalized_at,closure_type,no_sale_reason").gte("sale_date",start).lte("sale_date",end)
  ]);
  if(pErr||sErr||gErr||grErr||dErr||sdErr||oErr||aoErr||cErr||ociErr||clErr){console.error(pErr||sErr||gErr||grErr||dErr||sdErr||oErr||aoErr||cErr||ociErr||clErr);return;}
  const allProfiles=profiles||[];
  const reps=allProfiles.filter(r=>r.role==="rep"&&r.active), map={};
  const goalRep=$("#goalRep");
  if(goalRep){
    const keep=goalRep.value;
    goalRep.innerHTML='<option value="">Selecione...</option>'+reps.map(r=>`<option value="${r.user_id}">${escapeHtml(r.name)}</option>`).join("");
    if(reps.some(r=>r.user_id===keep)) goalRep.value=keep;
  }
  (sales||[]).forEach(s=>{map[s.user_id]||={month:0,today:0,last:null,hasToday:false,noSaleReason:null,closureType:null};map[s.user_id].month+=Number(s.amount||0);if(s.sale_date===today()){map[s.user_id].today+=Number(s.amount||0);map[s.user_id].hasToday=true;}if(!map[s.user_id].last||s.sale_date>map[s.user_id].last)map[s.user_id].last=s.sale_date;});
  (closures||[]).forEach(c=>{
    map[c.user_id]||={month:0,today:0,last:null,hasToday:false,noSaleReason:null,closureType:null};
    if(c.sale_date===today()){
      map[c.user_id].hasToday=true;
      map[c.user_id].closureType=c.closure_type||"sale";
      map[c.user_id].noSaleReason=c.closure_type==="no_sale"?String(c.no_sale_reason||""):null;
    }
    if(!map[c.user_id].last||c.sale_date>map[c.user_id].last)map[c.user_id].last=c.sale_date;
  });
  const totalMonth=Object.values(map).reduce((a,b)=>a+b.month,0),totalToday=Object.values(map).reduce((a,b)=>a+b.today,0),target=reps.reduce((a,b)=>a+Number(b.monthly_target||0),0);
  const yesterday=previousDateISO();
  const totalYesterday=(sales||[]).filter(s=>s.sale_date===yesterday).reduce((a,b)=>a+Number(b.amount||0),0);
  const reported=reps.filter(r=>map[r.user_id]?.hasToday===true).length;
  const elapsed=Math.max(elapsedBusinessDays(mk),1),totalDays=Math.max(totalBusinessDays(mk),1);
  const projection=(totalMonth/elapsed)*totalDays;
  const remaining=Math.max(target-totalMonth,0);
  const need=businessDayNeed(target,totalMonth,mk);
  const vs=totalYesterday>0?((totalToday-totalYesterday)/totalYesterday):null;

  $("#admToday").textContent=money(totalToday);
  $("#admYesterday").textContent=money(totalYesterday);
  $("#admVsYesterday").textContent=vs===null?"Sem base comparativa":`${vs>=0?"+":""}${(vs*100).toFixed(1)}% vs ontem`;
  $("#admMonth").textContent=money(totalMonth);
  $("#admProjection").textContent=money(projection);
  $("#admTarget").textContent=money(target);
  $("#admPct").textContent=target>0?percent(totalMonth/target):"—";
  $("#admRemaining").textContent=money(remaining);
  $("#admDailyNeed").textContent=target>0?money(need):"—";

  const managerGoalCard=$("#managerPersonalGoalCard");
  const managerGoalVisible=["sub_admin","regional_manager","divisional_manager"].includes(profile?.role);
  managerGoalCard?.classList.toggle("hidden",!managerGoalVisible);
  if(managerGoalVisible){
    const managerTarget=Number(profile.monthly_target||0);
    const managerPct=managerTarget>0?totalMonth/managerTarget:0;
    const managerRemaining=Math.max(managerTarget-totalMonth,0);
    $("#managerPersonalTarget").textContent=money(managerTarget);
    $("#managerPersonalRealized").textContent=money(totalMonth);
    $("#managerPersonalProjection").textContent=money(projection);
    $("#managerPersonalPct").textContent=managerTarget>0?percent(managerPct):"—";
    $("#managerPersonalRemaining").textContent=managerTarget>0?`Faltam ${money(managerRemaining)}`:(profile?.role==="regional_manager"?"Defina sua meta mensal abaixo":"Meta ainda não definida pelo administrador");
    $("#managerPersonalProgress").style.width=`${Math.min(managerPct*100,100)}%`;
    const regionalGoalEdit=$("#regionalManagerGoalEdit");
    regionalGoalEdit?.classList.toggle("hidden",profile?.role!=="regional_manager");
    if(profile?.role==="regional_manager" && $("#regionalManagerGoalInput")){
      $("#regionalManagerGoalInput").value=formatBRLInput(managerTarget);
    }
  }

  // Liberação excepcional do dia: disponível para ADM, Sub ADM e Gerente Regional.
  const reopenCard=$("#managerReopenDayCard");
  const canReopenDay=["admin","sub_admin","regional_manager"].includes(profile?.role);
  reopenCard?.classList.toggle("hidden",!canReopenDay);
  $("#adminGuideReopenDayBtn")?.classList.toggle("hidden",!canReopenDay);
  if(canReopenDay){
    const reopenRep=$("#managerReopenRep");
    if(reopenRep){
      const keep=reopenRep.value;
      reopenRep.innerHTML='<option value="">Selecione...</option>'+reps.map(r=>`<option value="${r.user_id}">${escapeHtml(r.name)}</option>`).join("");
      if(reps.some(r=>r.user_id===keep)) reopenRep.value=keep;
    }
    const reopenDate=$("#managerReopenDate");
    if(reopenDate && !reopenDate.value) reopenDate.value=today();
  }
  const activeItemGoals=(itemGoals||[]).filter(g=>g.active);
  const activeGoalIds=new Set(activeItemGoals.map(g=>g.id));
  const itemGoalCount=activeItemGoals.length;
  const itemTargetUnits=activeItemGoals.reduce((s,g)=>s+Number(g.target_quantity||0),0);
  const itemSoldTotal=(itemReports||[]).filter(r=>activeGoalIds.has(r.goal_id)).reduce((s,r)=>s+Number(r.quantity||0),0);
  $("#admItemTargetTotal").textContent=String(itemGoalCount);
  $("#admItemSoldTotal").textContent=`${itemSoldTotal} un.`;
  $("#admItemPct").textContent=itemTargetUnits>0?percent(itemSoldTotal/itemTargetUnits):"—";
  $("#admItemRemaining").textContent=`${Math.max(itemTargetUnits-itemSoldTotal,0)} un.`;

  $("#admActive").textContent=reps.length;$("#admReported").textContent=reported;$("#admPending").textContent=Math.max(reps.length-reported,0);

  const ranked=[...reps].sort((a,b)=>(map[b.user_id]?.month||0)-(map[a.user_id]?.month||0));
  $("#adminTeam").innerHTML=ranked.map((r,idx)=>{
    const s=map[r.user_id]||{month:0,today:0,last:null,hasToday:false,noSaleReason:null,closureType:null}, need=businessDayNeed(r.monthly_target,s.month,mk);
    const statusClass=!s.hasToday?"pending":(s.today>0?"sale":"zero");
    const statusText=!s.hasToday?"Pendente":(s.today>0?"Com venda":"Sem venda");
    const statusDetail=s.closureType==="no_sale"&&s.noSaleReason?`<small class="status-reason">${escapeHtml(s.noSaleReason)}</small>`:"";
    return `<tr>
      <td><span class="rank-badge">${idx+1}</span></td><td>${escapeHtml(r.name)}</td>
      <td><span class="status ${statusClass}">${statusText}</span>${statusDetail}</td>
      <td>${money(s.today)}</td>
      <td>${money(s.month)}</td>
      <td>${profile.role==="divisional_manager"
        ? `<span class="muted">Resumo no quadro geral por distribuidora</span>`
        : `<div class="dist-summary">${distributorSummaryForRep(r.user_id)}</div>`}</td>
      <td>${money(r.monthly_target)}</td>
      <td>${Number(r.monthly_target)>0?percent(s.month/Number(r.monthly_target)):"—"}</td><td>${Number(r.monthly_target)>0?money(need):"—"}</td>
      <td>${s.last?s.last.split("-").reverse().join("/"):"—"}</td>
      <td>${profile.role==="admin"
        ? `<button class="btn btn-xs btn-light" onclick="editRep('${r.user_id}','${String(r.name).replaceAll("'","&#39;")}',${Number(r.monthly_target||0)})">Editar</button>
           <button class="btn btn-xs btn-light danger" onclick="deactivateRep('${r.user_id}','${String(r.name).replaceAll("'","&#39;")}')">Desativar</button>`
        : `<span class="muted">Somente consulta</span>`}</td>
    </tr>`;
  }).join("")||`<tr><td colspan="11">Nenhum representante cadastrado.</td></tr>`;

  const historyRep=$("#historyRep"); if(historyRep){const keep=historyRep.value;historyRep.innerHTML='<option value="">Todos os representantes</option>'+reps.map(r=>`<option value="${r.user_id}">${escapeHtml(r.name)}</option>`).join("");historyRep.value=keep;}
  $("#rankingTable").innerHTML=ranked.map((r,idx)=>{
    const sold=map[r.user_id]?.month||0,target=Number(r.monthly_target||0);
    return `<tr><td>${idx+1}º</td><td>${escapeHtml(r.name)}</td><td>${money(sold)}</td><td>${target>0?percent(sold/target):"—"}</td></tr>`;
  }).join("")||`<tr><td colspan="4">Sem dados.</td></tr>`;

  const finalizedOrderIds=new Set((orders||[]).map(o=>String(o.id)));
  const finalizedCampaignItems=(orderCampaignItems||[]).filter(i=>finalizedOrderIds.has(String(i.order_id)));
  // Vendas gerenciais continuam considerando apenas pedidos finalizados.
  // A guia Comissão preserva todo o histórico já informado, inclusive pedidos do dia ainda em standby.
  adminCache={reps,allProfiles,sales:sales||[],month:mk,itemGoals:itemGoals||[],itemReports:itemReports||[],distributors:distributors||[],salesDistributors:salesDistributors||[],orders:orders||[],allOrders:allOrders||[],customers:customers||[],orderCampaignItems:finalizedCampaignItems,allOrderCampaignItems:orderCampaignItems||[],closures:closures||[]};
  renderNoSaleClosures();
  renderAdminSalesHistory();
  renderUserManagement();
  renderItemGoalsManager();
  renderItemPerformance();
  renderSkuRanking();
  renderDistributorManager();
  renderDistributorSales();
  renderRepDistributorBreakdown();
  renderManagerCnpjRanking();
  renderPositiveCnpjSummary();
  renderManagerOrders();
  renderCommissionGuide();
  renderDivisionalSummary();
  renderDivisionalDashboard();
  renderDailyChart(sales||[],mk);
  ensureTableExportButtons("#adminView");
}



function renderNoSaleClosures(){
  const table=$("#noSaleClosuresTable");
  if(!table)return;
  const reps=Object.fromEntries((adminCache.reps||[]).map(r=>[r.user_id,r]));
  const rows=(adminCache.closures||[])
    .filter(c=>c.closure_type==="no_sale")
    .sort((a,b)=>b.sale_date.localeCompare(a.sale_date));
  table.innerHTML=rows.map(c=>{
    const rep=reps[c.user_id]||{};
    return `<tr>
      <td>${c.sale_date.split("-").reverse().join("/")}</td>
      <td><strong>${escapeHtml(rep.name||"REPRESENTANTE")}</strong></td>
      <td>${escapeHtml(rep.state_code||"—")}</td>
      <td><span class="status zero">✅ Finalizado sem venda</span></td>
      <td>${escapeHtml(c.no_sale_reason||"—")}</td>
    </tr>`;
  }).join("")||`<tr><td colspan="5">Nenhum fechamento sem venda no período.</td></tr>`;
}

function renderDivisionalSummary(){
  const table=$("#divisionalRegionSummaryTable");
  if(!table || profile?.role!=="divisional_manager") return;

  const managers=(adminCache.allProfiles||[]).filter(p=>p.role==="regional_manager"&&p.active);
  const reps=adminCache.reps||[];
  const sales=adminCache.sales||[];

  const rows=managers.map(m=>{
    const states=(m.managed_states||[]).map(x=>String(x).toUpperCase());
    const regionalReps=reps.filter(r=>r.state_code && states.includes(String(r.state_code).toUpperCase()));
    const ids=new Set(regionalReps.map(r=>r.user_id));
    const sold=sales.filter(s=>ids.has(s.user_id)).reduce((sum,s)=>sum+Number(s.amount||0),0);
    const target=regionalReps.reduce((sum,r)=>sum+Number(r.monthly_target||0),0);
    return {name:m.name,states,reps:regionalReps.length,sold,target,pct:target>0?sold/target:0};
  }).sort((a,b)=>b.sold-a.sold);

  table.innerHTML=rows.map(r=>`<tr>
    <td><strong>${escapeHtml(r.name)}</strong></td>
    <td>${escapeHtml(r.states.join(", ")||"—")}</td>
    <td>${r.reps}</td>
    <td>${money(r.sold)}</td>
    <td>${money(r.target)}</td>
    <td>${r.target>0?percent(r.pct):"—"}</td>
  </tr>`).join("")||`<tr><td colspan="6">Nenhum Gerente Regional cadastrado.</td></tr>`;
}


function divisionalStateList(){
  const states=new Set();
  (adminCache.reps||[]).forEach(r=>{ if(r.state_code) states.add(String(r.state_code).toUpperCase()); });
  return [...states].sort();
}

function managerForState(state){
  const st=String(state||"").toUpperCase();
  return (adminCache.allProfiles||[]).find(p=>
    p.role==="regional_manager" &&
    p.active &&
    (p.managed_states||[]).map(x=>String(x).toUpperCase()).includes(st)
  )||null;
}

function renderDivisionalStateResults(){
  const table=$("#divisionalStateResultsTable");
  if(!table || profile?.role!=="divisional_manager") return;

  const reps=adminCache.reps||[];
  const sales=adminCache.sales||[];
  const rows=divisionalStateList().map(state=>{
    const stateReps=reps.filter(r=>String(r.state_code||"").toUpperCase()===state);
    const ids=new Set(stateReps.map(r=>r.user_id));
    const month=sales.filter(s=>ids.has(s.user_id)).reduce((sum,s)=>sum+Number(s.amount||0),0);
    const todayTotal=sales.filter(s=>ids.has(s.user_id)&&s.sale_date===today()).reduce((sum,s)=>sum+Number(s.amount||0),0);
    const target=stateReps.reduce((sum,r)=>sum+Number(r.monthly_target||0),0);
    return {state,reps:stateReps.length,today:todayTotal,month,target,pct:target>0?month/target:0};
  }).sort((a,b)=>b.month-a.month);

  table.innerHTML=rows.map(r=>`<tr>
    <td><strong>${escapeHtml(r.state)}</strong></td>
    <td>${r.reps}</td>
    <td>${money(r.today)}</td>
    <td><strong>${money(r.month)}</strong></td>
    <td>${money(r.target)}</td>
    <td>${r.target>0?percent(r.pct):"—"}</td>
  </tr>`).join("")||`<tr><td colspan="6">Nenhum estado com especialistas cadastrados.</td></tr>`;
}

function accumulatedSeriesByUsers(userIds,mk){
  const {y,m}=monthBounds(mk),days=new Date(y,m,0).getDate();
  const daily=Array(days).fill(0);
  const ids=new Set(userIds);
  (adminCache.sales||[]).filter(s=>ids.has(s.user_id)).forEach(s=>{
    const d=Number(String(s.sale_date).slice(-2));
    if(d>=1&&d<=days) daily[d-1]+=Number(s.amount||0);
  });
  let running=0;
  return daily.map(v=>(running+=v));
}

function renderDivisionalEvolutionCharts(){
  if(profile?.role!=="divisional_manager") return;
  const mk=adminCache.month||monthNow();
  const {y,m}=monthBounds(mk),days=new Date(y,m,0).getDate();
  const labels=Array.from({length:days},(_,i)=>String(i+1).padStart(2,"0"));
  const reps=adminCache.reps||[];

  const stateDatasets=divisionalStateList().map(state=>{
    const ids=reps.filter(r=>String(r.state_code||"").toUpperCase()===state).map(r=>r.user_id);
    return {label:state,data:accumulatedSeriesByUsers(ids,mk),tension:.25,fill:false};
  });

  const stateCtx=$("#divisionalStateEvolutionChart");
  if(stateCtx){
    if(divisionalStateChart) divisionalStateChart.destroy();
    divisionalStateChart=new Chart(stateCtx,{
      type:"line",
      data:{labels,datasets:stateDatasets},
      options:{responsive:true,maintainAspectRatio:false,interaction:{mode:"index",intersect:false},
        plugins:{legend:{display:true,position:"bottom"}},
        scales:{y:{ticks:{callback:v=>money(v)}}}}
    });
  }

  const managers=(adminCache.allProfiles||[]).filter(p=>p.role==="regional_manager"&&p.active);
  const managerDatasets=managers.map(manager=>{
    const states=(manager.managed_states||[]).map(x=>String(x).toUpperCase());
    const ids=reps.filter(r=>states.includes(String(r.state_code||"").toUpperCase())).map(r=>r.user_id);
    return {label:manager.name,data:accumulatedSeriesByUsers(ids,mk),tension:.25,fill:false};
  });

  const managerCtx=$("#divisionalManagerEvolutionChart");
  if(managerCtx){
    if(divisionalManagerChart) divisionalManagerChart.destroy();
    divisionalManagerChart=new Chart(managerCtx,{
      type:"line",
      data:{labels,datasets:managerDatasets},
      options:{responsive:true,maintainAspectRatio:false,interaction:{mode:"index",intersect:false},
        plugins:{legend:{display:true,position:"bottom"}},
        scales:{y:{ticks:{callback:v=>money(v)}}}}
    });
  }
}

function renderDivisionalItemGoals(){
  const table=$("#divisionalItemGoalsByStateTable");
  if(!table || profile?.role!=="divisional_manager") return;

  const reps=adminCache.reps||[];
  const activeGoals=(adminCache.itemGoals||[]).filter(g=>g.active&&g.assigned_user_id);
  const reports=adminCache.itemReports||[];

  const repById=Object.fromEntries(reps.map(r=>[r.user_id,r]));
  const grouped={};

  activeGoals.forEach(g=>{
    const rep=repById[g.assigned_user_id];
    const state=String(rep?.state_code||"SEM ESTADO").toUpperCase();
    grouped[state]||={state,goalIds:new Set(),goalCount:0,target:0,sold:0};
    grouped[state].goalIds.add(g.id);
    grouped[state].goalCount+=1;
    grouped[state].target+=Number(g.target_quantity||0);
  });

  Object.values(grouped).forEach(row=>{
    row.sold=reports.filter(r=>row.goalIds.has(r.goal_id)).reduce((sum,r)=>sum+Number(r.quantity||0),0);
    row.pct=row.target>0?row.sold/row.target:0;
    const mgr=managerForState(row.state);
    row.manager=mgr?.name||"Sem Gerente Regional";
  });

  const rows=Object.values(grouped).sort((a,b)=>b.pct-a.pct||b.sold-a.sold);
  table.innerHTML=rows.map(r=>`<tr>
    <td><strong>${escapeHtml(r.state)}</strong></td>
    <td>${escapeHtml(r.manager)}</td>
    <td>${r.goalCount}</td>
    <td>${r.target} un.</td>
    <td>${r.sold} un.</td>
    <td>${r.target>0?percent(r.pct):"—"}</td>
  </tr>`).join("")||`<tr><td colspan="6">Não existem metas por item vinculadas a especialistas.</td></tr>`;

  const ctx=$("#divisionalItemGoalsChart");
  if(ctx){
    if(divisionalItemGoalChart) divisionalItemGoalChart.destroy();
    divisionalItemGoalChart=new Chart(ctx,{
      type:"bar",
      data:{
        labels:rows.map(r=>r.state),
        datasets:[{
          label:"% da meta por item realizada",
          data:rows.map(r=>Number((r.pct*100).toFixed(1)))
        }]
      },
      options:{
        responsive:true,maintainAspectRatio:false,
        plugins:{legend:{display:false}},
        scales:{y:{beginAtZero:true,max:100,ticks:{callback:v=>`${v}%`}}}
      }
    });
  }
}

function renderDivisionalDashboard(){
  if(profile?.role!=="divisional_manager") return;
  renderDivisionalStateResults();
  renderDivisionalSummary();
  renderDivisionalEvolutionCharts();
  renderDivisionalItemGoals();
}

function roleLabel(role){
  return role==="admin"?"Administrador Geral"
    :role==="sub_admin"?"Subadministrador"
    :role==="regional_manager"?"Gerente Regional"
    :role==="divisional_manager"?"Gerente Divisional"
    :"Representante";
}

function renderUserManagement(){
  const card=$("#userManagementCard");
  if(!card) return;
  const canManage=["admin","sub_admin","regional_manager"].includes(profile?.role);
  card.classList.toggle("hidden",!canManage);
  if(!canManage) return;

  const isMainAdmin=profile.role==="admin";
  const rows=(adminCache.allProfiles||[]).filter(p=>p.user_id!==user.id && p.role!=="admin" && !p.removed_at);

  $("#userManagementTable").innerHTML=rows.map(p=>`<tr>
    <td>${isMainAdmin?`<input class="inline-edit user-name" data-id="${p.user_id}" value="${escapeHtml(p.name||"")}">`:`<strong>${escapeHtml(p.name)}</strong>`}</td>
    <td><input class="inline-edit user-title" data-id="${p.user_id}" value="${escapeHtml(p.job_title||"")}" placeholder="Ex.: Especialista, Supervisor"></td>
    <td>${isMainAdmin
      ? `<select class="inline-edit role-select user-role" data-id="${p.user_id}">
          <option value="rep" ${p.role==="rep"?"selected":""}>Usuário / Especialista</option>
          <option value="regional_manager" ${p.role==="regional_manager"?"selected":""}>Gerente Regional</option>
          <option value="divisional_manager" ${p.role==="divisional_manager"?"selected":""}>Gerente Divisional</option>
          <option value="sub_admin" ${p.role==="sub_admin"?"selected":""}>Subadministrador</option>
         </select>`
      : `<strong>${roleLabel(p.role)}</strong><span class="restricted-note">Somente o Administrador Geral altera o perfil de acesso.</span>`}</td>
    <td>${isMainAdmin
      ? `<div class="region-field-stack">
          <input class="inline-edit user-state" data-id="${p.user_id}" maxlength="2" value="${escapeHtml(p.state_code||"")}" placeholder="Estado do representante: PB">
          <input class="inline-edit user-managed-states" data-id="${p.user_id}" value="${escapeHtml((p.managed_states||[]).join(', '))}" placeholder="Regiões do gerente: PB, CE">
          <small>Use Estado para representante e Regiões para Gerente Regional.</small>
         </div>`
      : `<span>${escapeHtml(p.role==="regional_manager"?(p.managed_states||[]).join(", "):p.role==="divisional_manager"?"Todas as regiões":(p.state_code||"—"))}</span>`}</td>
    <td><input class="inline-edit user-target money-input" data-id="${p.user_id}" type="text" inputmode="numeric" value="${formatBRLInput(Number(p.monthly_target||0))}" autocomplete="off"></td>
    <td><span class="${p.active?"user-status-active":"user-status-inactive"}">${p.active?"Ativo":"Inativo"}</span>${p.must_change_password?'<span class="force-password-note">Troca de senha pendente</span>':''}</td>
    <td>${isMainAdmin?`<button class="btn btn-xs btn-light" onclick="resetUserPassword('${p.user_id}')">Resetar senha</button>`:'—'}</td>
    <td>
      <button class="btn btn-xs btn-primary" onclick="saveUserManagement('${p.user_id}',${p.active})">Salvar</button>
      ${isMainAdmin?`<button class="btn btn-xs btn-light ${p.active?"danger":""}" onclick="toggleUserActive('${p.user_id}',${p.active})">${p.active?"Desativar":"Ativar"}</button>
      <button class="btn btn-xs btn-danger" onclick="removeUserRegistration('${p.user_id}','${String(p.name||"").replaceAll("'","&#39;")}')">REMOVER</button>`:""}
    </td>
  </tr>`).join("")||`<tr><td colspan="8">Nenhum outro usuário cadastrado.</td></tr>`;
}

window.saveUserManagement=async(userId)=>{
  if(!["admin","sub_admin","regional_manager"].includes(profile?.role)) return;

  const job_title=document.querySelector(`.user-title[data-id="${userId}"]`)?.value.trim()||null;
  const monthly_target=parseCurrencyInput(document.querySelector(`.user-target[data-id="${userId}"]`)?.value);

  if(["sub_admin","regional_manager"].includes(profile.role)){
    const {error}=await sb.rpc("manager_update_profile_assignment",{
      p_user_id:userId,
      p_job_title:job_title,
      p_monthly_target:monthly_target
    });
    if(error)return setMsg($("#userManagementMsg"),error.message);
    setMsg($("#userManagementMsg"),"Função e meta mensal atualizadas.","ok");
    return await loadAdmin();
  }

  const name=document.querySelector(`.user-name[data-id="${userId}"]`)?.value.trim();
  const role=document.querySelector(`.user-role[data-id="${userId}"]`)?.value||"rep";
  const state_code=(document.querySelector(`.user-state[data-id="${userId}"]`)?.value||"").trim().toUpperCase()||null;
  const managed_states=[...new Set((document.querySelector(`.user-managed-states[data-id="${userId}"]`)?.value||"").split(",").map(x=>x.trim().toUpperCase()).filter(Boolean))];
  const {error}=await sb.from("profiles").update({
    name,
    job_title,
    role,
    monthly_target,
    state_code:role==="rep"?state_code:null,
    managed_states:role==="regional_manager"?managed_states:[]
  }).eq("user_id",userId);
  if(error)return setMsg($("#userManagementMsg"),error.message);
  setMsg($("#userManagementMsg"),"Usuário atualizado com sucesso.","ok");
  await loadAdmin();
};

window.toggleUserActive=async(userId,isActive)=>{
  if(profile?.role!=="admin") return;
  const {error}=await sb.from("profiles").update({active:!isActive}).eq("user_id",userId);
  if(error)return setMsg($("#userManagementMsg"),error.message);
  setMsg($("#userManagementMsg"),!isActive?"Usuário ativado.":"Usuário desativado.","ok");
  await loadAdmin();
};

window.removeUserRegistration=async(userId,name)=>{
  if(profile?.role!=="admin") return;
  if(!confirm(`REMOVER o cadastro de ${name}?

O acesso será bloqueado, mas todo o histórico de vendas, pedidos e campanhas será preservado.`)) return;
  const typed=prompt(`Para confirmar, digite REMOVER:`);
  if(String(typed||"").trim().toUpperCase()!=="REMOVER") return setMsg($("#userManagementMsg"),"Remoção cancelada.");
  setMsg($("#userManagementMsg"),"Removendo acesso do funcionário...");
  const {data,error}=await sb.functions.invoke("admin-remove-user",{body:{target_user_id:userId}});
  if(error || data?.error) return setMsg($("#userManagementMsg"),data?.error||error?.message||"Não foi possível remover o cadastro.");
  setMsg($("#userManagementMsg"),"Cadastro removido do acesso ativo. Histórico preservado.","ok");
  await loadAdmin();
};

window.resetUserPassword=async(userId,name)=>{
  if(profile?.role!=="admin") return;
  if(!confirm(`Resetar a senha de ${name}? A senha temporária será "redefinirsenha" e o usuário será obrigado a criar outra senha no próximo acesso.`)) return;
  setMsg($("#userManagementMsg"),"Resetando senha...","ok");
  const {data,error}=await sb.functions.invoke("admin-reset-password",{body:{target_user_id:userId}});
  if(error || data?.error)return setMsg($("#userManagementMsg"),data?.error||error?.message||"Não foi possível resetar a senha.");
  setMsg($("#userManagementMsg"),`Senha de ${name} redefinida. Senha temporária: redefinirsenha. No próximo login a troca será obrigatória.`,"ok");
  await loadAdmin();
};




function normalizeItemName(name){
  return String(name||"").trim().replace(/\s+/g," ").toUpperCase();
}


function renderSkuRanking(){
  const table=$("#skuRankingTable");
  if(!table)return;
  const reps=adminCache.reps||[];
  const orders=adminCache.orders||[];
  const byRep={};

  reps.forEach(r=>byRep[r.user_id]={name:r.name,state:r.state_code||"—",orders:0,skus:0});
  orders.forEach(o=>{
    byRep[o.user_id]||={name:"Especialista",state:"—",orders:0,skus:0};
    byRep[o.user_id].orders+=1;
    byRep[o.user_id].skus+=Number(o.sku_count||0);
  });

  const rows=Object.values(byRep)
    .filter(r=>r.orders>0||r.skus>0)
    .map(r=>({...r,avg:r.orders?r.skus/r.orders:0}))
    .sort((a,b)=>b.skus-a.skus||b.avg-a.avg||a.name.localeCompare(b.name));

  table.innerHTML=rows.map((r,i)=>`<tr>
    <td><span class="rank-badge">${i+1}º</span>${i===0?'<span class="sku-champion">Maior horizontalização</span>':""}</td>
    <td><strong>${escapeHtml(r.name)}</strong></td>
    <td>${escapeHtml(r.state)}</td>
    <td>${r.orders}</td>
    <td><strong>${r.skus}</strong></td>
    <td>${r.avg.toFixed(1).replace(".",",")}</td>
  </tr>`).join("")||`<tr><td colspan="6">Nenhum SKU informado no período.</td></tr>`;
}

function renderItemPerformance(){
  const goals=(adminCache.itemGoals||[]).filter(g=>g.active&&g.assigned_user_id);
  const reports=adminCache.itemReports||[];
  const repNames=Object.fromEntries((adminCache.reps||[]).map(r=>[r.user_id,r.name]));

  const rows=goals.map(g=>{
    const sold=reports
      .filter(r=>r.goal_id===g.id)
      .reduce((sum,r)=>sum+Number(r.quantity||0),0);
    const target=Number(g.target_quantity||0);
    return {
      id:g.id,
      rep:repNames[g.assigned_user_id]||"Especialista",
      item:g.item_name,
      target,
      sold,
      remaining:Math.max(target-sold,0),
      pct:target>0?sold/target:0
    };
  }).sort((a,b)=>b.pct-a.pct||b.sold-a.sold||a.item.localeCompare(b.item));

  $("#itemPerformanceTable").innerHTML=rows.map((r,i)=>`<tr>
    <td><span class="rank-badge">${i+1}</span></td>
    <td><strong>${escapeHtml(r.rep)}</strong></td>
    <td><strong>${escapeHtml(r.item)}</strong><br><small class="muted">Cadastro #${r.id}</small></td>
    <td>${r.target} un.</td>
    <td>${r.sold} un.</td>
    <td>${r.remaining} un.</td>
    <td class="${i===0&&r.pct>0?"item-hit-fast":""}"><strong>${percent(r.pct)}</strong><div class="progress-mini"><i style="width:${Math.min(r.pct*100,100)}%"></i></div></td>
  </tr>`).join("")||`<tr><td colspan="7">Nenhuma meta por item ativa.</td></tr>`;
}

function renderDistributorManager(){
  const rows=adminCache.distributors||[];
  const isRegional=profile?.role==="regional_manager";
  const canEditAll=["admin","sub_admin"].includes(profile?.role);
  $("#distributorsTable").innerHTML=rows.map(d=>{
    const ownRegional=isRegional && d.created_by===user?.id;
    const canEdit=canEditAll||ownRegional;
    const canDelete=canEditAll||ownRegional;
    const region=(d.region_states||[]).length?(d.region_states||[]).join(", "):"GLOBAL";
    const nameCell=canEdit
      ? `<input class="inline-edit distributor-name-edit" data-id="${d.id}" value="${escapeHtml(d.name||"")}">`
      : `<strong>${escapeHtml(d.name||"—")}</strong>`;
    const actions=canEdit
      ? `<button class="btn btn-xs btn-primary" onclick="saveDistributorName(${d.id})">Salvar nome</button>
         <button class="btn btn-xs btn-light ${d.active?"danger":""}" onclick="toggleDistributor(${d.id},${d.active})">${d.active?"Desativar":"Ativar"}</button>
         ${canDelete?`<button class="btn btn-xs btn-danger" onclick="deleteDistributor(${d.id})">Apagar</button>`:""}`
      : '<span class="muted">Disponível na sua região</span>';
    return `<tr>
      <td>${nameCell}</td>
      <td><strong>${escapeHtml(region)}</strong></td>
      <td><span class="${d.active?"user-status-active":"user-status-inactive"}">${d.active?"Ativa":"Inativa"}</span></td>
      <td>${actions}</td>
    </tr>`;
  }).join("")||`<tr><td colspan="4">Nenhuma distribuidora disponível para sua região.</td></tr>`;
}


function distributorSummaryForRep(userId){
  const rows=(adminCache.salesDistributors||[]).filter(r=>r.user_id===userId);
  const distNames=Object.fromEntries((adminCache.distributors||[]).map(d=>[String(d.id),d.name]));
  const grouped={};
  rows.forEach(r=>{
    const key=String(r.distributor_id);
    grouped[key]=(grouped[key]||0)+Number(r.amount||0);
  });
  const parts=Object.entries(grouped)
    .sort((a,b)=>b[1]-a[1])
    .map(([id,total])=>`<div><strong>${escapeHtml(distNames[id]||"Distribuidora")}:</strong> ${money(total)}</div>`);
  return parts.join("")||'<span class="muted-line">Sem divisão informada</span>';
}



function renderPositiveCnpjSummary(){
  const table=$("#positiveCnpjTable");
  if(!table)return;

  const reps=adminCache.reps||[];
  const orders=adminCache.orders||[];
  const selected=$("#positiveCnpjRepFilter")?.value||"";

  const select=$("#positiveCnpjRepFilter");
  if(select){
    const keep=select.value;
    select.innerHTML='<option value="">Todos os representantes</option>'+reps.map(r=>`<option value="${r.user_id}">${escapeHtml(r.name)}</option>`).join("");
    if(reps.some(r=>r.user_id===keep))select.value=keep;
  }

  const repMap=Object.fromEntries(reps.map(r=>[r.user_id,r]));
  const grouped={};
  reps.forEach(r=>grouped[r.user_id]={rep:r,cnpjs:new Set(),orders:0,total:0});
  orders.forEach(o=>{
    if(!grouped[o.user_id])return;
    grouped[o.user_id].cnpjs.add(normalizeCNPJ(o.cnpj));
    grouped[o.user_id].orders+=1;
    grouped[o.user_id].total+=Number(o.amount||0);
  });

  let rows=Object.values(grouped)
    .map(g=>({rep:g.rep,cnpjs:g.cnpjs.size,orders:g.orders,total:g.total}))
    .filter(r=>!selected||r.rep.user_id===selected)
    .sort((a,b)=>b.cnpjs-a.cnpjs||b.total-a.total);

  $("#positiveCnpjTotal").textContent=String(rows.reduce((s,r)=>s+r.cnpjs,0));
  $("#positiveCnpjOrders").textContent=String(rows.reduce((s,r)=>s+r.orders,0));
  $("#positiveCnpjSales").textContent=money(rows.reduce((s,r)=>s+r.total,0));

  table.innerHTML=rows.map(r=>`<tr>
    <td><strong>${escapeHtml(r.rep.name)}</strong></td>
    <td>${escapeHtml(r.rep.state_code||"—")}</td>
    <td><strong>${r.cnpjs}</strong></td>
    <td>${r.orders}</td>
    <td>${money(r.total)}</td>
  </tr>`).join("")||`<tr><td colspan="5">Nenhum CNPJ positivado no período.</td></tr>`;
}
$("#positiveCnpjRepFilter")?.addEventListener("change",renderPositiveCnpjSummary);

function managerCanDeleteOrders(){
  return ["admin","sub_admin","regional_manager"].includes(profile?.role);
}

function renderManagerOrders(){
  const table=$("#managerOrdersTable");
  const card=$("#managerOrdersCard");
  if(!table||!card)return;
  const canDelete=managerCanDeleteOrders();
  card.classList.toggle("hidden",profile?.role==="divisional_manager");

  const reps=Object.fromEntries((adminCache.allProfiles||[]).map(p=>[p.user_id,p]));
  const dists=Object.fromEntries((adminCache.distributors||[]).map(d=>[String(d.id),d.name]));
  const rows=[...(adminCache.orders||[])].sort((a,b)=>b.order_date.localeCompare(a.order_date));

  table.innerHTML=rows.map(o=>`<tr>
    <td>${o.order_date.split("-").reverse().join("/")}</td>
    <td>${escapeHtml(reps[o.user_id]?.name||"Representante")}</td>
    <td>${formatCNPJ(o.cnpj)}</td>
    <td>${escapeHtml(o.legal_name)}</td>
    <td>${escapeHtml(dists[String(o.distributor_id)]||"Distribuidora")}</td>
    <td>${escapeHtml(o.order_number)}</td>
    <td>${money(o.amount)}</td>
    <td>${canDelete?`<button class="btn btn-xs btn-light danger" type="button" onclick="deleteManagerOrder(${o.id})">Apagar</button>`:'<span class="muted">Consulta</span>'}</td>
  </tr>`).join("")||`<tr><td colspan="8">Nenhum pedido no período.</td></tr>`;
}

window.deleteManagerOrder=async(orderId,orderNumber,clientName,amount)=>{
  if(!managerCanDeleteOrders())return;
  const ok=confirm(`Apagar o pedido ${orderNumber} de ${clientName}, no valor de ${money(amount)}?\n\nA venda e todos os itens de campanha ligados a esse pedido serão retirados das estatísticas.`);
  if(!ok)return;
  setMsg($("#managerOrdersMsg"),"Excluindo pedido e recalculando indicadores...","ok");
  const {error}=await sb.from("sales_orders").delete().eq("id",orderId);
  if(error)return setMsg($("#managerOrdersMsg"),error.message);
  setMsg($("#managerOrdersMsg"),"Pedido excluído e indicadores recalculados.","ok");
  await loadAdmin();
};

function commissionRowsFiltered(){
  const ordersById=Object.fromEntries((adminCache.allOrders||adminCache.orders||[]).map(o=>[String(o.id),o]));
  const goalsById=Object.fromEntries((adminCache.itemGoals||[]).map(g=>[String(g.id),g]));
  const profilesById=Object.fromEntries((adminCache.allProfiles||[]).map(p=>[p.user_id,p]));
  const repFilter=$("#commissionRepFilter")?.value||"";
  const itemFilter=$("#commissionItemFilter")?.value||"";
  const clientFilter=normalizeLegalName($("#commissionClientFilter")?.value||"");

  return (adminCache.allOrderCampaignItems||adminCache.orderCampaignItems||[])
    .filter(r=>r.commission_paid===true && Number(r.commission_value||0)>0)
    .map(r=>{
      const order=ordersById[String(r.order_id)]||{};
      const goal=goalsById[String(r.goal_id)]||{};
      const rep=profilesById[r.user_id]||{};
      return {
        id:r.id,
        date:r.report_date,
        repId:r.user_id,
        rep:rep.name||"Representante",
        cnpj:order.cnpj||"",
        client:order.legal_name||"",
        item:goal.item_name||"Item",
        qty:Number(r.quantity||0),
        orderNumber:order.order_number||"—",
        commissionUnit:Number(r.commission_value||0),
        commission:Number(r.quantity||0)*Number(r.commission_value||0)
      };
    })
    .filter(r=>(!repFilter||r.repId===repFilter)
      &&(!itemFilter||normalizeItemName(r.item)===itemFilter)
      &&(!clientFilter||normalizeLegalName(`${r.client} ${r.cnpj}`).includes(clientFilter)))
    .sort((a,b)=>b.date.localeCompare(a.date)||a.client.localeCompare(b.client));
}

function renderCommissionGuide(){
  if(!$("#commissionTable"))return;
  const reps=adminCache.reps||[];
  const repSelect=$("#commissionRepFilter");
  if(repSelect){
    const keep=repSelect.value;
    repSelect.innerHTML='<option value="">Todos os representantes</option>'+reps.map(r=>`<option value="${r.user_id}">${escapeHtml(r.name)}</option>`).join("");
    if(reps.some(r=>r.user_id===keep))repSelect.value=keep;
  }

  const items=[...new Set((adminCache.allOrderCampaignItems||adminCache.orderCampaignItems||[])
    .filter(r=>r.commission_paid===true)
    .map(r=>{
      const g=(adminCache.itemGoals||[]).find(x=>x.id===r.goal_id);
      return g?.item_name?normalizeItemName(g.item_name):null;
    }).filter(Boolean))].sort();
  const itemSelect=$("#commissionItemFilter");
  if(itemSelect){
    const keep=itemSelect.value;
    itemSelect.innerHTML='<option value="">Todos os itens</option>'+items.map(x=>`<option value="${escapeHtml(x)}">${escapeHtml(x)}</option>`).join("");
    if(items.includes(keep))itemSelect.value=keep;
  }

  const rows=commissionRowsFiltered();
  $("#commissionClientCount").textContent=String(new Set(rows.map(r=>normalizeCNPJ(r.cnpj)||r.client)).size);
  $("#commissionUnitCount").textContent=String(rows.reduce((s,r)=>s+r.qty,0));
  $("#commissionValueTotal").textContent=money(rows.reduce((s,r)=>s+r.commission,0));

  $("#commissionTable").innerHTML=rows.map(r=>`<tr>
    <td>${r.date?.split("-").reverse().join("/")||"—"}</td>
    <td>${escapeHtml(r.rep)}</td>
    <td>${r.cnpj?formatCNPJ(r.cnpj):"—"}</td>
    <td><strong>${escapeHtml(r.client||"—")}</strong></td>
    <td>${escapeHtml(r.item)}</td>
    <td>${r.qty}</td>
    <td>${escapeHtml(r.orderNumber)}</td>
    <td><strong>${money(r.commission)}</strong></td>
  </tr>`).join("")||`<tr><td colspan="8">Nenhum cliente com comissão informada no período.</td></tr>`;
}
["commissionRepFilter","commissionItemFilter"].forEach(id=>$("#"+id)?.addEventListener("change",renderCommissionGuide));
$("#commissionClientFilter")?.addEventListener("input",renderCommissionGuide);

function renderManagerCnpjRanking(){
  const orders=adminCache.orders||[];
  const grouped={};
  orders.forEach(o=>{
    const key=o.cnpj;
    grouped[key]||={cnpj:key,legal_name:o.legal_name,total:0,count:0,reps:new Set()};
    grouped[key].total+=Number(o.amount||0);
    grouped[key].count+=1;
    grouped[key].reps.add(o.user_id);
    if(o.legal_name) grouped[key].legal_name=o.legal_name;
  });
  const ranking=Object.values(grouped).sort((a,b)=>b.total-a.total);
  $("#managerCnpjRankingTable").innerHTML=ranking.map((r,i)=>`<tr>
    <td>${i+1}º</td>
    <td><span class="cnpj-chip">${formatCNPJ(r.cnpj)}</span></td>
    <td>${escapeHtml(r.legal_name)}</td>
    <td>${r.count}</td>
    <td>${r.reps.size}</td>
    <td><strong>${money(r.total)}</strong></td>
  </tr>`).join("")||`<tr><td colspan="6">Nenhum pedido detalhado no período.</td></tr>`;
}

function renderRepDistributorBreakdown(){
  const reps=adminCache.reps||[];
  const distributors=adminCache.distributors||[];
  const rows=adminCache.salesDistributors||[];
  const table=[];

  reps.forEach(rep=>{
    const repRows=rows.filter(r=>r.user_id===rep.user_id);
    const repTotal=repRows.reduce((s,r)=>s+Number(r.amount||0),0);

    distributors.forEach(d=>{
      const dRows=repRows.filter(r=>String(r.distributor_id)===String(d.id));
      const month=dRows.reduce((s,r)=>s+Number(r.amount||0),0);
      const todayTotal=dRows.filter(r=>r.sale_date===today()).reduce((s,r)=>s+Number(r.amount||0),0);
      if(month>0 || todayTotal>0){
        table.push({
          rep:rep.name,
          distributor:d.name,
          today:todayTotal,
          month,
          pct:repTotal>0?month/repTotal:0
        });
      }
    });
  });

  table.sort((a,b)=>a.rep.localeCompare(b.rep)||b.month-a.month);

  $("#repDistributorBreakdownTable").innerHTML=table.map(r=>`<tr>
    <td><strong>${escapeHtml(r.rep)}</strong></td>
    <td>${escapeHtml(r.distributor)}</td>
    <td>${money(r.today)}</td>
    <td>${money(r.month)}</td>
    <td>${percent(r.pct)}</td>
  </tr>`).join("")||`<tr><td colspan="5">Ainda não há vendas por distribuidora no período.</td></tr>`;
}

function renderDistributorSales(){
  const distributors=adminCache.distributors||[];
  const rows=adminCache.salesDistributors||[];
  const monthTotal=rows.reduce((s,r)=>s+Number(r.amount||0),0);
  $("#distributorSalesTable").innerHTML=distributors.map(d=>{
    const distRows=rows.filter(r=>r.distributor_id===d.id);
    const todayTotal=distRows.filter(r=>r.sale_date===today()).reduce((s,r)=>s+Number(r.amount||0),0);
    const total=distRows.reduce((s,r)=>s+Number(r.amount||0),0);
    const pct=monthTotal>0?total/monthTotal:0;
    return `<tr>
      <td><strong>${escapeHtml(d.name)}</strong></td>
      <td>${money(todayTotal)}</td>
      <td>${money(total)}</td>
      <td>${monthTotal>0?percent(pct):"—"}</td>
    </tr>`;
  }).join("")||`<tr><td colspan="4">Nenhuma distribuidora cadastrada.</td></tr>`;
}

$("#saveRegionalManagerGoalBtn")?.addEventListener("click",async()=>{
  if(profile?.role!=="regional_manager") return;
  const msg=$("#regionalManagerGoalMsg");
  setMsg(msg,"");
  const target=parseCurrencyInput($("#regionalManagerGoalInput")?.value||"0");
  if(target<0) return setMsg(msg,"Informe uma meta válida.");
  const {data,error}=await sb.rpc("update_my_regional_target",{p_monthly_target:target});
  if(error) return setMsg(msg,error.message);
  await loadProfile();
  setMsg(msg,`Meta atualizada para ${money(Number(data||target))}.`,"ok");
  await loadAdmin();
});

$("#distributorForm")?.addEventListener("submit",async e=>{
  e.preventDefault();setMsg($("#distributorMsg"),"");
  if(!["admin","sub_admin","regional_manager"].includes(profile?.role)) return;
  const name=$("#distributorName").value.trim().toUpperCase();
  if(!name)return setMsg($("#distributorMsg"),"Informe o nome da distribuidora.");
  const {error}=await sb.from("distributors").insert({name,created_by:user.id,active:true});
  if(error)return setMsg($("#distributorMsg"),error.message);
  $("#distributorName").value="";
  setMsg($("#distributorMsg"),"Distribuidora adicionada.","ok");
  await loadAdmin();
});

window.toggleDistributor=async(id,active)=>{
  if(!["admin","sub_admin","regional_manager"].includes(profile?.role)) return;
  const {error}=await sb.from("distributors").update({active:!active}).eq("id",id);
  if(error)return alert(error.message);
  await loadAdmin();
};

window.saveDistributorName=async(id)=>{
  if(!["admin","sub_admin","regional_manager"].includes(profile?.role)) return;
  const input=document.querySelector(`.distributor-name-edit[data-id="${id}"]`);
  const name=input?.value.trim().toUpperCase();
  if(!name)return alert("Informe o nome da distribuidora.");
  const {error}=await sb.from("distributors").update({name}).eq("id",id);
  if(error)return alert(error.message);
  await loadAdmin();
};

window.deleteDistributor=async(id)=>{
  const name=(adminCache.distributors||[]).find(x=>Number(x.id)===Number(id))?.name||"esta distribuidora";
  const dist=(adminCache.distributors||[]).find(d=>Number(d.id)===Number(id));
  const canDelete=["admin","sub_admin"].includes(profile?.role)||(profile?.role==="regional_manager"&&dist?.created_by===user?.id);
  if(!canDelete) return;
  if(!confirm(`Apagar a distribuidora "${name}"?`)) return;
  const {error}=await sb.from("distributors").delete().eq("id",id);
  if(error){
    alert("Não foi possível apagar. Essa distribuidora possui vendas ou pedidos vinculados. Use Desativar para preservar o histórico.");
    return;
  }
  await loadAdmin();
};


function renderItemGoalsManager(){
  const goals=adminCache.itemGoals||[],activeReps=adminCache.reps||[];
  const todayStr=today();
  const repNames=Object.fromEntries(activeReps.map(r=>[r.user_id,r.name]));
  const individualGoals=goals.filter(g=>g.assigned_user_id);
  $("#itemGoalsTable").innerHTML=individualGoals.map(g=>{
    const inPeriod=todayStr>=g.start_date&&todayStr<=g.end_date&&g.active;
    return `<tr>
      <td><strong>${escapeHtml(repNames[g.assigned_user_id]||"Representante")}</strong></td>
      <td><strong>${escapeHtml(g.item_name)}</strong></td>
      <td>${g.start_date.split("-").reverse().join("/")} até ${g.end_date.split("-").reverse().join("/")}</td>
      <td>${g.target_quantity}</td>
      <td><span class="goal-status-pill ${inPeriod?"":"closed"}">${inPeriod?"Ativa":g.active?"Fora do período":"Encerrada"}</span></td>
      <td>${["admin","sub_admin"].includes(profile?.role)?`<button class="btn btn-xs btn-light" onclick="toggleItemGoal(${g.id},${g.active})">${g.active?"Encerrar":"Reativar"}</button>`:'<span class="muted">Consulta</span>'}</td>
    </tr>`;
  }).join("")||`<tr><td colspan="6">Nenhuma meta individual por item criada.</td></tr>`;
}

$("#itemGoalForm")?.addEventListener("submit",async e=>{
  e.preventDefault();setMsg($("#itemGoalMsg"),"");
  if(!["admin","sub_admin","regional_manager"].includes(profile?.role)) return;
  const row={
    assigned_user_id:$("#goalRep").value,
    item_name:$("#goalItemName").value.trim(),
    target_quantity:Number($("#goalTargetQty").value),
    start_date:$("#goalStartDate").value,
    end_date:$("#goalEndDate").value,
    created_by:user.id,
    active:true
  };
  if(!row.assigned_user_id)return setMsg($("#itemGoalMsg"),"Selecione o representante.");
  if(!row.item_name||!Number.isInteger(row.target_quantity)||row.target_quantity<=0)return setMsg($("#itemGoalMsg"),"Informe item e quantidade válida.");
  if(row.end_date<row.start_date)return setMsg($("#itemGoalMsg"),"A data final não pode ser anterior à inicial.");
  const {error}=await sb.from("item_goals").insert(row);
  if(error)return setMsg($("#itemGoalMsg"),error.message);
  setMsg($("#itemGoalMsg"),"Meta individual por item criada com sucesso.","ok");
  $("#goalItemName").value="";$("#goalTargetQty").value="";
  await loadAdmin();
});
window.toggleItemGoal=async(id,active)=>{
  if(!["admin","sub_admin","regional_manager"].includes(profile?.role)) return;
  const {error}=await sb.from("item_goals").update({active:!active}).eq("id",id);
  if(error)return alert(error.message);
  await loadAdmin();
};

function renderDailyChart(sales,mk){
  const {y,m}=monthBounds(mk), days=new Date(y,m,0).getDate(), totals=Array(days).fill(0);
  sales.forEach(s=>{const d=Number(s.sale_date.slice(-2));if(d>=1&&d<=days)totals[d-1]+=Number(s.amount||0);});
  const ctx=$("#dailyChart"); if(dailyChart)dailyChart.destroy();
  dailyChart=new Chart(ctx,{type:"line",data:{labels:Array.from({length:days},(_,i)=>String(i+1).padStart(2,"0")),datasets:[{label:"Vendas por dia",data:totals,tension:.25,fill:true}]},
    options:{responsive:true,maintainAspectRatio:false,plugins:{legend:{display:false}},scales:{y:{ticks:{callback:v=>money(v)}}}}});
}

window.editRep=async(userId,name,target)=>{
  const newName=prompt("Nome do representante:",name); if(newName===null)return;
  const targetText=prompt("Meta mensal (R$):",formatBRLInput(target));if(targetText===null)return;
  const newTarget=parseLooseBRL(targetText);
  if(Number.isNaN(newTarget)||newTarget<0)return alert("Meta inválida.");
  const {error}=await sb.from("profiles").update({name:newName.trim()||name,monthly_target:newTarget}).eq("user_id",userId);
  if(error)return alert(error.message);await loadAdmin();
};
window.deactivateRep=async(userId,name)=>{
  if(!confirm(`Desativar ${name}? O histórico será preservado.`))return;
  const {error}=await sb.from("profiles").update({active:false}).eq("user_id",userId);
  if(error)return alert(error.message);await loadAdmin();
};

$("#managerReopenDayBtn")?.addEventListener("click",async()=>{
  const msg=$("#managerReopenDayMsg");
  if(!["admin","sub_admin","regional_manager"].includes(profile?.role)) return setMsg(msg,"Você não possui permissão para liberar dias.");
  const userId=$("#managerReopenRep")?.value||"";
  const saleDate=$("#managerReopenDate")?.value||"";
  if(!userId) return setMsg(msg,"Selecione o representante.");
  if(!saleDate) return setMsg(msg,"Selecione a data.");
  if(!confirm("Liberar este dia para novos pedidos? Os pedidos já finalizados permanecerão bloqueados e não serão alterados.")) return;
  const btn=$("#managerReopenDayBtn");
  btn.disabled=true;
  const old=btn.textContent;
  btn.textContent="LIBERANDO...";
  setMsg(msg,"Liberando o dia...");
  try{
    const {data,error}=await sb.rpc("reopen_sales_day",{p_user_id:userId,p_sale_date:saleDate});
    if(error) throw error;
    if(data?.already_open){
      setMsg(msg,`${data.representative||"Representante"}: o dia ${saleDate.split("-").reverse().join("/")} já estava liberado.`);
    }else{
      setMsg(msg,`${data?.representative||"Representante"}: dia ${saleDate.split("-").reverse().join("/")} LIBERADO para novos pedidos. Os ${Number(data?.finalized_orders||0)} pedidos já finalizados permanecem bloqueados.`);
    }
    await loadAdmin();
  }catch(err){
    setMsg(msg,err?.message||"Não foi possível liberar o dia.");
  }finally{
    btn.disabled=false;
    btn.textContent=old;
  }
});

$("#refreshBtn").addEventListener("click",loadAdmin);
$("#adminMonth").addEventListener("change",async()=>{
  const def=defaultRangeForMonth($("#adminMonth").value||monthNow());
  $("#adminFilterStart").value=def.start;
  $("#adminFilterEnd").value=def.end;
  await loadAdmin();
});
$("#adminApplyFilterBtn")?.addEventListener("click",async()=>{
  const {start,end}=adminSalesRange();
  if(validateDateRange(start,end))await loadAdmin();
});
$("#exportBtn").addEventListener("click",()=>{
  const repsById=Object.fromEntries(adminCache.reps.map(r=>[r.user_id,r.name]));
  const rows=[["Data","Representante","Valor","Observação"],...adminCache.sales.sort((a,b)=>a.sale_date.localeCompare(b.sale_date)).map(s=>[s.sale_date,repsById[s.user_id]||s.user_id,s.amount,s.note||""])];
  const csv="\ufeff"+rows.map(r=>r.map(escapeCsv).join(";")).join("\n");
  const blob=new Blob([csv],{type:"text/csv;charset=utf-8"}),url=URL.createObjectURL(blob),a=document.createElement("a");
  a.href=url;a.download=`vendas-${adminCache.month}.csv`;a.click();URL.revokeObjectURL(url);
});

function updateManualUserRoleFields(){
  const role=$("#manualRepRole")?.value||"rep";
  const isRep=role==="rep";
  const isRegional=role==="regional_manager";
  $("#manualRepStateWrap")?.classList.toggle("hidden",!isRep);
  $("#manualRepManagedStatesWrap")?.classList.toggle("hidden",!isRegional);
  $("#manualRepTargetWrap")?.classList.toggle("hidden",!(isRep||isRegional));
  if(!isRep && $("#manualRepState")) $("#manualRepState").value="";
  if(!isRegional && $("#manualRepManagedStates")) $("#manualRepManagedStates").value="";
  if(!(isRep||isRegional) && $("#manualRepTarget")) $("#manualRepTarget").value="R$ 0,00";
}
$("#manualRepRole")?.addEventListener("change",updateManualUserRoleFields);

$("#manualRepForm")?.addEventListener("submit",async e=>{
  e.preventDefault();
  const msg=$("#manualRepMsg");
  setMsg(msg,"");
  if(profile?.role!=="admin"){
    return setMsg(msg,"Cadastro de usuários exclusivo do Administrador Geral.");
  }
  const role=$("#manualRepRole")?.value||"rep";
  const name=$("#manualRepName").value.trim().toUpperCase();
  const email=$("#manualRepEmail").value.trim().toLowerCase();
  const password=$("#manualRepPassword").value;
  const state_code=$("#manualRepState")?.value.trim().toUpperCase()||"";
  const managed_states=[...new Set(String($("#manualRepManagedStates")?.value||"").split(",").map(x=>x.trim().toUpperCase()).filter(Boolean))];
  const monthly_target=parseCurrencyInput($("#manualRepTarget")?.value||"0");
  if(!name)return setMsg(msg,"Informe o nome.");
  if(!email||!email.includes("@"))return setMsg(msg,"Informe um e-mail válido.");
  if(password.length<8)return setMsg(msg,"A senha inicial deve ter pelo menos 8 caracteres.");
  if(role==="rep" && !/^[A-Z]{2}$/.test(state_code))return setMsg(msg,"Informe a UF do representante com 2 letras, por exemplo PE.");
  if(role==="regional_manager" && (!managed_states.length || managed_states.some(x=>!/^[A-Z]{2}$/.test(x))))return setMsg(msg,"Informe as UFs do Gerente Regional, por exemplo PE, PB, RN.");
  const btn=$("#manualRepSubmit");
  if(btn){btn.disabled=true;btn.textContent="CADASTRANDO...";}
  try{
    const {data,error}=await sb.functions.invoke("admin-create-user",{body:{name,email,password,role,state_code,managed_states,monthly_target}});
    if(error){
      const details=error?.context?.json ? await error.context.json().catch(()=>null) : null;
      throw new Error(details?.error||error.message||"Erro ao cadastrar usuário.");
    }
    if(data?.error)throw new Error(data.error);
    const roleName=role==="rep"?"Representante":role==="regional_manager"?"Gerente Regional":role==="sub_admin"?"Subadministrador":"Gerente Divisional";
    setMsg(msg,`${roleName} ${data?.name||name} cadastrado com sucesso. No primeiro acesso deverá trocar a senha.`,"ok");
    $("#manualRepName").value="";
    $("#manualRepEmail").value="";
    $("#manualRepPassword").value="";
    $("#manualRepState").value="";
    $("#manualRepManagedStates").value="";
    $("#manualRepTarget").value="R$ 0,00";
    $("#manualRepRole").value="rep";
    updateManualUserRoleFields();
    await loadAdmin();
  }catch(err){
    setMsg(msg,err?.message||"Erro ao cadastrar usuário.");
  }finally{
    if(btn){btn.disabled=false;btn.textContent="CADASTRAR USUÁRIO";}
  }
});




$("#positiveCnpjCsvBtn")?.addEventListener("click",()=>exportTableCsv($("#positiveCnpjTableElement"),"CNPJs positivados por representante"));
$("#positiveCnpjPdfBtn")?.addEventListener("click",()=>exportTablePdf($("#positiveCnpjTableElement"),"CNPJs positivados por representante"));
$("#commissionCsvBtn")?.addEventListener("click",()=>exportTableCsv($("#commissionTableElement"),"Clientes com comissão em campanhas"));
$("#commissionPdfBtn")?.addEventListener("click",()=>exportTablePdf($("#commissionTableElement"),"Clientes com comissão em campanhas"));

$("#resetPanelBtn")?.addEventListener("click",async()=>{
  if(profile?.role!=="admin") return;
  const first=confirm("ATENÇÃO: isso apagará vendas, metas por item, respostas dos itens, convites e zerará metas mensais. Usuários, acessos e cargos serão preservados. Deseja continuar?");
  if(!first) return;
  const code=prompt('Para confirmar, digite exatamente: RESETAR');
  if(code!=="RESETAR"){
    return setMsg($("#resetPanelMsg"),"Reset cancelado. A confirmação não corresponde.");
  }

  setMsg($("#resetPanelMsg"),"Resetando painel...");
  const operations=[
    ()=>sb.from("rep_agenda").delete().not("id","is",null),
    ()=>sb.from("commission_payment_tracking").delete().not("id","is",null),
    ()=>sb.from("item_goal_reports").delete().not("id","is",null),
    ()=>sb.from("sales_orders").delete().not("id","is",null),
    ()=>sb.from("rep_day_closures").delete().not("id","is",null),
    ()=>sb.from("daily_sales_distributors").delete().not("id","is",null),
    ()=>sb.from("daily_sales").delete().not("id","is",null),
    ()=>sb.from("item_goals").delete().not("id","is",null),
    ()=>sb.from("representative_invites").delete().not("id","is",null),
    ()=>sb.from("profiles").update({monthly_target:0}).neq("role","admin")
  ];

  for(const op of operations){
    const {error}=await op();
    if(error){
      setMsg($("#resetPanelMsg"),`Erro no reset: ${error.message}`);
      return;
    }
  }

  setMsg($("#resetPanelMsg"),"Painel operacional resetado com sucesso. Usuários, acessos e cargos foram preservados.","ok");
  alert("Painel operacional resetado com sucesso. Usuários, acessos e cargos foram preservados.");
  await loadAdmin();
});

// v6.3.5.1 — restaura rotinas do painel gerencial removidas acidentalmente na v6.3.5


sb.auth.onAuthStateChange(async(event,session)=>{
  if(event==="PASSWORD_RECOVERY"){
    user=null; profile=null;
    showOnly("#authView");
    setMsg($("#loginMsg"),"Recuperação de senha por e-mail desativada. Solicite o reset ao Administrador Geral.");
    setTimeout(()=>sb.auth.signOut(),0);
    return;
  }
  if(session?.user){
    user=session.user;
    await loadProfile();
  }
});

function renderAdminSalesHistory(){
  if(!adminCache.sales)return;
  const repId=$("#historyRep")?.value||"",start=$("#historyStart")?.value||"",end=$("#historyEnd")?.value||"";
  const reps=Object.fromEntries((adminCache.reps||[]).map(r=>[r.user_id,r.name]));
  const rows=[...(adminCache.sales||[])]
    .filter(s=>(!repId||s.user_id===repId)&&(!start||s.sale_date>=start)&&(!end||s.sale_date<=end))
    .sort((a,b)=>b.sale_date.localeCompare(a.sale_date));
  $("#adminSalesHistory").innerHTML=rows.map(s=>`<tr><td>${s.sale_date.split("-").reverse().join("/")}</td><td>${escapeHtml(reps[s.user_id]||"Representante")}</td><td>${money(s.amount)}</td><td>${(s.note==="Total automático dos pedidos"||s.note==="Total automático dos pedidos finalizados")?"Pedidos finalizados":escapeHtml(s.note||"—")}</td><td><span class="muted">Consolidado dos pedidos finalizados</span></td></tr>`).join("")||`<tr><td colspan="5">Nenhum lançamento encontrado.</td></tr>`;
}
["historyRep","historyStart","historyEnd"].forEach(id=>$("#"+id)?.addEventListener("change",renderAdminSalesHistory));
$("#clearHistoryFilters")?.addEventListener("click",()=>{
  $("#historyRep").value="";$("#historyStart").value="";$("#historyEnd").value="";renderAdminSalesHistory();
});

function filteredAdminRows(){
  const repId=$("#historyRep")?.value||"",start=$("#historyStart")?.value||"",end=$("#historyEnd")?.value||"";
  const reps=Object.fromEntries((adminCache.reps||[]).map(r=>[r.user_id,r.name]));
  const distNames=Object.fromEntries((adminCache.distributors||[]).map(d=>[String(d.id),d.name]));
  return [...(adminCache.sales||[])]
    .filter(s=>(!repId||s.user_id===repId)&&(!start||s.sale_date>=start)&&(!end||s.sale_date<=end))
    .sort((a,b)=>a.sale_date.localeCompare(b.sale_date))
    .map(s=>{
      const distText=(adminCache.salesDistributors||[])
        .filter(x=>x.user_id===s.user_id&&x.sale_date===s.sale_date)
        .map(x=>`${distNames[String(x.distributor_id)]||"Distribuidora"}: ${money(x.amount)}`)
        .join(" | ");
      return {Data:s.sale_date.split("-").reverse().join("/"),Representante:reps[s.user_id]||"",Distribuidoras:distText||"—",Valor:Number(s.amount||0),Observacao:s.note||""};
    });
}

$("#exportXlsxBtn")?.addEventListener("click",()=>{
  const rows=filteredAdminRows(),ws=XLSX.utils.json_to_sheet(rows),wb=XLSX.utils.book_new();
  ws["!cols"]=[{wch:12},{wch:28},{wch:48},{wch:14},{wch:42}];
  XLSX.utils.book_append_sheet(wb,ws,"Vendas");
  XLSX.writeFile(wb,`acompanhamento-gerencial-${adminCache.month}.xlsx`);
});

$("#printReportBtn")?.addEventListener("click",()=>{
  const rows=filteredAdminRows(),total=rows.reduce((s,r)=>s+Number(r.Valor||0),0),w=window.open("","_blank");
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Relatório</title><style>body{font-family:Arial;padding:28px}h1{color:#0b6b3a}table{width:100%;border-collapse:collapse}th,td{border:1px solid #ddd;padding:8px}th{background:#eef7f1}</style></head><body><h1>SAPECE — Sistema de Apuração de Pedidos e Campanhas</h1><p>Relatório ${escapeHtml(adminCache.month)}</p><table><thead><tr><th>Data</th><th>Representante</th><th>Distribuidoras</th><th>Valor</th><th>Observação</th></tr></thead><tbody>${rows.map(r=>`<tr><td>${escapeHtml(r.Data)}</td><td>${escapeHtml(r.Representante)}</td><td>${escapeHtml(r.Distribuidoras||"—")}</td><td>${money(r.Valor)}</td><td>${escapeHtml(r.Observacao||"—")}</td></tr>`).join("")}</tbody></table><h3>Total: ${money(total)}</h3><p>Projeto pessoal — Especialista Escobar-PB</p><script>window.onload=()=>window.print()<\/script></body></html>`);
  w.document.close();
});

boot();
