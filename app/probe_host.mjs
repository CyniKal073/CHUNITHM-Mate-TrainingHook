/*
 * Persistent Frida host for the CHUNITHM training hook (v44 release).
 *
 * The REA CLI caps one instrumentation session at 60 seconds, which is too
 * short for a hands-on session. This host keeps one script loaded until the
 * stop file appears (or the safety limit is reached), then unloads the
 * script and detaches cleanly so the game keeps running.
 *
 * Usage (release):
 *   node probe_host.mjs --pid 1544 --script .\training_probe_v1.js ^
 *     --stop %LOCALAPPDATA%\CHUNITHM-TrainingHook\probe_host.stop ^
 *     --runtime-dir %LOCALAPPDATA%\CHUNITHM-TrainingHook ^
 *     --status %LOCALAPPDATA%\CHUNITHM-TrainingHook\probe_host_status.txt
 *
 * The script's "__TRAINING_RUNTIME_DIR__" placeholder is replaced with
 * --runtime-dir before load, so the injected probe and the external panel
 * agree on where state/log files live without any absolute build path.
 */

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const RUNTIME_TOKEN = "__TRAINING_RUNTIME_DIR__";

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith("--")) {
      continue;
    }
    const name = key.slice(2);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) {
      out[name] = true;
    } else {
      out[name] = value;
      i += 1;
    }
  }
  return out;
}

const args = parseArgs(process.argv);
const pid = Number(args.pid);
const scriptPath = args.script ? path.resolve(args.script) : null;
const stopPath = args.stop ? path.resolve(args.stop) : null;
const maxMinutes = Number(args["max-minutes"] ?? 180);
const runtimeDir = args["runtime-dir"]
  ? path.resolve(args["runtime-dir"])
  : path.dirname(scriptPath ?? ".");
const statusPath = args.status
  ? path.resolve(args.status)
  : path.join(runtimeDir, "probe_host_status.txt");

function stamp() {
  return new Date().toISOString();
}

function writeStatus(state, detail) {
  const text =
    `state=${state}` +
    ` pid=${Number.isInteger(pid) ? pid : 0}` +
    ` ts=${stamp()}` +
    ` detail=${String(detail ?? "").replace(/\r?\n/g, " ")}` +
    "\n";
  try {
    fs.mkdirSync(path.dirname(statusPath), { recursive: true });
    fs.writeFileSync(statusPath, text, "utf8");
  } catch (error) {
    console.error(`${stamp()} status write failed: ${error}`);
  }
}

if (!Number.isInteger(pid) || pid <= 0) {
  console.error("missing --pid");
  writeStatus("error", "missing --pid");
  process.exit(2);
}
if (!scriptPath || !fs.existsSync(scriptPath)) {
  console.error("missing or unreadable --script");
  writeStatus("error", "missing script");
  process.exit(2);
}
if (!stopPath) {
  console.error("missing --stop");
  writeStatus("error", "missing stop path");
  process.exit(2);
}

writeStatus("starting", path.basename(scriptPath));
fs.mkdirSync(runtimeDir, { recursive: true });
fs.rmSync(stopPath, { force: true });

/*
 * The launcher uses this pid file to tell "hook running" from "hook gone".
 * It is removed on every exit path, so a stale file cannot fake a session.
 */
const pidPath = path.join(runtimeDir, "probe_host.pid");
try {
  fs.writeFileSync(pidPath, String(process.pid), "utf8");
} catch (error) {
  console.error(`${stamp()} pid file write failed: ${error}`);
}
process.on("exit", () => {
  try {
    fs.rmSync(pidPath, { force: true });
  } catch (_) {
    /* best effort */
  }
});

let frida = null;
try {
  const requireHere = createRequire(import.meta.url);
  frida = args.frida
    ? requireHere(path.resolve(args.frida))
    : requireHere("frida");
} catch (error) {
  console.error(`${stamp()} frida module load failed: ${error}`);
  writeStatus("error", `frida_load_failed ${error}`);
  process.exit(3);
}

const rawSource = fs.readFileSync(scriptPath, "utf8");
if (!rawSource.includes(RUNTIME_TOKEN)) {
  console.error(`${stamp()} warning: ${RUNTIME_TOKEN} not found in script`);
}
const escapedRuntimeDir = runtimeDir.split("\\").join("\\\\");
const source = rawSource.split(RUNTIME_TOKEN).join(escapedRuntimeDir);

const startedAt = Date.now();
const deadline = maxMinutes > 0 ? startedAt + maxMinutes * 60_000 : Infinity;
let stopping = false;
let loaded = false;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let session;
try {
  session = await frida.attach(pid);
} catch (error) {
  console.error(`${stamp()} attach failed: ${error}`);
  writeStatus("error", `attach_failed ${error}`);
  process.exit(4);
}
console.log(`${stamp()} attached pid=${pid} script=${path.basename(scriptPath)}`);
writeStatus("attached", `pid=${pid}`);

const script = await session.createScript(source, {
  name: path.basename(scriptPath),
});

script.message.connect((message) => {
  const text =
    message && message.type === "send"
      ? JSON.stringify(message.payload)
      : JSON.stringify(message);
  console.log(`${stamp()} [script] ${text}`);
  const payload = message && message.type === "send" ? message.payload : null;
  if (payload && payload.event === "probe_loaded") {
    loaded = true;
    writeStatus("loaded", `version=${payload.version}`);
  }
  if (message && message.type === "error") {
    writeStatus("error", message.description ?? "script error");
  }
});

session.detached.connect((reason) => {
  console.log(`${stamp()} session detached reason=${reason}`);
  if (!loaded && !stopping) {
    writeStatus("error", `detached ${reason}`);
  }
  stopping = true;
});

try {
  await script.load();
} catch (error) {
  console.error(`${stamp()} script load failed: ${error}`);
  writeStatus("error", `load_failed ${error}`);
  try {
    await session.detach();
  } catch (_) {
    /* best effort */
  }
  process.exit(5);
}
console.log(`${stamp()} script loaded; stop file=${stopPath}`);
if (!loaded) {
  writeStatus("loading", "script loaded, waiting for probe_loaded");
}

async function shutdown(reason) {
  if (stopping) {
    return;
  }
  stopping = true;
  console.log(`${stamp()} unloading reason=${reason}`);
  try {
    await script.unload();
  } catch (error) {
    console.error(`${stamp()} unload error: ${error}`);
  }
  try {
    await session.detach();
  } catch (error) {
    console.error(`${stamp()} detach error: ${error}`);
  }
  writeStatus("stopped", reason);
  console.log(`${stamp()} detached`);
}

process.on("SIGINT", () => {
  void shutdown("sigint");
});

while (!stopping) {
  if (fs.existsSync(stopPath)) {
    await shutdown("stop_file");
    break;
  }
  if (Date.now() > deadline) {
    await shutdown("max_minutes");
    break;
  }
  await sleep(500);
}

await sleep(200);
process.exit(0);
