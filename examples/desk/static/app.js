const $=s=>document.querySelector(s);
const status=(value="",error=false)=>{const n=$("#status");n.textContent=value;n.classList.toggle("error",error);};
const names={operator:"经办人",reviewer:"复核人",open:"待处理",approved:"已批准",waived:"已说明放行"};
const issueNames={amount_mismatch:"金额不一致",duplicate_left:"微信账单键重复",duplicate_right:"ERP 台账键重复",missing_left:"微信账单缺失",missing_right:"ERP 台账缺失"};
const labels={left_rows:"微信账单行数",right_rows:"ERP 台账行数",clean:"是否无差异",rows:"总行数",matched:"匹配",issues:"差异",open:"待处理",waived:"已说明放行",matched_count:"匹配数",issue_count:"差异数",open_issues:"待处理差异",waived_issues:"已说明放行",ledger_rows:"台账行数",statement_rows:"账单行数",tolerance_cents:"金额容差（分）"};
let role="", active=null, runRows=[], filter="all", page=0, historyOffset=0, historyTotal=0;
const elt=(name,content,cls)=>{const n=document.createElement(name);if(content!==undefined)n.textContent=content;if(cls)n.className=cls;return n;};
const put=(parent,...nodes)=>{parent.append(...nodes);return parent;};
function button(text,fn,cls){const n=elt("button",text,cls);n.type="button";n.addEventListener("click",fn);return n;}
async function api(path,payload){const options={credentials:"same-origin",cache:"no-store"};
if(payload!==undefined){options.method="POST";if(payload instanceof FormData)options.body=payload;else{options.body=JSON.stringify(payload);options.headers={"Content-Type":"application/json"};}}
const resp=await fetch(path,options);const data=await resp.json().catch(()=>null);
if(!resp.ok){if(resp.status===401&&path!=="/api/login")show("");throw Error(data?.error??("请求失败："+resp.status));}
return data??{};}
const currentPolicy=r=>r.summary?.close_policy?.id==="exact-cents-v1";
const runName=r=>r.status==="approved"&&r.summary?.issue_count>0?"已批准 · 保留差异":names[r.status]??r.status;
const identityChecked=r=>r.summary?.merchant_identity==="source_ids_match";
const runUrl=id=>"/api/runs/"+encodeURIComponent(id);
const cents=x=>x===null||x===undefined?"—":new Intl.NumberFormat("zh-CN",{style:"currency",currency:"CNY"}).format(x/100);
function show(value){role=value;$("#sign-in").hidden=Boolean(value);$("#desk").hidden=!value;$("#logout").hidden=!value;$("#who").textContent=names[value]??"";$("#import-panel").hidden=value!=="operator";if(!value){active=null;runRows=[];historyOffset=0;historyTotal=0;$("#runs").replaceChildren();$("#detail").replaceChildren(elt("h2","选择一条记录"));}}
function attach(form,action){form.addEventListener("submit",async e=>{e.preventDefault();if(!form.reportValidity())return;const b=form.querySelector("button[type=submit],button");if(b?.disabled)return;if(b)b.disabled=true;status("正在处理…");try{await action(new FormData(form));status("操作完成");}catch(err){status(err.message,true);}finally{if(b)b.disabled=false;}});}
const historyLimit=10;
async function loadHistory(){const data=await api("/api/runs?limit="+historyLimit+"&offset="+historyOffset);runRows=data.runs??[];historyTotal=data.total??runRows.length;drawHistory();}
function drawHistory(){const target=$("#runs");target.replaceChildren();if(!runRows.length){target.append(elt("li","暂无稽核记录"));return;}
runRows.forEach(r=>{const b=button(r.label+" · "+r.period+" · "+runName(r),()=>openRun(r.id),"quiet run");b.setAttribute("aria-current",String(active?.id===r.id));target.append(put(elt("li"),b));});
if(historyTotal>historyLimit){const controls=elt("div",undefined,"actions");const move=async n=>{historyOffset=n;try{await loadHistory();}catch(e){status(e.message,true);}};const p=button("较新记录",()=>move(Math.max(0,historyOffset-historyLimit)),"quiet"),n=button("较早记录",()=>move(historyOffset+historyLimit),"quiet");p.disabled=historyOffset===0;n.disabled=historyOffset+historyLimit>=historyTotal;target.append(put(elt("li"),put(controls,p,n)));}}
async function openRun(id){status("正在读取…");try{active=await api(runUrl(id));filter="all";page=0;drawHistory();drawRun();status();}catch(e){status(e.message,true);}}
function detailBox(name,value){const d=elt("details");return put(d,elt("summary",name),elt("pre",JSON.stringify(value??[],null,2)));}
function noteForm(label,action,needsReason=false){const n=elt("form");const field=elt("label","处置原因（必填）");const box=elt("textarea");box.name="note";box.required=true;box.maxLength=1000;box.rows=2;field.append(box);const submit=elt("button",label);submit.type="submit";if(needsReason){const type=elt("label","例外类别（必选）"),select=elt("select");select.name="reason_code";select.required=true;for(const [value,title] of [["","请选择"],["timing_difference","时间差异"],["documented_adjustment","有凭据的调整"],["other_documented","其他已记录情况"]]){const option=elt("option",title);option.value=value;select.append(option);}n.append(put(type,select));}put(n,field,submit);attach(n,d=>{const note=d.get("note").trim();if(!note)throw Error("请填写原因。");return action(note,d.get("reason_code"));});return n;}
async function reload(){await loadHistory();active=await api(runUrl(active.id));drawHistory();drawRun();}
function drawRun(){const r=active;if(!r)return;const d=$("#detail");d.replaceChildren();
const head=elt("div",undefined,"between");put(d,put(head,elt("h2",r.label),elt("span",runName(r),"badge")),elt("p","账期 "+r.period));
d.append(elt("p",identityChecked(r)?"商户号校验：两份源文件中的商户号一致。":"历史记录：未校验两边商户号；仅供查看，不能继续处理或批准。请重新导入。"));
const grid=elt("dl",undefined,"stats");
for(const [key,value] of Object.entries(r.summary??{})){if(key==="period"||key==="counts"||key==="merchant_identity"||key==="close_policy")continue;const metric=elt("div",undefined,"metric");grid.append(put(metric,elt("dt",labels[key]??key),elt("dd",typeof value==="object"?JSON.stringify(value):typeof value==="boolean"?(value?"是":"否"):String(value))));}
d.append(grid);
if(!currentPolicy(r))d.append(elt("p","旧规则批次，仅供查阅；请重新导入后关账。"));
if(r.seal?.status==="legacy_unbound")d.append(elt("p","历史批准未绑定复核版本，不是已封存凭证。"));
if(r.seal?.status==="sealed")d.append(detailBox("已封存关账快照",r.seal));
if(r.inputs)d.append(detailBox("导入文件信息",r.inputs));
const actions=elt("div",undefined,"actions");
if(r.status==="approved"){for(const fmt of ["json","csv"]){const a=elt("a","导出 "+fmt.toUpperCase(),"button");a.href=runUrl(r.id)+"/export."+fmt;actions.append(a);}}
d.append(actions);
if(role==="reviewer"&&r.status==="open"&&identityChecked(r)&&currentPolicy(r)){d.append(elt("p","请审核差异及处置说明。是否允许批准，由服务端按实际状态判定。"),noteForm("批准本次稽核",async note=>{try{await api(runUrl(r.id)+"/approve",{note,reviewed_revision:r.revision});}catch(err){if(/复核版本/.test(err.message))await reload();throw err;}await reload();}));}
const list=r.issues??[];
const toolbar=elt("div",undefined,"between"), label=elt("label","差异状态");const select=elt("select");select.id="issue-filter";for(const [v,t] of [["all","全部"],["open","待处理"],["waived","已说明放行"]]){const o=elt("option",t);o.value=v;o.selected=v===filter;select.append(o);}
select.onchange=()=>{filter=select.value;page=0;drawRun();$("#issue-filter").focus();};label.append(select);
d.append(put(toolbar,elt("h3","差异队列（"+list.length+"）"),label));
const matching=list.filter(i=>filter==="all"||i.state===filter);const size=15;const last=Math.max(0,Math.ceil(matching.length/size)-1);page=Math.min(last,page);
if(!matching.length)d.append(elt("p","没有符合条件的差异。"));
for(const i of matching.slice(page*size,(page+1)*size)){const panel=elt("article",undefined,"issue");
put(panel,put(elt("div",undefined,"between"),elt("h3",(issueNames[i.code]??i.code??i.kind??"差异")+" · "+(i.order_id??"—")+(i.refund_id?" / "+i.refund_id:"")),elt("span",names[i.state]??i.state,"badge "+(i.state==="open"?"warn":""))),elt("p","微信账单 "+cents(i.left_cents)+" / ERP 台账 "+cents(i.right_cents)),detailBox("来源行号",{"微信支付账单":i.left_lines,"ERP 台账":i.right_lines}));
if(i.note){const categories={timing_difference:"时间差异",documented_adjustment:"有凭据的调整",other_documented:"其他已记录情况"};panel.append(elt("p","处置说明："+i.note+(categories[i.reason_code]?" · "+categories[i.reason_code]:"")));}
if(role==="operator"&&r.status==="open"&&identityChecked(r)&&currentPolicy(r)){const move=i.state==="waived"?"open":"waived";
panel.append(noteForm(move==="open"?"重新打开":"说明后放行",async (note,reason_code)=>{await api(runUrl(r.id)+"/issues/"+encodeURIComponent(i.id),{state:move,note,reason_code});await reload();},move==="waived"));}
d.append(panel);}
if(last){const controls=elt("div",undefined,"actions");const p=button("上一页",()=>{page--;drawRun();},"quiet"),n=button("下一页",()=>{page++;drawRun();},"quiet");p.disabled=page===0;n.disabled=page===last;d.append(put(controls,p,elt("span",(page+1)+" / "+(last+1)),n));}
if(r.audit)d.append(detailBox("操作记录",r.audit));}
attach($("#login"),async form=>{const r=await api("/api/login",{role:form.get("role"),password:form.get("password")});$("#login").reset();show(r.role);await loadHistory();});
attach($("#import"),async form=>{const r=await api("/api/runs",form);active=r;filter="all";page=0;historyOffset=0;await loadHistory();drawRun();});
$("#refresh").onclick=async()=>{try{await loadHistory();status("历史已刷新");}catch(e){status(e.message,true);}};
$("#logout").onclick=async()=>{try{await api("/api/logout",{});show("");status("已退出。");}catch(e){status(e.message,true);}};
(async()=>{try{const r=await api("/api/me");show(r.role);await loadHistory();}catch{show("");}})();
