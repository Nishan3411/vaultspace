import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

/** Builds the real server once; the integration tests start it as a separate process. */
export default function setup(): void {
  const root = resolve(import.meta.dirname, "../..");
  execFileSync("go", ["build", "-p", "3", "-o", "bin/vaultspace-test", "./cmd/vaultspace"], { cwd: root, stdio: "inherit" });
}
