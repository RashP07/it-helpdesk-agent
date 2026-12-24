import { config } from "dotenv";
import { defineConfig } from "prisma/config";

// Same env file the Next.js app reads, so there is one place for DATABASE_URL.
config({ path: ".env" });

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx prisma/seed.ts",
  },
  datasource: {
    url: process.env["DATABASE_URL"],
  },
});
