export const LIMIT = 5 * 1024 * 1024;
export const IN_TOTO_STATEMENT_TYPE = "https://in-toto.io/Statement/v1";
export const HANDOFFPROOF_PREDICATE_TYPE = "https://handoffproof.dev/attestation/v1";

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
  for(const r of rows){
    if(r.length===headers.length)continue;
    if(r.length===1&&r[0]==="")throw Error("CSV contains an empty row; remove blank lines");
    throw Error("CSV row width does not match header");
  }
  return {headers,rows};
}

const kinds=["columns","rows","unique","nonempty","sum","range","cross_column"];
const crossOps=["==","<=",">="];

function normalizeTerm(raw){
  if(typeof raw!=="string")throw Error("Cross-column term must be a string");
  const s=raw.trim();
  if(!s)throw Error("Cross-column term cannot be empty");
  if(s[0]==="+"||s[0]==="-"){
    const col=s.slice(1).trim();
    if(!col)throw Error("Cross-column term is missing column name");
    return s[0]==="-"?"-"+col:col;
  }
  return s;
}

function splitTerm(term){
  return term.startsWith("-")?{sign:-1n,column:term.slice(1)}:{sign:1n,column:term};
}

export function parseCrossColumnExpr(expr){
  if(typeof expr!=="string"||!expr.trim())throw Error("Cross-column expression must be a nonempty string");
  const matches=[];
  let quote=null;
  for(let i=0;i<expr.length;i++){
    const c=expr[i];
    if(quote){
      if(c===quote)quote=null;
      continue;
    }
    if(c==='"'||c==="`"){quote=c;continue}
    const two=expr.slice(i,i+2);
    if(two==="=="||two==="<="||two===">="){
      if(expr[i+2]==="=")throw Error("Unsupported operator in cross_column expression");
      matches.push({op:two,start:i,end:i+2});
      i++;
      continue;
    }
    if(c==="="||c==="<"||c===">"||c==="!")throw Error("Unsupported operator in cross_column expression");
  }
  if(quote)throw Error("Unclosed quote in cross_column expression");
  if(matches.length!==1)throw Error("Cross-column expression requires exactly one comparison operator (==, <=, >=)");
  const {op,start,end}=matches[0];
  const parseSide=side=>{
    const s=side.trim();
    if(!s)throw Error("Cross-column expression side cannot be empty");
    const terms=[];
    let i=0;
    while(i<s.length){
      while(i<s.length&&/\s/.test(s[i]))i++;
      let sign="+";
      if(terms.length===0){
        if(s[i]==="+"||s[i]==="-"){sign=s[i];i++}
      }else{
        if(s[i]!=="+"&&s[i]!=="-")throw Error("Expected '+' or '-' between terms in cross_column expression");
        sign=s[i];i++;
      }
      while(i<s.length&&/\s/.test(s[i]))i++;
      if(i>=s.length)throw Error("Missing column name in cross_column expression");
      let col="";
      if(s[i]==='"'||s[i]==="`"){
        const q=s[i++];
        const startCol=i;
        while(i<s.length&&s[i]!==q)i++;
        if(i>=s.length)throw Error("Unclosed quoted column name in cross_column expression");
        col=s.slice(startCol,i).trim();
        i++;
      }else{
        const startCol=i;
        while(i<s.length&&!/[\s+\-=<>!*/()[\]{}|&^%~,;:"'`]/.test(s[i]))i++;
        col=s.slice(startCol,i);
      }
      if(!col)throw Error("Invalid or missing column name in cross_column expression");
      terms.push(sign==="-"?"-"+col:col);
      while(i<s.length&&/\s/.test(s[i]))i++;
    }
    if(!terms.length)throw Error("Cross-column expression side cannot be empty");
    return terms;
  };
  return {left:parseSide(expr.slice(0,start)),op,right:parseSide(expr.slice(end))};
}

export function contract(spec){
  if(!spec||spec.version!==1||typeof spec.name!=="string"||!spec.name.trim()||!Array.isArray(spec.checks)||!spec.checks.length||spec.checks.length>40)throw Error("Invalid version 1 specification");
  const seen=new Set();
  const checks=spec.checks.map(x=>{
    if(!x||typeof x.id!=="string"||!x.id.trim()||seen.has(x.id)||!kinds.includes(x.type))throw Error("Each check needs a distinct ID and supported type");
    seen.add(x.id);const a={id:x.id,type:x.type};
    if(x.type==="columns"){if(!Array.isArray(x.columns)||!x.columns.length||x.columns.some(c=>typeof c!=="string"||!c.trim()))throw Error("Provide column names");return {...a,columns:[...new Set(x.columns)]}}
    if(x.type==="rows"){if(!Number.isSafeInteger(x.min)||!Number.isSafeInteger(x.max)||x.min<0||x.max<x.min)throw Error("Invalid row bounds");return {...a,min:x.min,max:x.max}}
    if(x.type==="cross_column"){
      let left,right,op;
      if(x.expr!==undefined){
        if(x.left!==undefined||x.right!==undefined||x.op!==undefined)throw Error("Specify either expr or left/right/op for cross_column");
        ({left,op,right}=parseCrossColumnExpr(x.expr));
      }else{
        if(!Array.isArray(x.left)||!x.left.length||!Array.isArray(x.right)||!x.right.length||!crossOps.includes(x.op))throw Error("Invalid cross_column specification");
        left=x.left.map(normalizeTerm);
        right=x.right.map(normalizeTerm);
        op=x.op;
      }
      const tolerance=x.tolerance===undefined||x.tolerance===null?"0.00":String(x.tolerance);
      const parsedTolerance=parseAmount(tolerance);
      if(!parsedTolerance.ok||parsedTolerance.value<0n)throw Error(parsedTolerance.ok?"Invalid cross_column tolerance":`Invalid cross_column tolerance: ${parsedTolerance.reason}`);
      return {...a,left,op,right,tolerance};
    }
    if(typeof x.column!=="string"||!x.column.trim())throw Error("Provide a column");a.column=x.column;
    if(x.type==="sum"){
      const expected=String(x.expected),tolerance=String(x.tolerance);
      const parsedExpected=parseAmount(expected),parsedTolerance=parseAmount(tolerance);
      if(!parsedExpected.ok)throw Error(`Invalid sum expected amount: ${parsedExpected.reason}`);
      if(!parsedTolerance.ok||parsedTolerance.value<0n)throw Error(parsedTolerance.ok?"Invalid sum tolerance":`Invalid sum tolerance: ${parsedTolerance.reason}`);
      return {...a,expected,tolerance};
    }
    if(x.type==="range"){
      const hasMin=x.min!==undefined&&x.min!==null&&x.min!=="";
      const hasMax=x.max!==undefined&&x.max!==null&&x.max!=="";
      if(!hasMin&&!hasMax)throw Error("Range check requires min and/or max");
      const out={...a};
      if(hasMin){const min=String(x.min);const parsed=parseAmount(min);if(!parsed.ok)throw Error(`Invalid range min: ${parsed.reason}`);out.min=min}
      if(hasMax){const max=String(x.max);const parsed=parseAmount(max);if(!parsed.ok)throw Error(`Invalid range max: ${parsed.reason}`);out.max=max}
      if(hasMin&&hasMax&&decimal(out.min)>decimal(out.max))throw Error("Invalid range bounds");
      return out;
    }
    return a;
  });
  return {version:1,name:spec.name,checks};
}

const AMOUNT_PATTERN=/^-?\d{1,16}(?:\.\d{1,4})?$/;
const CURRENCY_MARK=/[$€£¥￥₹₩]|^(?:USD|EUR|CNY|RMB|GBP|JPY)\b|\b(?:USD|EUR|CNY|RMB|GBP|JPY)$/i;

export function parseAmount(raw){
  if(typeof raw!=="string"&&typeof raw!=="number"&&typeof raw!=="bigint"){
    return {ok:false,value:null,reason:"Amount must be a plain decimal such as 300.00"};
  }
  const x=String(raw).trim();
  if(!x)return {ok:false,value:null,reason:"Amount is empty; use a plain decimal such as 300.00"};
  if(CURRENCY_MARK.test(x)||/[$€£¥￥₹₩]/.test(x)){
    return {ok:false,value:null,reason:"Amount must not include a currency symbol or code; use a plain decimal such as 300.00"};
  }
  if(x.includes(",")){
    return {ok:false,value:null,reason:"Amount must not include thousand-separator commas; write 1234.00 instead of 1,234.00"};
  }
  if(/[eE]/.test(x)){
    return {ok:false,value:null,reason:"Amount must not use scientific notation; write 100.00 instead of 1e2"};
  }
  if(!AMOUNT_PATTERN.test(x)){
    return {ok:false,value:null,reason:"Amount must be a plain decimal with an optional minus sign, up to 16 integer digits and 4 fractional digits"};
  }
  const negative=x.startsWith("-");
  const [n,f=""]=x.replace(/^-/,"").split(".");
  const value=(BigInt(n)*10000n+BigInt(f.padEnd(4,"0")))*(negative?-1n:1n);
  return {ok:true,value,reason:null};
}

function decimal(x){
  const parsed=parseAmount(typeof x==="string"?x:String(x));
  return parsed.ok?parsed.value:null;
}
function format(n){const a=n<0n?-n:n;return (n<0n?"-":"")+(a/10000n)+"."+String(a%10000n).padStart(4,"0")}
const abs=n=>n<0n?-n:n;

export async function sha(bytes){const b=await globalThis.crypto.subtle.digest("SHA-256",bytes);return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("")}

export async function verify(bytes,spec){
  if(bytes.byteLength>LIMIT)throw Error("CSV exceeds 5 MiB");
  const s=contract(spec),{headers,rows}=parseCsv(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
  const checks=s.checks.map(rule=>{
    let pass, observed;
    if(rule.type==="columns"){const missing=rule.columns.filter(c=>!headers.includes(c));pass=!missing.length;observed={missing}}
    else if(rule.type==="rows"){pass=rows.length>=rule.min&&rows.length<=rule.max;observed={count:rows.length}}
    else if(rule.type==="cross_column"){
      const leftTerms=rule.left.map(splitTerm),rightTerms=rule.right.map(splitTerm);
      const missingColumns=[...new Set([...leftTerms,...rightTerms].map(t=>t.column).filter(c=>!headers.includes(c)))];
      if(missingColumns.length){
        pass=false;observed={missingColumn:true,missingColumns};
      }else{
        const lIdx=leftTerms.map(t=>({sign:t.sign,idx:headers.indexOf(t.column)}));
        const rIdx=rightTerms.map(t=>({sign:t.sign,idx:headers.indexOf(t.column)}));
        const tol=decimal(rule.tolerance);
        let mismatches=0,invalid=0,maxDelta=0n;
        for(const r of rows){
          let lhs=0n,rhs=0n,bad=false;
          for(const t of lIdx){const v=decimal(r[t.idx].trim());if(v===null){bad=true;break}lhs+=t.sign*v}
          if(!bad)for(const t of rIdx){const v=decimal(r[t.idx].trim());if(v===null){bad=true;break}rhs+=t.sign*v}
          if(bad){invalid++;continue}
          if(rule.op==="=="){const d=abs(lhs-rhs);if(d>maxDelta)maxDelta=d;if(d>tol)mismatches++}
          else if(rule.op==="<="){const excess=lhs>rhs?lhs-rhs:0n;if(excess>maxDelta)maxDelta=excess;if(lhs-rhs>tol)mismatches++}
          else {const excess=rhs>lhs?rhs-lhs:0n;if(excess>maxDelta)maxDelta=excess;if(rhs-lhs>tol)mismatches++}
        }
        pass=!invalid&&!mismatches;
        observed={mismatches,invalid,maxDifference:format(maxDelta)};
      }
    }else{
      const idx=headers.indexOf(rule.column);
      if(idx<0){pass=false;observed={missingColumn:true}}
      else if(rule.type==="unique"){let found=new Set(),duplicates=0,blank=0;for(const r of rows){const v=r[idx].trim();if(!v)blank++;else if(found.has(v))duplicates++;else found.add(v)}pass=!duplicates&&!blank;observed={duplicates,blank}}
      else if(rule.type==="nonempty"){const blank=rows.filter(r=>!r[idx].trim()).length;pass=!blank;observed={blank}}
      else if(rule.type==="range"){
        const minVal=rule.min!==undefined?decimal(rule.min):null;
        const maxVal=rule.max!==undefined?decimal(rule.max):null;
        let belowMin=0,aboveMax=0,invalid=0;
        for(const r of rows){
          const v=decimal(r[idx].trim());
          if(v===null)invalid++;
          else{
            if(minVal!==null&&v<minVal)belowMin++;
            if(maxVal!==null&&v>maxVal)aboveMax++;
          }
        }
        const outOfRange=belowMin+aboveMax;
        pass=!invalid&&!outOfRange;
        observed={outOfRange,belowMin,aboveMax,invalid};
      }
      else {let total=0n,invalid=0;for(const r of rows){const v=decimal(r[idx].trim());if(v===null)invalid++;else total+=v}const distance=abs(total-decimal(rule.expected));pass=!invalid&&distance<=decimal(rule.tolerance);observed={total:format(total),distance:format(distance),invalid}}
    }
    return {id:rule.id,type:rule.type,pass,observed};
  });
  return {version:1,fileSha256:await sha(bytes),specSha256:await sha(new TextEncoder().encode(JSON.stringify(s))),rows:rows.length,result:checks.every(x=>x.pass)?"pass":"fail",checks};
}

export const delta=(prior,next)=>{
  const m=new Map(prior.checks.map(x=>[x.id,x.pass]));
  return next.checks.map(x=>({id:x.id,state:!m.has(x.id)?"new":m.get(x.id)===x.pass?"unchanged":x.pass?"resolved":"regressed"}));
};

const hashPattern=/^[0-9a-f]{64}$/;
function validateReceiptObject(v){
  if(!v||v.version!==1||!Number.isSafeInteger(v.rows)||v.rows<0||v.rows>100000||
    !Array.isArray(v.checks)||!v.checks.length||v.checks.length>40||!hashPattern.test(v.fileSha256)||!hashPattern.test(v.specSha256)||
    !v.checks.every(x=>x&&typeof x.id==="string"&&x.id.trim()&&kinds.includes(x.type)&&typeof x.pass==="boolean"&&x.observed&&typeof x.observed==="object"&&!Array.isArray(x.observed))||
    new Set(v.checks.map(x=>x.id)).size!==v.checks.length||
    v.result!==(v.checks.every(x=>x.pass)?"pass":"fail"))throw Error("Invalid receipt");
  return v;
}
export function readReceipt(raw){
  return validateReceiptObject(JSON.parse(raw));
}

export function toInTotoStatement(receipt, options = {}){
  const v=typeof receipt==="string"?readReceipt(receipt):validateReceiptObject(receipt);
  const subjectName=typeof options.subjectName==="string"&&options.subjectName.trim()
    ?options.subjectName.trim()
    :(typeof v.subjectName==="string"&&v.subjectName.trim()?v.subjectName.trim():"deliverable.csv");
  const verifiedAt=typeof options.timestamp==="string"&&options.timestamp.trim()
    ?options.timestamp.trim()
    :(typeof v.verifiedAt==="string"&&v.verifiedAt.trim()?v.verifiedAt.trim():new Date().toISOString());
  const passedChecks=v.checks.filter(x=>x.pass).length;
  const failedChecks=v.checks.length-passedChecks;
  const specObj=options.specification??v.specification;
  const contractMeta={sha256:v.specSha256};
  if(specObj&&typeof specObj==="object"){
    if(typeof specObj.name==="string"&&specObj.name.trim())contractMeta.name=specObj.name;
    contractMeta.specification=structuredClone(specObj);
  }
  const predicate={
    version:v.version,
    result:v.result,
    verifiedAt,
    contract:contractMeta,
    summary:{
      rows:v.rows,
      totalChecks:v.checks.length,
      passedChecks,
      failedChecks
    },
    checks:v.checks.map(x=>({
      id:x.id,
      type:x.type,
      pass:x.pass,
      observed:structuredClone(x.observed)
    }))
  };
  const review=options.review??v.review;
  if(review&&typeof review==="object"){
    predicate.review={
      label:typeof review.label==="string"?review.label:"",
      decision:typeof review.decision==="string"?review.decision:"unreviewed"
    };
  }
  return {
    _type:IN_TOTO_STATEMENT_TYPE,
    subject:[
      {
        name:subjectName,
        digest:{sha256:v.fileSha256}
      }
    ],
    predicateType:HANDOFFPROOF_PREDICATE_TYPE,
    predicate
  };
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
