#!/usr/bin/env bun
import { createCliRenderer } from "@opentui/core";
import { App } from "./app";
import { TailscaleBackend, findTailscaleBinary } from "./backend/tailscale";
import type { SudoMode } from "./backend/sudo";
import { BackendError } from "./backend/types";
import { NAME, VERSION } from "./meta";
import { theme } from "./theme";
import type { ViewId } from "./view";

interface Cli {
  sudo: SudoMode;
  refresh: number;
  details: boolean;
  mullvadPing: boolean;
  view: ViewId;
  bin?: string;
  help: boolean;
  version: boolean;
}

/** Names accepted for the optional view argument. */
const VIEWS: Record<string, ViewId> = {
  home: "home",
  exit: "exit",
  "exit-nodes": "exit",
  devices: "devices",
  network: "network",
  sharing: "sharing",
  settings: "settings",
};

function usage(): string {
  return `${NAME} ${VERSION} - Tailscale in your terminal, exit nodes first

Usage: ${NAME} [view] [options]

Views: home (default), exit, devices, network, sharing, settings

Options:
  --sudo              Run every change through sudo from the start
  --no-sudo           Never use sudo; changes then need root or the operator user
  --bin <path>        Path to the tailscale CLI (default: $TAILSCALE_BIN, PATH, known locations)
  --refresh <sec>     Auto-refresh interval in seconds (default 5, 0 disables)
  --no-details        Start with the exit-node details panel hidden (toggle with i)
  --no-mullvad-ping   Never contact api.mullvad.net; Mullvad nodes then have no latency
  -h, --help          Show this help
  -v, --version       Print the version

Keys: 1-6 switch views, arrows/jk move, Enter acts on the selection, / search,
      r refresh, ? every key and mouse gesture, q quit.

On Linux, changing Tailscale needs root or the operator user. ${NAME} asks for your
sudo password the first time a change needs it. To never be asked, run once:
  sudo tailscale set --operator=$USER
`;
}

function parseArgs(argv: string[]): Cli {
  const cli: Cli = {
    sudo: "auto",
    refresh: 5,
    details: true,
    mullvadPing: true,
    view: "home",
    help: false,
    version: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i]!;
    const eq = raw.indexOf("=");
    const flag = eq >= 0 ? raw.slice(0, eq) : raw;
    const inline = eq >= 0 ? raw.slice(eq + 1) : undefined;
    const value = (): string => {
      if (inline !== undefined) return inline;
      const next = argv[++i];
      if (next === undefined) {
        console.error(`${flag} needs a value`);
        process.exit(2);
      }
      return next;
    };
    if (!raw.startsWith("-") && VIEWS[raw]) {
      cli.view = VIEWS[raw];
      continue;
    }
    switch (flag) {
      case "--sudo":
        cli.sudo = "always";
        break;
      case "--no-sudo":
        cli.sudo = "never";
        break;
      case "--bin":
        cli.bin = value();
        break;
      case "--refresh": {
        const n = Number(value());
        if (!Number.isFinite(n) || n < 0) {
          console.error("--refresh must be a non-negative number of seconds");
          process.exit(2);
        }
        cli.refresh = n;
        break;
      }
      case "--no-details":
        cli.details = false;
        break;
      case "--no-mullvad-ping":
        cli.mullvadPing = false;
        break;
      case "-h":
      case "--help":
        cli.help = true;
        break;
      case "-v":
      case "--version":
        cli.version = true;
        break;
      default:
        console.error(
          `Unknown ${raw.startsWith("-") ? "option" : "view"}: ${raw}\n`,
        );
        console.error(usage());
        process.exit(2);
    }
  }
  return cli;
}

async function main(): Promise<void> {
  const cli = parseArgs(Bun.argv.slice(2));
  if (cli.help) {
    console.log(usage());
    return;
  }
  if (cli.version) {
    console.log(VERSION);
    return;
  }

  const bin = cli.bin ?? findTailscaleBinary();
  if (!bin) {
    console.error(
      "tailscale CLI not found. Install Tailscale, set TAILSCALE_BIN, or pass --bin <path>.",
    );
    process.exit(1);
  }
  const backend = new TailscaleBackend({
    bin,
    sudo: cli.sudo,
    mullvadPing: cli.mullvadPing,
  });
  // Preflight outside the alternate screen so a broken setup prints a readable error.
  try {
    await backend.status();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`Cannot read Tailscale status: ${msg}`);
    if (e instanceof BackendError && e.hint) console.error(e.hint);
    process.exit(1);
  }

  if (!process.stdout.isTTY || !process.stdin.isTTY) {
    console.error(`${NAME} needs an interactive terminal.`);
    process.exit(1);
  }

  const renderer = await createCliRenderer({
    exitOnCtrlC: false,
    targetFps: 30,
    backgroundColor: theme.bg,
    useMouse: true,
    enableMouseMovement: true,
  });

  let app: App | undefined;
  try {
    app = new App(renderer, {
      backend,
      refreshMs: cli.refresh * 1000,
      showDetails: cli.details,
      version: VERSION,
      view: cli.view,
    });
    await app.start();
    await app.done;
  } catch (e) {
    app?.stop();
    renderer.destroy();
    console.error(e);
    process.exit(1);
  }
  app.stop();
  renderer.destroy();
  process.exit(0);
}

await main();
