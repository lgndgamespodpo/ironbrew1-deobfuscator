"use strict";
/*
 * Download an obfuscated Luau script from a URL, run devirt.js on it, and
 * assemble an artifact directory containing:
 *
 *   obfuscated.luau    - the downloaded (original, still obfuscated) script
 *   deobfuscated.luau  - the deobfuscated output
 *   logs/*.log         - every log file devirt produced (kept even on failure)
 *
 * devirt.js is quiet while it works (it writes progress to log files), so we
 * tail those logs to stdout and emit a heartbeat to keep CI runs observable.
 *
 * usage: node src/run-url.js <url> <artifact-dir>
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const usg = "usage: node src/run-url.js <url> <artifact-dir>";
const [url, artifactArg] = process.argv.slice(2);
if (!url || !artifactArg) {
  console.error(usg);
  process.exit(2);
}

const artifacts = path.resolve(artifactArg);
const obf = path.join(artifacts, "obfuscated.luau");
const deob = path.join(artifacts, "deobfuscated.luau");
const logs = path.join(artifacts, "logs");
// Keep devirt's working files outside the artifact dir so only the three
// requested outputs end up in the uploaded artifact. DEVIRT_OUT preserves
// the logs instead of wiping them on exit.
const work = fs.mkdtempSync(path.join(os.tmpdir(), "ib1-devirt-url-"));

fs.mkdirSync(logs, { recursive: true });

function logFiles(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && e.name.endsWith(".log")) out.push(p);
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}

function findFiles(dir, name) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && e.name === name) out.push(p);
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}

function collectLogs() {
  let count = 0;
  for (const p of logFiles(work)) {
    fs.copyFileSync(p, path.join(logs, path.basename(p)));
    count++;
  }
  // Capture diagnostics live in .json/.jsonl, not *.log; keep them too so a
  // stalled capture can be diagnosed from the uploaded artifact.
  const extras = [["status.json", "capture-status.json"], ["dump.jsonl", "capture-dump.jsonl"], ["dump.json", "dump.json"]];
  for (const [src, dest] of extras) {
    for (const p of findFiles(work, src)) {
      fs.copyFileSync(p, path.join(logs, dest));
      count++;
    }
  }
  return count;
}

// devirt's progress is inferred from the working files it leaves behind.
function stageState() {
  if (!fs.existsSync(work)) return "";
  let d = "";
  for (const e of fs.readdirSync(work, { withFileTypes: true })) {
    if (e.isDirectory()) { d = path.join(work, e.name); break; }
  }
  if (!d) return "stage=init";
  const checks = [
    ["emitted.luau", "emit/names"],
    ["ir.json", "frontend"],
    ["handoff.json", "lift"],
    ["dump.json", "capture-done"],
    ["rec/cap/dump.jsonl", "capture"],
    ["rec/harness.luau", "capture-starting"],
    ["rec/patched.luau", "inst-done"],
    ["rec/in.ast", "ast-done"],
  ];
  for (const [rel, label] of checks) {
    if (fs.existsSync(path.join(d, rel))) return `stage=${label}`;
  }
  return "stage=init";
}

// The capture step writes to status.json / dump.jsonl, not to *.log, so rec.log
// can look frozen for the whole capture. Surface those files in the heartbeat.
function captureState() {
  const bits = [];
  for (const p of findFiles(work, "status.json")) {
    let got = false;
    try {
      const j = JSON.parse(fs.readFileSync(p, "latin1"));
      if (typeof j.seconds === "number") { bits.push(`seconds=${j.seconds}`); got = true; }
    } catch (_) { /* file still being written */ }
    if (!got) bits.push("status=pending");
  }
  for (const p of findFiles(work, "dump.jsonl")) {
    const lines = fs.readFileSync(p, "latin1").split("\n").filter(Boolean);
    let dumps = 0, stats = 0, last = "";
    for (const ln of lines) {
      if (ln.includes('"tag":"ibdump"')) { dumps++; }
      else if (ln.includes('"tag":"ibstat"')) {
        stats++;
        const m = /"v":"(.*)"/.exec(ln);
        if (m) last = m[1].slice(0, 70);
      }
    }
    bits.push(`ibdump=${dumps} ibstat=${stats}`);
    if (last) bits.push(`last=${last}`);
  }
  return bits.join(" ");
}

