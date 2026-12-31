#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { readFile, writeFile, stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verify, contract, sha, LIMIT } from "./engine.mjs";
import { parseContractText } from "./contract-yaml.mjs";
import { toInTotoStatement, renderPrintableHtml } from "./receipt-format.mjs";

const VERSION = "0.3.0";
const VALID_FORMATS = new Set(["receipt", "in-toto", "html"]);
const VALID_DECISIONS = new Set(["unreviewed", "accepted", "rejected"]);

const HELP_TEXT = `HandoffProof CLI v${VERSION} — Deterministic CSV deliverable verifier

Usage:
  handoffproof verify <csvPath> --contract <yamlOrJsonPath> [options]
  handoffproof validate <yamlOrJsonPath>
  npx handoffproof verify <csvPath> --contract <yamlOrJsonPath>

Options:
  -c, --contract <path>     Path to handoff.yaml or JSON contract (required for verify)
  -f, --format <fmt>        Output format: receipt (default) | in-toto | html
  -o, --out <path>          Write output to file instead of stdout
  --reviewer <label>        Optional reviewer label (max 80 chars)
  --decision <status>       unreviewed (default) | accepted | rejected
  --lang <en|zh>            Language for printable HTML report (default: en)
  --timestamp <iso>         Override ISO-8601 UTC timestamp for in-toto/html
  -h, --help                Show help
  -v, --version             Show version

Exit codes:
  0  All checks passed (or contract valid)
  2  One or more contract checks failed
  1  Usage, I/O, CSV, or contract parse error
`;

function parseArgs(argv) {
  const opts = {
    command: null,
    positionals: [],
    contractPath: null,
    format: "receipt",
    outPath: null,
    reviewer: "",
    decision: "unreviewed",
    lang: "en",
    timestamp: null,
    help: false,
    version: false
  };

  let i = 0;
  while (i < argv.length) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
      i++;
      continue;
    }
    if (arg === "-v" || arg === "--version") {
      opts.version = true;
      i++;
      continue;
    }
    const readVal = flag => {
      if (i + 1 >= argv.length) throw Error(`Missing value for ${flag}`);
      return argv[++i];
    };
    if (arg === "-c" || arg === "--contract") { opts.contractPath = readVal(arg); i++; continue; }
    if (arg.startsWith("--contract=")) { opts.contractPath = arg.slice("--contract=".length); i++; continue; }
    if (arg === "-f" || arg === "--format") { opts.format = readVal(arg); i++; continue; }
    if (arg.startsWith("--format=")) { opts.format = arg.slice("--format=".length); i++; continue; }
    if (arg === "-o" || arg === "--out") { opts.outPath = readVal(arg); i++; continue; }
    if (arg.startsWith("--out=")) { opts.outPath = arg.slice("--out=".length); i++; continue; }
    if (arg === "--reviewer") { opts.reviewer = readVal(arg); i++; continue; }
    if (arg.startsWith("--reviewer=")) { opts.reviewer = arg.slice("--reviewer=".length); i++; continue; }
    if (arg === "--decision") { opts.decision = readVal(arg); i++; continue; }
    if (arg.startsWith("--decision=")) { opts.decision = arg.slice("--decision=".length); i++; continue; }
    if (arg === "--lang") { opts.lang = readVal(arg); i++; continue; }
    if (arg.startsWith("--lang=")) { opts.lang = arg.slice("--lang=".length); i++; continue; }
    if (arg === "--timestamp") { opts.timestamp = readVal(arg); i++; continue; }
    if (arg.startsWith("--timestamp=")) { opts.timestamp = arg.slice("--timestamp=".length); i++; continue; }
    if (arg.startsWith("-")) throw Error(`Unknown option: ${arg}`);
    if (!opts.command) opts.command = arg;
    else opts.positionals.push(arg);
    i++;
  }
  return opts;
}

