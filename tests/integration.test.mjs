import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  verify,
  delta,
  readReceipt,
  replay,
  LIMIT,
  contract,
  toInTotoStatement,
  IN_TOTO_STATEMENT_TYPE,
  HANDOFFPROOF_PREDICATE_TYPE
} from "../engine.mjs";
import { parseContractText } from "../contract-yaml.mjs";
import { spec, flawed, corrected } from "../demo.mjs";

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const b = x => new TextEncoder().encode(x);

function runNode(scriptPath, args, stdinText = null, options = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: options.cwd ?? REPO_ROOT,
      env: options.env ?? process.env,
      stdio: ["pipe", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", code => resolvePromise({ code, stdout, stderr }));
    if (stdinText !== null) {
      child.stdin.write(stdinText);
    }
    child.stdin.end();
  });
}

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

test("range check uses exact BigInt bounds including precision beyond float64 MAX_SAFE_INTEGER", async () => {
  const rules = {
    version: 1,
    name: "Range precision",
    checks: [
      { id: "bounded", type: "range", column: "amt", min: "0.01", max: "9007199254740993.1234" },
      { id: "minOnly", type: "range", column: "amt", min: "0.01" },
      { id: "maxOnly", type: "range", column: "amt", max: "9007199254740993.1234" }
    ]
  };
  const passCsv = "amt\n0.01\n123.4567\n9007199254740993.1234";
  const passRes = await verify(b(passCsv), rules);
  assert.equal(passRes.result, "pass");
  assert.deepEqual(passRes.checks[0].observed, { outOfRange: 0, belowMin: 0, aboveMax: 0, invalid: 0 });
  assert.deepEqual(readReceipt(JSON.stringify(passRes)), passRes);

  // 9007199254740993.1235 exceeds max by 0.0001 (float64 cannot distinguish these!)
  const failCsv = "amt\n0.0099\n9007199254740993.1235\nbad-val";
  const failRes = await verify(b(failCsv), rules);
  assert.equal(failRes.result, "fail");
  assert.deepEqual(failRes.checks[0].observed, { outOfRange: 2, belowMin: 1, aboveMax: 1, invalid: 1 });
  assert.ok(!JSON.stringify(failRes).includes("bad-val"));
  assert.ok(!JSON.stringify(failRes).includes("9007199254740993.1235"));
});

