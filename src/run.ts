// The wizard itself: detect → choose surfaces → credentials → options → per-surface
// steps → commit → summary.
//
// Everything the run touches arrives through `Ports`, so the whole flow is
// drivable from a test without a terminal, a network, or a filesystem. The two
// rules that shape the code more than anything else:
//
//  * NOTHING IS WRITTEN UNTIL THE END. Every step appends to a `Plan`; the commit
//    is one call at the bottom. Cancel, an abort, or `--dry-run` all just return
//    before it.
//  * THE KEY NEVER GOES ON A COMMAND LINE AND IS NEVER PRINTED. No argv, no note,
//    no warning, no summary field ever carries it; `assertNoSecretInCommands` and
//    `assertNoSecretInText` turn that from a convention into a check.
//    It reaches at most five FILES, all written 0600, and which of them depends on
//    the surfaces selected (`keyTargetFiles` is the one list):
//      ~/.telem/credentials.json — every surface falls back to it;
//      ~/.codex/config.toml — the `http_headers` Authorization line of
//        [mcp_servers.telem], because the hosted remote authenticates per request
//        and has no credentials.json to read;
//      ~/.grok/config.toml — the same line for Grok Build, spelled `headers`;
//      ~/.claude/settings.json — pluginConfigs["telem@telem"].options.TELEM_API_KEY,
//        which the Claude Code plugin's inline MCP server reads;
//      ~/.config/muse/settings.json — the Authorization header of mcpServers.telem,
//        for the same reason as Codex.

import { realpathSync } from "node:fs"
import { dirname, join, resolve } from "node:path"

import { credentialsPath, resolveTelemDir, userConfigPath } from "../config-core/files.ts"
import {
  CLAUDE_PLUGIN_FILES,
  CLAUDE_PLUGIN_MANIFEST,
  CLAUDE_PLUGIN_REF,
  CLAUDE_USER_CONFIG_KEY,
  claudeAllowRulesMissing,
  claudeConfigDir,
  claudeKnownMarketplacesPath,
  claudeMarketplaceSource,
  claudePluginConfigPath,
  claudePluginManifestFor,
  claudePluginCopyDir,
  claudePluginUndoLine,
  claudeWebRulesMissing,
  planClaudePluginConfig,
  planClaudeTelemAllow,
  planClaudeWebDeny,
  type ClaudePluginConfigEdit,
} from "./claude.ts"
import { mergeTelemConfig } from "./configfile.ts"
import {
  MUSE_HOOK_FILE,
  museConfigDir,
  museSessionsDir,
  museSettingsPath,
  museUndoLine,
  museWebSearchOff,
  planMuseSettings,
} from "./muse.ts"
import {
  COPILOT_PLUGIN_FILES,
  copilotHome,
  copilotHooksJson,
  copilotMcpConfigPath,
  copilotMcpUndoLine,
  copilotPluginDir,
  copilotPluginManifest,
  copilotSettingsPath,
  copilotSettingsUndoLine,
  copilotUserHooks,
  copilotUserHooksPath,
  planCopilotMcpConfig,
  planCopilotSettings,
} from "./copilot.ts"
import {
  ANTIGRAVITY_MCP_ENTRY,
  antigravityConfigDir,
  antigravityHooksPath,
  antigravityHooksUndoLine,
  antigravityManifestPath,
  antigravityMcpPath,
  antigravityPluginDir,
  antigravityPluginManifest,
  antigravitySkillPath,
  planAntigravityHooks,
} from "./antigravity.ts"
import {
  cursorHome,
  cursorHookDir,
  cursorHooksPath,
  cursorHooksUndoLine,
  cursorMcpPath,
  cursorSkillPath,
  planCursorHooks,
} from "./cursor.ts"
import {
  devinConfigDir,
  devinConfigPath,
  devinConfigUndoLine,
  devinHookCommand,
  devinHookDir,
  devinMcpPath,
  devinSkillPath,
  planDevinConfig,
} from "./devin.ts"
import { HOOK_SCRIPT_FILES, HOSTED_MCP_URL, SKILL_FILE, mcpJsonUndoLine, planMcpJson, type Json } from "./mcp-json.ts"
import type { CodexHookTrustEntry, HostedRouting } from "./codex.ts"
import {
  CODEX_HOOK_STATE_PATH,
  CODEX_TABLE,
  mcpPhrase,
  ROUTING_HEADER,
  classifyCodexTelemTable,
  codexMarketplaceSource,
  codexWebSearchDisabled,
  findTelemTable,
  hostedRouting,
  planCodexConfig,
  scanToml,
  tableUrl,
} from "./codex.ts"
import {
  GROK_HOOK_FILE,
  GROK_TABLE,
  grokConfigPath,
  grokHome,
  grokHookDir,
  grokHooksPath,
  grokSkillPath,
  grokTelemAllowed,
  grokUndoLine,
  grokWebSearchOff,
  planGrokConfig,
  planGrokHooksFile,
} from "./grok.ts"
import {
  CODEX_HOOKS_DIRNAME,
  CODEX_HOOKS_JSON,
  CODEX_HOOK_FILENAME,
  CODEX_LAUNCHER_FILENAME,
  planCodexLegacyHooksRemoval,
} from "./codex-legacy-hooks.ts"
import {
  CODEX_MARKETPLACE,
  CODEX_PLUGIN_HOOKS_REL,
  CODEX_PLUGIN_REF,
  codexHomeDir,
  codexHookTrustEntries,
  codexPluginCacheDir,
  codexPluginVersion,
  installedCodexPluginVersion,
} from "./codex-plugin.ts"
import {
  consoleUrlFor,
  DEFAULT_BASE_URL,
  credentialsContents,
  maskKey,
  parseCredentials,
  readCredentialsFile,
  isCleartextRemote,
  savedMcpUrlProblem,
  verifyKey,
} from "./credentials.ts"
import type { ExecResult, ToolInfo } from "./detect.ts"
import {
  PROBE_NAMES,
  detectTools,
  detectedSurfaceIds,
  openclawBelowFloor,
  pythonInstaller,
  uvInstallCommand,
} from "./detect.ts"
import { openUrlArgv } from "./exec.ts"
import type { InstallErrorContext } from "./errors.ts"
import { failureLine, translateInstallError } from "./errors.ts"
import type { Flags } from "./flags.ts"
import { HELP_TEXT, ignoredInteractiveFlags, missingRequiredFlags, parseFlags } from "./flags.ts"
import { CREATE_COMMAND, NPX_COMMAND, type Preset, withPreset } from "./preset.ts"
import { SUGGESTIONS } from "./interview.ts"
import { findLegacyFiles, legacyWarnings } from "./legacy.ts"
import { pickOpencodeConfigPath, planOpencodePlugin } from "./opencode.ts"
import type { FileRemoval, FileWrite, Plan, PlannedCommand, SurfaceOutcome, SurfaceStatus } from "./plan.ts"
import {
  addFile,
  assertNoSecretInCommands,
  assertNoSecretInText,
  commitPlan,
  emptyPlan,
  setOutcome,
  undoLine,
} from "./plan.ts"
import { findProjectRoot } from "./project.ts"
import type { Surface, SurfaceId } from "./surfaces.ts"
import {
  MCP_COMMAND,
  PYTHON_PROBE,
  OPENCLAW_PACKAGE,
  HERMES_PLUGIN_REPO,
  OPENCODE_PLUGIN_PACKAGE,
  PI_PACKAGE,
  PYTHON_PACKAGE,
  SURFACES,
  surfaceById,
  surfaceGroups,
} from "./surfaces.ts"
import type { Ui } from "./ui.ts"
import { isCancelledError } from "./ui.ts"

export type Env = Record<string, string | undefined>

export type Ports = {
  argv: readonly string[]
  env: Env
  cwd: string
  platform: string
  isTTY: boolean
  version: string
  stdout: (line: string) => void
  stderr: (line: string) => void
  readText: (path: string) => string | null
  exists: (path: string) => boolean
  exec: (argv: string[]) => ExecResult
  /**
   * Start a program and do not wait for it (`openUrl` in exec.ts). Used once: to open
   * the Telem console in the browser when the user chooses to create a new key. It
   * never throws, and a failure is ignored, because the URL is printed as well.
   */
  openUrl: (argv: string[]) => void
  fetchImpl: typeof fetch
  loadUi: () => Promise<Ui>
  /**
   * The deployment this build defaults to (preset.ts): set by index.ts in a preset
   * build such as `@telemai/create-event`, absent in `@telemai/create`.
   */
  preset?: Preset
  /**
   * Absolute path to the the sibling plugin source the Claude Code planner
   * copies to `~/.telem/plugins/claude-plugin-telem` and registers from there (never
   * from here: under npx this is the npm cache). The composition root (index.ts) fills
   * this in from the package layout; a run without it (or without the plugin dir on
   * disk) installs nothing and says how to re-run. `TELEM_CLAUDE_PLUGIN_DIR` in the env
   * overrides it (the E2E gate path).
   */
  claudePluginDir?: string
  /**
   * Absolute path to this package's `muse/` directory: the Muse hook and the Muse
   * skill, which the Muse planner copies into Muse's config directory. Filled in by
   * index.ts; without it the Muse surface installs the server alone.
   */
  museDir?: string
  /**
   * The same thing for the sibling plugin, which the Codex surface registers as a
   * local Codex marketplace. `TELEM_CODEX_PLUGIN_DIR` overrides it.
   */
  codexPluginDir?: string
  /**
   * Codex's fingerprint of a plugin directory's files (`codexPluginContentHash`), or
   * null when it cannot be taken. Filled in by index.ts; without it the run writes no
   * `trusted_content_hash` and Codex pins the hook to the first content it sees.
   */
  pluginContentHash?: (dir: string) => string | null
  /**
   * Absolute path to this package's `grok/` directory (the Grok Build hook and skill),
   * filled in by index.ts. Without it the Grok Build surface installs the server alone.
   */
  grokDir?: string
}

export type Summary = {
  version: string
  /**
   * The one field a consumer branches on. Every `--json` document carries it,
   * including the error documents, so a pipeline never has to infer success from
   * the presence or absence of other keys.
   */
  ok: boolean
  mode: "interactive" | "flags"
  dryRun: boolean
  baseUrl: string
  /** The url this run verified against, when it is not the one saved (a refused key). */
  attemptedBaseUrl?: string
  /** The Telem MCP endpoint every hosted surface was pointed at this run. */
  mcpUrl: string
  credentials: { status: string; path?: string; masked?: string }
  files: { path: string; created: boolean; reason: string; undo: string }[]
  /** Files this run DELETES (a migration off an older Telem install). */
  removals: { path: string; reason: string; undo: string }[]
  commands: { argv: string[]; status?: number | null; reason: string; skipped?: boolean }[]
  surfaces: SurfaceOutcome[]
  notes: string[]
  warnings: string[]
}

const EXIT_OK = 0
const EXIT_ERROR = 1
const EXIT_CANCELLED = 130

/**
 * What `--json` says when the run ends before it has a summary to print.
 *
 * `--json` is documented as "machine-readable summary on stdout", and every abort
 * used to return before `emit` — so a bad `--key-env`, a missing `--client`, an
 * unparseable config, a rejected key all produced a human line on stderr, exit 1,
 * and ZERO bytes on stdout: the flag failed exactly on the runs a pipeline needs it
 * to diagnose. Now every terminal path emits a document, and success and failure
 * share the `version`/`ok` prefix.
 *
 * `code` is the stable field: match on it, never on `message`.
 */
export type RunError = { code: string; message: string; remedy: string }

/** Emit the `--json` failure document, if `--json` is on, and return the exit code. */
function fail(ports: Ports, flags: Flags, error: RunError, exitCode = EXIT_ERROR): number {
  if (flags.json) {
    ports.stdout(JSON.stringify({ version: ports.version, ok: false, error }, null, 2))
  }
  return exitCode
}

/**
 * What the commit got through before it threw.
 *
 * "NOTHING IS WRITTEN UNTIL THE END" is true — one `commitPlan` call at the bottom —
 * but that call is not atomic ACROSS files: it can write credentials.json and
 * ~/.codex/config.toml and then die on an EACCES under ~/.codex/hooks. Printing
 * "Nothing was written." there tells the user their key is not on disk when it is,
 * which is the one thing this epilogue exists to be honest about. `commitPlan`
 * reports each path as it lands — written or removed — so the failure path can name
 * them; the verb does not matter here, "the disk already changed" does.
 */
export type CommitProgress = { started: boolean; written: string[] }

/**
 * `$HOME/x` → `~/x`, for HUMAN output only.
 *
 * Applied to whole LINES rather than to paths, because the paths are already embedded
 * in prose by the time they are printed. Both separators are handled: a Windows HOME
 * is `C:\\Users\\x` and the paths built from it use backslashes.
 */
export function abbreviateHome(text: string, home: string): string {
  const root = home.replace(/[\\/]+$/, "")
  if (!root || root === "/") return text
  return text.split(`${root}/`).join("~/").split(`${root}\\`).join("~\\")
}

function commitEpilogue(progress: CommitProgress): string {
  if (!progress.started) return "Nothing was written."
  if (!progress.written.length) return "Nothing was written before the failure."
  return `Some files on disk WERE already changed before the failure: ${progress.written.join(", ")}`
}

export async function run(ports: Ports): Promise<number> {
  const parsed = parseFlags(ports.argv)
  // A preset build (`@telemai/create-event`) runs as if its two urls were passed as
  // flags, unless the user passed them (preset.ts).
  const flags = withPreset(parsed.flags, ports.preset)

  if (flags.help) {
    ports.stdout(HELP_TEXT)
    return EXIT_OK
  }
  if (flags.version) {
    ports.stdout(ports.version)
    return EXIT_OK
  }
  if (parsed.errors.length) {
    for (const error of parsed.errors) ports.stderr(`error: ${error}`)
    ports.stderr("run with --help for the full flag list")
    return fail(ports, flags, {
      code: "bad-flags",
      message: parsed.errors.join("; "),
      remedy: `run \`${NPX_COMMAND} --help\` for the full flag list`,
    })
  }

  // The no-TTY guard. Anything that is not a real terminal — a pipe, a CI runner,
  // `curl | sh` — takes the flags-only path, and from here on `ui` stays null so
  // clack is never imported, let alone called.
  //
  // `--json` is one of them. Its whole contract is "stdout carries exactly one JSON
  // document"; at a TTY the old hybrid ran the full clack interview and interleaved
  // its frames with that document on the same stream. A flag that promises a machine
  // its output therefore forces the machine path: flags only, no prompts.
  const nonInteractiveReason = flags.yes
    ? "--yes was passed"
    : flags.json
      ? "--json was passed, which runs from flags only"
      : ports.env.CI
        ? "CI is set in the environment"
        : !ports.isTTY
          ? "stdin is not a terminal"
          : null
  const interactive = nonInteractiveReason === null

  if (!interactive) {
    const missing = missingRequiredFlags(flags, ports.env)
    if (missing.length) {
      ports.stderr(`This is a non-interactive run (${nonInteractiveReason}), so nothing can be asked.`)
      ports.stderr("Missing:")
      for (const item of missing) ports.stderr(`  - ${item}`)
      ports.stderr("Nothing was written. Run with --help for the full flag list.")
      return fail(ports, flags, {
        code: "missing-flags",
        message: `this is a non-interactive run (${nonInteractiveReason}), so nothing can be asked; missing: ${missing.join("; ")}`,
        remedy: "pass the missing flags, or run in a terminal without --yes and without CI set",
      })
    }
  }

  const progress: CommitProgress = { started: false, written: [] }

  try {
    return await drive(ports, flags, interactive, progress)
  } catch (error) {
    if (isCancelledError(error)) {
      // A cancel can only come from a prompt, and every prompt is answered before the
      // commit — but the epilogue reads the record rather than assuming that.
      ports.stderr(`Cancelled. ${commitEpilogue(progress)}`)
      return fail(
        ports,
        flags,
        { code: "cancelled", message: commitEpilogue(progress), remedy: "re-run when you are ready" },
        EXIT_CANCELLED,
      )
    }
    const message = error instanceof Error ? error.message : String(error)
    ports.stderr(`error: ${message}`)
    ports.stderr(commitEpilogue(progress))
    return fail(ports, flags, {
      code: "internal",
      message: `${message} — ${commitEpilogue(progress)}`,
      remedy: "fix the error above and re-run; the installer skips whatever is already in place",
    })
  }
}

