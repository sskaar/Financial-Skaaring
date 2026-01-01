/**
 * Interactive first-time setup: `npm run setup`.
 *
 * Walks through everything the app needs and writes `.env`:
 *   - the household password (stored only as a hash) and the two generated secrets,
 *   - the Anthropic API key (receipts and categorization),
 *   - Plaid credentials, checked against Plaid before they are saved,
 *   - the timezone and an optional backup folder.
 * Then it creates the database, loads the starter budget, optionally adds accounts by hand, and
 * optionally builds and starts the app.
 *
 * Safe to run again: values already in `.env` are kept unless you choose to change them, and the
 * database steps are idempotent. Nothing here is sent anywhere except the Plaid check.
 */
import { spawn, execSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { config as loadDotenv } from "dotenv";
import { hashPassword } from "../src/server/auth/session";

const ENV_PATH = ".env";
const TEMPLATE_PATH = ".env.example";

// ---------------------------------------------------------------- prompting

let muted = false;
const output = new Writable({
  write(chunk, encoding, callback) {
    if (!muted) process.stdout.write(chunk, encoding);
    callback();
  },
});
const rl = createInterface({ input: process.stdin, output, terminal: Boolean(process.stdin.isTTY) });

async function ask(question: string, options: { secret?: boolean; fallback?: string } = {}): Promise<string> {
  const hint = options.fallback ? ` [${options.fallback}]` : "";
  process.stdout.write(`${question}${hint}: `);
  muted = Boolean(options.secret);
  const answer = (await rl.question("")).trim();
  muted = false;
  if (options.secret) process.stdout.write("\n");
  return answer || options.fallback || "";
}

async function confirm(question: string, defaultYes: boolean): Promise<boolean> {
  const answer = (await ask(`${question} (${defaultYes ? "Y/n" : "y/N"})`)).toLowerCase();
  if (!answer) return defaultYes;
  return answer === "y" || answer === "yes";
}

const say = (text = "") => console.log(text);
const heading = (text: string) => say(`\n== ${text} ==`);

// ---------------------------------------------------------------- .env file

function parseEnv(text: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if (/^(".*"|'.*')$/.test(value)) value = value.slice(1, -1);
    values.set(match[1], value);
  }
  return values;
}

