// `npm run dev`: the Python API (:8000) and the Next.js app (:3000) together, on Windows, Mac and Linux.
// Ctrl+C stops both; if either one exits, the other is stopped too.
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { venvTool } from "./venv.mjs";

const api = spawn(venvTool("uvicorn"), ["backend.app:app", "--reload", "--port", "8000"], { stdio: "inherit" });
const web = spawn(process.execPath, [resolve("node_modules/next/dist/bin/next"), "dev"], { stdio: "inherit" });

function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    // Also ends the processes they started (uvicorn's reloader runs the API in a child process).
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    child.kill("SIGTERM");
  }
}

for (const [child, other] of [[api, web], [web, api]]) {
  child.on("exit", (code) => {
    process.exitCode ??= code ?? 0;
    stop(other);
  });
}

// Ctrl+C reaches both servers directly; wait for them to shut down instead of exiting first.
process.on("SIGINT", () => {});
process.on("SIGTERM", () => [api, web].forEach(stop));