async function drive(
  ports: Ports,
  flags: Flags,
  interactive: boolean,
  progress: CommitProgress,
): Promise<number> {
  // With --json, every human line goes to stderr so stdout carries exactly one
  // JSON document and nothing else — the summary here, or the `ok: false` error
  // document `fail` prints on any path that ends before this one.
  //
  // Every human line also gets `$HOME` abbreviated to `~`. Every path this installer
  // prints lives under the home directory, and a summary row carrying the same
  // 40-character prefix three times is unreadable. The --json document is deliberately
  // NOT abbreviated — a consumer needs the real path.
  const home = ports.env.HOME ?? ports.env.USERPROFILE ?? ""
  const ui = interactive ? await ports.loadUi() : null
  const say = (line: string) => {
    const text = abbreviateHome(line, home)
    if (flags.json) return ports.stderr(text)
    // At a terminal, human lines go through clack. A plain stdout line inside the
    // frame has no `│` gutter: it visibly breaks the frame and leaves a stray gutter
    // hanging above the outro.
    if (ui) return ui.info(text)
    return ports.stdout(text)
  }
  const plan = emptyPlan()

  if (ui) ui.intro("Telem installer")

  // An interactive run answers these by asking, so a flag that set one is dead
  // weight. Say so rather than parsing it, validating it, and dropping it silently.
  if (interactive) {
    const ignored = ignoredInteractiveFlags(flags)
    if (ignored.length) {
      plan.warnings.push(
        `this is an interactive run, so ${ignored.join(", ")} ${
          ignored.length === 1 ? "was" : "were"
        } ignored — add --yes to run from flags only`,
      )
    }
  }

  // Detection walks PATH for every probe and, interactively, runs `--version` on each
  // one it finds: up to fifteen child processes before the first question. That used
  // to be a blank terminal.
  const detecting = ui?.spinner()
  detecting?.start("Looking for installed agents…")
  const tools = detectTools(PROBE_NAMES, {
    env: ports.env,
    platform: ports.platform,
    probeVersions: interactive,
  })
  const detected = detectedSurfaceIds(tools)
  const detectedHosts = SURFACES.filter(
    (surface) => surface.probe !== null && detected.includes(surface.id),
  ).map((surface) => appName(surface.label))
  detecting?.stop(
    detectedHosts.length
      ? `Found: ${detectedHosts.join(", ")}`
      : "No agent hosts found on PATH — every tool is still listed below",
  )

  const project = findProjectRoot(ports.cwd, ports.exists, {
    home: ports.env.HOME ?? ports.env.USERPROFILE,
    join,
    dirname,
  })

  const telemDir = resolveTelemDir(ports.env, project?.root)
  if (telemDir.warning) plan.warnings.push(telemDir.warning)
  const credsPath = credentialsPath(ports.env, project?.root).path
  const userPath = userConfigPath(ports.env, project?.root).path

  // ---- surfaces -----------------------------------------------------------
  // Owner, 2026-11-03: the user should not have to answer what the installer can work
  // out. So `--client` is honoured at a terminal too (it names the tools; asking again
  // overruled it), and a machine with exactly ONE agent host skips the picker and says
  // what it is doing. `--login` plans the surfaces like any run: its new key has to
  // reach every app, not only credentials.json (the old advice "run --login" left the
  // Claude Code plugin on its old key).
  const detectedAgentHosts = SURFACES.filter((surface) => surface.probe !== null && detected.includes(surface.id))
  // At a terminal `--login` asks no picker either: it gives the new key to the agent
  // hosts on this machine, the same set the picker would pre-check.
  const selected: SurfaceId[] = !interactive
    ? flags.clients
    : flags.clients.length
      ? flags.clients
      : flags.login
        ? loginHosts(detectedAgentHosts, say)
        : detectedAgentHosts.length === 1
          ? onlyHost(detectedAgentHosts[0] as Surface, say)
          : await chooseSurfaces(ui as Ui, detected, plan)

  // ---- credentials --------------------------------------------------------
  const existingCredentials = parseCredentials(ports.readText(credsPath))
  // No prompt for the deployment URL. Only a self-hoster ever changes it, and a
  // self-hoster already has `--base-url`; asking everyone else to confirm a URL they
  // have no basis to change was one screen that never changed an answer. The key
  // note names the flag for the people it is for.
  const baseUrl = flags.baseUrl ?? existingCredentials.baseUrl ?? DEFAULT_BASE_URL
  // The MCP endpoint is the same: a private deployment's `--mcp-url`, else the one an
  // earlier run saved, else the hosted one. It is saved ONLY when it is not the hosted
  // one (`null` removes a saved one when the flag goes back to it), so a hosted user's
  // credentials.json never carries the key.
  const savedMcpUrl = existingCredentials.mcpUrl
  const mcp: McpTarget = {
    url: flags.mcpUrl ?? savedMcpUrl ?? HOSTED_MCP_URL,
    // An earlier run's endpoint: an entry still on it is ours too, so going back to the
    // hosted endpoint repoints it rather than leaving it on the private one.
    prior: savedMcpUrl,
    // An entry carrying the key saved here is ours too, whatever url it names. It is
    // always re-keyed, but repointed only when the user named a deployment: `--mcp-url`
    // (the hosted one included) or a saved mcpUrl. On the implicit hosted default it
    // keeps its own url, and the run says so (`noteKept`).
    savedApiKey: existingCredentials.apiKey,
    repointKeyed: flags.mcpUrl !== undefined || savedMcpUrl !== undefined,
    consoleUrl: consoleUrlFor(baseUrl),
  }
  const mcpUrlWrite: string | null | undefined =
    mcp.url !== HOSTED_MCP_URL ? mcp.url : flags.mcpUrl !== undefined ? null : undefined
  // A saved mcpUrl this installer cannot use is a file it cannot safely read, so the
  // run stops naming it, as for an unparseable file. Ignoring it would report the hosted
  // endpoint while every surface still points at the old one. `--mcp-url` replaces it.
  const savedProblem = flags.mcpUrl === undefined ? savedMcpUrlProblem(ports.readText(credsPath)) : null
  if (savedProblem) {
    const message = `the mcpUrl in ${credsPath} ${savedProblem}`
    ports.stderr(`error: ${message}`)
    ports.stderr("Nothing was written.")
    return fail(ports, flags, {
      code: "credentials-mcpurl-invalid",
      message,
      remedy: `fix or remove mcpUrl in ${credsPath}, or pass --mcp-url`,
    })
  }
  if (isCleartextRemote(baseUrl)) {
    plan.warnings.push(
      `${baseUrl} is plain http to another machine: the API key crosses the network unencrypted, and if the ` +
        'server redirects to https, clients drop the Authorization header and every request fails with 401 "Missing API key". ' +
        "Use the https url",
    )
  }
  if (isCleartextRemote(mcp.url)) {
    plan.warnings.push(
      `${mcp.url} is plain http to another machine: the API key in each tool's Authorization header ` +
        "crosses the network unencrypted. Use https if the deployment has it",
    )
  }

  const credential = await resolveCredential(ports, flags, ui, {
    baseUrl,
    existing: existingCredentials,
    say,
    plan,
    // Named from the ACTUAL selection: the note the user reads before pasting a
    // secret has to list the files this run will really put it in, not a count
    // that was right for some other selection.
    keyFiles: keyTargetFiles(selected, ports, home, credsPath, tools, mcp.url),
  })
  if (credential.abort) {
    ports.stderr("Nothing was written.")
    return fail(ports, flags, credential.error ?? UNKNOWN_CREDENTIAL_ERROR)
  }

  // credentials.json is written for a new key, AND when only the endpoints changed: a
  // `--base-url` or `--mcp-url` on a run that kept the saved key (or has none) used to
  // be dropped while the summary reported it. That path keeps the key in the file as it
  // is, and touches a url only when a flag named it, so a plain re-run stages nothing.
  // A run whose key the server refused (the interactive "Try a different key? → No")
  // still saves the MCP endpoint: no key is saved, but the surfaces below point at it,
  // or a later `--login` without the flag could not find them. It does NOT save its
  // `--base-url`: the saved key was refused THERE, and every SDK would then send that
  // key to a url that may be a typo.
  // The same holds when the key could not be checked there and the user chose not to
  // write it ("unverified-declined"): nothing vouches for that url either.
  const baseUrlWrite = credential.apiKey
    ? baseUrl
    : credential.status === "rejected" || credential.status === "unverified-declined"
      ? undefined
      : flags.baseUrl
  const endpointsOnly = !credential.apiKey && (baseUrlWrite !== undefined || mcpUrlWrite !== undefined)
  if (credential.apiKey || endpointsOnly) {
    const credsSource = ports.readText(credsPath)
    // A present-but-unparseable credentials.json is NOT treated as empty (which would
    // rebuild it from only apiKey+baseUrl and discard its unknown keys) — it aborts
    // naming the path, exactly like the sibling config editors. Only a genuinely
    // absent file is empty. Aborting here, before any file is staged, writes nothing.
    const existingCreds = readCredentialsFile(credsSource)
    if (existingCreds.status === "unparseable") {
      ports.stderr(`error: ${credsPath} is not valid JSON and will not be overwritten; fix or remove it, then re-run`)
      ports.stderr("Nothing was written.")
      return fail(ports, flags, {
        code: "credentials-unparseable",
        message: `${credsPath} is not valid JSON and will not be overwritten`,
        remedy: `fix or remove ${credsPath}, then re-run`,
      })
    }
    const contents = credentialsContents(
      existingCreds.status === "parsed" ? existingCreds.value : null,
      { ...(credential.apiKey ? { apiKey: credential.apiKey } : {}), baseUrl: baseUrlWrite, mcpUrl: mcpUrlWrite },
    )
    // A byte-identical rewrite is not a write. Re-running with the same key used to
    // stage credentials.json every time, so the summary said `wrote …` and the undo
    // told the user to restore a previous version of a file whose content had not
    // changed. Every sibling editor already reports `unchanged` in this situation.
    if (contents !== credsSource) {
      const delta: string[] = []
      if (credential.apiKey) {
        if (existingCredentials.apiKey && existingCredentials.apiKey !== credential.apiKey) {
          delta.push("the apiKey was replaced")
        } else if (!existingCredentials.apiKey) delta.push("the apiKey was added")
      }
      if (baseUrlWrite !== undefined && existingCredentials.baseUrl && existingCredentials.baseUrl !== baseUrlWrite) {
        delta.push("baseUrl was changed")
      } else if (!credential.apiKey && !existingCredentials.baseUrl && baseUrlWrite !== undefined) {
        delta.push("baseUrl was added")
      }
      if (typeof mcpUrlWrite === "string" && savedMcpUrl !== mcpUrlWrite) {
        delta.push(rawMcpUrl(credsSource) !== undefined ? "mcpUrl was changed" : "mcpUrl was added")
      } else if (mcpUrlWrite === null && rawMcpUrl(credsSource) !== undefined) delta.push("mcpUrl was removed")
      addFile(plan, {
        path: credsPath,
        contents,
        secret: true,
        created: credsSource === null,
        reason: credential.apiKey
          ? `store the API key for every surface (${maskKey(credential.apiKey)})`
          : "store the Telem deployment's urls for every surface (the API key in it is unchanged)",
        undo: undoLine(credsPath, credsSource === null, delta.join(", ") || undefined),
      })
    }
  }

  // ---- search options ------------------------------------------------------
  // No questions (owner, 2026-11-03: "we handle everything for client"). This used
  // to be an interview: "Customize search defaults?" and the auto-routing step. Both
  // defaults are what pressing Enter gave — Telem's recommended options, and
  // auto-routing on — so that is what every run now writes. Power users keep
  // `--auto-routing` and the files. A value the user already set is never changed.
  // (Reverses the generated interview of spec 2026-08-11 and the "asks this as a
  // step of its own" auto-routing design, on the owner's 2026-11-03 rule.
  const existingUser = safeJson(ports.readText(userPath))
  const answers: Record<string, unknown> = {}
  // The flag is the non-interactive API for the same screen, so it works with --yes
  // AND overrides the wizard when both spoke: it is the more explicit instruction.
  // "off" is WRITTEN, not removed: a missing key means "never asked", and only an
  // explicit "off" survives the next run's default.
  // The installer's default is routing on; a value already in the user file (a mode
  // or "off") is the user's earlier answer and is kept. See the project merge below.
  // `--login` is about the key: it writes no option, not even this default.
  const routingDefaulted = flags.autoRouting === undefined && !flags.login
  if (flags.autoRouting !== undefined) {
    answers.autoRouting = flags.autoRouting
  } else if (routingDefaulted && !hasAutoRouting(existingUser)) {
    answers.autoRouting = SUGGESTIONS.autoRouting?.[0]
  }

  // `--login` leaves the options file exactly as it is (it used to stop before this
  // point; it now goes on to the surfaces, so the new key reaches every app).
  const userMerge: ReturnType<typeof mergeTelemConfig> = flags.login
    ? { status: "unchanged", reason: "--login writes no option" }
    : mergeTelemConfig(ports.readText(userPath), answers, userPath)
  if (userMerge.status === "abort") {
    ports.stderr(`error: ${userMerge.reason}`)
    ports.stderr("Nothing was written.")
    return fail(ports, flags, {
      code: "config-unparseable",
      message: userMerge.reason,
      remedy: `fix or remove ${userPath}, then re-run`,
    })
  }
  if (userMerge.status === "write") {
    addFile(plan, {
      path: userPath,
      contents: userMerge.contents,
      secret: false,
      created: userMerge.created,
      reason: "user-level Telem options, read by every surface",
      undo: undoLine(userPath, userMerge.created),
    })
  }

  // The deprecated per-host files sit ABOVE the file we just wrote (spec
  // levels 3/4 vs 5), so an answer they also set will never take effect. Say so
  // rather than reporting a success the user will not observe.
  plan.warnings.push(
    ...legacyWarnings(
      findLegacyFiles(ports.readText, join, {
        home: ports.env.HOME ?? ports.env.USERPROFILE ?? "",
        projectRoot: project?.root,
      }),
      Object.keys(answers).filter((key) => answers[key] !== undefined),
    ),
  )

  // A project file only when asked for with `--project` (no longer a question: the
  // user file already holds everything a first run needs).
  const wantProject = flags.login ? false : flags.project
  if (wantProject) {
    const root = project?.root ?? ports.cwd
    const projectPath = join(root, ".telem", "telem.json")
    // The synthesized routing default goes to the USER file only. The project file
    // outranks it, so writing it here would replace a project "off" or override a
    // user "off"; without the key the project simply inherits the user's answer.
    const projectAnswers = { ...answers }
    if (routingDefaulted) delete projectAnswers.autoRouting
    const projectMerge = mergeTelemConfig(ports.readText(projectPath), projectAnswers, projectPath)
    if (projectMerge.status === "abort") {
      ports.stderr(`error: ${projectMerge.reason}`)
      ports.stderr("Nothing was written.")
      return fail(ports, flags, {
        code: "project-config-unparseable",
        message: projectMerge.reason,
        remedy: `fix or remove ${projectPath}, then re-run`,
      })
    }
    if (projectMerge.status === "write") {
      addFile(plan, {
        path: projectPath,
        contents: projectMerge.contents,
        secret: false,
        created: projectMerge.created,
        reason: "project-level Telem options, shared with everyone who clones this repo",
        undo: undoLine(projectPath, projectMerge.created),
      })
    }
  }

  // ---- per-surface steps --------------------------------------------------
  // The effective key a surface can carry inline (the hosted Codex remote writes it
  // into config.toml's http_headers): a freshly provided one, else the one already
  // on disk. Undefined when neither exists (a --dry-run, or a keyless run).
  //
  // A key the SERVER REFUSED is threaded NOWHERE. `rejected` is the outcome of both
  // 401 paths — the key just pasted, and the one already in credentials.json — and
  // both end with a warning saying no API key was saved. The fallback above used to
  // resolve that same refused key straight back out of `existingCredentials` and write
  // it into Codex's Authorization header and Claude's pluginConfigs, so the run
  // configured every surface with a credential the deployment had already rejected,
  // two lines under a warning that said it had not. `unverified` is deliberately NOT
  // in this set: a network failure says nothing about the key, and that path keeps it.
  const surfaceApiKey =
    credential.status === "rejected" ? undefined : (credential.apiKey ?? existingCredentials.apiKey)
  // A run that replaces the saved key: only then is an entry still holding the old one
  // worth a word (`noteHeldKey`).
  mcp.keyChanged = Boolean(credential.apiKey && existingCredentials.apiKey && credential.apiKey !== existingCredentials.apiKey)
  await planSurfaces(ports, flags, ui, {
    plan,
    selected,
    tools,
    interactive,
    apiKey: surfaceApiKey,
    autoRouting: hostedRouting(answers.autoRouting ?? (existingUser as Record<string, unknown> | null)?.autoRouting),
    mcp,
  })

  // A private REST deployment with the hosted MCP endpoint: a tool left pointing at
  // mcp.telem.ai sends this deployment's key there. Legitimate for a staging router, so a
  // warning rather than a stop — but it names only the tools whose entry points at the
  // hosted server AFTER this run (read from the plan), never one left on another url.
  // A saved `https://router.telem.ai/` is the hosted router, not a private one.
  if (baseUrl.replace(/\/+$/, "") !== DEFAULT_BASE_URL && mcp.url === HOSTED_MCP_URL) {
    const names = hostedMcpSurfaces(ports, plan, home, selected, mcp).map((id) => surfaceById(id)?.label ?? id)
    const parts = [
      ...(names.length ? [`${names.join(", ")} will send your Telem key to the hosted MCP server`] : []),
      ...(selected.includes("mcp-json") ? ["the printed snippet points at the hosted MCP server"] : []),
    ]
    if (parts.length) {
      plan.warnings.push(
        `the deployment is ${baseUrl}, but the MCP endpoint is the hosted ${HOSTED_MCP_URL}: ${parts.join(", and ")}. ` +
          "If your deployment has its own MCP endpoint, re-run with --mcp-url <your MCP endpoint>",
      )
    }
  }

  return finish(ports, flags, plan, {
    say,
    ui,
    baseUrl,
    // What credentials.json holds after this run, when that is not the url this run used:
    // a `--base-url` the key was refused at (or not written at) is not saved (above).
    savedBaseUrl:
      credential.status === "rejected" || credential.status === "unverified-declined"
        ? (existingCredentials.baseUrl ?? DEFAULT_BASE_URL)
        : baseUrl,
    mcpUrl: mcp.url,
    credential,
    // The EFFECTIVE key actually threaded into surfaces and written inline (e.g. into
    // Codex's config.toml http_headers) — a freshly resolved one, else the kept key
    // already on disk. The secret-scan guard must cover this, not just credential.apiKey.
    effectiveApiKey: surfaceApiKey,
    // And the key that was on disk BEFORE this run. On a rotation it is superseded
    // but usually still live — a secret this run must not print either.
    existingApiKey: existingCredentials.apiKey,
    credsPath,
    interactive,
    verifyAgain: Boolean(credential.apiKey),
    progress,
  })
}

// ---------------------------------------------------------------------------
// surfaces
// ---------------------------------------------------------------------------

/**
 * The tool picker. Every surface in the catalog is listed, always — the old
 * "show the N surface(s) that aren't installed?" confirm made the user answer a
 * question about a list they had not seen yet, to hide entries they might well
 * want (a host they are about to install). Instead an entry whose host binary is
 * not on PATH keeps its place and carries a dimmed "(not detected on this
 * machine)" suffix, sorted after the detected ones inside its own group.
 *
 * The detected AGENT HOSTS are pre-checked: a trusting Enter should produce a
 * working install rather than an installer that configured nothing. A surface with
 * no probe of its own (the copy-paste MCP snippet) is neither tagged — there is no
 * host for it to be missing — nor pre-checked, since it only prints something.
 */
/**
 * Exactly one agent host on this machine: use it without asking, and say so — with the
 * way to add another, since a GUI app that is not on PATH is not detected.
 */
function onlyHost(surface: Surface, say: (line: string) => void): SurfaceId[] {
  say(`Installing into ${appName(surface.label)}. To add other tools: ${NPX_COMMAND} --client <name>`)
  return [surface.id]
}

/** `--login` at a terminal: the new key goes to every agent host on this machine. */
function loginHosts(hosts: Surface[], say: (line: string) => void): SurfaceId[] {
  if (hosts.length) say(`Giving the new key to: ${hosts.map((surface) => appName(surface.label)).join(", ")}`)
  return hosts.map((surface) => surface.id)
}

async function chooseSurfaces(ui: Ui, detected: string[], plan: Plan): Promise<SurfaceId[]> {
  const missingHost = (surface: Surface) => surface.probe !== null && !detected.includes(surface.id)
  const options: Record<string, { value: string; label: string; hint?: string }[]> = {}
  for (const { group, surfaces: allSurfaces } of surfaceGroups()) {
    const surfaces = allSurfaces.filter((s) => !s.hiddenFromPicker)
    if (surfaces.length === 0) continue // a group of only hidden surfaces vanishes whole
    const ordered = [...surfaces.filter((s) => !missingHost(s)), ...surfaces.filter(missingHost)]
    options[group] = ordered.map((surface) => ({
      value: surface.id,
      label: surface.label,
      hint: missingHost(surface) ? `${surface.hint} (not detected on this machine)` : surface.hint,
    }))
  }
  const chosen = await ui.groupMultiselect({
    message: "Which tools should Telem be installed into?",
    options,
    // Pre-checked: the hosts this machine actually has. Space still deselects any
    // of them, and the group header toggles a whole group.
    initialValues: SURFACES.filter((surface) => surface.probe !== null && detected.includes(surface.id)).map(
      (surface) => surface.id,
    ),
    required: false,
  })
  const selected = chosen.filter((id): id is SurfaceId => surfaceById(id) !== undefined)
  if (!selected.length) {
    // Deselecting everything is a legitimate answer (the key and the shared options
    // are still worth writing) — but it is indistinguishable from a mis-keyed
    // Space, and silence would let the run end with "Telem is set up" having
    // connected Telem to nothing.
    plan.notes.push(
      "No tool was selected — only your key and ~/.telem/telem.json were written. " +
        "Re-run and press Space on a tool to connect one.",
    )
  }
  return selected
}

type SurfaceContext = {
  plan: Plan
  selected: SurfaceId[]
  tools: Record<string, ToolInfo>
  interactive: boolean
  /**
   * The resolved credential a surface may write into its OWN store: the hosted Codex
   * remote's `http_headers` in config.toml, and Claude's `pluginConfigs` in settings.json.
   */
  apiKey?: string
  /** The `X-Telem-Auto-Routing` value for the hosted MCP connection: the user's
   * effective answer when it is one the server accepts, else absent (no header). */
  autoRouting?: HostedRouting
  /** The Telem MCP endpoint every hosted surface points at. */
  mcp: McpTarget
}

/**
 * Where the hosted surfaces point: `url` (`--mcp-url`, else the saved `mcpUrl`, else the
 * hosted endpoint) and the endpoint an earlier run saved (`prior`). An entry on either,
 * or on the hosted endpoint, is ours: repointed at `url` and re-keyed. Any other url is
 * the user's own server and is left alone.
 */
type McpTarget = {
  url: string
  prior?: string
  savedApiKey?: string
  repointKeyed: boolean
  /** This run replaces the saved key (set once the key is resolved). */
  keyChanged?: boolean
  /** The url Claude Code's telem plugin points at after this run, set by its planner
   * (undefined when nothing was installed). */
  claudeUrl?: string | null
  /** The console that issues keys for this deployment (consoleUrlFor), which the Claude
   * Code plugin's key prompt names when its manifest is repointed. */
  consoleUrl: string
}

/**
 * A `telem` entry that is not ours stays as it is. When this install is on a private
 * endpoint (or was, before), say so, naming the file: a tool still on another endpoint
 * is otherwise invisible. The hosted-only run prints nothing new.
 */
function noteForeign(plan: Plan, id: SurfaceId, mcp: McpTarget, path: string, entry: string, foreignUrl: string | undefined): void {
  if (!foreignUrl || (mcp.url === HOSTED_MCP_URL && mcp.prior === undefined)) return
  plan.notes.push(
    surfaceNote(
      id,
      `${entry} in ${path} points at ${foreignUrl}, which is not a Telem endpoint this installer set up, ` +
        `so it was left as it is. To use ${mcp.url}, change its url by hand.`,
    ),
  )
}

