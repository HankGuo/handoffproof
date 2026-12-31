import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, symlink, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseMcpArgs,
  configureAllowedRoot,
  resolveAllowedRoot,
  resolveSandboxedPath
} from "../mcp.mjs";

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MCP_PATH = join(REPO_ROOT, "mcp.mjs");

const YAML = `version: 1
name: Sandbox check
checks:
  - id: Columns
    type: columns
    columns: [id, amount]
  - id: Total
    type: sum
    column: amount
    expected: "10.00"
    tolerance: "0.00"
`;

function runMcp(args, stdinText, options = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [MCP_PATH, ...args], {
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
    child.stdin.write(stdinText);
    child.stdin.end();
  });
}

function rpc(id, csvPath, contractPath) {
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: {
      name: "verify_csv",
      arguments: { csvPath, contractPath }
    }
  };
}

test("parseMcpArgs accepts --root and rejects unknown flags", () => {
  assert.deepEqual(parseMcpArgs(["--root", "/tmp/allowed"]), { help: false, root: "/tmp/allowed" });
  assert.deepEqual(parseMcpArgs(["--root=/data"]), { help: false, root: "/data" });
  assert.equal(parseMcpArgs(["--help"]).help, true);
  assert.throws(() => parseMcpArgs(["--root"]), /Missing value/);
  assert.throws(() => parseMcpArgs(["--escape"]), /Unknown MCP option/);
});

test("sandbox allows files inside root and rejects traversal, outside-root, and symlink escape", async () => {
  const base = await mkdtemp(join(tmpdir(), "hp-sandbox-"));
  const root = join(base, "root");
  const outside = join(base, "outside");
  try {
    await mkdir(root);
    await mkdir(outside);
    await mkdir(join(root, "nested"));
    const csvInside = join(root, "nested", "ok.csv");
    const contractInside = join(root, "handoff.yaml");
    const csvOutside = join(outside, "secret.csv");
    const contractOutside = join(outside, "secret.yaml");
    await writeFile(csvInside, "id,amount\nA,10.00\n", "utf8");
    await writeFile(contractInside, YAML, "utf8");
    await writeFile(csvOutside, "id,amount\nLEAK,10.00\n", "utf8");
    await writeFile(contractOutside, YAML, "utf8");
    await symlink(csvOutside, join(root, "escape.csv"));
    await symlink(csvInside, join(root, "inside-link.csv"));
    await symlink(outside, join(root, "outside-dir"));

    configureAllowedRoot(root);
    const rootReal = await resolveAllowedRoot(root);
    assert.equal(await resolveSandboxedPath("nested/ok.csv", rootReal), await realpath(csvInside));
    assert.equal(await resolveSandboxedPath(csvInside, rootReal), await realpath(csvInside));
    assert.equal(await resolveSandboxedPath("inside-link.csv", rootReal), await realpath(csvInside));

    await assert.rejects(() => resolveSandboxedPath("../outside/secret.csv", rootReal), /outside the allowed root/);
    await assert.rejects(() => resolveSandboxedPath(csvOutside, rootReal), /outside the allowed root/);
    await assert.rejects(() => resolveSandboxedPath("escape.csv", rootReal), /outside the allowed root/);
    await assert.rejects(() => resolveSandboxedPath("outside-dir/secret.csv", rootReal), /outside the allowed root/);
    await assert.rejects(() => resolveSandboxedPath("missing.csv", rootReal), /not found/);
    await assert.rejects(() => resolveSandboxedPath("nested/\0.csv", rootReal), /NUL/);
  } finally {
    configureAllowedRoot(null);
    await rm(base, { recursive: true, force: true });
  }
});

test("MCP verify_csv accepts in-root paths and rejects traversal, outside-root, and symlink escape", async () => {
  const base = await mkdtemp(join(tmpdir(), "hp-mcp-sandbox-"));
  const root = join(base, "root");
  const outside = join(base, "outside");
  try {
    await mkdir(root);
    await mkdir(outside);
    await writeFile(join(root, "ok.csv"), "id,amount\nA,10.00\n", "utf8");
    await writeFile(join(root, "handoff.yaml"), YAML, "utf8");
    await writeFile(join(outside, "secret.csv"), "id,amount\nLEAK,10.00\n", "utf8");
    await writeFile(join(outside, "secret.yaml"), YAML, "utf8");
    await symlink(join(outside, "secret.csv"), join(root, "escape.csv"));

    const requests = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "sec", version: "1" } } },
      rpc(2, "ok.csv", "handoff.yaml"),
      rpc(3, join(root, "ok.csv"), join(root, "handoff.yaml")),
      rpc(4, "../outside/secret.csv", "handoff.yaml"),
      rpc(5, join(outside, "secret.csv"), "handoff.yaml"),
      rpc(6, "escape.csv", "handoff.yaml"),
      rpc(7, "ok.csv", "../outside/secret.yaml"),
      {
        jsonrpc: "2.0",
        id: 8,
        method: "tools/call",
        params: { name: "validate_contract", arguments: { contractPath: "../outside/secret.yaml" } }
      }
    ];
    const { code, stdout, stderr } = await runMcp(["--root", root], requests.map(r => JSON.stringify(r)).join("\n") + "\n", {
      cwd: root,
      env: { ...process.env, HANDOFFPROOF_ROOT: "" }
    });
    assert.equal(code, 0, stderr);
    const responses = stdout.trim().split("\n").map(line => JSON.parse(line));
    assert.equal(responses.length, 8);

    const payload = res => JSON.parse(res.result.content[0].text);

    assert.equal(responses[1].result.isError, false);
    assert.equal(payload(responses[1]).passed, true);

    assert.equal(responses[2].result.isError, false);
    assert.equal(payload(responses[2]).passed, true);

    for (const idx of [3, 4, 5, 6]) {
      assert.equal(responses[idx].result.isError, true, `expected rejection for request index ${idx}`);
      assert.match(payload(responses[idx]).error, /outside the allowed root|not found/);
      assert.ok(!JSON.stringify(responses[idx]).includes("LEAK"));
    }

    assert.equal(responses[7].result.isError, true);
    assert.match(payload(responses[7]).error, /outside the allowed root|not found/);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("MCP HANDOFFPROOF_ROOT env sandbox rejects files outside the configured root", async () => {
  const base = await mkdtemp(join(tmpdir(), "hp-mcp-env-"));
  const root = join(base, "root");
  const outside = join(base, "outside");
  try {
    await mkdir(root);
    await mkdir(outside);
    await writeFile(join(root, "ok.csv"), "id,amount\nA,10.00\n", "utf8");
    await writeFile(join(root, "handoff.yaml"), YAML, "utf8");
    await writeFile(join(outside, "secret.csv"), "id,amount\nLEAK,10.00\n", "utf8");

    const requests = [
      rpc(1, "ok.csv", "handoff.yaml"),
      rpc(2, join(outside, "secret.csv"), join(root, "handoff.yaml"))
    ];
    const { code, stdout, stderr } = await runMcp([], requests.map(r => JSON.stringify(r)).join("\n") + "\n", {
      cwd: outside,
      env: { ...process.env, HANDOFFPROOF_ROOT: root }
    });
    assert.equal(code, 0, stderr);
    const responses = stdout.trim().split("\n").map(line => JSON.parse(line));
    assert.equal(JSON.parse(responses[0].result.content[0].text).passed, true);
    assert.equal(responses[1].result.isError, true);
    assert.match(JSON.parse(responses[1].result.content[0].text).error, /outside the allowed root/);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