export async function runCli(argv, io = { stdout: process.stdout, stderr: process.stderr }) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    io.stderr.write(`Error: ${err.message}\n`);
    return 1;
  }

  if (opts.version) {
    io.stdout.write(`${VERSION}\n`);
    return 0;
  }
  if (opts.help || !opts.command) {
    io.stdout.write(HELP_TEXT);
    return opts.help ? 0 : 1;
  }

  if (opts.command === "validate") {
    const target = opts.positionals[0] || opts.contractPath;
    if (!target) {
      io.stderr.write("Error: Provide a YAML or JSON contract path to validate.\n");
      return 1;
    }
    try {
      const raw = await readFile(target, "utf8");
      const spec = contract(parseContractText(raw));
      const specSha256 = await sha(new TextEncoder().encode(JSON.stringify(spec)));
      const output = JSON.stringify({ valid: true, specSha256, specification: spec }, null, 2) + "\n";
      if (opts.outPath) await writeFile(opts.outPath, output, "utf8");
      else io.stdout.write(output);
      return 0;
    } catch (err) {
      io.stderr.write(`Error: ${err.message}\n`);
      return 1;
    }
  }

  if (opts.command !== "verify") {
    io.stderr.write(`Error: Unknown command "${opts.command}". Use "verify" or "validate".\n`);
    return 1;
  }

  const csvPath = opts.positionals[0];
  if (!csvPath) {
    io.stderr.write("Error: Missing <csvPath>. Usage: handoffproof verify <csvPath> --contract <path>\n");
    return 1;
  }
  if (!opts.contractPath) {
    io.stderr.write("Error: Missing --contract <yamlOrJsonPath>.\n");
    return 1;
  }
  if (!VALID_FORMATS.has(opts.format)) {
    io.stderr.write(`Error: Unsupported --format "${opts.format}". Expected receipt, in-toto, or html.\n`);
    return 1;
  }
  if (!VALID_DECISIONS.has(opts.decision)) {
    io.stderr.write(`Error: Unsupported --decision "${opts.decision}". Expected unreviewed, accepted, or rejected.\n`);
    return 1;
  }
  if (opts.reviewer.length > 80) {
    io.stderr.write("Error: --reviewer label must be at most 80 characters.\n");
    return 1;
  }

  try {
    const info = await stat(csvPath);
    if (info.size > LIMIT) throw Error("CSV exceeds 5 MiB");
    const [csvBuf, contractRaw] = await Promise.all([
      readFile(csvPath),
      readFile(opts.contractPath, "utf8")
    ]);
    const bytes = new Uint8Array(csvBuf.buffer, csvBuf.byteOffset, csvBuf.byteLength);
    const normalizedSpec = contract(parseContractText(contractRaw));
    const result = await verify(bytes, normalizedSpec);

    if (opts.decision === "accepted" && result.result !== "pass") {
      throw Error("Acceptance requires all checks to pass.");
    }

    const review = { label: opts.reviewer.trim(), decision: opts.decision };
    const subjectName = basename(csvPath);
    const receiptPayload = {
      ...result,
      specification: normalizedSpec,
      review
    };

    let output;
    if (opts.format === "in-toto") {
      const statement = toInTotoStatement(receiptPayload, {
        subjectName,
        specification: normalizedSpec,
        review,
        ...(opts.timestamp ? { timestamp: opts.timestamp } : {})
      });
      output = JSON.stringify(statement, null, 2) + "\n";
    } else if (opts.format === "html") {
      output = renderPrintableHtml(receiptPayload, {
        subjectName,
        specification: normalizedSpec,
        review,
        lang: opts.lang === "zh" ? "zh" : "en",
        ...(opts.timestamp ? { timestamp: opts.timestamp } : {})
      });
    } else {
      output = JSON.stringify(receiptPayload, null, 2) + "\n";
    }

    if (opts.outPath) {
      await writeFile(opts.outPath, output, "utf8");
    } else {
      io.stdout.write(output);
    }

    return result.result === "pass" ? 0 : 2;
  } catch (err) {
    io.stderr.write(`Error: ${err.message}\n`);
    return 1;
  }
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
  const code = await runCli(process.argv.slice(2));
  process.exit(code);
}
