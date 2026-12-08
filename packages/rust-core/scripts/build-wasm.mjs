import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const outDir = resolve(root, "wasm");
const outFile = resolve(outDir, "secondary_core.wasm");
const builtFile = resolve(root, "target/wasm32-unknown-unknown/release/secondary_rust_core.wasm");

mkdirSync(outDir, { recursive: true });

const probe = spawnSync("cargo", ["--version"], { cwd: root, stdio: "pipe" });
if (probe.status === 0) {
  const res = spawnSync("cargo", ["build", "--target", "wasm32-unknown-unknown", "--release"], {
    cwd: root,
    stdio: "inherit",
  });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
  copyFileSync(builtFile, outFile);
  const kb = (statSync(outFile).size / 1024).toFixed(1);
  console.log(`@secondary/rust-core: built ${outFile} (${kb} KiB)`);
} else if (existsSync(outFile)) {
  const kb = (statSync(outFile).size / 1024).toFixed(1);
  console.log(`@secondary/rust-core: cargo not present, using prebuilt ${outFile} (${kb} KiB)`);
} else {
  console.error(
    "@secondary/rust-core: cargo not found and prebuilt wasm/secondary_core.wasm missing",
  );
  process.exit(1);
}
