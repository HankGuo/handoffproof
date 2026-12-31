import test from "node:test";
import assert from "node:assert/strict";
import {
  parseCsv,
  parseAmount,
  contract,
  verify,
  readReceipt,
  sha,
  parseCrossColumnExpr,
  toInTotoStatement,
  IN_TOTO_STATEMENT_TYPE,
  HANDOFFPROOF_PREDICATE_TYPE
} from "../engine.mjs";
import { parseYaml, formatYaml, parseContractText } from "../contract-yaml.mjs";
import { renderPrintableHtml } from "../receipt-format.mjs";
import { spec } from "../demo.mjs";

test("accepts BOM, CRLF, commas, escaped quotes and embedded newlines",()=>assert.deepEqual(parseCsv('\uFEFFa,b\r\nx,"y,""z""\nend"\r\n'),{headers:["a","b"],rows:[["x",'y,"z"\nend']]}));
test("accepts LF-only CSV and ignores a trailing newline",()=>assert.deepEqual(parseCsv("a,b\nx,y\n"),{headers:["a","b"],rows:[["x","y"]]}));
test("rejects malformed, duplicate, ragged and empty-row CSV",()=>{
  for(const s of ["a,a\n1,2","a,b\nx",'a,b\na,"x','a,b\na,"x"q','a,b\na,x"',"a,b\na,\0"])assert.throws(()=>parseCsv(s));
  assert.throws(()=>parseCsv("a,b\n1,2\n\n3,4"),/empty row/);
  assert.throws(()=>parseCsv("a,b\r\n1,2\r\n\r\n3,4"),/empty row/);
});
test("parseAmount accepts plain decimals and rejects currency, commas, scientific notation and excess scale",()=>{
  assert.equal(parseAmount("300.00").ok,true);
  assert.equal(parseAmount("  -0.1  ").value,-1000n);
  assert.equal(parseAmount("0.1").value+parseAmount("0.2").value,parseAmount("0.3").value);
  assert.equal(parseAmount("9007199254740993.1234").ok,true);
  for(const bad of ["$300.00","€10.00","USD 10.00","10.00 CNY","1,234.00","1e2","1E-2","1.23456","+1.00","", "abc"]){
    const parsed=parseAmount(bad);
    assert.equal(parsed.ok,false,`expected rejection for ${JSON.stringify(bad)}`);
    assert.equal(typeof parsed.reason,"string");
    assert.ok(parsed.reason.length>10);
  }
  assert.match(parseAmount("$300.00").reason,/currency/);
  assert.match(parseAmount("1,234.00").reason,/thousand-separator/);
  assert.match(parseAmount("1e2").reason,/scientific notation/);
});
test("contract amount fields keep strict decimals and explain rejected money formats",()=>{
  assert.throws(()=>contract({version:1,name:"m",checks:[{id:"s",type:"sum",column:"v",expected:"$300.00",tolerance:"0.00"}]}),/currency/);
  assert.throws(()=>contract({version:1,name:"m",checks:[{id:"s",type:"sum",column:"v",expected:"1,234.00",tolerance:"0.00"}]}),/thousand-separator/);
  assert.throws(()=>contract({version:1,name:"m",checks:[{id:"r",type:"range",column:"v",min:"USD 1.00"}]}),/currency/);
});
test("verify treats BOM CSV as the same logical table and counts currency or comma amounts as invalid without leaking values",async()=>{
  const rules={version:1,name:"money",checks:[{id:"s",type:"sum",column:"v",expected:"0.30",tolerance:"0"}]};
  const bom=await verify(new TextEncoder().encode("\uFEFFv\r\n0.10\r\n0.20\r\n"),rules);
  const plain=await verify(new TextEncoder().encode("v\n0.10\n0.20\n"),rules);
  assert.equal(bom.result,"pass");
  assert.equal(plain.result,"pass");
  assert.equal(bom.checks[0].observed.total,plain.checks[0].observed.total);
  assert.notEqual(bom.fileSha256,plain.fileSha256);
  const bad=await verify(new TextEncoder().encode("v\n$0.10\n\"1,000.00\"\n0.20\n"),rules);
  assert.equal(bad.result,"fail");
  assert.equal(bad.checks[0].observed.invalid,2);
  assert.ok(!JSON.stringify(bad).includes("$0.10"));
  assert.ok(!JSON.stringify(bad).includes("1,000.00"));
});
test("normalizes specification order and rejects ambiguous rules",()=>{assert.deepEqual(contract(spec),spec);assert.throws(()=>contract({...spec,checks:[...spec.checks,spec.checks[0]]}));assert.throws(()=>contract({...spec,checks:[{type:"sum",id:"bad",column:"a",tolerance:"-0.1",expected:"0"}]}));assert.throws(()=>contract({...spec,checks:[{type:"rows",id:"bad",min:2,max:1}]}))});
test("rejects malformed receipts",()=>assert.throws(()=>readReceipt('{"version":1,"checks":[]}')));
test("SHA-256 agrees with a public known-answer vector",async()=>assert.equal(await sha(new TextEncoder().encode("abc")),"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"));