test("cross_column enforces exact BigInt arithmetic (0.1 + 0.2 == 0.3, >2^53, <=, >=, tolerance, missing columns)", async () => {
  const yamlContract = `
version: 1
name: Financial row reconciliation
checks:
  - id: Float trap equality
    type: cross_column
    expr: "a + b == c"
    tolerance: "0.00"
  - id: Gross minus fee equals net
    type: cross_column
    left: [gross, -fee]
    right: [net]
    op: "=="
    tolerance: "0.00"
  - id: Fee within cap
    type: cross_column
    expr: "fee <= cap"
    tolerance: "0.01"
  - id: Gross covers net
    type: cross_column
    expr: "gross >= net"
    tolerance: "0.00"
`;
  const rules = contract(parseContractText(yamlContract));
  const passCsv = [
    "a,b,c,gross,fee,net,cap",
    "0.1,0.2,0.3,100.00,3.50,96.50,3.51",
    "0.1000,0.2000,0.3000,9007199254740993.1000,0.0001,9007199254740993.0999,0.0001",
    "-0.1,0.3,0.2,50.00,-2.00,52.00,0.00"
  ].join("\n");
  // Row 3 has gross=50, net=52 -> gross >= net fails on row 3 (tests >= accurately!)
  const resWithRow3 = await verify(b(passCsv), rules);
  assert.equal(resWithRow3.result, "fail");
  assert.equal(resWithRow3.checks[0].pass, true);
  assert.equal(resWithRow3.checks[0].observed.maxDifference, "0.0000");
  assert.equal(resWithRow3.checks[1].pass, true);
  assert.equal(resWithRow3.checks[1].observed.maxDifference, "0.0000");
  assert.equal(resWithRow3.checks[2].pass, true);
  assert.equal(resWithRow3.checks[3].pass, false);
  assert.equal(resWithRow3.checks[3].observed.mismatches, 1);
  assert.equal(resWithRow3.checks[3].observed.maxDifference, "2.0000");

  // Clean passing CSV (including 0.1 + 0.2 == 0.3, >2^53, and fee == cap + 0.01 within tolerance 0.01)
  const allPassCsv = [
    "a,b,c,gross,fee,net,cap",
    "0.1,0.2,0.3,100.00,3.51,96.49,3.50",
    "0.1000,0.2000,0.3000,9007199254740993.1000,0.0001,9007199254740993.0999,0.0001"
  ].join("\n");
  const good = await verify(b(allPassCsv), rules);
  assert.equal(good.result, "pass");
  assert.deepEqual(good.checks[0].observed, { mismatches: 0, invalid: 0, maxDifference: "0.0000" });
  assert.deepEqual(good.checks[1].observed, { mismatches: 0, invalid: 0, maxDifference: "0.0000" });
  assert.deepEqual(good.checks[2].observed, { mismatches: 0, invalid: 0, maxDifference: "0.0100" });
  assert.deepEqual(good.checks[3].observed, { mismatches: 0, invalid: 0, maxDifference: "0.0000" });

  // Off-by-0.0001 failure on 0.1 + 0.2 vs 0.3001 and invalid value
  const offByTenThousandth = "a,b,c,gross,fee,net,cap\n0.1,0.2,0.3001,10,1,9,2\n0.1,oops,0.3,10,1,9,2";
  const bad = await verify(b(offByTenThousandth), rules);
  assert.equal(bad.result, "fail");
  assert.deepEqual(bad.checks[0].observed, { mismatches: 1, invalid: 1, maxDifference: "0.0001" });
  assert.ok(!JSON.stringify(bad).includes("oops"));

  // Missing column does not leak raw values
  const missingCol = await verify(b("a,b\nSECRET1,SECRET2"), rules);
  assert.equal(missingCol.result, "fail");
  assert.equal(missingCol.checks[0].observed.missingColumn, true);
  assert.deepEqual(missingCol.checks[0].observed.missingColumns, ["c"]);
  assert.ok(!JSON.stringify(missingCol).includes("SECRET1"));

  // Receipt replay & in-toto v1 roundtrip
  assert.equal(replay(good, await verify(b(allPassCsv), rules)).outcome, "reproduced");
  assert.deepEqual(delta(resWithRow3, good).map(x => x.state), ["unchanged", "unchanged", "unchanged", "resolved"]);
  const stmt = toInTotoStatement(good, { subjectName: "reconcile.csv", specification: rules });
  assert.equal(stmt._type, IN_TOTO_STATEMENT_TYPE);
  assert.equal(stmt.predicateType, HANDOFFPROOF_PREDICATE_TYPE);
  assert.equal(stmt.subject[0].digest.sha256, good.fileSha256);
  assert.equal(stmt.predicate.contract.sha256, good.specSha256);
});

