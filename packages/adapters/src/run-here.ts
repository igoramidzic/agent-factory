import { spawn } from "node:child_process";
import { NETWORK_CHECK_MS, type NetworkSide } from "@af/core";

/** Runs a fixed program beside this process, on its network, without its settings. */
export const runHere: NetworkSide = (program, input, signal) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=commonjs", "-e", program], {
      env: {},
      signal,
      timeout: NETWORK_CHECK_MS,
      stdio: ["pipe", "pipe", "ignore"],
    });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
    child.on("error", reject);
    child.on("close", () => resolve(output));
    // A child that ended early leaves nobody to read this.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
