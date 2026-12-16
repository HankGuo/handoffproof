import test from "node:test";
import assert from "node:assert/strict";
import {parseCsv, contract, readReceipt, sha} from "../engine.mjs";
import {spec} from "../demo.mjs";
test("accepts BOM, CRLF, commas, escaped quotes and embedded newlines",()=>assert.deepEqual(parseCsv('\uFEFFa,b\r\nx,"y,""z""\nend"\r\n'),{headers:["a","b"],rows:[["x",'y,"z"\nend']]}));
test("rejects malformed, duplicate and ragged CSV",()=>{for(const s of ["a,a\n1,2","a,b\nx",'a,b\na,"x','a,b\na,"x"q','a,b\na,x"',"a,b\na,\0"])assert.throws(()=>parseCsv(s))});
test("normalizes specification order and rejects ambiguous rules",()=>{assert.deepEqual(contract(spec),spec);assert.throws(()=>contract({...spec,checks:[...spec.checks,spec.checks[0]]}));assert.throws(()=>contract({...spec,checks:[{type:"sum",id:"bad",column:"a",tolerance:"-0.1",expected:"0"}]}));assert.throws(()=>contract({...spec,checks:[{type:"rows",id:"bad",min:2,max:1}]}))});
test("rejects malformed receipts",()=>assert.throws(()=>readReceipt('{"version":1,"checks":[]}')));
test("SHA-256 agrees with a public known-answer vector",async()=>assert.equal(await sha(new TextEncoder().encode("abc")),"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"));
