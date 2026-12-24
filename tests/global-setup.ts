import { execSync } from "node:child_process";
import { rmSync } from "node:fs";

/** Fresh test database: delete, apply all migrations, load the seed company. */
export default function setup() {
  const env = { ...process.env, DATABASE_URL: "file:./test.db" };
  rmSync("test.db", { force: true });
  execSync("npx prisma migrate deploy", { env, stdio: "ignore" });
  execSync("npx tsx prisma/seed.ts", { env, stdio: "ignore" });
}