test("parses declarative handoff.yaml with comments, decimals, flow lists, range and cross_column", async () => {
  const yamlText = `---
# Settlement acceptance contract
version: 1
name: "Settlement / 结算批次"
checks:
  - id: Required columns
    type: columns
    columns: [id, gross, fee, net] # inline comment
  - id: Batch rows
    type: rows
    min: 1
    max: 100
  - id: Net bounds
    type: range
    column: net
    min: 0.01
    max: 9999999999999999.9999
  - id: Row balance (structured)
    type: cross_column
    left:
      - gross
      - -fee
    right: [net]
    op: "=="
    tolerance: 0.00
  - id: Row balance (expr)
    type: cross_column
    expr: "gross - fee == net"
    tolerance: '0.00'
...
`;
  const parsed = parseContractText(yamlText);
  const normalized = contract(parsed);
  assert.equal(normalized.version, 1);
  assert.equal(normalized.name, "Settlement / 结算批次");
  assert.equal(normalized.checks.length, 5);
  assert.deepEqual(normalized.checks[2], {
    id: "Net bounds",
    type: "range",
    column: "net",
    min: "0.01",
    max: "9999999999999999.9999"
  });
  // Structured and expr cross_column produce identical left/op/right/tolerance
  assert.deepEqual(normalized.checks[3].left, ["gross", "-fee"]);
  assert.deepEqual(normalized.checks[3].right, ["net"]);
  assert.equal(normalized.checks[3].op, "==");
  assert.equal(normalized.checks[3].tolerance, "0.00");
  assert.deepEqual(normalized.checks[4].left, normalized.checks[3].left);
  assert.deepEqual(normalized.checks[4].right, normalized.checks[3].right);
  assert.equal(normalized.checks[4].op, normalized.checks[3].op);
  assert.equal(normalized.checks[4].tolerance, normalized.checks[3].tolerance);

  // Round-trip formatYaml -> parseYaml -> contract preserves canonical equality and specSha256
  const serialized = formatYaml(normalized);
  const reparsed = contract(parseYaml(serialized));
  assert.deepEqual(reparsed, normalized);
  assert.equal(
    await sha(new TextEncoder().encode(JSON.stringify(reparsed))),
    await sha(new TextEncoder().encode(JSON.stringify(normalized)))
  );
});

test("rejects malformed or unsafe YAML inputs", () => {
  for (const bad of [
    "",
    "   # comment only\n",
    "version: 1\n\tname: tabbed",
    "version: 1\nversion: 2",
    "__proto__:\n  polluted: true",
    "constructor:\n  bad: 1",
    "name: \"unterminated",
    "name: 'unterminated",
    "- just\n- a list"
  ]) {
    assert.throws(() => parseContractText(bad));
  }
});

test("validates range check bounds and rejects invalid configurations", () => {
  assert.deepEqual(
    contract({ version: 1, name: "r", checks: [{ id: "min-only", type: "range", column: "v", min: "0.00" }] }).checks[0],
    { id: "min-only", type: "range", column: "v", min: "0.00" }
  );
  assert.deepEqual(
    contract({ version: 1, name: "r", checks: [{ id: "max-only", type: "range", column: "v", max: "100.50" }] }).checks[0],
    { id: "max-only", type: "range", column: "v", max: "100.50" }
  );
  assert.throws(() => contract({ version: 1, name: "r", checks: [{ id: "empty", type: "range", column: "v" }] }));
  assert.throws(() => contract({ version: 1, name: "r", checks: [{ id: "flip", type: "range", column: "v", min: "10.00", max: "5.00" }] }));
  assert.throws(() => contract({ version: 1, name: "r", checks: [{ id: "bad-num", type: "range", column: "v", min: "1.23456" }] }));
  assert.throws(() => contract({ version: 1, name: "r", checks: [{ id: "no-col", type: "range", min: "0" }] }));
});