test("CLI verify & validate return exact exit codes (0 pass, 2 fail, 1 error) across receipt, in-toto and html formats", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hp-cli-"));
  const cliPath = join(REPO_ROOT, "cli.mjs");
  try {
    const contractPath = join(dir, "handoff.yaml");
    const passCsvPath = join(dir, "pass.csv");
    const failCsvPath = join(dir, "fail.csv");
    const inTotoOut = join(dir, "attestation.json");
    const htmlOut = join(dir, "report.html");

    await writeFile(contractPath, `version: 1
name: CLI Settlement Check
checks:
  - id: Columns
    type: columns
    columns: [id, gross, fee, net]
  - id: Unique ID
    type: unique
    column: id
  - id: Positive net
    type: range
    column: net
    min: "0.01"
  - id: Gross minus fee equals net
    type: cross_column
    expr: "gross - fee == net"
    tolerance: "0.00"
`, "utf8");
    await writeFile(passCsvPath, "id,gross,fee,net\nTX-1,100.10,0.20,99.90\nTX-2,0.30,0.10,0.20\n", "utf8");
    await writeFile(failCsvPath, "id,gross,fee,net\nTX-1,100.10,0.20,99.91\nTX-1,0.30,0.10,0.20\n", "utf8");

    // 1. validate command -> exit 0
    const valRes = await runNode(cliPath, ["validate", contractPath]);
    assert.equal(valRes.code, 0, valRes.stderr);
    const valJson = JSON.parse(valRes.stdout);
    assert.equal(valJson.valid, true);
    assert.match(valJson.specSha256, /^[0-9a-f]{64}$/);

    // 2. verify passing CSV (default receipt format on stdout) -> exit 0
    const passRes = await runNode(cliPath, ["verify", passCsvPath, "--contract", contractPath]);
    assert.equal(passRes.code, 0, passRes.stderr);
    const receipt = JSON.parse(passRes.stdout);
    assert.equal(receipt.result, "pass");
    assert.equal(receipt.specSha256, valJson.specSha256);
    assert.ok(!passRes.stdout.includes("TX-1"));

    // 3. verify passing CSV (--format in-toto --out file) -> exit 0
    const inTotoRes = await runNode(cliPath, [
      "verify", passCsvPath,
      "--contract", contractPath,
      "--format", "in-toto",
      "--out", inTotoOut,
      "--reviewer", "CI Bot",
      "--decision", "accepted",
      "--timestamp", "2026-12-17T12:00:00.000Z"
    ]);
    assert.equal(inTotoRes.code, 0, inTotoRes.stderr);
    const stmt = JSON.parse(await readFile(inTotoOut, "utf8"));
    assert.equal(stmt._type, "https://in-toto.io/Statement/v1");
    assert.equal(stmt.predicateType, "https://handoffproof.dev/attestation/v1");
    assert.equal(stmt.subject[0].name, "pass.csv");
    assert.equal(stmt.subject[0].digest.sha256, receipt.fileSha256);
    assert.equal(stmt.predicate.contract.sha256, receipt.specSha256);
    assert.equal(stmt.predicate.verifiedAt, "2026-12-17T12:00:00.000Z");
    assert.deepEqual(stmt.predicate.review, { label: "CI Bot", decision: "accepted" });

    // 4. verify passing CSV (--format html --lang zh --out file) -> exit 0
    const htmlRes = await runNode(cliPath, [
      "verify", passCsvPath,
      "--contract", contractPath,
      "--format", "html",
      "--lang", "zh",
      "--out", htmlOut
    ]);
    assert.equal(htmlRes.code, 0, htmlRes.stderr);
    const html = await readFile(htmlOut, "utf8");
    assert.ok(html.includes("HandoffProof 交付验收单"));
    assert.ok(html.includes(receipt.fileSha256));

    // 5. verify failing CSV -> exit 2 AND still outputs failing in-toto statement
    const failRes = await runNode(cliPath, ["verify", failCsvPath, "--contract", contractPath, "--format", "in-toto"]);
    assert.equal(failRes.code, 2, failRes.stderr);
    const failStmt = JSON.parse(failRes.stdout);
    assert.equal(failStmt.predicate.result, "fail");
    assert.equal(failStmt.predicate.summary.failedChecks, 2);

    // 6. --decision accepted on failing CSV -> exit 1
    const blockedRes = await runNode(cliPath, ["verify", failCsvPath, "--contract", contractPath, "--decision", "accepted"]);
    assert.equal(blockedRes.code, 1);
    assert.match(blockedRes.stderr, /requires all checks/i);

    // 7. usage/parse errors -> exit 1
    const missingArg = await runNode(cliPath, ["verify", passCsvPath]);
    assert.equal(missingArg.code, 1);
    const badFormat = await runNode(cliPath, ["verify", passCsvPath, "--contract", contractPath, "--format", "xml"]);
    assert.equal(badFormat.code, 1);
    const missingFile = await runNode(cliPath, ["verify", join(dir, "nope.csv"), "--contract", contractPath]);
    assert.equal(missingFile.code, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("MCP stdio JSON-RPC 2.0 server roundtrips initialize, tools/list, validate_contract, and verify_csv", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hp-mcp-"));
  const mcpPath = join(REPO_ROOT, "mcp.mjs");
  try {
    const csvPath = join(dir, "batch.csv");
    const contractPath = join(dir, "handoff.yaml");
    const yamlText = `version: 1
name: MCP Balance Check
checks:
  - id: Float safe addition
    type: cross_column
    expr: "a + b == c"
    tolerance: "0.00"
  - id: Bounds
    type: range
    column: c
    min: "0.00"
    max: "1.00"
`;
    await writeFile(contractPath, yamlText, "utf8");
    await writeFile(csvPath, "a,b,c\n0.1,0.2,0.3001\n", "utf8");

    const requests = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", clientInfo: { name: "test-client", version: "1.0.0" }, capabilities: {} } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "validate_contract", arguments: { contract: yamlText } } },
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "verify_csv",
          arguments: {
            csv: "a,b,c\n0.1,0.2,0.3\n",
            contract: yamlText,
            subjectName: "inline-settlement.csv",
            timestamp: "2026-12-17T12:30:00.000Z"
          }
        }
      },
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "verify_csv",
          arguments: { csvPath, contractPath }
        }
      },
      {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: {
          name: "validate_contract",
          arguments: { contract: "version: 99\nname: bad\nchecks: []" }
        }
      },
      { jsonrpc: "2.0", id: 7, method: "nonexistent/method" }
    ];

    const stdinPayload = requests.map(r => JSON.stringify(r)).join("\n") + "\n";
    const { code, stdout, stderr } = await runNode(mcpPath, [], stdinPayload, {
      cwd: dir,
      env: { ...process.env, HANDOFFPROOF_ROOT: dir }
    });
    assert.equal(code, 0, stderr);
    assert.equal(stderr, "");

    const responses = stdout.trim().split("\n").map(line => JSON.parse(line));
    // Notification (no id) must NOT emit a response => 7 responses for 8 messages
    assert.equal(responses.length, 7);

    // 1. initialize
    assert.equal(responses[0].id, 1);
    assert.equal(responses[0].result.protocolVersion, "2024-11-05");
    assert.equal(responses[0].result.serverInfo.name, "handoffproof");
    assert.ok(responses[0].result.capabilities.tools);

    // 2. tools/list
    assert.equal(responses[1].id, 2);
    const toolNames = responses[1].result.tools.map(t => t.name).sort();
    assert.deepEqual(toolNames, ["validate_contract", "verify_csv"]);

    // 3. validate_contract
    assert.equal(responses[2].id, 3);
    assert.equal(responses[2].result.isError, false);
    const valPayload = JSON.parse(responses[2].result.content[0].text);
    assert.equal(valPayload.valid, true);
    assert.match(valPayload.specSha256, /^[0-9a-f]{64}$/);
    assert.deepEqual(valPayload.specification.checks[0].left, ["a", "b"]);

    // 4. verify_csv (pass inline 0.1 + 0.2 == 0.3)
    assert.equal(responses[3].id, 4);
    assert.equal(responses[3].result.isError, false);
    const passPayload = JSON.parse(responses[3].result.content[0].text);
    assert.equal(passPayload.passed, true);
    assert.equal(passPayload.result, "pass");
    assert.equal(passPayload.inTotoStatement._type, "https://in-toto.io/Statement/v1");
    assert.equal(passPayload.inTotoStatement.predicateType, "https://handoffproof.dev/attestation/v1");
    assert.equal(passPayload.inTotoStatement.subject[0].name, "inline-settlement.csv");
    assert.equal(passPayload.inTotoStatement.subject[0].digest.sha256, passPayload.fileSha256);
    assert.equal(passPayload.inTotoStatement.predicate.contract.sha256, valPayload.specSha256);
    assert.equal(passPayload.inTotoStatement.predicate.verifiedAt, "2026-12-17T12:30:00.000Z");

    // 5. verify_csv (fail via file path)
    assert.equal(responses[4].id, 5);
    assert.equal(responses[4].result.isError, false);
    const failPayload = JSON.parse(responses[4].result.content[0].text);
    assert.equal(failPayload.passed, false);
    assert.equal(failPayload.result, "fail");
    assert.equal(failPayload.inTotoStatement.subject[0].name, "batch.csv");
    assert.equal(failPayload.checks[0].observed.mismatches, 1);
    assert.equal(failPayload.checks[0].observed.maxDifference, "0.0001");

    // 6. validate_contract invalid -> tool isError: true
    assert.equal(responses[5].id, 6);
    assert.equal(responses[5].result.isError, true);

    // 7. unknown method -> JSON-RPC -32601
    assert.equal(responses[6].id, 7);
    assert.equal(responses[6].error.code, -32601);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("README same-total examples fail on row defects while the sum check still matches", async () => {
  const cliPath = join(REPO_ROOT, "cli.mjs");
  const cases = [
    {
      dir: "same-total-duplicate-id",
      failId: "Unique invoice IDs",
      sumId: "Invoice total",
      total: "450.0000"
    },
    {
      dir: "same-total-missing-row",
      failId: "Expected rows",
      sumId: "Payout total",
      total: "800.0000"
    },
    {
      dir: "same-total-unbalanced-row",
      failId: "Gross minus fee equals net",
      sumId: "Net total",
      total: "300.0000"
    }
  ];

  for (const c of cases) {
    const csvPath = join(REPO_ROOT, "examples", c.dir, "deliverable.csv");
    const goodPath = join(REPO_ROOT, "examples", c.dir, "corrected.csv");
    const contractPath = join(REPO_ROOT, "examples", c.dir, "handoff.yaml");
    const failRes = await runNode(cliPath, ["verify", csvPath, "--contract", contractPath]);
    assert.equal(failRes.code, 2, failRes.stderr);
    const failReceipt = JSON.parse(failRes.stdout);
    const sumCheck = failReceipt.checks.find(x => x.id === c.sumId);
    const defect = failReceipt.checks.find(x => x.id === c.failId);
    assert.equal(sumCheck.pass, true);
    assert.equal(sumCheck.observed.total, c.total);
    assert.equal(defect.pass, false);

    const passRes = await runNode(cliPath, ["verify", goodPath, "--contract", contractPath]);
    assert.equal(passRes.code, 0, passRes.stderr);
    assert.equal(JSON.parse(passRes.stdout).result, "pass");
  }
});
