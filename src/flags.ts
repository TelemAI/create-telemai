// Flag parsing. The flags ARE the non-interactive API: everything the
// interview can decide has a flag, because a wizard that can only be driven by a
// human cannot be driven by CI — and CI is where `!process.stdin.isTTY` sends us.
//
// Pure: no process, no env, no IO. `parseFlags` never throws; it returns errors so
// the caller can print all of them at once instead of one per run.

import { mcpUrlProblem } from "./credentials.ts"
import { BUILD_PRESET, CREATE_COMMAND, NPX_COMMAND, PACKAGE_NAME } from "./preset.ts"
import { OFF_VALUE, SUGGESTIONS } from "./interview.ts"
import type { SurfaceId } from "./surfaces.ts"
import { SURFACE_ALIASES, SURFACE_IDS } from "./surfaces.ts"

/** What `--auto-routing` accepts: the modes the wizard offers, plus "off". */
export const AUTO_ROUTING_CHOICES: readonly string[] = [...(SUGGESTIONS.autoRouting ?? []), OFF_VALUE]

export type Flags = {
  yes: boolean
  clients: SurfaceId[]
  login: boolean
  baseUrl?: string
  /** The Telem MCP endpoint every hosted surface points at, used verbatim (a private
   * deployment's own). Absent means the flag was not passed. */
  mcpUrl?: string
  keyEnv?: string
  /** A routing mode to write, or "off" to remove one. Absent means the flag was not passed. */
  autoRouting?: string
  json: boolean
  dryRun: boolean
  project: boolean
  codexDisableWebSearch: boolean
  /** Non-interactive consent to add "WebSearch" and "WebFetch" to Claude Code's permissions.deny. */
  claudeDisableWebSearch: boolean
  /** Non-interactive consent to set tools.web_search.mode = "off" in Muse's settings.json. */
  museDisableWebSearch: boolean
  /** Non-interactive consent to set disable_web_search = true in Grok Build's config. */
  grokDisableWebSearch: boolean
  /** Non-interactive consent to let Grok Build run the two Telem tools without asking. */
  grokAllowTelem: boolean
  /** Codex reasoning capture is ADDITIVE and ON by default; --no-codex-reasoning opts out. */
  codexReasoning: boolean
  /** Non-interactive consent to migrate an existing stdio Codex telem table to the hosted remote. */
  /** Non-interactive consent to replace an OLDER hand-written Codex reasoning hook
   * (hooks.json + ~/.codex/hooks/telem-reasoning.*) with the Codex plugin that now
   * carries it. Without consent the plugin is not installed at all: both hooks would
   * fire on every search. */
  codexMigrateHooks: boolean
  installUv: boolean
  writeUnverified: boolean
  help: boolean
  version: boolean
}

export type ParsedFlags = { flags: Flags; errors: string[] }

const EMPTY: Flags = {
  yes: false,
  clients: [],
  login: false,
  json: false,
  dryRun: false,
  project: false,
  codexDisableWebSearch: false,
  claudeDisableWebSearch: false,
  museDisableWebSearch: false,
  grokDisableWebSearch: false,
  grokAllowTelem: false,
  // ON by default: reasoning capture only adds capture, it disables nothing.
  codexReasoning: true,
  codexMigrateHooks: false,
  installUv: false,
  writeUnverified: false,
  help: false,
  version: false,
}

/** Flags that take a value, in both `--flag value` and `--flag=value` spellings. */
const VALUE_FLAGS = new Set(["--client", "--base-url", "--mcp-url", "--key-env", "--auto-routing"])


