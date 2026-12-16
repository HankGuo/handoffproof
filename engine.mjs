export const LIMIT = 5 * 1024 * 1024;
export function parseCsv(src) {
  const s = src.replace(/^\uFEFF/, ""); if(s.includes("\0"))throw Error("NUL character in CSV"); let rows=[], row=[], cell="", state=0;
  const field=()=>{row.push(cell);cell="";state=0};
  const line=()=>{field(); rows.push(row);row=[]; if(rows.length>100001)throw Error("CSV exceeds 100,000 rows")};
  for(let i=0;i<s.length;i++){
    const c=s[i];
    if(state===1){if(c==='"'){if(s[i+1]==='"'){cell+='"';i++}else state=2}else cell+=c;continue}
    if(c===","){field();continue}
    if(c==="\n"||c==="\r"){if(c==="\r"&&s[i+1]==="\n")i++;line();continue}
    if(state===2)throw Error("Unexpected text after a quoted field");
    if(c==='"'){if(cell)throw Error("Unexpected quote");state=1;continue}
    if(c==="\0")throw Error("NUL character in CSV");cell+=c;
  }
  if(state===1)throw Error("Unclosed quoted field");
  if(cell||row.length||state===2)line();
  const headers=rows.shift()?.map(x=>x.trim())??[];
  if(!headers.length||headers.some(x=>!x)||new Set(headers).size!==headers.length)throw Error("CSV needs unique nonempty column names");
  if(rows.some(r=>r.length!==headers.length))throw Error("CSV row width does not match header");
  return {headers,rows};
}
const kinds=["columns","rows","unique","nonempty","sum"];
export function contract(spec){
  if(!spec||spec.version!==1||typeof spec.name!=="string"||!spec.name.trim()||!Array.isArray(spec.checks)||!spec.checks.length||spec.checks.length>40)throw Error("Invalid version 1 specification");
  const seen=new Set();
  const checks=spec.checks.map(x=>{
    if(!x||typeof x.id!=="string"||!x.id.trim()||seen.has(x.id)||!kinds.includes(x.type))throw Error("Each check needs a distinct ID and supported type");
    seen.add(x.id);const a={id:x.id,type:x.type};
    if(x.type==="columns"){if(!Array.isArray(x.columns)||!x.columns.length||x.columns.some(c=>typeof c!=="string"||!c.trim()))throw Error("Provide column names");return {...a,columns:[...new Set(x.columns)]}}
    if(x.type==="rows"){if(!Number.isSafeInteger(x.min)||!Number.isSafeInteger(x.max)||x.min<0||x.max<x.min)throw Error("Invalid row bounds");return {...a,min:x.min,max:x.max}}
    if(typeof x.column!=="string"||!x.column.trim())throw Error("Provide a column");a.column=x.column;
    if(x.type==="sum"){const expected=String(x.expected),tolerance=String(x.tolerance);if(decimal(expected)===null||decimal(tolerance)===null||decimal(tolerance)<0n)throw Error("Invalid sum or tolerance");return {...a,expected,tolerance}}
    return a;
  });
  return {version:1,name:spec.name,checks};
}
function decimal(x){
  if(!/^-?\d{1,16}(?:\.\d{1,4})?$/.test(x))return null;
  const [n,f=""]=x.replace(/^-/,"").split(".");
  return (BigInt(n)*10000n+BigInt(f.padEnd(4,"0")))*(x.startsWith("-")?-1n:1n)
}
function format(n){const a=n<0n?-n:n;return (n<0n?"-":"")+(a/10000n)+"."+String(a%10000n).padStart(4,"0")}
const abs=n=>n<0n?-n:n;
export async function sha(bytes){const b=await globalThis.crypto.subtle.digest("SHA-256",bytes);return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("")}
export async function verify(bytes,spec){
  if(bytes.byteLength>LIMIT)throw Error("CSV exceeds 5 MiB");
  const s=contract(spec),{headers,rows}=parseCsv(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
  const checks=s.checks.map(rule=>{
    let pass, observed; const idx=headers.indexOf(rule.column);
    if(rule.type==="columns"){const missing=rule.columns.filter(c=>!headers.includes(c));pass=!missing.length;observed={missing}}
    else if(rule.type==="rows"){pass=rows.length>=rule.min&&rows.length<=rule.max;observed={count:rows.length}}
    else if(idx<0){pass=false;observed={missingColumn:true}}
    else if(rule.type==="unique"){let found=new Set(),duplicates=0,blank=0;for(const r of rows){const v=r[idx].trim();if(!v)blank++;else if(found.has(v))duplicates++;else found.add(v)}pass=!duplicates&&!blank;observed={duplicates,blank}}
    else if(rule.type==="nonempty"){const blank=rows.filter(r=>!r[idx].trim()).length;pass=!blank;observed={blank}}
    else {let total=0n,invalid=0;for(const r of rows){const v=decimal(r[idx].trim());if(v===null)invalid++;else total+=v}const distance=abs(total-decimal(rule.expected));pass=!invalid&&distance<=decimal(rule.tolerance);observed={total:format(total),distance:format(distance),invalid}}
    return {id:rule.id,type:rule.type,pass,observed};
  });
  return {version:1,fileSha256:await sha(bytes),specSha256:await sha(new TextEncoder().encode(JSON.stringify(s))),rows:rows.length,result:checks.every(x=>x.pass)?"pass":"fail",checks};
}
export const delta=(prior,next)=>{
  const m=new Map(prior.checks.map(x=>[x.id,x.pass]));
  return next.checks.map(x=>({id:x.id,state:!m.has(x.id)?"new":m.get(x.id)===x.pass?"unchanged":x.pass?"resolved":"regressed"}));
};
const hashPattern=/^[0-9a-f]{64}$/;
export function readReceipt(raw){
  const v=JSON.parse(raw);
  if(!v||v.version!==1||!Number.isSafeInteger(v.rows)||v.rows<0||v.rows>100000||
    !Array.isArray(v.checks)||!v.checks.length||v.checks.length>40||!hashPattern.test(v.fileSha256)||!hashPattern.test(v.specSha256)||
    !v.checks.every(x=>x&&typeof x.id==="string"&&x.id.trim()&&kinds.includes(x.type)&&typeof x.pass==="boolean"&&x.observed&&typeof x.observed==="object"&&!Array.isArray(x.observed))||
    new Set(v.checks.map(x=>x.id)).size!==v.checks.length||
    v.result!==(v.checks.every(x=>x.pass)?"pass":"fail"))throw Error("Invalid receipt");
  return v;
}
function canonical(x){
  if(Array.isArray(x))return "["+x.map(canonical).join(",")+"]";
  if(x!==null&&typeof x==="object")return "{"+Object.keys(x).sort().map(k=>JSON.stringify(k)+":"+canonical(x[k])).join(",")+"}";
  return JSON.stringify(x);
}
export function replay(previous,current){
  const sameFile=previous.fileSha256===current.fileSha256;
  const sameSpec=previous.specSha256===current.specSha256;
  if(!sameFile||!sameSpec)return {sameFile,sameSpec,outcome:"different-inputs"};
  const same=previous.rows===current.rows&&previous.result===current.result&&canonical(previous.checks)===canonical(current.checks);
  return {sameFile,sameSpec,outcome:same?"reproduced":"mismatch"};
}
