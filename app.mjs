import {verify,contract,readReceipt,delta,replay,sha,LIMIT} from "./engine.mjs";
import {parseContractText,formatYaml} from "./contract-yaml.mjs";
import {toInTotoStatement,renderPrintableHtml,describeCheck} from "./receipt-format.mjs";
import {spec,flawed,corrected} from "./demo.mjs";
const $=id=>document.getElementById(id);
const dict={
  local:"● 本机运行",
  importSpec:"载入验收单规则",
  kicker:"交付验收 / 01",
  hero:"别只交付承诺。\n交付证据。",
  lead:"按事先约好的规则核对 CSV，然后交出一份可复算的验收单。",
  aside:"约定规则。\n检查交付物。\n交接验收证据。",
  bad:"加载问题样例",
  good:"加载修复版",
  demo:"两份样例的总额都是 $300，只有一份能通过。",
  rules:"01 / 约定规则",
  specFile:"载入规则文件（handoff.yaml / .json）",
  spec:"规则文件（JSON 或 YAML）",
  toggleFormat:"切换 JSON / YAML",
  saveSpec:"下载 JSON 规则",
  saveYaml:"下载 YAML 规则",
  input:"02 / 待验收文件",
  file:"UTF-8 CSV 文件 · 最大 5 MiB",
  prior:"上一版验收单（可选）",
  run:"开始验收",
  use:"用上一次结果做基准",
  receipt:"03 / 验收证据",
  empty:"验收后在这里查看各项检查和文件指纹。",
  reviewer:"审核人标记（可选）",
  decision:"人工审核决定",
  export:"下载 JSON 验收单",
  exportInToto:"下载 in-toto v1",
  exportHtml:"导出可打印验收单",
  printReceipt:"打印",
  disclaimer:"审核人标记不是数字签名。验收单不包含 CSV 原始行。"
};
const english=new Map([...document.querySelectorAll("[data-i]")].map(e=>[e,e.innerText]));
let zh=false,bytes,currentFileName="deliverable.csv",latest,baseline,verifiedSpec,generation=0,fileRead=0;
const tr=(a,b)=>zh?b:a;
$("spec").value=JSON.stringify(spec,null,2);
function setExportDisabled(disabled){
  $("export").disabled=disabled;
  $("exportInToto").disabled=disabled;
  $("exportHtml").disabled=disabled;
  $("printReceipt").disabled=disabled;
}
function invalidate(){
  generation++;latest=null;verifiedSpec=null;
  setExportDisabled(true);$("use").disabled=true;
  $("badge").textContent="—";$("badge").className="";
  $("checks").replaceChildren();
  $("summary").textContent=tr("Run a verification to see the checks and file fingerprint here.",dict.empty);
  $("digest").textContent="";$("error").textContent="";
}
function changeLabel(state){
  return zh ? {new:"新增",unchanged:"不变",resolved:"已修复",regressed:"退步"}[state] : state;
}
function show(){
  if(!latest)return;
  const d=baseline&&baseline.specSha256===latest.specSha256?new Map(delta(baseline,latest).map(x=>[x.id,x.state])):new Map();
  $("badge").textContent=latest.result==="pass"?tr("PASSED","通过"):tr("NEEDS REVIEW","未通过");$("badge").className=latest.result;
  $("summary").textContent=tr(latest.rows+" rows · "+latest.checks.filter(x=>x.pass).length+"/"+latest.checks.length+" checks passed",latest.rows+" 行 · "+latest.checks.filter(x=>x.pass).length+"/"+latest.checks.length+" 项通过");
  $("checks").replaceChildren(...latest.checks.map(x=>{const li=document.createElement("li");li.textContent=(x.pass?"✓ ":"✕ ")+x.id+" · "+describeCheck(x,zh?"zh":"en")+(d.has(x.id)?" · "+changeLabel(d.get(x.id)):"");return li}));
  $("digest").textContent="SHA-256 "+latest.fileSha256;
  const r=baseline?replay(baseline,latest):null;
  $("compareInfo").textContent=r ? (r.sameSpec?tr("Same specification · comparison active","相同规则 · 正在对比"):tr("Different specification · comparison not comparable","规则不同 · 不做对比"))+" · "+(r.sameFile?tr("Same file bytes","文件字节相同"):tr("Different file bytes","文件字节不同"))+" · "+({reproduced:tr("Receipt reproduced (checks match)","验收单已复算（检查结果一致）"),mismatch:tr("Receipt mismatch (checks differ)","验收单不一致（检查结果不同）"),"different-inputs":tr("Not a replay of identical inputs","并非相同输入的复算")})[r.outcome] : "—";
}
$("lang").onclick=()=>{zh=!zh;document.documentElement.lang=zh?"zh-CN":"en";$("lang").textContent=zh?"English":"中文";for(const [e,v] of english){if(e.id==="summary"&&latest)continue;e.innerText=zh?dict[e.dataset.i]:v}show()};
function select(b,name){fileRead++;bytes=b;currentFileName=name||"deliverable.csv";$("filename").textContent=name;invalidate()}
$("bad").onclick=()=>{select(new TextEncoder().encode(flawed),"refunds-flawed.csv");$("spec").value=JSON.stringify(spec,null,2)};
$("good").onclick=()=>select(new TextEncoder().encode(corrected),"refunds-corrected.csv");
$("spec").oninput=invalidate;
$("specFile").onchange=async ev=>{
  const f=ev.target.files[0];if(!f)return;
  try{
    if(f.size>262144)throw Error("Contract exceeds 256 KiB");
    const raw=await f.text();
    contract(parseContractText(raw));
    $("spec").value=raw;
    invalidate();
  }catch(e){$("error").textContent=e.message}
};
$("toggleFormat").onclick=()=>{
  try{
    const raw=$("spec").value.trim();
    const parsed=contract(parseContractText(raw));
    $("spec").value=raw.startsWith("{")?formatYaml(parsed)+"\n":JSON.stringify(parsed,null,2);
    invalidate();
  }catch(e){$("error").textContent=e.message}
};
$("file").onchange=async ev=>{const f=ev.target.files[0];if(!f)return;if(f.size>LIMIT){select(null,f.name);$("error").textContent="CSV exceeds 5 MiB";return}const pending=++fileRead;bytes=null;invalidate();try{const b=await f.arrayBuffer();if(fileRead===pending)select(b,f.name)}catch(e){if(fileRead===pending)$("error").textContent=e.message}};
let priorRead=0, importedSpec;
$("prior").onchange=async ev=>{
  const f=ev.target.files[0];if(!f)return;
  const gen=++priorRead;importedSpec=null;$("importSpec").disabled=true;
  try{
    if(f.size>262144)throw Error("Receipt exceeds 256 KiB");
    const loaded=readReceipt(await f.text());
    let candidate;
    if(loaded.specification){
      try{
        const normalized=contract(loaded.specification);
        if(await sha(new TextEncoder().encode(JSON.stringify(normalized)))===loaded.specSha256)candidate=normalized;
      }catch{}
    }
    if(gen!==priorRead)return;
    baseline=loaded;importedSpec=candidate;$("importSpec").disabled=!candidate;
    $("compareInfo").textContent=tr("Baseline loaded","已加载对比基准");$("error").textContent="";show();
  }catch(e){
    if(gen!==priorRead)return;baseline=null;show();$("compareInfo").textContent="—";$("error").textContent=e.message;
  }
};
$("importSpec").onclick=()=>{if(importedSpec){$("spec").value=JSON.stringify(importedSpec,null,2);invalidate();$("compareInfo").textContent=tr("Receipt rules loaded. Verify to replay.","已载入验收单规则，点击验收即可复算。")}};
$("run").onclick=async()=>{invalidate();const run=generation;try{if(!bytes)throw Error(tr("Choose a CSV or load a demo.","先选择 CSV 文件或样例。"));const snapshot=contract(parseContractText($("spec").value)),result=await verify(bytes,snapshot);if(run!==generation)return;latest=result;verifiedSpec=snapshot;$("decision").value="unreviewed";setExportDisabled(false);$("use").disabled=false;show()}catch(e){if(run===generation)$("error").textContent=e.message}};
$("use").onclick=()=>{if(latest){baseline=latest;show()}};
function downloadBlob(name,text,mime){const a=document.createElement("a");const url=URL.createObjectURL(new Blob([text],{type:mime}));a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}
function download(name,x){downloadBlob(name,JSON.stringify(x,null,2)+"\n","application/json")}
$("saveSpec").onclick=()=>{try{download("handoff-spec.json",contract(parseContractText($("spec").value)))}catch(e){$("error").textContent=e.message}};
$("saveYaml").onclick=()=>{try{downloadBlob("handoff.yaml",formatYaml(contract(parseContractText($("spec").value)))+"\n","text/yaml;charset=utf-8")}catch(e){$("error").textContent=e.message}};
function buildReceiptWithReview(){
  if(!latest)return null;
  const decision=$("decision").value;
  if(decision==="accepted"&&latest.result!=="pass"){$("error").textContent=tr("Acceptance requires all checks to pass.","必须通过全部检查才能标记接受。");return null}
  $("error").textContent="";
  return {...latest,specification:verifiedSpec,review:{label:$("reviewer").value.trim(),decision}};
}
$("export").onclick=()=>{const payload=buildReceiptWithReview();if(payload)download("handoff-receipt.json",payload)};
$("exportInToto").onclick=()=>{const payload=buildReceiptWithReview();if(payload)download("handoff-in-toto.json",toInTotoStatement(payload,{subjectName:currentFileName}))};
$("exportHtml").onclick=()=>{
  const payload=buildReceiptWithReview();
  if(!payload)return;
  const compareText=$("compareInfo").textContent;
  const html=renderPrintableHtml(payload,{subjectName:currentFileName,lang:zh?"zh":"en",compareText:compareText&&compareText!=="—"?compareText:""});
  downloadBlob("handoff-report.html",html,"text/html;charset=utf-8");
};
$("printReceipt").onclick=()=>{if(latest)window.print()};
