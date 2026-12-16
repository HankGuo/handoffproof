import test from "node:test";
import assert from "node:assert/strict";
import {verify,delta,readReceipt,replay,LIMIT} from "../engine.mjs";
import {spec,flawed,corrected} from "../demo.mjs";
const b=x=>new TextEncoder().encode(x);
test("same totals mask two failures; corrected artifact resolves both",async()=>{
const bad=await verify(b(flawed),spec),good=await verify(b(corrected),spec);
assert.equal(bad.result,"fail");assert.equal(good.result,"pass");assert.notEqual(bad.fileSha256,good.fileSha256);assert.equal(bad.specSha256,good.specSha256);
assert.equal(bad.checks[4].observed.total,good.checks[4].observed.total);
assert.deepEqual(delta(bad,good).map(x=>x.state),["unchanged","unchanged","resolved","resolved","unchanged"]);
assert.deepEqual(readReceipt(JSON.stringify(bad)),bad);assert.deepEqual(await verify(b(corrected),spec),good);
});
test("invalid UTF-8 and oversize files are rejected",async()=>{await assert.rejects(verify(new Uint8Array([255]),spec));await assert.rejects(verify(new Uint8Array(LIMIT+1),spec),/5 MiB/)});
test("numeric sum uses fixed precision, rejects invalid amounts",async()=>{const rules={version:1,name:"check",checks:[{id:"s",type:"sum",column:"v",expected:"0.3",tolerance:"0"}]};assert.equal((await verify(b("v\n0.1\n0.2"),rules)).result,"pass");assert.equal((await verify(b("v\n0.3\nnot-number"),rules)).result,"fail")});
test("missing column fails dependent checks without reading raw values into output",async()=>{const r=await verify(b("other\nSECRET"),spec);assert.equal(r.checks[2].observed.missingColumn,true);assert.ok(!JSON.stringify(r).includes("SECRET"))});

test("replay detects same bytes with altered observations and distinct inputs",async()=>{const a=await verify(b(corrected),spec),bad=await verify(b(flawed),spec);assert.equal(replay(a,a).outcome,"reproduced");assert.equal(replay(a,bad).outcome,"different-inputs");const altered=structuredClone(a);altered.checks[0].observed.missing=["made-up"];assert.equal(replay(altered,a).outcome,"mismatch")});
