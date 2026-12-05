import { unsupported, type CliResult } from "./cli";
import type { Backend } from "./types";

/** Whether `tailscale update` can install a new version here, from `tailscale update --dry-run`. */
export interface Updater {
  supported: boolean;
  /** Why it cannot, in Tailscale's words; empty when it can. */
  reason: string;
  /** What to run instead, when Tailscale names it (pacman on Arch). */
  command: string | null;
}

const SUPPORTED: Updater = { supported: true, reason: "", command: null };

/** One sentence without the links Tailscale appends ("…: https://…", "; see https://…"). */
function sentence(line: string): string {
  const s = line
    .replace(/[:;]?\s*(see\s+)?https?:\/\/\S+/gi, "")
    .trim()
    .replace(/[.:;,]+$/, "");
  return s ? `${s[0]!.toUpperCase()}${s.slice(1)}.` : "";
}

/**
 * Read a dry run. One that gets past the platform check prints the versions, or stops at "must
 * be root" for a user without root; both mean `tailscale update` works. Distro-managed installs
 * (Arch, NixOS, FreeBSD outside pkg) and other platforms refuse with "not supported".
 */
export function parseUpdateCheck(res: CliResult): Updater {
  if (res.code === 0 || res.timedOut) return SUPPORTED;
  if (unsupported(res))
    return {
      supported: false,
      reason: "This version of Tailscale cannot update itself.",
      command: null,
    };
  const text = res.stderr.trim() || res.stdout.trim();
  if (!/not supported/i.test(text)) return SUPPORTED;
  const quoted = [...text.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
  const cmd = quoted.at(-1) ?? null;
  return {
    supported: false,
    reason: sentence(text.split("\n")[0]!),
    command: cmd && !cmd.startsWith("sudo ") ? `sudo ${cmd}` : cmd,
  };
}

/** Ask Tailscale whether it can update itself; the dry run changes nothing and needs no root. */
export async function checkUpdate(backend: Backend): Promise<Updater> {
  const res = await backend.cli(["update", "--dry-run"], { timeoutMs: 20_000 });
  return parseUpdateCheck(res);
}