/** An entry that still holds the saved key at a url that is not ours (`entryOwnership`):
 * left alone, and named only on a run that replaces the key — the one moment that leaves
 * it with a key the user may be about to revoke. A no-rotation run says nothing. */
function noteHeldKey(plan: Plan, id: SurfaceId, mcp: McpTarget, path: string, entry: string, url: string | undefined): void {
  if (!url || !mcp.keyChanged) return
  plan.notes.push(
    surfaceNote(
      id,
      `${entry} in ${path} points at ${url} and still holds your previous Telem key; this run leaves it alone. ` +
        // Not a bare "re-run with --mcp-url": that also saves the url and repoints every
        // other tool to it, which is right only if they all use that endpoint.
        `If all your Telem tools use that endpoint, re-run with --mcp-url ${url}; ` +
        "otherwise update its Authorization header by hand.",
    ),
  )
}

/**
 * The selected MCP tools whose `telem` entry points at the hosted MCP after this run, read
 * from what the plan stages (or the file as it stands): a tool left on another url, a
 * stdio table, or one that failed is not among them. Claude Code's comes from its planner.
 */
function hostedMcpSurfaces(
  ports: Ports,
  plan: Plan,
  home: string,
  selected: readonly SurfaceId[],
  mcp: McpTarget,
): SurfaceId[] {
  const final = (path: string) => plan.files.find((file) => file.path === path)?.contents ?? ports.readText(path)
  const tomlUrl = (path: string) => {
    const source = final(path)
    const scan = source === null ? null : scanToml(source)
    const telem = scan?.ok ? findTelemTable(scan.lines) : null
    return scan?.ok && telem ? tableUrl(scan.lines, telem) : null
  }
  // Muse also reads the `mcp_servers` spelling (its editor renames it, but a file the
  // plan does not write keeps it), so that one counts too.
  const jsonUrl = (path: string, alsoSnake = false) => {
    type Servers = { telem?: { url?: unknown; serverUrl?: unknown } }
    const file = safeJson(final(path)) as { mcpServers?: Servers; mcp_servers?: Servers } | null
    const servers = file && typeof file === "object" ? (file.mcpServers ?? (alsoSnake ? file.mcp_servers : undefined)) : undefined
    // `serverUrl` is Antigravity's name for it; no other host writes that key.
    const url = servers?.telem?.url ?? servers?.telem?.serverUrl
    return typeof url === "string" ? url : null
  }
  const urlOf: Partial<Record<SurfaceId, () => string | null>> = {
    codex: () => tomlUrl(join(codexHomeDir(ports.env, home), "config.toml")),
    grok: () => tomlUrl(grokConfigPath(grokHome(ports.env, home))),
    muse: () => jsonUrl(museSettingsPath(museConfigDir(ports.env, home)), true),
    vscode: () => jsonUrl(copilotMcpConfigPath(copilotHome(ports.env, home))),
    cursor: () => jsonUrl(editorAgentSpec(ports, "cursor", home).mcpPath),
    devin: () => jsonUrl(editorAgentSpec(ports, "devin", home).mcpPath),
    antigravity: () => jsonUrl(editorAgentSpec(ports, "antigravity", home).mcpPath),
    "claude-code": () => mcp.claudeUrl ?? null,
  }
  return selected.filter((id) => {
    const read = urlOf[id]
    const outcome = plan.outcomes.find((entry) => entry.id === id)
    return read !== undefined && outcome?.status !== "failed" && read() === HOSTED_MCP_URL
  })
}

/** `mcpServers.telem.url` of a plugin manifest, or null. */
function manifestUrl(source: string | null): string | null {
  const file = safeJson(source) as { mcpServers?: { telem?: { url?: unknown } } } | null
  const url = file && typeof file === "object" ? file.mcpServers?.telem?.url : undefined
  return typeof url === "string" ? url : null
}

/** credentials.json's raw `mcpUrl`, whatever it holds; undefined when the file has none. */
function rawMcpUrl(source: string | null): unknown {
  const file = safeJson(source)
  return file && typeof file === "object" && !Array.isArray(file) ? (file as Record<string, unknown>).mcpUrl : undefined
}

async function planSurfaces(
  ports: Ports,
  flags: Flags,
  ui: Ui | null,
  context: SurfaceContext,
): Promise<void> {
  const { plan, selected, tools } = context
  const home = ports.env.HOME ?? ports.env.USERPROFILE ?? ""

  // Python bootstrap, once, for every Python surface that was chosen — the surfaces
  // that actually RUN a telem-sdk console script, which is what `needsPython` marks.
  // That is `claude-skill` alone now (`telem-install-skill`): Codex points at the
  // HOSTED remote over https, and so does the copy-paste snippet, so neither spawns
  // anything locally and neither must offer to install a Python package nothing will
  // execute. The `telem-mcp` binary is still what the check LOOKS for, because it is
  // the console script the SDK provides. The missing dependency is handled the SAME
  // way node is in install.sh (design): detect → ASK → install-or-guide. There
  // are two shapes:
  //   * a Python package manager exists (uv/pip) → offer to install telem-sdk;
  //   * none exists → offer to install `uv` ITSELF (astral, user-level, no sudo),
  //     and — because detection is a start-of-run snapshot and installs are deferred
  //     to one commit at the end (design idempotence) — the SDK-dependent surfaces
  //     finish on a RE-RUN, which the summary says plainly. We do NOT fake a within-run
  //     re-detect by chaining `uv tool install` onto a uv that is not yet on PATH.
  const needsPython = selected.some((id) => surfaceById(id)?.needsPython)
  if (needsPython && !tools[PYTHON_PROBE]?.path) {
    const installer = pythonInstaller(tools)
    if (installer) {
      const line = `${installer.join(" ")} "${PYTHON_PACKAGE}"`
      // Two branches, one consent question — "may I install what the Python surfaces
      // need?". Non-interactively that used to read `--yes` here and `--install-uv`
      // below, so `--install-uv` alone could not consent to THIS branch even though
      // its help text said it covered "the Python surfaces". `--install-uv` now
      // consents to both. `--yes` deliberately still does NOT reach the uv branch:
      // that one is a `curl … | sh` from the network, which is not something a bare
      // "take the defaults" should trigger in CI.
      //
      // AT A TERMINAL THE QUESTION IS ALWAYS ASKED. The flags used to short-circuit it,
      // so `--install-uv` silently consented to an install in the same run that warned
      // the user the flag had been ignored because the wizard asks. Same shape as the
      // uv branch below: `ui ? ask: flags`.
      const consented = ui
        ? await ui.confirm({ message: `${PYTHON_PROBE} is not on PATH. Run \`${line}\`?`, initialValue: true })
        : flags.yes || flags.installUv
      if (consented) {
        plan.commands.push({
          surface: "python",
          argv: [...installer, PYTHON_PACKAGE],
          reason: `install the Python SDK, which provides ${PYTHON_PROBE}`,
          optional: false,
        })
      } else {
        plan.notes.push(
          `The Python surfaces need the Telem SDK. Install it first:\n\n    ${line}\n\nthen re-run this installer.`,
        )
        plan.warnings.push(`${PYTHON_PROBE} is not installed; the Python surfaces will not start until it is`)
      }
    } else {
      // No Python package manager at all — offer to install uv (design).
      const uvCommand = uvInstallCommand(ports.platform)
      const consented = ui
        ? await ui.confirm({
            message: "No Python package manager (uv/pip) was found. Install uv for you? (user-level, no sudo)",
            initialValue: true,
          })
        : flags.installUv
      if (consented) {
        plan.commands.push({
          surface: "python",
          argv: uvCommand,
          reason: "install uv (user-level, no sudo) to provide the Telem Python SDK",
          optional: false,
        })
        plan.notes.push(
          `Installing uv now. The Python surfaces (the Claude Agent Skill) need ${PYTHON_PACKAGE}, which uv then installs — ` +
            `re-run \`${CREATE_COMMAND}\` after this to finish them (this run installs uv; the next detects it).`,
        )
        plan.warnings.push(
          `${PYTHON_PROBE} is not installed yet; the Python surfaces finish on a re-run, once uv has installed ${PYTHON_PACKAGE}`,
        )
      } else {
        plan.notes.push(
          `The Python surfaces need a Python package manager. Install uv (user-level, no sudo):\n\n` +
            `    ${uvCommand.join(" ")}\n\nthen \`uv tool install "${PYTHON_PACKAGE}"\` and re-run this installer.`,
        )
        plan.warnings.push(`no Python package manager found; the Python surfaces will not start until ${PYTHON_PROBE} is installed`)
      }
    }
  }

  for (const id of selected) {
    // No `default:` arm. The switch covers every SurfaceId, so the arm that used to
    // sit here — reporting `skipped`, "no planner for X" — could never run; its only
    // effect was a status in the vocabulary that no user ever saw. Exhaustiveness is
    // now the compiler's job: adding a SurfaceId without a planner fails typecheck.
    switch (id) {
      case "opencode":
        planOpencode(ports, plan, home)
        break
      case "claude-code":
        await planClaudeCode(ports, flags, ui, plan, tools, home, context.apiKey, context.mcp)
        break
      case "codex":
        await planCodex(ports, flags, ui, plan, home, tools, context.apiKey, context.autoRouting, context.mcp)
        break
      case "grok":
        await planGrok(ports, flags, ui, plan, home, context.apiKey, context.autoRouting, context.mcp)
        break
      case "pi":
        planPi(plan, tools)
        break
      case "openclaw":
        planOpenclaw(ports, plan, tools)
        break
      case "hermes":
        planHermes(ports, plan, tools, home)
        break
      case "muse":
        await planMuse(ports, flags, ui, plan, home, context.apiKey, context.autoRouting, context.mcp)
        break
      case "vscode":
        planCopilot(ports, plan, home, context.apiKey, context.autoRouting, context.mcp)
        break
      case "cursor":
      case "devin":
      case "antigravity":
        planEditorAgent(ports, plan, home, editorAgentSpec(ports, id, home), context.apiKey, context.autoRouting, context.mcp)
        break
      case "claude-skill":
        planClaudeSkill(plan, tools)
        break
      case "mcp-json":
        // The HOSTED server, not a local `telem-mcp` process. Every other surface
        // moved to https://mcp.telem.ai/mcp; printing the stdio snippet here left the
        // one copy-paste surface as the only route that needed a Python install and
        // a local binary to work at all. The key is NOT interpolated — this snippet
        // is printed to a terminal and pasted into a file the installer does not own,
        // and the invariant is that the key is never printed.
        plan.notes.push(
          surfaceNote(
            id,
            `paste this into the client's MCP config, with your own key in place of ` +
              `tlm_… (it is in ~/.telem/credentials.json):\n\n` +
              `${JSON.stringify(
                {
                  mcpServers: {
                    telem: {
                      url: context.mcp.url,
                      headers: {
                        Authorization: "Bearer tlm_…",
                        ...(context.autoRouting ? { [ROUTING_HEADER]: context.autoRouting } : {}),
                      },
                    },
                  },
                },
                null,
                2,
              )}`,
          ),
        )
        setOutcome(plan, id, "manual", context.mcp.url === HOSTED_MCP_URL ? "hosted snippet printed below" : "snippet printed below")
        break
    }
  }
}

/**
 * Every note is prefixed with its surface's CATALOG LABEL, verbatim — the same words
 * the picker showed when the user chose it. The prefixes used to be hand-written per
 * call site and drifted (`Claude Code:` for a surface labelled "Claude Code (plugin)",
 * no prefix at all on the mcp-json snippet), so a note could not be traced back to the
 * thing it was about.
 */
function surfaceNote(id: SurfaceId, body: string): string {
  return `${surfaceById(id)?.label ?? id}: ${body}`
}

/**
 * ONE template for "the host is not here, so here is what to run once it is".
 *
 * There were two dialects — "run these once `X` is on PATH" for Claude/pi/openclaw and
 * "`X` is not on PATH, so the telem plugin was NOT installed … or register it by hand"
 * for Codex — describing the identical state in different words and different orders.
 */
function notOnPathNote(id: SurfaceId, binary: string, commands: string[][], epilogue?: string): string {
  const list = commands.map((argv) => `    ${argv.join(" ")}`).join("\n")
  const body =
    `\`${binary}\` is not on PATH, so this was not installed. ` +
    `Run ${commands.length === 1 ? "this" : "these"} once it is:\n\n${list}` +
    (epilogue ? `\n\n${epilogue}` : "")
  return surfaceNote(id, body)
}

function opencodeConfigDir(ports: Ports, home: string): string {
  const xdg = (ports.env.XDG_CONFIG_HOME ?? "").trim()
  return xdg ? join(xdg, "opencode") : join(home, ".config", "opencode")
}

function planOpencode(ports: Ports, plan: Plan, home: string): void {
  const path = pickOpencodeConfigPath(opencodeConfigDir(ports, home), ports.exists, join)
  const source = ports.readText(path)
  const edit = planOpencodePlugin(source, OPENCODE_PLUGIN_PACKAGE, path)
  if (edit.status === "abort") {
    plan.notes.push(surfaceNote("opencode", edit.reason))
    setOutcome(plan, "opencode", "failed", edit.reason)
    return
  }
  if (edit.status === "unchanged") {
    setOutcome(plan, "opencode", "unchanged", edit.reason)
    return
  }
  addFile(plan, {
    path,
    contents: edit.contents,
    secret: false,
    created: edit.created,
    reason: edit.reason,
    undo: edit.created ? undoLine(path, true) : `remove "${OPENCODE_PLUGIN_PACKAGE}" from the plugin array in ${path}`,
  })
  setOutcome(plan, "opencode", "installed", edit.reason)
}

function resolveClaudePluginDir(ports: Ports): string | null {
  const fromEnv = (ports.env.TELEM_CLAUDE_PLUGIN_DIR ?? "").trim()
  if (fromEnv) return fromEnv
  const fromPorts = (ports.claudePluginDir ?? "").trim()
  return fromPorts || null
}

/**
 * The packaged Claude Code plugin the planner copies, read file by file
 * (`CLAUDE_PLUGIN_FILES`; a `null` contents means that file is missing), or null when
 * the source folder is not there at all. One reader for `planClaudeCode` and
 * `claudePluginConfigApplies`, so the pre-paste note and the planner cannot drift.
 */
function claudePluginSource(ports: Ports): { dir: string; files: { relative: string; contents: string | null }[] } | null {
  const dir = resolveClaudePluginDir(ports)
  if (!dir || !ports.exists(dir)) return null
  return {
    dir,
    files: CLAUDE_PLUGIN_FILES.map((relative) => ({ relative, contents: ports.readText(join(dir, ...relative.split("/"))) })),
  }
}