test("parses cross_column expressions deterministically without eval and rejects invalid syntax", () => {
  assert.deepEqual(parseCrossColumnExpr("gross - fee == net"), {
    left: ["gross", "-fee"],
    op: "==",
    right: ["net"]
  });
  assert.deepEqual(parseCrossColumnExpr("-discount + subtotal + tax <= cap + buffer"), {
    left: ["-discount", "subtotal", "tax"],
    op: "<=",
    right: ["cap", "buffer"]
  });
  assert.deepEqual(parseCrossColumnExpr('"gross-amt" - "fee amt" >= `net-amt`'), {
    left: ["gross-amt", "-fee amt"],
    op: ">=",
    right: ["net-amt"]
  });
  assert.deepEqual(parseCrossColumnExpr("毛收入 - 手续费 == 净额"), {
    left: ["毛收入", "-手续费"],
    op: "==",
    right: ["净额"]
  });

  // Invalid expressions must throw
  for (const expr of [
    "",
    "gross - fee",
    "gross = net",
    "gross != net",
    "gross === net",
    "gross < net",
    "a == b == c",
    "a * b == c",
    "a + + b == c",
    "a - == b",
    "== b",
    "a =="
  ]) {
    assert.throws(() => parseCrossColumnExpr(expr), `Expected failure for: ${expr}`);
  }

  // Ambiguous expr + left/right/op or negative tolerance
  assert.throws(() => contract({
    version: 1,
    name: "x",
    checks: [{ id: "ambig", type: "cross_column", expr: "a == b", left: ["a"], right: ["b"], op: "==" }]
  }));
  assert.throws(() => contract({
    version: 1,
    name: "x",
    checks: [{ id: "neg-tol", type: "cross_column", expr: "a == b", tolerance: "-0.01" }]
  }));
});

test("toInTotoStatement produces standard in-toto Statement v1 schema", () => {
  const receipt = {
    version: 1,
    fileSha256: "a".repeat(64),
    specSha256: "b".repeat(64),
    rows: 3,
    result: "pass",
    checks: [
      { id: "Schema", type: "columns", pass: true, observed: { missing: [] } },
      { id: "Balance", type: "cross_column", pass: true, observed: { mismatches: 0, invalid: 0, maxDifference: "0.0000" } }
    ],
    specification: {
      version: 1,
      name: "Settlement",
      checks: [
        { id: "Schema", type: "columns", columns: ["gross", "fee", "net"] },
        { id: "Balance", type: "cross_column", left: ["gross", "-fee"], op: "==", right: ["net"], tolerance: "0.00" }
      ]
    },
    review: { label: "Ops QA", decision: "accepted" }
  };

  const ts = "2026-12-17T10:00:00.000Z";
  const stmt = toInTotoStatement(receipt, { subjectName: "settlement.csv", timestamp: ts });
  assert.equal(stmt._type, IN_TOTO_STATEMENT_TYPE);
  assert.equal(stmt._type, "https://in-toto.io/Statement/v1");
  assert.deepEqual(stmt.subject, [{ name: "settlement.csv", digest: { sha256: "a".repeat(64) } }]);
  assert.equal(stmt.predicateType, HANDOFFPROOF_PREDICATE_TYPE);
  assert.equal(stmt.predicateType, "https://handoffproof.dev/attestation/v1");
  assert.equal(stmt.predicate.version, 1);
  assert.equal(stmt.predicate.result, "pass");
  assert.equal(stmt.predicate.verifiedAt, ts);
  assert.equal(stmt.predicate.contract.sha256, "b".repeat(64));
  assert.equal(stmt.predicate.contract.name, "Settlement");
  assert.deepEqual(stmt.predicate.summary, { rows: 3, totalChecks: 2, passedChecks: 2, failedChecks: 0 });
  assert.equal(stmt.predicate.checks.length, 2);
  assert.deepEqual(stmt.predicate.review, { label: "Ops QA", decision: "accepted" });

  assert.throws(() => toInTotoStatement({ version: 1, checks: [] }));
});

test("renderPrintableHtml generates self-contained offline HTML and escapes XSS payloads", () => {
  const receipt = {
    version: 1,
    fileSha256: "c".repeat(64),
    specSha256: "d".repeat(64),
    rows: 2,
    result: "fail",
    checks: [
      { id: '<img src=x onerror=alert(1)>', type: "range", pass: false, observed: { outOfRange: 1, belowMin: 0, aboveMax: 1, invalid: 0 } }
    ],
    review: { label: "<script>alert(2)</script>", decision: "rejected" }
  };
  const html = renderPrintableHtml(receipt, {
    subjectName: 'bad"file.csv',
    timestamp: "2026-12-17T10:00:00.000Z",
    lang: "en"
  });
  assert.ok(html.startsWith("<!doctype html>"));
  assert.ok(html.includes("@media print"));
  assert.ok(html.includes("NEEDS REVIEW"));
  assert.ok(html.includes("c".repeat(64)));
  assert.ok(html.includes("d".repeat(64)));
  assert.ok(!html.includes("<img src=x"));
  assert.ok(!html.includes("<script>alert(2)"));
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));
  assert.ok(html.includes("&lt;script&gt;alert(2)&lt;/script&gt;"));

  const zhHtml = renderPrintableHtml(receipt, { lang: "zh", timestamp: "2026-12-17T10:00:00.000Z" });
  assert.ok(zhHtml.includes("HandoffProof 交付验收单"));
  assert.ok(zhHtml.includes("未通过"));
  assert.ok(zhHtml.includes("1 个越界"));
});