function quote(value: string): string {
  if (!/["'\\\s#]/.test(value)) return `"${value}"`;
  if (!value.includes("'")) return `'${value}'`;
  return `"${value.replace(/"/g, '\\"')}"`;
}

/** Sets KEY in the text, uncommenting a template line for it if there is one, else appending. */
function setKey(text: string, key: string, value: string): string {
  const line = `${key}=${quote(value)}`;
  const pattern = new RegExp(`^(#\\s*)?${key}=.*$`, "m");
  return pattern.test(text) ? text.replace(pattern, () => line) : `${text.replace(/\s*$/, "\n")}${line}\n`;
}

// ---------------------------------------------------------------- helpers

function run(command: string): void {
  execSync(command, { stdio: "inherit" });
}

function validTimezone(name: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

async function checkPlaid(): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const { realPlaidAdapter } = await import("../src/server/plaid/adapter");
    await realPlaidAdapter.createLinkToken("bank");
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

// ---------------------------------------------------------------- main

async function main(): Promise<void> {
  say("Household Budgeting App: first-time setup");
  say("Press Enter to accept a default shown in [brackets]. Secrets you type are hidden.");

  const major = Number(process.versions.node.split(".")[0]);
  if (major < 22) {
    throw new Error(`Node.js 22 or newer is required (this is ${process.versions.node}).`);
  }
  if (!existsSync(TEMPLATE_PATH)) {
    throw new Error(`${TEMPLATE_PATH} not found. Run this from the project's root folder.`);
  }

  let text: string;
  if (existsSync(ENV_PATH)) {
    text = readFileSync(ENV_PATH, "utf8");
    say("\nFound an existing .env. Values already set are kept unless you choose to change them.");
  } else {
    copyFileSync(TEMPLATE_PATH, ENV_PATH);
    text = readFileSync(ENV_PATH, "utf8");
  }
  const existing = parseEnv(text);
  const has = (key: string) => Boolean(existing.get(key));
  const set = (key: string, value: string) => {
    text = setKey(text, key, value);
    existing.set(key, value);
    process.env[key] = value;
  };
  const save = () => writeFileSync(ENV_PATH, text);

  // ---- Login
  heading("Household login");
  say("One shared password protects the whole app. Only a hash of it is stored.");
  if (!has("AUTH_PASSWORD_HASH") || (await confirm("A password is already set. Change it?", false))) {
    for (;;) {
      const password = await ask("Choose a password (at least 12 characters)", { secret: true });
      if (password.length < 12) {
        say("That is too short. A few unrelated words works well.");
        continue;
      }
      const again = await ask("Type it again", { secret: true });
      if (again !== password) {
        say("Those did not match. Try again.");
        continue;
      }
      set("AUTH_PASSWORD_HASH", hashPassword(password));
      break;
    }
  }
  if (!has("AUTH_SESSION_SECRET")) set("AUTH_SESSION_SECRET", randomBytes(32).toString("hex"));
  if (!has("DATA_ENCRYPTION_KEY")) {
    set("DATA_ENCRYPTION_KEY", randomBytes(32).toString("hex"));
    say("\nGenerated DATA_ENCRYPTION_KEY, which encrypts your saved bank connections.");
    say("Keep a copy of the value in .env somewhere safe, outside your backups. Without it, every");
    say("bank has to be linked again if you ever restore from a backup.");
  }
  save();

  // ---- Timezone
  heading("Timezone");
  if (!has("APP_TIMEZONE")) {
    say("Every month and day in the app is cut at midnight in one timezone. Choose it once and leave it.");
    const detected = Intl.DateTimeFormat().resolvedOptions().timeZone || "America/Chicago";
    for (;;) {
      const zone = await ask("Timezone (an IANA name such as America/New_York or Europe/London)", { fallback: detected });
      if (validTimezone(zone)) {
        set("APP_TIMEZONE", zone);
        break;
      }
      say(`"${zone}" is not a valid timezone name.`);
    }
    save();
  } else {
    say(`Using ${existing.get("APP_TIMEZONE")} (already set).`);
  }

  // ---- Anthropic
  heading("AI (receipts and categorization)");
  say("Create a key at https://console.anthropic.com/. Usage and estimated cost show in Settings.");
  if (!has("ANTHROPIC_API_KEY") || (await confirm("A key is already set. Replace it?", false))) {
    const key = await ask("Anthropic API key (Enter to skip and add it to .env later)", { secret: true });
    if (key) set("ANTHROPIC_API_KEY", key);
    else if (!has("ANTHROPIC_API_KEY")) say("Skipped. Receipts and AI categorization stay off until a key is set.");
    save();
  }

  // ---- Plaid
  heading("Bank sync (Plaid)");
  say("Plaid connects your banks. Sign up at https://dashboard.plaid.com/, then copy the client ID and");
  say("secret from Team Settings > Keys. Start in Sandbox (fake banks), and switch to Production when you");
  say("are ready to link real accounts.");
  const configured = has("PLAID_CLIENT_ID") && has("PLAID_SECRET");
  const wantPlaid = await confirm(configured ? "Plaid is already configured. Change it?" : "Set up Plaid now?", !configured);
  if (wantPlaid) {
    const clientId = await ask("Plaid client ID", { fallback: existing.get("PLAID_CLIENT_ID") || undefined });
    const secret = await ask("Plaid secret", { secret: true });
    let environment = (await ask('Environment ("sandbox" or "production")', { fallback: existing.get("PLAID_ENV") || "sandbox" })).toLowerCase();
    if (environment !== "sandbox" && environment !== "production") {
      say(`"${environment}" is not valid; using sandbox.`);
      environment = "sandbox";
    }
    let redirect = "";
    if (environment === "production") {
      say("\nMany real banks sign in through their own website and send you back to this app. That needs an");
      say("HTTPS address registered under Allowed redirect URIs in the Plaid dashboard (Team Settings > API).");
      redirect = await ask("Redirect URI (Enter to skip)", { fallback: existing.get("PLAID_REDIRECT_URI") || undefined });
    }
    if (clientId && secret) {
      set("PLAID_CLIENT_ID", clientId);
      set("PLAID_SECRET", secret);
      set("PLAID_ENV", environment);
      if (redirect) set("PLAID_REDIRECT_URI", redirect);
      say("\nChecking these credentials with Plaid...");
      const result = await checkPlaid();
      if (result.ok) say("Plaid accepted them.");
      else {
        say(`Plaid rejected them: ${result.error}`);
        say("They are saved anyway. Fix them in .env or run this setup again.");
      }
      save();
    } else {
      say("A client ID and secret are both needed, so nothing was changed.");
    }
  }

  // ---- Backups
  heading("Backups");
  say("`npm run backup` copies the database and receipt photos. Pointing it at a different disk or a");
  say("synced folder protects you if this machine's drive fails.");
  if (!has("BACKUP_DEST_DIR")) {
    const dir = await ask("Backup folder (Enter for ./backups on this machine)");
    if (dir) set("BACKUP_DEST_DIR", dir);
    save();
  } else {
    say(`Backups go to ${existing.get("BACKUP_DEST_DIR")} (already set).`);
  }

  // ---- Database
  heading("Database");
  loadDotenv({ override: true });
  run("npx prisma migrate deploy");
  run("npx prisma db seed");

  // ---- Accounts
  heading("Accounts");
  say("Bank accounts are normally added in the app (Settings > Connect a bank account), which links");
  say("them through Plaid. You can also add an account by hand now, such as one you will link later or");
  say("track without a connection.");
  if (await confirm("Add an account by hand now?", false)) {
    const { createAccount } = await import("../src/server/import/accounts");
    for (;;) {
      const name = await ask("Account name (Enter when finished)");
      if (!name) break;
      const institution = await ask("Institution (optional)");
      try {
        await createAccount({ name, institution });
        say(`Added ${name}.`);
      } catch (err) {
        say(`Could not add it: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const { prisma } = await import("../src/server/db");
    await prisma.$disconnect();
  }

  // ---- Finish
  heading("Setup complete");
  say("Next:");
  say("  1. npm run build && npm start     then open http://localhost:3000 and sign in");
  say("  2. Settings > Connect a bank account, or add an account by hand");
  say("  3. Budget: add your paychecks and set a planned amount for each line");
  say("  4. To keep it running and syncing on a schedule, see the README (Hosting)");

  if (await confirm("\nBuild and start the app now?", false)) {
    rl.close();
    run("npm run build");
    say("\nStarting on http://localhost:3000 (press Ctrl+C to stop).");
    const server = spawn("npm", ["start"], { stdio: "inherit", shell: true });
    await new Promise<void>((resolve) => server.on("exit", () => resolve()));
  }
}

main()
  .catch((err) => {
    console.error(`\nSetup stopped: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  })
  .finally(() => rl.close());