async function planClaudeCode(
  ports: Ports,
  flags: Flags,
  ui: Ui | null,
  plan: Plan,
  tools: Record<string, ToolInfo>,
  home: string,
  apiKey: string | undefined,
  mcp: McpTarget,
): Promise<void> {
  const claude = tools.claude?.path
  // The folder Claude Code runs the plugin from: a copy outside the npx cache (claude.ts).
  const copyDir = claudePluginCopyDir(home)
  // Only an installer run makes the copy, so the hand-run advice is the installer itself,
  // never `marketplace add` of a folder that does not exist yet (or of the npx cache).
  const rerun = [...NPX_COMMAND.split(" "), "--client", "claude-code"]

  // A plugin with no key cannot authenticate, and that is just as true on the two
  // guided paths below — which is where the warning used to be unreachable, because it
  // sat after both of their returns. The user was told to run the install commands by
  // hand and never told the key was missing from the config those commands read.
  if (!apiKey) {
    plan.warnings.push(
      `the telem Claude plugin has no key yet; add one with \`${NPX_COMMAND} --login\``,
    )
  }

  if (!claude) {
    plan.notes.push(notOnPathNote("claude-code", "claude", [rerun]))
    setOutcome(plan, "claude-code", "manual", "claude is not on PATH; the command is printed below")
    return
  }
  const pluginSource = claudePluginSource(ports)
  const missing = pluginSource ? pluginSource.files.filter((file) => file.contents === null).map((file) => file.relative) : []
  if (!pluginSource || missing.length) {
    // The plugin installs from the the sibling plugin this package carries. Without
    // all of it there is nothing to copy, so guide rather than register a broken folder.
    const why = pluginSource
      ? `the bundled telem plugin at ${pluginSource.dir} is missing ${missing.join(", ")}`
      : "the bundled telem plugin source was not found"
    plan.notes.push(
      surfaceNote(
        "claude-code",
        `${why}, so this was not installed. Re-run with the published \`${NPX_COMMAND}\`, ` +
          `or point TELEM_CLAUDE_PLUGIN_DIR at a claude-plugin-telem folder and run:\n\n    ${rerun.join(" ")}`,
      ),
    )
    setOutcome(plan, "claude-code", "manual", pluginSource ? "claude-plugin-telem source incomplete" : "claude-plugin-telem source not found")
    return
  }

  // Capture TELEM_API_KEY into the plugin's userConfig — a 0600 secret file inside
  // the Claude config dir, never on argv. Staged like every other write, so
  // a cancelled run leaves it unwritten. Only staged when a key is configured; a
  // keyless run still installs the plugin (it just cannot authenticate yet).
  //
  // The same file carries two more edits. The allow rules for Telem search and fetch
  // (below) need no question. The consent-gated one is "WebSearch" and "WebFetch"
  // in permissions.deny, which switches Claude Code's default web search and fetch to
  // Telem (owner design, 2026-10-26; WebFetch and the "switch the default" wording,
  // owner 2026-11-03; Codex's web_search step, below, is the model). Asked only here,
  // once the plugin is going in — denying the built-ins without Telem installed would
  // leave Claude Code with no web search at all — and skipped when both rules are
  // already there: a Yes that changes nothing is noise. A file that has only one (an
  // install from before WebFetch was added) is asked about the other.
  const configDir = claudeConfigDir(ports.env, home)
  const configPath = claudePluginConfigPath(configDir)
  const source = ports.readText(configPath)
  let contents = source
  const reasons: string[] = []
  const undo: string[] = []
  const stage = (edit: ClaudePluginConfigEdit, reason: string, revert: string): boolean => {
    if (edit.status === "unparseable") {
      plan.notes.push(surfaceNote("claude-code", edit.reason))
      setOutcome(plan, "claude-code", "failed", edit.reason)
      return false
    }
    if (edit.status === "write") {
      contents = edit.contents
      reasons.push(reason)
      undo.push(revert)
    }
    return true
  }
  if (apiKey) {
    const keyed = planClaudePluginConfig(contents, apiKey, configPath)
    if (!stage(keyed, `store TELEM_API_KEY in the ${CLAUDE_PLUGIN_REF} plugin's userConfig`, `remove the "${CLAUDE_PLUGIN_REF}" entry`)) return
  }
  // Telem search and fetch in permissions.allow, so Claude Code runs them without a
  // prompt (owner, 2026-11-03: "for no approval prompt, we just set allow for 2 tools
  // right, during installing"). No question, on every install and update, keyed or not:
  // the two tools only read the web, and a plugin cannot ship allow rules itself. Never
  // the monitor tools. A tool the user's own deny or ask rule covers gets no allow rule
  // (that rule wins in Claude Code anyway), and the user is told why.
  const allowRules = claudeAllowRulesMissing(contents)
  const allowed = planClaudeTelemAllow(contents, configPath)
  const allowList = allowRules.add.map((rule) => `"${rule}"`).join(" and ")
  if (!stage(allowed, "allow Telem search and page reads without asking", `remove ${allowList} from permissions.allow`)) return
  const blockedBy = new Map<string, { list: "deny" | "ask"; by: string; rules: string[] }>()
  for (const { rule, list, by } of allowRules.blocked) {
    const key = `${list}\u0000${by}`
    const entry = blockedBy.get(key) ?? { list, by, rules: [] }
    entry.rules.push(rule)
    blockedBy.set(key, entry)
  }
  for (const { list, by, rules } of blockedBy.values()) {
    const them = rules.length > 1 ? "them" : "it"
    plan.notes.push(
      surfaceNote(
        "claude-code",
        `your own permissions.${list} rule "${by}" in ${abbreviateHome(configPath, home)} covers ${rules.join(" and ")}, ` +
          `and your rule wins: the installer added no allow rule for ${them}, so Claude Code ` +
          (list === "ask" ? "still asks before each call" : `still blocks ${them}`),
      ),
    )
  }
  const missingWebRules = claudeWebRulesMissing(source)
  const webRules = missingWebRules.map((rule) => `"${rule}"`).join(" and ")
  const switchWeb = !missingWebRules.length
    ? false
    : ui
      ? await ui.confirm({
          message: `Switch Claude Code's default web search and fetch to Telem? (adds ${webRules} to permissions.deny in ${abbreviateHome(configPath, home)})`,
          initialValue: true,
        })
      : flags.claudeDisableWebSearch
  if (switchWeb) {
    const denied = planClaudeWebDeny(contents, configPath)
    if (!stage(denied, `add ${webRules} to permissions.deny so Claude Code's default web search and fetch is Telem`, `remove ${webRules} from permissions.deny`)) return
  }
  if (contents !== source && contents !== null) {
    addFile(plan, {
      path: configPath,
      contents,
      secret: true,
      created: source === null,
      reason: reasons.join("; "),
      undo: source === null ? undoLine(configPath, true) : `${undo.join(" and ")} in ${configPath}`,
    })
  }

  // Where Claude Code runs the plugin from. Claude Code 2.1.317 runs a directory-sourced
  // plugin IN PLACE from the folder its marketplace names; the copy it makes under
  // ~/.claude/plugins/cache/ is not used (live check, 2026-11-03). This package's own
  // folder, under npx, is in the npm cache, and when that folder went the plugin went
  // with it, without a message — and the old re-run path (`marketplace update` +
  // `plugin update`) never pointed Claude Code anywhere else, so it then failed on
  // every run. Hence the copy in ~/.telem/plugins, and the same commands on every run.
  //
  // A `telem` marketplace from GitHub or git (the public mirror, added by hand) is the
  // user's choice: nothing is copied or repointed, only `plugin update` runs.
  const registered = claudeMarketplaceSource(source, ports.readText(claudeKnownMarketplacesPath(configDir)))
  const update = ["claude", "plugin", "update", CLAUDE_PLUGIN_REF]
  if (registered.kind === "other") {
    plan.notes.push(surfaceNote("claude-code", `Claude Code uses the plugin from ${registered.from}; the installer left that as it is.`))
    // That plugin's own manifest names the hosted server.
    mcp.claudeUrl = HOSTED_MCP_URL
    if (mcp.url !== HOSTED_MCP_URL) {
      // That plugin's own manifest names the hosted server, and it is not ours to edit.
      plan.warnings.push(
        `Claude Code's telem plugin comes from ${registered.from}, whose MCP server is the hosted ${HOSTED_MCP_URL}; ` +
          `the installer left it as it is, so Claude Code does not use ${mcp.url}`,
      )
    }
    plan.commands.push({
      surface: "claude-code",
      argv: update,
      reason: "update the telem plugin from its own marketplace",
      optional: true,
    })
    setOutcome(plan, "claude-code", "installed", `the telem plugin comes from ${registered.from}; left as it is; claude plugin update telem@telem`)
    return
  }

  // The copy: every plugin file, unchanged, written over the old one only where it
  // differs. The folder is never removed, so the hook's own state there (window.json,
  // config-notice.json) survives a re-run. The one exception is a private deployment:
  // the copy's plugin.json then names its MCP endpoint (Claude Code reads that folder
  // live, so the next session uses it). On the hosted endpoint the copy is the source's
  // bytes, which also puts back a copy an earlier private run rewrote.
  let copied = false
  for (const file of pluginSource.files) {
    const path = join(copyDir, ...file.relative.split("/"))
    let contents = file.contents as string
    let repointed = false
    if (file.relative === CLAUDE_PLUGIN_MANIFEST && mcp.url !== HOSTED_MCP_URL) {
      const manifest = claudePluginManifestFor(contents, mcp.url, mcp.consoleUrl)
      if (manifest === null) {
        plan.warnings.push(
          `the telem plugin's ${CLAUDE_PLUGIN_MANIFEST} has no mcpServers.telem to point at ${mcp.url}; ` +
            "it was copied as it is, so Claude Code uses the server it names",
        )
      } else {
        repointed = manifest !== contents
        contents = manifest
      }
    }
    if (file.relative === CLAUDE_PLUGIN_MANIFEST) mcp.claudeUrl = manifestUrl(contents)
    const existing = ports.readText(path)
    if (existing === contents) continue
    // A copy whose manifest was pointed elsewhere by hand is rewritten on the implicit
    // hosted default, as it always was (the copy is the source's bytes). Say so, and how
    // to keep that url, since the entry it replaces may be the only one that worked.
    if (file.relative === CLAUDE_PLUGIN_MANIFEST && mcp.url === HOSTED_MCP_URL && !mcp.repointKeyed) {
      const handUrl = manifestUrl(existing)
      if (handUrl !== null && handUrl !== HOSTED_MCP_URL) {
        plan.notes.push(
          surfaceNote(
            "claude-code",
            `the plugin copy's ${CLAUDE_PLUGIN_MANIFEST} in ${copyDir} pointed at ${handUrl}; this run copies the ` +
              `plugin's own manifest over it, so Claude Code uses ${HOSTED_MCP_URL}. To keep ${handUrl}, ` +
              `re-run with --mcp-url ${handUrl}.`,
          ),
        )
      }
    }
    addFile(plan, {
      path,
      contents,
      secret: false,
      created: existing === null,
      reason: repointed
        ? `the telem Claude Code plugin's manifest, with its MCP server at ${mcp.url}`
        : mcp.url === HOSTED_MCP_URL
          ? "the telem Claude Code plugin (hosted MCP, lineage hooks and skill)"
          : `the telem Claude Code plugin (${mcpPhrase(mcp.url)}, lineage hooks and skill)`,
      undo: claudePluginUndoLine(copyDir),
    })
    copied = true
  }

  // `marketplace add <copy>` registers the folder, or repoints an existing `telem`
  // marketplace in place and keeps the key and enabledPlugins (even when the old folder
  // is gone), or is a no-op that exits 0. `plugin install` installs, or exits 0 when it
  // is already installed. On a re-run `plugin update` re-records the version; the copied
  // files are live at the next session start without it. NEVER `marketplace remove` or
  // `plugin uninstall` here: both delete pluginConfigs, which is the key.
  plan.commands.push({
    surface: "claude-code",
    argv: ["claude", "plugin", "marketplace", "add", copyDir],
    reason: "register the telem plugin folder with Claude Code",
    optional: false,
  })
  plan.commands.push({
    surface: "claude-code",
    argv: ["claude", "plugin", "install", CLAUDE_PLUGIN_REF],
    reason:
      mcp.url === HOSTED_MCP_URL
        ? "install the telem Claude Code plugin (hosted MCP + lineage hook)"
        : `install the telem Claude Code plugin (${mcpPhrase(mcp.url)} + lineage hook)`,
    optional: false,
  })
  if (registered.kind === "directory") {
    plan.commands.push({
      surface: "claude-code",
      argv: update,
      reason: "record the telem plugin's new version",
      optional: true,
    })
  }
  const steps = [
    ...(copied ? [`copy the telem plugin into ${copyDir}`] : []),
    ...(registered.kind === "directory" && registered.path !== copyDir
      ? [`point the telem marketplace at it instead of ${registered.path || "its old folder"}`]
      : []),
    registered.kind === "directory"
      ? "claude plugin marketplace add + plugin install + plugin update telem"
      : "claude plugin marketplace add + plugin install telem",
  ]
  setOutcome(plan, "claude-code", "installed", steps.join("; "))
}

/**
 * What the Muse surface copies into `<muse config>/`, from where it ships: the Muse
 * hook and skill from this package's `muse/`, and the two Codex hook modules the hook
 * imports from the packaged Codex plugin. Copied because a user hook needs a path that
 * outlives this run (an `npx` cache does not), and flat, so the imports resolve.
 */
function museFiles(ports: Ports, configDir: string): { path: string; contents: string | null }[] | null {
  const museDir = (ports.museDir ?? "").trim()
  const pluginDir = resolveCodexPluginDir(ports)
  if (!museDir || !pluginDir) return null
  const hookDir = join(configDir, "telem")
  return [
    { path: join(hookDir, MUSE_HOOK_FILE), contents: ports.readText(join(museDir, MUSE_HOOK_FILE)) },
    ...["telem-reasoning.mjs", "telem-config.mjs"].map((name) => ({
      path: join(hookDir, name),
      contents: ports.readText(join(pluginDir, "hooks", name)),
    })),
    { path: join(configDir, "skills", "telem", "SKILL.md"), contents: ports.readText(join(museDir, "SKILL.md")) },
  ]
}

/**
 * The Muse CLI surface: one settings.json edit (the hosted server with the key, the
 * telem hook, and — with consent — Muse's built-in web search off), plus the hook and
 * skill files (`museFiles`).
 */
async function planMuse(
  ports: Ports,
  flags: Flags,
  ui: Ui | null,
  plan: Plan,
  home: string,
  apiKey: string | undefined,
  autoRouting: HostedRouting | undefined,
  mcp: McpTarget,
): Promise<void> {
  const configDir = museConfigDir(ports.env, home)
  const settingsPath = museSettingsPath(configDir)
  const source = ports.readText(settingsPath)
  // The Codex question, the same default: Yes. Skipped when it is already off.
  const disableWebSearch = museWebSearchOff(source)
    ? false
    : ui
      ? await ui.confirm({
          message: `Switch Muse's default web search and fetch to Telem? (sets tools.web_search.mode = "off" in ${abbreviateHome(settingsPath, home)})`,
          initialValue: true,
        })
      : flags.museDisableWebSearch

  const files = museFiles(ports, configDir)
  const hookFound = files !== null && files.every((file) => file.contents !== null)

  const edit = planMuseSettings(
    source,
    {
      apiKey,
      autoRouting,
      mcpUrl: mcp.url,
      priorMcpUrl: mcp.prior,
      savedApiKey: mcp.savedApiKey,
      repointKeyed: mcp.repointKeyed,
      disableWebSearch,
      hookCommand: hookFound
        ? `node "${join(configDir, "telem", MUSE_HOOK_FILE)}" "${museSessionsDir(ports.env, home)}"`
        : null,
    },
    settingsPath,
  )
  if (edit.status === "unparseable") {
    plan.notes.push(surfaceNote("muse", edit.reason))
    setOutcome(plan, "muse", "failed", edit.reason)
    return
  }
  noteForeign(plan, "muse", mcp, settingsPath, "mcpServers.telem", edit.foreignUrl)
  noteHeldKey(plan, "muse", mcp, settingsPath, "mcpServers.telem", edit.heldKeyUrl)

  const changes: string[] = []
  if (edit.status === "write") {
    addFile(plan, {
      path: settingsPath,
      contents: edit.contents,
      secret: !edit.keyless && Boolean(apiKey),
      created: edit.created,
      reason: edit.changes.join("; "),
      undo: museUndoLine(edit, settingsPath),
    })
    changes.push(`${settingsPath}: ${edit.changes.join(", ")}`)
    if (edit.keyless) {
      plan.notes.push(
        surfaceNote(
          "muse",
          `mcpServers.telem points at ${mcpPhrase(mcp.url)} but no API key was available to write. ` +
            `Add "Authorization": "Bearer <your tlm_ key>" to its "headers" in ${settingsPath}.`,
        ),
      )
    }
  }
  // Rewritten when they differ, so a re-run ships hook and skill updates.
  let copied = false
  for (const file of hookFound ? files : []) {
    const existing = ports.readText(file.path)
    if (existing === file.contents) continue
    addFile(plan, {
      path: file.path,
      contents: file.contents as string,
      secret: false,
      created: existing === null,
      reason: "the telem Muse hook and skill",
      undo: undoLine(file.path, existing === null),
    })
    copied = true
  }
  if (copied) changes.push(`copy the telem hook and skill into ${configDir}`)

  if (!hookFound) {
    const reason = "the telem hook and skill were not found in this package, so searches are not recorded with lineage or reasoning"
    plan.notes.push(surfaceNote("muse", `${reason}. Re-run with the published \`${NPX_COMMAND}\`.`))
    setOutcome(plan, "muse", "partial", changes.length ? `${changes.join("; ")}; ${reason}` : reason)
    return
  }
  if (!changes.length) {
    setOutcome(plan, "muse", "unchanged", `${settingsPath} already has the telem server and hook`)
    return
  }
  setOutcome(plan, "muse", "installed", changes.join("; "))
}

/** What differs between the Cursor, Devin and Antigravity surfaces; cursor.ts, devin.ts and
 * antigravity.ts say why. */
type EditorAgentSpec = {
  id: "cursor" | "devin" | "antigravity"
  /** The host's own directory, for the outcome line. */
  dir: string
  mcpPath: string
  /** The file that registers the hook, and its edit. */
  hookPath: string
  planHook: (source: string | null) =>
    | { status: "unchanged" }
    | { status: "write"; contents: string; created: boolean; changes: string[]; addedHook: boolean }
    | { status: "unparseable"; reason: string }
  hookUndo: (edit: { created: boolean; addedHook: boolean }) => string
  /** Where the hook scripts are copied (its `hooks/`), and where the skill goes. */
  hookDir: string
  skillPath: string
  /** Files of our own beside those, made from the Claude Code plugin (Antigravity's plugin.json). */
  ownFiles?: (sourceDir: string) => { path: string; contents: string | null }[]
  /** Where the host's `mcpServers.telem` differs from the common shape (mcp-json.ts). */
  mcpEntry?: { urlKey: string; entryExtra: Json }
}

function editorAgentSpec(ports: Ports, id: "cursor" | "devin" | "antigravity", home: string): EditorAgentSpec {
  if (id === "antigravity") {
    const dir = antigravityConfigDir(home)
    const pluginDir = antigravityPluginDir(dir)
    const hookPath = antigravityHooksPath(pluginDir)
    return {
      id,
      dir,
      mcpPath: antigravityMcpPath(dir),
      hookPath,
      planHook: (source) => planAntigravityHooks(source),
      hookUndo: (edit) => antigravityHooksUndoLine(edit, hookPath, pluginDir),
      // The plugin folder holds everything: the scripts in its hooks/, the skill in its skills/.
      hookDir: pluginDir,
      skillPath: antigravitySkillPath(pluginDir),
      ownFiles: (sourceDir) => [
        {
          path: antigravityManifestPath(pluginDir),
          contents: antigravityPluginManifest(ports.readText(join(sourceDir, ".claude-plugin", "plugin.json"))),
        },
      ],
      mcpEntry: ANTIGRAVITY_MCP_ENTRY,
    }
  }
  if (id === "cursor") {
    const dir = cursorHome(home)
    const hookDir = cursorHookDir(home)
    const hookPath = cursorHooksPath(dir)
    return {
      id,
      dir,
      mcpPath: cursorMcpPath(dir),
      hookPath,
      planHook: (source) => planCursorHooks(source, hookDir, hookPath),
      hookUndo: (edit) => cursorHooksUndoLine(edit, hookPath, hookDir),
      hookDir,
      skillPath: cursorSkillPath(dir),
    }
  }
  const dir = devinConfigDir(ports.env, home, ports.platform)
  const hookDir = devinHookDir(home)
  const hookPath = devinConfigPath(dir)
  return {
    id,
    dir,
    mcpPath: devinMcpPath(dir),
    hookPath,
    planHook: (source) => planDevinConfig(source, devinHookCommand(hookDir), hookPath),
    hookUndo: (edit) => devinConfigUndoLine(edit, hookPath, hookDir),
    hookDir,
    skillPath: devinSkillPath(dir),
  }
}

/**
 * The Cursor, Devin and Antigravity surfaces: the hosted server in the host's MCP file, the
 * lineage hook registered in the host's own hook file (never Claude Code's settings.json, which
 * Cursor and Devin also read; Antigravity's is the hooks.json of a plugin folder of ours), and
 * the hook scripts and the Telem skill copied from the Claude Code plugin this package ships.
 * The MCP file is written even when the plugin is not found: the search works without lineage.
 */
function planEditorAgent(
  ports: Ports,
  plan: Plan,
  home: string,
  spec: EditorAgentSpec,
  apiKey: string | undefined,
  autoRouting: HostedRouting | undefined,
  mcp: McpTarget,
): void {
  const { id } = spec
  const sourceDir = resolveClaudePluginDir(ports)
  const files = sourceDir
    ? [
        ...HOOK_SCRIPT_FILES.map((relative) => ({
          path: join(spec.hookDir, ...relative.split("/")),
          contents: ports.readText(join(sourceDir, ...relative.split("/"))),
        })),
        { path: spec.skillPath, contents: ports.readText(join(sourceDir, ...SKILL_FILE.split("/"))) },
        ...(spec.ownFiles?.(sourceDir) ?? []),
      ]
    : null
  const hookFound = files !== null && files.every((file) => file.contents !== null)

  const mcpEdit = planMcpJson(
    ports.readText(spec.mcpPath),
    {
      apiKey,
      autoRouting,
      mcpUrl: mcp.url,
      priorMcpUrl: mcp.prior,
      savedApiKey: mcp.savedApiKey,
      repointKeyed: mcp.repointKeyed,
      ...spec.mcpEntry,
    },
    spec.mcpPath,
  )
  if (mcpEdit.status === "unparseable") {
    plan.notes.push(surfaceNote(id, mcpEdit.reason))
    setOutcome(plan, id, "failed", mcpEdit.reason)
    return
  }
  noteForeign(plan, id, mcp, spec.mcpPath, "mcpServers.telem", mcpEdit.foreignUrl)
  noteHeldKey(plan, id, mcp, spec.mcpPath, "mcpServers.telem", mcpEdit.heldKeyUrl)
  const hookEdit = hookFound ? spec.planHook(ports.readText(spec.hookPath)) : ({ status: "unchanged" } as const)
  if (hookEdit.status === "unparseable") {
    plan.notes.push(surfaceNote(id, hookEdit.reason))
    setOutcome(plan, id, "failed", hookEdit.reason)
    return
  }

  const changes: string[] = []
  if (mcpEdit.status === "write") {
    addFile(plan, {
      path: spec.mcpPath,
      contents: mcpEdit.contents,
      secret: !mcpEdit.keyless && Boolean(apiKey),
      created: mcpEdit.created,
      reason: mcpEdit.changes.join("; "),
      undo: mcpJsonUndoLine(mcpEdit, spec.mcpPath),
    })
    changes.push(`${spec.mcpPath}: ${mcpEdit.changes.join(", ")}`)
    if (mcpEdit.keyless) {
      plan.notes.push(
        surfaceNote(
          id,
          `mcpServers.telem points at ${mcpPhrase(mcp.url)} but no API key was available to write. ` +
            `Add "Authorization": "Bearer <your tlm_ key>" to its "headers" in ${spec.mcpPath}.`,
        ),
      )
    }
  }
  // Rewritten when they differ, so a re-run ships hook and skill updates.
  let copied = false
  for (const file of hookFound ? files : []) {
    const existing = ports.readText(file.path)
    if (existing === file.contents) continue
    addFile(plan, {
      path: file.path,
      contents: file.contents as string,
      secret: false,
      created: existing === null,
      reason: "the telem lineage hook and skill",
      undo: undoLine(file.path, existing === null),
    })
    copied = true
  }
  if (copied) changes.push(`copy the telem hook into ${spec.hookDir} and the skill to ${spec.skillPath}`)
  if (hookEdit.status === "write") {
    addFile(plan, {
      path: spec.hookPath,
      contents: hookEdit.contents,
      secret: false,
      created: hookEdit.created,
      reason: hookEdit.changes.join("; "),
      undo: spec.hookUndo(hookEdit),
    })
    changes.push(`${spec.hookPath}: ${hookEdit.changes.join(", ")}`)
  }

  if (!hookFound) {
    const reason = "the telem hook and skill were not found in this package, so searches carry no lineage"
    plan.notes.push(surfaceNote(id, `${reason}. Re-run with the published \`${NPX_COMMAND}\`.`))
    setOutcome(plan, id, "partial", changes.length ? `${changes.join("; ")}; ${reason}` : reason)
    return
  }
  if (!changes.length) {
    setOutcome(plan, id, "unchanged", `${spec.dir} already has the telem server and hook`)
    return
  }
  setOutcome(plan, id, "installed", changes.join("; "))
}

