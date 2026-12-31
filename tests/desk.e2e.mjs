import { createRequire } from "node:module";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import * as net from "node:net";
import { once } from "node:events";
import assert from "node:assert/strict";
import test from "node:test";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const dockerImage = process.env.DESK_DOCKER_IMAGE;
const exec = promisify(execFile);
const python = process.env.PYTHON_BIN || "python3";
const wd = resolve("examples/desk");
const creds = {operator: "Operator-e2e-key-234!", reviewer: "Reviewer-e2e-key-345!"};

async function port() {
  const s = net.createServer();
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  const p=s.address().port;
  await new Promise((ok, bad)=>s.close(e=>e?bad(e):ok()));
  return p;
}
const sleep=ms=>new Promise(ok=>setTimeout(ok,ms));

test("Desk: actual browser import, cross-role review, verified exports, persistence", {timeout:60000}, async () => {
  const directory = await mkdtemp(join(tmpdir(), "desk-e2e-"));
  const address = `http://127.0.0.1:${await port()}`;
  let child, browser, log="";
  const container = "handoffproof-e2e-" + randomUUID();
  const volume = container + "-data";
  const env={...process.env, DESK_DB:join(directory,"journal.sqlite3"),
    DESK_ORIGIN:address, DESK_SECRET:"test-only-signed-cookie-secret-e2e-458228",
    DESK_OPERATOR_PASSWORD:creds.operator, DESK_REVIEWER_PASSWORD:creds.reviewer};
  async function start(){
    const bind = address.split("//")[1];
    const launch = dockerImage
      ? ["docker", "run", "--rm", "--name", container, "-p", bind + ":8080", "-v", volume + ":/data",
          "-e", "DESK_ORIGIN", "-e", "DESK_SECRET", "-e", "DESK_OPERATOR_PASSWORD", "-e", "DESK_REVIEWER_PASSWORD",
          dockerImage]
      : [python, "-m", "gunicorn", "--bind", bind, "--workers", "2", "--threads", "2", "wsgi:app"];
    child = spawn(launch[0], launch.slice(1), {cwd:wd,env,stdio:["ignore","ignore","pipe"]});
    child.stderr.on("data",x=>log+=String(x));
    for(let tries=0;tries<100;tries++){
      try {if((await fetch(address+"/healthz")).ok)return;} catch {}
      if(child.exitCode!==null)throw Error("server exited: "+log);
      await sleep(100);
    }
    throw Error("server not ready: "+log);
  }
  async function stop(){
    if(child?.exitCode!==null)return;
    const done=once(child,"exit");
    if(dockerImage)await exec("docker",["stop","--time","2",container]);
    else child.kill();
    await done;
  }
  async function login(p,role) {
    await p.goto(address);
    await p.locator("#login select").selectOption(role);
    await p.locator("#login input").fill(creds[role]);
    await p.getByRole("button",{name:"登录",exact:true}).click();
    await p.getByRole("heading",{name:"收支稽核工作台"}).waitFor();
  }
  async function screenshot(p,filename){
    if(!process.env.DESK_SCREENSHOTS) return;
    const path=resolve("examples/desk/screenshots"); await mkdir(path,{recursive:true});
    await p.screenshot({path:join(path,filename),fullPage:true});
  }
  try {
    await start();
    assert.equal((await fetch(address+"/api/runs")).status,401);
    browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
    const operator = await browser.newPage({viewport:{width:1440,height:1060}});
    const reviewer = await browser.newPage({viewport:{width:390,height:844},isMobile:true,deviceScaleFactor:1,hasTouch:true});
    const errors=[],third=[];
    for(const p of [operator,reviewer]){
      p.on("pageerror",e=>errors.push(e.message));
      p.on("request",q=>{if(!q.url().startsWith(address+"/"))third.push(q.url());});
    }
    await login(operator,"operator");
    await operator.locator("#import [name=label]").fill("12 月 16 日门店日结");
    await operator.locator("#import [name=period]").fill("2026-12-16");
    const ledgerPath = join(wd,"fixtures/merchant-discrepant.csv");
    const ledgerCsv = await readFile(ledgerPath, "utf8");
    await operator.locator("#import [name=ledger]").setInputFiles({
      name:"wrong-merchant.csv", mimeType:"text/csv", buffer:Buffer.from(ledgerCsv.replaceAll("12345678","87654321"))
    });
    const statementPath = join(wd,"fixtures/wechat-all.xlsx");
    await operator.locator("#import [name=statement]").setInputFiles(statementPath);
    await operator.getByRole("button",{name:"开始稽核"}).click();
    await operator.locator("#status.error").filter({hasText:"merchant_id does not match"}).waitFor();
    assert.equal((await (await operator.request.get(address+"/api/runs")).json()).total,0);
    await operator.locator("#import [name=ledger]").setInputFiles(ledgerPath);
    await operator.getByRole("button",{name:"开始稽核"}).click();
    await operator.getByRole("heading",{name:/金额不一致.*ORDER-200/}).waitFor();
    await operator.getByText("商户号校验：两份源文件中的商户号一致。").waitFor();
    await screenshot(operator,"01-operator-queue.png");
    await login(reviewer,"reviewer");
    await reviewer.locator("#runs button").filter({hasText:"12 月 16 日门店日结"}).click();
    await reviewer.locator("#detail form textarea").fill("尝试未处理批准");
    await reviewer.getByRole("button",{name:"批准本次稽核"}).click();
    await reviewer.locator("#status.error").waitFor();
    await operator.locator(".issue select[name=reason_code]").selectOption("timing_difference");
    await operator.locator(".issue textarea").fill("账单样例：差额已知，由复核人审核。");
    await operator.getByRole("button",{name:"说明后放行"}).click();
    await operator.getByText(/处置说明：账单样例/).waitFor();
    await reviewer.locator("#detail form textarea").fill("这是还没看到经办更新的旧版");
    await reviewer.getByRole("button",{name:"批准本次稽核"}).click();
    await reviewer.locator("#status.error").filter({hasText:"复核版本已变化"}).waitFor();
    await reviewer.getByText(/处置说明：账单样例/).waitFor();
    await reviewer.locator("#detail form textarea").fill("有一项已说明差异，保留异常批准");
    await reviewer.getByRole("button",{name:"批准本次稽核"}).click();
    const exportLink=reviewer.getByRole("link",{name:"导出 JSON"});
    await exportLink.waitFor();
    const identifier=(await exportLink.getAttribute("href")).split("/")[3];
    const [download] = await Promise.all([reviewer.waitForEvent("download"),exportLink.click()]);
    const downloadedReceipt = await download.path();
    const evidence = JSON.parse(await readFile(downloadedReceipt,"utf8"));
    assert.ok(JSON.stringify(evidence).includes("ORDER-200"));
    assert.equal(evidence.format, "handoffproof-desk/v3");
    assert.equal(evidence.run.seal.status, "sealed");
    assert.equal(evidence.run.issues[0].reason_code, "timing_difference");
    assert.ok(!JSON.stringify(evidence).includes("FAKE-PAYER"));
    assert.ok(!JSON.stringify(evidence).includes("12345678"));
    assert.equal(evidence.run.summary.merchant_identity,"source_ids_match");
    assert.ok(!JSON.stringify(evidence).includes(creds.reviewer));
    const {stdout: replay} = await exec(python, [join(wd, "verify_receipt.py"), downloadedReceipt,
      "--statement", statementPath, "--ledger", ledgerPath,
      "--expected-sha256", evidence.run.seal.snapshot_sha256]);
    assert.match(replay, /Replayed Desk close receipt against both original source files/);
    await assert.rejects(exec(python, [join(wd, "verify_receipt.py"), downloadedReceipt,
      "--statement", ledgerPath, "--ledger", statementPath]), /WeChat original bytes do not match/);
    await screenshot(reviewer,"02-reviewer-mobile.png");
    await stop(); await start();
    await reviewer.goto(address);
    await reviewer.locator("#runs button").filter({hasText:"12 月 16 日门店日结"}).click();
    await reviewer.getByRole("link",{name:"导出 CSV"}).waitFor();
    const result = await reviewer.request.get(address+"/api/runs/"+identifier+"/export.csv");
    assert.equal(result.status(),200);
    assert.match(await result.text(),/ORDER-200/);
    assert.deepEqual(third,[]);assert.deepEqual(errors,[]);
    assert.equal(await reviewer.evaluate(()=>document.documentElement.scrollWidth > innerWidth),false);
  } finally {
    try{
      await browser?.close();
      if(child?.exitCode===null) await stop();
    }finally{
      if(dockerImage)await exec("docker",["volume","rm",volume]);
      await rm(directory,{recursive:true,force:true});
    }
  }
});
