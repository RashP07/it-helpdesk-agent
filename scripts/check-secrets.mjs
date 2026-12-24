// Fails if a secret, an .env file or a database is in git. Prints file names only, never the value found.
// It reads what git tracks (the staged version), so your own ignored .env is never opened.
import { execFileSync } from "node:child_process";

const git = (...args) => execFileSync("git", args, { maxBuffer: 256 * 1024 * 1024 });

const badFile = (f) => {
  const name = f.split("/").pop();
  return (/^\.env/.test(name) && f !== ".env.example") || /\.(db|sqlite3?|pem|p12|pfx)(-\w+)?$/i.test(name);
};

const patterns = {
  "AI provider key": /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{20,}/,
  "GitHub token": /gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/,
  "AWS key": /AKIA[0-9A-Z]{16}/,
  "Google key": /AIza[0-9A-Za-z_-]{30,}/,
  "Slack token": /xox[abprs]-[A-Za-z0-9-]{10,}/,
  "private key": /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  "database password": /postgres(?:ql)?:\/\/[^\s:/@"'<>]+:[^\s@"'<>]+@(?!localhost|127\.0\.0\.1)/,
};

const problems = [];
const files = git("ls-files", "-z").toString().split("\0").filter(Boolean);

for (const file of files) {
  if (badFile(file)) {
    problems.push(`${file}: this kind of file must not be in git`);
    continue;
  }
  const text = git("show", `:${file}`).toString("latin1");
  for (const [name, re] of Object.entries(patterns)) if (re.test(text)) problems.push(`${file}: looks like it holds a ${name}`);
  if (file === ".env.example") {
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*(\w*(?:KEY|SECRET|TOKEN|PASSWORD)\w*)\s*=\s*["']?[^\s"'#]/);
      if (m) problems.push(`${file}: ${m[1]} must be empty`);
    }
  }
}

if (problems.length) {
  console.error("Secrets check failed:\n" + problems.map((p) => `- ${p}`).join("\n"));
  process.exit(1);
}
console.log(`Secrets check passed: ${files.length} files.`);