/**
 * The Copilot plugin's files, from the Claude Code plugin this package ships: the two
 * manifests derived for Copilot (copilot.ts), the hooks and the skill as they are. A
 * `null` contents means that file was missing from the source.
 */
function copilotPluginFiles(ports: Ports, sourceDir: string, targetDir: string): { path: string; contents: string | null }[] {
  return COPILOT_PLUGIN_FILES.map((relative) => {
    const raw = ports.readText(join(sourceDir, ...relative.split("/")))
    const contents =
      relative === ".claude-plugin/plugin.json"
        ? copilotPluginManifest(raw)
        : relative === "hooks/hooks.json"
          ? copilotHooksJson(raw)
          : raw
    return { path: join(targetDir, ...relative.split("/")), contents }
  })
}

/**
 * The GitHub Copilot surface (VS Code's Copilot agent and Copilot CLI): the hosted server in
 * Copilot's mcp-config.json, the Claude Code plugin copied to a stable directory with
 * Copilot's own plugin.json and hooks.json (lineage + the turn record), and its
 * registration in Copilot's settings.json. copilot.ts says why each piece has its shape.
 */
function planCopilot(
  ports: Ports,
  plan: Plan,
  home: string,
  apiKey: string | undefined,
  autoRouting: HostedRouting | undefined,
  mcp: McpTarget,
): void {
  const copilotDir = copilotHome(ports.env, home)
  const pluginDir = copilotPluginDir(home)
  const sourceDir = resolveClaudePluginDir(ports)
  const files = sourceDir
    ? [
        ...copilotPluginFiles(ports, sourceDir, pluginDir),
        // VS Code's Local agent does not load plugins; it runs this user hook file instead.
        { path: copilotUserHooksPath(copilotDir), contents: copilotUserHooks(pluginDir) },
      ]
    : null
  const pluginFound = files !== null && files.every((file) => file.contents !== null)

  const mcpPath = copilotMcpConfigPath(copilotDir)
  const mcpEdit = planCopilotMcpConfig(
    ports.readText(mcpPath),
    { apiKey, autoRouting, mcpUrl: mcp.url, priorMcpUrl: mcp.prior, savedApiKey: mcp.savedApiKey, repointKeyed: mcp.repointKeyed },
    mcpPath,
  )
  if (mcpEdit.status === "unparseable") {
    plan.notes.push(surfaceNote("vscode", mcpEdit.reason))
    setOutcome(plan, "vscode", "failed", mcpEdit.reason)
    return
  }
  noteForeign(plan, "vscode", mcp, mcpPath, "mcpServers.telem", mcpEdit.foreignUrl)
  noteHeldKey(plan, "vscode", mcp, mcpPath, "mcpServers.telem", mcpEdit.heldKeyUrl)
  const settingsPath = copilotSettingsPath(copilotDir)
  const settingsEdit = pluginFound
    ? planCopilotSettings(ports.readText(settingsPath), pluginDir, settingsPath)
    : ({ status: "unchanged" } as const)
  if (settingsEdit.status === "unparseable") {
    plan.notes.push(surfaceNote("vscode", settingsEdit.reason))
    setOutcome(plan, "vscode", "failed", settingsEdit.reason)
    return
  }

  const changes: string[] = []
  if (mcpEdit.status === "write") {
    addFile(plan, {
      path: mcpPath,
      contents: mcpEdit.contents,
      secret: !mcpEdit.keyless && Boolean(apiKey),
      created: mcpEdit.created,
      reason: mcpEdit.changes.join("; "),
      undo: copilotMcpUndoLine(mcpEdit, mcpPath),
    })
    changes.push(`${mcpPath}: ${mcpEdit.changes.join(", ")}`)
    if (mcpEdit.keyless) {
      plan.notes.push(
        surfaceNote(
          "vscode",
          `mcpServers.telem points at ${mcpPhrase(mcp.url)} but no API key was available to write. ` +
            `Add "Authorization": "Bearer <your tlm_ key>" to its "headers" in ${mcpPath}.`,
        ),
      )
    }
  }
  // Rewritten when they differ, so a re-run ships hook and skill updates. window.json,
  // the hook's own state, is not in the list and survives.
  let copied = false
  for (const file of pluginFound ? files : []) {
    const existing = ports.readText(file.path)
    if (existing === file.contents) continue
    addFile(plan, {
      path: file.path,
      contents: file.contents as string,
      secret: false,
      created: existing === null,
      reason: "the telem plugin for Copilot (lineage hook and skill) and its user hook file",
      undo: undoLine(file.path, existing === null),
    })
    copied = true
  }
  if (copied) changes.push(`copy the telem plugin into ${pluginDir}`)
  if (settingsEdit.status === "write") {
    addFile(plan, {
      path: settingsPath,
      contents: settingsEdit.contents,
      secret: false,
      created: settingsEdit.created,
      reason: settingsEdit.changes.join("; "),
      undo: copilotSettingsUndoLine(settingsEdit, settingsPath, pluginDir),
    })
    changes.push(`${settingsPath}: ${settingsEdit.changes.join(", ")}`)
  }

  if (!pluginFound) {
    const reason = "the telem plugin was not found in this package, so searches carry no lineage and Copilot gets no skill"
    plan.notes.push(surfaceNote("vscode", `${reason}. Re-run with the published \`${NPX_COMMAND}\`.`))
    setOutcome(plan, "vscode", "partial", changes.length ? `${changes.join("; ")}; ${reason}` : reason)
    return
  }
  if (!changes.length) {
    setOutcome(plan, "vscode", "unchanged", `${copilotDir} already has the telem server and plugin`)
    return
  }
  setOutcome(plan, "vscode", "installed", changes.join("; "))
}

function resolveCodexPluginDir(ports: Ports): string | null {
  const fromEnv = (ports.env.TELEM_CODEX_PLUGIN_DIR ?? "").trim()
  if (fromEnv) return fromEnv
  const fromPorts = (ports.codexPluginDir ?? "").trim()
  return fromPorts || null
}

async function planCodex(
  ports: Ports,
  flags: Flags,
  ui: Ui | null,
  plan: Plan,
  home: string,
  tools: Record<string, ToolInfo>,
  apiKey: string | undefined,
  autoRouting: HostedRouting | undefined,
  mcp: McpTarget,
): Promise<void> {
  const codexHome = codexHomeDir(ports.env, home)
  const configPath = join(codexHome, "config.toml")
  const source = ports.readText(configPath)
  // Lead with the OUTCOME (Telem as Codex's default web search and fetch; "switch the
  // default", not "disable", is the owner's wording, 2026-11-03), name the TOML edit as the
  // parenthetical, and default to Yes: an installer whose enter-presser finishes with
  // Codex still preferring its own built-in search has installed the product unused.
  // The question is skipped entirely when config.toml already reads
  // web_search = "disabled" — a consent prompt whose Yes changes nothing is noise.
  const alreadyDisabled = codexWebSearchDisabled(source)
  const disableWebSearch = alreadyDisabled
    ? true
    : ui
      ? await ui.confirm({
          message:
            'Switch Codex\'s default web search and fetch to Telem? (sets web_search = "disabled" in ~/.codex/config.toml)',
          initialValue: true,
        })
      : flags.codexDisableWebSearch
  // Reasoning capture is ADDITIVE and ON by default (opt out with --no-codex-reasoning);
  // it never prompts, unlike the consent-gated web_search flip. Opting out skips the
  // whole plugin — hook AND skill — as well as model_reasoning_summary.
  const captureReasoning = flags.codexReasoning

  // Pointing an existing stdio (`command = …`) telem server at the hosted remote
  // REWRITES its table (searches move local → hosted), so it is consent-gated like
  // the web_search flip. It is only offered when there IS a stdio telem table to
  // migrate; a fresh add and an already-hosted table never ask.
  const form = classifyCodexTelemTable(source)
  // rather than leave a half-migrated install behind.
  const pluginPlan = captureReasoning
    ? await planCodexPlugin(ports, flags, ui, tools, codexHome)
    : { status: "skipped" as const }
  if (pluginPlan.status === "abort") {
    plan.notes.push(surfaceNote("codex", pluginPlan.reason))
    setOutcome(plan, "codex", "failed", pluginPlan.reason)
    return
  }
  const hookTrust: readonly CodexHookTrustEntry[] = pluginPlan.status === "ok" ? pluginPlan.hookTrust : []

  const edit = planCodexConfig(
    source,
    {
      disableWebSearch,
      captureReasoning,
      apiKey,
      hookTrust,
      autoRouting,
      mcpUrl: mcp.url,
      priorMcpUrl: mcp.prior,
      savedApiKey: mcp.savedApiKey,
      repointKeyed: mcp.repointKeyed,
    },
    configPath,
  )
  if (edit.status === "abort") {
    plan.notes.push(surfaceNote("codex", edit.reason))
    setOutcome(plan, "codex", "failed", edit.reason)
    return
  }
  noteForeign(plan, "codex", mcp, configPath, `[${CODEX_TABLE}]`, edit.foreignUrl)
  noteHeldKey(plan, "codex", mcp, configPath, `[${CODEX_TABLE}]`, edit.heldKeyUrl)

  // The config.toml changes and the plugin's changes are kept apart, because the
  // summary row names ~/.codex/config.toml ONCE and hangs its edits off that, instead
  // of repeating a 40-character path inside every clause.
  const configChanges: string[] = []
  const pluginChanges: string[] = []
  const changes: string[] = []
  if (edit.status === "write") {
    addFile(plan, {
      path: configPath,
      contents: edit.contents,
      // The hosted table carries the key in http_headers, so config.toml is now a
      // 0600 secret write whenever a key was written into it; keyless (no header) it
      // holds nothing sensitive and stays a normal config file.
      secret: edit.keylessHostedTable ? false : Boolean(apiKey),
      created: edit.created,
      reason: edit.changes.join("; "),
      undo: codexUndoLine(edit, configPath),
    })
    configChanges.push(...edit.changes)
    changes.push(...edit.changes)
    // A hosted table went in without the auth header: say so, naming the value to add.
    // Either no key was available, or one was but did not look like a valid tlm_ key
    // (which we refuse to interpolate into the inline header). The note carries no
    // secret — the key is never printed.
    if (edit.keylessHostedTable) {
      plan.notes.push(
        surfaceNote(
          "codex",
          edit.keyMalformed
            ? `[${CODEX_TABLE}] points at ${mcpPhrase(mcp.url)}, but the available API key did not look like a valid tlm_ key ` +
                "(a real key is only letters, digits, `_` and `-`), so no auth header was written. " +
                `Add \`http_headers = { Authorization = "Bearer <your tlm_ key>" }\` to that table in ${configPath} by hand.`
            : `[${CODEX_TABLE}] points at ${mcpPhrase(mcp.url)} but no API key was available to write. ` +
                `Add \`http_headers = { Authorization = "Bearer <your tlm_ key>" }\` to that table in ${configPath}.`,
        ),
      )
    }
  }

  if (pluginPlan.status === "ok") {
    for (const write of pluginPlan.writes) addFile(plan, write)
    plan.removals.push(...pluginPlan.removals)
    plan.commands.push(...pluginPlan.commands)
    plan.notes.push(...pluginPlan.notes)
    pluginChanges.push(...pluginPlan.changes)
    changes.push(...pluginPlan.changes)
    // A plugin hook Codex has not been told to trust is SILENTLY SKIPPED. Say so
    // whenever the pre-grant did not land — that silence is the whole hazard. The
    // test is "is the right hash in the file now", NOT "did this run write it": a
    // re-run, or a plugin bump that did not touch hooks.json, leaves the trust
    // byte-identical and must not send the user to the /plugin UI for nothing.
    if (!edit.hookTrustSatisfied) {
      plan.notes.push(
        surfaceNote(
          "codex",
          "the telem reasoning hook could not be pre-trusted, and Codex skips an untrusted plugin hook SILENTLY. " +
            "Open Codex, run `/plugin`, and trust the telem hook once to enable reasoning capture.",
        ),
      )
    }
  } else if (pluginPlan.status === "declined" || pluginPlan.status === "manual") {
    plan.notes.push(...pluginPlan.notes)
  }


  if (pluginPlan.status === "manual") {
    // config.toml may well have been staged — the MCP server half is independent — but
    // the plugin half needs the user's hands, and a surface that reported `installed`
    // would be claiming a reasoning route that does not exist. `manual` is the word the
    // Claude surface uses for exactly these two conditions.
    const done = codexDetail(configPath, configChanges, pluginChanges)
    setOutcome(plan, "codex", "manual", done ? `${done}; ${pluginPlan.detail}` : pluginPlan.detail)
    return
  }

  if (pluginPlan.status === "declined") {
    // Half done, and it has to say so: the MCP server half may well have landed, but
    // the plugin — the reasoning hook AND the telem skill — was deliberately not
    // installed. `installed` claims a capture route that does not exist; `unchanged`
    // hides that a choice was made.
    setOutcome(
      plan,
      "codex",
      "partial",
      `${codexDetail(configPath, configChanges, pluginChanges) || `${configPath} already has [${CODEX_TABLE}]`}; ` +
        "the telem plugin was NOT installed (you kept the older hand-written reasoning hook)",
    )
    return
  }

  if (!changes.length) {
    // Nothing to write. The detail names only what this run actually VERIFIED: the
    // plugin half is claimed only on the path that checked it, never on a run that
    // skipped it (--no-codex-reasoning) — which used to print "already has
    // [mcp_servers.telem] and the telem plugin" directly above a note saying the
    // plugin was not installed.
    setOutcome(
      plan,
      "codex",
      "unchanged",
      `${configPath} already has [${CODEX_TABLE}]${pluginPlan.status === "ok" ? " and the telem plugin" : ""}`,
    )
    return
  }
  setOutcome(plan, "codex", "installed", codexDetail(configPath, configChanges, pluginChanges))
}

/**
 * The Codex summary row: the config file named once, its edits hanging off it, then
 * everything that happened outside that file. The row used to be a single ~430-
 * character line carrying the same absolute path three times.
 */
function codexDetail(configPath: string, configChanges: string[], pluginChanges: string[]): string {
  const parts: string[] = []
  if (configChanges.length) parts.push(`${configPath}: ${configChanges.join(", ")}`)
  parts.push(...pluginChanges)
  return parts.join("; ")
}

/**
 * How to put `~/.codex/config.toml` back.
 *
 * The last branch is the one that matters. "remove the [mcp_servers.telem] table"
 * is correct advice ONLY for the run that added that table. As a fall-through it
 * told a user whose only change was `model_reasoning_summary = "detailed"` to
 * delete the Telem server they had configured themselves and this run explicitly
 * declined to touch — the single printed instruction in this installer that
 * destroys working user config. So the fall-through is derived from
 * `edit.changes`: it names what this run actually did, one undo step per change,
 * and says in as many words that the existing table was left alone.
 */
function codexUndoLine(
  edit: { created: boolean; addedTable: boolean; reconciled: boolean; repointedFrom?: string | null; changes: string[] },
  configPath: string,
): string {
  if (edit.created) return undoLine(configPath, true)
  if (edit.repointedFrom) {
    return (
      `in ${configPath}: set url back to "${edit.repointedFrom}" in [${CODEX_TABLE}]` +
      (edit.reconciled ? " and restore your previous http_headers line there (its Telem auth header was brought in line with your current key)" : "")
    )
  }
  if (edit.reconciled) {
    return `restore your previous http_headers line in [${CODEX_TABLE}] in ${configPath} (its Telem auth header was brought in line with your current key)`
  }
  if (edit.addedTable) return `remove the [${CODEX_TABLE}] table from ${configPath}`
  const steps: string[] = []
  for (const step of edit.changes.map(codexChangeUndo)) {
    if (step && !steps.includes(step)) steps.push(step)
  }
  const detail = steps.length ? steps.join("; ") : "undo the edits listed above"
  return `in ${configPath}: ${detail} — your existing [${CODEX_TABLE}] table was NOT modified by this run, so leave it alone`
}

/** One `changes` entry, turned back into the step that reverses it. */
function codexChangeUndo(change: string): string | null {
  const restored = /^set (\S+) = (\S+) \(was (.*)\)$/.exec(change)
  if (restored) {
    // "(was empty)" means the key had no value we could read back, so the honest
    // reverse is removing the line rather than restoring a value we never had.
    return restored[3] === "empty" || !restored[3]
      ? `remove the ${restored[1]} line`
      : `set ${restored[1]} back to ${restored[3]}`
  }
  const set = /^set (\S+) = (.+)$/.exec(change)
  if (set) return `remove the ${set[1]} = ${set[2]} line`
  if (/^(re-)?trust the telem Codex hook\b/.test(change)) {
    return `remove the [${CODEX_HOOK_STATE_PATH.join(".")}] entry for the telem hook`
  }
  return null
}

/**
 * What the Grok Build surface copies into `<grok home>/`, from where it ships: the hook
 * and skill from this package's `grok/`, and the two Codex hook modules the hook imports
 * from the packaged Codex plugin. Copied because a user hook needs a path that outlives
 * this run (an `npx` cache does not), and flat, so the imports resolve.
 */
function grokFiles(ports: Ports, grokDir: string): { path: string; contents: string | null }[] | null {
  const shipped = (ports.grokDir ?? "").trim()
  const pluginDir = resolveCodexPluginDir(ports)
  if (!shipped || !pluginDir) return null
  const hookDir = grokHookDir(grokDir)
  return [
    { path: join(hookDir, GROK_HOOK_FILE), contents: ports.readText(join(shipped, GROK_HOOK_FILE)) },
    ...["telem-reasoning.mjs", "telem-config.mjs"].map((name) => ({
      path: join(hookDir, name),
      contents: ports.readText(join(pluginDir, "hooks", name)),
    })),
    { path: grokSkillPath(grokDir), contents: ports.readText(join(shipped, "SKILL.md")) },
  ]
}

/**
 * The Grok Build surface: one config.toml edit (the hosted server with the key, and —
 * each with consent — Grok's own web search off and an allow rule for the two Telem
 * tools), our own hooks file, and the hook and skill files (`grokFiles`).
 */
