#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { verify, contract, sha, LIMIT } from "./engine.mjs";
import { parseContractText, formatYaml } from "./contract-yaml.mjs";
import { toInTotoStatement } from "./receipt-format.mjs";

const SERVER_NAME = "handoffproof";
const SERVER_VERSION = "0.3.0";
const DEFAULT_PROTOCOL_VERSION = "2024-11-05";
const VALID_DECISIONS = new Set(["unreviewed", "accepted", "rejected"]);

let configuredRoot = null;

export function parseMcpArgs(argv = []) {
  let root = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--root") {
      if (i + 1 >= argv.length) throw Error("Missing value for --root");
      root = argv[++i];
      continue;
    }
    if (arg.startsWith("--root=")) {
      root = arg.slice("--root=".length);
      continue;
    }
    if (arg === "-h" || arg === "--help") {
      return { help: true, root };
    }
    throw Error(`Unknown MCP option: ${arg}`);
  }
  if (root !== null && !String(root).trim()) throw Error("--root must be a nonempty directory path");
  return { help: false, root };
}

export function configureAllowedRoot(root) {
  configuredRoot = root;
}

export async function resolveAllowedRoot(explicitRoot = configuredRoot) {
  const raw = (typeof explicitRoot === "string" && explicitRoot.trim())
    ? explicitRoot.trim()
    : (typeof process.env.HANDOFFPROOF_ROOT === "string" && process.env.HANDOFFPROOF_ROOT.trim()
      ? process.env.HANDOFFPROOF_ROOT.trim()
      : process.cwd());
  if (raw.includes("\0")) throw Error("Allowed root path contains a NUL character");
  let rootReal;
  try {
    rootReal = await realpath(resolve(raw));
  } catch {
    throw Error(`Allowed root directory does not exist: ${raw}`);
  }
  const info = await stat(rootReal);
  if (!info.isDirectory()) throw Error(`Allowed root is not a directory: ${raw}`);
  return rootReal;
}

function isInsideRoot(realPath, rootReal) {
  if (realPath === rootReal) return true;
  const prefix = rootReal.endsWith(sep) ? rootReal : rootReal + sep;
  return realPath.startsWith(prefix);
}

export async function resolveSandboxedPath(requestedPath, rootReal) {
  if (typeof requestedPath !== "string" || !requestedPath.trim()) {
    throw Error("Path is empty");
  }
  if (requestedPath.includes("\0")) throw Error("Path contains a NUL character");
  const candidate = isAbsolute(requestedPath)
    ? requestedPath
    : resolve(rootReal, requestedPath);
  let real;
  try {
    real = await realpath(candidate);
  } catch (err) {
    if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) {
      throw Error(`Path not found inside the allowed root: ${requestedPath}`);
    }
    throw Error(`Unable to resolve path inside the allowed root: ${requestedPath}`);
  }
  if (!isInsideRoot(real, rootReal)) {
    throw Error(`Path is outside the allowed root directory: ${requestedPath}`);
  }
  return real;
}

async function readSandboxedFile(requestedPath, encoding) {
  const rootReal = await resolveAllowedRoot();
  const real = await resolveSandboxedPath(requestedPath, rootReal);
  const info = await stat(real);
  if (!info.isFile()) throw Error(`Path is not a regular file: ${requestedPath}`);
  return encoding ? readFile(real, encoding) : { real, info, bytes: await readFile(real) };
}

