import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // The wall between companies: app code uses dbFor(user.org.id). Only sign-in and the HR key check run before we know the company, and the job runner lists them all.
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/lib/db.ts", "src/lib/auth/accounts.ts", "src/lib/auth/actions.ts", "src/lib/auth/codes.ts", "src/lib/auth/hr-key.ts", "src/lib/auth/load-user.ts", "src/lib/jobs/runner.ts", "src/app/login/page.tsx"],
    rules: {
      "no-restricted-imports": ["error", {
        paths: [{ name: "@/lib/db", importNames: ["allCompaniesDb"], message: "This reads every company. Use dbFor(user.org.id)." }],
        patterns: [
          { regex: "^\\.{1,2}/(.*/)?db$", message: 'Import from "@/lib/db".' },
          { regex: "generated/prisma/client$|^@prisma/client$", message: "Use dbFor(user.org.id) from @/lib/db." },
        ],
      }],
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/lib/audit.ts"],
    rules: {
      "no-restricted-syntax": ["error", {
        selector: "MemberExpression[object.property.name='auditLog'][property.name=/^(create|update|upsert|delete)/]",
        message: "Audit rows are numbered and sealed. Use writeAudit() from @/lib/audit, and never change or delete one.",
      }],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Vendored Caret UI library (copied in as source) and generated Prisma client.
    "src/components/**",
    "src/generated/**",
  ]),
]);

export default eslintConfig;