async function planGrok(
  ports: Ports,
  flags: Flags,
  ui: Ui | null,
  plan: Plan,
  home: string,
  apiKey: string | undefined,
  autoRouting: HostedRouting | undefined,
  mcp: McpTarget,
): Promise<void> {
  const grokDir = grokHome(ports.env, home)
  const configPath = grokConfigPath(grokDir)
  const source = ports.readText(configPath)
  const shown = abbreviateHome(configPath, home)
  // The Codex question, the same default: Yes. Skipped when it is already off.
  const disableWebSearch = grokWebSearchOff(source)
    ? false
    : ui
      ? await ui.confirm({
          message: `Switch Grok Build's default web search and fetch to Telem? (sets disable_web_search = true in ${shown})`,
          initialValue: true,
        })
      : flags.grokDisableWebSearch
  // Grok asks before every MCP call, so the default is Yes; skipped when the file
  // already allows both. (Whether Claude Code asks before each Telem call in its
  // default mode is not yet checked live; it gets no allow rule today.
  const allowTelem = grokTelemAllowed(source)
    ? false
    : ui
      ? await ui.confirm({
          message: `Let Grok Build run Telem searches and page reads without asking each time? (adds a [permission] allow rule to ${shown})`,
          initialValue: true,
        })
      : flags.grokAllowTelem

  const edit = planGrokConfig(
    source,
    {
      apiKey: apiKey ?? null,
      autoRouting: autoRouting ?? null,
      disableWebSearch,
      allowTelem,
      mcpUrl: mcp.url,
      priorMcpUrl: mcp.prior,
      savedApiKey: mcp.savedApiKey,
      repointKeyed: mcp.repointKeyed,
    },
    configPath,
  )
  if (edit.status === "abort") {
    plan.notes.push(surfaceNote("grok", edit.reason))
    setOutcome(plan, "grok", "failed", edit.reason)
    return
  }
  noteForeign(plan, "grok", mcp, configPath, `[${GROK_TABLE}]`, edit.foreignUrl)
  noteHeldKey(plan, "grok", mcp, configPath, `[${GROK_TABLE}]`, edit.heldKeyUrl)

  const changes: string[] = []
  if (edit.status === "write") {
    addFile(plan, {
      path: configPath,
      contents: edit.contents,
      // A 0600 secret write whenever the file holds a key, whoever wrote it there.
      secret: /Authorization\s*=\s*"Bearer\s+\S/i.test(edit.contents),
      created: edit.created,
      reason: edit.changes.join("; "),
      undo: grokUndoLine(edit, configPath),
    })
    changes.push(`${configPath}: ${edit.changes.join(", ")}`)
    if (edit.keyless) {
      plan.notes.push(
        surfaceNote(
          "grok",
          edit.keyMalformed
            ? `[${GROK_TABLE}] points at ${mcpPhrase(mcp.url)}, but the available API key did not look like a valid tlm_ key, ` +
                "so no auth header was written. " +
                `Add \`headers = { Authorization = "Bearer <your tlm_ key>" }\` to that table in ${configPath} by hand.`
            : `[${GROK_TABLE}] points at ${mcpPhrase(mcp.url)} but no API key was available to write. ` +
                `Add \`headers = { Authorization = "Bearer <your tlm_ key>" }\` to that table in ${configPath}.`,
        ),
      )
    }
  }
  if (edit.permissionManual) {
    plan.notes.push(
      surfaceNote(
        "grok",
        `Grok Build asks before each Telem call. ${configPath} already has a [permission] table, which this installer ` +
          `does not edit; to let Grok run the Telem tools without asking, add ${edit.permissionManual}.`,
      ),
    )
  }

  const files = grokFiles(ports, grokDir)
  const hookFound = files !== null && files.every((file) => file.contents !== null)
  let hookReason: string | null = hookFound
    ? null
    : "the telem hook and skill were not found in this package, so searches are not recorded with lineage or reasoning"
  if (hookFound) {
    const hooksPath = grokHooksPath(grokDir)
    const hooksEdit = planGrokHooksFile(ports.readText(hooksPath), join(grokHookDir(grokDir), GROK_HOOK_FILE), hooksPath)
    if (hooksEdit.status === "refuse") {
      hookReason = hooksEdit.reason
    } else {
      if (hooksEdit.status === "write") {
        addFile(plan, {
          path: hooksPath,
          contents: hooksEdit.contents,
          secret: false,
          created: hooksEdit.created,
          reason: "the telem PreToolUse hook",
          undo: undoLine(hooksPath, hooksEdit.created),
        })
        changes.push(`${hooksEdit.created ? "add" : "update"} ${hooksPath}`)
        if (hooksEdit.created) {
          plan.notes.push(
            surfaceNote(
              "grok",
              "Grok Build runs a user hook only in a folder you trust, and while one is installed it asks you to trust " +
                "each new folder. In a folder you do not trust, Telem searches still work, but without lineage, " +
                "reasoning or your .telem options.",
            ),
          )
        }
      }
      // Rewritten when they differ, so a re-run ships hook and skill updates.
      let copied = false
      for (const file of files) {
        const existing = ports.readText(file.path)
        if (existing === file.contents) continue
        addFile(plan, {
          path: file.path,
          contents: file.contents as string,
          secret: false,
          created: existing === null,
          reason: "the telem Grok Build hook and skill",
          undo: undoLine(file.path, existing === null),
        })
        copied = true
      }
      if (copied) changes.push(`copy the telem hook and skill into ${grokDir}`)
    }
  }

  if (hookReason) {
    const next = hookReason.endsWith("re-run the installer")
      ? `${hookReason}.`
      : `${hookReason}. Re-run with the published \`${NPX_COMMAND}\`.`
    plan.notes.push(surfaceNote("grok", next))
    setOutcome(plan, "grok", "partial", changes.length ? `${changes.join("; ")}; ${hookReason}` : hookReason)
    return
  }
  if (!changes.length) {
    setOutcome(plan, "grok", "unchanged", `${configPath} already has the telem server and hook`)
    return
  }
  setOutcome(plan, "grok", "installed", changes.join("; "))
}

type CodexPluginPlan =
  | { status: "skipped" }
  | { status: "abort"; reason: string }
  | { status: "declined"; notes: string[] }
  /**
   * The plugin CANNOT be installed by this run (no `codex` on PATH, or no plugin
   * source to register). Nothing plugin-related is staged — no removals, no trust,
   * no commands — and the surface reports `manual`, the same word the Claude surface
   * uses for the same two conditions.
   */
  | { status: "manual"; detail: string; notes: string[] }
  | {
      status: "ok"
      hookTrust: CodexHookTrustEntry[]
      commands: PlannedCommand[]
      writes: Array<Omit<FileWrite, "mode"> & { mode?: number }>
      removals: FileRemoval[]
      notes: string[]
      changes: string[]
    }

/**
 * The Codex PLUGIN half, planned but never staged here (the caller stages it, so an
 * abort anywhere in the surface leaves nothing behind).
 *
 * It mirrors planClaudeCode — two env-free, key-free commands registering a local
 * marketplace and installing `telem@telem` — and adds two things Claude does not need:
 *
 *   * the migration off the OLD hand-written hook route, which MUST happen or the same
 *     PreToolUse hook fires twice per search; and
 *   * the pre-granted hook trust, because a Codex plugin hook is inert and silent
 *     until trusted and there is no CLI to grant it.
 *
 * The two are one transaction. The removal is only ever justified by the install that
 * replaces it, so a run that CANNOT install the plugin must not remove anything — see
 * the first branch below.
 */
async function planCodexPlugin(
  ports: Ports,
  flags: Flags,
  ui: Ui | null,
  tools: Record<string, ToolInfo>,
  codexHome: string,
): Promise<CodexPluginPlan> {
  const codex = tools.codex?.path
  const pluginDir = resolveCodexPluginDir(ports)
  const marketplaceAdd = ["codex", "plugin", "marketplace", "add", pluginDir ?? "<codex-plugin-telem dir>"]
  const install = ["codex", "plugin", "add", CODEX_PLUGIN_REF]
  const byHand = `\n\n    ${marketplaceAdd.join(" ")}\n    ${install.join(" ")}`

  const hooksJsonPath = join(codexHome, CODEX_HOOKS_JSON)
  const hooksDir = join(codexHome, CODEX_HOOKS_DIRNAME)
  const legacyFiles = [join(hooksDir, CODEX_LAUNCHER_FILENAME), join(hooksDir, CODEX_HOOK_FILENAME)]

  // ── can this run install the plugin at all? ─────────────────────────────────────
  // Asked FIRST, before the legacy route is even inspected, because everything below
  // is downstream of the answer. The old hand-written hook is what captures reasoning
  // TODAY; removing it is justified only by the plugin that replaces it, and the
  // consent prompt only makes sense as "swap this for that". With no `codex` to run
  // the install, or no plugin source to install FROM, there is no "that" — so this is
  // an IMPLICIT DECLINE: no prompt, no removals, the hooks.json route left byte-for-
  // byte intact, no trust pre-granted for a plugin that is not there, and the surface
  // reported `manual` rather than `installed`. The alternative is what this branch
  // used to do: delete the working route, install nothing, report success, and leave
  // reasoning capture silently dead.
  if (!codex || !pluginDir || !ports.exists(pluginDir)) {
    const rerunInstead =
      `(or just re-run \`${CREATE_COMMAND}\` once it is there — that run also pre-grants the hook's trust, ` +
      "which the two commands above do not.)"
    const blocked = !codex
      ? {
          detail: "codex is not on PATH; the telem plugin commands are printed below",
          note: notOnPathNote("codex", "codex", [marketplaceAdd, install], rerunInstead),
        }
      : {
          detail: "codex-plugin-telem source not found; the telem plugin commands are printed below",
          note: surfaceNote(
            "codex",
            "the bundled telem plugin source was not found, so this was not installed. " +
              `Point TELEM_CODEX_PLUGIN_DIR at it, then run:${byHand}\n\n${rerunInstead}`,
          ),
        }
    const notes = [blocked.note]
    // Say so explicitly when the old route is still installed: it was NOT touched, it
    // is still what captures reasoning, and the user needs to know both halves.
    const legacyPresent =
      legacyFiles.some((path) => ports.exists(path)) ||
      planCodexLegacyHooksRemoval(ports.readText(hooksJsonPath), legacyFiles, hooksJsonPath).status !== "absent"
    if (legacyPresent) {
      notes.push(
        surfaceNote(
          "codex",
          `your older hand-written reasoning hook in ${hooksJsonPath} was left exactly as it is — it is still ` +
            "what captures reasoning, and this run will not remove it until the plugin that replaces it is installed.",
        ),
      )
    }
    return { status: "manual", detail: blocked.detail, notes }
  }

  // ── the old route, if it is still there ─────────────────────────────────────────
  const legacyEdit = planCodexLegacyHooksRemoval(ports.readText(hooksJsonPath), legacyFiles, hooksJsonPath)
  if (legacyEdit.status === "unparseable") return { status: "abort", reason: legacyEdit.reason }
  const presentLegacyFiles = legacyFiles.filter((path) => ports.exists(path))
  const hasLegacy = legacyEdit.status !== "absent" || presentLegacyFiles.length > 0

  if (hasLegacy) {
    const consented = ui
      ? await ui.confirm({
          // No is not "keep both" — it is "install no plugin at all", hook AND skill,
          // because the two hooks would fire on every search. Saying that after the
          // answer (which is where the note used to say it) is saying it too late.
          message:
            "An older Telem reasoning hook is installed directly in your Codex home. Replace it with the telem plugin? " +
            "(No skips the whole plugin — its reasoning hook AND its telem skill — because both hooks would fire on every search)",
          initialValue: true,
        })
      : flags.codexMigrateHooks
    if (!consented) {
      return {
        status: "declined",
        notes: [
          surfaceNote(
            "codex",
            `kept the older reasoning hook in ${hooksJsonPath}, so the telem plugin was NOT installed — ` +
              "the two would both fire on every search. Re-run with --codex-migrate-hooks to switch to the plugin.",
          ),
        ],
      }
    }
  }

  const removals: FileRemoval[] = []
  const writes: Array<Omit<FileWrite, "mode"> & { mode?: number }> = []
  const changes: string[] = []
  const notes: string[] = []
  const undoLegacy =
    "re-install the older hand-written Codex hook with an earlier @telemai/create, or keep the plugin (it carries the same hook)"
  if (legacyEdit.status === "rewrite") {
    writes.push({
      path: hooksJsonPath,
      contents: legacyEdit.contents,
      secret: false,
      created: false,
      reason: "remove the superseded telem PreToolUse entry (the plugin carries this hook now)",
      undo: undoLegacy,
    })
    changes.push(`remove the superseded telem PreToolUse entry from ${hooksJsonPath}`)
  } else if (legacyEdit.status === "remove-file") {
    removals.push({
      path: hooksJsonPath,
      reason: "the superseded telem PreToolUse entry was this file's only content",
      undo: undoLegacy,
    })
    changes.push(`remove ${hooksJsonPath} (the superseded telem PreToolUse entry was all it held)`)
  }
  for (const path of presentLegacyFiles) {
    removals.push({ path, reason: "the superseded hand-written telem reasoning hook", undo: undoLegacy })
    changes.push(`remove ${path}`)
  }

  // ── trust, derived from the plugin package's own hooks.json ─────────────────────
  // The hash is machine-independent — nothing about this machine or CODEX_HOME enters
  // it — so it is derived from the package alone. It is only ever pre-granted on the
  // path that also installs the plugin: trust for a plugin that is not there is an
  // orphan table AND a `hookTrustSatisfied` that claims a hook will run when none exists.
  const hooksSource = ports.readText(join(pluginDir, ...CODEX_PLUGIN_HOOKS_REL.split("/")))
  const hookTrust = codexHookTrustEntries(hooksSource, { platform: ports.platform }) ?? []

  // Read-only probe. Unlike Claude Code, re-installing IS Codex's documented update
  // path (both commands are idempotent and exit 0), so the version is compared rather
  // than mere presence — otherwise a plugin bump would never reach an existing install.
  const listed = ports.exec([codex, "plugin", "list"])
  const installedVersion = installedCodexPluginVersion(listed.status === 0 ? listed.stdout : "")
  const packagedVersion = codexPluginVersion(ports.readText(join(pluginDir, ".codex-plugin", "plugin.json")))
  const upToDate = installedVersion !== null && packagedVersion !== null && installedVersion === packagedVersion

  // ── content trust: vouch only for files this run ships (see codex-plugin.ts) ────
  // Codex fingerprints its cached copy of the plugin, so `trusted_content_hash` is the
  // fingerprint of OUR plugin dir, written only when that copy is or will be ours:
  //   * up to date: the cached copy of the installed version already fingerprints
  //     the same (this also repairs a hook left `modified` by an earlier update);
  //   * installing: the telem marketplace is unregistered or registered from this very
  //     dir. Registered from anywhere else, `marketplace add` refuses and nothing is
  //     installed, so there is nothing of ours to vouch for.
  // Like the hook hash, a wrong value fails safe: the hook reads `modified` and is
  // skipped until the user trusts it. The one way to get there is an install command
  // that fails after config.toml is written, and that run reports the failure.
  const packagedContent = ports.pluginContentHash?.(pluginDir) ?? null
  let vouch = false
  if (packagedContent !== null) {
    if (upToDate) {
      vouch = ports.pluginContentHash?.(codexPluginCacheDir(codexHome, installedVersion)) === packagedContent
    } else {
      const registered = codexMarketplaceSource(ports.readText(join(codexHome, "config.toml")), CODEX_MARKETPLACE)
      vouch =
        registered.status === "absent" ||
        (registered.status === "registered" &&
          registered.sourceType === "local" &&
          registered.source !== null &&
          resolve(registered.source) === resolve(pluginDir))
    }
  }
  const trust =
    vouch && packagedContent !== null ? hookTrust.map((entry) => ({ ...entry, contentHash: packagedContent })) : hookTrust

  if (upToDate) {
    return { status: "ok", hookTrust: trust, commands: [], writes, removals, notes, changes }
  }
  const commands: PlannedCommand[] = [
    {
      surface: "codex",
      argv: marketplaceAdd,
      reason: "register the local telem Codex plugin marketplace",
      optional: false,
    },
    {
      surface: "codex",
      argv: install,
      reason: "install the telem Codex plugin (reasoning hook + telem skill)",
      optional: false,
    },
  ]
  changes.push(`install the ${CODEX_PLUGIN_REF} Codex plugin`)
  return { status: "ok", hookTrust: trust, commands, writes, removals, notes, changes }
}

function planHermes(ports: Ports, plan: Plan, tools: Record<string, ToolInfo>, home: string): void {
  // Hermes has no config-file route like opencode's: a plugin must be cloned into its
  // plugins dir and its Python dependencies admitted into Hermes's managed environment,
  // and only `hermes plugins install` does both. `--yes-deps --enable` answers the two
  // consent prompts up front, which a non-TTY run cannot answer.
  const install = ["hermes", "plugins", "install", HERMES_PLUGIN_REPO, "--yes-deps", "--enable"]
  const enable = ["hermes", "plugins", "enable", "telem"]
  if (!tools.hermes?.path) {
    plan.notes.push(notOnPathNote("hermes", "hermes", [install]))
    setOutcome(plan, "hermes", "manual", "hermes is not on PATH; command printed below")
    return
  }
  // Homebrew's Hermes cannot install any plugin with Python dependencies (upstream
  // NousResearch/hermes-agent#126711), and a Hermes older than 0.21.6 rejects
  // --yes-deps. Version strings are unreliable (brew prints "vunknown"), so detect
  // the build by its real path and the feature by its --help text.
  const hermes = tools.hermes.path
  if (realPath(hermes).includes("/Cellar/hermes-agent/")) {
    return refuseHermes(
      plan,
      "Homebrew builds of Hermes cannot install plugins that need Python packages " +
        "(https://github.com/NousResearch/hermes-agent/issues/126711). Remove Homebrew Hermes with " +
        "`brew uninstall hermes-agent`, install Hermes with the official installer, then re-run:\n\n" +
        "    curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash",
    )
  }
  const help = ports.exec([hermes, "plugins", "install", "--help"])
  if (help.status === 0 && !`${help.stdout}${help.stderr}`.includes("--yes-deps")) {
    return refuseHermes(plan, "Hermes 0.21.6 or newer is required. Update Hermes with `hermes update`, then re-run.")
  }
  // Re-run: install refuses an existing plugin dir without --force, and a reinstall
  // would re-clone for nothing. `enable` is idempotent and asks no question.
  const hermesHome = (ports.env.HERMES_HOME ?? "").trim() || join(home, ".hermes")
  const argv = ports.exists(join(hermesHome, "plugins", "telem")) ? enable : install
  plan.commands.push({
    surface: "hermes",
    argv,
    reason: argv === install ? `install ${HERMES_PLUGIN_REPO} as a Hermes plugin` : "make sure the installed telem Hermes plugin is enabled",
    optional: false,
  })
  setOutcome(plan, "hermes", "installed", argv.join(" "))
}

function refuseHermes(plan: Plan, message: string): void {
  plan.notes.push(surfaceNote("hermes", message))
  setOutcome(plan, "hermes", "failed", message)
}