export const TOOLS = [
  {
    name: "verify_csv",
    description:
      "Deterministically verify a CSV deliverable (inline UTF-8 text or file path) against a HandoffProof YAML or JSON contract using exact BigInt fixed-point arithmetic. Returns pass/fail rule results, v1 receipt, and a standard in-toto Statement v1 JSON attestation.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        csv: {
          type: "string",
          description: "Inline UTF-8 CSV text (provide either csv or csvPath)."
        },
        csvPath: {
          type: "string",
          description: "Path to a local UTF-8 CSV file up to 5 MiB inside the allowed root directory (provide either csv or csvPath). Relative paths resolve against that root."
        },
        contract: {
          description: "Acceptance contract as YAML/JSON text or a v1 specification object (provide either contract or contractPath).",
          oneOf: [{ type: "string" }, { type: "object" }]
        },
        contractPath: {
          type: "string",
          description: "Path to a local handoff.yaml or JSON contract file inside the allowed root directory (provide either contract or contractPath). Relative paths resolve against that root."
        },
        subjectName: {
          type: "string",
          description: "Optional artifact name recorded in the in-toto Statement v1 subject."
        },
        reviewer: {
          type: "string",
          description: "Optional unauthenticated reviewer label (max 80 chars)."
        },
        decision: {
          type: "string",
          enum: ["unreviewed", "accepted", "rejected"],
          description: "Optional human review decision."
        },
        timestamp: {
          type: "string",
          description: "Optional ISO-8601 UTC timestamp for deterministic testing."
        }
      }
    }
  },
  {
    name: "validate_contract",
    description:
      "Parse and validate a HandoffProof v1 acceptance contract (YAML or JSON text, object, or file path) and return its normalized canonical specification, YAML serialization, and SHA-256 digest.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        contract: {
          description: "Contract as YAML/JSON text or a v1 specification object (provide either contract or contractPath).",
          oneOf: [{ type: "string" }, { type: "object" }]
        },
        contractPath: {
          type: "string",
          description: "Path to a local handoff.yaml or JSON contract file inside the allowed root directory."
        }
      }
    }
  }
];

async function loadContractSpec(args) {
  const hasInline = args.contract !== undefined && args.contract !== null;
  const hasPath = typeof args.contractPath === "string" && args.contractPath.trim().length > 0;
  if (!hasInline && !hasPath) throw Error("Provide either contract or contractPath");
  if (hasInline && hasPath) throw Error("Provide only one of contract or contractPath");

  let rawSpec;
  if (hasPath) {
    const raw = await readSandboxedFile(args.contractPath, "utf8");
    rawSpec = parseContractText(raw);
  } else if (typeof args.contract === "string") {
    rawSpec = parseContractText(args.contract);
  } else if (typeof args.contract === "object" && !Array.isArray(args.contract)) {
    rawSpec = args.contract;
  } else {
    throw Error("contract must be a YAML/JSON string or specification object");
  }
  return contract(rawSpec);
}

async function loadCsvBytes(args) {
  const hasInline = typeof args.csv === "string";
  const hasPath = typeof args.csvPath === "string" && args.csvPath.trim().length > 0;
  if (!hasInline && !hasPath) throw Error("Provide either csv or csvPath");
  if (hasInline && hasPath) throw Error("Provide only one of csv or csvPath");

  if (hasPath) {
    const { bytes: buf, info } = await readSandboxedFile(args.csvPath);
    if (info.size > LIMIT) throw Error("CSV exceeds 5 MiB");
    return {
      bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
      defaultName: basename(args.csvPath)
    };
  }
  const bytes = new TextEncoder().encode(args.csv);
  if (bytes.byteLength > LIMIT) throw Error("CSV exceeds 5 MiB");
  return { bytes, defaultName: "inline.csv" };
}

async function callVerifyCsv(args = {}) {
  try {
    if (!args || typeof args !== "object" || Array.isArray(args)) {
      throw Error("arguments must be an object");
    }
    const [spec, { bytes, defaultName }] = await Promise.all([
      loadContractSpec(args),
      loadCsvBytes(args)
    ]);
    const decision = args.decision ?? "unreviewed";
    if (!VALID_DECISIONS.has(decision)) {
      throw Error(`Unsupported decision "${decision}"`);
    }
    const reviewer = typeof args.reviewer === "string" ? args.reviewer.trim() : "";
    if (reviewer.length > 80) throw Error("reviewer must be at most 80 characters");

    const receipt = await verify(bytes, spec);
    if (decision === "accepted" && receipt.result !== "pass") {
      throw Error("Acceptance requires all checks to pass.");
    }

    const review = args.reviewer !== undefined || args.decision !== undefined
      ? { label: reviewer, decision }
      : undefined;
    const subjectName = typeof args.subjectName === "string" && args.subjectName.trim()
      ? args.subjectName.trim()
      : defaultName;
    const fullReceipt = review ? { ...receipt, specification: spec, review } : { ...receipt, specification: spec };
    const inTotoStatement = toInTotoStatement(fullReceipt, {
      subjectName,
      specification: spec,
      ...(review ? { review } : {}),
      ...(typeof args.timestamp === "string" && args.timestamp.trim() ? { timestamp: args.timestamp.trim() } : {})
    });

    const payload = {
      result: receipt.result,
      passed: receipt.result === "pass",
      rows: receipt.rows,
      fileSha256: receipt.fileSha256,
      specSha256: receipt.specSha256,
      checks: receipt.checks,
      receipt: fullReceipt,
      inTotoStatement
    };
    return {
      content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
      structuredContent: payload,
      isError: false
    };
  } catch (err) {
    return {
      content: [{ type: "text", text: JSON.stringify({ error: err.message }, null, 2) }],
      isError: true
    };
  }
}