/** A value JSON-quoted, with DEL and the C1 controls escaped too (JSON leaves them raw). */
function quoted(value: string): string {
  return JSON.stringify(value).replace(/[\u007f-\u009f]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`)
}

export function parseFlags(argv: readonly string[]): ParsedFlags {
  const flags: Flags = { ...EMPTY, clients: [] }
  const errors: string[] = []

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    let name = arg
    let inlineValue: string | undefined
    const equals = arg.indexOf("=")
    if (arg.startsWith("--") && equals > 2) {
      name = arg.slice(0, equals)
      inlineValue = arg.slice(equals + 1)
    }

    if (VALUE_FLAGS.has(name)) {
      let value = inlineValue
      if (value === undefined) {
        value = argv[index + 1]
        index += 1
      }
      if (value === undefined || value.startsWith("--")) {
        errors.push(`${name} needs a value`)
        if (value !== undefined) index -= 1
        continue
      }
      if (name === "--client") {
        // Repeatable AND comma-separated: `--client opencode --client codex` and
        // `--client opencode,codex` both work, because both spellings show up in
        // hand-written CI files and rejecting one is a pointless papercut.
        for (const raw of value.split(",")) {
          const given = raw.trim()
          if (!given) continue
          const id = Object.hasOwn(SURFACE_ALIASES, given) ? SURFACE_ALIASES[given] : given
          if (!(SURFACE_IDS as readonly string[]).includes(id)) {
            errors.push(`unknown --client ${id}; valid: ${SURFACE_IDS.join(", ")}`)
            continue
          }
          if (!flags.clients.includes(id as SurfaceId)) flags.clients.push(id as SurfaceId)
        }
      } else if (name === "--base-url") {
        const trimmed = value.trim().replace(/\/+$/, "")
        if (!/^https?:\/\/[^\s]+$/i.test(trimmed)) {
          errors.push(`--base-url must be an http(s) URL; got ${value}`)
        } else {
          flags.baseUrl = trimmed
        }
      } else if (name === "--mcp-url") {
        // Used as given: no `/mcp` is appended, because a private deployment names its
        // own path. Only a trailing slash goes, the --base-url rule.
        const trimmed = value.trim().replace(/\/+$/, "")
        const problem = mcpUrlProblem(trimmed)
        if (problem) {
          // Never echo a value that carries a password; any other is shown JSON-quoted,
          // so a control character is visible rather than sent to the terminal.
          errors.push(problem.includes("password") ? `--mcp-url ${problem}` : `--mcp-url ${problem}; got ${quoted(value)}`)
        } else {
          flags.mcpUrl = trimmed
        }
      } else if (name === "--auto-routing") {
        const trimmed = value.trim().toLowerCase()
        if (!AUTO_ROUTING_CHOICES.includes(trimmed)) {
          errors.push(`unknown --auto-routing ${value}; valid: ${AUTO_ROUTING_CHOICES.join(", ")}`)
        } else {
          flags.autoRouting = trimmed
        }
      } else {
        const trimmed = value.trim()
        if (!trimmed) errors.push("--key-env needs an environment variable name")
        else flags.keyEnv = trimmed
      }
      continue
    }

    if (inlineValue !== undefined) {
      errors.push(`${name} does not take a value`)
      continue
    }

    switch (arg) {
      case "--yes":
      case "-y":
        flags.yes = true
        break
      case "--login":
        flags.login = true
        break
      case "--json":
        flags.json = true
        break
      case "--dry-run":
        flags.dryRun = true
        break
      case "--project":
        flags.project = true
        break
      case "--codex-disable-web-search":
        flags.codexDisableWebSearch = true
        break
      case "--claude-disable-web-search":
        flags.claudeDisableWebSearch = true
        break
      case "--muse-disable-web-search":
        flags.museDisableWebSearch = true
        break
      case "--grok-disable-web-search":
        flags.grokDisableWebSearch = true
        break
      case "--grok-allow-telem":
        flags.grokAllowTelem = true
        break
      case "--no-codex-reasoning":
        flags.codexReasoning = false
        break
      case "--codex-migrate-hooks":
        flags.codexMigrateHooks = true
        break
      case "--install-uv":
        flags.installUv = true
        break
      case "--write-unverified":
        flags.writeUnverified = true
        break
      case "--help":
      case "-h":
        flags.help = true
        break
      case "--version":
      case "-V":
        flags.version = true
        break
      default:
        errors.push(`unknown option ${arg}`)
    }
  }

  return { flags, errors }
}

/**
 * What a NON-INTERACTIVE run still needs from the command line. Interactive runs
 * ask for all of it, so this is only consulted in flags mode — and it returns the
 * WHOLE list, so a CI author fixes one invocation instead of discovering the
 * requirements one failed run at a time.
 */
export function missingRequiredFlags(flags: Flags, env: Record<string, string | undefined>): string[] {
  const missing: string[] = []
  if (!flags.login && flags.clients.length === 0) {
    missing.push(
      `--client <name> (one or more of: ${SURFACE_IDS.join(", ")}) — or --login for credentials only`,
    )
  }
  if (flags.login && !flags.keyEnv) {
    missing.push("--key-env <VAR> — --login writes a key, so it needs one to read")
  }
  if (flags.keyEnv && !(env[flags.keyEnv] ?? "").trim()) {
    missing.push(`--key-env ${flags.keyEnv}, but ${flags.keyEnv} is unset or empty in the environment`)
  }
  return missing
}

/**
 * Flags an INTERACTIVE run silently discards, because the wizard asks the same
 * question instead. `--client opencode` on its own is the trap: the help text used to
 * label it "non-interactive", but interactivity is decided by `--yes`/`CI`/`!isTTY`
 * alone, so at a terminal the flag is parsed, validated, and then thrown away while
 * the user picks surfaces by hand. Naming them beats leaving the user to notice.
 */
export function ignoredInteractiveFlags(flags: Flags): string[] {
  const ignored: string[] = []
  if (flags.codexDisableWebSearch) ignored.push("--codex-disable-web-search (the wizard asks)")
  if (flags.claudeDisableWebSearch) ignored.push("--claude-disable-web-search (the wizard asks)")
  if (flags.museDisableWebSearch) ignored.push("--muse-disable-web-search (the wizard asks)")
  if (flags.grokDisableWebSearch) ignored.push("--grok-disable-web-search (the wizard asks)")
  if (flags.grokAllowTelem) ignored.push("--grok-allow-telem (the wizard asks)")
  if (flags.codexMigrateHooks) ignored.push("--codex-migrate-hooks (the wizard asks)")
  if (flags.installUv) ignored.push("--install-uv (the wizard asks)")
  if (flags.writeUnverified) ignored.push("--write-unverified (the wizard asks)")
  return ignored
}

export const HELP_TEXT = `${BUILD_PRESET ? PACKAGE_NAME : "create-telemai"} — set up Telem web search in your coding agents

Telem routes your agent's web searches through one API across nine search
providers, and records what it searched. This installer finds the agents you have,
takes your API key, and wires Telem into each one you pick.
${
  BUILD_PRESET
    ? `
This build sets up ${BUILD_PRESET.baseUrl} (MCP: ${BUILD_PRESET.mcpUrl}).
--base-url and --mcp-url still override it.
`
    : ""
}
Usage:
  ${CREATE_COMMAND.padEnd(48)} interactive
  ${`${CREATE_COMMAND} -- --yes --client opencode`.padEnd(48)} non-interactive
  ${`${NPX_COMMAND} --login`.padEnd(48)} add or replace your API key (prompts)
  ${NPX_COMMAND} --login --key-env TELEM_API_KEY   the same, from the environment

Flags (they double as the non-interactive API):
  --yes, -y                     never prompt: run from flags only (it still needs
                                --client or --login), and consent to the Python SDK
                                install
  --client <name>               tool to install into; repeatable or comma-separated
                                one or more of:
                                ${SURFACE_IDS.slice(0, 4).join(", ")},
                                ${SURFACE_IDS.slice(4, 9).join(", ")},
                                ${SURFACE_IDS.slice(9).join(", ")}
  --login                       use a new key even if one is saved: verify it, save
                                it, and give it to every tool this run sets up
  --base-url <url>              Telem deployment to configure and verify against
  --mcp-url <url>               Telem MCP endpoint every hosted tool points at, used
                                as given (e.g. https://mcp.example.com/mcp); for a
                                private deployment. Saved, so later runs keep it
  --key-env <VAR>               read the API key from this environment variable
                                instead of prompting (the CI path)
  --auto-routing <mode>         let Telem choose the providers for each search:
                                ${AUTO_ROUTING_CHOICES.join(" | ")}. On (accuracy) by
                                default; "off" turns it off and is kept on later runs.
                                accuracy is available now; latency and search_cost
                                routing are coming shortly
  --project                     also write <cwd>/.telem/telem.json
  --codex-disable-web-search    also switch Codex's default web search and fetch to
                                Telem (sets web_search = "disabled" in its config)
  --claude-disable-web-search   also switch Claude Code's default web search and
                                fetch to Telem (adds "WebSearch" and "WebFetch" to
                                permissions.deny in its settings.json)
  --muse-disable-web-search     also switch Muse's default web search and fetch to
                                Telem (sets tools.web_search.mode = "off" in its
                                settings.json)
  --grok-disable-web-search     also switch Grok Build's default web search and
                                fetch to Telem (sets disable_web_search = true in
                                its config.toml; X search stays)
  --grok-allow-telem            also let Grok Build run telem_search and telem_fetch
                                without asking each time (a [permission] allow rule)
  --no-codex-reasoning          skip the Codex telem plugin (reasoning hook AND
                                telem skill) and model_reasoning_summary; capture
                                is on by default
  --codex-migrate-hooks         replace an older hand-written Codex reasoning hook
                                with the telem Codex plugin (non-interactive
                                consent; without it the plugin is not installed,
                                because both hooks would fire)
  --install-uv                  consent to the whole Python bootstrap: install
                                telem-sdk with whatever package manager is
                                found and, if none is, install uv itself
                                (user-level, no sudo). Non-interactive consent —
                                at a terminal the wizard asks instead. --yes
                                consents to the first half only: installing uv is
                                a curl|sh from the network, so it always needs
                                this flag
  --write-unverified            write a key whose verification could not be
                                completed (unreachable, 429/5xx, or an unexpected
                                status). It never bypasses a 401/403 — those mean
                                the key is bad
  --json                        machine-readable summary on stdout; implies a
                                non-interactive run (flags only, never prompts)
  --dry-run                     print the staged plan; write nothing
  --help, -h                    this text
  --version, -V                 print the version

Exit codes: 0 done, 1 error, 130 cancelled.

Nothing is written until every question is answered: cancel at any prompt, or
pass --dry-run, and the machine is untouched. The commit is not atomic across
files, though — if it fails part way it names the files that already landed.

The API key never goes on a command line and is never printed. It is written to
at most nine files, all 0600 — which of them depends on what you install:
  ~/.telem/credentials.json   always; every surface falls back to it
  ~/.codex/config.toml        with --client codex: the Authorization header of
                              [mcp_servers.telem], which the hosted Telem MCP
                              authenticates per request
  ~/.grok/config.toml         with --client grok: the same header, for Grok Build
  ~/.claude/settings.json     with --client claude-code:
                              pluginConfigs["telem@telem"].options.TELEM_API_KEY,
                              which the plugin's inline MCP server reads
  ~/.config/muse/settings.json  with --client muse: the Authorization header of
                              mcpServers.telem, which the hosted Telem MCP
                              authenticates per request
  ~/.copilot/mcp-config.json  with --client vscode: the same header, for VS Code's
                              agent and Copilot CLI
  ~/.cursor/mcp.json          with --client cursor: the same header, for Cursor
  ~/.config/devin/mcp_config.json  with --client devin: the same header, for
                              Devin Desktop (formerly Windsurf) and the Devin CLI
  ~/.gemini/config/mcp_config.json  with --client antigravity: the same header,
                              for the Antigravity CLI, app and IDE`
