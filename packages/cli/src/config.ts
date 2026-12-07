// Secure local credential storage for the Secondary CLI.
// Priority: explicit flags > SECONDARY_URL / SECONDARY_TOKEN env vars > ~/.config/secondary/config.json (0600).

import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface CliConfig {
  url: string;
  token: string;
  email?: string;
  savedAt?: string;
}

export function defaultConfigPath(): string {
  const xdg = process.env.XDG_CONFIG_HOME?.trim();
  const base = xdg || join(homedir(), ".config");
  return join(base, "secondary", "config.json");
}

export function loadConfig(configPath = defaultConfigPath()): Partial<CliConfig> {
  let file: Partial<CliConfig> = {};
  if (existsSync(configPath)) {
    try {
      const parsed = JSON.parse(readFileSync(configPath, "utf8")) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const o = parsed as Record<string, unknown>;
        if (typeof o.url === "string") file.url = o.url;
        if (typeof o.token === "string") file.token = o.token;
        if (typeof o.email === "string") file.email = o.email;
        if (typeof o.savedAt === "string") file.savedAt = o.savedAt;
      }
    } catch {
      file = {};
    }
  }
  const envUrl = process.env.SECONDARY_URL?.trim();
  const envToken = process.env.SECONDARY_TOKEN?.trim();
  return {
    ...file,
    ...(envUrl ? { url: envUrl } : {}),
    ...(envToken ? { token: envToken } : {}),
  };
}

export function saveConfig(cfg: CliConfig, configPath = defaultConfigPath()): void {
  const dir = dirname(configPath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const payload = `${JSON.stringify(
    {
      url: cfg.url.replace(/\/+$/, ""),
      token: cfg.token,
      ...(cfg.email ? { email: cfg.email } : {}),
      savedAt: cfg.savedAt ?? new Date().toISOString(),
    },
    null,
    2,
  )}\n`;
  writeFileSync(configPath, payload, { mode: 0o600 });
  try {
    chmodSync(configPath, 0o600);
  } catch {
    // Non-POSIX filesystems ignore chmod.
  }
}

export function clearConfig(configPath = defaultConfigPath()): boolean {
  if (!existsSync(configPath)) return false;
  unlinkSync(configPath);
  return true;
}

export function maskToken(token: string): string {
  if (!token) return "";
  if (token.length <= 12) return "••••";
  return `${token.slice(0, 8)}••••${token.slice(-4)}`;
}