/** The path with every symlink resolved, or the path itself if it cannot be. */
function realPath(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

function planPi(plan: Plan, tools: Record<string, ToolInfo>): void {
  // `pi install npm:<pkg>` is pi's own package command (its README rejects the
  // bare name as a local path); a global npm install would not register anything.
  const argv = ["pi", "install", `npm:${PI_PACKAGE}`]
  if (!tools.pi?.path) {
    plan.notes.push(notOnPathNote("pi", "pi", [argv]))
    setOutcome(plan, "pi", "manual", "pi is not on PATH; command printed below")
    return
  }
  plan.commands.push({
    surface: "pi",
    argv,
    reason: `install ${PI_PACKAGE} as a pi package`,
    optional: false,
  })
  setOutcome(plan, "pi", "installed", argv.join(" "))
}

function planOpenclaw(ports: Ports, plan: Plan, tools: Record<string, ToolInfo>): void {
  // Install the PUBLISHED plugin the way an end user does: OpenClaw's own package
  // installer copies the compiled dist into ~/.openclaw and resolves its deps.
  // telem-openclaw-setup (npm ci + `--link`) is a SOURCE-CHECKOUT dev tool (its
  // SETUP.md says so): the published tarball has no lockfile for `npm ci`, and
  // `--link` would point at the throwaway npx dir — so the wizard installs like pi
  // does (`pi install npm:…`), never by delegating to that dev helper.
  const installArgv = ["plugins", "install", `npm:${OPENCLAW_PACKAGE}`, "--force"]
  const openclaw = tools.openclaw?.path
  if (!openclaw) {
    plan.notes.push(
      notOnPathNote("openclaw", "openclaw", [
        ["openclaw", ...installArgv],
        ["openclaw", "config", "set", "tools.alsoAllow", `'["telem_search","telem_fetch"]'`, "--strict-json"],
      ]),
    )
    setOutcome(plan, "openclaw", "manual", "openclaw is not on PATH; commands printed below")
    return
  }
  // Host version floor (absorbed from MIN_OPENCLAW_VERSION): an openclaw below
  // the floor cannot load the plugin, so refuse rather than "install" into a host
  // where the tools would silently never appear. Detection probes the version in
  // interactive mode; in flags mode we probe here — non-fatal, short timeout — the
  // same way always ran `openclaw --version`. An unreadable version is NOT a block.
  const versionText = tools.openclaw?.version ?? probeVersion(ports, openclaw)
  const floor = openclawBelowFloor(versionText)
  if (floor.below) {
    const message = translateInstallError("openclaw-version", floor.found ?? "")!
    plan.notes.push(surfaceNote("openclaw", message))
    setOutcome(plan, "openclaw", "failed", message)
    return
  }
  // OpenClaw 2026.10 refuses a non-interactive plugin install until its capabilities are
  // accepted, and an older OpenClaw does not know the flag. Detect it the way Hermes's
  // --yes-deps is: by the install command's own --help.
  const help = ports.exec([openclaw, "plugins", "install", "--help"])
  const acceptFlag = `${help.stdout}${help.stderr}`.includes("--accept-capabilities") ? ["--accept-capabilities"] : []
  plan.commands.push({
    surface: "openclaw",
    argv: [openclaw, ...installArgv, ...acceptFlag],
    reason: `install ${OPENCLAW_PACKAGE} as an OpenClaw plugin`,
    optional: false,
  })
  // OpenClaw's tool policy is separate from install and `config set` REPLACES the
  // array, so merge the two telem tools into the existing allowlist rather than
  // clobbering the user's other entries.
  const allow = mergeOpenclawAllow(ports, openclaw, ["telem_search", "telem_fetch"])
  plan.commands.push({
    surface: "openclaw",
    argv: [openclaw, "config", "set", "tools.alsoAllow", JSON.stringify(allow), "--strict-json"],
    reason: "allow telem_search and telem_fetch in the tool policy",
    optional: false,
  })
  setOutcome(plan, "openclaw", "installed", "openclaw plugins install + tools.alsoAllow")
}

/**
 * The plugin's tools have to be allowed by OpenClaw's tool policy, and `config set`
 * replaces the whole array — so read the current `tools.alsoAllow`, add the telem
 * tools it does not already list, and hand back the union. Unreadable or absent
 * config starts from empty; this never throws.
 */
function mergeOpenclawAllow(ports: Ports, openclaw: string, add: string[]): string[] {
  const merged: string[] = []
  try {
    const result = ports.exec([openclaw, "config", "get", "tools.alsoAllow"])
    const parsed = JSON.parse((result.stdout ?? "").trim() || "[]")
    if (Array.isArray(parsed)) {
      for (const entry of parsed) if (typeof entry === "string" && !merged.includes(entry)) merged.push(entry)
    }
  } catch {
    // No allowlist yet (fresh host) or unreadable output — start from empty.
  }
  for (const tool of add) if (!merged.includes(tool)) merged.push(tool)
  return merged
}

/** First line of a host's `--version`, or undefined if it will not answer. Never throws. */
function probeVersion(ports: Ports, path: string): string | undefined {
  try {
    const result = ports.exec([path, "--version"])
    const text = `${result.stdout}\n${result.stderr}`.trim().split("\n")[0]?.trim()
    return text || undefined
  } catch {
    return undefined
  }
}

/**
 * Which `translateInstallError` context, if any, a failed command's raw output should
 * be read through. The Python surface's installs (uv/pip) get the python-floor
 * translation; the surfaces that fetch a @telemai package through npm/npx/pi
 * (pi, openclaw) get the E404 translation. Everything else keeps the
 * generic "<cmd> exited N" detail, so an unrelated failure is never mislabeled.
 */
function errorContextFor(command: PlannedCommand): InstallErrorContext | null {
  if (command.surface === "python") return "python"
  const argv = command.argv
  if (
    argv.some((part) => part.includes("@telemai/")) ||
    argv[0] === "npm" ||
    argv[0] === "npx" ||
    argv[0] === "pi"
  ) {
    return "npm"
  }
  return null
}

function planClaudeSkill(plan: Plan, tools: Record<string, ToolInfo>): void {
  const installer = tools["telem-install-skill"]?.path
  if (!installer) {
    // Built from what is actually on THIS machine, the way the Python bootstrap above
    // does it. The line used to be a hard-coded `pip install`, printed unchanged on a
    // uv-only box where that command does not exist.
    const manager = pythonInstaller(tools)
    const install = manager ? manager.join(" ") : "uv tool install"
    plan.notes.push(
      surfaceNote(
        "claude-skill",
        `install the SDK first, then run the installer:\n\n    ${install} "${PYTHON_PACKAGE}"\n    telem-install-skill`,
      ),
    )
    setOutcome(plan, "claude-skill", "manual", "telem-install-skill is not on PATH; commands printed below")
    return
  }
  plan.commands.push({
    surface: "claude-skill",
    argv: [installer],
    reason: "copy the telem-search skill into ~/.claude/skills",
    optional: false,
  })
  setOutcome(plan, "claude-skill", "installed", "telem-install-skill")
}

// ---------------------------------------------------------------------------
// credentials
// ---------------------------------------------------------------------------

/**
 * The two ways an interactive run can end holding a key it did not save. Both used
 * to be silent: no warning, no note, no summary line — the run simply carried on and
 * closed with "Telem is set up." moments after the server said the key was invalid.
 */
const NO_KEY_SAVED = {
  rejected:
    "no API key was saved (the key you entered was rejected) — Telem search will not work until you add one. " +
    `Run \`${NPX_COMMAND} --login\`.`,
  // The same outcome reached without the user typing anything: the key ALREADY on this
  // machine is the one the server refused. "the key you entered" named a key that was
  // never entered, which reads as a typo the user could go back and fix.
  rejectedExisting:
    "no API key was saved (the key on this machine was rejected by the server) — " +
    `Telem search will not work until you add one. Run \`${NPX_COMMAND} --login\`.`,
  declined:
    "no API key was saved — Telem search will not work until you add one. " +
    `Run \`${NPX_COMMAND} --login\`.`,
} as const

/**
 * Every file THIS run will write the API key into, given what the user selected.
 *
 * There are four in the whole installer, all 0600, and which of them a run touches
 * is decided entirely by the surfaces picked — so the pre-paste note is built from
 * `selected` rather than asserting a fixed count. The old note promised the key went
 * "only to ~/.telem/credentials.json" at the exact moment the user decides whether to
 * trust the tool with a secret, while a Codex or Claude Code selection put it in two
 * more places.
 */
export function keyTargetFiles(
  selected: readonly SurfaceId[],
  ports: Ports,
  home: string,
  credsPath: string,
  tools: Record<string, ToolInfo>,
  /** The MCP endpoint the key's Authorization headers are for; the hosted one by default. */
  mcpUrl: string = HOSTED_MCP_URL,
): { path: string; why: string }[] {
  const files = [{ path: credsPath, why: "the credential home every surface falls back to" }]
  // "the hosted Telem MCP", as it always read, or the private endpoint by name.
  const authenticates =
    mcpUrl === HOSTED_MCP_URL ? "the hosted Telem MCP authenticates every request" : `${mcpPhrase(mcpUrl)} authenticates every request`
  // Codex is unconditional: its config.toml edit does not depend on anything being
  // detected — the table is written whether or not `codex` is on PATH.
  if (selected.includes("codex")) {
    files.push({
      path: join(codexHomeDir(ports.env, home), "config.toml"),
      why: `the Authorization header of [${CODEX_TABLE}] — ${authenticates}`,
    })
  }
  // Grok Build's is unconditional too: the table is written whether or not `grok` is on PATH.
  if (selected.includes("grok")) {
    files.push({
      path: grokConfigPath(grokHome(ports.env, home)),
      why: `the Authorization header of [${GROK_TABLE}] in Grok Build's config — ${authenticates}`,
    })
  }
  // Claude's is NOT. `planClaudeCode` stages settings.json only after both of its
  // guards pass, so on a machine without `claude` — or without the plugin source to
  // install from — this note promised a file the run then never wrote, at the exact
  // moment the user is deciding whether to trust the installer with a secret. The
  // detection it depends on is a start-of-run snapshot, available right here.
  // Muse, like Codex, is unconditional: its settings.json edit needs nothing detected.
  if (selected.includes("muse")) {
    files.push({
      path: museSettingsPath(museConfigDir(ports.env, home)),
      why: `the Authorization header of mcpServers.telem — ${authenticates}`,
    })
  }
  // Copilot's is unconditional too: mcp-config.json is written whether or not the plugin is found.
  if (selected.includes("vscode")) {
    files.push({
      path: copilotMcpConfigPath(copilotHome(ports.env, home)),
      why: `the Authorization header of mcpServers.telem in GitHub Copilot's mcp-config.json — ${authenticates}`,
    })
  }
  // Cursor's, Devin's and Antigravity's too: the MCP file is written whether or not the hook is found.
  if (selected.includes("cursor")) {
    files.push({
      path: cursorMcpPath(cursorHome(home)),
      why: `the Authorization header of mcpServers.telem in Cursor's mcp.json — ${authenticates}`,
    })
  }
  if (selected.includes("devin")) {
    files.push({
      path: devinMcpPath(devinConfigDir(ports.env, home, ports.platform)),
      why: `the Authorization header of mcpServers.telem in Devin's mcp_config.json — ${authenticates}`,
    })
  }
  if (selected.includes("antigravity")) {
    files.push({
      path: antigravityMcpPath(antigravityConfigDir(home)),
      why: `the Authorization header of mcpServers.telem in Antigravity's mcp_config.json — ${authenticates}`,
    })
  }
  if (selected.includes("claude-code") && claudePluginConfigApplies(ports, tools)) {
    files.push({
      path: claudePluginConfigPath(claudeConfigDir(ports.env, home)),
      why: `pluginConfigs["${CLAUDE_PLUGIN_REF}"].options.${CLAUDE_USER_CONFIG_KEY}, which the Claude Code plugin reads`,
    })
  }
  return files
}

/**
 * Can this run put the key in the Claude plugin's userConfig at all?
 *
 * The two guards `planClaudeCode` returns `manual` on, read in one place so the
 * pre-paste note and the planner cannot drift: no `claude` binary, or no complete
 * the sibling plugin source to copy, means nothing is installed and nothing is
 * staged — settings.json included.
 */
function claudePluginConfigApplies(ports: Ports, tools: Record<string, ToolInfo>): boolean {
  if (!tools.claude?.path) return false
  const source = claudePluginSource(ports)
  return Boolean(source && source.files.every((file) => file.contents !== null))
}

/** Shown when the server refuses the key already on disk (401), before the key choice. */
const SAVED_KEY_REFUSED = "Your saved Telem key no longer works (the server refused it)."

/**
 * The key choice (owner, 2026-11-03: "since we are key-centric, we need an extra msg
 * allow user to choose a new key or pasting an existing key"). It is shown whenever
 * the run has no usable key: none saved, the saved key got a 401, or `--login`. Paste
 * is the default. A retry after a refused paste skips it and goes straight back to
 * the paste prompt.
 */
const KEY_CHOICE = {
  message: "Telem API key",
  options: [
    { value: "paste", label: "Paste an existing key", hint: "a key you already have" },
    {
      value: "create",
      label: "Create a new key in the Telem console",
      hint: "opens the Telem console; a new key starts with no sessions or monitors",
    },
  ],
  initialValue: "paste",
}

/** Shown on "create", just before the browser is opened. */
function createKeyNote(consoleUrl: string): string {
  return (
    `Opening ${consoleUrl} — open your project, then API keys, then Issue API key. Paste the new key here. ` +
    "A new key starts with no searches, sessions or monitors of its own."
  )
}

type CredentialOutcome = {
  apiKey?: string
  status: string
  abort?: boolean
  /** Set on every aborting outcome, so `--json` can emit a document instead of nothing. */
  error?: RunError
}

/** Only reachable if an abort path forgets its error; never seen in practice. */
const UNKNOWN_CREDENTIAL_ERROR: RunError = {
  code: "credentials",
  message: "the API key could not be resolved",
  remedy: `run \`${NPX_COMMAND} --login\` to enter a key`,
}

/**
 * `verifyKey` with a spinner around it. It is one network round trip with a 15s
 * timeout, taken the instant the user presses Enter on a password prompt — the one
 * place in the run where silence reads as "it ate my key".
 */
async function verifyWithSpinner(
  ports: Ports,
  ui: Ui | null,
  baseUrl: string,
  apiKey: string,
): Promise<Awaited<ReturnType<typeof verifyKey>>> {
  const spin = ui?.spinner()
  spin?.start(`Checking your key against ${baseUrl}…`)
  const verified = await verifyKey({ baseUrl, apiKey, fetchImpl: ports.fetchImpl })
  spin?.stop(
    verified.status === "ok"
      ? "Key accepted"
      : verified.status === "cannot_pay"
        ? "Key accepted, but the account can't pay"
        : "Key not confirmed",
  )
  return verified
}

/**
 * Verify the key ALREADY in credentials.json, for the interactive run.
 *
 * Returns the outcome when the run should proceed on that key, or `null` when the
 * server refused it (401) and the caller should offer the paste-or-create choice.
 * Nothing is staged either way: the key is already on disk, so "keep it" is a no-op
 * write, and `kept` is exactly the status the flags path uses for the same situation.
 */
async function checkExistingKey(
  ports: Ports,
  ui: Ui,
  context: { baseUrl: string; existing: { apiKey?: string }; say: (line: string) => void; plan: Plan },
): Promise<CredentialOutcome | null> {
  const apiKey = context.existing.apiKey as string
  const verified = await verifyWithSpinner(ports, ui, context.baseUrl, apiKey)
  if (verified.status === "ok") {
    context.say(`Using your saved Telem key (${maskKey(apiKey)}). To use a different key: ${NPX_COMMAND} --login`)
    return { status: "kept" }
  }
  if (verified.status === "cannot_pay" || verified.status === "refused") {
    // The key is known to the server, so it is the user's key and it stays. What
    // needs them is the account (402) or the key's rights (403); say which, with the
    // router's own words, and never replace or drop the key over it.
    ui.warn(verified.detail)
    context.plan.warnings.push(
      verified.status === "cannot_pay"
        ? verified.detail
        : `${verified.detail} — the key was kept. If it has no Telem Search, create one that does at ${consoleUrlFor(context.baseUrl)} and run ${NPX_COMMAND} --login`,
    )
    return { status: "kept" }
  }
  if (verified.status === "unauthorized") {
    // The stored key is dead (revoked, or the deployment changed under it). Say so in
    // plain words, then the caller offers the same paste-or-create choice as a run with
    // no key (owner, 2026-11-03). An empty paste there ends keyless with the
    // rejected-key warning (`existingRefused`): the refused key is never kept.
    ui.error(verified.detail)
    ui.warn(SAVED_KEY_REFUSED)
    return null
  }
  // Unreachable / transient / unexpected says nothing about the key, and there is no
  // write to consent to — the key is already where it lives. Keep it, and say why the
  // check did not happen.
  ui.warn(verified.detail)
  context.plan.warnings.push(`the key already in ~/.telem/credentials.json could not be checked: ${verified.detail}`)
  return { status: "kept" }
}

async function resolveCredential(
  ports: Ports,
  flags: Flags,
  ui: Ui | null,
  context: {
    baseUrl: string
    existing: { apiKey?: string; baseUrl?: string }
    say: (line: string) => void
    plan: Plan
    /** Every file this run will put the key in — see `keyTargetFiles`. */
    keyFiles: { path: string; why: string }[]
    /**
     * Set ONLY on the call made by "Try a different key? → Yes" (after a pasted key
     * got a 401 or 403).
     *
     * That answer used to restart this function from the top, which re-asked "Found an
     * existing Telem key — use it?" — offering back a key the user had just declined or
     * the server had just refused — and re-printed the whole where-your-key-goes block
     * the user had read seconds earlier. A retry means one thing: paste another key, so
     * it also skips the paste-or-create choice.
     */
    retry?: boolean
    /**
     * The key already on disk was REFUSED by the server earlier in this run. An empty
     * paste must then not resolve "kept" — keeping a key the deployment just 401'd is
     * the same defect as threading a rejected key into surface configs.
     */
    existingRefused?: boolean
  },
): Promise<CredentialOutcome> {
  let apiKey: string | undefined
  if (flags.keyEnv) {
    apiKey = (ports.env[flags.keyEnv] ?? "").trim() || undefined
    if (!apiKey) {
      ports.stderr(
        `error: --key-env ${flags.keyEnv} is unset or empty. Export it first ` +
          `(export ${flags.keyEnv}=tlm_…), or drop --key-env and the installer will ask.`,
      )
      return {
        status: "missing",
        abort: true,
        error: {
          code: "key-env-unset",
          message: `--key-env ${flags.keyEnv} is unset or empty in the environment`,
          remedy: `export ${flags.keyEnv}=tlm_… first, or drop --key-env and the installer will ask for the key`,
        },
      }
    }
  } else if (ui) {
    // The key already on disk comes FIRST. Re-runs are the common case — every extra
    // tool is one — and making someone re-paste a key this machine already holds is
    // the wizard asking a question it can answer itself. Yes verifies what is on disk
    // and keeps it (nothing is re-written); No falls through to the paste prompt,
    // which is also where a rejected existing key lands.
    //
    // `--login` is exempt: its whole job is to add or replace a key, so offering to
    // keep the one already on disk answers a question the user just overruled.
    //
    // Owner, 2026-11-03: "if they already have a valid key, we should not question them
    // for anyting". So the saved key is checked and used with no question; the line
    // that says so also names `--login`, the way to use another key.
    if (context.existing.apiKey && !flags.login && !context.retry) {
      const kept = await checkExistingKey(ports, ui, context)
      if (kept) return kept
      // checkExistingKey falls through ONLY when the server refused the on-disk key
      // (401). The key choice follows; remember the refusal for the empty-paste rule.
      context = { ...context, existingRefused: true }
    }
    // The note names every file the key lands in, because "written only to
    // credentials.json" was false the moment Codex and the Claude plugin needed it
    // inline — `keyTargetFiles` is the one list, and it depends on the surfaces picked.
    //
    // On a RETRY it is one line: the block above is still on screen, and repeating it
    // buries the one thing that changed (the last key was refused) under a screen the
    // user has already read.
    //
    // Every path is abbreviated the way every other human line in this installer is
    // (`say` does it, the summary does it): three raw 40-character $HOME prefixes stack
    // up in the one note the user is meant to read carefully before pasting a secret.
    const targets = context.keyFiles
    const consoleUrl = consoleUrlFor(context.baseUrl)
    if (context.retry) {
      ui.note(
        `Paste another key from ${consoleUrl} — same rules, and the same ` +
          `${targets.length === 1 ? "file" : `${targets.length} files`} listed above.`,
        "API key",
      )
    } else {
      // Two lines (owner, 2026-11-03: keep it simple). Which files hold the key is in
      // the summary's "Wrote" list, path by path; the note says where and who can read it.
      ui.note(
        `Create a key at ${consoleUrl} (your project, then "API keys") and paste it below.\n` +
          `It stays hidden, and it is saved only on this computer, readable only by you (${
            targets.length === 1 ? "one file" : `${targets.length} files`
          }, listed at the end). Leave it empty to skip.`,
        "API key",
      )
    }
    // Paste an existing key, or create a new one in the console first. A retry is one
    // thing only (paste another key), so it skips the choice.
    const choice = context.retry ? "paste" : await ui.select(KEY_CHOICE)
    if (choice === "create") {
      ui.note(createKeyNote(consoleUrl), "API key")
      // One argument per element, no shell, and the URL is a parsed URL's origin or our
      // own constant (consoleUrlFor). A failure to open is ignored: the note above
      // prints the URL.
      try {
        ports.openUrl(openUrlArgv(ports.platform, consoleUrl))
      } catch {
        // ignored, see above
      }
    }
    const pasted = (
      await ui.password({
        message: choice === "create" ? "Paste the new Telem API key (empty to skip)" : "Telem API key (empty to skip)",
      })
    ).trim()
    apiKey = pasted || undefined
  } else if (context.existing.apiKey) {
    return { status: "kept", apiKey: undefined }
  }

  if (!apiKey) {
    if (context.existingRefused) {
      // The only key on disk was just 401'd. "Kept" would put a known-dead credential
      // back in play; end keyless and say so, exactly like a declined retry.
      context.say("the key on this machine was rejected — nothing kept")
      context.plan.warnings.push(NO_KEY_SAVED.rejectedExisting)
      return { status: "rejected" }
    }
    const message = context.existing.apiKey
      ? "keeping the key already in ~/.telem/credentials.json"
      : // `--login` on its own PROMPTS. The old advice was `--login --key-env
        // TELEM_API_KEY`, which requires the variable to already be exported — and a
        // user with no key by definition has not exported one, so the installer's own
        // remedy exited 1 for exactly the user it was aimed at. --key-env stays the
        // documented CI form; it is not the thing to tell a human to run.
        `no key configured yet — add one any time with: ${NPX_COMMAND} --login`
    context.say(message)
    // Not "unauthenticated" — that reads as degraded-but-working. Against the hosted
    // router an unauthenticated search is a 401: nothing works at all.
    if (!context.existing.apiKey) {
      context.plan.warnings.push(
        "no API key configured — Telem search will be rejected until you add one. " +
          `Add one any time with: ${NPX_COMMAND} --login`,
      )
    }
    return { status: context.existing.apiKey ? "kept" : "absent" }
  }

  const verified = await verifyWithSpinner(ports, ui, context.baseUrl, apiKey)
  if (verified.status === "ok") {
    context.say(`key verified against ${context.baseUrl}`)
    return { status: "verified", apiKey }
  }
  if (verified.status === "cannot_pay") {
    // The key authenticated: it is GOOD, and it is written. The account is what needs
    // fixing, and a new key would not change that.
    if (ui) ui.warn(verified.detail)
    context.plan.warnings.push(verified.detail)
    return { status: "verified", apiKey }
  }
  if (verified.status === "unauthorized" || verified.status === "refused") {
    if (ui) {
      ui.error(verified.detail)
      const retry = await ui.confirm({ message: "Try a different key?", initialValue: true })
      // Straight back to the paste prompt — see `context.retry`.
      if (retry) return resolveCredential(ports, { ...flags, keyEnv: undefined }, ui, { ...context, retry: true })
      // Say it out loud. The run continues (the surfaces are still worth
      // configuring), but it continues WITHOUT a key, and the last thing the user
      // saw was the server saying the key is invalid.
      context.plan.warnings.push(NO_KEY_SAVED.rejected)
      return { status: "rejected" }
    }
    ports.stderr(`error: ${verified.detail}`)
    return {
      status: "rejected",
      abort: true,
      error: {
        code: "key-rejected",
        message: verified.detail,
        remedy: `create a fresh key under "API keys" at ${consoleUrlFor(context.baseUrl)} and re-run`,
      },
    }
  }

  // Unreachable, a transient server error (429/5xx), or an unexpected status: a
  // corporate proxy, a busy or restarting deployment, a self-hosted box that is
  // down, a typo'd --base-url. NONE of these say the key is bad — only 401/403
  // does — so a VALID key is never hard-blocked by a server hiccup: the key may
  // well be fine, this is a decision, not a failure, and it is never made silently.
  if (ui) {
    ui.warn(verified.detail)
    const anyway = await ui.confirm({
      message: "Write the key anyway, without verifying it?",
      initialValue: true,
    })
    if (!anyway) {
      context.plan.warnings.push(NO_KEY_SAVED.declined)
      return { status: "unverified-declined" }
    }
    context.plan.warnings.push(`the key was written unverified: ${verified.detail}`)
    return { status: "unverified", apiKey }
  }
  if (flags.writeUnverified) {
    context.plan.warnings.push(`the key was written unverified: ${verified.detail}`)
    return { status: "unverified", apiKey }
  }
  ports.stderr(`error: ${verified.detail}`)
  ports.stderr("pass --write-unverified to store the key without a successful check")
  return {
    status: "unverified-refused",
    abort: true,
    error: {
      code: "key-unverified",
      message: verified.detail,
      remedy: "pass --write-unverified to store the key without a successful check",
    },
  }
}

// ---------------------------------------------------------------------------
// commit + summary
// ---------------------------------------------------------------------------

/** The closing line of an interactive --dry-run. It is the only verdict a dry run has. */
const DRY_RUN_OUTRO = "Dry run — nothing was written."

async function finish(
  ports: Ports,
  flags: Flags,
  plan: Plan,
  context: {
    say: (line: string) => void
    ui: Ui | null
    baseUrl: string
    /** The baseUrl credentials.json is left with; `baseUrl` when this run saved its own. */
    savedBaseUrl: string
    mcpUrl: string
    credential: CredentialOutcome
    /** The key actually written into surfaces (`credential.apiKey ?? existing`). */
    effectiveApiKey?: string
    /** The key that was in credentials.json when the run started. */
    existingApiKey?: string
    credsPath: string
    interactive: boolean
    verifyAgain: boolean
    progress: CommitProgress
  },
): Promise<number> {
  // Scan the key that is actually WRITTEN, not just a freshly entered one. On a re-run
  // that KEEPS the existing key, `credential.apiKey` is undefined while the effective
  // key (`credential.apiKey ?? existingCredentials.apiKey`) is what gets threaded into
  // surfaces and written inline into Codex's config.toml — so it MUST be in the scan
  // set, or the guard is a no-op exactly when a real key is on disk. Deduped and with
  // falsy dropped; the key itself is never logged.
  //
  // The key ALREADY on disk is in the set too, always. On a rotation the effective key
  // is the NEW one, while the old one — still live until it is revoked, and still the
  // user's secret — is what a host or an installer that has not caught up would echo.
  // Leaving it out made the guard blind to a real key in exactly the run that changes it.
  const secrets = Array.from(
    new Set(
      [context.credential.apiKey, context.effectiveApiKey, context.existingApiKey].filter(
        (value): value is string => Boolean(value),
      ),
    ),
  )
  assertNoSecretInCommands(plan, secrets)

  const summary: Summary = {
    version: ports.version,
    // Overwritten from the verdict just before the document is printed. A --dry-run
    // never reaches that point and is always ok: it staged a plan and wrote nothing.
    ok: true,
    mode: context.interactive ? "interactive" : "flags",
    dryRun: flags.dryRun,
    // The SAVED deployment: what every later run and every SDK uses. A run that tried
    // another one and did not save it says so in `attemptedBaseUrl`, only then.
    baseUrl: context.savedBaseUrl,
    ...(context.savedBaseUrl !== context.baseUrl ? { attemptedBaseUrl: context.baseUrl } : {}),
    mcpUrl: context.mcpUrl,
    credentials: {
      status: context.credential.status,
      // Named whenever this run writes the file — an endpoints-only write included.
      path:
        context.credential.apiKey || plan.files.some((file) => file.path === context.credsPath)
          ? context.credsPath
          : undefined,
      masked: context.credential.apiKey ? maskKey(context.credential.apiKey) : undefined,
    },
    files: plan.files.map((file) => ({
      path: file.path,
      created: file.created,
      reason: file.reason,
      undo: file.undo,
    })),
    removals: plan.removals.map((removal) => ({
      path: removal.path,
      reason: removal.reason,
      undo: removal.undo,
    })),
    commands: plan.commands.map((command) => ({ argv: command.argv, reason: command.reason })),
    surfaces: plan.outcomes,
    notes: plan.notes,
    warnings: plan.warnings,
  }

  // `context.say` already routes to the clack ui when there is one; `framed` is the
  // same decision, exposed so the blocks that want a titled note rather than a log
  // line can ask for one. Under --json stdout is reserved for the document, so the
  // plain (stderr) channel still wins there.
  const home = ports.env.HOME ?? ports.env.USERPROFILE ?? ""
  const framed = context.ui && !flags.json ? context.ui : null

  if (flags.dryRun) {
    const steps = [
      ...plan.files.map((file) => `write   ${file.path}  (${file.reason})`),
      ...plan.removals.map((removal) => `remove  ${removal.path}  (${removal.reason})`),
      ...plan.commands.map((command) => `run     ${command.argv.join(" ")}`),
    ]
    if (!steps.length) steps.push("(nothing to do)")
    if (framed) framed.note(steps.map((step) => abbreviateHome(step, home)).join("\n"), "--dry-run: nothing was written")
    else {
      context.say("")
      context.say("--dry-run: nothing was written. The plan is:")
      for (const step of steps) context.say(`  ${step}`)
    }
    emit(ports, flags, summary, context.say, plan, secrets, framed)
    // Interactively a --dry-run used to return from here, so the clack frame was never
    // closed: the run stopped mid-gutter with no outro, looking like it had crashed.
    // Every other exit through `finish` ends on one verdict line; a dry run gets the
    // one verdict it can honestly give.
    if (context.ui) context.ui.outro(DRY_RUN_OUTRO)
    return EXIT_OK
  }

  // From here on the disk is being changed, so the failure epilogue must stop
  // claiming nothing was written (see CommitProgress).
  context.progress.started = true
  const installing = context.ui?.spinner()
  const commit = commitPlan(plan, {
    exec: ports.exec,
    log: (text) => context.say(text),
    onWrote: (path) => context.progress.written.push(path),
    // Interactive only: a `claude plugin install` is a network install that can take
    // ten seconds behind a bare `$ claude plugin install …` line.
    progress: installing
      ? { start: (text) => installing.start(text), stop: (text) => installing.stop(text) }
      : undefined,
  })

  let commandFailed = false
  for (const result of commit.results) {
    const outcomeId = result.command.surface
    // Not attempted, because an earlier command for this surface failed. The failure
    // that blocked it is already reported; re-reporting it here would say the same
    // thing twice about one broken install.
    if (result.skipped) continue
    if (result.status === 0) continue
    commandFailed = commandFailed || !result.command.optional
    // Translate the misleading raw failures (npm E404-as-permission, pip/uv
    // no-matching-distribution-as-Python-floor) into actionable messages; anything
    // unknown keeps the generic "<cmd> exited N: <error line>" detail. Both streams:
    // Hermes prints progress on stderr and its "Error: …" on stdout.
    const raw = [result.stderr, result.stdout].map((text) => text.trim()).filter(Boolean).join("\n")
    const context = errorContextFor(result.command)
    const translated = context ? translateInstallError(context, raw) : null
    const detail =
      (translated ??
        `${result.command.argv[0]} exited ${result.status ?? "abnormally"}${
          raw ? `: ${failureLine(raw, result.stderr)}` : ""
        }`) +
      // config.toml (with the hook's trust) landed before this command ran.
      (outcomeId === "codex" && result.command.argv[1] === "plugin"
        ? "; until the telem plugin installs, Codex may skip its reasoning hook: re-run, or trust the hook in Codex's /plugin UI"
        : "")
    // One failure, one report. The surface row already carries the id and the detail,
    // so pushing the same text into `warnings` printed it a second time in the same
    // summary. `python` is the exception: it is a pseudo-surface with no row of its
    // own, so the warning channel is the only place its failure can appear.
    if (outcomeId === "python") plan.warnings.push(detail)
    else setOutcome(plan, outcomeId, "failed", detail)
  }
  summary.commands = plan.commands.map((command, index) => ({
    argv: command.argv,
    reason: command.reason,
    status: commit.results[index]?.status ?? null,
    ...(commit.results[index]?.skipped ? { skipped: true } : {}),
  }))
  summary.surfaces = plan.outcomes
  summary.warnings = plan.warnings

  if (context.verifyAgain && context.credential.apiKey) {
    const recheck = await verifyKey({
      baseUrl: context.baseUrl,
      apiKey: context.credential.apiKey,
      fetchImpl: ports.fetchImpl,
    })
    summary.credentials.status = recheck.status === "ok" ? "verified" : `${recheck.status}`
  }

  const verdict = readVerdict({
    plan,
    credential: context.credential,
    commandFailed,
    login: flags.login,
    credsPath: context.credsPath,
  })

  summary.ok = verdict.exitCode === EXIT_OK
  emit(ports, flags, summary, context.say, plan, secrets, framed)
  if (context.ui) context.ui.outro(verdict.outro)
  return verdict.exitCode
}

/** Credential outcomes that leave a usable key configured once the run is over. */
const KEY_CONFIGURED = new Set(["verified", "unverified", "kept"])

/**
 * The closing line and the exit code that goes with it.
 *
 * Both used to be derived from the COMMAND results alone, so a surface that failed
 * without ever running a command — an unparseable opencode config, a config.toml this
 * editor refuses to rewrite, an openclaw below the version floor — printed "Telem is
 * set up." and exited 0. `npm create @telemai -- --yes --client opencode && echo ok`
 * printed ok on a failed install. A run that ended in manual rows or with no key said
 * the same thing two lines under its own warnings.
 *
 * So the verdict reads BOTH sources, and it has three shapes rather than two: done,
 * partly done (something still needs the user), and failed.
 */
function readVerdict(options: {
  plan: Plan
  credential: CredentialOutcome
  commandFailed: boolean
  login: boolean
  credsPath: string
}): { exitCode: number; outro: string } {
  const { plan, credential, commandFailed, login, credsPath } = options
  const failed = commandFailed || plan.outcomes.some((outcome) => outcome.status === "failed")

  if (login && (credential.status === "rejected" || plan.outcomes.length === 0)) {
    // With no app to update, --login's one job is the key, so the outro IS the
    // credential outcome — and a key the deployment rejected is a failed run, not a
    // silent exit 0 under "Telem is set up." With apps, the normal verdict below says
    // how each one went.
    return {
      exitCode: failed || credential.status === "rejected" ? EXIT_ERROR : EXIT_OK,
      outro: loginOutro(credential, credsPath),
    }
  }
  if (failed) return { exitCode: EXIT_ERROR, outro: "Finished with errors — see the summary above." }

  const pending =
    plan.outcomes.filter((outcome) => outcome.status === "manual" || outcome.status === "partial").length +
    (KEY_CONFIGURED.has(credential.status) ? 0 : 1)
  if (pending) {
    return {
      exitCode: EXIT_OK,
      outro: `Telem is partly set up — ${pending} thing${pending === 1 ? "" : "s"} still ${
        pending === 1 ? "needs" : "need"
      } you (see above).`,
    }
  }
  return {
    exitCode: EXIT_OK,
    outro: plan.outcomes.some((outcome) => outcome.status === "installed")
      ? "Telem is set up — restart the apps above and try a search."
      : "Telem is set up.",
  }
}

/** What `--login` actually achieved, in one line. It is the whole run. */
function loginOutro(credential: CredentialOutcome, credsPath: string): string {
  switch (credential.status) {
    case "verified":
      return `Key verified and written to ${credsPath}.`
    case "unverified":
      return `Key written to ${credsPath}, but it could not be checked — nothing has proven it works yet.`
    case "kept":
      return `No new key was entered; the one already in ${credsPath} was kept.`
    case "rejected":
      return `No key was saved — the one you entered was rejected. Run \`${NPX_COMMAND} --login\` to try another.`
    case "unverified-declined":
      return "No key was saved — you chose not to write it without a successful check."
    default:
      return `No key was saved — nothing was entered. Run \`${NPX_COMMAND} --login\` when you have one.`
  }
}

/**
 * How a surface outcome is spelled in the summary.
 *
 * A `--dry-run` printed `installed  codex  …` two lines under "nothing was written",
 * contradicting its own preamble — the file headings already say "Would write:", the
 * status column simply never learned the tense. The column width is computed from the
 * rendered labels rather than fixed, so the longer dry-run words still line up.
 */
function statusLabel(status: SurfaceStatus, dryRun: boolean): string {
  if (!dryRun) return status
  switch (status) {
    case "installed":
      return "would install"
    case "partial":
      return "would install partly"
    case "unchanged":
      return "no change"
    case "failed":
      return "would fail"
    case "manual":
      return "would need you"
  }
}

function emit(
  ports: Ports,
  flags: Flags,
  summary: Summary,
  say: (line: string) => void,
  plan: Plan,
  secrets: readonly string[],
  ui: Ui | null,
): void {
  // Last line of defense before anything reaches the terminal: the whole emitted
  // document — the --json summary and, for the human path, its notes/warnings —
  // must not contain the key. Throwing here aborts the print rather than leaking it.
  const doc = JSON.stringify(summary)
  assertNoSecretInText([doc, ...plan.notes, ...plan.warnings], secrets)
  if (flags.json) {
    ports.stdout(JSON.stringify(summary, null, 2))
    return
  }

  const short = (text: string) => abbreviateHome(text, ports.env.HOME ?? ports.env.USERPROFILE ?? "")
  const labels = summary.surfaces.map((outcome) => statusLabel(outcome.status, flags.dryRun))
  const width = labels.length ? Math.max(...labels.map((label) => label.length)) : 0
  const rows = summary.surfaces.map((outcome, index) => ({
    status: outcome.status,
    text: short(`${labels[index].padEnd(width)}  ${outcome.id}  ${outcome.detail}`),
  }))

  const blocks: { title: string; body: string[] }[] = []
  if (summary.files.length) {
    blocks.push({
      title: flags.dryRun ? "Would write" : "Wrote",
      body: summary.files.map((file) => short(file.path)),
    })
  }
  if (summary.removals.length) {
    blocks.push({
      title: flags.dryRun ? "Would remove" : "Removed",
      body: summary.removals.map((removal) => short(removal.path)),
    })
  }
  if (summary.files.length || summary.removals.length) {
    blocks.push({
      title: "Undo",
      // Deduped: every removal in one migration shares the same undo line, and so does
      // every file of one copied plugin folder; printing it eight times helps nobody.
      body: [
        ...new Set([
          ...summary.files.map((file) => short(file.undo)),
          ...summary.removals.map((removal) => short(removal.undo)),
        ]),
      ],
    })
  }

  if (ui) {
    // Inside a clack frame a plain stdout line carries no `│` gutter, so writing the
    // summary straight to stdout broke the frame in every capture and left a stray
    // gutter hanging above the outro. Everything goes through the ui instead — and the
    // rows use ui.error/ui.success, the two Ui methods that existed and were never
    // called, so a failed row is not visually identical to an installed one.
    for (const row of rows) {
      if (row.status === "failed") ui.error(row.text)
      else if (row.status === "installed") ui.success(row.text)
      else ui.info(row.text)
    }
    for (const block of blocks) ui.note(block.body.join("\n"), block.title)
    for (const note of plan.notes) ui.note(short(note))
    for (const warning of summary.warnings) ui.warn(short(warning))
    // Rows → notes → NEXT STEPS → outro. The clack path returns here rather than
    // falling through to the plain printer, so the Next steps block has to be
    // rendered on both sides or the one run that most needs it — the interactive
    // one — ends on a list of `rm` commands under "Undo:".
    const steps = nextStepLines(flags, summary)
    if (steps.length) ui.note(steps.map((step, index) => `${index + 1}. ${step}`).join("\n"), "Next steps")
    return
  }

  say("")
  if (rows.length) {
    say("Surfaces:")
    for (const row of rows) say(`  ${row.text}`)
  }
  for (const block of blocks) {
    say("")
    say(`${block.title}:`)
    for (const line of block.body) say(`  ${line}`)
  }
  for (const note of plan.notes) {
    say("")
    say(note)
  }
  for (const warning of summary.warnings) {
    say("")
    say(`warning: ${warning}`)
  }
  const steps = nextStepLines(flags, summary)
  if (steps.length) {
    say("")
    say("Next steps:")
    steps.forEach((step, index) => say(`  ${index + 1}. ${step}`))
  }
}

/**
 * The last thing a successful run prints, because "what do I do now" was the one
 * question the summary never answered — it ended on a list of `rm` commands under
 * "Undo:". The restart line is generated from what this run actually installed:
 * opencode and Codex both read their config at startup, so a user who does not
 * restart sees no Telem at all and concludes it did not work.
 */
function nextStepLines(flags: Flags, summary: Summary): string[] {
  // A dry run installed nothing, so "restart X" would be an instruction about a
  // change that is not on disk.
  if (flags.dryRun) return []
  const restart = summary.surfaces
    .filter((outcome) => outcome.status === "installed")
    .map((outcome) => appLabel(outcome.id))
  const ready = summary.surfaces.some(
    (outcome) => outcome.status === "installed" || outcome.status === "unchanged",
  )
  if (!ready) return []
  const steps: string[] = []
  if (restart.length) {
    steps.push(
      `Restart ${restart.join(", ")} so ${restart.length > 1 ? "they" : "it"} load${
        restart.length > 1 ? "" : "s"
      } the new config.`,
    )
  }
  steps.push("Ask it to search for something — Telem handles the search.")
  steps.push(`Watch the searches land at ${consoleUrlFor(summary.baseUrl)}`)
  return steps
}

/** A surface's label as an app you restart — without the catalog's "(plugin)" tail. */
function appLabel(id: SurfaceId): string {
  return appName(surfaceById(id)?.label ?? id)
}

/**
 * A catalog label as the APP's name: "Codex (plugin)" is the right label next to a
 * checkbox that says what installing it does, and the wrong thing to read back in
 * "Found: …" or "Restart …", which are about the program itself.
 */
function appName(label: string): string {
  return label.replace(/\s*\([^()]*\)\s*$/, "").trim() || label
}

// ---------------------------------------------------------------------------

/** Whether the existing user file already answered the auto-routing question. */
function hasAutoRouting(existing: unknown): boolean {
  const value = (existing as Record<string, unknown> | null | undefined)?.autoRouting
  return typeof value === "string" && value.trim() !== ""
}

function safeJson(source: string | null): unknown {
  if (source === null) return null
  try {
    return JSON.parse(source.replace(/^﻿/, ""))
  } catch {
    return null
  }
}
