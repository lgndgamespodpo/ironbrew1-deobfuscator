# ironbrew1 deobfuscator

6k lines of pure js poetry.
supports luau, roblox and universal runtime mode 

usage: node src/devirt.js <obfuscated.luau> <out.luau>

## GitHub Actions workflow (URL input)

Use the **Deobfuscate from URL** workflow (`workflow_dispatch`). Supply `script_url`
pointing at the obfuscated `.luau` file and optionally `run_seconds` (defaults to
1800) to cap the slow capture/names steps. The workflow downloads it, deobfuscates it
on a Windows runner (required by the bundled `.exe` tools), and uploads an artifact
containing:

- `obfuscated.luau` — the original downloaded (still obfuscated) script
- `deobfuscated.luau` — the deobfuscated output
- `logs/*.log` — all devirt logs (uploaded even if the run fails)

devirt only prints at the very end, so the wrapper tails its log files to the
workflow console and emits a heartbeat every 30 s. During the long capture step
`rec.log` barely grows, so the heartbeat also reports `status.json` / `dump.jsonl`
progress (`seconds=`, `ibdump=`, `ibstat=`) plus a `stage=` inferred from the files
devirt leaves behind — a quiet run is still working, not hung.

Capture depth is controlled by `DEVIRT_PROBE_CALLS` (default 50000) and
`DEVIRT_PROBE_WORK` (default 2097152); these are passed into the harness config
and are required for the executor to find the VM dump on complex scripts.

The same behavior can be triggered locally with the URL wrapper:

```
node devert/src/run-url.js <url> <artifact-dir>
```

credits: <br>,
custom-luau-cli : really good cli <br> [semantic-lifter](https://github.com/luawl/semantic-lifter) : really good lifter
