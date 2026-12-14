"use strict";
/*
 * Download an obfuscated Luau script from a URL, run devirt.js on it, and
 * assemble an artifact directory containing:
 *
 *   obfuscated.luau    - the downloaded (original, still obfuscated) script
 *   deobfuscated.luau  - the deobfuscated output
 *   logs/*.log         - every log file devirt produced (kept even on failure)
 *
 * usage: node src/run-url.js <url> <artifact-dir>
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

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

function collectLogs() {
  if (!fs.existsSync(work)) return 0;
  let count = 0;
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && e.name.endsWith(".log")) {
        fs.copyFileSync(p, path.join(logs, e.name));
        count++;
      }
    }
  };
  walk(work);
  return count;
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
    const devirt = path.join(__dirname, "devirt.js");
    const env = { ...process.env, DEVIRT_OUT: work };
    const res = spawnSync(process.execPath, [devirt, obf, deob], {
      stdio: "inherit",
      env,
      windowsHide: true,
    });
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
