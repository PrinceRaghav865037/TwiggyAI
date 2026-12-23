import { execSync } from "node:child_process";
export default function setup() { execSync("npx tsx --env-file=../../.env tests/e2e/cleanup.ts", { cwd: "../api", stdio: "inherit" }); }