async function callValidateContract(args = {}) {
  try {
    if (!args || typeof args !== "object" || Array.isArray(args)) {
      throw Error("arguments must be an object");
    }
    const spec = await loadContractSpec(args);
    const specSha256 = await sha(new TextEncoder().encode(JSON.stringify(spec)));
    const yaml = formatYaml(spec);
    const payload = { valid: true, specSha256, specification: spec, yaml };
    return {
      content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
      structuredContent: payload,
      isError: false
    };
  } catch (err) {
    return {
      content: [{ type: "text", text: JSON.stringify({ valid: false, error: err.message }, null, 2) }],
      isError: true
    };
  }
}

function rpcOk(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

export async function handleRpcMessage(msg) {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
    return rpcError(null, -32600, "Invalid Request");
  }
  const { id, method, params } = msg;
  const isNotification = id === undefined;

  if (msg.jsonrpc !== "2.0" || typeof method !== "string") {
    return isNotification ? null : rpcError(id, -32600, "Invalid Request");
  }

  if (method === "notifications/initialized" || method.startsWith("notifications/")) {
    return null;
  }

  if (method === "initialize") {
    const protocolVersion =
      params && typeof params.protocolVersion === "string" && params.protocolVersion.trim()
        ? params.protocolVersion.trim()
        : DEFAULT_PROTOCOL_VERSION;
    return rpcOk(id, {
      protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: SERVER_NAME, version: SERVER_VERSION }
    });
  }

  if (method === "ping") {
    return rpcOk(id, {});
  }

  if (method === "tools/list") {
    return rpcOk(id, { tools: TOOLS });
  }

  if (method === "tools/call") {
    if (!params || typeof params !== "object" || typeof params.name !== "string") {
      return rpcError(id, -32602, "Invalid params: tool name required");
    }
    if (params.name === "verify_csv") {
      return rpcOk(id, await callVerifyCsv(params.arguments ?? {}));
    }
    if (params.name === "validate_contract") {
      return rpcOk(id, await callValidateContract(params.arguments ?? {}));
    }
    return rpcError(id, -32602, `Unknown tool: ${params.name}`);
  }

  return isNotification ? null : rpcError(id, -32601, `Method not found: ${method}`);
}

export function startStdioServer(input = process.stdin, output = process.stdout) {
  input.setEncoding("utf8");
  let buffer = "";
  let queue = Promise.resolve();

  const enqueueLine = rawLine => {
    const line = rawLine.trim();
    if (!line) return;
    queue = queue.then(async () => {
      let response;
      try {
        const msg = JSON.parse(line);
        response = await handleRpcMessage(msg);
      } catch {
        response = rpcError(null, -32700, "Parse error");
      }
      if (response !== null && response !== undefined) {
        output.write(JSON.stringify(response) + "\n");
      }
    });
  };

  input.on("data", chunk => {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      enqueueLine(line);
    }
  });

  input.on("end", () => {
    if (buffer.trim()) enqueueLine(buffer);
    buffer = "";
  });

  return () => queue;
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
  } catch {
    return fileURLToPath(import.meta.url) === resolve(process.argv[1]);
  }
}

if (isMainModule()) {
  try {
    const opts = parseMcpArgs(process.argv.slice(2));
    if (opts.help) {
      process.stdout.write(`HandoffProof MCP server v${SERVER_VERSION}

Usage:
  handoffproof-mcp [--root <directory>]

Reads JSON-RPC 2.0 MCP messages from stdin. File-path tools may only read
csvPath and contractPath values that resolve inside the allowed root
directory after symlink resolution.

Root directory:
  --root <directory>         Allowed filesystem root (default: cwd)
  HANDOFFPROOF_ROOT          Same setting when --root is omitted
`);
      process.exit(0);
    }
    if (opts.root) configureAllowedRoot(opts.root);
    await resolveAllowedRoot();
    startStdioServer();
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    process.exit(1);
  }
}