// Print newly appended, complete lines from every devirt log.
function startTailing() {
  console.log("run-url: progress -> stage=init");
  const offsets = new Map();
  const timer = setInterval(() => {
    for (const p of logFiles(work)) {
      const st = fs.statSync(p, { throwIfNoEntry: false });
      if (!st) continue;
      const off = offsets.get(p) || 0;
      if (st.size <= off) continue;
      const size = st.size - off;
      const fd = fs.openSync(p, "r");
      const buf = Buffer.alloc(size);
      fs.readSync(fd, buf, 0, size, off);
      fs.closeSync(fd);
      const lines = buf.toString("latin1").split("\n");
      for (const line of lines.slice(0, -1)) {
        if (line.trim()) console.log(`[${path.basename(p)}] ${line.trimEnd()}`);
      }
      // latin1 => one byte per char, so this is the exact byte count consumed.
      const consumed = lines.slice(0, -1).reduce((n, l) => n + l.length + 1, 0);
      offsets.set(p, off + consumed);
    }
  }, 5000);

  // Print stage changes as soon as they happen (not just on the 30 s tick).
  let lastProgress = "";
  const watch = setInterval(() => {
    const cap = captureState();
    const m = /ibdump=(\d+)/.exec(cap);
    const now = `${stageState()}${m ? ` ibdump=${m[1]}` : ""}`;
    if (now !== lastProgress) {
      lastProgress = now;
      console.log(`run-url: progress -> ${now}`);
    }
  }, 5000);

  const hb = setInterval(() => {
    const logs = logFiles(work)
      .map((p) => `${path.basename(p)}=${fs.statSync(p).size}b`)
      .join(" ") || "no logs yet";
    const cap = captureState();
    console.log(`run-url: still running... ${stageState()} | ${logs}${cap ? ` | capture ${cap}` : ""}`);
  }, 30000);

  return () => { clearInterval(timer); clearInterval(watch); clearInterval(hb); };
}

async function download(u) {
  const res = await fetch(u, {
    redirect: "follow",
    headers: { "User-Agent": "ironbrew1-deobfuscator" },
  });
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status} ${res.statusText}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) throw new Error("downloaded file is empty (check the URL)");
  return buf;
}

function runDevirt() {
  return new Promise((resolve) => {
    const devirt = process.env.DEVIRT_JS || path.join(__dirname, "devirt.js");
    const env = { ...process.env, DEVIRT_OUT: work };
    const stopTailing = startTailing();
    console.log(`run-url: devirt work dir: ${work}`);
    const child = spawn(process.execPath, [devirt, obf, deob], {
      stdio: ["ignore", "inherit", "inherit"],
      env,
      windowsHide: true,
    });
    child.on("error", (e) => { stopTailing(); resolve({ error: e }); });
    child.on("close", (code) => { stopTailing(); resolve({ status: code }); });
  });
}

(async () => {
  let exit = 0;

  try {
    const buf = await download(url);
    fs.mkdirSync(artifacts, { recursive: true });
    fs.writeFileSync(obf, buf);
    console.log(`run-url: downloaded ${buf.length} bytes -> ${obf}`);
  } catch (e) {
    console.error(`run-url: ${e.message}`);
    exit = 1;
  }

  if (!exit) {
    console.log("run-url: starting devirt (this can take several minutes)...");
    const res = await runDevirt();
    if (res.error) {
      console.error(`run-url: devirt: ${res.error.message}`);
      exit = 1;
    } else if (res.status !== 0) {
      console.error(`run-url: devirt exited with ${res.status} (see logs)`);
      exit = 1;
    } else if (!fs.existsSync(deob)) {
      console.error("run-url: devirt produced no output");
      exit = 1;
    }
  }

  const nlogs = collectLogs();
  console.log(`run-url: collected ${nlogs} log file(s) -> ${logs}`);
  console.log(`run-url: artifacts in ${artifacts}`);

  process.exit(exit);
})().catch((e) => {
  console.error(`run-url: ${e && e.stack ? e.stack : String(e)}`);
  process.exit(1);
});
